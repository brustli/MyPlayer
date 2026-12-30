import { useEffect,useRef,useState,type ReactNode } from 'react';
import type { CacheState,OpenedFile,PreviewAsset,PreviewManifest,Reply } from '../shared/types';

export function previewTime(seconds:number):string {
  const value=Math.max(0,Number.isFinite(seconds)?seconds:0),hours=Math.floor(value/3600),minutes=Math.floor(value/60)%60;
  return `${hours?hours+':':''}${String(minutes).padStart(2,'0')}:${(value%60).toFixed(1).padStart(4,'0')}`;
}
export function nearestSample(samples:PreviewAsset[],time:number):PreviewAsset|undefined {
  return samples.reduce<PreviewAsset|undefined>((best,sample)=>!best||Math.abs(sample.time-time)<Math.abs(best.time-time)?sample:best,undefined);
}
export function PreviewArea({file,active,generate,nonce,inspect,request,children,progress}: {
  file:OpenedFile;active:boolean;generate:boolean;nonce:number;inspect:()=>void;request:()=>void;children:ReactNode;progress:CacheState['active'];
}) {
  const [manifest,setManifest]=useState<PreviewManifest|null>(null),[busy,setBusy]=useState<'still'|'clip'|null>(null);
  const [error,setError]=useState(''),[note,setNote]=useState(''),[ratio,setRatio]=useState(0);
  const [clip,setClip]=useState<PreviewAsset|null>(null),[clipTime,setClipTime]=useState(0);
  const stillToken=useRef<string|null>(null),clipToken=useRef<string|null>(null),video=useRef<HTMLVideoElement|null>(null);
  const releaseClip=()=>{
    video.current?.pause();if(video.current){video.current.removeAttribute('src');video.current.load();}
    const token=clipToken.current;clipToken.current=null;if(token)void window.myplayer.cancelPreview(token);
  };
  useEffect(()=>{
    setManifest(null);setClip(null);setError('');setNote('');setBusy(null);
    if(!active)return;
    const token=crypto.randomUUID();stillToken.current=token;setBusy('still');
    void window.myplayer.preview(file.id,file.revision??1,token,generate).then(reply=>{
      if(stillToken.current!==token)return;
      if(reply.ok)setManifest(reply.value);else if(!reply.error.includes('取消'))setError(reply.error);
      setBusy(null);
    }).catch(exception=>{if(stillToken.current===token){setError(String(exception));setBusy(null);}});
    return ()=>{stillToken.current=null;void window.myplayer.cancelPreview(token);releaseClip();};
  },[file.id,file.revision,active,generate,nonce]);
  const sample=nearestSample(manifest?.samples??[],ratio*file.duration);
  async function dynamic() {
    releaseClip();setClip(null);setError('');setNote('');setBusy('clip');
    const token=crypto.randomUUID();clipToken.current=token;
    try {
      const reply=await window.myplayer.previewClip(file.id,file.revision??1,sample?.time??0,token);
      if(clipToken.current!==token)return;
      if(reply.ok){setClip(reply.value);setClipTime(0);}else if(!reply.error.includes('取消'))setError(reply.error);
    } catch(exception){if(clipToken.current===token)setError(String(exception));}
    finally{if(clipToken.current===token)setBusy(null);}
  }
  async function choose() {
    if(!sample)return;setError('');const reply=await window.myplayer.chooseCover(sample.id);
    if(reply.ok)setNote('已保存为自选封面');else setError(reply.error);
  }
  const image=active&&sample?sample.url:file.coverUrl;
  const currentProgress=progress?.videoId===file.id?progress:null;
  return <div className="preview-area">
    <div className={`poster ${active?'inspecting':''}`} onPointerEnter={event=>{
      const rect=event.currentTarget.getBoundingClientRect();setRatio(Math.max(0,Math.min(1,(event.clientX-rect.left)/rect.width)));inspect();
    }} onPointerMove={event=>{
      if(clip)return;const rect=event.currentTarget.getBoundingClientRect();setRatio(Math.max(0,Math.min(1,(event.clientX-rect.left)/rect.width)));
    }}>
      {active&&clip?<video ref={video} className="preview-video" data-video-id={file.id} src={clip.url} muted playsInline autoPlay loop preload="metadata" disablePictureInPicture
        onLoadedMetadata={event=>{event.currentTarget.muted=true;event.currentTarget.volume=0;}}
        onTimeUpdate={event=>setClipTime(event.currentTarget.currentTime)} onError={()=>{setError('此预览无法解码，可继续使用正式播放');releaseClip();setClip(null);}}/>
        :image?<img src={image} alt={`${file.name} 的${active&&sample?'擦看截图':'封面'}`} loading="lazy" onError={()=>{if(active)setError('图片缓存已失效，请重新生成');}}/>
        :<div className="poster-placeholder"><svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="m9 5 11 7-11 7V5Z"/></svg><small>{file.mediaStatus==='error'?'封面生成失败':file.mediaStatus==='processing'?'正在生成封面':'等待封面'}</small></div>}
      {children}
      {active&&<span className="scrub-label">{clip?`静音 · ${previewTime(clip.time+clipTime)}`:sample?`截图 · ${previewTime(sample.time)}`:busy?'正在读取预览':'尚无擦看缓存'}</span>}
      {active&&!clip&&sample&&<div className="sample-ticks" aria-hidden="true">{manifest!.samples.map(item=><i key={item.id} className={item.id===sample.id?'chosen':''}/>)}</div>}
    </div>
    {active&&<div className="preview-tools" onClick={event=>event.stopPropagation()} onDoubleClick={event=>event.stopPropagation()}>
      <div className="preview-actions">{!manifest?.complete&&<button disabled={Boolean(busy)} onClick={request}>{manifest?.samples.length?'继续生成擦看':'生成擦看'}</button>}
        <button disabled={Boolean(busy)} onClick={()=>{if(clip){releaseClip();setClip(null);}else void dynamic();}}>{clip?'停止预览':'静音预览'}</button>
        <button disabled={!sample||Boolean(clip)||Boolean(busy)} onClick={()=>{void choose();}}>此截图作封面</button></div>
      {busy&&<p>{busy==='clip'?'正在准备静音片段':currentProgress?`正在生成截图 ${currentProgress.done} / ${currentProgress.total}`:'预览任务等待中…'}</p>}
      {!busy&&manifest&&<p>{manifest.samples.length} / {manifest.planned||'?'} 张截图 · {clip?'主动静音预览':'横向移动查看采样画面'}</p>}
      {error&&<p className="preview-error" role="status">{error}</p>}{note&&<p className="preview-success">{note}</p>}
    </div>}
  </div>;
}
const space=(bytes:number)=>bytes>=1073741824?`${(bytes/1073741824).toFixed(2)} GiB`:`${(bytes/1048576).toFixed(1)} MiB`;
export function CacheSettings({cache,run,clear}: {cache:CacheState;run:(operation:Promise<Reply<any>>)=>Promise<any>;clear:(covers:boolean)=>void}) {
  const [images,setImages]=useState(cache.imageLimit/1048576),[clips,setClips]=useState(cache.clipLimit/1048576);
  useEffect(()=>{setImages(cache.imageLimit/1048576);setClips(cache.clipLimit/1048576);},[cache.imageLimit,cache.clipLimit]);
  return <section className="cache-settings"><div><strong>预览缓存</strong><p>截图 {space(cache.imageBytes)} · 自动封面 {space(cache.coverBytes)} · 动态 {space(cache.clipBytes)} · 自选封面 {space(cache.protectedBytes)}</p>
    <small>自选封面单独保留；正在使用的预览离开后再按预算回收。</small></div>
    <div className="cache-controls"><label>图片预算<input type="number" aria-label="图片缓存预算 MiB" min="1" max="32768" value={images} onChange={event=>setImages(Number(event.target.value))}/>MiB</label>
      <label>动态预算<input type="number" aria-label="动态缓存预算 MiB" min="1" max="32768" value={clips} onChange={event=>setClips(Number(event.target.value))}/>MiB</label>
      <button className="button" onClick={()=>{void run(window.myplayer.cacheLimits(images,clips));}}>保存预算</button>
      <button className="button" onClick={()=>clear(false)}>清理预览缓存</button><button className="button" onClick={()=>clear(true)}>连同自动封面清理</button></div>
    <p className="cache-note">连同自动封面清理会暂停后台封面生成，可在左侧手动继续。</p></section>;
}
