/**
 * A ZIP archive of files as they are, without compression: the pictures of
 * a story are JPEGs, which deflate would not make smaller, and storing them
 * takes a table of checksums and three kinds of header.
 */

/** A file of an archive: its name, in ASCII, and its bytes */
export interface ZipEntry {
  name: string;
  bytes: Uint8Array<ArrayBuffer>;
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

/** The CRC-32 of `bytes`, as ZIP and PNG use it */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * The date every entry carries: 1 January 1980, the first a ZIP can name.
 * When the pictures were made is nobody's business.
 */
const DOS_DATE = 0x0021;

/** The header of an entry: the one before its bytes, or the directory's */
function header(entry: ZipEntry, crc: number, offset?: number): Uint8Array {
  const central = offset !== undefined;
  const bytes = new Uint8Array((central ? 46 : 30) + entry.name.length);
  const view = new DataView(bytes.buffer);
  let at = 0;
  const u16 = (value: number): void => {
    view.setUint16(at, value, true);
    at += 2;
  };
  const u32 = (value: number): void => {
    view.setUint32(at, value, true);
    at += 4;
  };
  u32(central ? 0x02014b50 : 0x04034b50);
  // Made by and needed: version 2.0
  if (central) u16(20);
  u16(20);
  // No flags, stored, no time
  u16(0);
  u16(0);
  u16(0);
  u16(DOS_DATE);
  u32(crc);
  u32(entry.bytes.length);
  u32(entry.bytes.length);
  u16(entry.name.length);
  u16(0);
  if (central) {
    // No comment, first disk, no attributes
    u16(0);
    u16(0);
    u16(0);
    u32(0);
    u32(offset);
  }
  for (const char of entry.name) bytes[at++] = char.charCodeAt(0);
  return bytes;
}

/** An archive of `entries`, each stored as it is */
export function zip(entries: readonly ZipEntry[]): Blob {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const directory: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  for (const entry of entries) {
    const crc = crc32(entry.bytes);
    const local = header(entry, crc) as Uint8Array<ArrayBuffer>;
    directory.push(header(entry, crc, offset) as Uint8Array<ArrayBuffer>);
    parts.push(local, entry.bytes);
    offset += local.length + entry.bytes.length;
  }
  const size = directory.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const view = new DataView(end.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, entries.length, true);
  view.setUint16(10, entries.length, true);
  view.setUint32(12, size, true);
  view.setUint32(16, offset, true);
  return new Blob([...parts, ...directory, end], { type: "application/zip" });
}
