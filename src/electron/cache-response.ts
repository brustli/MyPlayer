import { createReadStream, promises as fs } from 'node:fs';
import { Readable } from 'node:stream';

export function byteRange(header: string | null, size: number): {start:number;end:number} | null | false {
  if (!header) return null;
  const match=/^bytes=(\d*)-(\d*)$/.exec(header);
  if(!match || (!match[1]&&!match[2]) || size<1) return false;
  let start=Number(match[1]),end=match[2]?Number(match[2]):size-1;
  if(!match[1]) {const suffix=Number(match[2]);if(!Number.isSafeInteger(suffix)||suffix<=0)return false;start=Math.max(0,size-suffix);end=size-1;}
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=size||start<0||end<start) return false;
  return {start,end:Math.min(end,size-1)};
}
export async function cacheResponse(request: Request, file: string, mime: string): Promise<Response> {
  if(!['GET','HEAD'].includes(request.method)) return new Response(null,{status:405,headers:{Allow:'GET, HEAD'}});
  try {
    const stat=await fs.stat(file); if(!stat.isFile()) return new Response(null,{status:404});
    const range=byteRange(request.headers.get('range'),stat.size);
    const headers: Record<string,string>={'Content-Type':mime,'Accept-Ranges':'bytes','Cache-Control':'no-store'};
    if(range===false) return new Response(null,{status:416,headers:{...headers,'Content-Range':`bytes */${stat.size}`}});
    const start=range?.start??0,end=range?.end??stat.size-1;
    headers['Content-Length']=String(Math.max(0,end-start+1));
    if(range) headers['Content-Range']=`bytes ${start}-${end}/${stat.size}`;
    if(request.method==='HEAD'||!stat.size) return new Response(null,{status:range?206:200,headers});
    const stream=createReadStream(file,{start,end});
    const abort=()=>stream.destroy();request.signal.addEventListener('abort',abort,{once:true});stream.once('close',()=>request.signal.removeEventListener('abort',abort));
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>,{status:range?206:200,headers});
  } catch {return new Response(null,{status:404});}
}
