/**
 * Minimal .xlsx reader built on platform primitives only (ZIP central
 * directory + DecompressionStream inflate + regex XML scanning), so
 * VyparCraft can read portal/own Excel files offline with no dependencies.
 * Works in the browser and in Node 18+. Returns sheet rows as strings.
 */

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  localOffset: number;
}

function readZipEntries(buf: Uint8Array): ZipEntry[] {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  // Find End Of Central Directory record (scan from the end).
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65536); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a valid .xlsx (zip) file');
  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const entries: ZipEntry[] = [];
  const decoder = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(offset, true) !== 0x02014b50) break;
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(buf.subarray(offset + 46, offset + 46 + nameLen));
    entries.push({ name, method, compressedSize, localOffset });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function readEntry(buf: Uint8Array, entry: ZipEntry): Promise<string> {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const off = entry.localOffset;
  if (view.getUint32(off, true) !== 0x04034b50) throw new Error('Corrupt .xlsx entry');
  const nameLen = view.getUint16(off + 26, true);
  const extraLen = view.getUint16(off + 28, true);
  const start = off + 30 + nameLen + extraLen;
  const compressed = buf.subarray(start, start + entry.compressedSize);
  const raw = entry.method === 8 ? await inflateRaw(compressed) : compressed;
  return new TextDecoder().decode(raw);
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  const siRe = /<si>([\s\S]*?)<\/si>/g;
  let m: RegExpExecArray | null;
  while ((m = siRe.exec(xml))) {
    const parts = [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => decodeXmlEntities(t[1]));
    strings.push(parts.join(''));
  }
  return strings;
}

function columnIndex(ref: string): number {
  const letters = ref.match(/^[A-Z]+/)?.[0] ?? '';
  let idx = 0;
  for (const ch of letters) idx = idx * 26 + (ch.charCodeAt(0) - 64);
  return idx - 1;
}

function parseSheet(xml: string, shared: string[]): string[][] {
  const rows: string[][] = [];
  const rowRe = /<row[^>]*>([\s\S]*?)<\/row>/g;
  let rm: RegExpExecArray | null;
  while ((rm = rowRe.exec(xml))) {
    const cells: string[] = [];
    const cellRe = /<c\s+([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm: RegExpExecArray | null;
    while ((cm = cellRe.exec(rm[1]))) {
      const attrs = cm[1];
      const inner = cm[2] ?? '';
      const ref = attrs.match(/r="([A-Z]+\d+)"/)?.[1] ?? '';
      const type = attrs.match(/t="([^"]+)"/)?.[1] ?? '';
      const col = ref ? columnIndex(ref) : cells.length;
      let value = '';
      if (type === 's') {
        const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        value = v !== undefined ? (shared[+v] ?? '') : '';
      } else if (type === 'inlineStr' || type === 'str') {
        value = [...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)]
          .map((t) => decodeXmlEntities(t[1]))
          .join('');
        if (!value) value = decodeXmlEntities(inner.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? '');
      } else {
        value = decodeXmlEntities(inner.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? '');
      }
      while (cells.length < col) cells.push('');
      cells[col] = value;
    }
    if (cells.some((c) => c.trim() !== '')) rows.push(cells);
  }
  return rows;
}

export interface XlsxSheet {
  name: string;
  rows: string[][];
}

/** Reads every worksheet of an .xlsx file into string rows. */
export async function readXlsxSheets(data: ArrayBuffer | Uint8Array): Promise<XlsxSheet[]> {
  const buf = data instanceof Uint8Array ? data : new Uint8Array(data);
  const entries = readZipEntries(buf);
  const byName = new Map(entries.map((e) => [e.name, e]));

  let shared: string[] = [];
  const sharedEntry = byName.get('xl/sharedStrings.xml');
  if (sharedEntry) shared = parseSharedStrings(await readEntry(buf, sharedEntry));

  // Sheet names + order from workbook.xml, targets from its rels.
  const sheetNames = new Map<string, string>();
  const workbookEntry = byName.get('xl/workbook.xml');
  const relsEntry = byName.get('xl/_rels/workbook.xml.rels');
  const relTargets = new Map<string, string>();
  if (relsEntry) {
    const relsXml = await readEntry(buf, relsEntry);
    for (const m of relsXml.matchAll(/<Relationship[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)) {
      relTargets.set(m[1], m[2].replace(/^\//, '').replace(/^xl\//, ''));
    }
  }
  if (workbookEntry) {
    const wbXml = await readEntry(buf, workbookEntry);
    for (const m of wbXml.matchAll(/<sheet[^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)) {
      const target = relTargets.get(m[2]);
      if (target) sheetNames.set(`xl/${target}`, decodeXmlEntities(m[1]));
    }
  }

  const sheets: XlsxSheet[] = [];
  const sheetEntries = entries
    .filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  for (const entry of sheetEntries) {
    const xml = await readEntry(buf, entry);
    sheets.push({ name: sheetNames.get(entry.name) ?? entry.name, rows: parseSheet(xml, shared) });
  }
  if (sheets.length === 0) throw new Error('No worksheets found in .xlsx file');
  return sheets;
}
