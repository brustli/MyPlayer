import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { OpenedFile } from '../shared/types';

interface SavedState {
  version: 1;
  mpvPath: string | null;
  bounds?: { x: number; y: number; width: number; height: number };
  files: OpenedFile[];
}
export const VIDEO_EXTENSIONS = ['mp4', 'm4v', 'mkv', 'mov', 'avi', 'webm', 'flv', 'f4v', 'wmv', 'asf', 'mpg', 'mpeg', 'ts', 'mts', 'm2ts', 'vob', '3gp', '3g2', 'rm', 'rmvb', 'ogv'];
const samePath = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;

export class StateStore {
  private data: SavedState = { version: 1, mpvPath: null, files: [] };
  private writes: Promise<void> = Promise.resolve();
  constructor(readonly file: string) {}
  async load(): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    let raw: string;
    try { raw = await fs.readFile(this.file, 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    const parsed = JSON.parse(raw) as SavedState;
    if (parsed.version !== 1 || !Array.isArray(parsed.files)) throw new Error('P0 状态文件版本无效，原文件已保留');
    this.data = {
      version: 1,
      mpvPath: typeof parsed.mpvPath === 'string' ? parsed.mpvPath : null,
      bounds: parsed.bounds,
      files: parsed.files.filter(file => typeof file.id === 'string' && typeof file.path === 'string'
        && typeof file.name === 'string' && Number.isFinite(file.size) && Number.isFinite(file.modifiedMs)
        && Number.isFinite(file.position) && file.position >= 0 && Number.isFinite(file.duration)),
    };
  }
  get files(): OpenedFile[] { return this.data.files.map(file => ({ ...file })); }
  get mpvPath(): string | null { return this.data.mpvPath; }
  get bounds(): SavedState['bounds'] { return this.data.bounds; }
  find(id: string): OpenedFile {
    const file = this.data.files.find(item => item.id === id);
    if (!file) throw new Error('未找到这个已打开的文件');
    return { ...file };
  }
  async add(filePath: string): Promise<OpenedFile> {
    if (!path.isAbsolute(filePath)) throw new Error('请选择本地视频文件');
    const canonical = await fs.realpath(filePath);
    const info = await fs.stat(canonical);
    if (!info.isFile() || !VIDEO_EXTENSIONS.includes(path.extname(canonical).slice(1).toLowerCase())) throw new Error('请选择支持的视频文件');
    let file = this.data.files.find(item => samePath(item.path, canonical));
    if (!file) {
      file = { id: randomUUID(), path: canonical, name: path.basename(canonical), size: info.size,
        modifiedMs: info.mtimeMs, openedAt: new Date().toISOString(), position: 0, duration: 0, outcome: 'unfinished' };
      this.data.files.unshift(file);
    } else if (file.size !== info.size || file.modifiedMs !== info.mtimeMs) {
      file.size = info.size; file.modifiedMs = info.mtimeMs; file.position = 0; file.duration = 0; file.outcome = 'unfinished';
    }
    await this.save(); return { ...file };
  }
  async verify(id: string): Promise<OpenedFile> {
    const before = this.find(id);
    let info;
    try { info = await fs.stat(before.path); }
    catch { throw new Error('视频当前无法访问，请检查磁盘是否连接、文件是否移动'); }
    if (!info.isFile()) throw new Error('原路径现在不是视频文件');
    if (info.size !== before.size || info.mtimeMs !== before.modifiedMs) {
      const record = this.data.files.find(item => item.id === id)!;
      record.size = info.size; record.modifiedMs = info.mtimeMs;
      record.position = 0; record.duration = 0; record.outcome = 'unfinished';
      await this.save();
    }
    return this.find(id);
  }
  async progress(file: OpenedFile, position: number, duration: number, outcome: OpenedFile['outcome']): Promise<void> {
    if (!Number.isFinite(position) || position < 0.5) return; // Initial zero must not erase old resume data.
    const record = this.data.files.find(item => item.id === file.id);
    if (!record || record.size !== file.size || record.modifiedMs !== file.modifiedMs) return;
    record.position = position;
    if (Number.isFinite(duration) && duration > 0) record.duration = duration;
    record.outcome = outcome;
    await this.save();
  }
  async setMpv(filePath: string): Promise<void> { this.data.mpvPath = filePath; await this.save(); }
  async setBounds(bounds: NonNullable<SavedState['bounds']>): Promise<void> { this.data.bounds = bounds; await this.save(); }
  private save(): Promise<void> {
    const snapshot = JSON.stringify(this.data, null, 2);
    const write = this.writes.catch(() => undefined).then(async () => {
      const temporary = this.file + '.tmp';
      await fs.writeFile(temporary, snapshot, 'utf8');
      await fs.rename(temporary, this.file);
    });
    this.writes = write; return write;
  }
  async flush(): Promise<void> { await this.writes; }
}
