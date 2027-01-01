/**
 * Generic multi-format bank statement import engine.
 *
 * Every bank's statement format is different, so nothing here assumes one
 * fixed layout:
 *  - Tabular files (CSV/TSV/Excel): columns are auto-detected from header
 *    synonyms; when detection is not confident the caller shows a mapping
 *    screen, and the confirmed mapping is remembered per bank (DB) so the
 *    next statement from that bank goes straight to review.
 *  - Text/PDF lines: a tolerant line parser handles multi-line narration,
 *    header/footer/page noise, opening/closing balance lines, single
 *    amount + Dr/Cr, debit/credit columns collapsed into amount+balance
 *    (direction recovered from the running-balance delta), and statements
 *    with no balance column at all.
 *  - Dates: DD/MM/YY, DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY, DD-Mon-YYYY,
 *    DD Mon YYYY, YYYY-MM-DD and Excel serials.
 *  - Amounts: Indian comma grouping, ₹/Rs prefixes, Dr/Cr suffixes,
 *    bracket negatives, signed single-amount columns.
 *
 * This module is pure (no DB): the API layer feeds it parties / learned
 * mappings / existing book entries and persists sessions + postings.
 * Entries are only ever *suggested* here — posting happens after review.
 */
import type {
  BankColumnMapping,
  BankColumnRole,
  BankImportRow,
  BankImportSummary,
  BankLedgerTarget,
} from '../src/types.ts';

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

// ---------------------------------------------------------------- dates ---

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

function isoDate(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Parse the many date spellings Indian bank statements use. Returns YYYY-MM-DD or null. */
export function parseBankDate(raw: string): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;

  // Excel serial number (xlsx cells with real dates come through as serials)
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const serial = Math.floor(Number(s));
    if (serial >= 30000 && serial <= 70000) {
      const dt = new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
      return isoDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
    }
    return null;
  }

  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/); // YYYY-MM-DD
  if (m) return isoDate(+m[1], +m[2], +m[3]);

  m = s.match(/^(\d{1,2})[-/. ]([A-Za-z]{3,9})[-/. ](\d{2,4})$/); // DD-Mon-YYYY / DD Mon YY
  if (m) {
    const mon = MONTHS[m[2].slice(0, 4).toLowerCase()] ?? MONTHS[m[2].slice(0, 3).toLowerCase()];
    if (mon) return isoDate(m[3].length === 2 ? 2000 + +m[3] : +m[3], mon, +m[1]);
    return null;
  }

  m = s.match(/^([A-Za-z]{3,9})[-/. ](\d{1,2})(?:st|nd|rd|th)?,?[-/. ](\d{2,4})$/); // Mon DD, YYYY
  if (m) {
    const mon = MONTHS[m[1].slice(0, 4).toLowerCase()] ?? MONTHS[m[1].slice(0, 3).toLowerCase()];
    if (mon) return isoDate(m[3].length === 2 ? 2000 + +m[3] : +m[3], mon, +m[2]);
    return null;
  }

  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?:[ T].*)?$/); // DD/MM/YYYY, DD/MM/YY (Indian order)
  if (m) return isoDate(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);

  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (m) return isoDate(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);

  return null;
}

const DATE_AT_START =
  /^(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/. ](?:[A-Za-z]{3,9})[-/. ]\d{2,4}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})\b/;

// -------------------------------------------------------------- amounts ---

export interface ParsedAmount {
  value: number; // signed as written (brackets / minus = negative)
  tag: 'DR' | 'CR' | null;
}

/** Parse one amount cell: "1,25,000.00", "₹ 2,999", "500.00 Dr", "(1,200.00)", "-450". */
export function parseAmountCell(raw: string): ParsedAmount | null {
  let s = String(raw ?? '').trim();
  if (!s || /^[-–—]+$/.test(s) || /^(nil|na|n\/a)$/i.test(s)) return null;

  let tag: 'DR' | 'CR' | null = null;
  const tagMatch =
    s.match(/(DR|CR)\.?$/i) || s.match(/\s(D|C)\.?$/i) || s.match(/^(DR|CR)\b\.?\s*/i);
  // Only treat a trailing D/C as a tag when a number is also present.
  if (tagMatch && /\d/.test(s)) {
    const t = tagMatch[1].toUpperCase();
    tag = t === 'DR' || t === 'D' ? 'DR' : 'CR';
    s = s.replace(tagMatch[0], '').trim();
  }

  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/^(?:₹|rs\.?|inr)\s*/i, '').replace(/(?:₹|rs\.?|inr)\s*$/i, '').trim();
  if (s.startsWith('-') || s.startsWith('−')) {
    negative = true;
    s = s.slice(1).trim();
  } else if (s.startsWith('+')) {
    s = s.slice(1).trim();
  }
  s = s.replace(/,/g, '').replace(/\s+/g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const value = round2(Number(s)) * (negative ? -1 : 1);
  return { value, tag };
}

// ----------------------------------------------------------- delimited ---

