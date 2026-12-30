import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
const execute=promisify(execFile);
async function native(root:string,args:string[]):Promise<any>{
  if(process.platform!=='win32')return null;
  try{const {stdout}=await execute('powershell.exe',['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',path.join(root,'resources/volume-info.ps1'),...args],{windowsHide:true,timeout:6000});return JSON.parse(stdout.replace(/^\uFEFF/,''));}
  catch{return null;}
}
export async function volumeInfo(root:string,target:string):Promise<{guid:string;relative:string}|null>{
  const value=await native(root,['-TargetPath',target]);if(!value?.guid||!value?.mount)return null;
  const relative=path.relative(value.mount,target);if(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))return null;
  return {guid:value.guid,relative};
}
export async function findVolumeRoot(root:string,guid:string,relative:string):Promise<string|null>{
  if(!/^\\\\\?\\Volume\{[a-fA-F0-9-]+\}\\$/.test(guid))return null;
  if(path.isAbsolute(relative)||relative.split(/[\\/]/).includes('..'))return null;
  const found=await native(root,['-VolumeId',guid,'-RelativePath',relative]);return Array.isArray(found)&&found.length===1?found[0]:null;
}
