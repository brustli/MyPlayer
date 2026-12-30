const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite'),{Library}=require('../dist/electron/library'),{SourceMonitor}=require('../dist/electron/source-monitor');
const {makeSample}=require('../dist/electron/sample-video'),{volumeInfo,findVolumeRoot}=require('../dist/electron/volume-info');
const root=path.resolve(__dirname,'..');
async function wait(check,label){const until=Date.now()+20000;while(Date.now()<until){if(await check())return;await new Promise(resolve=>setTimeout(resolve,30));}throw new Error('Timeout: '+label);}
async function fixture(t){
  await fs.mkdir(path.join(root,'.p4-smoke'),{recursive:true});const base=await fs.mkdtemp(path.join(root,'.p4-smoke','unit-')),data=path.join(base,'data'),source=path.join(base,'收藏目录');
  await fs.mkdir(data);await fs.mkdir(source);const video=path.join(source,'A.avi');await makeSample(video,64,36,6);
  const library=new Library(data,root,[],{autoScan:false,mediaEnabled:false});t.after(()=>library.close());await library.ready();
  const sourceId=await library.addSource(source);await wait(()=>library.state.sources[0]?.scanStatus==='completed','initial scan');
  return {base,data,source,sourceId,video,library,file:library.files[0]};
}
test('Organization batches are atomic, tags normalize uniquely, and candidates stay independent of the queue',async t=>{
  const {library,file,data}=await fixture(t);await library.addQueue(file.id,'end');const queue=await library.queue();
  await library.organize([file.id,file.id],'favorite',true);await library.organize([file.id],'candidate',true);
  await library.tagVideos([file.id],'  旅行  ',true);await library.tagVideos([file.id],'旅行',true);await library.tagVideos([file.id],'ＦＯＯ',true);await library.tagVideos([file.id],'foo',true);
  assert.equal(library.find(file.id).tags.length,2);assert.equal(library.state.tags.length,2);assert.deepEqual(await library.queue(),queue);
  await assert.rejects(library.organize([file.id,'missing'],'favorite',false),/变化/);assert.equal(library.find(file.id).favorite,true);
  await assert.rejects(library.tagVideos([file.id,'missing'],'new',true),/变化/);assert.equal(library.state.tags.length,2);
  await assert.rejects(library.tagVideos([file.id],'bad\nname',true),/标签/);await library.tagVideos([file.id],'foo',false);assert.equal(library.find(file.id).tags.length,1);
  await library.close();const restored=new Library(data,root,[],{autoScan:false,mediaEnabled:false});t.after(()=>restored.close());await restored.ready();
  assert.equal(restored.find(file.id).favorite,true);assert.equal(restored.find(file.id).candidate,true);assert.equal(restored.find(file.id).tags[0].name,'旅行');
  const restoredQueue=await restored.queue();assert.equal(restoredQueue.nextItemId,queue.nextItemId);assert.equal(restoredQueue.revision,queue.revision);
  assert.deepEqual(restoredQueue.items.map(({availability,...item})=>item),queue.items.map(({availability,...item})=>item));assert.equal(restoredQueue.items[0].availability,'unverified');
});
test('External rename preserves organization, progress, preview choice and ID; a copy stays independent',async t=>{
  const {library,file,source,sourceId,video}=await fixture(t);await library.organize([file.id],'favorite',true);await library.tagVideos([file.id],'归档',true);await library.progress(file,2,6,'unfinished');
  const token=randomUUID(),manifest=await library.preview(file.id,1,token,true);await library.chooseCover(manifest.samples[1].id);const cover=library.find(file.id).coverUrl;
  const renamed=path.join(source,'B.avi');await fs.rename(video,renamed);await library.refresh(sourceId);await wait(()=>library.state.sources[0].scanStatus==='completed','rename scan');
  assert.equal(library.find(file.id).path,renamed);assert.equal(library.find(file.id).revision,1);assert.equal(library.find(file.id).position,2);assert.equal(library.find(file.id).coverUrl,cover);
  await fs.copyFile(renamed,path.join(source,'copy.avi'));await library.refresh(sourceId);await wait(()=>library.files.length===2&&library.state.sources[0].scanStatus==='completed','copy scan');
  const copy=library.files.find(item=>item.id!==file.id);assert.equal(copy.favorite,false);assert.deepEqual(copy.tags,[]);
  await fs.appendFile(renamed,'new-content');await library.refresh(sourceId);await wait(()=>library.find(file.id).revision===2,'revision');
  assert.equal(library.find(file.id).progressValid,false);assert.equal(library.find(file.id).coverUrl,null);assert.equal(library.find(file.id).favorite,true);assert.equal(library.find(file.id).tags[0].name,'归档');await library.cancelPreview(token);
});
test('Native notifications reconcile new and removed files; disabling monitoring prevents further automatic scans',async t=>{
  const {library,file,source}=await fixture(t);await library.monitorSources(true);await wait(()=>library.state.sources[0].watchStatus==='watching','native watcher');
  const added=path.join(source,'new.mkv');await fs.writeFile(added,'fixture');await wait(()=>library.files.length===2,'watch add');await fs.unlink(added);await wait(()=>library.files.find(item=>item.name==='new.mkv')?.availability==='missing','watch delete');
  await library.monitorSources(false);const snapshot=library.files.length;await fs.writeFile(path.join(source,'paused.mkv'),'fixture');await new Promise(resolve=>setTimeout(resolve,1800));assert.equal(library.files.length,snapshot);
  assert.equal(library.find(file.id).id,file.id);assert.equal(library.state.monitoring,false);
  await library.monitorSources(true);await wait(()=>library.files.length===snapshot+1,'resume reconciles paused changes');
});
test('Periodic reconciliation remains available without notifications and monitor close releases its callbacks',async t=>{
  const {source}=await fixture(t);let calls=0;const monitor=new SourceMonitor(()=>[{id:'source',path:source}],()=>calls++,async()=>{},()=>{},20,40,60);t.after(()=>monitor.close());
  monitor.set(true);await wait(()=>calls>=2,'periodic check');monitor.close();await monitor.settled();const stopped=calls;await fs.writeFile(path.join(source,'after-close.mp4'),'fixture');await new Promise(resolve=>setTimeout(resolve,120));assert.equal(calls,stopped);
});
test('Source relocation preserves strong identity, covers, queue, progress and added date without changing original bytes',async t=>{
  const {library,file,video,source,sourceId,base}=await fixture(t);await library.progress(file,2,6,'unfinished');await library.organize([file.id],'candidate',true);await library.tagVideos([file.id],'已核对',true);
  const item=await library.addQueue(file.id,'end'),token=randomUUID(),manifest=await library.preview(file.id,1,token,true);await library.chooseCover(manifest.samples[0].id);const cover=library.find(file.id).coverUrl,before=await fs.readFile(video);
  const moved=path.join(base,'重新挂载');await fs.rename(source,moved);await library.refresh(sourceId);await wait(()=>library.state.sources[0].scanStatus==='error','source unavailable');
  const plan=await library.prepareRelocation('source',sourceId,moved);assert.equal(plan.preserved,1);assert.equal(plan.problems.length,0);assert.equal(library.find(file.id).path,video);
  await library.confirmRelocation(plan.token);await wait(()=>library.state.sources[0].scanStatus==='completed','relocated scan');
  const next=library.find(file.id);assert.equal(next.path,path.join(moved,'A.avi'));assert.equal(next.coverUrl,cover);assert.equal(next.position,2);assert.equal(next.openedAt,file.openedAt);assert.equal(next.revision,1);assert.equal(next.candidate,true);
  assert.equal((await library.queue()).nextItemId,item);assert.deepEqual(await fs.readFile(next.path),before);await library.cancelPreview(token);
});
test('Weak manual file association preserves classification and history but invalidates old progress and previews',async t=>{
  const {library,file,video,source,data,sourceId}=await fixture(t);await library.progress(file,2,6,'unfinished');await library.organize([file.id],'favorite',true);await library.tagVideos([file.id],'手动关联',true);
  const item=await library.addQueue(file.id,'end'),replacement=path.join(source,'copy.avi');await fs.copyFile(video,replacement);
  await assert.rejects(library.prepareRelocation('file',file.id,replacement),/副本/);await fs.unlink(video);
  const volumeMismatch=new DatabaseSync(path.join(data,'library.sqlite'));volumeMismatch.prepare("UPDATE sources SET volume='different-device',status='error' WHERE id=?").run(sourceId);volumeMismatch.close();
  const plan=await library.prepareRelocation('file',file.id,replacement);assert.equal(plan.changed,1);await library.confirmRelocation(plan.token);
  const next=library.find(file.id);assert.equal(next.id,file.id);assert.equal(next.revision,2);assert.equal(next.progressValid,false);assert.equal(next.favorite,true);assert.equal(next.tags[0].name,'手动关联');assert.equal(next.sourceId,null);assert.equal((await library.queue()).nextItemId,item);
});
test('Relocation conflicts and changed targets are rejected without partially updating the source or records',async t=>{
  const {library,file,source,sourceId,base,video}=await fixture(t),target=path.join(base,'moved');await fs.rename(source,target);await library.refresh(sourceId);await wait(()=>library.state.sources[0].scanStatus==='error','unavailable');
  const plan=await library.prepareRelocation('source',sourceId,target);await fs.appendFile(path.join(target,'A.avi'),'changed');await assert.rejects(library.confirmRelocation(plan.token),/变化/);
  assert.equal(library.find(file.id).path,video);assert.equal(library.state.sources[0].path,source);
  const replacement=path.join(base,'replacement.avi');await fs.copyFile(path.join(target,'A.avi'),replacement);await fs.unlink(path.join(target,'A.avi'));await fs.rename(replacement,path.join(target,'A.avi'));
  const conflicting=await library.add(path.join(target,'A.avi'));assert.notEqual(conflicting.id,file.id);
  const blocked=await library.prepareRelocation('source',sourceId,target);assert.ok(blocked.problems.length);await assert.rejects(library.confirmRelocation(blocked.token),/冲突/);assert.equal(library.find(file.id).path,video);
  await library.cancelRelocation(blocked.token);await assert.rejects(library.confirmRelocation(blocked.token),/过期/);
});
test('P3 migration keeps chosen cover indexes, queue and progress while adding empty organization tables',async t=>{
  const {library,file,data}=await fixture(t);await library.progress(file,2,6,'unfinished');const item=await library.addQueue(file.id,'end'),token=randomUUID(),manifest=await library.preview(file.id,1,token,true);await library.chooseCover(manifest.samples[1].id);const chosen=library.find(file.id).coverUrl;await library.close();
  const db=new DatabaseSync(path.join(data,'library.sqlite'));db.exec('DROP TABLE file_operation_items; DROP TABLE file_operations; DROP TABLE exclusions; ALTER TABLE videos DROP COLUMN archived; ALTER TABLE videos DROP COLUMN archive_reason; DROP TABLE video_tags; DROP TABLE tags; DROP TABLE video_organization; ALTER TABLE sources DROP COLUMN volume_guid; ALTER TABLE sources DROP COLUMN volume_relative; PRAGMA user_version=3');db.close();
  const restored=new Library(data,root,[],{autoScan:false,mediaEnabled:false});t.after(()=>restored.close());await restored.ready();assert.equal(restored.find(file.id).coverUrl,chosen);assert.equal(restored.find(file.id).position,2);assert.equal((await restored.queue()).nextItemId,item);assert.deepEqual(restored.state.tags,[]);assert.equal(restored.find(file.id).favorite,false);
});
test('Windows volume GUID probing resolves only the explicit source-relative folder on its original volume',async t=>{
  const {source}=await fixture(t),info=await volumeInfo(root,source);if(!info){t.skip('Volume GUID unavailable on this filesystem');return;}
  assert.match(info.guid,/Volume\{/);assert.equal(await findVolumeRoot(root,info.guid,info.relative),source);assert.equal(await findVolumeRoot(root,info.guid,'..\\escape'),null);
});
