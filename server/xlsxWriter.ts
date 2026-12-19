/**
 * Minimal .xlsx / .zip writer built on platform primitives only
 * (CompressionStream deflate + hand-written ZIP records + SpreadsheetML),
 * mirroring xlsxReader.ts so VyparCraft exports native Excel files offline
 * with zero dependencies. Works in Node 18+ and the browser.
 *
 * Supports multiple sheets, typed cells (string / number / date), a styled
 * header row, money/date number formats, column widths, freeze panes and
 * autofilter.
 */

export type XlsxCellValue = string | number | Date | null | undefined;

export interface XlsxCell {
  value: XlsxCellValue;
  /** Number format hint: 'money' (₹ #,##0.00 style grouping), 'date', 'int'. */
  format?: 'money' | 'date' | 'int';
  bold?: boolean;
}

export type XlsxRow = Array<XlsxCellValue | XlsxCell>;

export interface XlsxSheetInput {
  name: string;
  rows: XlsxRow[];
  /** Column widths in Excel character units, by column index. */
  columnWidths?: number[];
  /** Freeze the first row and style it as a header. Default true. */
  headerRow?: boolean;
  /** Add an autofilter over the header row. Default: same as headerRow. */
  autoFilter?: boolean;
}

// ---------------------------------------------------------------------------
// ZIP writing (shared by .xlsx and plain .zip exports)
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart])
    .stream()
    .pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export interface ZipFileInput {
  name: string;
  data: Uint8Array | string;
}

/** Builds a ZIP archive (deflate-compressed) from in-memory files. */
export async function buildZip(files: ZipFileInput[]): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const raw = typeof file.data === 'string' ? encoder.encode(file.data) : file.data;
    const compressed = raw.length > 0 ? await deflateRaw(raw) : raw;
    const useDeflate = compressed.length < raw.length;
    const stored = useDeflate ? compressed : raw;
    const nameBytes = encoder.encode(file.name);
    const crc = crc32(raw);

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true); // version needed
    local.setUint16(6, 0x0800, true); // UTF-8 filename flag
    local.setUint16(8, useDeflate ? 8 : 0, true);
    local.setUint16(10, 0, true); // mod time
    local.setUint16(12, 0x21, true); // mod date 1980-01-01
    local.setUint32(14, crc, true);
    local.setUint32(18, stored.length, true);
    local.setUint32(22, raw.length, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);
    chunks.push(new Uint8Array(local.buffer), nameBytes, stored);

    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true); // version made by
    cen.setUint16(6, 20, true); // version needed
    cen.setUint16(8, 0x0800, true);
    cen.setUint16(10, useDeflate ? 8 : 0, true);
    cen.setUint16(12, 0, true);
    cen.setUint16(14, 0x21, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, stored.length, true);
    cen.setUint32(24, raw.length, true);
    cen.setUint16(28, nameBytes.length, true);
    cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), nameBytes);

    offset += 30 + nameBytes.length + stored.length;
  }

  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, files.length, true);
  eocd.setUint16(10, files.length, true);
  eocd.setUint32(12, centralSize, true);
  eocd.setUint32(16, offset, true);

  const total = offset + centralSize + 22;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of [...chunks, ...central, new Uint8Array(eocd.buffer)]) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}

// ---------------------------------------------------------------------------
// SpreadsheetML generation
// ---------------------------------------------------------------------------

function escXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    // Strip characters that are illegal in XML 1.0.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

function columnLetters(index: number): string {
  let n = index + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

/** Excel serial number for a Date (1900 date system, incl. the leap bug). */
export function excelSerial(date: Date): number {
  const utc = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const epoch = Date.UTC(1899, 11, 31);
  let serial = Math.round((utc - epoch) / 86400000);
  if (serial >= 60) serial += 1; // fictitious 1900-02-29
  return serial;
}

// Style indexes into cellXfs below.
const STYLE = { default: 0, header: 1, money: 2, date: 3, int: 4, bold: 5, headerWrap: 1 } as const;

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2">
    <numFmt numFmtId="164" formatCode="#,##0.00"/>
    <numFmt numFmtId="165" formatCode="yyyy-mm-dd"/>
  </numFmts>
  <fonts count="3">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1E293B"/><bgColor rgb="FF1E293B"/></patternFill></fill>
  </fills>
  <borders count="1"><border/></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="6">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

function isCellObject(v: XlsxCellValue | XlsxCell): v is XlsxCell {
  return typeof v === 'object' && v !== null && !(v instanceof Date) && 'value' in v;
}

function sheetXml(sheet: XlsxSheetInput): string {
  const headerRow = sheet.headerRow !== false;
  const autoFilter = sheet.autoFilter ?? headerRow;
  const colCount = Math.max(1, ...sheet.rows.map((r) => r.length));

  const cols = (sheet.columnWidths ?? [])
    .map((w, i) => (w ? `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>` : ''))
    .join('');

  const rowsXml = sheet.rows
    .map((row, r) => {
      const cells = row
        .map((raw, c) => {
          const cell: XlsxCell = isCellObject(raw) ? raw : { value: raw };
          const { value } = cell;
          if (value === null || value === undefined || value === '') return '';
          const ref = `${columnLetters(c)}${r + 1}`;
          let style: number = STYLE.default;
          if (headerRow && r === 0) style = STYLE.header;
          else if (cell.bold) style = STYLE.bold;
          else if (cell.format === 'money') style = STYLE.money;
          else if (cell.format === 'date' || value instanceof Date) style = STYLE.date;
          else if (cell.format === 'int') style = STYLE.int;
          const sAttr = style ? ` s="${style}"` : '';
          if (value instanceof Date) {
            return `<c r="${ref}"${sAttr}><v>${excelSerial(value)}</v></c>`;
          }
          if (typeof value === 'number') {
            if (!Number.isFinite(value)) return '';
            return `<c r="${ref}"${sAttr}><v>${value}</v></c>`;
          }
          return `<c r="${ref}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${escXml(String(value))}</t></is></c>`;
        })
        .join('');
      const ht = headerRow && r === 0 ? ' ht="30" customHeight="1"' : '';
      return `<row r="${r + 1}"${ht}>${cells}</row>`;
    })
    .join('');

  const freeze = headerRow
    ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    : '';
  const filter =
    autoFilter && sheet.rows.length > 1
      ? `<autoFilter ref="A1:${columnLetters(colCount - 1)}${sheet.rows.length}"/>`
      : '';

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
${freeze}${cols ? `<cols>${cols}</cols>` : ''}<sheetData>${rowsXml}</sheetData>${filter}
</worksheet>`;
}

function safeSheetName(name: string, used: Set<string>): string {
  let clean = name.replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31) || 'Sheet';
  let candidate = clean;
  let n = 2;
  while (used.has(candidate.toLowerCase())) {
    const suffix = ` (${n++})`;
    candidate = clean.slice(0, 31 - suffix.length) + suffix;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

/** Builds a native .xlsx workbook from one or more sheets. */
export async function buildXlsx(sheets: XlsxSheetInput[]): Promise<Uint8Array> {
  if (sheets.length === 0) throw new Error('At least one sheet is required');
  const used = new Set<string>();
  const named = sheets.map((s) => ({ ...s, name: safeSheetName(s.name, used) }));

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${named.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('\n  ')}
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${named.map((s, i) => `<sheet name="${escXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('\n    ')}
  </sheets>
</workbook>`;

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${named.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('\n  ')}
  <Relationship Id="rId${named.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  return buildZip([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRels },
    { name: 'xl/styles.xml', data: STYLES_XML },
    ...named.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s) })),
  ]);
}
