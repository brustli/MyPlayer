const {spawn}=require('node:child_process');
const path=require('node:path');
const fs=require('node:fs/promises');
const root=path.resolve(__dirname,'..');
(async()=>{
  const results=[];await fs.mkdir(path.join(root,'.p5-smoke'),{recursive:true});
  for(const flag of ['--smoke-test','--p1-smoke','--p2-smoke','--p3-smoke','--p4-smoke','--p5-smoke','--startup-smoke']){
    console.log('[RUN] '+flag);const child=spawn(process.execPath,[path.join(root,'scripts/launch.cjs'),flag],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});let output='';child.stdout.on('data',chunk=>{output+=chunk;});child.stderr.on('data',chunk=>{output+=chunk;});
    const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});await fs.writeFile(path.join(root,'.p5-smoke',flag.slice(2)+'.log'),output);
    if(code!==0||output.includes('AssertionError')||output.includes('smoke timeout'))throw new Error(flag+' failed: '+output.slice(-5000));
    const passed=(output.match(/\[PASS\]/g)||[]).length;if(!passed)throw new Error(flag+' did not report any passes');results.push({flag,passed});console.log('[PASS] '+flag+' · '+passed+' checks');
  }
  await fs.writeFile(path.join(root,'docs/p5-regression-results.json'),JSON.stringify({testedAt:new Date().toISOString(),generatedFixturesOnly:true,results},null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
