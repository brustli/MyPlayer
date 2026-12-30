const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { Player } = require('../dist/electron/player.js');
const { StateStore } = require('../dist/electron/state-store.js');
const { makeSample } = require('../dist/electron/sample-video.js');
const root = path.resolve(__dirname, '..');
const execute = promisify(execFile);
async function wait(check, label, timeout=8000) {
  const deadline = Date.now()+timeout;
  while(Date.now()<deadline) { if(await check()) return; await new Promise(resolve=>setTimeout(resolve,80)); }
  throw new Error('Window smoke timeout: '+label);
}
async function main() {
  const data = path.join(root, '.p0-smoke/window-'+Date.now()); await fs.mkdir(data,{recursive:true});
  const pictures = path.join(root,'docs/screenshots'); await fs.mkdir(pictures,{recursive:true});
  const store = new StateStore(path.join(data,'state.json')); await store.load();
  const horizontal = path.join(data,'横屏窗口样本.avi'), vertical = path.join(data,'竖屏窗口样本.avi');
  await makeSample(horizontal,160,90,8); await makeSample(vertical,90,160,8);
  const first = await store.add(horizontal), second = await store.add(vertical);
  const player = new Player(()=>path.join(root,'.tools/mpv/mpv.exe'),async()=>{},false,data,path.join(root,'resources/mpv-input.conf'));
  player.on('diagnostic',console.log);
  const inspect = async()=>JSON.parse((await execute('powershell.exe',['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-ExecutionPolicy','Bypass',
    '-File',path.join(root,'resources/inspect-player.ps1'),'-OwnedProcessId',String(player.pid)],{windowsHide:true,timeout:10000})).stdout);
  const checks=[]; const pass = message=>{ checks.push(message); console.log('[PASS] '+message); };
  try {
    await player.play(first,'start'); await wait(()=>player.state.position>0.2,'first video');
    const before = await inspect(); assert.equal(before.visible,true); assert.equal(before.ontop,true);
    pass('A real standalone mpv window opens and is initially on top');
    const ownedPid=player.pid;
    await player.setOntop(false); await wait(()=>!player.state.ontop,'ontop off');
    await player.play(second,'start'); await wait(()=>player.state.position>0.2,'portrait');
    const after = await inspect(); assert.equal(player.pid,ownedPid);
    assert.equal(after.width,before.width); assert.equal(after.height,before.height); assert.equal(after.ontop,false);
    pass('Landscape to portrait keeps the same native window size and cancelled ontop');
    await player.ipc.command(['set_property','window-minimized',true]);
    await wait(async()=>await player.ipc.command(['get_property','window-minimized'])===true,'minimized');
    await execute('powershell.exe',['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-ExecutionPolicy','Bypass',
      '-File',path.join(root,'resources/show-player.ps1'),'-OwnedProcessId',String(player.pid)],{windowsHide:true,timeout:10000});
    await wait(async()=>await player.ipc.command(['get_property','window-minimized'])===false,'native restore');
    pass('The owned-window adapter restores a minimized playback window');
    assert.equal(await player.ipc.command(['get_property','keepaspect']),true);
    assert.equal(await player.ipc.command(['get_property','keepaspect-window']),false);
    await player.ipc.command(['screenshot-to-file',path.join(pictures,'p0-player-portrait.png'),'window']);
    pass('Actual portrait video renders with aspect preservation; screenshot exported');
    await player.seek(player.state.duration-0.2); await wait(()=>player.state.status==='ended','EOF');
    const ended = await inspect(); assert.equal(ended.visible,true); assert.equal(player.pid,ownedPid);
    pass('The native window remains visible after EOF');
    await player.play(first,'start'); await wait(()=>player.state.position>0.2,'next play');
    assert.equal(player.pid,ownedPid);
    pass('Explicit playback after EOF starts in the same native window');
    await fs.writeFile(path.join(root,'docs/p0-window-results.json'),JSON.stringify({testedAt:new Date().toISOString(),os:os.release(),before,after,passed:checks},null,2));
  } finally { await player.shutdown(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
