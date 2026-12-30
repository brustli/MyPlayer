import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { RelocationPlan } from '../shared/types';
import { LibraryDatabase } from './library-database';
import { inspectFile,inside,pathKey,type FileInfo } from './file-info';
import { VIDEO_EXTENSIONS } from './state-store';
import { volumeInfo } from './volume-info';
type Row=Record<string,any>;
type Detail={public:RelocationPlan;before:string;infos:Map<string,FileInfo>;volume:string;guid:{guid:string;relative:string}|null;created:number};
export class Relocations {
  private plans=new Map<string,Detail>();
  constructor(private db:LibraryDatabase,private root:string,private dataDir:string){}
  private signature(kind:'source'|'file',id:string):string{
    const rows=kind==='source'?this.db.db.prepare('SELECT id,path,revision,identity,fingerprint,size,modified_ms,source_id,relative_path FROM videos WHERE source_id=? ORDER BY id').all(id):[this.db.raw(id)];
    return JSON.stringify([kind==='source'?this.db.source(id):null,rows]);
  }
  async prepare(kind:'source'|'file',id:string,target:string):Promise<RelocationPlan>{
    if(!['source','file'].includes(kind))throw new Error('无效重新定位类型');
    for(const [token,plan] of this.plans)if(Date.now()-plan.created>600000)this.plans.delete(token);
    if(this.plans.size>=16)throw new Error('重新定位请求过多，请稍后重试');
    const to=await fs.realpath(target);if(inside(this.dataDir,to)||inside(to,this.dataDir))throw new Error('不能关联应用资料或缓存目录');
    const before=this.signature(kind,id),infos=new Map<string,FileInfo>(),items:RelocationPlan['items']=[],problems:string[]=[];
    let rows:Row[],from:string,volume='',guid:Detail['guid']=null;
    if(kind==='source'){
      const source=this.db.source(id);from=String(source.path);const stat=await fs.stat(to,{bigint:true});if(!stat.isDirectory())throw new Error('请选择来源文件夹');
      if(source.scan_status==='scanning'||source.scan_status==='queued')throw new Error('请等待或停止当前扫描后重新定位');
      if(pathKey(to)!==pathKey(from)){
        const occupied=this.db.db.prepare('SELECT id FROM sources WHERE path_key=? AND id<>?').get(pathKey(to),id);if(occupied)throw new Error('目标已是另一个来源，不能合并');
        try{const original=await fs.stat(from,{bigint:true});if(original.isDirectory()&&original.dev.toString()===source.volume)throw new Error('原来源仍可访问，请将副本作为新来源添加');}
        catch(error){if(!['ENOENT','ENODEV','EIO','ENXIO'].includes((error as NodeJS.ErrnoException).code??''))throw error;}
      }
      volume=stat.dev.toString();guid=await volumeInfo(this.root,to);rows=this.db.db.prepare('SELECT * FROM videos WHERE source_id=? ORDER BY id').all(id);
    }else{
      const row=this.db.raw(id);if(!row)throw new Error('视频记录不存在');from=String(row.path);rows=[row];
      if(!VIDEO_EXTENSIONS.includes(path.extname(to).slice(1).toLowerCase()))throw new Error('请选择支持的视频文件');
      if(pathKey(from)!==pathKey(to)){
        try{const original=await inspectFile(from);if(original.identity===row.identity&&original.fingerprint===row.fingerprint)throw new Error('原文件仍可访问，不能把另一个副本合并进原记录');}
        catch(error){if(!['ENOENT','ENODEV','EIO','ENXIO'].includes((error as NodeJS.ErrnoException).code??''))throw error;}
      }
    }
    for(const row of rows){
      const file=kind==='source'?path.resolve(to,String(row.relative_path)):to;
      if(kind==='source'&&(!row.relative_path||!inside(to,file))){problems.push(`${row.name}：相对路径无效`);continue;}
      const occupied=this.db.atPath(file);if(occupied&&occupied.id!==row.id){problems.push(`${row.name}：目标已属于另一个视频记录`);continue;}
      try{
        const info=await inspectFile(file);if(kind==='source'&&!inside(to,info.path))throw new Error('目标通过链接超出了选定来源');
        const sameContent=info.fingerprint===row.fingerprint&&info.size===row.size;
        if(kind==='source'&&!sameContent){problems.push(`${row.name}：分段内容不匹配，不能批量关联`);continue;}
        const preserved=Boolean(info.identity&&info.identity===row.identity&&sameContent&&Math.abs(info.modifiedMs-row.modified_ms)<.01);
        infos.set(String(row.id),info);items.push({id:String(row.id),name:String(row.name),path:info.path,status:preserved?'preserved':'changed'});
      }catch(error){
        if(kind==='source'&&(error as NodeJS.ErrnoException).code==='ENOENT')items.push({id:String(row.id),name:String(row.name),path:file,status:'missing'});
        else problems.push(`${row.name}：${error instanceof Error?error.message:String(error)}`);
      }
    }
    if(this.signature(kind,id)!==before)throw new Error('核对期间视频库发生变化，请重新定位');
    const plan:RelocationPlan={token:randomUUID(),kind,id,from,to,matched:infos.size,preserved:items.filter(item=>item.status==='preserved').length,
      changed:items.filter(item=>item.status==='changed').length,missing:items.filter(item=>item.status==='missing').length,problems:problems.slice(0,20),items};
    this.plans.set(plan.token,{public:plan,before,infos,volume,guid,created:Date.now()});return plan;
  }
  async confirm(token:string,automatic=false):Promise<string|null>{
    const detail=this.plans.get(token);if(!detail||Date.now()-detail.created>600000)throw new Error('重新定位预案已过期，请重新选择');
    const plan=detail.public;if(plan.problems.length||!plan.matched)throw new Error('存在冲突或没有可核对的视频，请重新选择');
    if(automatic&&(plan.changed||!plan.preserved))throw new Error('证据不足，需要手动关联');
    if(this.signature(plan.kind,plan.id)!==detail.before)throw new Error('视频库已变化，请重新核对');
    if(plan.kind==='source'){
      const stat=await fs.stat(plan.to,{bigint:true});if(!stat.isDirectory()||stat.dev.toString()!==detail.volume)throw new Error('目标来源已变化');
      const source=this.db.source(plan.id);if(source.scan_status==='scanning'||source.scan_status==='queued')throw new Error('请停止扫描后重新核对');
    }
    for(const [id,expected] of detail.infos){const now=await inspectFile(expected.path);
      if(now.identity!==expected.identity||now.fingerprint!==expected.fingerprint||now.size!==expected.size||Math.abs(now.modifiedMs-expected.modifiedMs)>.01)throw new Error('目标文件已变化，请重新核对');
      const occupied=this.db.atPath(now.path);if(occupied&&occupied.id!==id)throw new Error('目标已被其他视频记录使用');
    }
    if(this.signature(plan.kind,plan.id)!==detail.before)throw new Error('视频库已变化，请重新核对');
    this.db.transaction(()=>{
      if(plan.kind==='source')this.db.db.prepare("UPDATE sources SET path=?,path_key=?,volume=?,volume_guid=?,volume_relative=?,status='online',scan_status='idle',error=NULL WHERE id=?")
        .run(plan.to,pathKey(plan.to),detail.volume,detail.guid?.guid??null,detail.guid?.relative??null,plan.id);
      for(const item of plan.items){
        const info=detail.infos.get(item.id),old=this.db.raw(item.id)!;
        let sourceId:string|null=plan.kind==='source'?plan.id:null;
        if(plan.kind==='file')for(const source of this.db.db.prepare('SELECT * FROM sources ORDER BY length(path) DESC').all())if(inside(String(source.path),item.path)&&source.volume===info?.volume){sourceId=String(source.id);break;}
        if(!info){
          this.db.db.prepare("UPDATE videos SET path=?,path_key=?,availability='missing' WHERE id=?").run(item.path,pathKey(item.path),item.id);continue;
        }
        const revision=old.revision,changed=item.status==='changed';
        this.db.db.prepare(`UPDATE videos SET path=?,path_key=?,name=?,source_id=?,relative_path=?,size=?,modified_ms=?,identity=?,fingerprint=?,availability='available',
          revision=revision+?,media_status=CASE WHEN ? THEN 'pending' ELSE media_status END,media_error=NULL,
          duration=CASE WHEN ? THEN 0 ELSE duration END,width=CASE WHEN ? THEN 0 ELSE width END,height=CASE WHEN ? THEN 0 ELSE height END WHERE id=?`)
          .run(info.path,info.key,info.name,sourceId,sourceId?path.relative(String(this.db.source(sourceId).path),info.path):'',info.size,info.modifiedMs,info.identity,info.fingerprint,
            Number(changed),Number(changed),Number(changed),Number(changed),Number(changed),item.id);
        this.db.db.prepare('INSERT INTO path_history(video_id,old_path,new_path,changed_at,reason) VALUES(?,?,?,?,?)')
          .run(item.id,old.path,info.path,new Date().toISOString(),automatic?'volume-guid-and-file-identity':changed?'manual-association-new-revision':'manual-file-identity');
        if(changed){this.db.db.prepare('UPDATE playback_records SET valid=0 WHERE video_id=?').run(item.id);
          this.db.db.prepare("UPDATE queue_items SET state='pending',completed_revision=NULL WHERE video_id=?").run(item.id);this.db.db.prepare('UPDATE queue_state SET revision=revision+1').run();}
        if(!changed&&this.db.raw(item.id)!.revision!==revision)throw new Error('关联修订不一致');
      }
    });this.plans.delete(token);return plan.kind==='source'?plan.id:null;
  }
  discard(token:string):void{this.plans.delete(token);}
  clear():void{this.plans.clear();}
}
