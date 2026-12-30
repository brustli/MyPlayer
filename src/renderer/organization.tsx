import {useEffect,useId,useRef,useState} from 'react';
import type {OpenedFile,VideoTag,RelocationPlan,Reply} from '../shared/types';
type Run=(operation:Promise<Reply<any>>)=>Promise<any>;
export function TagEditor({ids,tags,run}:{ids:string[];tags:VideoTag[];run:Run}){
  const [name,setName]=useState(''),listId=useId();
  return <div className="tag-editor"><input aria-label="标签名称" placeholder="输入或选择标签" maxLength={40} value={name} list={listId} onChange={event=>setName(event.target.value)}/>
    <datalist id={listId}>{tags.map(tag=><option key={tag.id} value={tag.name}/>)}</datalist>
    <button disabled={!name.trim()||!ids.length} onClick={()=>{void run(window.myplayer.tagVideos(ids,name,true));}}>添加标签</button>
    <button disabled={!name.trim()||!ids.length} onClick={()=>{void run(window.myplayer.tagVideos(ids,name,false));}}>移除标签</button></div>;
}
export function BulkOrganization({files,tags,run,clear}:{files:OpenedFile[];tags:VideoTag[];run:Run;clear:()=>void}){
  if(!files.length)return null;const ids=files.map(file=>file.id);
  return <section className="bulk-organization" aria-label="批量整理"><div className="bulk-heading"><strong>已多选 {files.length} 条</strong><details><summary>查看所选文件</summary><ul>{files.map(file=><li key={file.id} title={file.path}>{file.name}</li>)}</ul></details><button onClick={clear}>清除多选</button></div>
    <div className="bulk-actions">{(['favorite','candidate'] as const).map(field=><span key={field}>
      <button onClick={()=>{void run(window.myplayer.organize(ids,field,true));}}>{field==='favorite'?'批量收藏':'加入候选'}</button>
      <button onClick={()=>{void run(window.myplayer.organize(ids,field,false));}}>{field==='favorite'?'取消收藏':'移出候选'}</button></span>)}
      <TagEditor ids={ids} tags={tags} run={run}/></div></section>;
}
export function RelocationReview({plan,close,applied}:{plan:RelocationPlan;close:()=>void;applied:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  useEffect(()=>{dialog.current?.showModal();return()=>{dialog.current?.close();};},[]);
  async function confirm(){setBusy(true);setError('');try{const reply=await window.myplayer.confirmRelocation(plan.token);if(reply.ok)applied();else setError(reply.error);}catch(exception){setError(String(exception));}finally{setBusy(false);}}
  return <dialog ref={dialog} className="relocation-review" aria-label="重新定位关联预览" onCancel={event=>{event.preventDefault();if(!busy)close();}}>
    <h2>重新定位关联预览</h2><p>此操作更新视频库中的位置，保留收藏、标签、候选、队列和历史关联。</p>
    <dl><dt>原位置</dt><dd>{plan.from}</dd><dt>新位置</dt><dd>{plan.to}</dd></dl>
    <p>可靠保留 {plan.preserved} 条 · 需要重新确认内容 {plan.changed} 条 · 尚未找到 {plan.missing} 条</p>
    {plan.changed>0&&<p className="relocation-warning">有文件无法确认完整内容相同。关联后，这些文件的旧续播点和预览不再沿用；分类和历史保留。</p>}
    {plan.missing>0&&<p>未找到的条目仍保留在库中，等待重新定位。</p>}
    <ul className="relocation-items">{plan.items.slice(0,100).map(item=><li key={item.id}><strong>{item.name}</strong><span>{item.status==='preserved'?'保留进度及封面':item.status==='changed'?'更新内容修订':'未找到'}</span><small>{item.path}</small></li>)}</ul>
    {plan.items.length>100&&<p>另有 {plan.items.length-100} 条，统计已包含全部条目。</p>}
    {plan.problems.length>0&&<div role="alert" className="relocation-warning"><strong>这些冲突需先解决：</strong>{plan.problems.map((problem,index)=><p key={index}>{problem}</p>)}</div>}
    {error&&<p role="alert" className="relocation-warning">{error}</p>}
    <div className="relocation-buttons"><button disabled={busy} onClick={close}>取消</button><button className="primary" disabled={busy||Boolean(plan.problems.length)||!plan.matched} onClick={()=>{void confirm();}}>{busy?'正在核对…':'确认关联'}</button></div>
  </dialog>;
}
