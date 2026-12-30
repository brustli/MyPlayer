import { promises as fs, type BigIntStats } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

export const pathKey = (value: string): string => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
export const inside = (root: string, file: string): boolean => {
  const relative = path.relative(root, file);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
};
export interface FileInfo {
  path: string; key: string; name: string; size: number; modifiedMs: number;
  identity: string | null; fingerprint: string; volume: string;
}
const sameStat = (a: BigIntStats, b: BigIntStats): boolean => a.dev === b.dev && a.ino === b.ino
  && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

// File identity is a matching hint, never proof that two copies should merge.
// At most 192 KiB is read; this is not a full integrity hash.
export async function inspectFile(file: string): Promise<FileInfo> {
  const canonical = await fs.realpath(file);
  const handle = await fs.open(canonical, 'r');
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('不是可读取的视频文件');
    const size = Number(before.size), hash = createHash('sha256');
    hash.update(String(size));
    const positions = [...new Set([0, Math.max(0, Math.floor(size / 2) - 32768), Math.max(0, size - 65536)])];
    for (const position of positions) {
      const buffer = Buffer.alloc(Math.min(65536, size - position));
      let read = 0;
      while (read < buffer.length) {
        const result = await handle.read(buffer, read, buffer.length - read, position + read);
        if (!result.bytesRead) throw new Error('文件仍在写入或读取不完整，请稍后刷新');
        read += result.bytesRead;
      }
      hash.update(String(position)); hash.update(buffer);
    }
    const after = await handle.stat({ bigint: true });
    const current = await fs.stat(canonical, { bigint: true });
    if (!sameStat(before, after) || !sameStat(after, current)) throw new Error('文件在读取期间变化，请稍后刷新');
    return { path: canonical, key: pathKey(canonical), name: path.basename(canonical), size,
      modifiedMs: Number(before.mtimeNs) / 1e6, volume: before.dev.toString(),
      identity: before.ino === 0n ? null : `${before.dev}:${before.ino}:${before.birthtimeNs}`,
      fingerprint: hash.digest('hex') };
  } finally { await handle.close(); }
}