function splitDelimitedLine(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else inQuotes = !inQuotes;
    } else if (ch === delim && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/** Split CSV/TSV/semicolon/pipe text; delimiter auto-detected. Returns null when the text is not tabular. */
export function splitDelimitedText(text: string): { rows: string[][]; delimiter: string } | null {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (lines.length === 0) return null;
  let best: { delim: string; score: number } | null = null;
  for (const delim of [',', '\t', ';', '|']) {
    const counts = lines.slice(0, 40).map((l) => splitDelimitedLine(l, delim).length);
    const multi = counts.filter((c) => c >= 3).length;
    if (multi === 0) continue;
    const mode = counts.sort((a, b) => counts.filter((x) => x === b).length - counts.filter((x) => x === a).length)[0];
    const consistent = counts.filter((c) => c === mode).length;
    const score = multi * 2 + consistent;
    if (!best || score > best.score) best = { delim, score };
  }
  if (!best) return null;
  const rows = lines.map((l) => splitDelimitedLine(l, best!.delim));
  // A statement table needs several rows with at least 3 columns.
  if (rows.filter((r) => r.length >= 3).length < 2) return null;
  return { rows, delimiter: best.delim };
}

// ------------------------------------------------- column mapping logic ---

const HEADER_SYNONYMS: Array<{ role: BankColumnRole; patterns: RegExp[] }> = [
  // Order matters: check specific roles before generic ones.
  { role: 'drcr', patterns: [/^dr\s*\/?\s*cr$/, /^cr\s*\/?\s*dr$/, /^(dr|cr)\s*(indicator|flag|type)?$/, /debit\s*\/?\s*credit$/, /transaction\s*type/, /^type$/, /^indicator$/] },
  { role: 'value_date', patterns: [/value\s*date/, /val\s*date/, /posting\s*date/, /post\s*date/] },
  { role: 'date', patterns: [/^(txn|transaction|trans|entry)?\s*date$/, /date\s*of\s*transaction/, /^date/, /date$/] },
  { role: 'balance', patterns: [/balance/, /^bal\.?$/, /running\s*bal/] },
  { role: 'debit', patterns: [/debit/, /withdrawal/, /with\s*drawals?/, /^dr\.?\s*(amt|amount)?$/, /paid\s*out/, /money\s*out/, /^outflow/] },
  { role: 'credit', patterns: [/credit/, /deposit/, /^cr\.?\s*(amt|amount)?$/, /paid\s*in/, /money\s*in/, /^inflow/, /received/] },
  { role: 'amount', patterns: [/^amount/, /transaction\s*amount/, /^amt\.?$/, /txn\s*amount/] },
  { role: 'ref', patterns: [/cheque/, /^chq/, /ref(erence)?\s*(no|number|#)?/, /^utr/, /instrument/] },
  { role: 'narration', patterns: [/narration/, /description/, /particulars/, /remarks?/, /transaction\s*(details|detail|description|narration)/, /^details?$/, /payee|payer|party|beneficiary/] },
];

export function headerRole(header: string): BankColumnRole | null {
  const h = String(header ?? '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.()]/g, '').trim();
  if (!h) return null;
  // "Debit/Credit" style combined headers are the Dr/Cr indicator, not debit.
  if (/debit\s*\/?\s*credit|dr\s*\/?\s*cr/.test(h) && !/amount|amt/.test(h)) return 'drcr';
  for (const { role, patterns } of HEADER_SYNONYMS) {
    if (patterns.some((p) => p.test(h))) return role;
  }
  return null;
}

export interface HeaderDetection {
  headerIndex: number; // -1 when no header row found
  headers: string[];
  mapping: BankColumnMapping;
  confident: boolean;
  preamble: string[]; // joined text of rows above the header (bank name, opening balance…)
}

function mappingIsUsable(mapping: BankColumnMapping): boolean {
  const roles = Object.values(mapping);
  return (
    roles.includes('date') &&
    roles.includes('narration') &&
    (roles.includes('amount') || roles.includes('debit') || roles.includes('credit'))
  );
}

/** Find the header row (banks put account info above it) and auto-detect column roles. */
export function detectHeaderAndMapping(rows: string[][]): HeaderDetection {
  let best: { index: number; mapping: BankColumnMapping; score: number } | null = null;
  const scanLimit = Math.min(rows.length, 30);
  for (let i = 0; i < scanLimit; i++) {
    const mapping: BankColumnMapping = {};
    const used = new Set<BankColumnRole>();
    let score = 0;
    rows[i].forEach((cell, col) => {
      const role = headerRole(cell);
      if (role && !used.has(role)) {
        mapping[String(col)] = role;
        used.add(role);
        score += role === 'date' || role === 'narration' ? 3 : 2;
      } else {
        mapping[String(col)] = 'ignore';
      }
    });
    if (mappingIsUsable(mapping) && (!best || score > best.score)) {
      best = { index: i, mapping, score };
    }
  }

  if (best) {
    return {
      headerIndex: best.index,
      headers: rows[best.index].map((h) => h.trim()),
      mapping: best.mapping,
      confident: true,
      preamble: rows.slice(0, best.index).map((r) => r.filter(Boolean).join(' ')),
    };
  }

  // No recognisable header: infer columns from the data shape and let the
  // user confirm on the mapping screen (never silently guess).
  const width = Math.max(...rows.slice(0, 50).map((r) => r.length), 0);
  const headers = Array.from({ length: width }, (_, i) => `Column ${i + 1}`);
  return {
    headerIndex: -1,
    headers,
    mapping: inferMappingFromData(rows, width),
    confident: false,
    preamble: [],
  };
}

function inferMappingFromData(rows: string[][], width: number): BankColumnMapping {
  const sample = rows.slice(0, 60);
  const dateScore = new Array(width).fill(0);
  const amountScore = new Array(width).fill(0);
  const textLen = new Array(width).fill(0);
  for (const row of sample) {
    for (let c = 0; c < width; c++) {
      const cell = (row[c] ?? '').trim();
      if (!cell) continue;
      if (parseBankDate(cell)) dateScore[c]++;
      else if (parseAmountCell(cell)) amountScore[c]++;
      else textLen[c] += cell.length;
    }
  }
  const mapping: BankColumnMapping = {};
  for (let c = 0; c < width; c++) mapping[String(c)] = 'ignore';
  const dateCol = dateScore.indexOf(Math.max(...dateScore));
  if (dateScore[dateCol] > 0) mapping[String(dateCol)] = 'date';
  let narrationCol = -1;
  let bestText = 0;
  for (let c = 0; c < width; c++) {
    if (c !== dateCol && textLen[c] > bestText) {
      bestText = textLen[c];
      narrationCol = c;
    }
  }
  if (narrationCol >= 0) mapping[String(narrationCol)] = 'narration';
  const numericCols = Array.from({ length: width }, (_, c) => c)
    .filter((c) => c !== dateCol && c !== narrationCol && amountScore[c] >= Math.max(1, sample.length / 4))
    .sort((a, b) => a - b);
  if (numericCols.length >= 3) {
    mapping[String(numericCols[0])] = 'debit';
    mapping[String(numericCols[1])] = 'credit';
    mapping[String(numericCols[numericCols.length - 1])] = 'balance';
  } else if (numericCols.length === 2) {
    mapping[String(numericCols[0])] = 'amount';
    mapping[String(numericCols[1])] = 'balance';
  } else if (numericCols.length === 1) {
    mapping[String(numericCols[0])] = 'amount';
  }
  return mapping;
}

export function headerSignature(headers: string[]): string {
  return headers.map((h) => h.trim().toLowerCase().replace(/\s+/g, ' ')).join('|');
}

export function bankKeyOf(bankName: string): string {
  return String(bankName ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'unknown-bank';
}

// ------------------------------------------------------ narration info ---

export interface NarrationInfo {
  party_name: string;
  vpa: string;
  gstin: string;
  cheque_no: string;
  ref_no: string;
  mode: string;
}

const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;

function cleanPartyName(raw: string): string {
  let s = String(raw ?? '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[-/*:.\s]+|[-/*:.\s]+$/g, '');
  // Drop trailing account/phone/ref fragments that ride along with the name.
  s = s.replace(/\b\d{9,}\b/g, '').replace(/\s+/g, ' ').trim();
  if (!s || /^\d+$/.test(s) || IFSC_RE.test(s.replace(/\s/g, ''))) return '';
  if (/^(cr|dr|p2a|p2m|upi|neft|imps|rtgs|transfer|trf)$/i.test(s)) return '';
  return s
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/\b(Pvt|Ltd|Huf|Ms|Mr|Mrs)\b/g, (w) => w);
}

/**
 * Extract party / VPA / GSTIN / cheque / reference from a narration.
 * Bank narration styles vary a lot (UPI/CR/ref/NAME, UPI-NAME-vpa,
 * NEFT*IFSC*NAME, NEFT DR-IFSC-NAME, IMPS/CR/NAME/phone, RTGS CR-NAME,
 * ACH DR NAME, BY TRANSFER-NAME…), so this tries many flexible patterns.
 */
export function extractNarrationInfo(narrationRaw: string): NarrationInfo {
  const narration = String(narrationRaw ?? '').replace(/\s+/g, ' ').trim();
  const upper = narration.toUpperCase();
  const info: NarrationInfo = { party_name: '', vpa: '', gstin: '', cheque_no: '', ref_no: '', mode: 'OTHER' };

  const gstin = upper.match(/\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]\b/);
  if (gstin) info.gstin = gstin[0];
  const vpa = narration.match(/[A-Za-z0-9][\w.]{1,}@[a-zA-Z]{2,}[\w.]*/);
  if (vpa) info.vpa = vpa[0].toLowerCase();
  const chq = upper.match(/\b(?:CHQ|CHEQUE|CHQ\.? NO\.?|CLG)\D{0,6}?(\d{5,6})\b/);
  if (chq) info.cheque_no = chq[1];
  const ref = upper.match(/\b(?:UTR|RRN|REF(?:ERENCE)?(?: NO)?|CPIN|TXN(?: ID)?)\s*[:#-]?\s*([A-Z0-9]{8,})/);
  if (ref) info.ref_no = ref[1];

  if (/\bUPI\b/.test(upper)) info.mode = 'UPI';
  else if (/\bNEFT\b/.test(upper)) info.mode = 'NEFT';
  else if (/\bIMPS\b/.test(upper)) info.mode = 'IMPS';
  else if (/\bRTGS\b/.test(upper)) info.mode = 'RTGS';
  else if (/\b(ACH|NACH|ECS)\b/.test(upper)) info.mode = 'ACH';
  else if (/\b(CHQ|CHEQUE|CLG)\b/.test(upper)) info.mode = 'CHEQUE';
  else if (/\bATM\b/.test(upper)) info.mode = 'ATM';
  else if (/\bCASH\b/.test(upper)) info.mode = 'CASH';
  else if (/\b(CARD|POS)\b/.test(upper)) info.mode = 'CARD';

  const tryPatterns: RegExp[] = [
    // UPI/CR/512345678901/SHREE TRADERS/UTIB/…
    /\bUPI\/(?:CR|DR|P2A|P2M)?\/?\d{6,}\/([^/]+)/i,
    // IMPS/CR/RAHUL SHARMA/9876543210
    /\bIMPS\/(?:CR|DR|P2A|P2M)?\/?(?:\d{6,}\/)?([A-Za-z][^/]{2,})/i,
    // NEFT*HDFC0001234*MAA ENTERPRISES*INV 1042
    /\b(?:NEFT|RTGS)\*[^*]+\*([^*]+)/i,
    // NEFT/IFSC/NAME, RTGS/CR/NAME
    /\b(?:NEFT|RTGS)\/(?:CR|DR)?\/?(?:[A-Z]{4}0[A-Z0-9]{6}\/)?([A-Za-z][^/]{2,})/i,
    // NEFT CR-ICIC0005678-PATEL PACKAGING / RTGS CR-VERMA INDUSTRIES
    /\b(?:NEFT|RTGS|IMPS)\s*(?:CR|DR)?\s*[-:]\s*(?:[A-Z]{4}0[A-Z0-9]{6}\s*[-:]\s*)?([A-Za-z][^-:]{2,})/i,
    // UPI-GUPTA STORES-guptastores@okhdfcbank / UPI/NAME/vpa
    /\bUPI[-/]([A-Za-z][^-/@]{2,}?)(?:[-/][\w.\-]+@|\s*$|[-/]\d)/i,
    // ACH DR LIC OF INDIA / NACH DR BAJAJ FINANCE
    /\b(?:ACH|NACH|ECS)\s*(?:CR|DR)?\s*[-:]?\s*([A-Za-z][A-Za-z .&]{2,})/i,
    // BY TRANSFER - NAME / TO TRANSFER NAME / TRF TO NAME / TRANSFER FROM NAME
    /\b(?:BY|TO)\s+TRANSFER\s*[-:]?\s*([A-Za-z][A-Za-z .&]{2,})/i,
    /\bTRF\s+(?:TO|FROM)\s+([A-Za-z][A-Za-z .&]{2,})/i,
    /\bTRANSFER\s+(?:TO|FROM)\s+([A-Za-z][A-Za-z .&]{2,})/i,
    // CHQ PAID 000123 RENT OFFICE / CLG NAME
    /\bCLG\s+(?:CR\s+)?([A-Za-z][A-Za-z .&]{2,})/i,
  ];
  for (const re of tryPatterns) {
    const m = narration.match(re);
    if (m) {
      const name = cleanPartyName(m[1]);
      if (name) {
        info.party_name = name;
        break;
      }
    }
  }
  if (!info.party_name && info.vpa) {
    const handle = info.vpa.split('@')[0].replace(/[.\-_]+/g, ' ').replace(/\d+/g, '').trim();
    if (handle.length >= 3) info.party_name = cleanPartyName(handle);
  }
  return info;
}

// ------------------------------------------------------ row construction ---

export interface RawTxn {
  date: string;
  narration: string;
  debit: number;
  credit: number;
  balance: number | null;
  ref_no: string;
  direction_uncertain: boolean;
}

export interface ExtractResult {
  txns: RawTxn[];
  opening_balance: number | null;
  stated_closing_balance: number | null;
  warnings: string[];
  skipped_rows: number;
}

const OPENING_RE = /opening\s*balance|balance\s*b\/?f|brought\s*forward|bal\s*b\/?f/i;
const CLOSING_RE = /closing\s*balance|balance\s*c\/?f|carried\s*forward|bal\s*c\/?f/i;
const TOTAL_ROW_RE = /^\s*(grand\s*)?(total|sub\s*total|totals)\b/i;
const NOISE_RE =
  /page\s*\d+\s*(of|\/)\s*\d+|statement\s*of\s*account|account\s*statement|generated\s*(on|by)|computer\s*generated|this\s*is\s*an?\s*(e-?)?statement|end\s*of\s*statement|^\s*[-=*_]{3,}\s*$/i;

function balanceFromCell(raw: string): number | null {
  const p = parseAmountCell(raw);
  if (!p) return null;
  // "12,340.00 Dr" balance means overdrawn (negative); Cr is positive.
  if (p.tag === 'DR') return -Math.abs(p.value);
  if (p.tag === 'CR') return Math.abs(p.value);
  return p.value;
}

/** Turn mapped tabular rows into transactions, skipping preamble/noise/total rows. */
export function tabularRowsToTxns(
  rows: string[][],
  headerIndex: number,
  mapping: BankColumnMapping,
  preamble: string[] = [],
): ExtractResult {
  const colOf = (role: BankColumnRole): number => {
    const hit = Object.entries(mapping).find(([, r]) => r === role);
    return hit ? Number(hit[0]) : -1;
  };
  const dateCol = colOf('date');
  const narrCol = colOf('narration');
  const debitCol = colOf('debit');
  const creditCol = colOf('credit');
  const amountCol = colOf('amount');
  const drcrCol = colOf('drcr');
  const balanceCol = colOf('balance');
  const refCol = colOf('ref');

  const warnings: string[] = [];
  let opening: number | null = null;
  let statedClosing: number | null = null;
  let skipped = 0;
  const txns: RawTxn[] = [];

  const scanBalanceLine = (text: string) => {
    const amounts = [...text.matchAll(/[\d,]+\.\d{2}\s*(?:Dr|Cr)?/gi)]
      .map((m) => balanceFromCell(m[0]))
      .filter((v): v is number => v !== null);
    if (amounts.length === 0) return;
    if (OPENING_RE.test(text) && opening === null) opening = amounts[amounts.length - 1];
    if (CLOSING_RE.test(text)) statedClosing = amounts[amounts.length - 1];
  };
  preamble.forEach(scanBalanceLine);

  const start = headerIndex >= 0 ? headerIndex + 1 : 0;
  for (let i = start; i < rows.length; i++) {
    const row = rows[i];
    const joined = row.filter(Boolean).join(' ').trim();
    if (!joined) continue;
    const narration = (narrCol >= 0 ? row[narrCol] ?? '' : '').trim();
    const dateRaw = (dateCol >= 0 ? row[dateCol] ?? '' : '').trim();
    const date = parseBankDate(dateRaw);

    if (!date) {
      // Opening/closing/total/footer lines, repeated headers, continuation narration.
      if (OPENING_RE.test(joined) || CLOSING_RE.test(joined)) {
        const balCell = balanceCol >= 0 ? balanceFromCell(row[balanceCol] ?? '') : null;
        const amtCell = amountCol >= 0 ? balanceFromCell(row[amountCol] ?? '') : null;
        const val = balCell ?? amtCell;
        if (val !== null) {
          if (OPENING_RE.test(joined) && opening === null) opening = val;
          if (CLOSING_RE.test(joined)) statedClosing = val;
        } else scanBalanceLine(joined);
        continue;
      }
      if (TOTAL_ROW_RE.test(narration || joined) || NOISE_RE.test(joined)) continue;
      if (headerRole(narration) === 'narration' || headerRole(dateRaw) === 'date') continue; // repeated header
      const hasAmount =
        [debitCol, creditCol, amountCol].some((c) => c >= 0 && parseAmountCell(row[c] ?? ''));
      if (!hasAmount && narration && txns.length > 0) {
        txns[txns.length - 1].narration += ` ${narration}`; // multi-line narration
        continue;
      }
      skipped++;
      continue;
    }

    if (OPENING_RE.test(narration) || CLOSING_RE.test(narration)) {
      const val =
        (balanceCol >= 0 ? balanceFromCell(row[balanceCol] ?? '') : null) ??
        (amountCol >= 0 ? balanceFromCell(row[amountCol] ?? '') : null);
      if (val !== null) {
        if (OPENING_RE.test(narration) && opening === null) opening = val;
        if (CLOSING_RE.test(narration)) statedClosing = val;
      }
      continue;
    }
    if (TOTAL_ROW_RE.test(narration)) continue;

    let debit = 0;
    let credit = 0;
    let uncertain = false;
    if (debitCol >= 0 || creditCol >= 0) {
      const d = debitCol >= 0 ? parseAmountCell(row[debitCol] ?? '') : null;
      const c = creditCol >= 0 ? parseAmountCell(row[creditCol] ?? '') : null;
      debit = d ? Math.abs(d.value) : 0;
      credit = c ? Math.abs(c.value) : 0;
    } else if (amountCol >= 0) {
      const a = parseAmountCell(row[amountCol] ?? '');
      if (a) {
        const indicator = drcrCol >= 0 ? String(row[drcrCol] ?? '').trim().toUpperCase() : '';
        const tag =
          a.tag ??
          (/^(DR|D|DEBIT|WITHDRAWAL)$/.test(indicator)
            ? 'DR'
            : /^(CR|C|CREDIT|DEPOSIT)$/.test(indicator)
              ? 'CR'
              : null);
        if (tag === 'DR') debit = Math.abs(a.value);
        else if (tag === 'CR') credit = Math.abs(a.value);
        else if (a.value < 0) debit = Math.abs(a.value); // signed column: negative = money out
        else {
          credit = a.value;
          uncertain = true; // no Dr/Cr info at all — balance check / user must confirm
        }
      }
    }
    if (debit === 0 && credit === 0) {
      skipped++;
      continue;
    }
    txns.push({
      date,
      narration: narration || 'Bank Transaction',
      debit: round2(debit),
      credit: round2(credit),
      balance: balanceCol >= 0 ? balanceFromCell(row[balanceCol] ?? '') : null,
      ref_no: refCol >= 0 ? String(row[refCol] ?? '').trim() : '',
      direction_uncertain: uncertain,
    });
  }

  if (skipped > 0) warnings.push(`${skipped} row(s) could not be read and were skipped. Please check the statement.`);
  return { txns, opening_balance: opening, stated_closing_balance: statedClosing, warnings, skipped_rows: skipped };
}

// ------------------------------------------------------- text-line parse ---

interface PendingTxn {
  date: string;
  narration: string;
  amounts: Array<{ value: number; tag: 'DR' | 'CR' | null }>;
}

const TRAILING_AMOUNT_RE =
  /(\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d+\.\d{2})\s*(Dr|Cr|DR|CR)?\s*$/;

function splitTrailingAmounts(line: string): { head: string; amounts: PendingTxn['amounts'] } {
  const amounts: PendingTxn['amounts'] = [];
  let head = line.trim();
  for (let n = 0; n < 3; n++) {
    const m = head.match(TRAILING_AMOUNT_RE);
    if (!m) break;
    // Don't eat a year/date fragment or a bare ref number glued to text.
    const before = head.slice(0, m.index).trimEnd();
    if (before && !/[\s\-/:]$/.test(head.slice(0, m.index)) && !/\s$/.test(head.slice(0, m.index))) {
      // amount directly attached to a word (e.g. "INV1042.00") — not a column
      if (/[A-Za-z]$/.test(before)) break;
    }
    amounts.unshift({
      value: round2(Number(m[1].replace(/,/g, ''))),
      tag: m[2] ? (m[2].toUpperCase() as 'DR' | 'CR') : null,
    });
    head = before.replace(/[-|]+$/, '').trim();
    if (!head) break;
  }
  return { head, amounts };
}

function narrationDirectionTag(narration: string): 'DR' | 'CR' | null {
  const u = narration.toUpperCase();
  if (/\b(?:UPI|IMPS|NEFT|RTGS|ACH|NACH)[\s/\-*]*(CR|DR)\b/.test(u)) {
    return u.match(/\b(?:UPI|IMPS|NEFT|RTGS|ACH|NACH)[\s/\-*]*(CR|DR)\b/)![1] as 'DR' | 'CR';
  }
  if (/\/CR\//.test(u)) return 'CR';
  if (/\/DR\//.test(u)) return 'DR';
  return null;
}

function keywordDirection(narration: string): { dir: 'DR' | 'CR'; strong: boolean } | null {
  const u = narration.toUpperCase();
  if (/CASH\s*DEPOSIT|CDM\s*DEPOSIT/.test(u)) return { dir: 'CR', strong: true };
  if (/ATM|CASH\s*(WDL|WITHDRAWAL)/.test(u)) return { dir: 'DR', strong: true };
  if (/\b(CREDIT|DEPOSIT|RECEIVED|REFUND|INTEREST\s*CR|BY\s*TRANSFER|INWARD)\b/.test(u)) return { dir: 'CR', strong: false };
  if (/\b(DEBIT|WITHDRAWAL|PAID|CHARGES?|EMI|SALARY|RENT|CHALLAN|OUTWARD|TO\s*TRANSFER)\b/.test(u)) return { dir: 'DR', strong: false };
  return null;
}

/**
 * Parse statement text lines (from a text-based PDF or .txt export).
 * Handles multi-line narration, repeated page headers/footers, opening and
 * closing balance lines, amount+balance columns (direction from the
 * running-balance delta), Dr/Cr tags, and no-balance-column statements.
 */
export function parseStatementTextLines(linesRaw: string[]): ExtractResult {
  const warnings: string[] = [];
  let opening: number | null = null;
  let statedClosing: number | null = null;
  let skipped = 0;
  const pending: PendingTxn[] = [];
  let current: PendingTxn | null = null;
  let started = false;

  const flush = () => {
    if (current) {
      if (current.amounts.length > 0) pending.push(current);
      else skipped++;
      current = null;
    }
  };

  for (const rawLine of linesRaw) {
    const line = rawLine.replace(/\s+/g, ' ').trim();
    if (!line) continue;
    if (NOISE_RE.test(line)) continue;
    if (
      /\b(narration|particulars|description)\b/i.test(line) &&
      /\b(debit|credit|withdrawal|deposit|balance|amount)\b/i.test(line)
    ) {
      continue; // repeated column-header line (every PDF page)
    }
    if (OPENING_RE.test(line) || CLOSING_RE.test(line)) {
      const { amounts } = splitTrailingAmounts(line);
      const val = amounts.length
        ? amounts[amounts.length - 1].tag === 'DR'
          ? -amounts[amounts.length - 1].value
          : amounts[amounts.length - 1].value
        : null;
      if (val !== null) {
        if (OPENING_RE.test(line) && opening === null) opening = val;
        if (CLOSING_RE.test(line)) statedClosing = val;
      }
      continue;
    }
    if (TOTAL_ROW_RE.test(line)) continue;

    const noSerial = line.replace(/^\d{1,4}\s+(?=\d{1,2}[-/. ]|\d{4}[-/.])/, '');
    const dateMatch = noSerial.match(DATE_AT_START);
    const date = dateMatch ? parseBankDate(dateMatch[1]) : null;

    if (date && dateMatch) {
      started = true;
      flush();
      let rest = noSerial.slice(dateMatch[0].length).trim().replace(/^[-|:]+\s*/, '');
      // Second date column (value date) — drop it.
      const second = rest.match(DATE_AT_START);
      if (second && parseBankDate(second[1])) rest = rest.slice(second[0].length).trim().replace(/^[-|:]+\s*/, '');
      const { head, amounts } = splitTrailingAmounts(rest);
      current = { date, narration: head || 'Bank Transaction', amounts };
      continue;
    }

    if (!started) continue; // bank name / address / account preamble
    const { head, amounts } = splitTrailingAmounts(line);
    if (current && current.amounts.length === 0 && amounts.length > 0 && head.length <= 2) {
      current.amounts = amounts; // amounts wrapped onto the next line
      continue;
    }
    if (current && amounts.length === 0) {
      current.narration += ` ${line}`; // multi-line narration
      continue;
    }
    if (current && amounts.length > 0 && head) {
      current.narration += ` ${head}`;
      if (current.amounts.length === 0) current.amounts = amounts;
      continue;
    }
    skipped++;
  }
  flush();

  // Resolve debit/credit per row.
  const txns: RawTxn[] = [];
  let prevBalance: number | null = opening;
  for (const p of pending) {
    let debit = 0;
    let credit = 0;
    let balance: number | null = null;
    let uncertain = false;
    const a = p.amounts;
    if (a.length >= 3 && !a[0].tag && !a[1].tag) {
      // debit, credit, balance all printed
      debit = a[0].value;
      credit = a[1].value;
      balance = a[2].tag === 'DR' ? -a[2].value : a[2].value;
    } else {
      const amount = a[0];
      if (a.length >= 2) {
        const balTok = a[a.length - 1];
        balance = balTok.tag === 'DR' ? -balTok.value : balTok.value;
      }
      let dir: 'DR' | 'CR' | null = amount.tag ?? narrationDirectionTag(p.narration);
      if (!dir && balance !== null && prevBalance !== null) {
        const delta = round2(balance - prevBalance);
        if (Math.abs(Math.abs(delta) - amount.value) <= 0.01) dir = delta >= 0 ? 'CR' : 'DR';
      }
      if (!dir) {
        const kw = keywordDirection(p.narration);
        if (kw) {
          dir = kw.dir;
          uncertain = !kw.strong && balance === null;
        } else {
          dir = 'DR';
          uncertain = true;
        }
      }
      if (dir === 'DR') debit = amount.value;
      else credit = amount.value;
    }
    if (balance !== null) prevBalance = balance;
    txns.push({
      date: p.date,
      narration: p.narration.replace(/\s+/g, ' ').trim(),
      debit: round2(debit),
      credit: round2(credit),
      balance,
      ref_no: '',
      direction_uncertain: uncertain,
    });
  }

  if (skipped > 0) warnings.push(`${skipped} line(s) could not be read as transactions and were skipped.`);
  return { txns, opening_balance: opening, stated_closing_balance: statedClosing, warnings, skipped_rows: skipped };
}

// --------------------------------------------------- suggestions & flags ---

export interface LearnedLedger {
  pattern_key: string;
  ledger_label: string;
  target_type: BankLedgerTarget;
  party_id: number | null;
}

export interface PartyLite {
  id: number;
  name: string;
  type: string;
}

export interface KeywordRuleLite {
  keyword: string;
  target_category: string;
  target_type: string;
}

export interface ExistingBookEntry {
  date: string;
  amount: number;
  direction: 'debit' | 'credit';
  label: string; // party name / category / vendor
  narration: string;
  source: string; // e.g. "Payment PAY-123", "Expense: Office Rent"
  /** Bank reference / UTR / cheque number when the book entry carries one. */
  ref_no?: string;
}

export function normalizeNameKey(name: string): string {
  return String(name ?? '')
    .toLowerCase()
    .replace(/\b(m\/s|ms|mr|mrs|pvt|private|ltd|limited|llp|huf|co|company|and|&)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Stable key used to remember "this party/narration -> that ledger" per company. */
export function patternKeyFor(partyName: string, narration: string): string {
  const party = normalizeNameKey(partyName);
  if (party) return `party:${party}`;
  const sig = String(narration ?? '')
    .toLowerCase()
    .replace(/[0-9]+/g, '#')
    .replace(/[^a-z#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return `narr:${sig}`;
}

interface Suggestion {
  ledger: string;
  target: BankLedgerTarget;
  party_id: number | null;
  confidence: 'sure' | 'maybe' | 'unknown';
  reason: string;
}

function keywordSuggestion(row: { narration: string; debit: number; credit: number }): Suggestion | null {
  const u = row.narration.toUpperCase();
  const isDebit = row.debit > 0;
  const sure = (ledger: string, target: BankLedgerTarget, reason: string): Suggestion => ({
    ledger, target, party_id: null, confidence: 'sure', reason,
  });
  const maybe = (ledger: string, target: BankLedgerTarget, reason: string): Suggestion => ({
    ledger, target, party_id: null, confidence: 'maybe', reason,
  });

  if (/\bGST\b|GSTIN|CPIN/.test(u) && /CHALLAN|PAYMENT|TAX/.test(u) && isDebit)
    return sure('GST Payable', 'expense', 'GST challan in narration');
  if (/\bTDS\b/.test(u) && isDebit) return sure('TDS Payable', 'expense', 'TDS challan in narration');
  if (/(ADVANCE TAX|INCOME TAX|ITNS|SELF ASSESSMENT)/.test(u) && isDebit)
    return sure('Income Tax Payable', 'expense', 'Income-tax challan in narration');
  if (/CASH\s*DEPOSIT|CDM/.test(u) && !isDebit) return sure('Cash', 'contra', 'Cash deposited into bank (contra)');
  if (/(ATM|CASH\s*(WDL|WITHDRAWAL))/.test(u) && isDebit) return sure('Cash', 'contra', 'Cash withdrawn from bank (contra)');
  if (/(BANK\s*)?CHARGES?|SMS\s*ALERT|ANNUAL\s*FEE|SERVICE\s*CHARGE|MINIMUM\s*BALANCE|CHEQUE\s*BOUNCE|RETURN\s*CHARGE/.test(u) && isDebit)
    return sure('Bank Charges', 'expense', 'Bank charges in narration');
  if (/INTEREST/.test(u) && !isDebit) return sure('Interest Income', 'income', 'Interest credited by bank');
  if (/INTEREST/.test(u) && isDebit) return maybe('Interest Expense', 'expense', 'Interest debited by bank');
  if (/(SALARY|WAGES|PAYROLL)/.test(u) && isDebit) return sure('Staff Salary', 'expense', 'Salary payment in narration');
  if (/(SALARY|WAGES)/.test(u) && !isDebit) return maybe('Salary Received', 'income', 'Salary credit in narration');
  if (/\bRENT\b/.test(u) && isDebit) return sure('Office Rent', 'expense', 'Rent in narration');
  if (/\bRENT\b/.test(u) && !isDebit) return maybe('Rent Income', 'income', 'Rent received in narration');
  if (/\bEMI\b|LOAN\s*(REPAY|INSTAL|EMI)|HOME\s*LOAN|CAR\s*LOAN/.test(u) && isDebit)
    return maybe('Loan EMI', 'expense', 'EMI / loan repayment in narration');
  if (/(CREDIT\s*CARD|CARD\s*PAYMENT|CC\s*PAYMENT)/.test(u) && isDebit)
    return maybe('Credit Card Payment', 'expense', 'Credit-card bill payment in narration');
  if (/(ELECTRICITY|BESCOM|MSEB|POWER\s*BILL)/.test(u) && isDebit) return maybe('Electricity', 'expense', 'Electricity bill in narration');
  if (/(AIRTEL|JIO|VODAFONE|BROADBAND|INTERNET|MOBILE\s*RECHARGE)/.test(u) && isDebit)
    return maybe('Telephone & Internet', 'expense', 'Telecom/internet in narration');
  if (/(PETROL|DIESEL|FUEL|HPCL|IOCL|BPCL)/.test(u) && isDebit) return maybe('Fuel', 'expense', 'Fuel in narration');
  return null;
}

function partyMatch(partyName: string, parties: PartyLite[]): { party: PartyLite; exact: boolean } | null {
  const key = normalizeNameKey(partyName);
  if (!key) return null;
  for (const p of parties) {
    if (normalizeNameKey(p.name) === key) return { party: p, exact: true };
  }
  const keyTokens = new Set(key.split(' ').filter((t) => t.length > 2));
  let best: { party: PartyLite; score: number } | null = null;
  for (const p of parties) {
    const tokens = normalizeNameKey(p.name).split(' ').filter((t) => t.length > 2);
    if (tokens.length === 0) continue;
    const hits = tokens.filter((t) => keyTokens.has(t)).length;
    const score = hits / Math.max(tokens.length, keyTokens.size);
    if (hits >= 1 && score >= 0.5 && (!best || score > best.score)) best = { party: p, score };
  }
  return best ? { party: best.party, exact: false } : null;
}

export interface EnrichContext {
  learned: LearnedLedger[];
  parties: PartyLite[];
  keywordRules: KeywordRuleLite[];
  existing: ExistingBookEntry[];
}

/** Build review rows: narration info + ledger suggestion + duplicate / already-in-books flags. */
export function buildReviewRows(extract: ExtractResult, ctx: EnrichContext): BankImportRow[] {
  const learnedByKey = new Map(ctx.learned.map((l) => [l.pattern_key, l]));
  const rows: BankImportRow[] = extract.txns.map((t, idx) => {
    const info = extractNarrationInfo(t.narration);
    const isDebit = t.debit > 0;
    let sug: Suggestion | null = null;

    const learned = learnedByKey.get(patternKeyFor(info.party_name, t.narration));
    if (learned) {
      sug = {
        ledger: learned.ledger_label,
        target: learned.target_type,
        party_id: learned.party_id,
        confidence: 'sure',
        reason: 'Remembered from your previous import',
      };
    }
    if (!sug) {
      const rule = ctx.keywordRules.find(
        (r) => r.keyword.trim() && t.narration.toLowerCase().includes(r.keyword.trim().toLowerCase()),
      );
      if (rule) {
        const target: BankLedgerTarget =
          rule.target_type === 'payment_in' || rule.target_type === 'payment_out' || rule.target_type === 'income'
            ? (rule.target_type as BankLedgerTarget)
            : 'expense';
        sug = { ledger: rule.target_category, target, party_id: null, confidence: 'sure', reason: `Your ledger rule "${rule.keyword}"` };
      }
    }
    if (!sug) sug = keywordSuggestion(t);
    if (!sug && info.party_name) {
      const match = partyMatch(info.party_name, ctx.parties);
      if (match) {
        sug = {
          ledger: match.party.name,
          target: isDebit ? 'payment_out' : 'payment_in',
          party_id: match.party.id,
          confidence: match.exact ? 'sure' : 'maybe',
          reason: match.exact ? 'Party matched from your party list' : 'Party name looks like an existing party',
        };
      } else {
        sug = {
          ledger: info.party_name,
          target: isDebit ? 'payment_out' : 'payment_in',
          party_id: null,
          confidence: 'maybe',
          reason: 'Party name read from narration (new party will be created on post)',
        };
      }
    }
    if (!sug) {
      sug = {
        ledger: 'Suspense',
        target: 'suspense',
        party_id: null,
        confidence: 'unknown',
        reason: 'Could not guess — please pick a ledger',
      };
    }

    return {
      row_no: idx + 1,
      date: t.date,
      narration: t.narration,
      party_name: info.party_name,
      vpa: info.vpa,
      gstin: info.gstin,
      cheque_no: info.cheque_no || (/^\d{5,6}$/.test(t.ref_no) ? t.ref_no : ''),
      ref_no: t.ref_no || info.ref_no,
      mode: info.mode,
      debit: t.debit,
      credit: t.credit,
      balance: t.balance,
      suggested_ledger: sug.ledger,
      target_type: sug.target,
      party_id: sug.party_id,
      confidence: sug.confidence,
      suggestion_reason: sug.reason,
      duplicate_of: null,
      already_in_books: null,
      balance_ok: null,
      direction_uncertain: t.direction_uncertain,
      selected: true,
    };
  });

  markDuplicates(rows);
  markAlreadyInBooks(rows, ctx.existing);
  validateRowBalances(rows, extract.opening_balance);
  for (const r of rows) {
    if (r.duplicate_of !== null) r.selected = false;
    if (r.already_in_books && !r.already_in_books.startsWith('Possible')) r.selected = false;
  }
  return rows;
}

/**
 * Duplicate rows inside one statement. Amount alone never makes a
 * duplicate: date + amount + party + reference must all agree. Two
 * same-day payments of the same amount to the same party with different
 * UTR/reference numbers are two real transactions and both stay selected.
 * When the statement gives no reference, the full narration stands in for
 * party + reference.
 */
export function markDuplicates(rows: BankImportRow[]): void {
  const seen = new Map<string, number>();
  for (const r of rows) {
    const ref = (r.ref_no || r.cheque_no || '').trim().toUpperCase();
    const identity = ref
      ? `party:${normalizeNameKey(r.party_name)}|ref:${ref}`
      : `narr:${r.narration.toLowerCase().replace(/\s+/g, ' ').trim()}`;
    const key = [r.date, r.debit.toFixed(2), r.credit.toFixed(2), identity].join('|');
    const first = seen.get(key);
    if (first !== undefined) r.duplicate_of = first;
    else seen.set(key, r.row_no);
  }
}

function dayDiff(a: string, b: string): number {
  const da = Date.parse(`${a}T00:00:00Z`);
  const db = Date.parse(`${b}T00:00:00Z`);
  if (Number.isNaN(da) || Number.isNaN(db)) return 999;
  return Math.abs(Math.round((da - db) / 86400000));
}

export function markAlreadyInBooks(rows: BankImportRow[], existing: ExistingBookEntry[]): void {
  const used = new Set<number>();
  for (const r of rows) {
    const amount = r.debit > 0 ? r.debit : r.credit;
    const direction = r.debit > 0 ? 'debit' : 'credit';
    let possible: string | null = null;
    for (let i = 0; i < existing.length; i++) {
      if (used.has(i)) continue;
      const e = existing[i];
      if (e.direction !== direction || Math.abs(e.amount - amount) > 0.01) continue;
      // Reference decides when both sides carry one: same party + same
      // amount + different UTR/cheque = a different transaction, not a
      // duplicate; the same reference is the same transaction even if the
      // book date is a few days off.
      const rowRef = (r.ref_no || r.cheque_no || '').trim().toUpperCase();
      const bookRef = (e.ref_no || '').trim().toUpperCase();
      if (rowRef && bookRef) {
        if (rowRef !== bookRef) continue;
        r.already_in_books = `${e.source} on ${e.date} (same reference ${rowRef})`;
        used.add(i);
        possible = null;
        break;
      }
      if (dayDiff(r.date, e.date) > 2) continue;
      const labelKey = normalizeNameKey(e.label);
      const partyKey = normalizeNameKey(r.party_name);
      const narrationKey = normalizeNameKey(r.narration);
      const nameHit =
        (labelKey && partyKey && (labelKey === partyKey || labelKey.includes(partyKey) || partyKey.includes(labelKey))) ||
        (labelKey.length > 3 && narrationKey.includes(labelKey));
      if (nameHit) {
        r.already_in_books = `${e.source} on ${e.date}`;
        used.add(i);
        possible = null;
        break;
      }
      if (!possible && dayDiff(r.date, e.date) === 0) possible = `Possible: ${e.source} on ${e.date} (same amount & date)`;
    }
    if (!r.already_in_books && possible) r.already_in_books = possible;
  }
}

/** Row-wise running-balance check where the statement prints a balance column. */
export function validateRowBalances(rows: BankImportRow[], opening: number | null): void {
  let prev: number | null = opening;
  for (const r of rows) {
    if (r.balance !== null && prev !== null) {
      const expected = round2(prev + r.credit - r.debit);
      r.balance_ok = Math.abs(expected - r.balance) <= 0.01;
    } else {
      r.balance_ok = null;
    }
    if (r.balance !== null) prev = r.balance;
    else if (prev !== null) prev = round2(prev + r.credit - r.debit);
  }
}

export function summarizeImport(
  rows: BankImportRow[],
  opening: number | null,
  statedClosing: number | null,
): { summary: BankImportSummary; warnings: string[] } {
  const totalDebit = round2(rows.reduce((s, r) => s + r.debit, 0));
  const totalCredit = round2(rows.reduce((s, r) => s + r.credit, 0));
  const warnings: string[] = [];

  // Opening can be derived from the first printed running balance.
  let openingBal = opening;
  if (openingBal === null) {
    const firstWithBal = rows.find((r) => r.balance !== null);
    if (firstWithBal) {
      let deltaBefore = 0;
      for (const r of rows) {
        deltaBefore = round2(deltaBefore + r.credit - r.debit);
        if (r === firstWithBal) break;
      }
      openingBal = round2((firstWithBal.balance as number) - deltaBefore);
    }
  }

  const lastWithBal = [...rows].reverse().find((r) => r.balance !== null);
  const closingBal =
    statedClosing ??
    (lastWithBal ? lastWithBal.balance : openingBal !== null ? round2(openingBal + totalCredit - totalDebit) : null);

  let diff: number | null = null;
  let ok = true;
  if (openingBal !== null && closingBal !== null) {
    const computed = round2(openingBal + totalCredit - totalDebit);
    diff = round2(computed - closingBal);
    ok = Math.abs(diff) <= 0.01;
    if (!ok) {
      warnings.push(
        `Balance mismatch: opening ₹${openingBal.toFixed(2)} + credits ₹${totalCredit.toFixed(2)} - debits ₹${totalDebit.toFixed(2)} = ₹${computed.toFixed(2)}, but statement closing is ₹${closingBal.toFixed(2)} (difference ₹${Math.abs(diff).toFixed(2)}). Some rows may have been read wrongly — please check before posting.`,
      );
    }
  }
  const badRows = rows.filter((r) => r.balance_ok === false);
  if (badRows.length > 0) {
    warnings.push(
      `Running balance does not match on row(s) ${badRows.map((r) => r.row_no).join(', ')} — those rows may have a wrong amount or direction.`,
    );
    ok = false;
  }
  const uncertain = rows.filter((r) => r.direction_uncertain);
  if (uncertain.length > 0) {
    warnings.push(
      `Debit/credit direction could not be confirmed on row(s) ${uncertain.map((r) => r.row_no).join(', ')} (no Dr/Cr or balance in statement) — please verify those rows.`,
    );
  }

  const dates = rows.map((r) => r.date).sort();
  return {
    summary: {
      row_count: rows.length,
      total_debit: totalDebit,
      total_credit: totalCredit,
      opening_balance: openingBal,
      closing_balance: closingBal,
      stated_closing_balance: statedClosing,
      balance_diff: diff,
      balance_ok: ok,
      period_from: dates[0] ?? '',
      period_to: dates[dates.length - 1] ?? '',
    },
    warnings,
  };
}
