import { parentPort, workerData } from 'node:worker_threads';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { OpenedFile, LibrarySnapshot } from '../shared/types';
import { LibraryDatabase } from './library-database';
import { inspectFile, inside, type FileInfo } from './file-info';
import { VIDEO_EXTENSIONS } from './state-store';
import { MediaJobs, runMedia } from './media-jobs';
import { PreviewService } from './preview-service';
import { SourceMonitor } from './source-monitor';
import { Relocations } from './relocation';
import { volumeInfo,findVolumeRoot } from './volume-info';
import {FileOperations} from './file-operations';

const options = workerData as { root: string; dataDir: string; legacy: OpenedFile[]; autoScan: boolean; mediaEnabled: boolean };
const database = new LibraryDatabase(path.join(options.dataDir, 'library.sqlite'));
database.migrate(options.legacy);
const sql = database.db;
const covers = path.join(options.dataDir, 'covers');
let closed = false, paused = sql.prepare("SELECT value FROM metadata WHERE key='media-paused'").get()?.value === 'true';
let activeMedia: string | null = null, playingVolume: string | null = null,playingId:string|null=null,operationBusy=false;
let nativeSequence=0;
const nativeWait=new Map<number,{resolve:()=>void;reject:(error:Error)=>void}>();
function trash(file:string):Promise<void>{return new Promise((resolve,reject)=>{const id=++nativeSequence;nativeWait.set(id,{resolve,reject});parentPort!.postMessage({event:'trash',id,path:file});});}
let scanTask: Promise<void> | undefined, mediaTask: Promise<void> | undefined;
let coverAbort: AbortController | undefined;
const jobs=new MediaJobs();
let publishTimer: NodeJS.Timeout | undefined;
const scanQueue = new Set<string>(), cancelled = new Set<string>();
const dirtySources=new Set<string>(),automaticScans=new Set<string>(),suspendedSources=new Set<string>();
const stableFiles=new Map<string,{size:bigint;mtime:bigint;first:number}>(),retryTimers=new Map<string,ReturnType<typeof setTimeout>>();
const inFlight = new Set<Promise<unknown>>();
let collecting: Promise<unknown> = Promise.resolve();
const ffprobe = path.join(options.root, '.tools/ffmpeg/bin/ffprobe.exe');
const ffmpeg = path.join(options.root, '.tools/ffmpeg/bin/ffmpeg.exe');
let toolsError: string | null = null;
let mediaGeneration = 0;
const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);
const pending = (): number => Number(sql.prepare("SELECT count(*) n FROM videos WHERE media_status='pending' AND availability='available' AND archived=0").get()!.n);
const preview=new PreviewService(database,options.dataDir,options.root,jobs,id=>request('verify',[id]) as Promise<OpenedFile>,()=>publish());
const relocations=new Relocations(database,options.root,options.dataDir);
const fileOperations=new FileOperations(database,options.root,options.dataDir,()=>playingId,()=>publish(),async work=>{
  const previousSources=new Set(snapshot().sources.map(source=>source.id));operationBusy=true;mediaGeneration++;coverAbort?.abort();
  try{await preview.cancelAll();await mediaTask;await serial(work);}
  finally{operationBusy=false;startMedia();void monitor.tick();for(const source of snapshot().sources){if(!previousSources.has(source.id))queueScan(source.id);else if(monitor.enabled&&!suspendedSources.has(source.id))queueScan(source.id,true);}publish();}
},trash);
for(const row of sql.prepare("SELECT key FROM metadata WHERE key LIKE 'watch-paused:%' AND value='true'").all())suspendedSources.add(String(row.key).slice(13));
const monitor=new SourceMonitor(()=>sql.prepare('SELECT id,path FROM sources').all().map(row=>({id:String(row.id),path:String(row.path)})),id=>{if(!closed)queueScan(id,true);},reconnect,()=>publish());
const snapshot = (): LibrarySnapshot => {
  const value=database.snapshot({paused,pending:pending(),active:activeMedia,error:toolsError});
  return {...value,sources:value.sources.map(source=>({...source,watchStatus:suspendedSources.has(source.id)?'paused':monitor.status(source.id)})),cache:preview.state(),monitoring:monitor.enabled};
};
function serial<T>(work:()=>Promise<T>):Promise<T>{const operation=collecting.catch(()=>undefined).then(work);collecting=operation;return operation;}
async function reconnect(id:string):Promise<void>{
  if(closed||suspendedSources.has(id))return;const source=database.source(id);
  if(!source.volume_guid||source.volume_relative===null||['queued','scanning'].includes(source.scan_status))return;
  try{const current=await fs.stat(String(source.path),{bigint:true});if(current.isDirectory()&&current.dev.toString()===source.volume)return;}catch{}
  const target=await findVolumeRoot(options.root,String(source.volume_guid),String(source.volume_relative));if(!target||closed)return;
  await serial(async()=>{if(closed)return;let token:string|undefined;
    try{const plan=await relocations.prepare('source',id,target);token=plan.token;if(closed)return;await relocations.confirm(token,true);publish();}
    catch{/* Ambiguous/reformatted sources require the user's explicit relocation review. */}
    finally{if(token)relocations.discard(token);}
  });
}
async function stable(file:string):Promise<boolean>{
  const stat=await fs.stat(file,{bigint:true}),row=database.atPath(file);
  if(row&&row.size===Number(stat.size)&&Math.abs(row.modified_ms-Number(stat.mtimeNs)/1e6)<.01&&row.identity===`${stat.dev}:${stat.ino}:${stat.birthtimeNs}`)return true;
  const previous=stableFiles.get(file);
  if(previous&&previous.size===stat.size&&previous.mtime===stat.mtimeNs&&Date.now()-previous.first>=1000)return true;
  if(!previous||previous.size!==stat.size||previous.mtime!==stat.mtimeNs)stableFiles.set(file,{size:stat.size,mtime:stat.mtimeNs,first:Date.now()});
  if(stableFiles.size>4000)stableFiles.delete(stableFiles.keys().next().value!);return false;
}
function publish(immediate = false): void {
  if (closed) return;
  if (immediate) { if (publishTimer) clearTimeout(publishTimer); publishTimer = undefined; parentPort!.postMessage({ event: 'snapshot', value: snapshot() }); return; }
  if (publishTimer) return;
  publishTimer = setTimeout(() => { publishTimer = undefined; if (!closed) publish(true); }, 150);
}
async function exists(file: string): Promise<boolean> {
  try { await fs.stat(file); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}
async function matching(info: FileInfo): Promise<string | null> {
  const atPath = database.atPath(info.path);
  if (atPath && (atPath.identity === null || atPath.identity === info.identity)) return String(atPath.id);
  if (!info.identity) return null;
  const matches = database.identityCandidates(info.identity);
  const absent = [];
  for (const row of matches) {
    // Hard links / separate paths are retained as distinct records; inaccessible old
    // paths are ambiguous and do not authorize reassociation.
    try { if (!(await exists(String(row.path)))) absent.push(row); } catch { /* keep separate */ }
  }
  return absent.length === 1 ? String(absent[0].id) : null;
}
function collect(file: string, sourceId: string | null = null, run: string | null = null, batch = new Date().toISOString()): Promise<string> {
  const operation = collecting.catch(() => undefined).then(() => collectOne(file,sourceId,run,batch));
  collecting = operation; return operation;
}
async function collectOne(file: string, sourceId: string | null, run: string | null, batch: string): Promise<string> {
  if (closed) throw new Error('视频库正在退出');
  if(fileOperations.blocks(file))throw new Error('文件有正在执行或待核对的操作，暂缓扫描');
  const info = await inspectFile(file);
  if (closed) throw new Error('视频库正在退出');
  if (!VIDEO_EXTENSIONS.includes(path.extname(info.path).slice(1).toLowerCase())) throw new Error('请选择支持的视频文件');
  if (sourceId && !inside(String(database.source(sourceId).path), info.path)) throw new Error('文件实际位置超出添加的来源');
  const matched=await matching(info),excluded=database.excluded(info,matched);if(excluded){if(run)sql.prepare('UPDATE videos SET seen_run=? WHERE id=?').run(run,excluded);return excluded;}
  const id = database.upsert(info,sourceId,matched,run,batch);
  publish(); return id;
}
function startScans(): void {
  if (closed || scanTask) return;
  scanTask = (async () => {
    while (scanQueue.size && !closed) {
      const id = scanQueue.values().next().value!; scanQueue.delete(id);
      await scan(id,automaticScans.delete(id));
      if(dirtySources.delete(id)&&!closed&&!suspendedSources.has(id))queueScan(id,true);
    }
  })().catch(error => parentPort!.postMessage({ event: 'diagnostic', value: errorMessage(error) }))
    .finally(() => { scanTask = undefined; if (!closed) { startMedia(); publish(); if (scanQueue.size) startScans(); } });
}
function queueScan(id: string,automatic=false): void {
  if(closed||automatic&&(!monitor.enabled||suspendedSources.has(id)))return;
  const source = database.source(id);
  if(automatic&&!scanQueue.has(id))automaticScans.add(id);else if(!automatic)automaticScans.delete(id);
  if (source.scan_status === 'scanning') {dirtySources.add(id);return;}
  cancelled.delete(id); scanQueue.add(id);
  sql.prepare("UPDATE sources SET scan_status='queued',error=NULL WHERE id=?").run(id);
  startScans(); publish();
}
async function scan(id: string,automatic=false): Promise<void> {
  const source = database.source(id), run = randomUUID(), batch = new Date().toISOString();
  let count = 0, complete = true, sourceReady = false,writing=false;
  const errors: string[] = [];
  sql.prepare("UPDATE sources SET scan_status='scanning',scanned=0,error=NULL WHERE id=?").run(id);
  sql.prepare("INSERT INTO scan_runs(id,source_id,started_at,status) VALUES(?,?,?,'running')").run(run,id,batch);
  publish(true);
  try {
    const info = await fs.stat(String(source.path), { bigint: true });
    if (!info.isDirectory()) throw new Error('来源路径现在不是文件夹');
    if (info.dev.toString() !== source.volume) throw new Error('当前磁盘身份与原来源不一致，请重新核对来源');
    sourceReady = true;
    sql.prepare("UPDATE sources SET status='online' WHERE id=?").run(id);
    const stack = [String(source.path)];
    while (stack.length && !closed && !cancelled.has(id)) {
      const directory = stack.pop()!;
      let entries;
      try { entries = await fs.readdir(directory, { withFileTypes: true }); }
      catch (error) { complete = false; errors.push(`${directory}: ${errorMessage(error)}`); continue; }
      entries.sort((a,b) => a.name.localeCompare(b.name,'zh-CN',{ numeric: true }));
      for (const entry of entries) {
        if (closed || cancelled.has(id)) break;
        const file = path.join(directory, entry.name);
        // Junctions/symlinks must not silently expand the user's selected scope.
        if (entry.isSymbolicLink()) { complete = false; errors.push(`跳过链接目录/文件：${file}`); continue; }
        if (entry.isDirectory()) { stack.push(file); continue; }
        if (!entry.isFile() || !VIDEO_EXTENSIONS.includes(path.extname(file).slice(1).toLowerCase())) continue;
        try {if(automatic&&!await stable(file)){complete=false;writing=true;continue;}await collect(file,id,run,batch); }
        catch (error) { complete = false; errors.push(`${file}: ${errorMessage(error)}`); }
        count++;
        sql.prepare('UPDATE sources SET scanned=? WHERE id=?').run(count,id);
        if (count % 20 === 0) { publish(); startMedia(); await new Promise(resolve => setImmediate(resolve)); }
      }
    }
    // Check the source again before committing any missing-file inference.
    const after = await fs.stat(String(source.path), { bigint: true });
    if (!after.isDirectory() || after.dev.toString() !== source.volume) throw new Error('扫描期间来源断开或改变');
    if(writing)errors.push('正在等待新增或修改文件写入趋稳，稍后自动核对');
    const interrupted = closed || cancelled.has(id);
    const status = interrupted ? 'cancelled' : complete ? 'completed' : 'error';
    database.transaction(() => {
      if (complete && !interrupted) sql.prepare("UPDATE videos SET availability='missing' WHERE source_id=? AND (seen_run IS NULL OR seen_run<>?)").run(id,run);
      sql.prepare('UPDATE sources SET scan_status=?,last_scan=?,error=?,scanned=? WHERE id=?')
        .run(status,complete && !interrupted ? new Date().toISOString() : source.last_scan,interrupted ? '扫描已停止，可刷新继续' : errors.slice(0,3).join('\n') || null,count,id);
      sql.prepare('UPDATE scan_runs SET finished_at=?,status=?,scanned=?,error=? WHERE id=?')
        .run(new Date().toISOString(),status,count,errors.slice(0,3).join('\n') || null,run);
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    let volumeOnline = true;
    try { await fs.stat(path.parse(String(source.path)).root); } catch { volumeOnline = false; }
    const status = !volumeOnline && ['ENOENT','ENODEV','EIO','ENXIO'].includes(code ?? '') ? 'offline' : 'error';
    const message = `${sourceReady ? '扫描未完成' : '来源无法读取'}：${errorMessage(error)}`;
    sql.prepare("UPDATE sources SET status=?,scan_status='error',error=?,scanned=? WHERE id=?").run(status,message,count,id);
    sql.prepare("UPDATE scan_runs SET finished_at=?,status='error',scanned=?,error=? WHERE id=?").run(new Date().toISOString(),count,message,run);
  } finally {
    cancelled.delete(id);publish();
    if(writing&&!closed&&monitor.enabled&&!suspendedSources.has(id)){
      const prior=retryTimers.get(id);if(prior)clearTimeout(prior);
      const timer=setTimeout(()=>{retryTimers.delete(id);queueScan(id,true);},1500);timer.unref();retryTimers.set(id,timer);
    }
  }
}
async function command(executable: string, args: string[], signal:AbortSignal, timeout = 25000): Promise<string> {
  return (await runMedia(executable,args,signal,timeout)).stdout;
}
function startMedia(): void {
  if (closed || paused || operationBusy || mediaTask || !options.mediaEnabled || toolsError) return;
  mediaTask = (async () => {
    await preview.ready();
    await fs.mkdir(covers,{ recursive: true });
    try { await fs.access(ffprobe); await fs.access(ffmpeg); }
    catch { toolsError = '缺少 FFmpeg / ffprobe，请运行 start.cmd 准备环境'; publish(); return; }
    while (!closed && !paused && !operationBusy) {
      const candidates = sql.prepare(`SELECT v.* FROM videos v LEFT JOIN sources s ON s.id=v.source_id
        WHERE v.media_status='pending' AND v.availability='available' AND v.archived=0 AND (s.status='online' OR v.source_id IS NULL)
        ORDER BY v.added_at DESC`).all();
      const row = candidates.find(item => !playingVolume || !String(item.identity ?? '').startsWith(playingVolume + ':'));
      if (!row) break;
      activeMedia = String(row.id);
      const generation = mediaGeneration;
      sql.prepare("UPDATE videos SET media_status='processing' WHERE id=?").run(row.id); publish();
      const filename = `${row.id}.${row.revision}.jpg`, target = path.join(covers, filename);
      const temporary = target + '.tmp.jpg';
      const controller=new AbortController();coverAbort=controller;
      try {
        await jobs.run(0,async signal=>{
        if(paused||closed||operationBusy)throw new Error('封面任务已暂停');
        const before = await inspectFile(String(row.path));
        if (before.fingerprint !== row.fingerprint) {
          await collect(String(row.path),row.source_id as string | null);
          sql.prepare("UPDATE videos SET media_status='pending' WHERE id=? AND media_status='processing'").run(row.id);
          return;
        }
        const raw = JSON.parse(await command(ffprobe,['-v','error','-protocol_whitelist','file,pipe','-show_format','-show_streams','-of','json',String(row.path)],signal));
        const video = raw.streams?.find((stream: any) => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
        if (!video) throw new Error('文件中没有可读取的视频流');
        const duration = Math.max(0, Number(raw.format?.duration ?? video.duration) || 0);
        let sampleTime = duration > 0 ? Math.min(duration * 0.15, 60, Math.max(0,duration - 0.15)) : 0;
        const rotation = Number(video.tags?.rotate ?? video.side_data_list?.find((item: any) => typeof item.rotation === 'number')?.rotation ?? 0);
        const rotated = Math.abs(rotation % 180) > 45;
        let width = Number(video.width) || 0, height = Number(video.height) || 0;
        if (rotated) [width,height] = [height,width];
        const extract = async (position: number) => command(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-y',
          '-protocol_whitelist','file,pipe','-ss',String(position),'-i',String(row.path),'-map',`0:${video.index}`,'-frames:v','1','-an',
          '-vf','blackframe=amount=98:threshold=24,metadata=mode=print:key=lavfi.blackframe.pblack:file=-,scale=960:540:force_original_aspect_ratio=decrease:force_divisible_by=2:reset_sar=1,pad=960:540:(ow-iw)/2:(oh-ih)/2:black',
          '-threads','1','-filter_threads','1','-q:v','3',temporary],signal);
        let extracted=false,lastError:unknown;
        for(const position of [...new Set([sampleTime,duration*0.4,duration*0.7,0].map(value=>Math.max(0,Math.min(value,Math.max(0,duration-0.15)))))]) {
          try {const output=await extract(position);await fs.access(temporary);sampleTime=position;extracted=true;if(Number(/lavfi.blackframe.pblack=(\d+)/.exec(output)?.[1]??0)<98)break;}
          catch(error){if(signal.aborted||paused||closed)throw error;lastError=error;}
        }
        if(!extracted)throw lastError??new Error('无法生成封面');
        const after = await inspectFile(String(row.path));
        if (after.fingerprint !== before.fingerprint || after.identity !== before.identity || after.modifiedMs !== before.modifiedMs) throw new Error('生成封面时文件变化，请刷新后重试');
        const current = database.raw(String(row.id));
        if (!current || current.revision !== row.revision || current.fingerprint !== row.fingerprint || signal.aborted) return;
        await fs.rename(temporary,target);
        const assetSize=(await fs.stat(target)).size;
        database.transaction(() => {
          sql.prepare(`UPDATE videos SET duration=?,width=?,height=?,media_status='ready',media_error=NULL WHERE id=? AND revision=?`)
            .run(duration,width,height,row.id,row.revision);
          sql.prepare(`INSERT INTO assets(id,video_id,revision,filename,sample_time,size,last_used) VALUES(?,?,?,?,?,?,?)
            ON CONFLICT(video_id,revision) DO UPDATE SET filename=excluded.filename,sample_time=excluded.sample_time,size=excluded.size,last_used=excluded.last_used`)
            .run(randomUUID(),row.id,row.revision,filename,sampleTime,assetSize,new Date().toISOString());
        });
        await preview.evict();
        },controller.signal);
      } catch (error) {
        sql.prepare('UPDATE videos SET media_status=?,media_error=? WHERE id=? AND revision=?')
          .run(paused || closed || generation !== mediaGeneration ? 'pending' : 'error',paused || closed || generation !== mediaGeneration ? null : errorMessage(error),row.id,row.revision);
      } finally {
        if(coverAbort===controller)coverAbort=undefined;
        await fs.unlink(temporary).catch(() => undefined); activeMedia = null; publish();
      }
    }
  })().catch(error => { toolsError = errorMessage(error); publish(); })
    .finally(() => { mediaTask = undefined; if (!closed) publish(); });
}
async function request(method: string, args: any[]): Promise<unknown> {
  switch (method) {
    case 'organization:set':return database.organize(args[0],args[1],args[2]);
    case 'organization:tag':return database.tagVideos(args[0],args[1],args[2]);
    case 'source:monitor':{
      if(typeof args[0]!=='boolean')throw new Error('无效自动同步设置');
      sql.prepare("INSERT INTO metadata VALUES('source-monitor',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(args[0]));
      if(args[0]){suspendedSources.clear();sql.prepare("DELETE FROM metadata WHERE key LIKE 'watch-paused:%'").run();}
      else{
        dirtySources.clear();for(const id of automaticScans){if(scanQueue.delete(id))sql.prepare("UPDATE sources SET scan_status='cancelled',error='自动同步已暂停' WHERE id=? AND scan_status='queued'").run(id);}automaticScans.clear();
      }
      monitor.set(args[0]);return;
    }
    case 'file:prepare':return serial(()=>fileOperations.prepare(args[0],args[1],args[2],args[3]));
    case 'file:start':return fileOperations.start(args[0],args[1]);
    case 'file:cancel':return fileOperations.cancel(args[0]);
    case 'file:discard':return fileOperations.discard(args[0]);
    case 'file:clear-plans':return fileOperations.clearPlans();
    case 'file:recover':return fileOperations.recover(args[0],args[1]);
    case 'file:abandon':return serial(async()=>fileOperations.abandon(args[0]));
    case 'file:restore':return serial(()=>fileOperations.restore(args[0]));
    case 'file:reveal':{const row=database.raw(args[0]);if(!row||row.archive_reason==='trashed')throw new Error('原文件当前不可定位');const info=await inspectFile(String(row.path));if(info.identity!==row.identity)throw new Error('原路径已被另一文件替换');return info.path;}
    case 'relocation:prepare':if(fileOperations.running||args[0]==='file'&&fileOperations.blocks(String(database.raw(args[1])?.path)))throw new Error('请先完成文件操作核对');return serial(()=>relocations.prepare(args[0],args[1],args[2]));
    case 'relocation:cancel':relocations.discard(args[0]);return;
    case 'relocation:cancel-all':relocations.clear();return;
    case 'relocation:confirm':{
      if(fileOperations.running||database.operations().some(operation=>operation.status==='review'))throw new Error('请先完成文件操作核对');
      const id=await serial(()=>relocations.confirm(args[0]));if(id){suspendedSources.delete(id);sql.prepare('DELETE FROM metadata WHERE key=?').run('watch-paused:'+id);queueScan(id);}void monitor.tick();startMedia();return;
    }
    case 'preview:manifest': return preview.manifest(args[0],args[1],args[2],args[3]);
    case 'preview:clip': return preview.clip(args[0],args[1],args[2],args[3]);
    case 'preview:cancel': return preview.cancel(args[0]);
    case 'preview:cancel-all': return preview.cancelAll();
    case 'preview:cover': return preview.chooseCover(args[0]);
    case 'preview:reset-cover': return preview.resetCover(args[0]);
    case 'cache:limits': return preview.limits(args[0],args[1]);
    case 'cache:clear': {
      if(args[0]){paused=true;mediaGeneration++;coverAbort?.abort();sql.prepare("INSERT INTO metadata VALUES('media-paused','true') ON CONFLICT(key) DO UPDATE SET value='true'").run();await mediaTask;}
      return preview.clear(args[0]);
    }
    case 'cache:asset': return preview.assetFile(args[0]);
    case 'cover:touch': sql.prepare('UPDATE assets SET last_used=? WHERE video_id=? AND revision=?').run(new Date().toISOString(),args[0],args[1]);return;
    case 'add': { const id = await collect(args[0]); startMedia(); return snapshot().files.find(file => file.id === id); }
    case 'verify': {
      const row = database.raw(args[0]); if (!row) throw new Error('未找到这个视频');
      if(row.archived)throw new Error('该记录已移出库，请先恢复排除');
      if(fileOperations.blocks(String(row.path)))throw new Error('文件有正在执行或待核对的操作');
      if (row.source_id) {
        const source = database.source(row.source_id);
        let info;
        try { info = await fs.stat(String(source.path),{ bigint: true }); }
        catch {
          sql.prepare("UPDATE sources SET status='error',error='来源当前无法访问，请检查磁盘连接并刷新' WHERE id=?").run(source.id);
          throw new Error('来源当前无法访问，请检查磁盘连接并刷新');
        }
        if (info.dev.toString() !== source.volume) {
          sql.prepare("UPDATE sources SET status='error',error='磁盘身份变化，请先核对来源' WHERE id=?").run(source.id);
          throw new Error('磁盘身份变化，请先核对来源');
        }
      }
      let id;
      try { id = await collect(String(row.path),row.source_id); }
      catch (error) {
        sql.prepare("UPDATE videos SET availability='unverified' WHERE id=?").run(row.id);
        throw new Error(`视频当前无法读取：${errorMessage(error)}`);
      }
      if (id !== row.id) throw new Error('原路径已被另一文件替换，请选择新的记录');
      return snapshot().files.find(file => file.id === id);
    }
    case 'progress': database.progress(args[0],args[1],args[2],args[3]); publish(); return;
    case 'queue:snapshot': return database.queue();
    case 'queue:add': return database.addQueue(args[0],args[1]);
    case 'queue:remove': return database.removeQueue(args[0]);
    case 'queue:reorder': return database.reorderQueue(args[0],args[1]);
    case 'queue:next': return database.setQueueNext(args[0]);
    case 'queue:clear': return database.clearQueue();
    case 'playback:record': {
      const event = args[0];
      if (event.session.status === 'error') {
        // mpv reports read/decode failures together. Classify unavailable paths separately when verifiable.
        try {
          await fs.stat(event.session.path);
          const row = database.raw(event.session.videoId);
          if (row?.source_id) {
            const source = database.source(row.source_id), info = await fs.stat(String(source.path),{ bigint: true });
            if (info.dev.toString() !== source.volume) throw new Error('来源磁盘身份变化');
          }
        } catch {
          event.session.status = 'unavailable'; event.session.error = `文件或来源当前不可访问：${event.session.error ?? ''}`;
        }
      }
      database.recordPlayback(event); return;
    }
    case 'source:add': {
      const canonical = await fs.realpath(args[0]), info = await fs.stat(canonical,{ bigint: true });
      if (!info.isDirectory()) throw new Error('请选择文件夹');
      // Do not allow the database/cache itself to become a scan source.
      if (inside(options.dataDir,canonical) || inside(canonical,options.dataDir)) throw new Error('来源不能包含应用数据或缓存目录');
      const id = database.addSource(canonical,info.dev.toString()),volume=await volumeInfo(options.root,canonical);
      if(closed)throw new Error('视频库正在退出');
      if(volume)sql.prepare('UPDATE sources SET volume_guid=?,volume_relative=? WHERE id=?').run(volume.guid,volume.relative,id);
      queueScan(id);void monitor.tick();return id;
    }
    case 'source:refresh': {
      const ids = args[0] ? [args[0]] : snapshot().sources.map(source => source.id);
      for (const id of ids){suspendedSources.delete(id);sql.prepare('DELETE FROM metadata WHERE key=?').run('watch-paused:'+id);queueScan(id);}
      for (const file of snapshot().files.filter(file => !file.sourceId)) {
        if (closed) break;
        try { await collect(file.path); } catch { sql.prepare("UPDATE videos SET availability='unverified' WHERE id=?").run(file.id); }
      }
      publish(); startMedia(); return;
    }
    case 'source:cancel': {
      database.source(args[0]); cancelled.add(args[0]);
      dirtySources.delete(args[0]);automaticScans.delete(args[0]);suspendedSources.add(args[0]);
      const retry=retryTimers.get(args[0]);if(retry)clearTimeout(retry);retryTimers.delete(args[0]);
      sql.prepare("INSERT INTO metadata VALUES(?, 'true') ON CONFLICT(key) DO UPDATE SET value='true'").run('watch-paused:'+args[0]);
      if (scanQueue.delete(args[0])) sql.prepare("UPDATE sources SET scan_status='cancelled',error='扫描已停止，可刷新继续' WHERE id=?").run(args[0]);
      publish(); return;
    }
    case 'media:pause':
      paused = args[0];
      sql.prepare("INSERT INTO metadata(key,value) VALUES('media-paused',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(paused));
      if (paused) { mediaGeneration++; coverAbort?.abort(); } else { toolsError = null; startMedia(); }
      publish(); return;
    case 'media:retry': {
      if (!database.raw(args[0])) throw new Error('未找到这个视频');
      sql.prepare("UPDATE videos SET media_status='pending',media_error=NULL WHERE id=?").run(args[0]);
      toolsError = null; startMedia(); publish(); return;
    }
    case 'playing': {
      playingId=args[0]??null;
      const row = args[0] ? database.raw(args[0]) : null;
      playingVolume = row?.identity ? String(row.identity).split(':')[0] : null;
      // The current bounded extraction may finish; subsequent tasks defer this volume.
      startMedia(); return;
    }
    case 'snapshot': await preview.ready();return snapshot();
    case 'flush': return;
    case 'close': {
      closed = true; if (publishTimer) clearTimeout(publishTimer);
      await fileOperations.close();
      monitor.close();for(const timer of retryTimers.values())clearTimeout(timer);retryTimers.clear();await monitor.settled();
      coverAbort?.abort();jobs.close();await preview.cancelAll();scanQueue.clear();await preview.ready().catch(()=>undefined);
      await Promise.allSettled([scanTask,mediaTask,collecting,...inFlight]); database.close(); return;
    }
    default: throw new Error('未知视频库请求');
  }
}
parentPort!.on('message', (input: { id: number; method: string; args: any[];nativeReply?:number;error?:string }) => {
  if(input.nativeReply){const pending=nativeWait.get(input.nativeReply);nativeWait.delete(input.nativeReply);if(input.error)pending?.reject(new Error(input.error));else pending?.resolve();return;}
  const {id,method,args}=input;
  const operation = (async () => { try {
    if (closed && method !== 'close') throw new Error('视频库正在退出');
    const value = await request(method,args);
    if (!closed) publish(true);
    parentPort!.postMessage({ id, ok: true, value });
    if (method === 'close') parentPort!.close();
  } catch (error) {
    if (!closed) publish(true);
    parentPort!.postMessage({ id, ok: false, error: errorMessage(error) });
  } })();
  if (method !== 'close') { inFlight.add(operation); void operation.finally(() => inFlight.delete(operation)); }
});
publish(true);
monitor.set(options.autoScan&&sql.prepare("SELECT value FROM metadata WHERE key='source-monitor'").get()?.value!=='false');
if(options.autoScan){
  const fill=(async()=>{for(const source of sql.prepare('SELECT * FROM sources WHERE volume_guid IS NULL').all()){
    if(closed)break;let stat;try{stat=await fs.stat(String(source.path),{bigint:true});}catch{continue;}
    if(!stat.isDirectory()||stat.dev.toString()!==source.volume)continue;
    const value=await volumeInfo(options.root,String(source.path));if(closed)break;
    if(value&&database.source(String(source.id)).path===source.path)sql.prepare('UPDATE sources SET volume_guid=?,volume_relative=? WHERE id=?').run(value.guid,value.relative,source.id);
  }})();inFlight.add(fill);void fill.finally(()=>inFlight.delete(fill)).catch(()=>undefined);
}
if (options.autoScan) {
  for (const source of snapshot().sources)if(!suspendedSources.has(source.id))queueScan(source.id);
  const check=(async()=>{for(const file of snapshot().files.filter(file=>!file.sourceId)){if(closed)break;try{await collect(file.path);}catch{sql.prepare("UPDATE videos SET availability='unverified' WHERE id=?").run(file.id);}}})();
  inFlight.add(check);void check.finally(()=>inFlight.delete(check)).catch(()=>undefined);
} else startMedia();
