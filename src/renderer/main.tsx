import { useEffect, useMemo,useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { AppSnapshot, Reply,RelocationPlan,FileAction,FileOperationPlan } from '../shared/types';
import './style.css';
import './organization.css';
import { QueuePanel, HistoryPanel } from './queue-panel';
import { PreviewArea, CacheSettings, previewTime } from './preview-area';
import {BulkOrganization,TagEditor,RelocationReview} from './organization';
import {FileActions,FileOperationReview,FileOperationPanel} from './file-operations';
import './file-operations.css';

function Icon({ type, size = 20 }: { type: 'play' | 'pause' | 'folder' | 'pin' | 'window' | 'settings'; size?: number }) {
  const paths = {
    play: <path d="m9 5 11 7-11 7V5Z" />,
    pause: <><path d="M8 5v14M16 5v14" /></>,
    folder: <path d="M3 7V5h7l2 2h9v13H3V7Z" />,
    pin: <path d="m9 3 6 0-1 6 4 5H6l4-5-1-6ZM12 14v7" />,
    window: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18" /></>,
    settings: <><path d="M4 7h16M4 17h16" /><circle cx="9" cy="7" r="3" /><circle cx="15" cy="17" r="3" /></>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[type]}</svg>;
}
function time(seconds: number): string {
  const value = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const minutes = Math.floor(value / 60);
  return `${minutes > 59 ? Math.floor(minutes / 60) + ':' : ''}${String(minutes % 60).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}
const labels = { idle: '等待播放', starting: '启动播放器', loading: '正在打开', playing: '正在播放', paused: '已暂停', ended: '播放结束', stopped: '已停止', closed: '播放器已关闭', error: '播放失败' };
function Button({ children, onClick, disabled = false, primary = false, className = '' }: { children: ReactNode; onClick: () => void; disabled?: boolean; primary?: boolean; className?: string }) {
  return <button className={`button ${primary ? 'primary' : ''} ${className}`} onClick={onClick} disabled={disabled}>{children}</button>;
}
function readView(): { query: string; scope: string; folder: string; sort: string; online: boolean;tag:string } {
  try {
    const saved = JSON.parse(localStorage.getItem('myplayer-library-view') ?? '{}');
    return { query: typeof saved.query === 'string' ? saved.query : '', scope: typeof saved.scope === 'string' ? saved.scope : 'all',
      folder: typeof saved.folder === 'string' ? saved.folder : '', sort: ['added','name','modified','duration','size'].includes(saved.sort) ? saved.sort : 'added', online: saved.online === true,tag:typeof saved.tag==='string'?saved.tag:'' };
  } catch { return { query: '', scope: 'all', folder: '', sort: 'added', online: false,tag:'' }; }
}
function App() {
  const [saved] = useState(readView);
  const [state, setState] = useState<AppSnapshot | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState(saved.query);
  const [scope, setScope] = useState(saved.scope);
  const [folder, setFolder] = useState(saved.folder);
  const [sort, setSort] = useState(saved.sort);
  const [online, setOnline] = useState(saved.online);
  const [tag,setTag]=useState(saved.tag),[multi,setMulti]=useState(new Set<string>()),anchor=useRef<string|null>(null);
  const [relocation,setRelocation]=useState<RelocationPlan|null>(null);
  const [filePlan,setFilePlan]=useState<FileOperationPlan|null>(null),[preparingFiles,setPreparingFiles]=useState(false);
  const [controls, setControls] = useState(false);
  const [panelTab, setPanelTab] = useState<'control' | 'queue' | 'history'>('control');
  const [limit, setLimit] = useState(120);
  const [settings, setSettings] = useState(false);
  const [opening, setOpening] = useState(false);
  const [seekDraft, setSeekDraft] = useState<number | null>(null);
  const [volumeDraft, setVolumeDraft] = useState<number | null>(null);
  const [preview,setPreview]=useState<{id:string;generate:boolean;nonce:number}|null>(null);
  const inspect=(id:string,generate=false)=>setPreview(previous=>previous?.id===id&&!generate?previous:{id,generate,nonce:(previous?.nonce??0)+1});
  const leave=(id:string)=>setPreview(previous=>previous?.id===id?null:previous);
  async function act<T>(operation: Promise<Reply<T>>): Promise<T | undefined> {
    try {
      const result = await operation;
      if (!result.ok) { setError(result.error); return undefined; }
      setError(''); return result.value;
    } catch (exception) { setError(exception instanceof Error ? exception.message : String(exception)); }
  }
  useEffect(() => {
    const unsubscribe = window.myplayer.subscribe(setState);
    void window.myplayer.snapshot().then(result => { if (result.ok) setState(result.value); else setError(result.error); });
    return unsubscribe;
  }, []);
  useEffect(() => { localStorage.setItem('myplayer-library-view', JSON.stringify({ query, scope, folder, sort, online,tag })); }, [query, scope, folder, sort, online,tag]);
  useEffect(()=>{setMulti(new Set());anchor.current=null;setPreview(null);},[scope,folder,query,online,tag]);
  async function relocate(kind:'source'|'file',id:string){const plan=await act(kind==='source'?window.myplayer.relocateSource(id):window.myplayer.relocateFile(id));if(plan)setRelocation(plan);}
  async function prepareFiles(kind:FileAction,ids:string[],name?:string){if(preparingFiles)return;setPreparingFiles(true);setPreview(null);try{const plan=await act(window.myplayer.prepareFileOperation(kind,ids,name));if(plan)setFilePlan(plan);}finally{setPreparingFiles(false);}}
  async function open() {
    setOpening(true);
    const files = await act(window.myplayer.openFiles());
    setOpening(false);
    if (files?.length) { setSelected(files[0].id); await act(window.myplayer.play(files[0].id, 'start')); }
  }
  async function addSources() {
    setOpening(true); await act(window.myplayer.addSources()); setOpening(false);
  }
  async function clearCache(covers:boolean){setPreview(null);await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));await act(window.myplayer.clearCache(covers));}
  const directories = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const file of state?.files ?? []) {
      if (!file.sourceId) continue;
      const parts = (file.relativePath ?? '').replaceAll('\\', '/').split('/').slice(0, -1);
      const paths = map.get(file.sourceId) ?? new Set<string>();
      for (let i = 1; i <= parts.length; i++) paths.add(parts.slice(0, i).join('/'));
      map.set(file.sourceId, paths);
    }
    return map;
  }, [state?.files]);
  if (!state) return <div className="loading">MyPlayer 正在准备…{error && <p>{error}</p>}</div>;
  const player = state.player;
  const current = state.files.find(file => file.id === player.fileId);
  const selection = state.files.find(file => file.id === selected);
  const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
  const files = state.files.filter(file => Boolean(file.archived)===(scope==='archived')&&file.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
    && (scope === 'all'||scope==='archived' || (scope === 'loose' ? !file.sourceId : scope==='favorites'?file.favorite:scope==='candidates'?file.candidate:file.sourceId === scope))
    && (!folder || (file.relativePath ?? '').replaceAll('\\', '/').startsWith(folder + '/'))
    && (!tag||file.tags?.some(item=>item.id===tag))
    && (!online || file.availability === 'available')).sort((a, b) => {
      const order = sort === 'name' ? collator.compare(a.name, b.name) : sort === 'added' ? b.openedAt.localeCompare(a.openedAt)
        : sort === 'duration' ? b.duration - a.duration : sort === 'size' ? b.size - a.size : b.modifiedMs - a.modifiedMs;
      return order || collator.compare(a.name, b.name) || a.id.localeCompare(b.id);
    });
  const canPlay = (file: AppSnapshot['files'][number]) => !file.archived&&!fileConfirmingInView&&file.availability !== 'offline' && file.availability !== 'missing';
  const fileConfirmingInView=state.library.operations.some(operation=>operation.status==='running');
  const availability = { available: '', offline: '来源离线', missing: '原文件缺失', unverified: '待核对', error: '读取失败' };
  const chooseScope = (id: string, directory = '') => { setScope(id); setFolder(directory); setLimit(120); };
  const visible=files.slice(0,limit),chosenFiles=files.filter(file=>multi.has(file.id));
  function toggle(id:string,range=false){setSelected(id);const start=visible.findIndex(file=>file.id===anchor.current),end=visible.findIndex(file=>file.id===id);setMulti(previous=>{const next=new Set(previous);
    if(range&&start>=0&&end>=0)for(const file of visible.slice(Math.min(start,end),Math.max(start,end)+1))next.add(file.id);
    else if(next.has(id))next.delete(id);else next.add(id);return next;});anchor.current=id;}
  const active = player.connected && ['playing', 'paused', 'ended'].includes(player.status);
  const canPause = active && player.status !== 'ended';
  const seekCommit = (value: string) => { setSeekDraft(null); void act(window.myplayer.seek(Number(value))); };
  const volumeCommit = (value: string) => { setVolumeDraft(null); void act(window.myplayer.volume(Number(value))); };
  return <div className="app">
    <header className="topbar">
      <div className="brand"><span className="logo"><Icon type="play" size={23} /></span><div><strong>MyPlayer</strong><span>你的本地放映室</span></div></div>
      <div className="top-actions"><span className={`connection ${state.mpvPath ? 'ready' : ''}`}><i />{state.mpvPath ? '播放器已就绪' : '需要选择播放器'}</span>
        <Button onClick={() => setSettings(!settings)}><Icon type="settings" />设置</Button>
        <Button onClick={() => { setControls(!(controls && panelTab === 'control')); setPanelTab('control'); }}><Icon type="window" size={17}/>播放控制</Button>
        <Button onClick={() => { setControls(!(controls && panelTab === 'queue')); setPanelTab('queue'); }}>队列 · {state.library.queue.items.length}</Button>
        <Button onClick={() => { void open(); }} disabled={opening}>打开视频</Button>
        <Button primary onClick={() => { void addSources(); }} disabled={opening}><Icon type="folder" />{opening ? '选择中…' : '添加目录'}</Button>
      </div>
    </header>
    {settings && <><section className="settings"><div><strong>播放程序</strong><p title={state.mpvPath ?? ''}>{state.mpvPath ?? '尚未找到 mpv.exe'}</p></div><Button onClick={() => { void act(window.myplayer.chooseMpv()); }}>选择 mpv.exe</Button></section><section className="sync-settings"><label><input type="checkbox" aria-label="自动同步来源" checked={state.library.monitoring} onChange={event=>{void act(window.myplayer.monitorSources(event.target.checked));}}/>自动同步来源</label><p>目录变化后核对视频库；通知不可用时定期补查。停止单个来源扫描后，点击该来源“刷新”恢复自动核对。</p></section><CacheSettings cache={state.library.cache} run={act} clear={covers=>{void clearCache(covers);}}/></>}
    {(error || player.error) && <div role="alert" className="alert"><span>{error || player.error}</span><button onClick={() => setError('')} aria-label="关闭提示">×</button></div>}
    <main className={`workspace ${controls ? 'with-controls' : ''}`}>
      <nav className="sources" aria-label="视频来源">
        <div className="nav-heading"><span>我的视频库</span><button aria-label="刷新全部来源" title="刷新全部来源" onClick={() => { void act(window.myplayer.refreshSources()); }}>↻</button></div>
        <button className={`nav-entry ${scope === 'all' ? 'chosen' : ''}`} onClick={() => chooseScope('all')}>全部视频 <small>{state.files.filter(file=>!file.archived).length}</small></button>
        <button className={`nav-entry ${scope === 'loose' ? 'chosen' : ''}`} onClick={() => chooseScope('loose')}>单独打开 <small>{state.files.filter(file => !file.sourceId).length}</small></button>
        <button className={`nav-entry ${scope==='favorites'?'chosen':''}`} onClick={()=>chooseScope('favorites')}>我的收藏 <small>{state.files.filter(file=>file.favorite).length}</small></button>
        <button className={`nav-entry ${scope==='candidates'?'chosen':''}`} onClick={()=>chooseScope('candidates')}>候选集合 <small>{state.files.filter(file=>file.candidate).length}</small></button>
        <button className={`nav-entry ${scope==='archived'?'chosen':''}`} onClick={()=>chooseScope('archived')}>已移出库 <small>{state.files.filter(file=>file.archived).length}</small></button>
        <div className="nav-heading source-heading">来源目录</div>
        {state.library.sources.map(source => <details className="source-tree" key={source.id} open><summary><button className={`nav-source ${scope === source.id && !folder ? 'chosen' : ''}`} title={source.path}
          onClick={event => { event.preventDefault(); chooseScope(source.id); }}><Icon type="folder" size={16}/><span>{source.name}<small>{['scanning', 'queued'].includes(source.scanStatus) ? `扫描中 · ${source.scanned}` : source.status === 'offline' ? '离线' : source.status === 'error' ? '需核对' : `${source.videoCount} 个视频`}</small></span></button></summary>
          <div className="folder-tree">{[...(directories.get(source.id) ?? [])].sort(collator.compare).map(directory => <button key={directory} className={`nav-folder ${scope === source.id && folder === directory ? 'chosen' : ''}`} style={{ paddingLeft: 14 + directory.split('/').length * 8 }} title={directory} onClick={() => chooseScope(source.id, directory)}><Icon type="folder" size={13}/><span>{directory.split('/').pop()}</span></button>)}</div>
          <div className="source-actions"><button onClick={() => { void act(window.myplayer.refreshSources(source.id)); }}>刷新</button>{['scanning', 'queued'].includes(source.scanStatus) && <button onClick={() => { void act(window.myplayer.cancelScan(source.id)); }}>停止扫描</button>}<button onClick={()=>{void relocate('source',source.id);}}>重新定位</button></div><p className="watch-status">{source.watchStatus==='watching'?'自动监听':source.watchStatus==='polling'?'定期核对':'自动同步暂停'}</p>
          {source.error && <p className="source-error" title={source.error}>{source.error}</p>}</details>)}
        {!state.library.sources.length && <p className="nav-note">添加文件夹后，视频会自动收录到这里。</p>}
        <div className="media-task"><span>封面任务</span><p>{state.library.media.active ? '正在生成封面' : state.library.media.pending ? `${state.library.media.pending} 条等待处理` : '当前任务已完成'}{state.library.media.paused && ' · 已暂停'}</p><button onClick={() => { void act(window.myplayer.pauseMedia(!state.library.media.paused)); }}>{state.library.media.paused ? '继续生成' : '暂停生成'}</button>{state.library.media.error && <p className="source-error">{state.library.media.error}</p>}</div>
        {state.library.cache.active&&<div className="preview-task"><span>{state.library.cache.active.kind==='clip'?'静音预览任务':'擦看截图任务'}</span><p>{state.library.cache.active.done} / {state.library.cache.active.total}{state.library.cache.queued?` · ${state.library.cache.queued} 项等待`:''}</p></div>}
      </nav>
      <section className="browse">
        <div className="section-head"><div><p className="eyebrow">LOCAL COLLECTION</p><h1>视频库</h1><p className="muted">{folder || state.library.sources.find(source => source.id === scope)?.name || '选中看看，再决定播放哪一条。'}</p></div><span className="count">{files.length} 个视频</span></div>
        <div className="search"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/></svg><input aria-label="搜索最近打开的文件" placeholder="搜索文件名" value={query} onChange={event => setQuery(event.target.value)} />{query && <button onClick={() => setQuery('')} aria-label="清空搜索">×</button>}</div>
        <div className="filter-row"><label><input type="checkbox" checked={online} onChange={event => { setOnline(event.target.checked); setLimit(120); }}/>仅显示在线可访问视频</label><select aria-label="按标签筛选" value={tag} onChange={event=>{setTag(event.target.value);setLimit(120);}}><option value="">全部标签</option>{state.library.tags.map(item=><option key={item.id} value={item.id}>{item.name} · {item.count}</option>)}</select><select aria-label="视频排序" value={sort} onChange={event => { setSort(event.target.value); setLimit(120); }}><option value="added">加入时间 ↓</option><option value="name">文件名 ↑</option><option value="modified">修改时间 ↓</option><option value="duration">时长 ↓</option><option value="size">文件大小 ↓</option></select></div>
        {visible.length>0&&<div className="selection-tools"><button onClick={()=>setMulti(visible.every(file=>multi.has(file.id))?new Set():new Set(visible.map(file=>file.id)))}>{visible.every(file=>multi.has(file.id))?'取消本页多选':'多选当前显示'}</button><span>复选框、Ctrl 单选、Shift 范围选择</span></div>}
        <BulkOrganization files={chosenFiles} tags={state.library.tags} run={act} clear={()=>setMulti(new Set())}/>
        {chosenFiles.length>0&&<FileActions files={chosenFiles} prepare={(kind,ids,name)=>{void prepareFiles(kind,ids,name);}} run={act}/>}
        {preparingFiles&&<p className="muted" role="status">正在逐项核对文件和目标位置… <button onClick={()=>{void act(window.myplayer.cancelFilePreparation());}}>取消准备</button></p>}
        <FileOperationPanel operations={state.library.operations} playing={player.connected?player.fileId:null} run={act}/>
        {!state.files.length ? <div className="empty"><span className="empty-icon"><Icon type="folder" size={38}/></span><h2>把你的视频放进视野</h2><p>添加本地或移动硬盘目录，保留文件原来的位置。</p><Button primary onClick={() => { void addSources(); }} disabled={opening}><Icon type="folder" />添加视频目录</Button><small>也可以用“打开视频”直接播放单个文件。</small></div>
          : !files.length ? <div className="empty"><h2>没有匹配的视频</h2><p>试试其他文件名。</p></div>
          : <div className="grid">{visible.map(file => <article key={file.id} className={`card ${selected === file.id ? 'selected' : ''} ${multi.has(file.id)?'multi-selected':''}`} tabIndex={0} data-file-id={file.id}
              onPointerLeave={()=>leave(file.id)} onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node|null))leave(file.id);}}
              onClick={event => {if(event.ctrlKey||event.metaKey||event.shiftKey)toggle(file.id,event.shiftKey);else{setSelected(file.id);setMulti(new Set());}}} onDoubleClick={event => { if (!event.ctrlKey&&!event.shiftKey&&canPlay(file)) void act(window.myplayer.play(file.id, 'start')); }}
              onKeyDown={event => { if (event.key === 'Enter') setSelected(file.id);if(event.key===' '&&event.target===event.currentTarget){event.preventDefault();toggle(file.id,event.shiftKey);} }} aria-label={`选择 ${file.name}`}>
              <input className="card-select" type="checkbox" aria-label={`多选 ${file.name}`} checked={multi.has(file.id)} onClick={event=>event.stopPropagation()} onDoubleClick={event=>event.stopPropagation()} onChange={()=>toggle(file.id)}/>
              <PreviewArea file={file} active={!file.archived&&preview?.id===file.id} generate={!file.archived&&preview?.id===file.id&&preview.generate} nonce={preview?.id===file.id?preview.nonce:0} inspect={()=>{if(!file.archived)inspect(file.id);}} request={()=>{if(!file.archived)inspect(file.id,true);}} progress={state.library.cache.active}>
                <span className="format">{file.name.split('.').pop()?.toUpperCase()}</span>{file.id === player.fileId && <span className="now-playing">{labels[player.status]}</span>}<span className="poster-time">{file.duration > 0 ? time(file.duration) : '时长待探测'}</span>{file.archived?<span className="availability">{file.archiveReason==='trashed'?'已移入回收站':'已排除 · 原文件保留'}</span>:file.availability && availability[file.availability] && <span className="availability">{availability[file.availability]}</span>}
              </PreviewArea>
              <div className="organization-row" onClick={event=>event.stopPropagation()} onDoubleClick={event=>event.stopPropagation()}><button className={file.favorite?'marked':''} onClick={()=>{void act(window.myplayer.organize([file.id],'favorite',!file.favorite));}}>{file.favorite?'★ 已收藏':'☆ 收藏'}</button><button className={file.candidate?'marked':''} onClick={()=>{void act(window.myplayer.organize([file.id],'candidate',!file.candidate));}}>{file.candidate?'移出候选':'加入候选'}</button>{file.tags?.slice(0,2).map(item=><span key={item.id} title={item.name}>{item.name}</span>)}{(file.tags?.length??0)>2&&<span title={file.tags!.map(item=>item.name).join('、')}>+{file.tags!.length-2}</span>}</div>
              <div className="card-info"><h3 title={file.name}>{file.name}</h3><p>{file.progressValid === false ? '内容已变化 · 旧进度待确认' : file.outcome === 'ended' ? '上次已播完' : file.position > 0.5 ? `上次看到 ${time(file.position)}` : `${(file.size / 1048576).toFixed(1)} MB${file.width ? ` · ${file.width} × ${file.height}` : ''}`}</p>
                {file.customCoverTime!=null&&<p className="custom-cover-label">自选封面 · {previewTime(file.customCoverTime)}</p>}
                {!file.archived&&<div className="card-actions" onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}><button disabled={!canPlay(file)} onClick={() => { void act(window.myplayer.play(file.id, 'start')); }}>播放</button>{file.progressValid !== false && file.position > 0.5 && file.outcome !== 'ended' && <button disabled={!canPlay(file)} onClick={() => { void act(window.myplayer.play(file.id, 'resume')); }}>续播</button>}<button onClick={()=>inspect(file.id,true)}>擦看</button><button onClick={() => { void act(window.myplayer.addQueue(file.id,'end')); }}>加入队列</button><button onClick={() => { void act(window.myplayer.addQueue(file.id,'next')); }}>设为下一条</button>{file.mediaStatus === 'error' || !file.coverUrl&&file.mediaStatus==='ready' ? <button title={file.mediaError ?? ''} onClick={() => { void act(window.myplayer.retryMedia(file.id)); }}>{file.mediaStatus==='error'?'重试封面':'重建封面'}</button>:null}{file.customCoverTime!=null&&<button onClick={()=>{void act(window.myplayer.resetCover(file.id));}}>恢复自动封面</button>}</div>}
              </div></article>)}</div>}
        {files.length > limit && <div className="load-more"><Button onClick={() => setLimit(limit + 120)}>显示更多（剩余 {files.length - limit}）</Button></div>}
        {selection && <div className="selection"><span>已选中{selection.archived?' · 已移出库':''}</span><strong>{selection.name}</strong><p title={selection.path}>{selection.path}</p><p>{selection.tags?.map(item=>item.name).join(' · ')||'尚无标签'}</p><TagEditor ids={[selection.id]} tags={state.library.tags} run={act}/>{!selection.archived&&<button className="relocate-file" onClick={()=>{void relocate('file',selection.id);}}>重新定位此视频</button>}<FileActions files={[selection]} prepare={(kind,ids,name)=>{void prepareFiles(kind,ids,name);}} run={act}/>{selection.mediaError && <p className="source-error">封面：{selection.mediaError}</p>}</div>}
      </section>
      {controls && <aside className="player-panel">
        <div className="panel-heading"><span className="eyebrow">独立窗口播放</span><button onClick={() => setControls(false)} aria-label="收起播放控制">×</button></div>
        <div className="panel-tabs" role="tablist" aria-label="播放面板">{(['control','queue','history'] as const).map(tab => <button key={tab} role="tab" aria-selected={panelTab === tab} onClick={() => setPanelTab(tab)}>{tab === 'control' ? '控制' : tab === 'queue' ? `队列 ${state.library.queue.items.length}` : '记录'}</button>)}</div>
        {panelTab === 'queue' ? <QueuePanel state={state} run={act} select={setSelected}/> : panelTab === 'history' ? <HistoryPanel state={state} run={act} select={setSelected}/> : <>
        <span className={`status ${player.status === 'playing' ? 'live' : ''}`}><i />{labels[player.status]}</span>
        <h2 title={current?.name}>{current?.name ?? '让观看保持专注'}</h2>
        <p className="player-description">{current ? '视频在独立播放窗口中打开。' : '打开视频后，播放控制会出现在这里。'}</p>
        <div className="timeline"><input type="range" aria-label="播放进度" min="0" max={player.duration || 1} step="0.1" disabled={!active}
          value={seekDraft ?? player.position} onChange={event => setSeekDraft(Number(event.target.value))}
          onPointerUp={event => seekCommit(event.currentTarget.value)} onKeyUp={event => seekCommit(event.currentTarget.value)} onPointerCancel={() => setSeekDraft(null)} />
          <div><span>{time(seekDraft ?? player.position)}</span><span>{time(player.duration)}</span></div></div>
        <div className="play-controls"><Button primary className="pause-button" disabled={!canPause} onClick={() => { void act(window.myplayer.pause()); }}><Icon type={player.status === 'playing' ? 'pause' : 'play'} />{player.status === 'playing' ? '暂停' : '继续播放'}</Button>
          <Button disabled={!current} onClick={() => { if (current) void act(window.myplayer.play(current.id, 'start')); }}>从头播放</Button></div>
        <div className="play-controls secondary-controls"><Button disabled={!active && player.status !== 'loading'} onClick={() => { void act(window.myplayer.stop()); }}>停止播放</Button><Button disabled={!state.library.queue.nextItemId} onClick={() => { void act(window.myplayer.playNext()); }}>播放下一条</Button></div>
        <div className="volume"><span>音量</span><input type="range" aria-label="音量" min="0" max="100" disabled={!active} value={volumeDraft ?? player.volume}
          onChange={event => setVolumeDraft(Number(event.target.value))} onPointerUp={event => volumeCommit(event.currentTarget.value)} onKeyUp={event => volumeCommit(event.currentTarget.value)} /><span>{Math.round(volumeDraft ?? player.volume)}%</span></div>
        <div className="player-options"><label><input type="checkbox" checked={player.ontop} disabled={!active} onChange={event => { void act(window.myplayer.ontop(event.target.checked)); }} /><Icon type="pin" size={16} />播放窗口置顶</label><Button disabled={!active} onClick={() => { void act(window.myplayer.showPlayer()); }}><Icon type="window" size={16} />显示窗口</Button></div>
        <div className="quiet-note"><span>观看与浏览，各自从容</span><p>关闭浏览窗口后，当前视频继续播放。可从系统托盘重新打开。</p></div>
        </>}
      </aside>}
    </main>
    {relocation&&<RelocationReview plan={relocation} close={()=>{void window.myplayer.cancelRelocation(relocation.token);setRelocation(null);}} applied={()=>{setRelocation(null);setError('');}}/>}
    {filePlan&&<FileOperationReview plan={filePlan} close={()=>{void window.myplayer.discardFilePlan(filePlan.token);setFilePlan(null);}} applied={()=>{setFilePlan(null);setMulti(new Set());setError('');}}/>}
    <footer><span><i />本地文件 · 独立播放</span><div><button onClick={() => { void act(window.myplayer.closeBrowser()); }}>关闭浏览窗口</button><button onClick={() => { void act(window.myplayer.quit()); }}>退出整个工具</button></div></footer>
  </div>;
}
createRoot(document.getElementById('root')!).render(<App />);
