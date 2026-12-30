import { promises as fs } from 'node:fs';

// Small, original uncompressed AVI fixtures. No download, FFmpeg, or user media.
function chunk(name: string, data: Buffer): Buffer {
  const header = Buffer.alloc(8); header.write(name, 0, 'ascii'); header.writeUInt32LE(data.length, 4);
  return Buffer.concat([header, data, ...(data.length % 2 ? [Buffer.alloc(1)] : [])]);
}
function list(type: string, chunks: Buffer[]): Buffer { return chunk('LIST', Buffer.concat([Buffer.from(type), ...chunks])); }
export async function makeSample(file: string, width: number, height: number, seconds = 5): Promise<void> {
  const fps = 10, frames = seconds * fps, stride = Math.ceil(width * 3 / 4) * 4, frameSize = stride * height;
  const header = Buffer.alloc(56);
  header.writeUInt32LE(1000000 / fps, 0); header.writeUInt32LE(frameSize * fps, 4);
  header.writeUInt32LE(0x10, 12); header.writeUInt32LE(frames, 16); header.writeUInt32LE(1, 24);
  header.writeUInt32LE(frameSize, 28); header.writeUInt32LE(width, 32); header.writeUInt32LE(height, 36);
  const stream = Buffer.alloc(56);
  stream.write('vids', 0); stream.write('DIB ', 4); stream.writeUInt32LE(1, 20); stream.writeUInt32LE(fps, 24);
  stream.writeUInt32LE(frames, 32); stream.writeUInt32LE(frameSize, 36); stream.writeUInt32LE(0xffffffff, 40);
  stream.writeInt16LE(width, 52); stream.writeInt16LE(height, 54);
  const bitmap = Buffer.alloc(40);
  bitmap.writeUInt32LE(40, 0); bitmap.writeInt32LE(width, 4); bitmap.writeInt32LE(height, 8);
  bitmap.writeUInt16LE(1, 12); bitmap.writeUInt16LE(24, 14); bitmap.writeUInt32LE(frameSize, 20);
  const movie: Buffer[] = [], index: Buffer[] = [];
  let offset = 4;
  for (let frame = 0; frame < frames; frame++) {
    const pixels = Buffer.alloc(frameSize);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = y * stride + x * 3;
      pixels[i] = 50 + Math.floor(y / height * 80); pixels[i + 1] = 80 + Math.floor(x / width * 80); pixels[i + 2] = 40 + frame * 3;
    }
    const data = chunk('00db', pixels); movie.push(data);
    const entry = Buffer.alloc(16); entry.write('00db', 0); entry.writeUInt32LE(0x10, 4);
    entry.writeUInt32LE(offset, 8); entry.writeUInt32LE(frameSize, 12); index.push(entry); offset += data.length;
  }
  const contents = Buffer.concat([Buffer.from('AVI '), list('hdrl', [chunk('avih', header), list('strl', [chunk('strh', stream), chunk('strf', bitmap)])]),
    list('movi', movie), chunk('idx1', Buffer.concat(index))]);
  await fs.writeFile(file, chunk('RIFF', contents));
}
