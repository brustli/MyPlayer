import { EventEmitter } from 'node:events';
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import type { LibrarySnapshot, OpenedFile, PlaybackEvent, PreviewAsset, PreviewManifest, QueueState } from '../shared/types';

export class Library extends EventEmitter {
  state: LibrarySnapshot = { files: [], sources: [], media: { paused: false, pending: 0, active: null, error: null },
    queue: { revision: 0, items: [], anchorItemId: null, nextItemId: null }, sessions: [],
    cache: {imageBytes:0,clipBytes:0,protectedBytes:0,coverBytes:0,imageLimit:512*1048576,clipLimit:2048*1048576,active:null,queued:0},tags:[],monitoring:false,operations:[] };
  trashHandler?: (file:string)=>Promise<void>;
  private worker: Worker;
  private sequence = 0;
  private failed: Error | undefined;
  private pending = new Map<number,{ resolve: (value: any) => void; reject: (error: Error) => void }>();
  private closing?: Promise<void>;
  private currentPlayback: string | null | undefined;
  constructor(readonly dataDir: string, root: string, legacy: OpenedFile[], options = { autoScan: true, mediaEnabled: true }) {
    super();
    this.worker = new Worker(path.join(__dirname,'library-worker.js'),{ workerData: { dataDir,root,legacy,...options } });
    this.worker.on('message',message => {
      if (message.event === 'snapshot') { this.state = message.value; this.emit('changed'); }
      else if (message.event === 'diagnostic') this.emit('diagnostic',message.value);
      else if(message.event==='trash'){
        const work=this.trashHandler?this.trashHandler(message.path):Promise.reject(new Error('系统回收接口未连接，原文件保留'));
        void work.then(()=>this.worker.postMessage({nativeReply:message.id}),error=>this.worker.postMessage({nativeReply:message.id,error:error instanceof Error?error.message:String(error)}));
      }
      else {
        const request = this.pending.get(message.id); if (!request) return;
        this.pending.delete(message.id);
        if (message.ok) request.resolve(message.value); else request.reject(new Error(message.error));
      }
    });
    this.worker.on('error',error => this.fail(error instanceof Error ? error : new Error(String(error))));
    this.worker.on('exit',code => { if (this.pending.size || (!this.closing && code !== 0)) this.fail(new Error(`视频库工作线程退出 (${code})`)); });
  }
  private fail(error: Error): void {
    this.failed = error; for (const request of this.pending.values()) request.reject(error); this.pending.clear(); this.emit('diagnostic',error.message);
  }
  call<T>(method: string, ...args: unknown[]): Promise<T> {
    if (this.failed) return Promise.reject(this.failed);
    const id = ++this.sequence;
    return new Promise<T>((resolve,reject) => { this.pending.set(id,{ resolve,reject }); this.worker.postMessage({ id,method,args }); });
  }
  async ready(): Promise<void> { this.state = await this.call<LibrarySnapshot>('snapshot'); }
  get files(): OpenedFile[] { return this.state.files; }
  find(id: string): OpenedFile { const file = this.files.find(item => item.id === id); if (!file) throw new Error('未找到这个视频'); return { ...file }; }
  add(file: string): Promise<OpenedFile> { return this.call('add',file); }
  verify(id: string): Promise<OpenedFile> { return this.call('verify',id); }
  progress(file: OpenedFile, position: number, duration: number, outcome: OpenedFile['outcome']): Promise<void> { return this.call('progress',file,position,duration,outcome); }
  addSource(file: string): Promise<string> { return this.call('source:add',file); }
  refresh(id?: string): Promise<void> { return this.call('source:refresh',id); }
  cancel(id: string): Promise<void> { return this.call('source:cancel',id); }
  organize(ids:string[],field:'favorite'|'candidate',value:boolean):Promise<void>{return this.call('organization:set',ids,field,value);}
  tagVideos(ids:string[],name:string,add:boolean):Promise<void>{return this.call('organization:tag',ids,name,add);}
  monitorSources(enabled:boolean):Promise<void>{return this.call('source:monitor',enabled);}
  prepareRelocation(kind:'source'|'file',id:string,target:string):Promise<import('../shared/types').RelocationPlan>{return this.call('relocation:prepare',kind,id,target);}
  confirmRelocation(token:string):Promise<void>{return this.call('relocation:confirm',token);}
  cancelRelocation(token:string):Promise<void>{return this.call('relocation:cancel',token);}
  pauseMedia(value: boolean): Promise<void> { return this.call('media:pause',value); }
  retryMedia(id: string): Promise<void> { return this.call('media:retry',id); }
  preview(id:string,revision:number,token:string,generate:boolean):Promise<PreviewManifest>{return this.call('preview:manifest',id,revision,token,generate);}
  previewClip(id:string,revision:number,time:number,token:string):Promise<PreviewAsset>{return this.call('preview:clip',id,revision,time,token);}
  cancelPreview(token:string):Promise<void>{return this.call('preview:cancel',token);}
  cancelPreviews():Promise<void>{return this.call('preview:cancel-all');}
  chooseCover(id:string):Promise<void>{return this.call('preview:cover',id);}
  resetCover(id:string):Promise<void>{return this.call('preview:reset-cover',id);}
  cacheLimits(imageMiB:number,clipMiB:number):Promise<void>{return this.call('cache:limits',imageMiB,clipMiB);}
  clearCache(includeCovers:boolean):Promise<void>{return this.call('cache:clear',includeCovers);}
  assetFile(id:string):Promise<{path:string;mime:string}|null>{return this.call('cache:asset',id);}
  touchCover(id:string,revision:number):void{void this.call('cover:touch',id,revision).catch(error=>this.emit('diagnostic',String(error)));}
  queue(): Promise<QueueState> { return this.call('queue:snapshot'); }
  addQueue(id: string, placement: 'end' | 'next'): Promise<string> { return this.call('queue:add',id,placement); }
  removeQueue(id: string): Promise<void> { return this.call('queue:remove',id); }
  reorderQueue(ids: string[], revision: number): Promise<void> { return this.call('queue:reorder',ids,revision); }
  setQueueNext(id: string): Promise<void> { return this.call('queue:next',id); }
  clearQueue(): Promise<void> { return this.call('queue:clear'); }
  recordPlayback(event: PlaybackEvent): Promise<void> { return this.call('playback:record',event); }
  setPlaying(id: string | null): void {
    if (this.currentPlayback === id) return; this.currentPlayback = id;
    void this.call('playing',id).catch(error => this.emit('diagnostic',String(error)));
  }
  coverFile(id: string, revision: number): string | null {
    const file = this.files.find(item => item.id === id && item.revision === revision && item.coverUrl);
    if (!file || !/^[a-zA-Z0-9-]{1,100}$/.test(id) || !Number.isSafeInteger(revision) || revision < 1) return null;
    return path.join(this.dataDir,'covers',`${id}.${revision}.jpg`);
  }
  flush(): Promise<void> { return this.call('flush'); }
  close(): Promise<void> {
    return this.closing ??= this.call<void>('close').finally(async () => { await this.worker.terminate(); });
  }
}
