import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { createHash,randomUUID } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { net,type BrowserWindow } from 'electron';
import type { Library } from './library';
import type { Player } from './player';
import type { PlaybackController } from './playback-controller';
import { makeSample } from './sample-video';
import { runMedia } from './media-jobs';

async function wait(check:()=>boolean|Promise<boolean>,label:string):Promise<void>{
  const until=Date.now()+25000;while(Date.now()<until){if(await check())return;await new Promise(resolve=>setTimeout(resolve,60));}throw new Error(`P3 smoke timeout: ${label}`);
}
export async function runPreviewSmoke(context:{root:string;dataDir:string;library:Library;player:Player;playback:PlaybackController;browser:()=>BrowserWindow;softwareRenderingForced:boolean}):Promise<void>{
  const {root,dataDir,library,player,playback,browser}=context,passed:string[]=[],measurements:Record<string,number>={};
  const pass=(label:string)=>{passed.push(label);console.log(`[PASS] ${label}`);};
  const js=<T=any>(code:string):Promise<T>=>browser().webContents.executeJavaScript(code);
  const fixtures=path.join(root,'.p3-smoke',`fixtures-${Date.now()}`),source=path.join(fixtures,'预览收藏');await fs.mkdir(source,{recursive:true});
  const main=path.join(fixtures,'正式播放 A.avi'),portrait=path.join(source,'竖屏检视 B.avi'),landscape=path.join(source,'横屏检视 C.avi'),black=path.join(source,'黑场开头.avi'),damaged=path.join(source,'损坏样本.mkv');
  await makeSample(main,160,90,24);await makeSample(portrait,90,160,12);await makeSample(landscape,160,90,10);await fs.writeFile(damaged,'not a video');
  await runMedia(path.join(root,'.tools/ffmpeg/bin/ffmpeg.exe'),['-nostdin','-hide_banner','-loglevel','error','-y','-f','lavfi','-i',
    'color=black:s=160x90:r=10:d=3[b];testsrc2=s=160x90:r=10:d=5[c];[b][c]concat=n=2:v=1:a=0','-an','-c:v','rawvideo','-pix_fmt','bgr24','-threads','1',black],new AbortController().signal);
  const paths=[main,portrait,landscape,black,damaged],digest=async(file:string)=>createHash('sha256').update(await fs.readFile(file)).digest('hex');
  const hashes=await Promise.all(paths.map(digest));const a=await library.add(main),sourceId=await library.addSource(source);
  await wait(()=>library.state.sources.find(item=>item.id===sourceId)?.scanStatus==='completed'&&library.files.length===5,'source import');
  await wait(()=>library.files.filter(file=>file.mediaStatus==='ready').length===4&&library.files.find(file=>file.path===damaged)?.mediaStatus==='error','covers');
  const b=library.files.find(file=>file.path===portrait)!,c=library.files.find(file=>file.path===landscape)!,d=library.files.find(file=>file.path===damaged)!,blackFile=library.files.find(file=>file.path===black)!;
  const readOnly=new DatabaseSync(path.join(dataDir,'library.sqlite'),{readOnly:true});
  try{assert.ok(Number(readOnly.prepare('SELECT sample_time FROM assets WHERE video_id=?').get(blackFile.id)!.sample_time)>=3);}finally{readOnly.close();}
  assert.equal(player.pid,undefined);await wait(()=>js('document.querySelectorAll(".card").length===5'),'renderer');
  pass('Real cover extraction skips an initial almost-black candidate while import never starts formal playback');
  const hover=(id:string,ratio=.5)=>js(`(()=>{const el=document.querySelector('[data-file-id="${id}"] .poster'),r=el.getBoundingClientRect();el.dispatchEvent(new PointerEvent('pointerover',{bubbles:true,clientX:r.left+r.width*${ratio},clientY:r.top+10,pointerId:1}));el.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,clientX:r.left+r.width*${ratio},clientY:r.top+10,pointerId:1}));})()`);
  const leave=(id:string)=>js(`document.querySelector('[data-file-id="${id}"]').dispatchEvent(new PointerEvent('pointerout',{bubbles:true,relatedTarget:document.body,pointerId:1}))`);
  const cardClick=(id:string,text:string)=>js(`(()=>{const card=document.querySelector('[data-file-id="${id}"]');[...card.querySelectorAll('button')].find(button=>button.textContent==='${text}').click();})()`);
  await hover(b.id);await wait(()=>js('document.querySelectorAll(".preview-tools").length===1'),'cached hover');assert.equal(library.state.cache.imageBytes,0);assert.equal(library.state.cache.active,null);await leave(b.id);
  await hover(c.id);await leave(c.id);assert.equal(library.state.cache.imageBytes,0);assert.equal(player.pid,undefined);
  pass('Ordinary pointer inspection reads cached metadata and never starts extraction or dynamic playback');
  const queueA=await library.addQueue(a.id,'end');await library.addQueue(c.id,'end');await playback.playQueue(queueA,'start');await wait(()=>player.state.position>.6,'formal playback');await player.pause();
  const owned=player.pid,sessionId=player.state.sessionId,position=player.state.position,queue=await library.queue();
  const untouched=()=>{assert.equal(player.pid,owned);assert.equal(player.state.sessionId,sessionId);assert.equal(player.state.fileId,a.id);assert.equal(player.state.status,'paused');assert.ok(Math.abs(player.state.position-position)<.15);};
  const stillStart=Date.now();await cardClick(b.id,'擦看');
  await wait(()=>js(`Boolean(document.querySelector('[data-file-id="${b.id}"] .sample-ticks'))`),'stills in real renderer');measurements.coldStillsMs=Date.now()-stillStart;
  const token=randomUUID(),manifest=await library.preview(b.id,b.revision!,token,false);assert.equal(manifest.samples.length,6);assert.equal(manifest.complete,true);
  await wait(()=>js(`document.querySelector('[data-file-id="${b.id}"] .poster img').naturalWidth===640`),'preview image dimensions');untouched();assert.deepEqual(await library.queue(),queue);
  pass('Explicit still generation renders real 640×360 portrait frames while the formal player and queue stay unchanged');
  await hover(b.id,0);await wait(()=>js(`document.querySelector('[data-file-id="${b.id}"] .scrub-label').textContent.includes('00:00.0')`),'first sample');
  const firstImage=await js(`document.querySelector('[data-file-id="${b.id}"] .poster img').src`);await hover(b.id,1);
  await wait(()=>js(`document.querySelector('[data-file-id="${b.id}"] .poster img').src!==${JSON.stringify(firstImage)}`),'last sample');
  const last=manifest.samples.at(-1)!;assert.ok((await js<string>(`document.querySelector('[data-file-id="${b.id}"] .scrub-label').textContent`)).includes((last.time%60).toFixed(1)));
  pass('Horizontal pointer movement selects discrete cached frames and shows their actual decoded sampling timestamp');
  await cardClick(b.id,'此截图作封面');await wait(()=>library.find(b.id).customCoverTime===last.time,'chosen cover');const chosen=library.find(b.id).coverUrl!;
  assert.ok(chosen.startsWith('myplayer://asset/'));untouched();assert.deepEqual(await library.queue(),queue);
  const pictures=path.join(root,'docs/screenshots');await fs.mkdir(pictures,{recursive:true});await new Promise(resolve=>setTimeout(resolve,250));
  await fs.writeFile(path.join(pictures,'p3-still.png'),(await browser().webContents.capturePage()).toPNG());
  pass('Selecting a sampled frame saves its protected cover and timestamp without modifying formal playback');
  const clipStart=Date.now();await cardClick(b.id,'静音预览');
  await wait(()=>js('Boolean(document.querySelector(".preview-video"))'),'clip element');
  await wait(()=>js('document.querySelector(".preview-video").readyState>=2 && document.querySelector(".preview-video").currentTime>.2'),'actual Electron VP9 decoding');measurements.coldClipMs=Date.now()-clipStart;
  const decoded=await js('(()=>{const v=document.querySelector(".preview-video");return {muted:v.muted,volume:v.volume,width:v.videoWidth,height:v.videoHeight,src:v.src,count:document.querySelectorAll("video").length};})()');
  assert.equal(decoded.muted,true);assert.equal(decoded.volume,0);assert.equal(decoded.width,640);assert.equal(decoded.height,360);assert.equal(decoded.count,1);untouched();assert.deepEqual(await library.queue(),queue);
  const cachedAsset=decoded.src.split('/').at(-1),range=await net.fetch(decoded.src,{headers:{Range:'bytes=0-63'}});
  assert.equal(range.status,206);assert.equal((await range.arrayBuffer()).byteLength,64);assert.ok(range.headers.get('content-range')?.startsWith('bytes 0-63/'));
  assert.equal((await net.fetch('myplayer://asset/unknown-asset')).status,404);
  pass('The real Electron video element decodes the silent VP9 WebM through the restricted, byte-range cache protocol');
  await player.pause();const playingAt=player.state.position;await wait(()=>player.state.position>playingAt+.3,'formal player advances with preview');await player.pause();
  assert.equal(player.pid,owned);assert.equal(player.state.sessionId,sessionId);assert.deepEqual(await library.queue(),queue);
  await new Promise(resolve=>setTimeout(resolve,250));await fs.writeFile(path.join(pictures,'p3-dynamic.png'),(await browser().webContents.capturePage()).toPNG());
  pass('Dynamic preview coexists with the same formal mpv session without changing its load, pause controls or queue');
  await cardClick(c.id,'擦看');await wait(()=>js(`Boolean(document.querySelector('[data-file-id="${c.id}"] .sample-ticks'))`),'second preview');
  assert.equal(await js('document.querySelectorAll(".preview-video").length'),0);await cardClick(c.id,'静音预览');
  await wait(()=>js(`document.querySelector('.preview-video')?.dataset.videoId==='${c.id}' && document.querySelector('.preview-video').readyState>=2`),'one dynamic card');
  assert.equal(await js('document.querySelectorAll(".preview-video").length'),1);await leave(c.id);await wait(()=>js('document.querySelectorAll(".preview-video").length===0'),'leave stops preview');
  pass('Switching inspection removes the previous preview, and leaving the card stops the single dynamic video');
  await fs.rename(source,source+'.disconnected');await library.refresh(sourceId);await wait(()=>library.state.sources[0].scanStatus==='error','unavailable source');
  const hotStart=Date.now();await hover(b.id,1);await wait(()=>js(`Boolean(document.querySelector('[data-file-id="${b.id}"] .sample-ticks'))`),'offline stills');
  await cardClick(b.id,'静音预览');await wait(()=>js('document.querySelector(".preview-video")?.readyState>=2'),'offline cached clip');measurements.hotOfflineClipMs=Date.now()-hotStart;
  assert.equal((await js('document.querySelector(".preview-video").src')).split('/').at(-1),cachedAsset);assert.equal(player.state.fileId,a.id);assert.deepEqual((await library.queue()).items.map(item=>item.id),queue.items.map(item=>item.id));
  await cardClick(b.id,'停止预览');await hover(b.id,0);await cardClick(b.id,'静音预览');
  await wait(()=>js(`Boolean(document.querySelector('[data-file-id="${b.id}"] .preview-error'))`),'uncached offline segment');
  assert.equal(await js('document.querySelectorAll(".preview-video").length'),0);assert.equal(player.state.fileId,a.id);
  pass('An inaccessible source retains cached stills and clips; an uncached segment reports failure without affecting formal playback');
  await fs.rename(source+'.disconnected',source);await library.refresh(sourceId);await wait(()=>library.state.sources[0].scanStatus==='completed','source restore');
  await cardClick(d.id,'擦看');await wait(()=>js(`Boolean(document.querySelector('[data-file-id="${d.id}"] .preview-error'))`),'damaged preview error');
  await wait(()=>!library.state.cache.active,'failed job finished');const bytesAfterFailure=library.state.cache.imageBytes;await leave(d.id);await hover(d.id);await leave(d.id);
  assert.equal(library.state.cache.imageBytes,bytesAfterFailure);assert.equal(player.state.fileId,a.id);assert.equal(player.state.sessionId,sessionId);
  pass('Damaged-media preview failure is local to the card, leaves formal playback available and does not retry on hover');
  await js('[...document.querySelectorAll(".top-actions button")].find(button=>button.textContent==="设置").click()');await wait(()=>js('Boolean(document.querySelector(".cache-settings"))'),'cache settings');
  await js(`(()=>{const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;for(const [label,value] of [['图片缓存预算 MiB','128'],['动态缓存预算 MiB','256']]){const input=document.querySelector('[aria-label="'+label+'"]');setter.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));}})()`);
  await js('[...document.querySelectorAll(".cache-controls button")].find(button=>button.textContent==="保存预算").click()');await wait(()=>library.state.cache.imageLimit===128*1048576&&library.state.cache.clipLimit===256*1048576,'saved budget');
  await new Promise(resolve=>setTimeout(resolve,250));await fs.writeFile(path.join(pictures,'p3-cache.png'),(await browser().webContents.capturePage()).toPNG());
  pass('Actual cache settings display usage and persist separate image and clip budgets');
  await js('[...document.querySelectorAll(".cache-controls button")].find(button=>button.textContent==="连同自动封面清理").click()');
  await wait(()=>library.state.cache.imageBytes===0&&library.state.cache.clipBytes===0&&library.state.cache.coverBytes===0&&library.state.media.paused,'cache cleared');
  assert.equal(library.find(b.id).coverUrl,chosen);assert.ok(library.state.cache.protectedBytes>0);assert.equal(player.state.sessionId,sessionId);assert.deepEqual((await library.queue()).items.map(item=>item.id),queue.items.map(item=>item.id));
  assert.ok(library.find(a.id).position>.5);pass('Full generated-cache cleanup preserves protected covers, queue, history and resume positions and pauses bulk cover generation');
  await browser().webContents.reload();await wait(()=>js('Boolean(document.querySelector("h1"))'),'reload');await wait(()=>js(`document.querySelector('[data-file-id="${b.id}"] .poster img')?.complete`),'protected cover rendered');
  assert.equal(library.find(b.id).coverUrl,chosen);assert.equal(library.state.cache.clipLimit,256*1048576);assert.equal(player.pid,owned);assert.equal(player.state.sessionId,sessionId);
  pass('Browser reload retains the chosen cover, saved budgets and original formal player session');
  await player.shutdown();await library.cancelPreview(token);assert.deepEqual(await Promise.all(paths.map(digest)),hashes);
  pass('All preview, cover selection and cleanup operations leave generated original video bytes unchanged');
  await fs.writeFile(path.join(root,context.softwareRenderingForced?'docs/p3-smoke-results.json':'docs/p3-gpu-smoke-results.json'),JSON.stringify({testedAt:new Date().toISOString(),
    mode:'Real Electron VP9 decode and ffprobe/FFmpeg + independent real mpv IPC (formal video/audio null outputs)',passed,measurements,
    softwareRenderingForced:context.softwareRenderingForced,
    stillManual:['Physical pointer interaction','Real codecs, audio, HDR and non-square pixels','Removable-drive unplug/reconnect','Playback contention on actual disks','Multi-monitor/DPI']},null,2));
}
