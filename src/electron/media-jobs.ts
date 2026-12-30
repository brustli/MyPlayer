import { spawn } from 'node:child_process';

export interface MediaOutput { stdout: string; stderr: string }
export const cancelled = () => new Error('预览已取消');
type Job = { priority: number; controller: AbortController; run: (signal: AbortSignal) => Promise<unknown>;
  resolve: (value: any) => void; reject: (error: unknown) => void; cleanup: () => void };

// Covers and requested previews share one slot. User requests run before the next cover.
export class MediaJobs {
  private queue: Job[] = [];
  private active?: Job;
  private running = false;
  private closed = false;
  run<T>(priority: number, task: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.closed || signal?.aborted) return Promise.reject(cancelled());
    return new Promise<T>((resolve,reject) => {
      const controller = new AbortController(), abort = () => controller.abort();
      const job: Job = { priority,controller,run: task,resolve,reject,cleanup: () => signal?.removeEventListener('abort',abort) };
      signal?.addEventListener('abort',abort,{once:true});
      controller.signal.addEventListener('abort',() => {
        const index = this.queue.indexOf(job);
        if (index >= 0) { this.queue.splice(index,1); job.cleanup(); reject(cancelled()); }
      },{once:true});
      this.queue.push(job); void this.drain();
    });
  }
  private async drain(): Promise<void> {
    if (this.running) return; this.running = true;
    try {
      while (this.queue.length && !this.closed) {
        this.queue.sort((a,b)=>b.priority-a.priority);
        const job=this.queue.shift()!; this.active=job;
        try { if(job.controller.signal.aborted) throw cancelled(); job.resolve(await job.run(job.controller.signal)); }
        catch(error) { job.reject(error); }
        finally { job.cleanup(); this.active=undefined; }
      }
    } finally { this.running=false; }
  }
  close(): void { this.closed=true; for(const job of [...this.queue]) job.controller.abort(); this.active?.controller.abort(); }
}
export async function runMedia(executable: string, args: string[], signal: AbortSignal, timeout=30000): Promise<MediaOutput> {
  if(signal.aborted) throw cancelled();
  return new Promise((resolve,reject) => {
    const child=spawn(executable,args,{windowsHide:true,stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='',failure: Error | undefined;
    const abort=()=>{failure=cancelled();child.kill();}; signal.addEventListener('abort',abort,{once:true});
    const timer=setTimeout(()=>{failure=new Error('媒体任务超时，可手动重试');child.kill();},timeout);
    const cleanup=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);};
    child.stdout!.on('data',chunk=>{stdout+=chunk.toString();if(stdout.length>4*1048576){failure=new Error('媒体探测结果过大');child.kill();}});
    child.stderr!.on('data',chunk=>{if(stderr.length<65536)stderr=(stderr+chunk.toString()).slice(0,65536);});
    child.once('error',error=>{cleanup();reject(error);});
    child.once('close',code=>{cleanup(); if(signal.aborted||failure||code!==0)reject(failure??new Error(stderr.trim().slice(-1800)||`媒体处理失败 (${code})`));else resolve({stdout,stderr});});
  });
}
