import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { CacheState, OpenedFile, PreviewAsset, PreviewManifest } from '../shared/types';
import { LibraryDatabase } from './library-database';
import { inspectFile } from './file-info';
import { MediaJobs, runMedia, cancelled } from './media-jobs';

type Row=Record<string,any>;
export function sampleTimes(duration: number): number[] {
  if(!Number.isFinite(duration)||duration<=0) return [];
  const count=Math.min(20,Math.max(1,Math.ceil(duration/2))),last=Math.max(0,duration-0.15);
  return Array.from({length:count},(_,index)=>Number((count===1?0:last*index/(count-1)).toFixed(3)));
}
export function clipStart(time: number,duration: number): number {
  return Math.floor(Math.max(0,Math.min(time,Math.max(0,duration-Math.min(8,duration))))*2)/2;
}
const scale='scale=640:360:force_original_aspect_ratio=decrease:force_divisible_by=2:reset_sar=1,pad=640:360:(ow-iw)/2:(oh-ih)/2:black';
function frameTime(output: string): number {
  const value=Number(/\bpts_time:([\d.eE+-]+)/.exec(output)?.[1]);
  if(!Number.isFinite(value)||value<0) throw new Error('无法核对截图的实际时间'); return value;
}
export class PreviewService {
  private owners=new Map<string,{pins:Set<string>;jobs:Set<string>}>();
  private tasks=new Map<string,{controller:AbortController;owners:Set<string>;promise:Promise<any>}>();
  private active: CacheState['active']=null;
  private cleaning=false;
  private initialization: Promise<void>;
  private readonly sql;
  private readonly cacheDir: string;
  private readonly protectedDir: string;
  private readonly ffmpeg: string;
  private readonly ffprobe: string;
  constructor(private database: LibraryDatabase,private dataDir: string,root: string,private jobs: MediaJobs,
    private verify:(id:string)=>Promise<OpenedFile>,private emit:()=>void) {
    this.sql=database.db; this.cacheDir=path.join(dataDir,'previews');this.protectedDir=path.join(dataDir,'user-covers');
    this.ffmpeg=path.join(root,'.tools/ffmpeg/bin/ffmpeg.exe');this.ffprobe=path.join(root,'.tools/ffmpeg/bin/ffprobe.exe');
    this.initialization=this.initialize(); void this.initialization.catch(()=>undefined);
  }
  async ready(): Promise<void> {await this.initialization;}
  private assetPath(row:Row): string {
    if(!/^[a-zA-Z0-9-]{1,100}\.(jpg|webm)$/.test(row.filename)) throw new Error('非法缓存文件');
    const base=row.protected?this.protectedDir:this.cacheDir,target=path.resolve(base,String(row.filename));
    if(path.dirname(target)!==path.resolve(base))throw new Error('非法缓存位置'); return target;
  }
  private coverPath(row:Row): string {
    if(!/^[a-zA-Z0-9-]{1,100}\.\d+\.jpg$/.test(row.filename))throw new Error('非法封面文件');
    return path.join(this.dataDir,'covers',String(row.filename));
  }
  private async initialize(): Promise<void> {
    await fs.mkdir(this.cacheDir,{recursive:true});await fs.mkdir(this.protectedDir,{recursive:true});
    for(const row of this.sql.prepare('SELECT * FROM preview_assets').all()) {
      try {await fs.access(this.assetPath(row));this.sql.prepare('UPDATE preview_assets SET available=1 WHERE id=?').run(row.id);}
      catch {if(row.protected)this.sql.prepare('UPDATE preview_assets SET available=0 WHERE id=?').run(row.id);else this.sql.prepare('DELETE FROM preview_assets WHERE id=?').run(row.id);}
    }
    const indexed=new Set(this.sql.prepare('SELECT filename FROM preview_assets WHERE protected=0').all().map(row=>String(row.filename)));
    for(const entry of await fs.readdir(this.cacheDir,{withFileTypes:true})) {
      if(entry.isFile()&&/^[a-zA-Z0-9.-]+\.(jpg|webm)$/.test(entry.name)&&!indexed.has(entry.name))await fs.unlink(path.join(this.cacheDir,entry.name)).catch(()=>undefined);
    }
    for(const row of this.sql.prepare('SELECT * FROM assets').all()) {
      try {const info=await fs.stat(this.coverPath(row));this.sql.prepare('UPDATE assets SET size=?,last_used=COALESCE(last_used,?) WHERE id=?').run(info.size,new Date().toISOString(),row.id);}
      catch {this.sql.prepare('DELETE FROM assets WHERE id=?').run(row.id);this.sql.prepare("UPDATE videos SET media_status='pending' WHERE id=? AND revision=? AND media_status='ready'").run(row.video_id,row.revision);}
    }
    await this.evict();this.emit();
  }
  state(): CacheState {
    const sizes=this.sql.prepare(`SELECT COALESCE(sum(CASE WHEN protected=0 AND kind='still' THEN size ELSE 0 END),0) AS images,
      COALESCE(sum(CASE WHEN kind='clip' THEN size ELSE 0 END),0) AS clips,
      COALESCE(sum(CASE WHEN protected=1 THEN size ELSE 0 END),0) AS protected FROM preview_assets WHERE available=1`).get()!;
    const limit=(key:string,fallback:number)=>Number(this.sql.prepare('SELECT value FROM metadata WHERE key=?').get(key)?.value??fallback);
    return {imageBytes:Number(sizes.images),clipBytes:Number(sizes.clips),protectedBytes:Number(sizes.protected),
      coverBytes:Number(this.sql.prepare('SELECT COALESCE(sum(size),0) AS size FROM assets').get()!.size),imageLimit:limit('image-budget',512*1048576),
      clipLimit:limit('clip-budget',2048*1048576),active:this.active?{...this.active}:null,queued:Math.max(0,this.tasks.size-(this.active?1:0))};
  }
  private owner(token:string) {if(this.cleaning)throw new Error('正在清理缓存，请稍后重试');let owner=this.owners.get(token);if(!owner){if(this.owners.size>=256)throw new Error('预览请求过多');owner={pins:new Set<string>(),jobs:new Set<string>()};this.owners.set(token,owner);}return owner;}
  private pin(token:string,id:string): void {this.owners.get(token)?.pins.add(id);this.sql.prepare('UPDATE preview_assets SET last_used=? WHERE id=?').run(new Date().toISOString(),id);}
  private pinned(id:string): boolean {return [...this.owners.values()].some(owner=>owner.pins.has(id));}
  private dto(row:Row): PreviewAsset {return {id:String(row.id),videoId:String(row.video_id),revision:Number(row.revision),kind:row.kind,
    time:Number(row.sample_time),duration:Number(row.duration),url:`myplayer://asset/${row.id}`,bytes:Number(row.size)};}
  private checked(id:string,revision:number): Row {const row=this.database.raw(id);if(!row||row.revision!==revision)throw new Error('视频内容已变化，请重新打开预览');return row;}
  private async usable(row:Row|undefined): Promise<Row|undefined> {
    if(!row||!row.available)return;
    try {await fs.access(this.assetPath(row));return row;}
    catch {if(row.protected)this.sql.prepare('UPDATE preview_assets SET available=0 WHERE id=?').run(row.id);else this.sql.prepare('DELETE FROM preview_assets WHERE id=?').run(row.id);}
  }
  private async join<T>(key:string,token:string,id:string,kind:'still'|'clip',work:(signal:AbortSignal,owners:Set<string>)=>Promise<T>):Promise<T> {
    const owner=this.owner(token);let task=this.tasks.get(key);
    // A rapid re-entry must start fresh work while an aborted predecessor is still unwinding.
    if(task?.controller.signal.aborted)task=undefined;
    if(!task) {
      const controller=new AbortController(),owners=new Set<string>();
      const promise=this.jobs.run(kind==='clip'?30:20,async signal=>{
        const timer=setTimeout(()=>controller.abort(),120000);
        this.active={videoId:id,kind,done:0,total:1};this.emit();
        try {return await work(signal,owners);}finally{clearTimeout(timer);this.active=null;this.emit();}
      },controller.signal).finally(()=>{if(this.tasks.get(key)?.controller===controller)this.tasks.delete(key);this.emit();});
      task={controller,owners,promise};this.tasks.set(key,task);void promise.catch(()=>undefined);
    }
    task.owners.add(token);owner.jobs.add(key);this.emit();
    const result=await task.promise;if(this.owners.get(token)!==owner)throw cancelled();return result;
  }
  async cancel(token:string):Promise<void> {
    const owner=this.owners.get(token);if(!owner)return;this.owners.delete(token);
    for(const key of owner.jobs){const task=this.tasks.get(key);if(task){task.owners.delete(token);if(!task.owners.size)task.controller.abort();}}
    await this.evict();this.emit();
  }
  async cancelAll():Promise<void> {for(const token of [...this.owners.keys()])await this.cancel(token);await Promise.allSettled([...this.tasks.values()].map(task=>task.promise));}
  private async media(id:string,revision:number,signal:AbortSignal):Promise<Row> {
    await this.verify(id);const row={...this.checked(id,revision)};
    if(signal.aborted)throw cancelled();
    if(!row.duration) {
      const output=await runMedia(this.ffprobe,['-v','error','-protocol_whitelist','file,pipe','-show_format','-show_streams','-of','json',row.path],signal);
      const metadata=JSON.parse(output.stdout),video=metadata.streams?.find((item:any)=>item.codec_type==='video'&&!item.disposition?.attached_pic);
      row.duration=Number(metadata.format?.duration??video?.duration);
      if(!video||!Number.isFinite(row.duration)||row.duration<=0)throw new Error('没有可预览的视频流或有效时长');
      this.sql.prepare('UPDATE videos SET duration=? WHERE id=? AND revision=?').run(row.duration,id,revision);
    }
    return row;
  }
  private async guard(row:Row,signal:AbortSignal):Promise<void> {
    if(signal.aborted)throw cancelled();const after=await inspectFile(row.path);this.checked(row.id,row.revision);
    if(after.identity!==row.identity||after.fingerprint!==row.fingerprint||after.size!==row.size||Math.abs(after.modifiedMs-row.modified_ms)>0.01)
      throw new Error('生成预览时文件发生变化，请刷新后重试');
    if(signal.aborted)throw cancelled();
  }
  private async store(row:Row,kind:'still'|'clip',requested:number,owners:Set<string>,signal:AbortSignal):Promise<Row> {
    const id=randomUUID(),filename=`${id}.${kind==='still'?'jpg':'webm'}`,target=this.assetPath({filename,protected:0}),temporary=target+'.tmp.'+(kind==='still'?'jpg':'webm');
    let committed=false;
    try {
      const common=['-nostdin','-hide_banner','-loglevel','info','-y','-protocol_whitelist','file,pipe','-copyts','-start_at_zero','-ss',String(requested),'-i',row.path,'-map','0:V:0','-an','-sn','-dn'];
      const output=await runMedia(this.ffmpeg,kind==='still'?[...common,'-frames:v','1','-vf',`${scale},showinfo`,'-threads','1','-filter_threads','1','-q:v','3',temporary]
        :[...common,'-t','8','-vf',`${scale},showinfo,setpts=PTS-STARTPTS,fps=15,format=yuv420p`,'-c:v','libvpx-vp9','-deadline','realtime',
          '-cpu-used','8','-crf','38','-b:v','0','-threads','1','-filter_threads','1','-row-mt','0','-map_metadata','-1','-map_chapters','-1','-f','webm',temporary],signal,45000);
      const time=frameTime(output.stderr),info=await fs.stat(temporary);let duration=0;
      if(kind==='clip') {
        const probe=JSON.parse((await runMedia(this.ffprobe,['-v','error','-show_format','-show_streams','-of','json',temporary],signal)).stdout);
        duration=Number(probe.format?.duration);
        if(!Number.isFinite(duration)||duration<=0||probe.streams?.some((item:any)=>item.codec_type==='audio'))throw new Error('静音预览片段校验失败');
        if(info.size>this.state().clipLimit)throw new Error('单段预览超过缓存预算，请增大动态缓存预算');
      }
      await this.guard(row,signal);await fs.rename(temporary,target);if(signal.aborted)throw cancelled();
      this.sql.prepare(`INSERT INTO preview_assets(id,video_id,revision,kind,requested_time,sample_time,duration,filename,size,last_used)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).run(id,row.id,row.revision,kind,requested,time,duration,filename,info.size,new Date().toISOString());
      committed=true;for(const token of owners)this.pin(token,id);await this.evict();this.emit();
      return this.sql.prepare('SELECT * FROM preview_assets WHERE id=?').get(id)!;
    } finally {await fs.unlink(temporary).catch(()=>undefined);if(!committed)await fs.unlink(target).catch(()=>undefined);}
  }
  async manifest(id:string,revision:number,token:string,generate:boolean):Promise<PreviewManifest> {
    this.owner(token);await this.ready();if(!this.owners.has(token)||this.cleaning)throw cancelled();this.checked(id,revision);
    if(generate)await this.join(`still:${id}:${revision}`,token,id,'still',async(signal,owners)=>{
      const row=await this.media(id,revision,signal),times=sampleTimes(row.duration);this.active!.total=times.length;this.emit();
      for(const time of times) {
        if(signal.aborted)throw cancelled();
        const cached=await this.usable(this.sql.prepare("SELECT * FROM preview_assets WHERE video_id=? AND revision=? AND kind='still' AND requested_time=? AND parameters=1").get(id,revision,time));
        if(cached){for(const owner of owners)this.pin(owner,String(cached.id));}else await this.store(row,'still',time,owners,signal);
        this.active!.done++;this.emit();
      }
    });
    const row=this.checked(id,revision),samples=[];
    for(const asset of this.sql.prepare("SELECT * FROM preview_assets WHERE video_id=? AND revision=? AND kind='still' AND parameters=1 ORDER BY sample_time").all(id,revision)) {
      const valid=await this.usable(asset);if(valid){this.pin(token,String(valid.id));samples.push(this.dto(valid));}
    }
    if(!this.owners.has(token))throw cancelled();const planned=sampleTimes(row.duration).length;
    return {videoId:id,revision,samples,planned,complete:planned>0&&samples.length>=planned};
  }
  async clip(id:string,revision:number,time:number,token:string):Promise<PreviewAsset> {
    this.owner(token);await this.ready();if(!this.owners.has(token)||this.cleaning)throw cancelled();const initial=this.checked(id,revision);
    const find=async(start:number)=>this.usable(this.sql.prepare("SELECT * FROM preview_assets WHERE video_id=? AND revision=? AND kind='clip' AND requested_time=? AND parameters=1").get(id,revision,start));
    let row=await find(clipStart(time,initial.duration));
    if(!row)row=await this.join(`clip:${id}:${revision}:${Math.floor(time*2)/2}`,token,id,'clip',async(signal,owners)=>{
      const video=await this.media(id,revision,signal),start=clipStart(time,video.duration);
      const cached=await find(start);if(cached){for(const owner of owners)this.pin(owner,String(cached.id));return cached;}
      const asset=await this.store(video,'clip',start,owners,signal);this.active!.done=1;return asset;
    });
    if(!this.owners.has(token))throw cancelled();this.pin(token,String(row.id));return this.dto(row);
  }
  async assetFile(id:string):Promise<{path:string;mime:string}|null> {
    await this.ready();const row=await this.usable(this.sql.prepare('SELECT * FROM preview_assets WHERE id=?').get(id));
    if(!row||this.database.raw(String(row.video_id))?.revision!==row.revision)return null;
    this.sql.prepare('UPDATE preview_assets SET last_used=? WHERE id=?').run(new Date().toISOString(),id);
    return {path:this.assetPath(row),mime:row.kind==='clip'?'video/webm':'image/jpeg'};
  }
  async chooseCover(id:string):Promise<void> {
    await this.ready();if(this.cleaning)throw new Error('正在清理缓存，请稍后重试');const sample=await this.usable(this.sql.prepare("SELECT * FROM preview_assets WHERE id=? AND kind='still'").get(id));
    if(!sample)throw new Error('截图缓存已清理，请重新生成');this.checked(sample.video_id,sample.revision);
    const existing=this.sql.prepare("SELECT * FROM preview_assets WHERE video_id=? AND revision=? AND kind='cover' AND requested_time=?").get(sample.video_id,sample.revision,sample.requested_time);
    let cover=await this.usable(existing);
    if(!cover) {
      const assetId=existing?.id??randomUUID(),filename=`${assetId}.jpg`,target=this.assetPath({filename,protected:1});
      await fs.copyFile(this.assetPath(sample),target);this.checked(sample.video_id,sample.revision);
      this.sql.prepare(`INSERT INTO preview_assets(id,video_id,revision,kind,requested_time,sample_time,filename,size,protected,last_used)
        VALUES(?,?,?,'cover',?,?,?,?,1,?) ON CONFLICT(id) DO UPDATE SET available=1`).run(assetId,sample.video_id,sample.revision,sample.requested_time,sample.sample_time,filename,sample.size,new Date().toISOString());
      cover=this.sql.prepare('SELECT * FROM preview_assets WHERE id=?').get(assetId)!;
    }
    this.sql.prepare(`INSERT INTO cover_choices VALUES(?,?,?) ON CONFLICT(video_id,revision) DO UPDATE SET asset_id=excluded.asset_id`)
      .run(sample.video_id,sample.revision,cover.id);this.emit();
  }
  async resetCover(id:string):Promise<void> {await this.ready();const row=this.database.raw(id);if(!row)throw new Error('视频不存在');this.sql.prepare('DELETE FROM cover_choices WHERE video_id=? AND revision=?').run(id,row.revision);this.emit();}
  async limits(imageMiB:number,clipMiB:number):Promise<void> {
    if(![imageMiB,clipMiB].every(value=>Number.isSafeInteger(value)&&value>=1&&value<=32768))throw new Error('缓存预算需为 1 到 32768 MiB');
    await this.ready();this.sql.prepare("INSERT INTO metadata VALUES('image-budget',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(imageMiB*1048576));
    this.sql.prepare("INSERT INTO metadata VALUES('clip-budget',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(clipMiB*1048576));await this.evict();this.emit();
  }
  async evict():Promise<void> {
    const state=this.state();let images=state.imageBytes+state.coverBytes,clips=state.clipBytes;
    for(const row of this.sql.prepare('SELECT * FROM preview_assets WHERE protected=0 ORDER BY last_used,id').all()) {
      if(this.pinned(String(row.id))||(row.kind==='clip'?clips<=state.clipLimit:images<=state.imageLimit))continue;
      try {await fs.unlink(this.assetPath(row));}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')continue;}
      this.sql.prepare('DELETE FROM preview_assets WHERE id=?').run(row.id);if(row.kind==='clip')clips-=Number(row.size);else images-=Number(row.size);
    }
    for(const row of this.sql.prepare('SELECT * FROM assets WHERE protected=0 ORDER BY last_used,id').all()) {
      if(images<=state.imageLimit)break;
      try {await fs.unlink(this.coverPath(row));}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')continue;}
      this.sql.prepare('DELETE FROM assets WHERE id=?').run(row.id);images-=Number(row.size);
    }
  }
  async clear(includeCovers:boolean):Promise<void> {
    await this.ready();if(this.cleaning)throw new Error('正在清理缓存');this.cleaning=true;
    try {await this.cancelAll();
    for(const row of this.sql.prepare('SELECT * FROM preview_assets WHERE protected=0').all()) {
      try{await fs.unlink(this.assetPath(row));}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw new Error('缓存正在使用，请停止预览后重试');}
      this.sql.prepare('DELETE FROM preview_assets WHERE id=?').run(row.id);
    }
    if(includeCovers)for(const row of this.sql.prepare('SELECT * FROM assets WHERE protected=0').all()) {
      await fs.unlink(this.coverPath(row)).catch(error=>{if(error.code!=='ENOENT')throw error;});
      this.sql.prepare('DELETE FROM assets WHERE id=?').run(row.id);
      this.sql.prepare("UPDATE videos SET media_status='pending' WHERE id=? AND revision=? AND media_status='ready'").run(row.video_id,row.revision);
    }
    this.emit();}finally{this.cleaning=false;}
  }
}
