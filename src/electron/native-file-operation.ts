import {spawn} from 'node:child_process';
import path from 'node:path';
export interface NativeProof {identity:string;stamp:string;size:number}
export interface NativeStage {stage:string;identity:string;hash:string|null;done:number}
export interface NativeResult {proof:NativeProof;hash?:string}
export function nativeFileOperation<T>(root:string,request:Record<string,unknown>,stage?:(value:NativeStage)=>void,signal?:AbortSignal):Promise<T>{
  if(process.platform!=='win32')return Promise.reject(new Error('原文件操作仅支持 Windows'));
  if(signal?.aborted)return Promise.reject(new Error('操作已取消，现有文件保留'));
  return new Promise((resolve,reject)=>{
    const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',path.join(root,'resources/file-operation.ps1')],{windowsHide:true,stdio:['pipe','pipe','pipe']});
    let buffer='',stderr='',value:T|undefined,failure:Error|undefined;
    const abort=()=>{failure=new Error('操作已取消，现有文件保留');child.kill();};signal?.addEventListener('abort',abort,{once:true});
    child.stdin.on('error',()=>{});child.stdin.write(JSON.stringify(request)+'\n','utf8');
    child.stdout.setEncoding('utf8');child.stdout.on('data',(chunk:string)=>{buffer+=chunk;if(buffer.length>65536){failure=new Error('操作输出无效');child.kill();return;}
      let index;while((index=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,index).trim();buffer=buffer.slice(index+1);if(!line)continue;
        try{const message=JSON.parse(line);if(message.event==='stage'){if(signal?.aborted)throw new Error('操作已取消');stage?.(message);child.stdin.write('ack\n');}
          else if(message.event==='result')value=message.value;else if(message.event==='error')failure=new Error(message.error);
          else throw new Error('未知操作输出');
        }catch(error){failure=error instanceof Error?error:new Error(String(error));child.kill();}
      }});
    child.stderr.on('data',chunk=>{stderr=(stderr+chunk.toString()).slice(-4000);});
    child.once('error',error=>{failure=error;});child.once('close',code=>{signal?.removeEventListener('abort',abort);if(failure||code!==0||value===undefined)reject(failure??new Error(stderr.trim()||'原文件操作未返回确定结果'));else resolve(value);});
  });
}
