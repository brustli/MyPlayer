const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const sync=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {spawn}=require('node:child_process');
const {createHash}=require('node:crypto');
const {LibraryDatabase}=require('../dist/electron/library-database');
const {FileOperations,renameTarget}=require('../dist/electron/file-operations');
const {nativeFileOperation}=require('../dist/electron/native-file-operation');
const {inspectFile}=require('../dist/electron/file-info');
const {Library}=require('../dist/electron/library');
const root=path.resolve(__dirname,'..');
const hash=async file=>createHash('sha256').update(await fs.readFile(file)).digest('hex');
async function fixture(t,checkpoint){
  await fs.mkdir(path.join(root,'.p5-smoke'),{recursive:true});const base=await fs.mkdtemp(path.join(root,'.p5-smoke','unit-')),data=path.join(base,'data'),source=path.join(base,'原目录'),target=path.join(base,'目标目录');
  await fs.mkdir(data);await fs.mkdir(source);await fs.mkdir(target);const file=path.join(source,'A.mp4');await fs.writeFile(file,Buffer.alloc(4*1048576,67));
  const database=new LibraryDatabase(path.join(data,'library.sqlite')),info=await inspectFile(file),sourceId=database.addSource(source,info.volume),id=database.upsert(info,sourceId,null,null,new Date().toISOString());
  database.organize([id],'favorite',true);database.tagVideos([id],'整理验证',true);database.progress({...info,id,revision:1},5,20,'unfinished');database.addQueue(id,'end');
  let playing=null;const operations=new FileOperations(database,root,data,()=>playing,()=>{},work=>work(),async()=>{throw new Error('回收不可用，原文件保留');},checkpoint);
  t.after(async()=>{await operations.close();try{database.close();}catch{}});return {base,data,source,target,file,info,id,sourceId,database,operations,setPlaying:value=>{playing=value;}};
}
test('Rename rejects Windows invalid/reserved names and preserves the extension',()=>{
  for(const name of ['CON','con.notes','NUL','LPT1','COM¹','a/b','x:stream','tail.','tail ','..','', 'a|b'])assert.throws(()=>renameTarget('D:\\clips\\a.mp4',name),/文件名/);
  assert.equal(renameTarget('D:\\clips\\a.mp4','旅行.A'),path.join('D:\\clips','旅行.A.mp4'));
});
test('Actual handle rename and case-only rename preserve IDs, bytes, progress, tags and queue; canceling a plan changes nothing',async t=>{
  const {operations,database,file,id,source}=await fixture(t);const digest=await hash(file),original=database.raw(id),queue=database.queue();
  const cancelled=await operations.prepare('rename',[id],'取消');operations.discard(cancelled.token);assert.throws(()=>operations.start(cancelled.token,false),/过期/);assert.equal(await hash(file),digest);
  for(const name of ['整理后','整理后'.toUpperCase()+'A','整理后a']){const plan=await operations.prepare('rename',[id],name);assert.deepEqual(plan.items.map(item=>item.problem),[null]);operations.start(plan.token,false);await operations.settled();
    assert.equal(database.operations()[0].status,'done',JSON.stringify(database.operations()[0]));assert.equal(database.raw(id).path,path.join(source,name+'.mp4'));assert.equal(await hash(database.raw(id).path),digest);}
  const fileNow=database.snapshot({paused:false,pending:0,active:null,error:null}).files[0];assert.equal(fileNow.id,id);assert.equal(fileNow.position,5);assert.equal(fileNow.revision,1);assert.equal(fileNow.openedAt,original.added_at);assert.equal(fileNow.favorite,true);assert.equal(fileNow.tags[0].name,'整理验证');assert.deepEqual(database.queue(),queue);
});
test('Target conflicts, late collisions and target-directory disappearance never overwrite or delete originals',async t=>{
  const f=await fixture(t),{operations,database,file,id,target}=f;await fs.writeFile(path.join(target,'A.mp4'),'occupied');let plan=await operations.prepare('move',[id],undefined,target);assert.match(plan.items[0].problem,/存在/);assert.throws(()=>operations.start(plan.token,false),/冲突/);
  await fs.unlink(path.join(target,'A.mp4'));plan=await operations.prepare('move',[id],undefined,target);await fs.writeFile(path.join(target,'A.mp4'),'late');operations.start(plan.token,false);await operations.settled();assert.equal(await fs.readFile(path.join(target,'A.mp4'),'utf8'),'late');assert.equal((await fs.stat(file)).size,4*1048576);assert.equal(database.raw(id).path,file);
  operations.abandon(database.operations()[0].id);await fs.unlink(path.join(target,'A.mp4'));plan=await operations.prepare('move',[id],undefined,target);await fs.rename(target,target+'-disconnected');operations.start(plan.token,false);await operations.settled();assert.equal(database.operations()[0].items[0].status,'failed');assert.equal(await hash(file),await hash(database.raw(id).path));
});
test('Confirmation rechecks changed source identity/content and occupied files; formal playback requires an explicit stop',async t=>{
  const {operations,database,id,file,setPlaying}=await fixture(t);setPlaying(id);let plan=await operations.prepare('rename',[id],'在播');assert.equal(plan.playing,id);operations.start(plan.token,false);await operations.settled();assert.equal(database.operations()[0].items[0].status,'failed');assert.equal(database.raw(id).path,file);setPlaying(null);
  plan=await operations.prepare('rename',[id],'变更');await fs.appendFile(file,'external-change');operations.start(plan.token,false);await operations.settled();assert.equal(database.operations()[0].items[0].status,'failed');assert.equal(database.raw(id).path,file);
});
test('Another Windows process holding an exclusive file handle causes a visible failure without forced termination',async t=>{
  const {base,operations,id,file}=await fixture(t),script=path.join(base,'lock.ps1');await fs.writeFile(script,"param([string]$File)\n$stream=[System.IO.File]::Open($File,'Open','Read','None')\n[Console]::WriteLine('locked')\n[Console]::Out.Flush()\n[Console]::ReadLine() | Out-Null\n$stream.Dispose()\n");
  const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-File',script,'-File',file],{windowsHide:true,stdio:['pipe','pipe','pipe']});t.after(()=>child.kill());await new Promise((resolve,reject)=>{child.stdout.once('data',chunk=>chunk.toString().includes('locked')?resolve():reject(new Error('lock failed')));child.once('error',reject);});
  const plan=await operations.prepare('rename',[id],'占用');assert.ok(plan.items[0].problem);assert.equal(child.exitCode,null);assert.throws(()=>operations.start(plan.token,false),/冲突/);child.stdin.end('\n');await new Promise(resolve=>child.once('close',resolve));assert.equal((await fs.stat(file)).size,4*1048576);
});
test('Explicit destination-source choice only adds the selected folder; same-volume move retains the original revision',async t=>{
  const {operations,database,id,target,file}=await fixture(t),digest=await hash(file);const plan=await operations.prepare('move',[id],undefined,target);assert.equal(plan.outsideSources,true);operations.start(plan.token,true);await operations.settled();assert.equal(database.operations()[0].status,'done');assert.equal(database.raw(id).revision,1);assert.equal(database.source(database.raw(id).source_id).path,target);assert.equal(database.snapshot({paused:false,pending:0,active:null,error:null}).sources.length,2);assert.equal(await hash(path.join(target,'A.mp4')),digest);
});
test('Cross-volume copy commits only after full SHA-256 verification; low-space preflight leaves both sides untouched',async t=>{
  const {operations,database,id,file}=await fixture(t),target=await fs.mkdtemp(path.join(os.tmpdir(),'MyPlayer-P5-cross-'));const src=await fs.stat(file,{bigint:true}),dst=await fs.stat(target,{bigint:true});assert.notEqual(src.dev,dst.dev,'This fixture needs a second actual volume');
  const originalStatfs=fs.statfs;fs.statfs=async()=>({bavail:0n,bsize:4096n});try{const low=await operations.prepare('move',[id],undefined,target);assert.match(low.items[0].problem,/空间不足/);assert.throws(()=>operations.start(low.token,false),/冲突/);}finally{fs.statfs=originalStatfs;}
  const digest=await hash(file),plan=await operations.prepare('move',[id],undefined,target);assert.equal(plan.items[0].crossVolume,true);operations.start(plan.token,false);await operations.settled();assert.equal(database.operations()[0].status,'done',JSON.stringify(database.operations()[0]));assert.equal(await hash(path.join(target,'A.mp4')),digest);await assert.rejects(fs.stat(file),{code:'ENOENT'});assert.equal(database.raw(id).revision,1);assert.equal(database.raw(id).source_id,null);assert.equal(database.snapshot({paused:false,pending:0,active:null,error:null}).files[0].position,5);
});
test('Full integrity checks reject an unsampled middle-of-file change before source removal',async t=>{
  const {file,target}=await fixture(t),proof=await nativeFileOperation(root,{mode:'probe',source:file}),destination=path.join(target,'A.mp4'),temporary=path.join(target,'.owned.partial');let recorded;
  const result=await nativeFileOperation(root,{mode:'copy',source:file,target:destination,temporary,identity:proof.identity,stamp:proof.stamp},event=>{if(event.stage==='verified')recorded=event;});assert.equal(result.hash,await hash(file));
  const handle=await fs.open(destination,'r+');try{await handle.write(Buffer.from('corrupt'),0,7,1048576);}finally{await handle.close();}
  assert.equal((await inspectFile(file)).fingerprint,(await inspectFile(destination)).fingerprint,'Bounded sampling intentionally misses this edit');
  await assert.rejects(nativeFileOperation(root,{mode:'finish',source:file,target:destination,identity:proof.identity,stamp:proof.stamp,targetIdentity:recorded.identity,hash:recorded.hash}),/内容|身份/);assert.equal((await fs.stat(file)).size,4*1048576);
});
test('A real Node process exit after destination commit leaves the source; restart never silently removes it and explicit recovery finishes safely',async t=>{
  const {database,data,id,file}=await fixture(t),target=await fs.mkdtemp(path.join(os.tmpdir(),'MyPlayer-P5-crash-')),digest=await hash(file);database.close();
  const child=spawn(path.join(root,'.tools/node/node.exe'),[path.join(root,'scripts/p5-crash-worker.cjs'),data,'before-source-removal',id,target],{windowsHide:true,stdio:['ignore','pipe','pipe']});let output='';child.stdout.on('data',chunk=>{output+=chunk;});child.stderr.on('data',chunk=>{output+=chunk;});assert.equal(await new Promise(resolve=>child.once('close',resolve)),37,output);
  const restored=new LibraryDatabase(path.join(data,'library.sqlite')),operations=new FileOperations(restored,root,data,()=>null,()=>{},work=>work(),async()=>{throw new Error('disabled');});t.after(async()=>{await operations.close();restored.close();});
  const operation=restored.operations()[0];assert.equal(operation.status,'review');assert.equal(operation.items[0].stage,'copied');assert.equal(await hash(file),digest);assert.equal(await hash(path.join(target,'A.mp4')),digest);assert.equal(restored.raw(id).path,file);
  await operations.recover(operation.id,false);assert.equal(restored.operations()[0].status,'review');assert.equal(await hash(file),digest);
  await operations.recover(operation.id,true);assert.equal(restored.operations()[0].status,'done',JSON.stringify(restored.operations()[0]));await assert.rejects(fs.stat(file),{code:'ENOENT'});assert.equal(restored.raw(id).path,path.join(target,'A.mp4'));assert.equal(restored.raw(id).revision,1);
});
test('An exit after atomic rename recovers the index without replaying the filesystem move',async t=>{
  const {database,data,id,file,target}=await fixture(t);database.close();const child=spawn(path.join(root,'.tools/node/node.exe'),[path.join(root,'scripts/p5-crash-worker.cjs'),data,'before-index',id,target],{windowsHide:true,stdio:['ignore','pipe','pipe']});assert.equal(await new Promise(resolve=>child.once('close',resolve)),37);
  const restored=new LibraryDatabase(path.join(data,'library.sqlite')),operations=new FileOperations(restored,root,data,()=>null,()=>{},work=>work(),async()=>{});t.after(async()=>{await operations.close();restored.close();});assert.equal(restored.raw(id).path,file);await operations.recover(restored.operations()[0].id,false);assert.equal(restored.operations()[0].status,'done');assert.equal(restored.raw(id).path,path.join(target,'A.mp4'));assert.equal(restored.raw(id).revision,1);
});
test('Partial copies are retained on cancellation and never mistaken for committed targets; abandon performs no deletion',async t=>{
  const {database,operations,file,id}=await fixture(t,stage=>{if(stage==='verified')throw new Error('simulated interruption before commit');}),target=await fs.mkdtemp(path.join(os.tmpdir(),'MyPlayer-P5-partial-'));const plan=await operations.prepare('move',[id],undefined,target);operations.start(plan.token,false);await operations.settled();const operation=database.operations()[0];assert.equal(operation.status,'review');const row=database.db.prepare('SELECT payload FROM file_operation_items WHERE id=?').get(operation.items[0].id),payload=JSON.parse(row.payload);assert.equal(await hash(payload.temporary),await hash(file));await assert.rejects(fs.stat(path.join(target,'A.mp4')),{code:'ENOENT'});
  await operations.recover(operation.id,true);assert.equal(database.operations()[0].status,'review');operations.abandon(operation.id);assert.equal(database.operations()[0].status,'abandoned');assert.equal(await hash(payload.temporary),await hash(file));
});
test('Exclusion survives scan/restart, restores classification and progress, and never hides an unrelated replacement at the same path',async t=>{
  const f=await fixture(t);await f.operations.close();f.database.close();const library=new Library(f.data,root,[],{autoScan:false,mediaEnabled:false});t.after(()=>library.close());await library.ready();let plan=await library.call('file:prepare','exclude',[f.id]);const batch=await library.call('file:start',plan.token,false);
  while(library.state.operations.find(item=>item.id===batch)?.status==='running')await new Promise(resolve=>setTimeout(resolve,30));assert.equal(library.find(f.id).archived,true);assert.equal((await fs.stat(f.file)).size,4*1048576);await assert.rejects(library.verify(f.id),/移出库/);await library.refresh(f.sourceId);
  while(['queued','scanning'].includes(library.state.sources[0].scanStatus))await new Promise(resolve=>setTimeout(resolve,30));assert.equal(library.files.length,1);assert.equal(library.find(f.id).archived,true);
  await library.call('file:restore',f.id);assert.equal(library.find(f.id).archived,false);assert.equal(library.find(f.id).position,5);assert.equal(library.find(f.id).favorite,true);
  plan=await library.call('file:prepare','exclude',[f.id]);await library.call('file:start',plan.token,false);while(library.state.operations[0].status==='running')await new Promise(resolve=>setTimeout(resolve,30));await fs.rename(f.file,f.file+'.old');await fs.writeFile(f.file,'new-identity');const replacement=await library.add(f.file);assert.notEqual(replacement.id,f.id);assert.equal(replacement.archived,false);assert.equal(library.find(f.id).archived,true);
  await library.close();const reopened=new Library(f.data,root,[],{autoScan:false,mediaEnabled:false});t.after(()=>reopened.close());await reopened.ready();assert.equal(reopened.find(f.id).archived,true);assert.equal(reopened.find(replacement.id).archived,false);
});
test('An unavailable recycle service records a per-item failure and keeps the original and library history',async t=>{
  const {operations,database,file,id}=await fixture(t);const plan=await operations.prepare('trash',[id]);operations.start(plan.token,false);await operations.settled();assert.equal(database.operations()[0].status,'review');assert.match(database.operations()[0].items[0].error,/回收不可用/);assert.equal(database.raw(id).archived,0);assert.equal((await fs.stat(file)).size,4*1048576);assert.equal(database.queue().items[0].videoId,id);
});
test('Replacing the target folder at the same textual path after confirmation is rejected by its native directory identity',async t=>{
  const {operations,database,id,file,target}=await fixture(t),plan=await operations.prepare('move',[id],undefined,target);await fs.rename(target,target+'-old');await fs.mkdir(target);operations.start(plan.token,false);await operations.settled();assert.equal(database.operations()[0].items[0].status,'failed');assert.match(database.operations()[0].items[0].error,/目录|磁盘身份/);assert.equal(database.raw(id).path,file);assert.equal((await fs.stat(file)).size,4*1048576);assert.deepEqual(await fs.readdir(target),[]);
});
test('Cancellation during a real copy retains its partial file and source, and does not start later selected items',async t=>{
  let operations,database;const f=await fixture(t,stage=>{if(stage==='copying')operations.cancel(database.operations()[0].id);});({operations,database}=f);
  const second=path.join(f.source,'B.mp4');await fs.writeFile(second,'second-item');const secondId=database.upsert(await inspectFile(second),f.sourceId,null,null,new Date().toISOString()),target=await fs.mkdtemp(path.join(os.tmpdir(),'MyPlayer-P5-cancel-'));
  const plan=await operations.prepare('move',[f.id,secondId],undefined,target);operations.start(plan.token,false);await operations.settled();const result=database.operations()[0];assert.equal(result.items[0].status,'review');assert.equal(result.items[0].stage,'copying');assert.equal(result.items[1].status,'cancelled');assert.equal((await fs.stat(f.file)).size,4*1048576);assert.equal(await fs.readFile(second,'utf8'),'second-item');await assert.rejects(fs.stat(path.join(target,'A.mp4')),{code:'ENOENT'});assert.ok((await fs.readdir(target)).every(name=>name.endsWith('.partial')));
});
test('Exiting after cross-volume source removal is recovered by verifying the committed target and updating only the index',async t=>{
  const {database,data,id,file}=await fixture(t),target=await fs.mkdtemp(path.join(os.tmpdir(),'MyPlayer-P5-index-')),digest=await hash(file);database.close();const child=spawn(path.join(root,'.tools/node/node.exe'),[path.join(root,'scripts/p5-crash-worker.cjs'),data,'before-index',id,target],{windowsHide:true,stdio:['ignore','pipe','pipe']});assert.equal(await new Promise(resolve=>child.once('close',resolve)),37);
  const restored=new LibraryDatabase(path.join(data,'library.sqlite')),operations=new FileOperations(restored,root,data,()=>null,()=>{},work=>work(),async()=>{});t.after(async()=>{await operations.close();restored.close();});await assert.rejects(fs.stat(file),{code:'ENOENT'});assert.equal(restored.raw(id).path,file);await operations.recover(restored.operations()[0].id,false);assert.equal(restored.operations()[0].status,'done');assert.equal(restored.raw(id).path,path.join(target,'A.mp4'));assert.equal(await hash(restored.raw(id).path),digest);assert.equal(restored.raw(id).revision,1);
});
test('A source changed after target commit is retained and marked for review instead of being removed',async t=>{
  const {operations,database,id,file}=await fixture(t,stage=>{if(stage==='before-source-removal')sync.appendFileSync(file,'external-writer');}),target=await fs.mkdtemp(path.join(os.tmpdir(),'MyPlayer-P5-changed-')),digest=await hash(file);
  const plan=await operations.prepare('move',[id],undefined,target);operations.start(plan.token,false);await operations.settled();assert.equal(database.operations()[0].status,'review');assert.match(database.operations()[0].items[0].error,/变化/);assert.equal((await fs.stat(file)).size,4*1048576+15);assert.equal(await hash(path.join(target,'A.mp4')),digest);await operations.recover(database.operations()[0].id,true);assert.equal(database.operations()[0].status,'review');assert.equal(database.raw(id).path,file);
});
test('An externally restored recycled file can re-enter the library with its original ID and classification',async t=>{
  const {database,id,file}=await fixture(t),info=await inspectFile(file);database.db.prepare('INSERT INTO exclusions VALUES(?,?,?,?,?,?,?)').run(id,info.identity,info.key,info.fingerprint,info.size,'trashed',new Date().toISOString());database.db.prepare("UPDATE videos SET archived=1,archive_reason='trashed' WHERE id=?").run(id);
  assert.equal(database.excluded(info,id),null);database.upsert(info,database.raw(id).source_id,id,null,new Date().toISOString());assert.equal(database.raw(id).archived,0);const saved=database.snapshot({paused:false,pending:0,active:null,error:null}).files[0];assert.equal(saved.favorite,true);assert.equal(saved.position,5);assert.equal(saved.revision,1);
});
test('An older unfinished journal remains visible and actionable even after more than thirty completed batches',async t=>{
  const {database,operations,id,file}=await fixture(t);database.db.prepare("INSERT INTO file_operations VALUES('old-review','move','review','2026-01-01','2026-01-01')").run();database.db.prepare("INSERT INTO file_operation_items(id,batch_id,video_id,source,target,stage,status,total,payload) VALUES('old-item','old-review',?,?,'unused','copied','review',0,'{}')").run(id,file);
  for(let index=0;index<40;index++)database.db.prepare("INSERT INTO file_operations VALUES(?,'exclude','done',?,?)").run('completed-'+index,'2026-10-'+String(index+1),'2026-10-12');assert.ok(database.operations().some(operation=>operation.id==='old-review'));assert.equal(operations.blocks(file),true);operations.abandon('old-review');assert.equal(operations.blocks(file),false);
});
test('Canceling an in-flight preparation stops the native probe and never creates an operation or changes the source',async t=>{
  const {operations,database,id,file}=await fixture(t),digest=await hash(file),preparing=operations.prepare('rename',[id],'取消准备'),rejected=assert.rejects(preparing,/取消/);await new Promise(resolve=>setTimeout(resolve,100));operations.clearPlans();await rejected;assert.equal(database.operations().length,0);assert.equal(database.raw(id).path,file);assert.equal(await hash(file),digest);
});
test('A failed index transaction keeps its last durable filesystem stage and recovers without replaying the move',async t=>{
  const {operations,database,id,file,target}=await fixture(t),originalTransaction=database.transaction.bind(database);database.transaction=work=>originalTransaction(()=>{const value=work();if(database.operations().some(operation=>operation.items.some(item=>item.stage==='indexed')))throw new Error('simulated SQLite commit failure');return value;});
  const plan=await operations.prepare('move',[id],undefined,target);operations.start(plan.token,false);await operations.settled();const result=database.operations()[0];assert.equal(result.status,'review');assert.equal(result.items[0].stage,'moved');assert.match(result.items[0].error,/SQLite/);assert.equal(database.raw(id).path,file);await assert.rejects(fs.stat(file),{code:'ENOENT'});assert.equal((await fs.stat(path.join(target,'A.mp4'))).size,4*1048576);
  database.transaction=originalTransaction;await operations.recover(result.id,false);assert.equal(database.operations()[0].status,'done');assert.equal(database.raw(id).path,path.join(target,'A.mp4'));assert.equal(database.raw(id).revision,1);assert.equal(database.snapshot({paused:false,pending:0,active:null,error:null}).files[0].position,5);
});
