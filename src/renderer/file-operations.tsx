import {useEffect,useRef,useState} from 'react';
import type {OpenedFile,FileAction,FileOperationPlan,FileOperation,Reply} from '../shared/types';
type Run=(work:Promise<Reply<any>>)=>Promise<any>;
const titles={rename:'重命名原文件',move:'移动原文件',trash:'移入系统回收站',exclude:'仅移出视频库'};
export function FileActions({files,prepare,run}:{files:OpenedFile[];prepare:(kind:FileAction,ids:string[],name?:string)=>void;run:Run}){
  const [name,setName]=useState('');const single=files.length===1?files[0]:null;
  useEffect(()=>{setName(single?.name.replace(/\.[^.]+$/,'')??'');},[single?.id,single?.name]);
  if(!files.length)return null;const ids=files.map(file=>file.id);
  if(files.some(file=>file.archived))return <div className="file-actions"><span>原文件保留可追溯记录。</span>{single?.archiveReason==='excluded'&&<button onClick={()=>{void run(window.myplayer.restoreExcluded(single.id));}}>恢复排除</button>}{single?.archiveReason==='trashed'&&<span>请在 Windows 回收站恢复文件，再刷新原来源重新收录。</span>}</div>;
  return <div className="file-actions" aria-label="原文件整理">
    {single&&<label>新文件名<input aria-label="新文件名（保留扩展名）" value={name} onChange={event=>setName(event.target.value)} maxLength={240}/><span>{single.name.match(/\.[^.]+$/)?.[0]}</span><button disabled={!name} onClick={()=>prepare('rename',ids,name)}>预览重命名</button></label>}
    <div><button onClick={()=>prepare('move',ids)}>移动文件…</button><button className="danger-text" onClick={()=>prepare('trash',ids)}>移入回收站…</button><button onClick={()=>prepare('exclude',ids)}>仅移出库…</button>{single&&<button onClick={()=>{void run(window.myplayer.revealFile(single.id));}}>在资源管理器中定位</button>}</div>
  </div>;
}
export function FileOperationReview({plan,close,applied}:{plan:FileOperationPlan;close:()=>void;applied:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[stop,setStop]=useState(false),[destination,setDestination]=useState('');
  useEffect(()=>{dialog.current?.showModal();return()=>dialog.current?.close();},[]);
  async function confirm(){setBusy(true);setError('');try{const reply=await window.myplayer.confirmFileOperation(plan.token,stop,destination==='source');if(reply.ok)applied();else setError(reply.error);}catch(exception){setError(String(exception));}finally{setBusy(false);}}
  const conflicts=plan.items.some(item=>item.problem);
  return <dialog ref={dialog} className="file-review relocation-review" aria-label="原文件操作确认" onCancel={event=>{event.preventDefault();if(!busy)close();}}>
    <h2>{titles[plan.kind]}</h2><p>{plan.items.length} 个文件 · {(plan.items.reduce((sum,item)=>sum+item.size,0)/1048576).toFixed(1)} MiB</p>
    <p>{plan.kind==='exclude'?'视频文件保留在原位置。排除记录会阻止下次扫描自动收回，并可在“已移出库”恢复。':plan.kind==='trash'?'逐项使用 Windows 回收站。无法回收的文件会保留，不会改为永久删除。恢复文件请使用系统回收站。':'执行成功后保留视频 ID、分类、队列、续播点和封面。默认不覆盖已有目标。'}</p>
    {plan.items.some(item=>item.crossVolume)&&<p className="relocation-warning">跨盘文件将完整复制并校验，再移除源。中断后会保留现有文件并等待核对，可能需要暂时容纳两份文件。</p>}
    <ul className="operation-items">{plan.items.map(item=><li key={item.id}><strong>{item.name}</strong><small>原路径：{item.from}</small>{item.to&&<small>目标：{item.to}</small>}{item.crossVolume&&<span>跨卷 · 完整内容校验</span>}{item.problem&&<p role="alert" className="relocation-warning">{item.problem}</p>}</li>)}</ul>
    {plan.outsideSources&&<label className="destination-choice">目标目前未纳入来源<select aria-label="移动后目标管理方式" value={destination} onChange={event=>setDestination(event.target.value)}><option value="">请选择移动后的管理方式</option><option value="loose">保留为单独打开的视频</option><option value="source">将所选目标文件夹添加为来源</option></select><small>只涉及本次选择的目标文件夹。</small></label>}
    {plan.playing&&<label className="operation-consent"><input type="checkbox" checked={stop} onChange={event=>setStop(event.target.checked)}/>所选文件仍被播放器打开（包括结束停帧）；确认先停止播放并释放文件。</label>}
    {error&&<p role="alert" className="relocation-warning">{error}</p>}
    <div className="relocation-buttons"><button disabled={busy} onClick={close}>取消</button><button className={plan.kind==='trash'?'danger':'primary'} disabled={busy||conflicts||Boolean(plan.playing&&!stop)||Boolean(plan.outsideSources&&!destination)} onClick={()=>{void confirm();}}>{busy?'正在重新核对…':'确认执行'}</button></div>
  </dialog>;
}
const stages:Record<string,string>={prepared:'等待执行',ready:'已重新核对',moving:'正在移动',moved:'文件已移动',copying:'正在复制',verified:'目标完整校验通过',copied:'已复制，源文件待处理','deleting-source':'正在移除已校验的源','source-removed':'源文件已移除',indexed:'索引已更新',recycling:'系统回收处理中',trashed:'已移入回收站',excluded:'已排除，原文件保留'};
const statuses:Record<string,string>={pending:'等待',running:'执行中',done:'完成',failed:'失败，未完成',review:'需要核对',cancelled:'未执行',abandoned:'人工结束记录',partial:'部分完成'};
export function FileOperationPanel({operations,playing,run}:{operations:FileOperation[];playing:string|null;run:Run}){
  const [confirmation,setConfirmation]=useState<{operation:FileOperation;finish:boolean}|null>(null);
  if(!operations.length)return null;const pending=operations.filter(operation=>['running','review'].includes(operation.status)).length;
  return <section className="operation-panel" aria-label="文件操作记录"><details open={pending>0}><summary>文件操作记录 {pending?`· ${pending} 项待完成`:'· 最近 30 批'}</summary>
    {operations.map(operation=><div key={operation.id} className="operation-batch"><div><strong>{titles[operation.kind]}</strong><span>{statuses[operation.status]??operation.status}</span><time>{new Date(operation.created).toLocaleString()}</time></div>
      <ul className="operation-items">{operation.items.map(item=><li key={item.id}><strong>{item.from.replace(/^.*[\\/]/,'')}</strong><span>{statuses[item.status]} · {stages[item.stage]??item.stage}</span><small>{item.from}{item.to&&` → ${item.to}`}</small>{item.status==='running'&&item.stage==='copying'&&<progress value={item.done} max={item.total||1}/>}<p className="relocation-warning">{item.error}</p></li>)}</ul>
      {operation.status==='running'&&<button onClick={()=>{void run(window.myplayer.cancelFileOperation(operation.id));}}>取消后续操作</button>}
      {operation.status==='review'&&<div className="operation-recovery"><button onClick={()=>{void run(window.myplayer.recoverFileOperation(operation.id,false));}}>核对两侧并更新已完成结果</button>{operation.kind==='move'&&<button onClick={()=>setConfirmation({operation,finish:true})}>继续移动…</button>}<button onClick={()=>setConfirmation({operation,finish:false})}>结束记录并保留所有文件…</button></div>}
    </div>)}</details>{confirmation&&<RecoveryReview operation={confirmation.operation} finish={confirmation.finish} playing={playing} close={()=>setConfirmation(null)} run={run}/>}</section>;
}
function RecoveryReview({operation,finish,playing,close,run}:{operation:FileOperation;finish:boolean;playing:string|null;close:()=>void;run:Run}){
  const dialog=useRef<HTMLDialogElement>(null),[busy,setBusy]=useState(false),[consent,setConsent]=useState(false);
  useEffect(()=>{dialog.current?.showModal();return()=>dialog.current?.close();},[]);
  const occupied=Boolean(playing&&operation.items.some(item=>item.videoId===playing));
  return <dialog ref={dialog} className="relocation-review" aria-label="恢复文件操作确认" onCancel={event=>{event.preventDefault();if(!busy)close();}}><h2>{finish?'继续未完成的移动':'结束记录，保留文件'}</h2>
    <p>{finish?'重新确认文件身份并完整校验两侧内容，只在目标已提交且内容相同时移除源文件。任一核对失败都会保留现有文件。':'所有现有源文件、目标文件和临时副本都会保留。结束后请在资源管理器中核对这些路径；重新扫描可能分别导入现有副本。'}</p>
    <ul className="operation-items">{operation.items.filter(item=>item.status==='review').map(item=><li key={item.id}><small>源：{item.from}</small><small>目标：{item.to??'无'}</small></li>)}</ul>
    {occupied&&<p className="relocation-warning">请先通过播放控制停止所选视频，再继续。</p>}
    <label className="operation-consent"><input type="checkbox" checked={consent} onChange={event=>setConsent(event.target.checked)}/>{finish?'确认校验后移除已成功复制的源文件':'已了解文件会保留，确认结束此记录'}</label>
    <div className="relocation-buttons"><button disabled={busy} onClick={close}>取消</button><button className="primary" disabled={busy||!consent||occupied} onClick={()=>{setBusy(true);void run(finish?window.myplayer.recoverFileOperation(operation.id,true):window.myplayer.abandonFileOperation(operation.id)).then(()=>close()).finally(()=>setBusy(false));}}>确认</button></div>
  </dialog>;
}
