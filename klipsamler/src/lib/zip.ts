/**
 * Læser videoer ud af en ZIP-fil direkte i browseren – fx det udtræk Snapchat sender
 * via "Download my data". Intet bibliotek og ingen upload:
 *
 *  - Kun ZIP-filens indholdsfortegnelse (central directory) læses ind i hukommelsen.
 *  - Ukomprimerede filer (metode 0) bliver en Blob-slice af ZIP-filen – helt uden kopiering.
 *  - Komprimerede filer (deflate, metode 8) pakkes ud med browserens indbyggede
 *    DecompressionStream, én fil ad gangen.
 *  - Understøtter ZIP64 (udtræk over 4 GB eller med over 65.535 filer).
 */
import { looksLikeVideo } from './metadata';

export interface ZipEntry {
  /** Fuld sti i ZIP-filen, fx "chat_media/2024-05-12_b~abc.mp4". */
  path: string;
  /** Kun filnavnet. */
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  localHeaderOffset: number;
  /** Ændringstid fra ZIP-filen (lokal tid). */
  modified: number;
  encrypted: boolean;
}

const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

async function view(blob: Blob, start: number, end: number): Promise<DataView> {
  return new DataView(await blob.slice(start, end).arrayBuffer());
}

const u64 = (v: DataView, o: number) => Number(v.getBigUint64(o, true));

function dosToMs(date: number, time: number): number {
  const year = ((date >> 9) & 0x7f) + 1980;
  const month = ((date >> 5) & 0x0f) - 1;
  const day = date & 0x1f;
  const h = (time >> 11) & 0x1f;
  const m = (time >> 5) & 0x3f;
  const s = (time & 0x1f) * 2;
  return new Date(year, month, day || 1, h, m, s).getTime();
}

export function isZip(file: File): boolean {
  return /\.zip$/i.test(file.name) || file.type === 'application/zip' || file.type === 'application/x-zip-compressed';
}

/** Læser indholdsfortegnelsen i en ZIP-fil. */
export async function listZip(zip: Blob): Promise<ZipEntry[]> {
  // End of central directory ligger i de sidste 22 bytes + evt. kommentar (maks 64 KB).
  const tailLen = Math.min(zip.size, 22 + 65535 + 20);
  const tailStart = zip.size - tailLen;
  const tail = await view(zip, tailStart, zip.size);
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Filen er ikke en gyldig ZIP-fil (eller den er ikke hentet færdig).');

  let count = tail.getUint16(eocd + 10, true);
  let cdSize = tail.getUint32(eocd + 12, true);
  let cdOffset = tail.getUint32(eocd + 16, true);

  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const loc = eocd - 20;
    if (loc >= 0 && tail.getUint32(loc, true) === SIG_ZIP64_LOCATOR) {
      const z64Offset = u64(tail, loc + 8);
      const z64 = await view(zip, z64Offset, z64Offset + 56);
      if (z64.getUint32(0, true) !== SIG_ZIP64_EOCD) throw new Error('Ødelagt ZIP64-indholdsfortegnelse.');
      count = u64(z64, 32);
      cdSize = u64(z64, 40);
      cdOffset = u64(z64, 48);
    }
  }

  const cd = await view(zip, cdOffset, cdOffset + cdSize);
  const decoder = new TextDecoder('utf-8');
  const entries: ZipEntry[] = [];
  let p = 0;
  for (let n = 0; n < count && p + 46 <= cd.byteLength; n++) {
    if (cd.getUint32(p, true) !== SIG_CENTRAL) throw new Error('Ødelagt indholdsfortegnelse i ZIP-filen.');
    const flags = cd.getUint16(p + 8, true);
    const method = cd.getUint16(p + 10, true);
    const time = cd.getUint16(p + 12, true);
    const date = cd.getUint16(p + 14, true);
    let compressedSize = cd.getUint32(p + 20, true);
    let size = cd.getUint32(p + 24, true);
    const nameLen = cd.getUint16(p + 28, true);
    const extraLen = cd.getUint16(p + 30, true);
    const commentLen = cd.getUint16(p + 32, true);
    let localHeaderOffset = cd.getUint32(p + 42, true);
    const path = decoder.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen));

    // ZIP64-felter i "extra"-blokken (id 0x0001) for værdier der ikke kan være i 32 bit.
    let e = p + 46 + nameLen;
    const extraEnd = e + extraLen;
    while (e + 4 <= extraEnd) {
      const id = cd.getUint16(e, true);
      const len = cd.getUint16(e + 2, true);
      if (id === 0x0001) {
        let q = e + 4;
        if (size === 0xffffffff) (size = u64(cd, q)), (q += 8);
        if (compressedSize === 0xffffffff) (compressedSize = u64(cd, q)), (q += 8);
        if (localHeaderOffset === 0xffffffff) localHeaderOffset = u64(cd, q);
      }
      e += 4 + len;
    }

    if (!path.endsWith('/')) {
      entries.push({
        path,
        name: path.split('/').pop() || path,
        method,
        compressedSize,
        size,
        localHeaderOffset,
        modified: dosToMs(date, time),
        encrypted: (flags & 1) === 1,
      });
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** Pakker én fil ud som en File. */
export async function extractEntry(zip: Blob, entry: ZipEntry): Promise<File> {
  if (entry.encrypted) throw new Error('filen er krypteret');
  const local = await view(zip, entry.localHeaderOffset, entry.localHeaderOffset + 30);
  if (local.getUint32(0, true) !== SIG_LOCAL) throw new Error('ødelagt filhoved i ZIP-filen');
  const dataStart = entry.localHeaderOffset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
  const raw = zip.slice(dataStart, dataStart + entry.compressedSize);

  let data: Blob;
  if (entry.method === 0) {
    data = raw;
  } else if (entry.method === 8) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('din browser kan ikke pakke komprimerede ZIP-filer ud – opdatér browseren eller pak ZIP-filen ud først');
    }
    data = await new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
  } else {
    throw new Error(`ukendt komprimeringsmetode (${entry.method})`);
  }
  const ext = entry.name.split('.').pop()?.toLowerCase();
  const type = ext === 'mov' ? 'video/quicktime' : ext === 'webm' ? 'video/webm' : 'video/mp4';
  return new File([data], entry.name, { type, lastModified: entry.modified });
}

