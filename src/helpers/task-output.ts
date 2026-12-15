import fs from 'fs';
import path from 'path';
import { inflateRawSync } from 'zlib';

const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export class OutputArchiveError extends Error {
  constructor(message: string) {
    super(`Invalid output ZIP archive: ${message}`);
    this.name = 'OutputArchiveError';
  }
}
function invalid(message: string): never {
  throw new OutputArchiveError(message);
}

/** Read one root-level .out from a directory or ordinary stored/deflated ZIP. Never extracts files. */
export function readSubmittedOutput(
  source: string,
  filename: string
): Buffer | undefined {
  if (!fs.existsSync(source)) return undefined;
  if (fs.statSync(source).isDirectory()) {
    const file = path.join(source, filename);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return undefined;
    if (fs.statSync(file).size > MAX_OUTPUT_BYTES)
      invalid('answer exceeds 64 MiB');
    return fs.readFileSync(file);
  }
  if (fs.statSync(source).size > MAX_OUTPUT_BYTES)
    invalid('archive exceeds 64 MiB');
  const data = fs.readFileSync(source);
  try {
    let end = -1;
    for (let i = data.length - 22; i >= Math.max(0, data.length - 65557); i--) {
      if (
        data.readUInt32LE(i) === 0x06054b50 &&
        i + 22 + data.readUInt16LE(i + 20) === data.length
      ) {
        end = i;
        break;
      }
    }
    if (end < 0) invalid('missing ZIP directory');
    const count = data.readUInt16LE(end + 10);
    const directorySize = data.readUInt32LE(end + 12);
    const directory = data.readUInt32LE(end + 16);
    if (
      data.readUInt16LE(end + 4) ||
      data.readUInt16LE(end + 6) ||
      data.readUInt16LE(end + 8) !== count ||
      count === 65535 ||
      directory + directorySize !== end
    )
      invalid('split/ZIP64 or corrupt directory');
    let cursor = directory;
    const names = new Set<string>();
    let found: Buffer | undefined;
    for (let i = 0; i < count; i++) {
      if (cursor + 46 > end || data.readUInt32LE(cursor) !== 0x02014b50)
        invalid('corrupt directory entry');
      const flags = data.readUInt16LE(cursor + 8),
        method = data.readUInt16LE(cursor + 10);
      const crc = data.readUInt32LE(cursor + 16),
        compressed = data.readUInt32LE(cursor + 20),
        size = data.readUInt32LE(cursor + 24);
      const nameLength = data.readUInt16LE(cursor + 28),
        extra = data.readUInt16LE(cursor + 30),
        comment = data.readUInt16LE(cursor + 32);
      const offset = data.readUInt32LE(cursor + 42);
      const next = cursor + 46 + nameLength + extra + comment;
      if (next > end) invalid('truncated filename');
      const name = data.toString('utf8', cursor + 46, cursor + 46 + nameLength);
      if (!name || /[\\/\0]/.test(name) || name === '.' || name === '..')
        invalid('only root-level filenames are allowed');
      if (names.has(name)) invalid('duplicate output filename');
      names.add(name);
      if (flags & 1 || (method !== 0 && method !== 8))
        invalid('encrypted or unsupported compression');
      if (size > MAX_OUTPUT_BYTES) invalid('answer exceeds 64 MiB');
      if (name === filename) {
        if (offset + 30 > directory || data.readUInt32LE(offset) !== 0x04034b50)
          invalid('corrupt local header');
        const localNameLength = data.readUInt16LE(offset + 26),
          localExtra = data.readUInt16LE(offset + 28);
        const start = offset + 30 + localNameLength + localExtra;
        if (
          start + compressed > directory ||
          data.toString('utf8', offset + 30, offset + 30 + localNameLength) !==
            name ||
          data.readUInt16LE(offset + 8) !== method
        )
          invalid('invalid local file data');
        const bytes = data.subarray(start, start + compressed);
        found =
          method === 8
            ? inflateRawSync(bytes, { maxOutputLength: MAX_OUTPUT_BYTES })
            : Buffer.from(bytes);
        if (found.length !== size || crc32(found) !== crc)
          invalid('size or CRC mismatch');
      }
      cursor = next;
    }
    if (cursor !== end) invalid('directory size mismatch');
    return found;
  } catch (error) {
    if (error instanceof OutputArchiveError) throw error;
    invalid('corrupt compressed data');
  }
}
