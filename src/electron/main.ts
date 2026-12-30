import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, protocol, screen, Tray, shell, type IpcMainInvokeEvent } from 'electron';
import { promises as fs, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AppSnapshot, Reply, PlayMode,FileOperationPlan,LibrarySnapshot } from '../shared/types';
import { Player } from './player';
import { StateStore, VIDEO_EXTENSIONS } from './state-store';
import { Library } from './library';
import { PlaybackController } from './playback-controller';
import { cacheResponse } from './cache-response';

const p1Smoke = process.argv.includes('--p1-smoke');
const p2Smoke = process.argv.includes('--p2-smoke');
const p4Smoke = process.argv.includes('--p4-smoke');
const p5Smoke = process.argv.includes('--p5-smoke');
const p3GpuSmoke = process.argv.includes('--p3-gpu-smoke');
const p3Smoke = process.argv.includes('--p3-smoke') || p3GpuSmoke;
const smoke = process.argv.includes('--smoke-test') || p1Smoke || p2Smoke || p3Smoke || p4Smoke || p5Smoke;
const startupSmoke = process.argv.includes('--startup-smoke');
if (smoke && !p3GpuSmoke) app.disableHardwareAcceleration();
const root = app.getAppPath();
const peerIndex = process.argv.indexOf('--p0-peer');
const peerData = peerIndex >= 0 ? path.resolve(process.argv[peerIndex + 1] ?? '') : null;
if (peerData && !peerData.startsWith(path.join(root, '.p0-smoke') + path.sep)) throw new Error('Invalid smoke peer directory');
const dataDir = peerData ?? path.join(root, p5Smoke?`.p5-smoke/run-${Date.now()}`:p4Smoke?`.p4-smoke/run-${Date.now()}`:p3Smoke ? `.p3-smoke/run-${Date.now()}` : p2Smoke ? `.p2-smoke/run-${Date.now()}` : p1Smoke ? `.p1-smoke/run-${Date.now()}` : smoke || startupSmoke ? `.p0-smoke/run-${Date.now()}` : '.p0-data');
app.setName('MyPlayer');
mkdirSync(dataDir, { recursive: true });
app.setPath('userData', dataDir);
protocol.registerSchemesAsPrivileged([{ scheme: 'myplayer', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
const ownsLock = app.requestSingleInstanceLock();
let window: BrowserWindow | null = null;
let tray: Tray | undefined;
let store: StateStore;
let library: Library;
let player: Player;
let playback: PlaybackController;
let mpvPath: string | null = null;
let quitting = false;
let quittingComplete = false;
let progressTimer: NodeJS.Timeout | undefined;
let updateTimer: NodeJS.Timeout | undefined;
const executeFile = promisify(execFile);
const organizationSmokeChoices:string[]=[];
const filePlans=new Map<string,FileOperationPlan>();
let fileConfirming=false;
function playGuard(){if(fileConfirming||library.state.operations.some(operation=>operation.status==='running'))throw new Error('文件操作期间请等待完成再播放');}
const log = (message: unknown) => {
  const text = message instanceof Error ? message.stack ?? message.message : String(message);
  console.log(`[MyPlayer] ${text}`);
  void fs.mkdir(dataDir, { recursive: true }).then(() => fs.appendFile(path.join(dataDir, 'app.log'), `${new Date().toISOString()} ${text}\n`)).catch(() => undefined);
};
function icon(): Electron.NativeImage {
  const pixels = Buffer.alloc(32 * 32 * 4);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    const i = (y * 32 + x) * 4;
    const inside = x >= 3 && x < 29 && y >= 3 && y < 29;
    const play = x >= 12 && x <= 22 && Math.abs(y - 15.5) <= (22 - x) * 0.65;
    pixels[i] = play ? 22 : 197; pixels[i + 1] = play ? 30 : 211; pixels[i + 2] = play ? 15 : 81; pixels[i + 3] = inside ? 255 : 0;
  }
  return nativeImage.createFromBitmap(pixels, { width: 32, height: 32 });
}
const snapshot = (): AppSnapshot => ({ files: library.files, player: { ...player.state }, mpvPath,
  library: { sources: library.state.sources, media: library.state.media, queue: library.state.queue, sessions: library.state.sessions,cache:library.state.cache,tags:library.state.tags,monitoring:library.state.monitoring,operations:library.state.operations } });
function broadcast(): void {
  if (updateTimer || quitting) return;
  updateTimer = setTimeout(() => {
    updateTimer = undefined;
    if (window && !window.isDestroyed()) window.webContents.send('app:changed', snapshot());
  }, 120);
}
async function showBrowser(): Promise<void> {
  if (smoke) log('smoke: showBrowser entry');
  if (quitting) return;
  if (window && !window.isDestroyed()) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); return; }
  const saved = store.bounds;
  const visible = saved && screen.getAllDisplays().some(display => {
    const area = display.workArea;
    return saved.x < area.x + area.width - 80 && saved.y < area.y + area.height - 80
      && saved.x + saved.width > area.x + 80 && saved.y + saved.height > area.y + 80;
  });
  window = new BrowserWindow({ width: saved?.width ?? 1280, height: saved?.height ?? 850,
    ...(visible ? { x: saved.x, y: saved.y } : {}), minWidth: 920, minHeight: 650,
    title: 'MyPlayer', backgroundColor: '#0c1016', icon: icon(), show: false, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true,
      offscreen: smoke, backgroundThrottling: !smoke },
  });
  if (smoke) log('smoke: BrowserWindow constructed');
  const browser = window;
  browser.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  browser.webContents.on('will-navigate', event => event.preventDefault());
  browser.webContents.on('render-process-gone', (_event, details) => log(`renderer ${details.reason}`));
  browser.webContents.on('did-start-loading',()=>{void library.cancelPreviews().catch(log);void library.call('relocation:cancel-all').catch(log);filePlans.clear();void library.call('file:clear-plans').catch(log);});
  browser.webContents.on('console-message', details => log(`renderer: ${details.message}`));
  browser.once('ready-to-show', () => { if (!smoke) browser.show(); });
  browser.on('close', () => { void library.cancelPreviews().catch(log);void library.call('relocation:cancel-all').catch(log);filePlans.clear();void library.call('file:clear-plans').catch(log); if (!browser.isMinimized()) void store.setBounds(browser.getNormalBounds()).catch(log); });
  browser.on('closed', () => { if (window === browser) window = null; if (!player.pid && !quitting && !smoke) void quit(); });
  await browser.loadURL('myplayer://ui/index.html');
  // First-paint notification may be delayed when launched by a hidden helper.
  if (!smoke && !browser.isDestroyed()) { browser.show(); browser.focus(); }
  if (smoke) log('smoke: renderer loaded');
}
async function showPlayer(): Promise<void> {
  await player.show();
  const pid = player.pid;
  if (pid && !smoke) {
    await executeFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass',
      '-File', path.join(root, 'resources/show-player.ps1'), '-OwnedProcessId', String(pid)], { windowsHide: true, timeout: 8000 });
  }
}
async function quit(): Promise<void> {
  if (quitting) return;
  quitting = true; if (progressTimer) clearInterval(progressTimer);
  if (updateTimer) clearTimeout(updateTimer);
  try { await player?.shutdown(); await library?.close(); await store?.flush(); }
  catch (error) { log(error); }
  finally { quittingComplete = true; tray?.destroy(); if (smoke || startupSmoke) app.exit(Number(process.exitCode ?? 0)); else app.quit(); }
}
function trusted(event: IpcMainInvokeEvent): void {
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame
    || event.senderFrame.url !== 'myplayer://ui/index.html') throw new Error('拒绝未知窗口的请求');
}
function handle<T>(channel: string, action: (...args: any[]) => Promise<T> | T): void {
  ipcMain.handle(channel, async (event: IpcMainInvokeEvent, ...args: unknown[]): Promise<Reply<T>> => {
    try { trusted(event); return { ok: true, value: await action(...args) }; }
    catch (error) { const message = error instanceof Error ? error.message : String(error); log(`${channel}: ${message}`); return { ok: false, error: message }; }
  });
}
async function detectMpv(): Promise<string | null> {
  const candidates = [store.mpvPath, path.join(root, '.tools/mpv/mpv.exe'),
    ...(process.env.PATH ?? '').split(path.delimiter).map(directory => path.join(directory, 'mpv.exe'))];
  for (const candidate of candidates) if (candidate && existsSync(candidate)) return candidate;
  return null;
}
function setupIpc(): void {
  handle('app:snapshot', snapshot);
  const ids=(values:unknown):string[]=>{if(!Array.isArray(values)||!values.length||values.length>2000||values.some(value=>typeof value!=='string'||!/^[a-zA-Z0-9-]{1,100}$/.test(value)))throw new Error('无效视频选择');return values;};
  const validId=(value:unknown):string=>{if(typeof value!=='string'||!/^[a-zA-Z0-9-]{1,100}$/.test(value))throw new Error('无效记录');return value;};
  handle('file:prepare',async(kind:unknown,values:unknown,name:unknown)=>{
    if(kind!=='rename'&&kind!=='move'&&kind!=='trash'&&kind!=='exclude')throw new Error('无效原文件操作');const selected=ids(values);
    if(name!==undefined&&(typeof name!=='string'||name.length>255))throw new Error('无效文件名');let destination:string|undefined;
    if(kind==='move'){const result=p5Smoke&&organizationSmokeChoices.length?{canceled:false,filePaths:[organizationSmokeChoices.shift()!]}:await dialog.showOpenDialog(window!,{title:'选择这些视频的目标文件夹',properties:['openDirectory']});
      if(result.canceled||!result.filePaths.length)return null;destination=result.filePaths[0];}
    const plan=await library.call<FileOperationPlan>('file:prepare',kind,selected,name,destination);
    if(player.state.fileId&&selected.includes(player.state.fileId)&&player.state.connected)plan.playing=player.state.fileId;
    if(filePlans.size>=16)filePlans.delete(filePlans.keys().next().value!);filePlans.set(plan.token,plan);return plan;
  });
  handle('file:confirm',async(token:unknown,stop:unknown,addSource:unknown)=>{
    if(typeof stop!=='boolean'||typeof addSource!=='boolean')throw new Error('无效操作确认');const key=validId(token),plan=filePlans.get(key);if(!plan)throw new Error('预览已取消，请重新选择');
    if(fileConfirming)throw new Error('文件操作正在准备');fileConfirming=true;
    try{
      const opened=player.state.connected&&player.state.fileId&&plan.items.some(item=>item.id===player.state.fileId);
      if(opened){if(!stop)throw new Error('播放器仍打开所选视频，需要确认停止后再操作');await playback.stop();await library.call('playing',null);}
      if(plan.items.some(item=>item.problem))throw new Error('请先解决预览中的冲突');
      const id=await library.call<string>('file:start',key,addSource);filePlans.delete(key);return id;
    }finally{fileConfirming=false;}
  });
  handle('file:discard',(token:unknown)=>{const key=validId(token);filePlans.delete(key);return library.call('file:discard',key);});
  handle('file:cancel-preparation',()=>{filePlans.clear();return library.call('file:clear-plans');});
  handle('file:cancel',(id:unknown)=>library.call('file:cancel',validId(id)));
  handle('file:recover',async(id:unknown,finish:unknown)=>{
    if(typeof finish!=='boolean')throw new Error('无效恢复操作');const key=validId(id),operation=library.state.operations.find(item=>item.id===key);if(!operation)throw new Error('操作不存在');
    if(player.state.connected&&operation.items.some(item=>item.videoId===player.state.fileId))throw new Error('请先停止所选视频的播放，再核对或继续移动');
    return library.call('file:recover',key,finish);
  });
  handle('file:abandon',(id:unknown)=>library.call('file:abandon',validId(id)));
  handle('file:restore',(id:unknown)=>library.call('file:restore',validId(id)));
  handle('file:reveal',async(id:unknown)=>{const file=await library.call<string>('file:reveal',validId(id));shell.showItemInFolder(file);});
  handle('organization:set',(values:unknown,field:unknown,value:unknown)=>{
    if((field!=='favorite'&&field!=='candidate')||typeof value!=='boolean')throw new Error('无效分类操作');return library.organize(ids(values),field,value);
  });
  handle('organization:tag',(values:unknown,name:unknown,add:unknown)=>{
    if(typeof name!=='string'||name.length>80||typeof add!=='boolean')throw new Error('无效标签操作');return library.tagVideos(ids(values),name,add);
  });
  handle('source:monitor',(enabled:unknown)=>{if(typeof enabled!=='boolean')throw new Error('无效同步设置');return library.monitorSources(enabled);});
  handle('relocation:choose',async(kind:unknown,value:unknown)=>{
    if(kind!=='source'&&kind!=='file')throw new Error('无效重新定位类型');const id=validId(value);
    if(kind==='source'){if(!library.state.sources.some(source=>source.id===id))throw new Error('来源不存在');}else library.find(id);
    const result=p4Smoke&&organizationSmokeChoices.length?{canceled:false,filePaths:[organizationSmokeChoices.shift()!]}:await dialog.showOpenDialog(window!,{title:kind==='source'?'选择原来源现在所在的文件夹':'选择该视频现在所在的文件',properties:kind==='source'?['openDirectory']:['openFile'],
      ...(kind==='file'?{filters:[{name:'视频文件',extensions:VIDEO_EXTENSIONS}]}:{})});
    if(result.canceled||!result.filePaths.length)return null;return library.prepareRelocation(kind,id,result.filePaths[0]);
  });
  handle('relocation:confirm',(token:unknown)=>library.confirmRelocation(validId(token)));
  handle('relocation:cancel',(token:unknown)=>library.cancelRelocation(validId(token)));
  handle('sources:add', async () => {
    const result = await dialog.showOpenDialog(window!, { title: '添加视频来源文件夹', properties: ['openDirectory','multiSelections'] });
    if (result.canceled) return [];
    const ids: string[] = [];
    for (const directory of result.filePaths) ids.push(await library.addSource(directory));
    broadcast(); return library.state.sources.filter(source => ids.includes(source.id));
  });
  handle('sources:refresh', (id: unknown) => {
    if (id !== undefined && (typeof id !== 'string' || id.length > 100)) throw new Error('无效来源');
    return library.refresh(id as string | undefined);
  });
  handle('sources:cancel', (id: unknown) => {
    if (typeof id !== 'string' || id.length > 100) throw new Error('无效来源'); return library.cancel(id);
  });
  handle('media:pause', (value: unknown) => { if (typeof value !== 'boolean') throw new Error('无效设置'); return library.pauseMedia(value); });
  handle('media:retry', (id: unknown) => { if (typeof id !== 'string' || id.length > 100) throw new Error('无效视频'); return library.retryMedia(id); });
  handle('files:open', async () => {
    const result = await dialog.showOpenDialog(window!, { title: '选择本地视频', properties: ['openFile', 'multiSelections'],
      filters: [{ name: '视频文件', extensions: VIDEO_EXTENSIONS }] });
    if (result.canceled) return [];
    const files = [];
    for (const file of result.filePaths) files.push(await library.add(file));
    broadcast(); return files;
  });
  handle('mpv:choose', async () => {
    if (player.pid) throw new Error('请先关闭播放窗口，再切换播放器程序');
    const result = await dialog.showOpenDialog(window!, { title: '选择 mpv.exe', properties: ['openFile'], filters: [{ name: 'mpv.exe', extensions: ['exe'] }] });
    if (result.canceled) return mpvPath;
    const candidate = result.filePaths[0];
    if (path.basename(candidate).toLowerCase() !== 'mpv.exe') throw new Error('请选择 mpv.exe');
    mpvPath = candidate; await store.setMpv(candidate); broadcast(); return mpvPath;
  });
  handle('player:play', async (id: unknown, mode: unknown) => {
    playGuard();
    if (typeof id !== 'string' || id.length > 100 || (mode !== 'start' && mode !== 'resume')) throw new Error('无效的播放请求');
    const played = await playback.play(id, mode as PlayMode); broadcast(); return played;
  });
  const validRevision=(revision:unknown):number=>{if(typeof revision!=='number'||!Number.isSafeInteger(revision)||revision<1)throw new Error('无效修订号');return revision;};
  handle('preview:manifest',(id:unknown,revision:unknown,token:unknown,generate:unknown)=>{
    if(typeof generate!=='boolean')throw new Error('无效预览请求');return library.preview(validId(id),validRevision(revision),validId(token),generate);
  });
  handle('preview:clip',(id:unknown,revision:unknown,time:unknown,token:unknown)=>{
    if(typeof time!=='number'||!Number.isFinite(time)||time<0||time>1e9)throw new Error('无效预览时间');return library.previewClip(validId(id),validRevision(revision),time,validId(token));
  });
  handle('preview:cancel',(token:unknown)=>library.cancelPreview(validId(token)));
  handle('preview:cover',(id:unknown)=>library.chooseCover(validId(id)));
  handle('preview:reset-cover',(id:unknown)=>library.resetCover(validId(id)));
  handle('cache:limits',(images:unknown,clips:unknown)=>{
    if(typeof images!=='number'||typeof clips!=='number')throw new Error('无效缓存预算');return library.cacheLimits(images,clips);
  });
  handle('cache:clear',(includeCovers:unknown)=>{if(typeof includeCovers!=='boolean')throw new Error('无效清理请求');return library.clearCache(includeCovers);});
  handle('queue:add', (id: unknown, placement: unknown) => {
    if (placement !== 'end' && placement !== 'next') throw new Error('无效队列位置'); return library.addQueue(validId(id),placement);
  });
  handle('queue:remove', (id: unknown) => library.removeQueue(validId(id)));
  handle('queue:next', (id: unknown) => library.setQueueNext(validId(id)));
  handle('queue:clear', () => library.clearQueue());
  handle('queue:reorder', (ids: unknown, revision: unknown) => {
    if (!Array.isArray(ids) || ids.length > 100000 || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) throw new Error('无效队列顺序');
    return library.reorderQueue(ids.map(validId),revision);
  });
  handle('queue:play', (id: unknown, mode: unknown) => {
    playGuard();
    if (mode !== 'start' && mode !== 'resume') throw new Error('无效播放方式'); return playback.playQueue(validId(id),mode);
  });
  handle('queue:play-next', () => {playGuard();return playback.playNext();});
  handle('player:stop', () => playback.stop());
  handle('player:pause', () => player.pause());
  handle('player:seek', (seconds: unknown) => player.seek(typeof seconds === 'number' ? seconds : NaN));
  handle('player:volume', (volume: unknown) => player.setVolume(typeof volume === 'number' ? volume : NaN));
  handle('player:ontop', (value: unknown) => { if (typeof value !== 'boolean') throw new Error('无效设置'); return player.setOntop(value); });
  handle('player:show', showPlayer);
  handle('browser:close', () => { setImmediate(() => window?.close()); });
  handle('app:quit', () => { setImmediate(() => { void quit(); }); });
}
async function initialize(): Promise<void> {
  if (smoke) log('smoke: initialize');
  store = new StateStore(path.join(dataDir, 'p0-state.json')); await store.load();
  library = new Library(dataDir,root,store.files,{ autoScan: !smoke, mediaEnabled: !smoke || p1Smoke || p2Smoke || p3Smoke || p4Smoke || p5Smoke });
  library.trashHandler=async file=>{
    const state=await library.call<LibrarySnapshot>('snapshot');if(!state.operations.some(operation=>operation.status==='running'&&operation.kind==='trash'&&operation.items.some(item=>item.from===file&&item.stage==='recycling')))throw new Error('回收请求未关联已确认的操作');
    await shell.trashItem(path.resolve(file));
  };
  library.on('changed',broadcast); library.on('diagnostic',log); await library.ready();
  if (smoke) log('smoke: store loaded');
  mpvPath = await detectMpv();
  const playerConfig = path.join(dataDir, 'mpv'); await fs.mkdir(playerConfig, { recursive: true });
  player = new Player(() => mpvPath, (file, position, duration, outcome) => library.progress(file, position, duration, outcome), smoke,
    playerConfig, path.join(root, 'resources/mpv-input.conf'), event => library.recordPlayback(event));
  playback = new PlaybackController(library,player);
  player.on('changed', () => { library.setPlaying(player.state.connected && ['playing','paused','ended'].includes(player.state.status) ? player.state.fileId : null); broadcast(); });
  player.on('diagnostic', log);
  player.on('exited', () => { if (!window && !quitting && !smoke) void quit(); });
  progressTimer = setInterval(() => { void player.saveProgress().then(broadcast).catch(log); }, 5000);
  const renderer = path.join(root, 'dist/renderer');
  protocol.handle('myplayer', async request => {
    const url = new URL(request.url);
    if(url.host==='asset') {
      const match=/^\/([a-zA-Z0-9-]{1,100})$/.exec(url.pathname);
      const asset=match?await library.assetFile(match[1]):null;
      return asset?cacheResponse(request,asset.path,asset.mime):new Response(null,{status:404});
    }
    if (url.host === 'cover') {
      const match = /^\/([a-zA-Z0-9-]{1,100})\/([1-9][0-9]*)$/.exec(url.pathname);
      const file = match ? library.coverFile(match[1],Number(match[2])) : null;
      if (!file) return new Response('Not found', { status: 404 });
      library.touchCover(match![1],Number(match![2]));return cacheResponse(request,file,'image/jpeg');
    }
    if (url.host !== 'ui') return new Response('Forbidden', { status: 403 });
    let requested: string;
    try { requested = decodeURIComponent(url.pathname); } catch { return new Response('Invalid URL', { status: 400 }); }
    const asset = path.resolve(renderer, '.' + requested);
    const relative = path.relative(renderer, asset);
    if (relative.startsWith('..') || path.isAbsolute(relative)) return new Response('Forbidden', { status: 403 });
    try { return await net.fetch(pathToFileURL(asset).href); }
    catch { return new Response('Not found', { status: 404 }); }
  });
  if (smoke) log('smoke: protocol registered');
  setupIpc(); Menu.setApplicationMenu(null);
  if (!smoke) {
    tray = new Tray(icon()); tray.setToolTip('MyPlayer');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '打开视频库', click: () => { void showBrowser().catch(log); } },
      { label: '显示播放器', click: () => { void showPlayer().catch(log); } },
      { type: 'separator' }, { label: '退出整个工具', click: () => { void quit(); } },
    ]));
    tray.on('double-click', () => { void showBrowser().catch(log); });
  }
  await showBrowser();
  if (startupSmoke) {
    try {
      const deadline = Date.now() + 8000;
      let ready = false;
      while (Date.now() < deadline && !ready) {
        ready = await window!.webContents.executeJavaScript('Boolean(document.querySelector("h1"))');
        if (!ready) await new Promise(resolve => setTimeout(resolve, 60));
      }
      if (!ready || !tray || tray.isDestroyed()) throw new Error('Default startup verification failed');
      const nativeWindow = JSON.parse((await executeFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass',
        '-File', path.join(root, 'resources/inspect-player.ps1'), '-OwnedProcessId', String(process.pid)], { windowsHide: true, timeout: 8000 })).stdout);
      if (!nativeWindow.visible || nativeWindow.width <= 0 || nativeWindow.height <= 0) throw new Error('Default startup window is not visible');
      console.log('[PASS] Default GPU/browser mode, visible native window and actual system tray initialize');
      await fs.writeFile(path.join(root, 'docs/p0-startup-results.json'), JSON.stringify({ testedAt: new Date().toISOString(),
        actualTray: true, offscreen: false, softwareRenderingForced: false, rendererReady: true, nativeWindow }, null, 2));
    } catch (error) { log(error); process.exitCode = 1; }
    await quit(); return;
  }
  if (smoke) {
    try {
      if(p5Smoke){const {runFileOperationSmoke}=await import('./file-operation-smoke.js');await runFileOperationSmoke({root,dataDir,library,player,playback,browser:()=>window!,chooseTarget:target=>organizationSmokeChoices.push(target)});}
      else if(p4Smoke){const {runOrganizationSmoke}=await import('./organization-smoke.js');await runOrganizationSmoke({root,dataDir,library,player,playback,browser:()=>window!,chooseTarget:target=>organizationSmokeChoices.push(target)});}
      else if (p3Smoke) { const { runPreviewSmoke } = await import('./preview-smoke.js'); await runPreviewSmoke({ root,dataDir,library,player,playback,browser: () => window!,softwareRenderingForced: !p3GpuSmoke }); }
      else if (p2Smoke) { const { runQueueSmoke } = await import('./queue-smoke.js'); await runQueueSmoke({ root,dataDir,library,player,playback,browser: () => window!,showBrowser }); }
      else if (p1Smoke) { const { runLibrarySmoke } = await import('./library-smoke.js'); await runLibrarySmoke({ root,dataDir,library,player,browser: () => window! }); }
      else { const { runSmoke } = await import('./smoke.js'); await runSmoke({ root, dataDir, store: library, player, browser: () => window!, showBrowser }); }
    }
    catch (error) { log(error); process.exitCode = 1; }
    await quit();
  }
}
if (!ownsLock) app.quit();
else {
  app.on('second-instance', () => { if (store) void showBrowser().catch(log); });
  app.on('window-all-closed', () => { /* An owned mpv keeps the controller alive. */ });
  app.on('before-quit', event => { if (!quittingComplete) { event.preventDefault(); void quit(); } });
  app.whenReady().then(initialize).catch(error => { log(error); dialog.showErrorBox('MyPlayer 启动失败', String(error)); app.exit(1); });
}
