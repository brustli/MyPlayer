export type PlayMode = 'start' | 'resume';
export type PlayerStatus = 'idle' | 'starting' | 'loading' | 'playing' | 'paused' | 'ended' | 'stopped' | 'closed' | 'error';
export type SessionStatus = 'loading' | 'playing' | 'paused' | 'ended' | 'stopped' | 'switched' | 'closed' | 'exit' | 'error' | 'unavailable' | 'superseded' | 'interrupted';
export interface QueueItem {
  id: string;
  videoId: string;
  order: number;
  state: 'pending' | 'completed';
  availability: OpenedFile['availability'];
}
export interface QueueState { revision: number; items: QueueItem[]; anchorItemId: string | null; nextItemId: string | null }
export interface PlaybackSession {
  id: string; videoId: string; revision: number; queueItemId: string | null;
  name: string; path: string; mode: PlayMode | 'seek'; requestedPosition: number;
  position: number; duration: number; status: SessionStatus;
  startedAt: string; updatedAt: string; finishedAt: string | null; error: string | null;
}
export interface PlaybackEvent {
  kind: 'begin' | 'update' | 'finish';
  session: PlaybackSession;
}
export interface PreviewAsset {
  id: string; videoId: string; revision: number; kind: 'still' | 'clip' | 'cover';
  time: number; duration: number; url: string; bytes: number;
}
export interface PreviewManifest { videoId: string; revision: number; samples: PreviewAsset[]; planned: number; complete: boolean }
export interface CacheState {
  imageBytes: number; clipBytes: number; protectedBytes: number; coverBytes: number;
  imageLimit: number; clipLimit: number; active: { videoId: string; kind: 'still' | 'clip'; done: number; total: number } | null;
  queued: number;
}
export interface VideoTag { id:string; name:string; count?:number }
export interface RelocationPlan {
  token:string; kind:'source'|'file'; id:string; from:string; to:string;
  matched:number; preserved:number; changed:number; missing:number; problems:string[];
  items:{id:string;name:string;path:string;status:'preserved'|'changed'|'missing'}[];
}
export type FileAction = 'rename'|'move'|'trash'|'exclude';
export interface FileOperationPlan {
  token:string; kind:FileAction; destination:string|null; outsideSources:boolean; playing:string|null;
  items:{id:string;name:string;from:string;to:string|null;size:number;crossVolume:boolean;problem:string|null}[];
}
export interface FileOperationItem {
  id:string;videoId:string;from:string;to:string|null;stage:string;status:'pending'|'running'|'done'|'failed'|'review'|'cancelled'|'abandoned';
  error:string|null;done:number;total:number;
}
export interface FileOperation {
  id:string;kind:FileAction;status:string;created:string;updated:string;items:FileOperationItem[];
}
export interface OpenedFile {
  id: string;
  path: string;
  name: string;
  size: number;
  modifiedMs: number;
  openedAt: string;
  position: number;
  duration: number;
  outcome: 'unfinished' | 'ended' | 'error';
  sourceId?: string | null;
  relativePath?: string;
  revision?: number;
  availability?: 'available' | 'offline' | 'missing' | 'unverified' | 'error';
  progressValid?: boolean;
  mediaStatus?: 'pending' | 'processing' | 'ready' | 'error';
  mediaError?: string | null;
  width?: number;
  height?: number;
  coverUrl?: string | null;
  customCoverTime?: number | null;
  favorite?:boolean;
  candidate?:boolean;
  tags?:VideoTag[];
  archived?:boolean;
  archiveReason?:'excluded'|'trashed'|null;
}
export interface LibrarySource {
  id: string;
  name: string;
  path: string;
  status: 'online' | 'offline' | 'error' | 'unverified';
  scanStatus: 'idle' | 'queued' | 'scanning' | 'completed' | 'cancelled' | 'error';
  scanned: number;
  videoCount: number;
  lastScan: string | null;
  error: string | null;
  watchStatus?:'watching'|'polling'|'paused';
}
export interface LibrarySnapshot {
  files: OpenedFile[];
  sources: LibrarySource[];
  media: { paused: boolean; pending: number; active: string | null; error: string | null };
  queue: QueueState;
  sessions: PlaybackSession[];
  cache: CacheState;
  tags:VideoTag[];
  monitoring:boolean;
  operations:FileOperation[];
}
export interface PlayerState {
  status: PlayerStatus;
  connected: boolean;
  fileId: string | null;
  name: string;
  position: number;
  duration: number;
  ontop: boolean;
  volume: number;
  error: string | null;
  sessionId: string | null;
  queueItemId: string | null;
}
export interface AppSnapshot {
  files: OpenedFile[];
  player: PlayerState;
  mpvPath: string | null;
  library: Omit<LibrarySnapshot, 'files'>;
}
export type Reply<T> = { ok: true; value: T } | { ok: false; error: string };
export interface DesktopApi {
  snapshot(): Promise<Reply<AppSnapshot>>;
  openFiles(): Promise<Reply<OpenedFile[]>>;
  chooseMpv(): Promise<Reply<string | null>>;
  addSources(): Promise<Reply<LibrarySource[]>>;
  refreshSources(id?: string): Promise<Reply<void>>;
  cancelScan(id: string): Promise<Reply<void>>;
  organize(ids:string[],field:'favorite'|'candidate',value:boolean):Promise<Reply<void>>;
  tagVideos(ids:string[],name:string,add:boolean):Promise<Reply<void>>;
  monitorSources(enabled:boolean):Promise<Reply<void>>;
  relocateSource(id:string):Promise<Reply<RelocationPlan|null>>;
  relocateFile(id:string):Promise<Reply<RelocationPlan|null>>;
  confirmRelocation(token:string):Promise<Reply<void>>;
  cancelRelocation(token:string):Promise<Reply<void>>;
  prepareFileOperation(kind:FileAction,ids:string[],name?:string):Promise<Reply<FileOperationPlan|null>>;
  confirmFileOperation(token:string,stopPlaying:boolean,addSource:boolean):Promise<Reply<string>>;
  cancelFileOperation(id:string):Promise<Reply<void>>;
  discardFilePlan(token:string):Promise<Reply<void>>;
  cancelFilePreparation():Promise<Reply<void>>;
  recoverFileOperation(id:string,finishMove:boolean):Promise<Reply<void>>;
  abandonFileOperation(id:string):Promise<Reply<void>>;
  restoreExcluded(id:string):Promise<Reply<void>>;
  revealFile(id:string):Promise<Reply<void>>;
  pauseMedia(paused: boolean): Promise<Reply<void>>;
  retryMedia(id: string): Promise<Reply<void>>;
  preview(id: string, revision: number, token: string, generate: boolean): Promise<Reply<PreviewManifest>>;
  previewClip(id: string, revision: number, time: number, token: string): Promise<Reply<PreviewAsset>>;
  cancelPreview(token: string): Promise<Reply<void>>;
  chooseCover(assetId: string): Promise<Reply<void>>;
  resetCover(videoId: string): Promise<Reply<void>>;
  cacheLimits(imageMiB: number, clipMiB: number): Promise<Reply<void>>;
  clearCache(includeCovers: boolean): Promise<Reply<void>>;
  play(id: string, mode: PlayMode): Promise<Reply<boolean>>;
  stop(): Promise<Reply<void>>;
  addQueue(videoId: string, placement: 'end' | 'next'): Promise<Reply<string>>;
  removeQueue(itemId: string): Promise<Reply<void>>;
  reorderQueue(ids: string[], revision: number): Promise<Reply<void>>;
  setQueueNext(itemId: string): Promise<Reply<void>>;
  clearQueue(): Promise<Reply<void>>;
  playQueue(itemId: string, mode: PlayMode): Promise<Reply<boolean>>;
  playNext(): Promise<Reply<boolean>>;
  pause(): Promise<Reply<void>>;
  seek(seconds: number): Promise<Reply<void>>;
  volume(value: number): Promise<Reply<void>>;
  ontop(value: boolean): Promise<Reply<void>>;
  showPlayer(): Promise<Reply<void>>;
  closeBrowser(): Promise<Reply<void>>;
  quit(): Promise<Reply<void>>;
  subscribe(listener: (snapshot: AppSnapshot) => void): () => void;
}
