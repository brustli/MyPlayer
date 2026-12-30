import { promises as fs } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { BrowserWindow } from 'electron';
import type { Player } from './player';
import type { Library } from './library';
import { makeSample } from './sample-video';

async function wait(check: () => boolean | Promise<boolean>, label: string, timeout = 8000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 60)); }
  throw new Error(`Smoke timeout: ${label}`);
}
export async function runSmoke(context: {
  root: string; dataDir: string; store: Library; player: Player;
  browser: () => BrowserWindow; showBrowser: () => Promise<void>;
}): Promise<void> {
  const { root, dataDir, store, player, browser, showBrowser } = context;
  const passed: string[] = [];
  const pass = (label: string) => { passed.push(label); console.log(`[PASS] ${label}`); };
  const pictures = path.join(root, 'docs/screenshots'); await fs.mkdir(pictures, { recursive: true });
  await wait(() => browser().webContents.executeJavaScript('Boolean(document.querySelector("h1"))'), 'renderer preload and initial snapshot');
  assert.equal(await browser().webContents.executeJavaScript('document.querySelector("h1").textContent'), '视频库');
  console.log('[SMOKE] Renderer content ready; capturing offscreen page');
  await fs.writeFile(path.join(pictures, 'p0-empty.png'), (await browser().webContents.capturePage()).toPNG());
  pass('Isolated renderer loads the real preload API');
  const horizontal = path.join(dataDir, '横屏 (P0 自生成样本).avi');
  const vertical = path.join(dataDir, '竖屏 (P0 自生成样本).avi');
  await makeSample(horizontal, 160, 90); await makeSample(vertical, 90, 160);
  const first = await store.add(horizontal), second = await store.add(vertical);
  await player.play(first, 'start');
  await wait(() => player.state.position > 0.6, 'normal start playback');
  assert.ok(player.state.position < 2); const ownedPid = player.pid;
  pass('Real mpv opens Chinese/spaced filenames from the beginning');
  await player.pause(); await wait(() => player.state.status === 'paused', 'pause');
  await player.saveProgress(); assert.ok(store.find(first.id).position > 0.5);
  await player.pause(); await wait(() => player.state.status === 'playing', 'resume pause');
  const beforeClose = player.state.position;
  browser().close();
  await wait(() => player.state.position > beforeClose + 0.2, 'playback survives browser close');
  assert.equal(player.pid, ownedPid);
  pass('Closing the browser keeps the same mpv process playing');
  const peerEnv = { ...process.env }; delete peerEnv.ELECTRON_RUN_AS_NODE;
  const peer = spawn(process.execPath, [root, '--p0-peer', dataDir], { windowsHide: true, env: peerEnv, stdio: 'ignore' });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { peer.kill(); reject(new Error('Secondary instance did not exit')); }, 10000);
    peer.once('error', error => { clearTimeout(timer); reject(error); });
    peer.once('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`Secondary instance exited ${code}`)); });
  });
  await wait(() => Boolean(browser()) && !browser().isDestroyed(), 'second instance reopens browser');
  await wait(() => browser().webContents.executeJavaScript('Boolean(document.querySelector("h1"))'), 'restored renderer');
  assert.equal(player.pid, ownedPid);
  pass('A second launch reconnects to the original controller and reopens browsing');
  await player.setOntop(false); await wait(() => !player.state.ontop, 'ontop off');
  await player.play(second, 'start');
  assert.equal(player.pid, ownedPid); assert.equal(player.state.ontop, false);
  assert.equal(player.state.fileId, second.id);
  pass('Switching landscape/portrait files reuses mpv and preserves ontop selection');
  const rapid = await Promise.all([player.play(first, 'start'), player.play(second, 'start'), player.play(first, 'start')]);
  assert.deepEqual(rapid, [false, false, true]); assert.equal(player.state.fileId, first.id);
  pass('Rapid switching applies only the latest valid request');
  await wait(() => player.state.position > 0.6, 'progress before explicit resume');
  await player.pause(); await player.saveProgress(); const resume = store.find(first.id);
  await player.play(resume, 'resume'); assert.ok(player.state.position >= resume.position - 0.15);
  await player.play(store.find(first.id), 'start'); assert.ok(player.state.position < 0.5);
  pass('Explicit resume restores progress; ordinary play starts at zero');
  await wait(() => browser().webContents.executeJavaScript('document.querySelectorAll(".card").length === 2'), 'real file cards');
  await browser().webContents.executeJavaScript('document.querySelectorAll(".card")[0].click()');
  assert.equal(player.state.fileId, first.id);
  pass('Selecting a different card leaves current playback unchanged');
  await player.seek(player.state.duration - 0.2); await wait(() => player.state.status === 'ended', 'EOF hold');
  assert.equal(player.pid, ownedPid); assert.equal(player.state.connected, true);
  pass('EOF is reported while the same player stays open without advancing');
  await player.play(second, 'start'); await wait(() => player.state.position > 0.2, 'play after EOF');
  pass('The next explicit play starts normally after EOF hold');
  await new Promise(resolve => setTimeout(resolve, 250));
  await fs.writeFile(path.join(pictures, 'p0-playing.png'), (await browser().webContents.capturePage()).toPNG());
  const damaged = path.join(dataDir, '损坏样本.mkv'); await fs.writeFile(damaged, 'not a video');
  await assert.rejects(player.play(await store.add(damaged), 'start'), /解码|加载|读取/);
  assert.equal(player.state.status, 'error');
  await player.play(first, 'start'); assert.equal(player.state.status, 'playing');
  pass('A damaged file reports failure and a subsequent valid play recovers');
  const independent = spawn(path.join(root, '.tools/mpv/mpv.exe'), ['--no-config', '--idle=yes', '--vo=null', '--ao=null', '--terminal=no'], { windowsHide: true, stdio: 'ignore' });
  try {
    await new Promise(resolve => setTimeout(resolve, 200));
    await player.shutdown();
    assert.equal(independent.exitCode, null); assert.equal(player.pid, undefined);
    pass('App shutdown closes its own mpv and preserves an unrelated mpv instance');
  } finally { independent.kill(); }
  await store.flush();
  await fs.writeFile(path.join(root, 'docs/p0-smoke-results.json'), JSON.stringify({
    testedAt: new Date().toISOString(), mode: 'Electron + real mpv IPC, synthetic AVI, null video/audio outputs',
    node: process.versions.node, electron: process.versions.electron, mpvBuild: '2026-10-11-88eb9f2e73', passed,
    stillManual: ['Actual mpv window size and focus', 'System tray interaction', 'Real-world codecs and audio', 'DPI/multiple monitors'],
  }, null, 2));
}
