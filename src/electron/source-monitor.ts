import { watch,type FSWatcher,promises as fs } from 'node:fs';
import type { LibrarySource } from '../shared/types';
type Source={id:string;path:string};
export class SourceMonitor {
  enabled=false;
  private watchers=new Map<string,{path:string;watcher:FSWatcher}>();
  private timers=new Map<string,{debounce:ReturnType<typeof setTimeout>;deadline:ReturnType<typeof setTimeout>}>();
  private lastCheck=new Map<string,number>();
  private timer?:ReturnType<typeof setInterval>;
  private ticking=false;
  constructor(private sources:()=>Source[],private reconcile:(id:string)=>void,private reconnect:(id:string)=>Promise<void>,private emit:()=>void,
    private debounceMs=800,private tickMs=10000,private fullCheckMs=120000){}
  status(id:string):NonNullable<LibrarySource['watchStatus']>{return !this.enabled?'paused':this.watchers.has(id)?'watching':'polling';}
  set(enabled:boolean):void{
    this.close();this.enabled=enabled;if(!enabled){this.emit();return;}this.lastCheck.clear();
    void this.tick();this.timer=setInterval(()=>{void this.tick();},this.tickMs);this.timer.unref();this.emit();
  }
  private schedule(id:string):void{
    if(!this.enabled)return;const previous=this.timers.get(id);if(previous)clearTimeout(previous.debounce);
    const flush=()=>{const timer=this.timers.get(id);if(!timer)return;clearTimeout(timer.debounce);clearTimeout(timer.deadline);this.timers.delete(id);if(this.enabled){this.lastCheck.set(id,Date.now());this.reconcile(id);}};
    const debounce=setTimeout(flush,this.debounceMs),deadline=previous?.deadline??setTimeout(flush,Math.max(5000,this.debounceMs));
    debounce.unref();deadline.unref();this.timers.set(id,{debounce,deadline});
  }
  async tick():Promise<void>{
    if(!this.enabled||this.ticking)return;this.ticking=true;
    try{for(const source of this.sources()){
      if(!this.enabled)break;
      let accessible=false;try{accessible=(await fs.stat(source.path)).isDirectory();}catch{}
      if(!this.enabled)break;const prior=this.watchers.get(source.id);
      if(prior&&(!accessible||prior.path!==source.path)){prior.watcher.close();this.watchers.delete(source.id);}
      if(accessible&&!this.watchers.has(source.id)){
        try{const watcher=watch(source.path,{recursive:true,persistent:false},()=>this.schedule(source.id));this.watchers.set(source.id,{path:source.path,watcher});
          watcher.on('error',()=>{watcher.close();if(this.watchers.get(source.id)?.watcher===watcher)this.watchers.delete(source.id);this.schedule(source.id);this.emit();});
        }catch{/* Periodic complete scans remain available when directory notifications fail. */}
      }
      await this.reconnect(source.id);
      if(!this.enabled)break;
      if(!this.lastCheck.has(source.id)||Date.now()-(this.lastCheck.get(source.id)??0)>=(accessible?this.fullCheckMs:this.tickMs)){
        this.lastCheck.set(source.id,Date.now());this.reconcile(source.id);
      }
    }}finally{this.ticking=false;if(this.enabled)this.emit();}
  }
  close():void{
    this.enabled=false;if(this.timer)clearInterval(this.timer);this.timer=undefined;
    for(const {watcher} of this.watchers.values())watcher.close();this.watchers.clear();
    for(const {debounce,deadline} of this.timers.values()){clearTimeout(debounce);clearTimeout(deadline);}this.timers.clear();
  }
  async settled():Promise<void>{while(this.ticking)await new Promise(resolve=>setTimeout(resolve,20));}
}
