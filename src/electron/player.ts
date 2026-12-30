import { EventEmitter } from 'node:events';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { OpenedFile, PlaybackEvent, PlaybackSession, PlayerState, PlayMode, SessionStatus } from '../shared/types';
import { MpvIpc, type MpvMessage } from './mpv-ipc';

const normalized = (file: string) => path.resolve(file).toLowerCase();
export function makeSession(file: OpenedFile, mode: PlaybackSession['mode'], queueItemId: string | null, position = 0): PlaybackSession {
  const now = new Date().toISOString();
  return { id: randomUUID(), videoId: file.id, revision: file.revision ?? 1, queueItemId, name: file.name, path: file.path, mode,
    requestedPosition: position, position, duration: file.duration, status: 'loading', startedAt: now, updatedAt: now, finishedAt: null, error: null };
}
export class Player extends EventEmitter {
  state: PlayerState = { status: 'idle', connected: false, fileId: null, name: '',
    position: 0, duration: 0, ontop: true, volume: 70, error: null, sessionId: null, queueItemId: null };
  private child?: ChildProcess;
  private ipc?: MpvIpc;
  private starting?: Promise<void>;
  private operations: Promise<unknown> = Promise.resolve();
  private intent = 0;
  private ready = false;
  private shuttingDown = false;
  private active?: OpenedFile;
  private stderr = '';
  private session?: PlaybackSession;
  private recordings: Promise<void> = Promise.resolve();
  private seeking?: number;
  constructor(private executable: () => string | null,
    private persist: (file: OpenedFile, position: number, duration: number, outcome: OpenedFile['outcome']) => Promise<void>,
    private testHeadless = false, private configDirectory?: string, private inputConfig?: string,
    private recorder: (event: PlaybackEvent) => Promise<void> = async () => {}) { super(); }
  get pid(): number | undefined { return this.child?.pid; }
  private changed(): void { this.emit('changed', { ...this.state }); }
  private record(kind: PlaybackEvent['kind'], session: PlaybackSession): Promise<void> {
    const event = { kind, session: { ...session } };
    const operation = this.recordings.catch(() => undefined).then(() => this.recorder(event));
    this.recordings = operation;
    void operation.catch(error => this.emit('diagnostic', `播放记录保存失败：${String(error)}`));
    return operation;
  }
  private finish(status: SessionStatus, error: string | null = null, session = this.session): Promise<void> {
    if (!session || session.finishedAt) return Promise.resolve();
    const now = new Date().toISOString();
    Object.assign(session, { status, updatedAt: now, finishedAt: now, error });
    if (session === this.session) Object.assign(session, { position: this.state.position, duration: this.state.duration });
    return this.record('finish',session);
  }
  cancelPendingPlay(): void { ++this.intent; }
  async saveProgress(): Promise<void> {
    const { position, duration, status } = this.state, file = this.active, session = this.session;
    if (!file || !this.ready) return;
    const jobs = [this.persist(file,position,duration,status === 'ended' ? 'ended' : status === 'error' ? 'error' : 'unfinished')];
    if (session && !session.finishedAt) {
      Object.assign(session,{ position,duration,updatedAt: new Date().toISOString(), status: status === 'paused' ? 'paused' : 'playing' });
      jobs.push(this.record('update',session));
    }
    await Promise.all(jobs);
  }
  private async start(): Promise<void> {
    if (this.ipc && this.state.connected) return;
    if (this.starting) return this.starting;
    this.starting = this.startProcess();
    try { await this.starting; } finally { this.starting = undefined; }
  }
  private async startProcess(): Promise<void> {
    const executable = this.executable();
    if (!executable) throw new Error('尚未找到 mpv，请选择播放器或运行环境准备');
    if (this.shuttingDown) throw new Error('应用正在退出');
    const pipe = `\\\\.\\pipe\\myplayer-${randomUUID()}`;
    const args = ['--no-config', '--load-scripts=no', '--idle=yes', '--keep-open=always', '--keep-open-pause=yes',
      '--resume-playback=no', '--save-position-on-quit=no', '--auto-window-resize=no', '--keepaspect=yes',
      '--keepaspect-window=no', '--drag-and-drop=no', '--osc=yes', '--terminal=no', '--input-terminal=no',
      '--geometry=960x540', `--ontop=${this.state.ontop ? 'yes' : 'no'}`, `--volume=${this.state.volume}`,
      `--input-ipc-server=${pipe}`, '--title=MyPlayer — ${media-title}'];
    if (this.configDirectory) args.push(`--config-dir=${this.configDirectory}`);
    if (this.inputConfig) args.push(`--input-conf=${this.inputConfig}`);
    if (this.testHeadless) args.push('--vo=null', '--ao=null', '--force-window=no');
    else args.push('--force-window=immediate');
    this.state.status = 'starting'; this.state.error = null; this.stderr = ''; this.changed();
    const child = spawn(executable, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    this.child = child;
    child.stderr?.on('data', chunk => { this.stderr = (this.stderr + chunk.toString()).slice(-6000); });
    child.on('error', error => {
      this.emit('diagnostic', error.message);
      if (this.child === child) {
        void this.finish('error',error.message).catch(() => undefined);
        this.child = undefined; this.ready = false; this.state.connected = false;
        this.state.status = 'error'; this.state.error = error.message; this.changed(); this.emit('exited');
      }
    });
    child.on('exit', (code, signal) => {
      if (this.child !== child) return;
      void this.saveProgress().catch(error => this.emit('diagnostic', String(error)));
      void this.finish(this.shuttingDown ? 'exit' : code === 0 || signal ? 'closed' : 'error',
        code === 0 || signal ? null : `播放器异常退出 (${code})`).catch(() => undefined);
      this.ready = false; this.child = undefined; this.ipc?.close(); this.ipc = undefined;
      this.state.connected = false;
      if (!this.shuttingDown) {
        this.state.status = code === 0 || signal ? 'closed' : 'error';
        this.state.error = code === 0 || signal ? null : `播放器异常退出 (${code}) ${this.stderr.trim()}`;
      }
      this.changed(); this.emit('exited');
    });
    try {
      const ipc = await MpvIpc.connect(pipe, () => this.child === child && child.exitCode === null && !child.killed);
      this.ipc = ipc;
      ipc.on('message', (message: MpvMessage) => this.handle(message));
      ipc.on('fault', error => this.emit('diagnostic', String(error)));
      ipc.on('disconnect', () => { this.state.connected = false; this.changed(); });
      for (const [id, property] of ['time-pos', 'duration', 'pause', 'eof-reached', 'ontop', 'volume'].entries()) {
        await ipc.command(['observe_property', id, property]);
      }
      this.state.connected = true; this.changed();
    } catch (error) {
      if (this.child === child && child.exitCode === null) child.kill();
      throw new Error(`${String(error)}${this.stderr ? '\n' + this.stderr.trim() : ''}`);
    }
  }
  play(file: OpenedFile, mode: PlayMode, queueItemId: string | null = null): Promise<boolean> {
    const intent = ++this.intent;
    const operation = this.operations.catch(() => undefined).then(async () => {
      if (intent !== this.intent || this.shuttingDown) return false;
      const session = makeSession(file,mode,queueItemId,mode === 'resume' && file.outcome !== 'ended' ? file.position : 0);
      await this.record('begin',session);
      let cleanup = () => {};
      try {
        await this.saveProgress(); await this.start();
        if (intent !== this.intent || this.shuttingDown) { await this.finish('superseded',null,session); return false; }
        await this.finish('switched');
        const ipc = this.ipc!;
        const superseded = async () => {
          await this.finish('superseded',null,session); this.ready = false;
          await ipc.command(['stop']).catch(() => undefined);
          this.state.status = 'stopped'; this.changed(); return false;
        };
        this.ready = false; this.active = undefined; this.session = session;
        Object.assign(this.state, { status: 'loading', fileId: file.id, name: file.name, position: 0, duration: 0, error: null,
          sessionId: session.id, queueItemId }); this.changed();
        const loaded = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { cleanup(); reject(new Error('视频加载超时')); }, 15000);
        const disconnected = () => { cleanup(); reject(new Error('加载时播放器已关闭')); };
        const handler = (message: MpvMessage) => {
          if (message.event === 'end-file' && message.reason === 'error') {
            cleanup(); reject(new Error('视频无法解码或读取')); return;
          }
          if (message.event !== 'file-loaded') return;
          void ipc.command(['get_property', 'path']).then(value => {
            if (typeof value === 'string' && normalized(value) === normalized(file.path)) { cleanup(); resolve(); }
          }).catch(error => { cleanup(); reject(error); });
        };
        cleanup = () => { clearTimeout(timer); ipc.off('message', handler); ipc.off('disconnect', disconnected); };
        ipc.on('message', handler); ipc.once('disconnect', disconnected);
        });
        void loaded.catch(() => undefined);
        await ipc.command(['set_property', 'pause', true]);
        await ipc.command(['loadfile', file.path, 'replace']);
        await loaded;
        if (intent !== this.intent || this.shuttingDown) return superseded();
        const duration = Number(await ipc.command(['get_property', 'duration']));
        if (!Number.isFinite(duration) || duration <= 0) throw new Error('无法读取有效的视频时长');
        const position = mode === 'resume' && file.outcome !== 'ended' ? Math.max(0, Math.min(file.position, Math.max(0, duration - 0.5))) : 0;
        await ipc.command(['seek', position, 'absolute+exact']);
        if (intent !== this.intent || this.shuttingDown) return superseded();
        this.active = { ...file }; this.ready = true;
        Object.assign(this.state, { position, duration, status: 'playing' });
        await ipc.command(['set_property', 'pause', false]);
        Object.assign(session,{ position,duration,status: 'playing',updatedAt: new Date().toISOString() });
        await this.record('update',session);
        this.changed(); return true;
      } catch (error) {
        await this.finish(intent !== this.intent ? 'superseded' : 'error',error instanceof Error ? error.message : String(error),session);
        if (this.session === session) {
          this.ready = false; await this.ipc?.command(['stop']).catch(() => undefined);
        }
        if (intent === this.intent && !this.shuttingDown) {
          this.ready = false; this.state.status = 'error'; this.state.error = error instanceof Error ? error.message : String(error); this.changed();
        }
        throw error;
      } finally { cleanup(); }
    });
    this.operations = operation; return operation;
  }
  private handle(message: MpvMessage): void {
    if (message.event !== 'property-change') {
      if (message.event === 'end-file' && message.reason === 'error' && this.ready) {
        this.state.status = 'error'; this.state.error = '视频读取或解码失败'; this.changed();
        void this.saveProgress().catch(error => this.emit('diagnostic', String(error)));
        void this.finish('error',this.state.error).catch(() => undefined); this.ready = false;
      } else if (message.event === 'end-file' && message.reason === 'stop' && this.ready) {
        void this.saveProgress().catch(error => this.emit('diagnostic',String(error)));
        void this.finish('stopped').catch(() => undefined);
        this.ready = false; this.state.status = 'stopped'; this.changed();
      }
      return;
    }
    if (message.name === 'ontop' && typeof message.data === 'boolean') this.state.ontop = message.data;
    if (message.name === 'volume' && typeof message.data === 'number') this.state.volume = message.data;
    if (this.ready) {
      if (message.name === 'time-pos' && typeof message.data === 'number' && Number.isFinite(message.data)) this.state.position = message.data;
      if (message.name === 'duration' && typeof message.data === 'number' && Number.isFinite(message.data)) this.state.duration = message.data;
      if (message.name === 'pause' && typeof message.data === 'boolean' && ['playing','paused'].includes(this.state.status)) {
        this.state.status = message.data ? 'paused' : 'playing';
        void this.saveProgress().catch(error => this.emit('diagnostic',String(error)));
      }
      if (message.name === 'eof-reached' && message.data === true) {
        this.state.status = 'ended'; this.state.position = this.state.duration; this.changed();
        void this.saveProgress().catch(error => this.emit('diagnostic', String(error)));
        void this.finish('ended').catch(() => undefined);
      } else if (message.name === 'eof-reached' && message.data === false && this.state.status === 'ended') {
        this.state.status = 'paused';
        if (this.active) {
          this.session = makeSession(this.active,'seek',this.state.queueItemId,this.seeking ?? this.state.position);
          this.state.sessionId = this.session.id;
          void this.record('begin',this.session).then(() => this.saveProgress()).catch(() => undefined);
        }
      }
    }
    this.changed();
  }
  private control(): MpvIpc {
    if (!this.ipc || !this.state.connected || !this.ready || this.shuttingDown) throw new Error('请先打开并播放一个视频');
    return this.ipc;
  }
  async pause(): Promise<void> {
    const ipc = this.control(); await ipc.command(['cycle', 'pause']);
    if (this.state.status !== 'ended') this.state.status = await ipc.command(['get_property','pause']) ? 'paused' : 'playing';
    await this.saveProgress(); this.changed();
  }
  stop(): Promise<void> {
    ++this.intent;
    const operation = this.operations.catch(() => undefined).then(async () => {
      await this.saveProgress(); await this.finish('stopped'); this.ready = false;
      if (this.ipc && this.state.connected) await this.ipc.command(['stop']);
      this.state.status = 'stopped'; this.state.error = null; this.changed();
    });
    this.operations = operation; return operation;
  }
  async seek(seconds: number): Promise<void> {
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > this.state.duration) throw new Error('无效的播放位置');
    const ipc = this.control(); this.seeking = seconds;
    try { await ipc.command(['seek', seconds, 'absolute+exact']); } finally { this.seeking = undefined; }
  }
  async setVolume(volume: number): Promise<void> {
    if (!Number.isFinite(volume) || volume < 0 || volume > 100) throw new Error('音量需要在 0 到 100 之间');
    await this.control().command(['set_property', 'volume', volume]);
  }
  async setOntop(ontop: boolean): Promise<void> {
    if (typeof ontop !== 'boolean') throw new Error('无效的置顶设置');
    await this.control().command(['set_property', 'ontop', ontop]);
  }
  async show(): Promise<void> { await this.control().command(['set_property', 'window-minimized', false]); }
  async shutdown(): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true; ++this.intent;
    await this.operations.catch(() => undefined); await this.saveProgress(); await this.finish('exit');
    const child = this.child;
    if (!child) { await this.recordings.catch(() => undefined); return; }
    const closed = new Promise<void>(resolve => child.once('exit', () => resolve()));
    try { await this.ipc?.command(['quit'], 1000); } catch { /* IPC normally closes during quit. */ }
    const timer = setTimeout(() => { if (this.child === child && child.exitCode === null) child.kill(); }, 2000);
    await closed; clearTimeout(timer); this.ipc?.close(); await this.recordings.catch(() => undefined);
  }
}
