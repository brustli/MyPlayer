import { useState } from 'react';
import type { AppSnapshot, Reply, SessionStatus } from '../shared/types';

type Props = { state: AppSnapshot; run: (operation: Promise<Reply<any>>) => Promise<any>; select: (id: string) => void };
const format = (value: number) => `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2,'0')}`;
const availability = { available: '', offline: '来源离线', missing: '文件缺失', unverified: '待核对', error: '读取失败' };
const statuses: Record<SessionStatus,string> = { loading: '正在打开', playing: '正在播放', paused: '已暂停', ended: '已播完', stopped: '手动停止',
  switched: '切换视频', closed: '关闭播放器', exit: '退出工具', error: '播放失败', unavailable: '文件不可访问', superseded: '被新请求取消', interrupted: '运行中断' };
export function QueuePanel({ state,run,select }: Props) {
  const queue = state.library.queue;
  const [drag, setDrag] = useState<{ id: string; revision: number } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [limit, setLimit] = useState(100);
  const move = (id: string, target: string, revision = queue.revision) => {
    if (id === target) return;
    const ids = queue.items.map(item => item.id), index = ids.indexOf(id), destination = ids.indexOf(target);
    if (index < 0 || destination < 0) return;
    ids.splice(index,1); ids.splice(destination,0,id); void run(window.myplayer.reorderQueue(ids,revision));
  };
  return <div className="queue-panel">
    <div className="queue-toolbar"><button className="button primary" disabled={!queue.nextItemId} onClick={() => { void run(window.myplayer.playNext()); }}>播放下一条</button>
      <button className="text-button" disabled={!queue.items.length} onClick={() => { void run(window.myplayer.clearQueue()); }}>清空队列</button></div>
    <p className="panel-note">手动换片 · 播完保留当前画面<br/>拖动 ⋮⋮ 排序，或使用上下箭头。</p>
    {!queue.items.length && <p className="panel-empty">从视频卡片点击“加入队列”，安排接下来想看的内容。</p>}
    <ol className="queue-list">{queue.items.slice(0,limit).map((item,index) => {
      const file = state.files.find(file => file.id === item.videoId);
      const current = state.player.queueItemId === item.id && ['loading','playing','paused','ended'].includes(state.player.status);
      return <li key={item.id} data-queue-id={item.id} className={`queue-row ${current ? 'current' : ''} ${over === item.id ? 'drop-target' : ''}`}
        onDragOver={event => { if (drag) { event.preventDefault(); setOver(item.id); } }} onDragLeave={() => setOver(null)}
        onDrop={event => { event.preventDefault(); if (drag) move(drag.id,item.id,drag.revision); setDrag(null); setOver(null); }}>
        <div className="queue-title"><button className="drag-handle" aria-label={`拖动 ${file?.name ?? '视频'}`} draggable
          onDragStart={event => { event.dataTransfer.setData('text/plain',item.id); event.dataTransfer.effectAllowed = 'move'; setDrag({ id: item.id,revision: queue.revision }); }}
          onDragEnd={() => { setDrag(null); setOver(null); }}>⋮⋮</button><button className="queue-name" title={file?.path} onClick={() => select(item.videoId)}>{index+1}. {file?.name ?? '未知视频'}</button></div>
        <div className="queue-badges">{current && <span>当前播放</span>}{queue.nextItemId === item.id && <span>下一条</span>}<small>{item.state === 'completed' ? '已播完' : current ? '进行中' : '待播放'}</small>{item.availability && availability[item.availability] && <small className="unavailable">{availability[item.availability]}</small>}</div>
        <div className="queue-actions"><button onClick={() => { void run(window.myplayer.playQueue(item.id,'start')); }}>播放</button>
          {file && file.progressValid !== false && file.position > 0.5 && file.outcome !== 'ended' && <button onClick={() => { void run(window.myplayer.playQueue(item.id,'resume')); }}>续播</button>}
          <button onClick={() => { void run(window.myplayer.setQueueNext(item.id)); }}>设为下一条</button>
          <button disabled={index === 0} aria-label={`上移 ${file?.name}`} onClick={() => move(item.id,queue.items[index-1].id)}>↑</button>
          <button disabled={index === queue.items.length-1} aria-label={`下移 ${file?.name}`} onClick={() => move(item.id,queue.items[index+1].id)}>↓</button>
          <button aria-label={`移除 ${file?.name}`} onClick={() => { void run(window.myplayer.removeQueue(item.id)); }}>移除</button></div>
      </li>;
    })}</ol>
    {queue.items.length > limit && <button className="button" onClick={() => setLimit(limit+100)}>显示更多条目</button>}
    <p className="panel-note">移除或清空只修改队列，当前视频继续播放。</p>
  </div>;
}
export function HistoryPanel({ state,run,select }: Props) {
  return <div className="history-panel"><p className="panel-note">最近 50 次播放 · 记录自动保存</p>
    {!state.library.sessions.length && <p className="panel-empty">开始播放后，这里会记录起播方式、进度和结束原因。</p>}
    <ol className="history-list">{state.library.sessions.map(session => <li key={session.id} data-session-id={session.id}>
      <button className="queue-name" title={session.path} onClick={() => select(session.videoId)}>{session.name}</button>
      <div className="history-meta"><span>{statuses[session.status]}</span><small>{session.mode === 'resume' ? '续播' : session.mode === 'seek' ? '回看' : '从头'} · {session.queueItemId ? '队列' : '单独播放'}</small></div>
      <p>{format(session.position)} / {format(session.duration)}<time>{new Date(session.startedAt).toLocaleString('zh-CN',{ month: '2-digit',day: '2-digit',hour: '2-digit',minute: '2-digit' })}</time></p>
      {session.error && <p className="source-error" title={session.error}>{session.error}</p>}
      <div className="queue-actions"><button onClick={() => { void run(window.myplayer.play(session.videoId,'start')); }}>重新播放</button>
        {state.files.some(file => file.id === session.videoId && file.progressValid !== false && file.position > 0.5 && file.outcome !== 'ended') && <button onClick={() => { void run(window.myplayer.play(session.videoId,'resume')); }}>续播</button>}</div>
    </li>)}</ol></div>;
}