export interface ZipImportResult {
  videos: File[];
  /** Antal filer der ikke er video (billeder, overlays, JSON, HTML …). */
  skippedOther: number;
  errors: string[];
  /** Indholdet af chat_history.json, hvis udtrækket har den (bruges til at finde samtalen for hver video). */
  chatHistory?: string;
  /** Sider fra HTML-udtrækket (html/snap_history/… og html/chat_history/…), til at finde samtalen ud fra tidspunktet. */
  historyPages: string[];
}

/** Finder og pakker alle videoer ud af en ZIP-fil. */
export async function extractVideosFromZip(
  zip: File,
  onProgress: (done: number, total: number) => void,
): Promise<ZipImportResult> {
  const entries = await listZip(zip);
  const videoEntries = entries.filter(
    (e) => !e.name.startsWith('._') && !e.path.includes('__MACOSX/') && looksLikeVideo(new File([], e.name)),
  );
  const result: ZipImportResult = { videos: [], skippedOther: entries.length - videoEntries.length, errors: [], historyPages: [] };
  for (const e of entries) {
    if (e.path.includes('__MACOSX/') || !/(^|\/)(snap|chat)_history\/[^/]+\.html?$/i.test(e.path)) continue;
    try {
      result.historyPages.push(await (await extractEntry(zip, e)).text());
    } catch {
      /* en side, der ikke kan læses, koster kun den samtale */
    }
  }
  const chat = entries.find((e) => e.name.toLowerCase() === 'chat_history.json' && !e.path.includes('__MACOSX/'));
  if (chat) {
    try {
      result.chatHistory = await (await extractEntry(zip, chat)).text();
    } catch {
      /* uden samtaler går det også */
    }
  }
  onProgress(0, videoEntries.length);
  for (let i = 0; i < videoEntries.length; i++) {
    const entry = videoEntries[i];
    try {
      result.videos.push(await extractEntry(zip, entry));
    } catch (err) {
      result.errors.push(`${zip.name} → ${entry.name}: ${err instanceof Error ? err.message : 'kunne ikke pakkes ud'}`);
    }
    onProgress(i + 1, videoEntries.length);
  }
  return result;
}

// ---------- Skrivning ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

async function crc32(blob: Blob): Promise<number> {
  let crc = 0xffffffff;
  const CHUNK = 8 * 1024 * 1024;
  for (let pos = 0; pos < blob.size; pos += CHUNK) {
    const bytes = new Uint8Array(await blob.slice(pos, pos + CHUNK).arrayBuffer());
    for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(ms: number): { date: number; time: number } {
  const d = new Date(ms);
  const year = Math.max(1980, d.getFullYear());
  return {
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
  };
}

/**
 * Pakker filer i en ZIP uden komprimering (video kan ikke komprimeres yderligere). Filernes
 * indhold kopieres ikke: den færdige Blob peger på de oprindelige filer.
 */
export async function createZip(files: { name: string; blob: Blob; mtime: number }[]): Promise<Blob> {
  const total = files.reduce((a, f) => a + f.blob.size + 100 + f.name.length * 2, 0);
  if (total >= 0xffffffff) throw new Error('Klippene fylder over 4 GB tilsammen. Eksportér færre ad gangen.');
  const enc = new TextEncoder();
  const parts: BlobPart[] = [];
  const central: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = await crc32(f.blob);
    const { date, time } = dosDateTime(f.mtime);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8-navne
    local.setUint16(8, 0, true); // gemt uden komprimering
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, f.blob.size, true);
    local.setUint32(22, f.blob.size, true);
    local.setUint16(26, name.length, true);
    parts.push(local.buffer, name as Uint8Array<ArrayBuffer>, f.blob);

    const cd = new DataView(new ArrayBuffer(46 + name.length));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(12, time, true);
    cd.setUint16(14, date, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, f.blob.size, true);
    cd.setUint32(24, f.blob.size, true);
    cd.setUint16(28, name.length, true);
    cd.setUint32(42, offset, true);
    new Uint8Array(cd.buffer).set(name, 46);
    central.push(new Uint8Array(cd.buffer));
    offset += 30 + name.length + f.blob.size;
  }
  const cdSize = central.reduce((a, c) => a + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}
