const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {randomUUID}=require('node:crypto');
const {Library}=require('../dist/electron/library');
const {MediaJobs}=require('../dist/electron/media-jobs');
const {sampleTimes,clipStart}=require('../dist/electron/preview-service');
const {byteRange,cacheResponse}=require('../dist/electron/cache-response');
const {makeSample}=require('../dist/electron/sample-video');
const root=path.resolve(__dirname,'..');
async function wait(check,label){const until=Date.now()+15000;while(Date.now()<until){if(check())return;await new Promise(resolve=>setTimeout(resolve,15));}throw new Error('Timeout: '+label);}
async function fixture(t,seconds=6){
  await fs.mkdir(path.join(root,'.p3-smoke'),{recursive:true});const base=await fs.mkdtemp(path.join(root,'.p3-smoke','unit-')),data=path.join(base,'data');await fs.mkdir(data);
  const video=path.join(base,'测试 视频.avi');await makeSample(video,64,36,seconds);
  const library=new Library(data,root,[],{autoScan:false,mediaEnabled:false});t.after(()=>library.close());await library.ready();
  const file=await library.add(video);return {base,data,video,library,file};
}
test('Sampling remains discrete, finite and capped at twenty; short clips use fewer points',()=>{
  assert.deepEqual(sampleTimes(0),[]);assert.deepEqual(sampleTimes(Infinity),[]);assert.deepEqual(sampleTimes(.1),[0]);
  assert.equal(sampleTimes(1200).length,20);assert.equal(sampleTimes(6).length,3);assert.equal(sampleTimes(6).at(-1),5.85);
  assert.equal(clipStart(19,20),12);assert.equal(clipStart(3,6),0);
});
test('One media slot prioritizes requested previews and cancels queued work',async()=>{
  const jobs=new MediaJobs(),order=[];let release;
  const first=jobs.run(0,()=>new Promise(resolve=>{release=resolve;order.push('cover');}));
  const low=jobs.run(0,async()=>order.push('next-cover')),high=jobs.run(20,async()=>order.push('preview'));
  const controller=new AbortController(),cancel=jobs.run(30,async()=>order.push('cancelled'),controller.signal);
  const rejected=assert.rejects(cancel,/取消/);controller.abort();release();await Promise.all([first,low,high,rejected]);
  assert.deepEqual(order,['cover','preview','next-cover']);jobs.close();
});
test('Cache responses implement bounded and suffix ranges, HEAD and invalid-range rejection',async t=>{
  const {base}=await fixture(t,.1),file=path.join(base,'bytes.bin');await fs.writeFile(file,'0123456789');
  assert.deepEqual(byteRange('bytes=-3',10),{start:7,end:9});assert.equal(byteRange('bytes=11-',10),false);assert.equal(byteRange('bytes=0-1,5-6',10),false);
  const response=await cacheResponse(new Request('https://local/asset',{headers:{Range:'bytes=2-5'}}),file,'video/webm');
  assert.equal(response.status,206);assert.equal(response.headers.get('content-range'),'bytes 2-5/10');assert.equal(await response.text(),'2345');
  const head=await cacheResponse(new Request('https://local/asset',{method:'HEAD'}),file,'video/webm');assert.equal(head.headers.get('content-length'),'10');assert.equal(await head.text(),'');
  assert.equal((await cacheResponse(new Request('https://local/asset',{headers:{Range:'bytes=100-'}}),file,'video/webm')).status,416);
});
test('Real FFmpeg creates actual-time stills and a silent VP9 WebM; cached previews remain usable offline',async t=>{
  const {library,file,video}=await fixture(t),token=randomUUID();
  const manifest=await library.preview(file.id,file.revision,token,true);assert.equal(manifest.samples.length,3);assert.equal(manifest.complete,true);
  assert.deepEqual(manifest.samples.map(asset=>asset.time),[0,2.9,5.9]);assert.ok(manifest.samples.every(asset=>asset.bytes>0));
  const clip=await library.previewClip(file.id,file.revision,5.8,token);assert.ok(clip.duration>5.5&&clip.duration<=6.1);assert.equal(clip.time,0);
  const resource=await library.assetFile(clip.id);assert.equal(resource.mime,'video/webm');
  await fs.rename(video,video+'.offline');
  const cached=await library.preview(file.id,file.revision,token,false);assert.deepEqual(cached.samples,manifest.samples);
  assert.equal((await library.previewClip(file.id,file.revision,4,token)).id,clip.id);
  await library.cancelPreview(token);
});
test('Immediate re-entry after cancellation retains completed frames without joining aborted work',async t=>{
  const {library,file}=await fixture(t,30),token=randomUUID();
  const request=library.preview(file.id,file.revision,token,true),rejected=assert.rejects(request,/取消/);
  await wait(()=>library.state.cache.active?.done>=2,'partial extraction');
  const cancelling=library.cancelPreview(token),next=randomUUID(),partialRequest=library.preview(file.id,file.revision,next,false),renewed=library.preview(file.id,file.revision,next,true);
  await cancelling;await rejected;const partial=await partialRequest;assert.ok(partial.samples.length>=2&&partial.samples.length<15);
  const done=await renewed;assert.equal(done.samples.length,15);assert.equal(done.complete,true);
  assert.equal(done.samples[0].id,partial.samples[0].id);await library.cancelPreview(next);
});
test('Chosen covers and queue/progress survive full cache clear and restart',async t=>{
  const {library,file,data}=await fixture(t),token=randomUUID(),item=await library.addQueue(file.id,'end');await library.progress(file,2,6,'unfinished');
  const manifest=await library.preview(file.id,file.revision,token,true);await library.chooseCover(manifest.samples[1].id);
  const chosen=library.find(file.id),assetId=chosen.coverUrl.split('/').at(-1);assert.equal(chosen.customCoverTime,2.9);
  await library.clearCache(true);assert.equal(library.find(file.id).coverUrl,chosen.coverUrl);assert.ok(await library.assetFile(assetId));
  assert.equal((await library.queue()).nextItemId,item);assert.equal(library.find(file.id).position,2);assert.equal(library.state.media.paused,true);
  assert.equal(library.state.cache.imageBytes,0);assert.ok(library.state.cache.protectedBytes>0);
  await library.close();const reopened=new Library(data,root,[],{autoScan:false,mediaEnabled:false});t.after(()=>reopened.close());await reopened.ready();
  assert.equal(reopened.find(file.id).coverUrl,chosen.coverUrl);assert.equal((await reopened.queue()).nextItemId,item);assert.equal(reopened.find(file.id).position,2);
  await reopened.resetCover(file.id);assert.equal(reopened.find(file.id).customCoverTime,null);
});
test('Revision changes reject old preview results while retaining protected cover data',async t=>{
  const {library,file,video}=await fixture(t),token=randomUUID(),manifest=await library.preview(file.id,file.revision,token,true);
  await library.chooseCover(manifest.samples[0].id);await fs.appendFile(video,'changed content');const revised=await library.verify(file.id);
  assert.equal(revised.revision,2);assert.equal(library.find(file.id).customCoverTime,null);assert.equal(await library.assetFile(manifest.samples[0].id),null);
  await assert.rejects(library.preview(file.id,1,randomUUID(),true),/变化/);assert.ok(library.state.cache.protectedBytes>0);await library.cancelPreview(token);
});
test('LRU budgets evict unprotected images/clips and preserve chosen covers and pinned samples',async t=>{
  const {library,file,data}=await fixture(t);await library.close();const db=new DatabaseSync(path.join(data,'library.sqlite'));
  const insert=db.prepare('INSERT INTO preview_assets(id,video_id,revision,kind,requested_time,sample_time,filename,size,protected,last_used) VALUES(?,?,?,?,?,?,?,?,?,?)');
  await fs.mkdir(path.join(data,'previews'),{recursive:true});await fs.mkdir(path.join(data,'user-covers'),{recursive:true});
  const assets=[];
  for(const [index,kind,protected] of [[0,'still',0],[1,'still',0],[2,'clip',0],[3,'clip',0],[4,'cover',1]]){
    const id=randomUUID(),filename=id+(kind==='clip'?'.webm':'.jpg');await fs.writeFile(path.join(data,protected?'user-covers':'previews',filename),Buffer.alloc(600000));
    insert.run(id,file.id,1,kind,index,index,filename,600000,protected,'2026-01-0'+(index+1));assets.push(id);
  }
  db.prepare('INSERT INTO cover_choices VALUES(?,?,?)').run(file.id,1,assets[4]);db.close();
  const reopened=new Library(data,root,[],{autoScan:false,mediaEnabled:false});t.after(()=>reopened.close());await reopened.ready();
  const token=randomUUID();await reopened.preview(file.id,1,token,false);await reopened.cacheLimits(1,1);
  assert.equal(reopened.state.cache.imageBytes,1200000);assert.equal(reopened.state.cache.clipBytes,600000);assert.equal(reopened.state.cache.protectedBytes,600000);
  await reopened.cancelPreview(token);assert.equal(reopened.state.cache.imageBytes,600000);assert.ok(await reopened.assetFile(assets[4]));
});
