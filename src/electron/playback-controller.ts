import type { OpenedFile, PlayMode } from '../shared/types';
import { Library } from './library';
import { Player, makeSession } from './player';

// One intent gate covers file verification, queue resolution and mpv loading.
export class PlaybackController {
  private intent = 0;
  constructor(private library: Library, private player: Player) {}
  private async load(videoId: string, mode: PlayMode, queueItemId: string | null, intent: number): Promise<boolean> {
    let file: OpenedFile;
    try { file = await this.library.verify(videoId); }
    catch (error) {
      if (intent !== this.intent) return false;
      const session = makeSession(this.library.find(videoId),mode,queueItemId);
      session.status = 'unavailable'; session.finishedAt = session.updatedAt;
      session.error = error instanceof Error ? error.message : String(error);
      await this.library.recordPlayback({ kind: 'begin',session }); throw error;
    }
    if (intent !== this.intent) return false;
    if (mode === 'resume' && file.progressValid === false) throw new Error('视频内容已变化，旧进度需重新确认；可选择从头播放');
    if (queueItemId && !(await this.library.queue()).items.some(item => item.id === queueItemId && item.videoId === videoId)) throw new Error('队列条目已被移除');
    if (intent !== this.intent) return false;
    return this.player.play(file,mode,queueItemId);
  }
  play(id: string, mode: PlayMode): Promise<boolean> {
    const intent = ++this.intent; this.player.cancelPendingPlay(); return this.load(id,mode,null,intent);
  }
  async playQueue(id: string, mode: PlayMode): Promise<boolean> {
    const intent = ++this.intent; this.player.cancelPendingPlay();
    const item = (await this.library.queue()).items.find(item => item.id === id);
    if (!item) throw new Error('队列条目已被移除');
    if (intent !== this.intent) return false;
    return this.load(item.videoId,mode,id,intent);
  }
  async playNext(): Promise<boolean> {
    const intent = ++this.intent; this.player.cancelPendingPlay();
    const queue = await this.library.queue(), item = queue.items.find(item => item.id === queue.nextItemId);
    if (!item) throw new Error('没有下一条待播视频，可加入队列或手动选择条目');
    if (intent !== this.intent) return false;
    return this.load(item.videoId,'start',item.id,intent);
  }
  stop(): Promise<void> { ++this.intent; return this.player.stop(); }
}
