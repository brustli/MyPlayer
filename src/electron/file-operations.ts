import {promises as fs,constants} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import type {FileAction,FileOperationPlan} from '../shared/types';
import {LibraryDatabase} from './library-database';
import {inspectFile,inside,pathKey,type FileInfo} from './file-info';
import {nativeFileOperation,type NativeProof,type NativeResult,type NativeStage} from './native-file-operation';

type Payload={info:FileInfo;revision:number;proof:NativeProof|null;parentIdentity?:string;temporary:string|null;destination:string|null;addSource:boolean;targetIdentity?:string;hash?:string;events:{stage:string;at:string}[]};
type Prepared={plan:FileOperationPlan;payloads:Map<string,Payload>;expires:number};
type Row=Record<string,any>;
const message=(error:unknown)=>error instanceof Error?error.message:String(error);
const sameInfo=(a:FileInfo,b:FileInfo)=>a.path===b.path&&a.identity===b.identity&&a.size===b.size&&a.modifiedMs===b.modifiedMs&&a.fingerprint===b.fingerprint;
export function renameTarget(file:string,base:string):string{
  const name=base+path.extname(file);
  if(!base||base!==base.trim()||/[<>:"/\\|?*\x00-\x1f]/.test(base)||/[. ]$/.test(base)||name.length>255||/^(con|prn|aux|nul|clock\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(base))throw new Error('文件名包含 Windows 非法字符、保留名称或末尾空格/句点');
  return path.join(path.dirname(file),name);
}
export class FileOperations {
  private plans=new Map<string,Prepared>();
  private epoch=0;
  private preparation?:AbortController;
  private task?:Promise<void>;
  private controller?:AbortController;
  private activeId:string|null=null;
  constructor(private database:LibraryDatabase,private root:string,private dataDir:string,private playing:()=>string|null,
    private notify:()=>void,private around:(work:()=>Promise<void>)=>Promise<void>,private trash:(file:string)=>Promise<void>,
    private checkpoint?:(stage:string)=>void){}
  get running(){return Boolean(this.task);}
  private rows(id:string):Row[]{return this.database.db.prepare('SELECT * FROM file_operation_items WHERE batch_id=? ORDER BY rowid').all(id);}
  blocks(file:string):boolean{return this.database.db.prepare("SELECT source,target FROM file_operation_items WHERE status IN ('pending','running','review')").all().some(row=>pathKey(String(row.source))===pathKey(file)||row.target&&pathKey(String(row.target))===pathKey(file));}
  discard(token:string){this.plans.delete(token);}
  clearPlans(){this.epoch++;this.plans.clear();this.preparation?.abort();}
  private protected(file:string){if(inside(this.dataDir,file))throw new Error('不能整理应用数据或缓存文件');}
  private current(payload:Payload,id:string){const row=this.database.raw(id);if(!row||row.archived||row.path!==payload.info.path||row.revision!==payload.revision||row.identity!==payload.info.identity)throw new Error('库内记录已变化，请重新预览');}
  private owner(file:string,volume:string):string|null{
    const candidates=this.database.db.prepare('SELECT * FROM sources').all().filter(row=>row.volume===volume&&inside(String(row.path),file)).sort((a,b)=>String(b.path).length-String(a.path).length);
    return candidates.length?String(candidates[0].id):null;
  }
  async prepare(kind:FileAction,ids:string[],name?:string,destination?:string):Promise<FileOperationPlan>{
    if(!['rename','move','trash','exclude'].includes(kind)||!ids.length||ids.length>2000||new Set(ids).size!==ids.length||kind==='rename'&&ids.length!==1)throw new Error('无效原文件操作');
    if(this.running)throw new Error('请等待当前文件操作完成');const epoch=this.epoch;this.preparation?.abort();const preparation=new AbortController();this.preparation=preparation;
    let targetDirectory:string|null=null,targetVolume:string|null=null;
    if(kind==='move'){
      if(!destination)throw new Error('请选择目标目录');targetDirectory=await fs.realpath(destination);this.protected(targetDirectory);
      const stat=await fs.stat(targetDirectory,{bigint:true});if(!stat.isDirectory())throw new Error('目标不是文件夹');targetVolume=stat.dev.toString();await fs.access(targetDirectory,constants.W_OK);
    }
    const plan:FileOperationPlan={token:randomUUID(),kind,destination:targetDirectory,outsideSources:Boolean(targetDirectory&&!this.owner(targetDirectory,targetVolume!)),playing:null,items:[]};
    const payloads=new Map<string,Payload>(),targets=new Set<string>(),parentIdentities=new Map<string,string>();let required=0;
    for(const id of ids){if(epoch!==this.epoch)throw new Error('操作预览已取消');const row=this.database.raw(id);if(!row||row.archived)throw new Error('选择包含已移出库的记录，请重新选择');
      const item={id,name:String(row.name),from:String(row.path),to:null as string|null,size:Number(row.size),crossVolume:false,problem:null as string|null};
      try{
        this.protected(item.from);if(this.blocks(item.from))throw new Error('该文件有待核对操作，请先查看操作记录');
        const info=await inspectFile(item.from);
        if(info.identity!==row.identity||info.fingerprint!==row.fingerprint||info.size!==row.size||Math.abs(info.modifiedMs-row.modified_ms)>.01)throw new Error('文件已变化，请刷新后重新选择');
        if(!info.identity)throw new Error('无法确认文件身份，拒绝修改原文件');
        const playing=this.playing()===id;if(playing)plan.playing=id;
        const proof=playing?null:await nativeFileOperation<NativeProof>(this.root,{mode:'probe',source:info.path},undefined,preparation.signal);
        if(!sameInfo(info,await inspectFile(info.path)))throw new Error('文件在预览期间变化');
        if(kind==='rename')item.to=renameTarget(info.path,name??'');
        if(kind==='move'){item.to=path.join(targetDirectory!,info.name);item.crossVolume=info.volume!==targetVolume;if(item.crossVolume)required+=info.size;}
        let parentIdentity:string|undefined;
        if(item.to){this.protected(item.to);const key=pathKey(item.to);if(item.to===info.path||kind==='move'&&key===info.key)throw new Error('目标与原位置相同');
          if(targets.has(key))throw new Error('多选文件会使用相同目标名称');targets.add(key);
          const indexed=this.database.atPath(item.to);if(indexed&&indexed.id!==id)throw new Error('目标路径已由库内其他记录使用');
          if(key!==info.key){try{await fs.lstat(item.to);throw new Error('目标已存在，默认不覆盖');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}}
          await fs.access(path.dirname(item.to),constants.W_OK);
          const parent=path.dirname(item.to);parentIdentity=parentIdentities.get(parent);
          if(!parentIdentity){parentIdentity=(await nativeFileOperation<NativeProof>(this.root,{mode:'directory',source:parent},undefined,preparation.signal)).identity;parentIdentities.set(parent,parentIdentity);}
        }
        payloads.set(id,{info,revision:Number(row.revision),proof,parentIdentity,temporary:null,destination:targetDirectory,addSource:false,events:[]});
      }catch(error){item.problem=message(error);}plan.items.push(item);
    }
    if(required&&targetDirectory){const space=await fs.statfs(targetDirectory,{bigint:true});if(space.bavail*space.bsize<BigInt(required)+16n*1048576n)for(const item of plan.items)if(item.crossVolume)item.problem='目标可用空间不足（包含 16 MiB 余量）';}
    if(epoch!==this.epoch)throw new Error('操作预览已取消');if(this.plans.size>=16)this.plans.delete(this.plans.keys().next().value!);
    this.plans.set(plan.token,{plan,payloads,expires:Date.now()+600000});if(this.preparation===preparation)this.preparation=undefined;return plan;
  }
  start(token:string,addSource:boolean):string{
    if(this.running)throw new Error('已有文件操作正在执行');const prepared=this.plans.get(token);this.plans.delete(token);
    if(!prepared||prepared.expires<Date.now())throw new Error('预览已过期，请重新选择');const {plan,payloads}=prepared;
    if(plan.items.some(item=>item.problem)||!plan.items.length)throw new Error('预览中的冲突尚未解决');
    const id=randomUUID(),now=new Date().toISOString();this.database.transaction(()=>{
      this.database.db.prepare("INSERT INTO file_operations VALUES(?,?,'running',?,?)").run(id,plan.kind,now,now);
      for(const item of plan.items){const payload=payloads.get(item.id)!;payload.addSource=plan.outsideSources&&addSource;
        const itemId=randomUUID();payload.temporary=item.crossVolume?path.join(path.dirname(item.to!),`.myplayer-${itemId}.partial`):null;
        this.database.db.prepare("INSERT INTO file_operation_items(id,batch_id,video_id,source,target,stage,status,total,payload) VALUES(?,?,?,?,?,'prepared','pending',?,?)")
          .run(itemId,id,item.id,item.from,item.to,item.size,JSON.stringify(payload));
      }
    });this.launch(id,()=>this.execute(id));return id;
  }
  private launch(id:string,work:()=>Promise<void>){this.activeId=id;this.controller=new AbortController();
    this.task=this.around(work).catch(error=>{for(const row of this.rows(id))if(['running','pending'].includes(row.status))this.save(row,'review',row.stage,message(error));})
      .finally(()=>{this.summarize(id);this.task=undefined;this.activeId=null;this.controller=undefined;this.notify();});this.notify();
  }
  private save(row:Row,status:string,stage:string,error:string|null=null,payload:Payload=JSON.parse(row.payload),done=Number(row.done)){
    this.database.db.prepare('UPDATE file_operation_items SET status=?,stage=?,error=?,payload=?,done=? WHERE id=?').run(status,stage,error,JSON.stringify(payload),done,row.id);
    row.status=status;row.stage=stage;row.error=error;row.payload=JSON.stringify(payload);row.done=done;
    this.database.db.prepare('UPDATE file_operations SET updated=? WHERE id=?').run(new Date().toISOString(),row.batch_id);this.notify();
  }
  private summarize(id:string){const rows=this.rows(id),status=rows.some(row=>row.status==='review')?'review':rows.every(row=>row.status==='done')?'done':rows.every(row=>row.status==='abandoned')?'abandoned':'partial';
    this.database.db.prepare('UPDATE file_operations SET status=?,updated=? WHERE id=?').run(status,new Date().toISOString(),id);}
  private stage(row:Row,payload:Payload){return (value:NativeStage)=>{
    if(value.stage!=='moving'){payload.targetIdentity=value.identity;if(value.hash)payload.hash=value.hash;}
    if(payload.events.at(-1)?.stage!==value.stage)payload.events.push({stage:value.stage,at:new Date().toISOString()});
    this.save(row,'running',value.stage,null,payload,value.done);this.checkpoint?.(value.stage);
  };}
  private async execute(id:string){
    const batch=this.database.db.prepare('SELECT * FROM file_operations WHERE id=?').get(id)!;
    for(const row of this.rows(id)){
      if(this.controller!.signal.aborted){this.save(row,'cancelled','prepared','未执行，原文件保留');continue;}
      const payload:Payload=JSON.parse(row.payload);
      try{
        this.current(payload,String(row.video_id));if(this.playing()===row.video_id)throw new Error('播放器仍打开该文件，请停止后重新预览');
        if(!sameInfo(payload.info,await inspectFile(row.source)))throw new Error('源文件在确认后变化，请刷新后重试');
        const proof=await nativeFileOperation<NativeProof>(this.root,{mode:'probe',source:row.source},undefined,this.controller!.signal);
        if(payload.proof&&(proof.identity!==payload.proof.identity||proof.stamp!==payload.proof.stamp))throw new Error('源文件身份已变化');payload.proof=proof;
        this.save(row,'running','ready',null,payload);this.checkpoint?.('ready');const args={source:row.source,target:row.target,identity:proof.identity,stamp:proof.stamp,parentIdentity:payload.parentIdentity};
        if(batch.kind==='exclude'){this.archive(row,payload,'excluded');continue;}
        if(batch.kind==='trash'){
          this.save(row,'running','recycling',null,payload);await this.trash(String(row.source));
          try{await fs.lstat(String(row.source));throw new Error('回收接口返回后原路径仍存在，需人工核对');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
          this.archive(row,payload,'trashed');continue;
        }
        const parent=await fs.realpath(path.dirname(String(row.target)));if(parent!==path.dirname(String(row.target)))throw new Error('目标目录位置变化，请重新预览');
        const space=await fs.statfs(parent,{bigint:true});if(payload.temporary&&space.bavail*space.bsize<BigInt(payload.info.size)+16n*1048576n)throw new Error('目标可用空间不足');
        if(payload.temporary){
          await nativeFileOperation<NativeResult>(this.root,{mode:'copy',...args,temporary:payload.temporary},this.stage(row,payload),this.controller!.signal);
          this.save(row,'running','copied',null,payload);this.checkpoint?.('before-source-removal');
          await nativeFileOperation<NativeResult>(this.root,{mode:'finish',...args,targetIdentity:payload.targetIdentity,hash:payload.hash},this.stage(row,payload),this.controller!.signal);
        }else await nativeFileOperation<NativeResult>(this.root,{mode:'move',...args},this.stage(row,payload),this.controller!.signal);
        this.checkpoint?.('before-index');await this.commitIndex(row,payload);
      }catch(error){
        // A rolled-back index transaction may have changed the in-memory row.
        // Recover from the last durable stage, never from that uncommitted state.
        Object.assign(row,this.database.db.prepare('SELECT * FROM file_operation_items WHERE id=?').get(row.id));
        const unsafe=!['prepared','ready'].includes(row.stage);this.save(row,unsafe?'review':this.controller!.signal.aborted?'cancelled':'failed',row.stage,message(error),JSON.parse(row.payload));
      }
    }
  }
  private archive(row:Row,payload:Payload,reason:'excluded'|'trashed'){
    this.database.transaction(()=>{this.database.db.prepare('INSERT OR REPLACE INTO exclusions VALUES(?,?,?,?,?,?,?)').run(row.video_id,payload.info.identity,payload.info.key,payload.info.fingerprint,payload.info.size,reason,new Date().toISOString());
      this.database.db.prepare('UPDATE videos SET archived=1,archive_reason=?,availability=? WHERE id=?').run(reason,reason==='trashed'?'missing':'available',row.video_id);
      this.save(row,'done',reason,null,payload,payload.info.size);});
  }
  private async commitIndex(row:Row,payload:Payload){
    const info=await inspectFile(String(row.target)),native=payload.temporary?await nativeFileOperation<NativeResult>(this.root,{mode:'inspect',source:row.target},undefined,this.controller?.signal):{proof:await nativeFileOperation<NativeProof>(this.root,{mode:'probe',source:row.target},undefined,this.controller?.signal)};
    if(!payload.temporary){if(native.proof.identity!==payload.proof!.identity||native.proof.stamp!==payload.proof!.stamp)throw new Error('移动后的文件身份或时间不匹配');}
    else if(!payload.hash||native.proof.identity!==payload.targetIdentity||native.hash!==payload.hash)throw new Error('移动目标完整内容或身份不匹配');
    if(info.fingerprint!==payload.info.fingerprint||info.size!==payload.info.size)throw new Error('移动结果与原内容不符');
    if(pathKey(String(row.source))!==pathKey(String(row.target))){try{await fs.lstat(String(row.source));throw new Error('源路径仍存在，不将操作记为完成');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}}
    const indexed=this.database.atPath(info.path);if(indexed&&indexed.id!==row.video_id)throw new Error('目标已被其他库内记录占用');
    this.current(payload,String(row.video_id));let owner=this.owner(info.path,info.volume);
    this.database.transaction(()=>{
      if(!owner&&payload.addSource&&payload.destination)owner=this.database.addSource(payload.destination,info.volume);
      this.database.db.prepare('UPDATE videos SET path=?,path_key=?,name=?,source_id=?,relative_path=?,identity=?,fingerprint=?,size=?,modified_ms=?,availability=\'available\' WHERE id=?')
        .run(info.path,info.key,info.name,owner,owner?path.relative(String(this.database.source(owner).path),info.path):'',info.identity,info.fingerprint,info.size,info.modifiedMs,row.video_id);
      this.database.db.prepare('INSERT INTO path_history(video_id,old_path,new_path,changed_at,reason) VALUES(?,?,?,?,?)').run(row.video_id,row.source,info.path,new Date().toISOString(),'file-operation:'+row.batch_id);
      this.save(row,'done','indexed',null,payload,info.size);
    });
  }
  cancel(id:string){if(id===this.activeId)this.controller?.abort();else throw new Error('该操作当前没有运行');}
  async settled(){await this.task;}
  async close(){this.clearPlans();this.controller?.abort();await this.task;}
  async recover(id:string,finish:boolean){
    if(this.running)throw new Error('请等待当前操作完成');const batch=this.database.db.prepare('SELECT * FROM file_operations WHERE id=?').get(id);if(!batch)throw new Error('操作记录不存在');
    if(finish&&batch.kind!=='move')throw new Error('此操作不能继续删除源文件');
    const work=async()=>{for(const row of this.rows(id).filter(row=>row.status==='review')){
      const payload:Payload=JSON.parse(row.payload);try{
        if(this.playing()===row.video_id)throw new Error('播放器仍打开该文件，请先停止');
        if(['rename','move'].includes(String(batch.kind))&&['moving','moved','verified','copied','deleting-source','source-removed'].includes(row.stage)){
          if(payload.temporary&&finish){
            try{await fs.lstat(String(row.source));}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;await this.commitIndex(row,payload);continue;}
            if(!payload.hash||!payload.targetIdentity||!payload.proof)throw new Error('目标尚未提交或缺少完整校验记录，现有文件保留');
            await nativeFileOperation<NativeResult>(this.root,{mode:'finish',source:row.source,target:row.target,identity:payload.proof.identity,stamp:payload.proof.stamp,targetIdentity:payload.targetIdentity,hash:payload.hash},this.stage(row,payload),this.controller!.signal);
          }
          await this.commitIndex(row,payload);
        }else if(batch.kind==='trash'&&row.stage==='recycling')throw new Error('回收结果不确定，请在 Windows 回收站核对；不会自动重试');
        else throw new Error('尚未完成原文件提交，所有现有文件保留；可结束记录后重新操作');
      }catch(error){Object.assign(row,this.database.db.prepare('SELECT * FROM file_operation_items WHERE id=?').get(row.id));this.save(row,'review',row.stage,message(error),JSON.parse(row.payload));}
    }};
    this.database.db.prepare("UPDATE file_operations SET status='running' WHERE id=?").run(id);this.launch(id,work);await this.settled();
  }
  abandon(id:string){if(this.running)throw new Error('请等待当前操作完成');this.database.transaction(()=>{for(const row of this.rows(id))if(row.status==='review')this.save(row,'abandoned',row.stage,'人工结束记录，所有现有文件保留');this.summarize(id);});this.notify();}
  async restore(id:string){
    const row=this.database.raw(id);if(!row||row.archive_reason!=='excluded')throw new Error('仅支持恢复“仅移出库”的记录');
    if(this.blocks(String(row.path)))throw new Error('文件有待核对操作');const info=await inspectFile(String(row.path));if(info.identity!==row.identity)throw new Error('原位置已是另一个文件，请重新导入新文件');
    this.database.upsert(info,row.source_id,String(row.id),null,String(row.added_at));this.notify();
  }
}
