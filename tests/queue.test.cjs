const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Library } = require('../dist/electron/library');
const { makeSession } = require('../dist/electron/player');
const { PlaybackController } = require('../dist/electron/playback-controller');
const { DatabaseSync } = require('node:sqlite');
const root = path.resolve(__dirname,'..');
function dropP4(db){db.exec('DROP TABLE file_operation_items; DROP TABLE file_operations; DROP TABLE exclusions; ALTER TABLE videos DROP COLUMN archived; ALTER TABLE videos DROP COLUMN archive_reason; DROP TABLE video_tags; DROP TABLE tags; DROP TABLE video_organization; ALTER TABLE sources DROP COLUMN volume_guid; ALTER TABLE sources DROP COLUMN volume_relative');}
async function fixture(t) {
  await fs.mkdir(path.join(root,'.p2-smoke'),{recursive:true});
  const base = await fs.mkdtemp(path.join(root,'.p2-smoke','unit-')), data = path.join(base,'data'); await fs.mkdir(data);
  const library = new Library(data,root,[],{autoScan:false,mediaEnabled:false}); await library.ready(); t.after(()=>library.close());
  const files = [];
  for (const name of ['A','B','C']) { const file = path.join(base,name+'.mp4'); await fs.writeFile(file,'fixture-'+name); files.push(await library.add(file)); }
  return {library,files,data};
}
async function event(library,session,status,kind='update') {
  Object.assign(session,{status,updatedAt:new Date().toISOString(),finishedAt:kind==='finish'?new Date().toISOString():null});
  await library.recordPlayback({kind,session});
}
test('Queue keeps duplicate entry identities and exact order across restart without playback',async t=>{
  const {library,files,data} = await fixture(t);
  const a = await library.addQueue(files[0].id,'end'), duplicate = await library.addQueue(files[0].id,'end'), b = await library.addQueue(files[1].id,'end');
  assert.notEqual(a,duplicate); assert.equal((await library.queue()).nextItemId,a);
  const queue = await library.queue(); await library.reorderQueue([b,a,duplicate],queue.revision);
  await library.close(); const reopened = new Library(data,root,[],{autoScan:false,mediaEnabled:false}); t.after(()=>reopened.close()); await reopened.ready();
  assert.deepEqual(reopened.state.queue.items.map(item=>item.id),[b,a,duplicate]); assert.equal(reopened.state.queue.nextItemId,b); assert.equal(reopened.state.sessions.length,0);
});
test('Reorder rejects stale revisions, duplicates and missing IDs atomically',async t=>{
  const {library,files} = await fixture(t); const a = await library.addQueue(files[0].id,'end'), b = await library.addQueue(files[1].id,'end');
  const queue = await library.queue(); await assert.rejects(library.reorderQueue([b,a],queue.revision-1),/已更新/);
  await assert.rejects(library.reorderQueue([a,a],queue.revision),/无效/); await assert.rejects(library.reorderQueue([a],queue.revision),/无效/);
  assert.deepEqual(await library.queue(),queue);
});
test('Loading and errors never advance; successful queue start commits the next pointer',async t=>{
  const {library,files} = await fixture(t); const a = await library.addQueue(files[0].id,'end'), b = await library.addQueue(files[1].id,'end');
  const failed = makeSession(files[0],'start',a); await library.recordPlayback({kind:'begin',session:failed}); await event(library,failed,'error','finish');
  assert.equal((await library.queue()).nextItemId,a); assert.equal((await library.queue()).anchorItemId,null);
  const success = makeSession(files[0],'start',a); await library.recordPlayback({kind:'begin',session:success}); await event(library,success,'playing');
  assert.equal((await library.queue()).anchorItemId,a); assert.equal((await library.queue()).nextItemId,b);
});
test('EOF completes only the played entry, retaining duplicates, order and next; terminal sessions cannot regress',async t=>{
  const {library,files} = await fixture(t); const a = await library.addQueue(files[0].id,'end'), duplicate = await library.addQueue(files[0].id,'end');
  const session = makeSession(files[0],'start',a); await library.recordPlayback({kind:'begin',session}); await event(library,session,'playing');
  session.position=4; session.duration=4; await event(library,session,'ended','finish');
  const queue = await library.queue(); assert.equal(queue.items[0].state,'completed'); assert.equal(queue.items[1].state,'pending'); assert.equal(queue.nextItemId,duplicate);
  await event(library,session,'playing'); assert.equal(library.state.sessions[0].status,'ended'); assert.equal(library.state.sessions[0].position,4);
});
test('Removing/clearing current queue entries preserves session association; outside playback preserves cursor',async t=>{
  const {library,files} = await fixture(t); const a = await library.addQueue(files[0].id,'end'), b = await library.addQueue(files[1].id,'end');
  const session = makeSession(files[0],'start',a); await library.recordPlayback({kind:'begin',session}); await event(library,session,'playing');
  const independent = makeSession(files[2],'start',null); await library.recordPlayback({kind:'begin',session:independent}); await event(library,independent,'playing'); await event(library,independent,'ended','finish');
  assert.equal((await library.queue()).anchorItemId,a); assert.equal((await library.queue()).nextItemId,b);
  await library.removeQueue(a); assert.equal((await library.queue()).nextItemId,b); await event(library,session,'ended','finish');
  assert.equal(library.state.sessions.find(item=>item.id===session.id).queueItemId,a); assert.equal((await library.queue()).items[0].state,'pending');
  await library.clearQueue(); assert.equal(library.state.sessions.length,2); assert.equal((await library.queue()).items.length,0);
});
test('Set-next moves a chosen item after the anchor and duplicates the anchor for repeat',async t=>{
  const {library,files} = await fixture(t); const a = await library.addQueue(files[0].id,'end'), b = await library.addQueue(files[1].id,'end'), c = await library.addQueue(files[2].id,'end');
  const session = makeSession(files[0],'start',a); await library.recordPlayback({kind:'begin',session}); await event(library,session,'playing');
  await library.setQueueNext(c); assert.deepEqual((await library.queue()).items.map(item=>item.id),[a,c,b]); assert.equal((await library.queue()).nextItemId,c);
  await library.setQueueNext(a); const queue=await library.queue(); assert.equal(queue.items.length,4); assert.notEqual(queue.nextItemId,a); assert.equal(queue.items[1].videoId,files[0].id);
  await library.removeQueue(queue.nextItemId); assert.equal((await library.queue()).nextItemId,c);
});
test('Interrupted sessions preserve their last position and loading zero does not erase the resume record',async t=>{
  const {library,files,data} = await fixture(t); await library.progress(files[0],12,30,'unfinished');
  const session = makeSession(files[0],'resume',null,12); await library.recordPlayback({kind:'begin',session}); session.position=15; await event(library,session,'paused');
  const loading = makeSession(files[0],'start',null); await library.recordPlayback({kind:'begin',session:loading}); await library.progress(files[0],0,30,'unfinished');
  await library.close(); const reopened=new Library(data,root,[],{autoScan:false,mediaEnabled:false}); t.after(()=>reopened.close()); await reopened.ready();
  assert.equal(reopened.find(files[0].id).position,12); assert.ok(reopened.state.sessions.every(item=>item.status==='interrupted' && item.finishedAt));
  assert.equal(reopened.state.sessions.find(item=>item.id===session.id).position,15);
});
test('Old-revision EOF cannot complete revised content or overwrite its saved progress',async t=>{
  const {library,files} = await fixture(t); const a = await library.addQueue(files[0].id,'end');
  const session = makeSession(files[0],'start',a); await library.recordPlayback({kind:'begin',session}); await event(library,session,'playing');
  await fs.writeFile(files[0].path,'changed-content'); const revised=await library.verify(files[0].id); assert.equal(revised.revision,2);
  await event(library,session,'ended','finish'); await library.progress(files[0],20,20,'ended');
  assert.equal((await library.queue()).items[0].state,'pending'); assert.equal(library.find(files[0].id).progressValid,false);
  assert.equal(library.state.sessions[0].revision,1);
});
test('Stop invalidates a slow verification request before it reaches the player',async ()=>{
  let release, played=0, stopped=0;
  const verified=new Promise(resolve=>{release=resolve;});
  const library={verify:()=>verified}; const player={cancelPendingPlay(){},play:async()=>{played++;return true;},stop:async()=>{stopped++;}};
  const controller=new PlaybackController(library,player), request=controller.play('video','start');
  await controller.stop(); release({id:'video'}); assert.equal(await request,false); assert.equal(played,0); assert.equal(stopped,1);
});
test('A P1 database upgrades to the current schema while preserving existing IDs and resume progress',async t=>{
  const {library,files,data}=await fixture(t); await library.progress(files[0],9,20,'unfinished'); await library.close();
  const db=new DatabaseSync(path.join(data,'library.sqlite'));
  dropP4(db);
  db.exec('DROP TABLE cover_choices; DROP TABLE preview_assets; ALTER TABLE assets DROP COLUMN size; ALTER TABLE assets DROP COLUMN last_used; DROP TABLE play_sessions; DROP TABLE queue_items; DROP TABLE queue_state; PRAGMA user_version=1'); db.close();
  const upgraded=new Library(data,root,[],{autoScan:false,mediaEnabled:false}); t.after(()=>upgraded.close()); await upgraded.ready();
  assert.equal(upgraded.find(files[0].id).position,9); assert.equal(upgraded.files.length,3); assert.equal(upgraded.state.sessions.length,0); assert.equal(upgraded.state.queue.items.length,0);
  const checked=new DatabaseSync(path.join(data,'library.sqlite'),{readOnly:true});
  try { assert.equal(checked.prepare('PRAGMA user_version').get().user_version,5); } finally {checked.close();}
});
test('P2 migration preserves duplicate queue entries, cursor, history, progress and automatic cover indexes',async t=>{
  const {library,files,data}=await fixture(t);
  const first=await library.addQueue(files[0].id,'end');await library.addQueue(files[0].id,'end');await library.addQueue(files[1].id,'end');
  const session=makeSession(files[0],'start',first);await library.recordPlayback({kind:'begin',session});await event(library,session,'playing');
  session.position=5;session.duration=5;await event(library,session,'ended','finish');await library.progress(files[1],9,20,'unfinished');
  const queue=await library.queue(),sessions=library.state.sessions;await library.close();
  const filename=files[0].id+'.1.jpg';await fs.mkdir(path.join(data,'covers'),{recursive:true});await fs.writeFile(path.join(data,'covers',filename),'existing-cover-cache');
  const db=new DatabaseSync(path.join(data,'library.sqlite'));
  dropP4(db);
  db.exec('DROP TABLE cover_choices; DROP TABLE preview_assets; ALTER TABLE assets DROP COLUMN size; ALTER TABLE assets DROP COLUMN last_used; PRAGMA user_version=2');
  db.prepare('INSERT INTO assets(id,video_id,revision,filename,sample_time) VALUES(?,?,?,?,?)').run('legacy-cover',files[0].id,1,filename,2);
  db.prepare("UPDATE videos SET media_status='ready' WHERE id=?").run(files[0].id);db.close();
  const upgraded=new Library(data,root,[],{autoScan:false,mediaEnabled:false});t.after(()=>upgraded.close());await upgraded.ready();
  assert.deepEqual(await upgraded.queue(),queue);assert.deepEqual(upgraded.state.sessions,sessions);assert.equal(upgraded.find(files[1].id).position,9);
  assert.equal(upgraded.find(files[0].id).coverUrl,'myplayer://cover/'+files[0].id+'/1');
  const checked=new DatabaseSync(path.join(data,'library.sqlite'),{readOnly:true});
  try{assert.equal(checked.prepare('PRAGMA user_version').get().user_version,5);assert.equal(checked.prepare('SELECT size FROM assets WHERE id=?').get('legacy-cover').size,20);}
  finally{checked.close();}
});
test('Runtime read errors distinguish inaccessible files from existing damaged files',async t=>{
  const {library,files}=await fixture(t);
  const inaccessible=makeSession(files[0],'start',null); await library.recordPlayback({kind:'begin',session:inaccessible}); await fs.unlink(files[0].path);
  await event(library,inaccessible,'error','finish'); assert.equal(library.state.sessions.find(item=>item.id===inaccessible.id).status,'unavailable');
  const damaged=makeSession(files[1],'start',null); await library.recordPlayback({kind:'begin',session:damaged}); await event(library,damaged,'error','finish');
  assert.equal(library.state.sessions.find(item=>item.id===damaged.id).status,'error');
});
