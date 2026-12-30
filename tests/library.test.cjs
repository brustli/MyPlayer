const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Library } = require('../dist/electron/library');
const root = path.resolve(__dirname,'..');
async function wait(check,label) {
  const deadline = Date.now()+15000;
  while (Date.now()<deadline) { if (check()) return; await new Promise(resolve=>setTimeout(resolve,20)); }
  throw new Error(`Timeout: ${label}`);
}
async function fixture(t,legacy=[]) {
  await fs.mkdir(path.join(root,'.p1-smoke'),{recursive:true});
  const base = await fs.mkdtemp(path.join(root,'.p1-smoke','unit-'));
  const source = path.join(base,'videos'), data = path.join(base,'data');
  await fs.mkdir(source); await fs.mkdir(data);
  const library = new Library(data,root,legacy,{autoScan:false,mediaEnabled:false}); await library.ready();
  t.after(()=>library.close()); return {base,source,data,library};
}
async function scanned(library,id) { await wait(()=>library.state.sources.find(source=>source.id===id)?.scanStatus==='completed','scan completed'); }
test('SQLite migration is idempotent and keeps legacy IDs/progress across restart',async t=>{
  const old = {id:'legacy-1',path:path.join(root,'.p1-smoke','old video.mp4'),name:'old video.mp4',size:100,modifiedMs:1,openedAt:'2026-01-01T00:00:00Z',position:12,duration:30,outcome:'unfinished'};
  const {library,data} = await fixture(t,[old]);
  assert.equal(library.find(old.id).position,12); await library.close();
  const reopened = new Library(data,root,[{...old,position:0}],{autoScan:false,mediaEnabled:false}); t.after(()=>reopened.close()); await reopened.ready();
  assert.equal(reopened.files.length,1); assert.equal(reopened.find(old.id).position,12);
});
test('Repeated recursive scans keep distinct copies and stable IDs; rename preserves progress',async t=>{
  const {library,source} = await fixture(t); await fs.mkdir(path.join(source,'child'));
  const first = path.join(source,'child','视频 01.mp4'), copy = path.join(source,'copy.mp4');
  await fs.writeFile(first,'same test data'); await fs.copyFile(first,copy);
  const id = await library.addSource(source); await scanned(library,id);
  assert.equal(library.files.length,2); const video = library.files.find(file=>file.path===first);
  await library.progress(video,4,20,'unfinished'); await library.refresh(id); await scanned(library,id);
  assert.equal(library.files.length,2); assert.equal(library.find(video.id).position,4);
  const renamed = path.join(source,'child','新名字.mp4'); await fs.rename(first,renamed);
  await library.refresh(id); await scanned(library,id);
  assert.equal(library.files.length,2); assert.equal(library.find(video.id).path,renamed); assert.equal(library.find(video.id).position,4);
});
test('Fingerprint revision invalidates covers/resume and stale progress cannot overwrite new content',async t=>{
  const {library,source} = await fixture(t), file = path.join(source,'changed.mp4');
  await fs.writeFile(file,'abcdefgh'); const previous = await library.add(file); await library.progress(previous,3,12,'unfinished');
  const before = await fs.stat(file); await fs.writeFile(file,'ABCDabcd'); await fs.utimes(file,before.atime,before.mtime);
  const changed = await library.verify(previous.id);
  assert.equal(changed.id,previous.id); assert.equal(changed.revision,2); assert.equal(changed.progressValid,false); assert.equal(changed.coverUrl,null);
  await library.progress(previous,8,12,'ended'); assert.equal(library.find(previous.id).position,3); assert.equal(library.find(previous.id).progressValid,false);
  await library.progress(changed,1,12,'unfinished'); assert.equal(library.find(previous.id).position,1); assert.equal(library.find(previous.id).progressValid,true);
});
test('Replacing a path with a different file does not inherit the old identity or progress',async t=>{
  const {library,source} = await fixture(t), file = path.join(source,'same path.mp4');
  await fs.writeFile(file,'original'); const previous = await library.add(file); await library.progress(previous,5,20,'unfinished');
  await fs.rename(file,path.join(source,'old.dat')); await fs.writeFile(file,'new copy');
  await assert.rejects(library.verify(previous.id),/替换/);
  assert.equal(library.files.length,2); const replacement = library.files.find(item=>item.id!==previous.id);
  assert.equal(replacement.position,0); assert.equal(library.find(previous.id).availability,'missing');
});
test('Failed source enumeration keeps cached records and never marks a whole source missing',async t=>{
  const {library,source} = await fixture(t); await fs.writeFile(path.join(source,'keep.mp4'),'data');
  const id = await library.addSource(source); await scanned(library,id); const video = library.files[0];
  const renamed = source+'-disconnected'; await fs.rename(source,renamed); await library.refresh(id);
  await wait(()=>library.state.sources[0].scanStatus==='error','source unavailable');
  assert.equal(library.files.length,1); assert.equal(library.find(video.id).availability,'unverified'); assert.equal(library.find(video.id).id,video.id);
  await fs.rename(renamed,source); await library.refresh(id); await scanned(library,id); assert.equal(library.find(video.id).availability,'available');
  await fs.unlink(path.join(source,'keep.mp4')); await library.refresh(id); await scanned(library,id); assert.equal(library.find(video.id).availability,'missing');
});
test('Cancelled scans can resume and cannot infer missing records',async t=>{
  const {library,source} = await fixture(t); const keep = path.join(source,'keep.mp4'); await fs.writeFile(keep,'data');
  const id = await library.addSource(source); await scanned(library,id); const original = library.files[0]; await fs.unlink(keep);
  for(let i=0;i<100;i++) await fs.writeFile(path.join(source,`item ${i}.mp4`),'sample');
  await library.refresh(id); await library.cancel(id);
  await wait(()=>library.state.sources[0].scanStatus==='cancelled','cancelled'); assert.notEqual(library.find(original.id).availability,'missing');
  await library.refresh(id); await scanned(library,id); assert.equal(library.files.length,101); assert.equal(library.find(original.id).availability,'missing');
});
test('Concurrent imports of the same path create only one record',async t=>{
  const {library,source} = await fixture(t), file = path.join(source,'parallel.mp4'); await fs.writeFile(file,'data');
  const records = await Promise.all([library.add(file),library.add(file),library.add(file)]);
  assert.equal(new Set(records.map(item=>item.id)).size,1); assert.equal(library.files.length,1);
});
test('Overlapping sources do not duplicate records; moving between sources preserves the ID',async t=>{
  const {library,source,base} = await fixture(t); const child = path.join(source,'child'); await fs.mkdir(child);
  const file = path.join(child,'video.mp4'); await fs.writeFile(file,'data');
  const parent = await library.addSource(source); await scanned(library,parent); const previous = library.files[0];
  const nested = await library.addSource(child); await scanned(library,nested); assert.equal(library.files.length,1);
  const destination = path.join(base,'second'); await fs.mkdir(destination); await fs.rename(file,path.join(destination,'video.mp4'));
  const second = await library.addSource(destination); await scanned(library,second);
  assert.equal(library.files.length,1); assert.equal(library.find(previous.id).sourceId,second); assert.equal(library.find(previous.id).availability,'available');
});
test('Restart keeps source/video IDs and progress, then rechecks source availability',async t=>{
  const {library,source,data} = await fixture(t); await fs.writeFile(path.join(source,'restart.mp4'),'data');
  const id = await library.addSource(source); await scanned(library,id); const previous = library.files[0]; await library.progress(previous,2,10,'unfinished');
  await library.pauseMedia(true); await library.close(); const reopened = new Library(data,root,[],{autoScan:true,mediaEnabled:false}); t.after(()=>reopened.close()); await reopened.ready();
  assert.equal(reopened.state.media.paused,true);
  await scanned(reopened,id); assert.equal(reopened.files.length,1); assert.equal(reopened.find(previous.id).position,2); assert.equal(reopened.find(previous.id).availability,'available');
});
test('A recorded source on an unavailable Windows mount is offline and retains its cached record',async t=>{
  if (process.platform!=='win32') return t.skip('Windows mount classification');
  const {library,source,data} = await fixture(t); await fs.writeFile(path.join(source,'offline.mp4'),'data');
  const id = await library.addSource(source); await scanned(library,id); const previous = library.files[0]; await library.close();
  let unused;
  for (const letter of ['Z','Y','X','W','V','U']) { try { await fs.stat(letter+':\\'); } catch(error) { if(error.code==='ENOENT') { unused=letter+':\\'; break; } } }
  if (!unused) return t.skip('No unavailable mount available for simulation');
  // Modify only the isolated test DB to represent a previously registered,
  // now absent mount. This does not disconnect hardware or change system drives.
  const {DatabaseSync} = require('node:sqlite'); const db = new DatabaseSync(path.join(data,'library.sqlite'));
  db.prepare('UPDATE sources SET path=?,path_key=? WHERE id=?').run(path.join(unused,'FixtureVideos'),path.join(unused,'FixtureVideos').toLowerCase(),id); db.close();
  const reopened = new Library(data,root,[],{autoScan:true,mediaEnabled:false}); t.after(()=>reopened.close()); await reopened.ready();
  await wait(()=>reopened.state.sources[0].scanStatus==='error','offline scan');
  assert.equal(reopened.state.sources[0].status,'offline'); assert.equal(reopened.find(previous.id).availability,'offline'); assert.equal(reopened.files.length,1);
});
test('A junction makes enumeration incomplete, preventing false missing-file inference',async t=>{
  const {library,source,base} = await fixture(t), file = path.join(source,'preserve.mp4'); await fs.writeFile(file,'data');
  const id = await library.addSource(source); await scanned(library,id); const previous = library.files[0]; await fs.unlink(file);
  const outside = path.join(base,'outside'); await fs.mkdir(outside); await fs.writeFile(path.join(outside,'unselected.mp4'),'data');
  const link = path.join(source,'junction'); await fs.symlink(outside,link,process.platform==='win32'?'junction':'dir');
  await library.refresh(id); await wait(()=>library.state.sources[0].scanStatus==='error','incomplete enumeration');
  assert.equal(library.files.length,1); assert.notEqual(library.find(previous.id).availability,'missing');
});
