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

const MAX_ENTRY_BYTES = 50 * 1024 * 1024; // 50 MB safety cap per zip entry

async function inflateRaw(data: Uint8Array, maxBytes = MAX_ENTRY_BYTES): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error('Excel file entry exceeds 50 MB uncompressed limit');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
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
    if (offset + 46 > buf.length) break;
    if (view.getUint32(offset, true) !== 0x02014b50) break;
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    if (offset + 46 + nameLen > buf.length) break;
    const name = decoder.decode(buf.subarray(offset + 46, offset + 46 + nameLen));
    entries.push({ name, method, compressedSize, localOffset });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function readEntry(buf: Uint8Array, entry: ZipEntry): Promise<string> {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const off = entry.localOffset;
  if (off + 30 > buf.length || view.getUint32(off, true) !== 0x04034b50) {
    throw new Error('Corrupt .xlsx entry');
  }
  const nameLen = view.getUint16(off + 26, true);
  const extraLen = view.getUint16(off + 28, true);
  const start = off + 30 + nameLen + extraLen;
  if (start + entry.compressedSize > buf.length) throw new Error('Truncated .xlsx entry');
  const compressed = buf.subarray(start, start + entry.compressedSize);
  let raw: Uint8Array;
  if (entry.method === 0) raw = compressed;
  else if (entry.method === 8) raw = await inflateRaw(compressed);
  else throw new Error(`Unsupported .xlsx compression method (${entry.method})`);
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

function getAttr(tag: string, name: string): string {
  const re = new RegExp(`\\b${name}="([^"]*)"`);
  return tag.match(re)?.[1] ?? '';
}

export interface XlsxSheet {
  name: string;
  rows: string[][];
}

/** Parses SpreadsheetML XML (.xls exported by Tally/Excel) or HTML-table .xls exports. */
export function readXlsTextSheets(text: string): XlsxSheet[] {
  const trimmed = text.trim();
  // SpreadsheetML 2003 XML (<Workbook ...><Worksheet ss:Name="..."><Table><Row><Cell><Data>...)
  if (/<(?:ss:)?Worksheet\b/i.test(trimmed)) {
    const sheets: XlsxSheet[] = [];
    const wsRe = /<(?:ss:)?Worksheet\b([^>]*)>([\s\S]*?)<\/(?:ss:)?Worksheet>/gi;
    let wm: RegExpExecArray | null;
    while ((wm = wsRe.exec(trimmed))) {
      const name = decodeXmlEntities(getAttr(wm[1], 'ss:Name') || getAttr(wm[1], 'Name') || `Sheet ${sheets.length + 1}`);
      const rows: string[][] = [];
      const rowRe = /<(?:ss:)?Row\b[^>]*>([\s\S]*?)<\/(?:ss:)?Row>/gi;
      let rm: RegExpExecArray | null;
      while ((rm = rowRe.exec(wm[2]))) {
        const cells: string[] = [];
        const cellRe = /<(?:ss:)?Cell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:ss:)?Cell>)/gi;
        let cm: RegExpExecArray | null;
        while ((cm = cellRe.exec(rm[1]))) {
          const idxAttr = getAttr(cm[1], 'ss:Index') || getAttr(cm[1], 'Index');
          if (idxAttr) {
            const target = Math.max(0, Number(idxAttr) - 1);
            while (cells.length < target) cells.push('');
          }
          const dataMatch = (cm[2] ?? '').match(/<(?:ss:)?Data\b[^>]*>([\s\S]*?)<\/(?:ss:)?Data>/i);
          cells.push(dataMatch ? decodeXmlEntities(dataMatch[1].replace(/<[^>]+>/g, '')) : '');
        }
        if (cells.some((c) => c.trim() !== '')) rows.push(cells);
      }
      if (rows.length > 0) sheets.push({ name, rows });
    }
    if (sheets.length > 0) return sheets;
  }

  // HTML table saved with .xls extension
  if (/<table\b/i.test(trimmed)) {
    const rows: string[][] = [];
    const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let trm: RegExpExecArray | null;
    while ((trm = trRe.exec(trimmed))) {
      const cells: string[] = [];
      const tdRe = /<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi;
      let tdm: RegExpExecArray | null;
      while ((tdm = tdRe.exec(trm[1]))) {
        const clean = decodeXmlEntities(tdm[1].replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')).trim();
        cells.push(clean);
      }
      if (cells.some((c) => c !== '')) rows.push(cells);
    }
    if (rows.length > 0) return [{ name: 'Sheet1', rows }];
  }

  throw new Error('Legacy binary .xls format cannot be read offline. Please open in Excel and Save As .xlsx or CSV.');
}

/** Reads every worksheet of an .xlsx file (or SpreadsheetML/HTML .xls) into string rows. */
export async function readXlsxSheets(data: ArrayBuffer | Uint8Array): Promise<XlsxSheet[]> {
  const buf = data instanceof Uint8Array ? data : new Uint8Array(data);
  // Check for OLE2 binary .xls header (D0 CF 11 E0)
  if (buf.length >= 4 && buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0) {
    throw new Error('Legacy binary .xls format cannot be read offline. Please open it in Excel and Save As .xlsx or CSV.');
  }
  // If not a ZIP (PK), try SpreadsheetML XML / HTML-table .xls text
  if (!(buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4b)) {
    return readXlsTextSheets(new TextDecoder().decode(buf));
  }
  const entries = readZipEntries(buf);
  const byName = new Map(entries.map((e) => [e.name, e]));

  let shared: string[] = [];
  const sharedEntry = byName.get('xl/sharedStrings.xml');
  if (sharedEntry) shared = parseSharedStrings(await readEntry(buf, sharedEntry));

  // Sheet names + order from workbook.xml, targets from its rels (attribute-order independent).
  const sheetNames = new Map<string, string>();
  const workbookEntry = byName.get('xl/workbook.xml');
  const relsEntry = byName.get('xl/_rels/workbook.xml.rels');
  const relTargets = new Map<string, string>();
  if (relsEntry) {
    const relsXml = await readEntry(buf, relsEntry);
    for (const m of relsXml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
      const id = getAttr(m[1], 'Id');
      const target = getAttr(m[1], 'Target');
      if (id && target) relTargets.set(id, target.replace(/^\//, '').replace(/^xl\//, ''));
    }
  }
  if (workbookEntry) {
    const wbXml = await readEntry(buf, workbookEntry);
    for (const m of wbXml.matchAll(/<sheet\b([^>]*)\/?>/g)) {
      const name = getAttr(m[1], 'name');
      const rid = getAttr(m[1], 'r:id');
      const target = relTargets.get(rid);
      if (name && target) sheetNames.set(`xl/${target}`, decodeXmlEntities(name));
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
