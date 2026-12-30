import { EventEmitter } from 'node:events';
import { createConnection, type Socket } from 'node:net';
import { StringDecoder } from 'node:string_decoder';

export interface MpvMessage {
  event?: string; name?: string; data?: unknown;
  request_id?: number; error?: string; reason?: string;
}
interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}
export class MpvIpc extends EventEmitter {
  private decoder = new StringDecoder('utf8');
  private buffer = '';
  private counter = 0;
  private pending = new Map<number, Pending>();
  private closed = false;
  constructor(private socket: Socket) {
    super();
    socket.on('data', bytes => this.receive(this.decoder.write(bytes)));
    socket.on('error', error => this.finish(error));
    socket.on('close', () => this.finish(new Error('播放器连接已关闭')));
  }
  static async connect(pipe: string, alive: () => boolean, timeoutMs = 8000): Promise<MpvIpc> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && alive()) {
      try {
        const socket = await new Promise<Socket>((resolve, reject) => {
          const connection = createConnection(pipe);
          const failed = (error: Error) => { connection.destroy(); reject(error); };
          connection.once('error', failed);
          connection.once('connect', () => { connection.off('error', failed); resolve(connection); });
        });
        return new MpvIpc(socket);
      } catch { await new Promise(resolve => setTimeout(resolve, 60)); }
    }
    throw new Error('无法连接 mpv，请检查播放器版本或启动日志');
  }
  command(command: unknown[], timeoutMs = 5000): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('播放器连接已关闭'));
    const id = ++this.counter;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id); reject(new Error(`播放器命令超时：${command[0]}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.write(JSON.stringify({ command, request_id: id }) + '\n', error => {
        if (error) this.finish(error);
      });
    });
  }
  private receive(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > 1024 * 1024) {
      this.finish(new Error('播放器消息超过限制')); this.socket.destroy(); return;
    }
    let newline: number;
    while ((newline = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, newline); this.buffer = this.buffer.slice(newline + 1);
      if (!line.trim()) continue;
      let message: MpvMessage;
      try { message = JSON.parse(line) as MpvMessage; }
      catch { this.emit('fault', new Error('播放器返回了无效 JSON')); continue; }
      if (typeof message.request_id === 'number') {
        const pending = this.pending.get(message.request_id);
        if (pending) {
          clearTimeout(pending.timer); this.pending.delete(message.request_id);
          if (message.error && message.error !== 'success') pending.reject(new Error(`mpv: ${message.error}`));
          else pending.resolve(message.data);
        }
      }
      if (message.event) this.emit('message', message);
    }
  }
  private finish(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear(); this.emit('disconnect', error);
  }
  close(): void { this.finish(new Error('播放器连接已关闭')); this.socket.destroy(); }
}
