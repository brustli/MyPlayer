// Compatible with the existing Node 16. No global installs or PATH changes.
const https = require('node:https');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const tools = path.join(root, '.tools');
const manifest = require('../tools-manifest.json');
function response(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 8) return reject(new Error('Too many download redirects'));
    const request = https.get(url, { headers: { 'User-Agent': 'MyPlayer-P0-Setup', 'Accept': 'application/octet-stream' } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume(); response(new URL(res.headers.location, url).href, redirects + 1).then(resolve, reject);
      } else if (res.statusCode === 200) resolve(res);
      else { res.resume(); reject(new Error(`HTTP ${res.statusCode}: ${url}`)); }
    });
    request.setTimeout(60000, () => request.destroy(new Error('Download timeout')));
    request.on('error', reject);
  });
}
async function hashFile(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
async function download(url, target, expected) {
  if (fs.existsSync(target) && await hashFile(target) === expected) {
    console.log(`Reusing ${path.basename(target)} (SHA256 checked)`); return;
  }
  console.log(`Downloading ${path.basename(target)}...`);
  const res = await response(url);
  let lastMessage = Date.now(), downloaded = 0;
  res.on('data', chunk => {
    downloaded += chunk.length;
    if (Date.now() - lastMessage > 5000) {
      console.log(`  ${(downloaded / 1048576).toFixed(1)} MiB received`); lastMessage = Date.now();
    }
  });
  const partial = target + '.part';
  await pipeline(res, fs.createWriteStream(partial));
  if (await hashFile(partial) !== expected) throw new Error(`SHA256 mismatch: ${partial}`);
  await fsp.rename(partial, target);
  console.log('  SHA256 verified');
}
function run(exe, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { cwd: root, stdio: 'inherit', windowsHide: true });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolve() : reject(new Error(`${path.basename(exe)} exited ${code}`)));
  });
}
async function main() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('P0 setup targets Windows x64.');
  await fsp.mkdir(tools, { recursive: true });
  const node = path.join(tools, 'node/node.exe');
  const nodeStamp = path.join(tools, 'node/.myplayer-version');
  if (!fs.existsSync(node) || !fs.existsSync(nodeStamp) || fs.readFileSync(nodeStamp, 'utf8') !== manifest.node.version) {
    const archive = path.join(tools, 'node.zip');
    await download(manifest.node.url, archive, manifest.node.sha256);
    const extraction = path.join(tools, 'node-unpack');
    await fsp.mkdir(extraction, { recursive: true });
    await run('tar.exe', ['-xf', archive, '-C', extraction]);
    await fsp.mkdir(path.dirname(node), { recursive: true });
    await fsp.cp(path.join(extraction, manifest.node.folder), path.dirname(node), { recursive: true });
    await fsp.writeFile(nodeStamp, manifest.node.version);
  }
  const mpvDir = path.join(tools, 'mpv');
  const mpvStamp = path.join(mpvDir, '.myplayer-version');
  if (!process.argv.includes('--dependencies-only') && (!fs.existsSync(path.join(mpvDir, 'mpv.exe')) || !fs.existsSync(mpvStamp) || fs.readFileSync(mpvStamp, 'utf8') !== manifest.mpv.version)) {
    const archive = path.join(tools, 'mpv.7z');
    try { await download(manifest.mpv.assetApiUrl, archive, manifest.mpv.sha256); }
    catch (error) { console.log(`Asset API download failed: ${error.message}. Retrying release URL.`); await download(manifest.mpv.url, archive, manifest.mpv.sha256); }
    await fsp.mkdir(mpvDir, { recursive: true });
    await run('tar.exe', ['-xf', archive, '-C', mpvDir]);
    if (!fs.existsSync(path.join(mpvDir, 'mpv.exe'))) throw new Error('Unexpected mpv archive layout.');
    await fsp.writeFile(mpvStamp, manifest.mpv.version);
  }
  const mediaDir = path.join(tools, 'ffmpeg');
  const mediaStamp = path.join(mediaDir, '.myplayer-version');
  if (!process.argv.includes('--dependencies-only') && (!fs.existsSync(path.join(mediaDir, 'bin/ffmpeg.exe'))
    || !fs.existsSync(path.join(mediaDir, 'bin/ffprobe.exe')) || !fs.existsSync(mediaStamp)
    || fs.readFileSync(mediaStamp, 'utf8') !== manifest.ffmpeg.version)) {
    const archive = path.join(tools, 'ffmpeg.7z');
    await download(manifest.ffmpeg.url, archive, manifest.ffmpeg.sha256);
    const extraction = path.join(tools, 'ffmpeg-unpack');
    await fsp.mkdir(extraction, { recursive: true });
    await run('tar.exe', ['-xf', archive, '-C', extraction]);
    await fsp.mkdir(mediaDir, { recursive: true });
    await fsp.cp(path.join(extraction, manifest.ffmpeg.folder), mediaDir, { recursive: true });
    if (!fs.existsSync(path.join(mediaDir, 'bin/ffprobe.exe'))) throw new Error('Unexpected FFmpeg archive layout.');
    await fsp.writeFile(mediaStamp, manifest.ffmpeg.version);
  }
  const lock = path.join(root, 'package-lock.json');
  const digest = () => crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'package.json')))
    .update(fs.existsSync(lock) ? fs.readFileSync(lock) : '').digest('hex');
  const stamp = path.join(root, 'node_modules/.myplayer-lock');
  if (!fs.existsSync(stamp) || fs.readFileSync(stamp, 'utf8') !== digest() || !fs.existsSync(path.join(root, 'node_modules/electron/package.json'))) {
    const previousPath = process.env.PATH;
    process.env.PATH = path.dirname(node) + path.delimiter + previousPath;
    process.env.electron_config_cache = path.join(tools, 'electron-cache');
    const previousSkip = process.env.ELECTRON_SKIP_BINARY_DOWNLOAD;
    process.env.ELECTRON_SKIP_BINARY_DOWNLOAD = '1';
    try {
      await run(node, [path.join(tools, 'node/node_modules/npm/bin/npm-cli.js'), fs.existsSync(lock) ? 'ci' : 'install',
        '--registry=https://registry.npmjs.org', `--cache=${path.join(tools, 'npm-cache')}`,
        '--no-fund', '--no-audit', '--foreground-scripts', '--fetch-retries=1', '--fetch-timeout=30000']);
      await fsp.writeFile(stamp, digest());
    } finally {
      process.env.PATH = previousPath;
      if (previousSkip === undefined) delete process.env.ELECTRON_SKIP_BINARY_DOWNLOAD;
      else process.env.ELECTRON_SKIP_BINARY_DOWNLOAD = previousSkip;
    }
  }
  const electronDir = path.join(root, 'node_modules/electron/dist');
  if (!fs.existsSync(path.join(electronDir, 'electron.exe'))) {
    const archive = path.join(tools, 'electron.zip');
    // The mirror is only a transport: content must match the official GitHub asset digest.
    try { await download(manifest.electron.mirrorUrl, archive, manifest.electron.sha256); }
    catch (error) { console.log(`Mirror unavailable: ${error.message}. Using official asset API.`); await download(manifest.electron.url, archive, manifest.electron.sha256); }
    await fsp.mkdir(electronDir, { recursive: true });
    await run('tar.exe', ['-xf', archive, '-C', electronDir]);
    await fsp.writeFile(path.join(root, 'node_modules/electron/path.txt'), 'electron.exe');
  }
  console.log(process.argv.includes('--dependencies-only') ? 'Node and application dependencies ready.' : 'MyPlayer environment ready. Start with start.cmd.');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
