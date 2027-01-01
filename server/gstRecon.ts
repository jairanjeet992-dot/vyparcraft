/**
 * VyparCraft GST Reconciliation engine (clean-room implementation).
 *
 * Pure TypeScript with no Node/browser imports so the same code runs on the
 * Express server (API + tests) and in the React client (file parsing).
 *
 * Reconciles portal documents (GSTR-2A / 2B / IMS downloads) against a
 * purchase register, with tolerant import, smart matching tiers, IMS action
 * suggestions, carry-forward ageing and data-quality checks. Everything is
 * computed locally — no network calls.
 */

export type ReconSource = 'portal' | 'books' | 'gstr2a' | 'gstr2b';
export type ReconMode = '2B_vs_PR' | '2A_vs_PR' | '2A_vs_2B' | '2A_vs_2B_vs_PR' | 'IMS_vs_PR';
export type ReconDocType = 'invoice' | 'credit_note' | 'debit_note';
export type ReconStatus =
  | 'matched'
  | 'minor_diff'
  | 'amount_mismatch'
  | 'date_mismatch'
  | 'tax_head_mismatch'
  | 'missing_in_books'
  | 'missing_in_portal'
  | 'only_in_one_source'
  | 'duplicate'
  | 'ims_rejected'
  | 'suggested';

export type ItcAvailability = 'claimable' | 'hold' | 'not_to_claim' | 'na';

export interface ReconDoc {
  id: string;
  source: ReconSource;
  source_file: string;
  doc_type: ReconDocType;
  supplier_name: string;
  supplier_gstin: string;
  recipient_gstin: string;
  invoice_no: string;
  invoice_date: string; // ISO yyyy-mm-dd, '' if unknown
  period: string; // yyyy-mm derived from date or file, '' if unknown
  taxable_value: number;
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
  total_tax: number;
  total_value: number;
  /** IMS action already present in the source file, if any. */
  ims_action_in_file?: string;
  /** Months this document has been pending (carry-forward), 0 = current. */
  age_months?: number;
  /** True when brought forward from an earlier saved reconciliation. */
  is_carry_forward?: boolean;
  /** Name of the earlier session this doc was carried forward from. */
  carry_forward_from?: string;
}

export interface ImsSuggestion {
  action: 'accept' | 'pending' | 'reject' | 'na';
  reason: string;
}

export interface ReconRow {
  id: string;
  status: ReconStatus;
  portal: ReconDoc | null;
  books: ReconDoc | null;
  /** Populated in 2A vs 2B and 3-way 2A vs 2B vs PR modes. */
  gstr2a?: ReconDoc | null;
  /** Populated in 2A vs 2B and 3-way 2A vs 2B vs PR modes. */
  gstr2b?: ReconDoc | null;
  match_type: 'exact' | 'pan' | 'close' | 'manual' | 'none';
  match_score: number; // 0-100
  reason: string;
  checks: string[];
  ims: ImsSuggestion;
  itc_availability: ItcAvailability;
  age_months: number;
  is_carry_forward: boolean;
  carry_forward_status?: 'resolved' | 'still_pending';
  taxable_diff: number;
  tax_diff: number;
  date_diff_days: number;
  tax_head_diff: boolean;
}

export interface ReconSummary {
  total_portal: number;
  total_books: number;
  matched: number;
  minor_diff: number;
  amount_mismatch: number;
  date_mismatch: number;
  tax_head_mismatch: number;
  missing_in_books: number;
  missing_in_portal: number;
  only_in_one_source: number;
  duplicate: number;
  ims_rejected: number;
  suggested: number;
  credit_debit_notes: number;
  match_pct: number;
  portal_tax: number;
  books_tax: number;
  total_itc: number;
  matched_tax: number;
  at_risk_tax: number; // tax on docs not cleanly matched
  not_to_claim_tax: number; // duplicates, wrong recipient GSTIN, rejected
  cf_total: number;
  cf_resolved: number;
  cf_pending: number;
  ims_accept: number;
  ims_reject: number;
  ims_pending: number;
}

export interface VendorSummary {
  supplier_gstin: string;
  supplier_name: string;
  docs: number;
  matched: number;
  issues: number;
  portal_tax: number;
  books_tax: number;
  tax_diff: number;
  at_risk_tax: number;
  not_to_claim_tax: number;
}

export interface ReconResult {
  rows: ReconRow[];
  summary: ReconSummary;
  vendors: VendorSummary[];
  mode?: ReconMode;
}

export interface ReconOptions {
  mode?: ReconMode;
  company_gstin?: string;
  period_from?: string; // yyyy-mm or yyyy-mm-dd
  period_to?: string; // yyyy-mm or yyyy-mm-dd
  /** Rupee tolerance for treating amounts as minor/equal. Default 1. */
  tolerance?: number;
  /** Toggle: ignore/accept amount differences up to tolerance. Default true. */
  ignore_amount_diff?: boolean;
  /** Toggle: ignore/accept date differences up to date_tolerance_days. Default false. */
  ignore_date_diff?: boolean;
  /** Max day difference accepted when ignore_date_diff is on. Default 0. */
  date_tolerance_days?: number;
  /** Toggle: clean invoice numbers (slashes, dashes, leading zeros). Default true. */
  clean_invoice_no?: boolean;
  /** Toggle: strip FY suffix like /2026-27 or -2627 when cleaning invoice numbers. Default false (UI enables). */
  strip_fy_suffix?: boolean;
  /** Toggle: PAN-level matching across GSTINs of same PAN. Default true. */
  pan_level_match?: boolean;
  /** Toggle: suggest close matches with similarity % for unmatched docs. Default true. */
  suggest_matches?: boolean;
  /** Pending portal docs from earlier saved recons, for carry-forward. */
  carry_forward?: ReconDoc[];
  /** Label of the session carried forward from. */
  carry_forward_from?: string;
  /** Current period yyyy-mm used to age carry-forward docs. */
  current_period?: string;
  /** Secondary source docs for 2A vs 2B or 3-way 2A vs 2B vs PR. */
  gstr2a_docs?: ReconDoc[];
  gstr2b_docs?: ReconDoc[];
}

// ---------------------------------------------------------------------------
// Normalisation helpers
// ---------------------------------------------------------------------------

const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export function isValidGstinFormat(gstin: string): boolean {
  return GSTIN_RE.test((gstin || '').trim().toUpperCase());
}

export function panFromGstin(gstin: string): string {
  const g = (gstin || '').trim().toUpperCase();
  return g.length >= 12 ? g.slice(2, 12) : '';
}

/**
 * Cleans an invoice number for comparison: upper-case, drop separators and
 * spaces, and strip leading zeros inside each numeric run.
 * "INV/2026-27/00123" -> "INV202627123", " 00045 " -> "45".
 */
export function normalizeInvoiceNo(raw: string): string {
  const tokens = String(raw ?? '')
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean)
    .map((tok) => tok.replace(/^0+(?=\d)/, '').replace(/([A-Z])0+(?=\d)/g, '$1'));
  return tokens.join('');
}

/**
 * Cleans an invoice number according to user toggles (slashes/dashes/leading zeros
 * and optional financial-year prefix/suffix removal like /2026-27 or -2627).
 */
export function cleanInvoiceNoForMatch(
  raw: string,
  opts: { clean?: boolean; stripFy?: boolean } = {},
): string {
  const clean = opts.clean !== false;
  if (!clean) return String(raw ?? '').trim().toUpperCase();
  let s = String(raw ?? '').toUpperCase().trim();
  if (opts.stripFy) {
    // Strip common Indian FY tokens like /2026-27, -FY26-27, /26-27, -2627, /2025-26
    s = s
      .replace(/(?:^|[\s/\\_-])(?:FY\s*)?20\d{2}\s*[-/]\s*(?:20)?\d{2}(?=$|[\s/\\_-])/gi, '')
      .replace(/(?:^|[\s/\\_-])FY\s*\d{2}[-/]?\d{2}(?=$|[\s/\\_-])/gi, '')
      .replace(/[\s/\\_-](?:2[0-9][- /]?2[1-9]|2[0-9]3[0-9])$/g, '');
  }
  return normalizeInvoiceNo(s) || normalizeInvoiceNo(raw);
}

/** Signed difference in calendar days (a - b), or 0 if either date is missing/invalid. */
export function daysBetweenDates(a: string, b: string): number {
  if (!a || !b) return 0;
  const da = Date.parse(`${a}T00:00:00Z`);
  const db = Date.parse(`${b}T00:00:00Z`);
  if (Number.isNaN(da) || Number.isNaN(db)) return 0;
  return Math.round((da - db) / 86400000);
}

/** Returns sorted unique yyyy-mm periods found across documents. */
export function detectPeriods(docs: ReconDoc[]): string[] {
  const set = new Set<string>();
  for (const d of docs) {
    if (d.period && /^\d{4}-\d{2}$/.test(d.period)) set.add(d.period);
  }
  return [...set].sort();
}

export function parseAmount(raw: unknown): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  const s = String(raw ?? '')
    .replace(/[₹,\s]/g, '')
    .replace(/\(([\d.]+)\)/, '-$1') // (1,234) accounting negative
    .replace(/cr$/i, '')
    .replace(/dr$/i, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

/** Tolerant date parser -> ISO yyyy-mm-dd ('' when unparseable). */
export function parseDate(raw: unknown): string {
  if (raw === null || raw === undefined || raw === '') return '';
  if (typeof raw === 'number' && raw > 20000 && raw < 80000) {
    // Excel serial date
    const ms = Math.round((raw - 25569) * 86400 * 1000);
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
  }
  const s = String(raw).trim();
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})/);
  if (m) {
    let y = +m[3];
    if (y < 100) y += 2000;
    // Indian convention dd-mm-yyyy; swap only if first part cannot be a day.
    let d = +m[1];
    let mo = +m[2];
    if (mo > 12 && d <= 12) [d, mo] = [mo, d];
    return iso(y, mo, d);
  }
  m = s.match(/^(\d{1,2})[- ]([A-Za-z]{3,9})[- ](\d{2,4})/);
  if (m) {
    const mo = MONTHS[m[2].slice(0, 3).toLowerCase()];
    let y = +m[3];
    if (y < 100) y += 2000;
    if (mo) return iso(y, mo, +m[1]);
  }
  m = s.match(/^([A-Za-z]{3,9})[- ](\d{1,2}),?\s+(\d{4})/);
  if (m) {
    const mo = MONTHS[m[1].slice(0, 3).toLowerCase()];
    if (mo) return iso(+m[3], mo, +m[2]);
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}

function iso(y: number, mo: number, d: number): string {
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return '';
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function periodOf(isoDate: string): string {
  return /^\d{4}-\d{2}/.test(isoDate) ? isoDate.slice(0, 7) : '';
}

/**
 * Last date ITC may be claimed for an invoice/debit note (CGST s.16(4)):
 * 30 November following the end of the financial year of the document
 * (or the annual-return furnishing date, if earlier — not modelled).
 * Returns '' when the document date is missing/unparseable.
 */
export function itcClaimDeadline(invoiceDate: string): string {
  const m = String(invoiceDate ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '';
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12) return '';
  const fyEndYear = month >= 4 ? year + 1 : year;
  return `${fyEndYear}-11-30`;
}

/**
 * Rule 37 (CGST s.16 second proviso): if the recipient does not pay the
 * supplier within 180 days of the invoice date, the ITC must be reversed
 * (with interest) in the return for the period immediately following the
 * 180 days, and may be re-claimed when payment is made. Recon documents
 * carry no payment data, so this is a pure helper for the caller that
 * knows the payment status — reconcile() itself cannot apply it.
 */
export function itc180DayReversal(
  invoiceDate: string,
  asOfDate: string,
  paidInFull: boolean,
): { reversal_due_date: string; days_outstanding: number; reversal_required: boolean } {
  const inv = Date.parse(`${String(invoiceDate ?? '').slice(0, 10)}T00:00:00Z`);
  const asOf = Date.parse(`${String(asOfDate ?? '').slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(inv) || Number.isNaN(asOf)) {
    return { reversal_due_date: '', days_outstanding: 0, reversal_required: false };
  }
  const due = new Date(inv + 180 * 86400000);
  const days = Math.round((asOf - inv) / 86400000);
  return {
    reversal_due_date: due.toISOString().slice(0, 10),
    days_outstanding: days,
    reversal_required: !paidInFull && days > 180,
  };
}

/** Whole months between two yyyy-mm periods (b - a). */
export function monthsBetween(a: string, b: string): number {
  const pa = a.match(/^(\d{4})-(\d{2})$/);
  const pb = b.match(/^(\d{4})-(\d{2})$/);
  if (!pa || !pb) return 0;
  return (+pb[1] - +pa[1]) * 12 + (+pb[2] - +pa[2]);
}

/** Detects credit/debit notes from any common wording. */
export function detectDocType(text: string): ReconDocType {
  const t = ` ${String(text ?? '').toLowerCase().replace(/[^a-z]+/g, ' ')} `;
  if (/\b(credit note|cr note|cn|sales return|purchase return|return note|credit memo)\b/.test(t)) {
    return 'credit_note';
  }
  if (/\b(debit note|dr note|dn|debit memo)\b/.test(t)) return 'debit_note';
  return 'invoice';
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

let docSeq = 0;
export function makeDoc(partial: Partial<ReconDoc> & { source: ReconSource }): ReconDoc {
  const taxable = round2(partial.taxable_value ?? 0);
  const cgst = round2(partial.cgst ?? 0);
  const sgst = round2(partial.sgst ?? 0);
  const igst = round2(partial.igst ?? 0);
  const cess = round2(partial.cess ?? 0);
  let totalTax = partial.total_tax;
  if (totalTax === undefined || totalTax === 0) totalTax = round2(cgst + sgst + igst + cess);
  const date = partial.invoice_date ? parseDate(partial.invoice_date) || partial.invoice_date : '';
  return {
    id: partial.id || `doc-${++docSeq}`,
    source: partial.source,
    source_file: partial.source_file || '',
    doc_type: partial.doc_type || 'invoice',
    supplier_name: (partial.supplier_name || '').trim(),
    supplier_gstin: (partial.supplier_gstin || '').trim().toUpperCase(),
    recipient_gstin: (partial.recipient_gstin || '').trim().toUpperCase(),
    invoice_no: String(partial.invoice_no ?? '').trim(),
    invoice_date: date,
    period: partial.period || periodOf(date),
    taxable_value: taxable,
    cgst,
    sgst,
    igst,
    cess,
    total_tax: round2(totalTax),
    total_value: round2(partial.total_value ?? taxable + totalTax),
    ims_action_in_file: partial.ims_action_in_file,
    age_months: partial.age_months ?? 0,
    ...(partial.is_carry_forward ? { is_carry_forward: true } : {}),
    ...(partial.carry_forward_from ? { carry_forward_from: partial.carry_forward_from } : {}),
  };
}

// ---------------------------------------------------------------------------
// Delimited text (CSV / TSV / semicolon) + column auto-detection
// ---------------------------------------------------------------------------

export function parseDelimited(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/, 1)[0] || '';
  const counts = ['\t', ';', ','].map((d) => firstLine.split(d).length - 1);
  const delim = ['\t', ';', ','][counts.indexOf(Math.max(...counts))] || ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQuotes = false;
      } else cell += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

export type ReconField =
  | 'supplier_gstin'
  | 'supplier_name'
  | 'recipient_gstin'
  | 'invoice_no'
  | 'invoice_date'
  | 'doc_type'
  | 'taxable_value'
  | 'cgst'
  | 'sgst'
  | 'igst'
  | 'cess'
  | 'total_tax'
  | 'total_value'
  | 'ims_action';

export const RECON_FIELDS: Array<{ field: ReconField; label: string }> = [
  { field: 'supplier_gstin', label: 'Supplier GSTIN' },
  { field: 'supplier_name', label: 'Supplier Name' },
  { field: 'recipient_gstin', label: 'Recipient GSTIN' },
  { field: 'invoice_no', label: 'Invoice / Note No.' },
  { field: 'invoice_date', label: 'Invoice Date' },
  { field: 'doc_type', label: 'Document Type' },
  { field: 'taxable_value', label: 'Taxable Value' },
  { field: 'cgst', label: 'CGST' },
  { field: 'sgst', label: 'SGST' },
  { field: 'igst', label: 'IGST' },
  { field: 'cess', label: 'Cess' },
  { field: 'total_tax', label: 'Total Tax' },
  { field: 'total_value', label: 'Invoice Value' },
  { field: 'ims_action', label: 'IMS Action' },
];

const HEADER_SYNONYMS: Record<ReconField, string[]> = {
  supplier_gstin: ['supplier gstin', 'gstin of supplier', 'supplier gstin uin', 'gstin uin', 'gstin uin no', 'ctin', 'vendor gstin', 'party gstin', 'gstin'],
  supplier_name: ['supplier name', 'trade legal name', 'trade name', 'vendor name', 'party name', 'party s name', 'particulars', 'supplier', 'vendor', 'name of supplier'],
  recipient_gstin: ['recipient gstin', 'gstin of recipient', 'buyer gstin', 'customer gstin'],
  invoice_no: ['supplier invoice no', 'supplier invoice number', 'suppliers ref', 'supplier ref', 'invoice number', 'invoice no', 'document number', 'document no', 'bill number', 'bill no', 'note number', 'note no', 'inum', 'nt num', 'vch no', 'voucher number', 'voucher no', 'invoice'],
  invoice_date: ['supplier invoice date', 'invoice date', 'document date', 'bill date', 'note date', 'vch date', 'date', 'idt', 'nt dt'],
  doc_type: ['document type', 'doc type', 'type of document', 'invoice type', 'vch type', 'voucher type', 'ntty', 'type'],
  taxable_value: ['taxable value', 'taxable amount', 'taxable', 'assessable value', 'txval', 'value of supply', 'value'],
  cgst: ['central tax', 'cgst amount', 'input cgst', 'cgst', 'camt'],
  sgst: ['state ut tax', 'state tax', 'sgst amount', 'input sgst', 'sgst', 'samt'],
  igst: ['integrated tax', 'igst amount', 'input igst', 'igst', 'iamt'],
  cess: ['cess amount', 'input cess', 'cess', 'csamt'],
  total_tax: ['total tax', 'tax amount', 'gst amount', 'total gst'],
  total_value: ['invoice value', 'total invoice value', 'document value', 'total value', 'bill amount', 'gross total', 'grand total', 'val', 'amount'],
  ims_action: ['ims action', 'ims status', 'action taken', 'recipient action', 'ims decision', 'action', 'status'],
};

function normHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export type ColumnMapping = Partial<Record<ReconField, number>>;

/** Auto-detects which column holds which field from header synonyms. */
export function detectColumns(headers: string[]): ColumnMapping {
  const norm = headers.map(normHeader);
  const mapping: ColumnMapping = {};
  const used = new Set<number>();
  // Longest synonyms first so "supplier gstin" wins over bare "gstin".
  const fields = (Object.keys(HEADER_SYNONYMS) as ReconField[]).sort(
    (a, b) => Math.max(...HEADER_SYNONYMS[b].map((s) => s.length)) - Math.max(...HEADER_SYNONYMS[a].map((s) => s.length)),
  );
  for (const field of fields) {
    const syns = [...HEADER_SYNONYMS[field]].sort((a, b) => b.length - a.length);
    let found = -1;
    for (const syn of syns) {
      found = norm.findIndex((h, i) => !used.has(i) && h === syn);
      if (found >= 0) break;
    }
    if (found < 0) {
      for (const syn of syns) {
        if (syn.length < 4) continue;
        found = norm.findIndex((h, i) => !used.has(i) && h.includes(syn));
        if (found >= 0) break;
      }
    }
    if (found >= 0) {
      mapping[field] = found;
      used.add(found);
    }
  }
  return mapping;
}

/** Finds the most likely header row in the first rows of a sheet. */
export function findHeaderRow(rows: string[][]): { index: number; mapping: ColumnMapping } {
  let best = { index: 0, mapping: {} as ColumnMapping, score: -1 };
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const mapping = detectColumns(rows[i]);
    const score =
      Object.keys(mapping).length +
      (mapping.invoice_no !== undefined ? 3 : 0) +
      (mapping.supplier_gstin !== undefined ? 3 : 0);
    if (score > best.score) best = { index: i, mapping, score };
  }
  return { index: best.index, mapping: best.mapping };
}

/** Normalizes IMS action/status values from portal JSON, Excel, or CSV files. */
export function normalizeImsAction(raw: unknown): 'accept' | 'reject' | 'pending' | undefined {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return undefined;
  if (s === 'a' || s === 'acc' || s === 'accept' || s === 'accepted') return 'accept';
  if (s === 'r' || s === 'rej' || s === 'reject' || s === 'rejected') return 'reject';
  if (s === 'p' || s === 'pen' || s === 'pend' || s === 'pending' || s === 'kept pending' || s === 'keep pending') {
    return 'pending';
  }
  return undefined;
}

export function rowsToDocs(
  rows: string[][],
  headerIndex: number,
  mapping: ColumnMapping,
  source: ReconSource,
  sourceFile: string,
): ReconDoc[] {
  const docs: ReconDoc[] = [];
  const get = (row: string[], field: ReconField): string => {
    const idx = mapping[field];
    return idx === undefined ? '' : String(row[idx] ?? '').trim();
  };
  const isPortalSource = source !== 'books';
  for (let i = headerIndex + 1; i < rows.length; i++) {
    const row = rows[i];
    const invoiceNo = get(row, 'invoice_no');
    const gstin = get(row, 'supplier_gstin');
    if (!invoiceNo && !gstin) continue;
    if (/^(total|grand total|sub total)/i.test(invoiceNo)) continue;
    const docTypeText = get(row, 'doc_type');
    const docType = docTypeText ? detectDocType(docTypeText) : detectDocType(invoiceNo);
    const amountOf = (field: ReconField): number => {
      const parsed = parseAmount(get(row, field));
      return isPortalSource ? signedPortalAmount(parsed, docType) : parsed;
    };
    const rawIms = get(row, 'ims_action');
    docs.push(
      makeDoc({
        source,
        source_file: sourceFile,
        doc_type: docType,
        supplier_gstin: gstin,
        supplier_name: get(row, 'supplier_name'),
        recipient_gstin: get(row, 'recipient_gstin'),
        invoice_no: invoiceNo,
        invoice_date: get(row, 'invoice_date'),
        taxable_value: amountOf('taxable_value'),
        cgst: amountOf('cgst'),
        sgst: amountOf('sgst'),
        igst: amountOf('igst'),
        cess: amountOf('cess'),
        total_tax: amountOf('total_tax'),
        total_value: amountOf('total_value'),
        ims_action_in_file: isPortalSource ? normalizeImsAction(rawIms) : (rawIms || undefined),
      }),
    );
  }
  return docs;
}

// ---------------------------------------------------------------------------
// Portal JSON (GSTR-2A / 2B / IMS download shapes + plain arrays)
// ---------------------------------------------------------------------------

interface PortalInv {
  inum?: string;
  idt?: string;
  val?: number;
  txval?: number;
  iamt?: number;
  camt?: number;
  samt?: number;
  csamt?: number;
  typ?: string;
  [k: string]: unknown;
}

function signedPortalAmount(value: number, docType: ReconDocType): number {
  if (docType !== 'credit_note') return value;
  return value === 0 ? 0 : -Math.abs(value);
}

function extractImsAction(obj: Record<string, unknown>): 'accept' | 'reject' | 'pending' | undefined {
  return normalizeImsAction(
    obj.ims_action ??
      obj.imsAction ??
      obj.ims_status ??
      obj.imsStatus ??
      obj.action ??
      obj.actn ??
      obj.rec_action ??
      obj.status,
  );
}

function portalInvToDoc(
  inv: PortalInv,
  ctin: string,
  name: string,
  docType: ReconDocType,
  sourceFile: string,
  recipientGstin: string,
): ReconDoc {
  return makeDoc({
    source: 'portal',
    source_file: sourceFile,
    doc_type: docType,
    supplier_gstin: ctin,
    supplier_name: name,
    recipient_gstin: recipientGstin,
    invoice_no: String(inv.inum ?? inv.nt_num ?? inv.doc_num ?? ''),
    invoice_date: String(inv.idt ?? inv.nt_dt ?? inv.doc_dt ?? ''),
    taxable_value: signedPortalAmount(parseAmount(inv.txval), docType),
    cgst: signedPortalAmount(parseAmount(inv.camt), docType),
    sgst: signedPortalAmount(parseAmount(inv.samt), docType),
    igst: signedPortalAmount(parseAmount(inv.iamt), docType),
    cess: signedPortalAmount(parseAmount(inv.csamt), docType),
    total_value: signedPortalAmount(parseAmount(inv.val), docType),
    ims_action_in_file: extractImsAction(inv),
  });
}

/**
 * Parses GST portal JSON: GSTR-2B ({data:{docdata:{b2b,cdnr,...}}}),
 * GSTR-2A ({b2b, cdn, ...}), IMS downloads, or a plain array of bill objects.
 */
export function parsePortalJson(data: unknown, sourceFile: string): ReconDoc[] {
  const docs: ReconDoc[] = [];
  if (Array.isArray(data)) {
    for (const item of data as Array<Record<string, unknown>>) {
      if (!item || typeof item !== 'object') continue;
      const docType = detectDocType(String(item.doc_type ?? item.type ?? item.invoice_no ?? ''));
      const tax = signedPortalAmount(parseAmount(item.tax ?? item.total_tax), docType);
      docs.push(
        makeDoc({
          source: 'portal',
          source_file: sourceFile,
          doc_type: docType,
          supplier_gstin: String(item.supplier_gstin ?? item.ctin ?? item.gstin ?? ''),
          supplier_name: String(item.supplier_name ?? item.name ?? ''),
          recipient_gstin: String(item.recipient_gstin ?? ''),
          invoice_no: String(item.invoice_no ?? item.inum ?? item.bill_no ?? ''),
          invoice_date: String(item.invoice_date ?? item.idt ?? item.date ?? ''),
          taxable_value: signedPortalAmount(parseAmount(item.taxable_value ?? item.txval), docType),
          cgst: signedPortalAmount(parseAmount(item.cgst ?? item.camt), docType),
          sgst: signedPortalAmount(parseAmount(item.sgst ?? item.samt), docType),
          igst: signedPortalAmount(parseAmount(item.igst ?? item.iamt), docType),
          cess: signedPortalAmount(parseAmount(item.cess ?? item.csamt), docType),
          total_tax: tax,
          total_value: signedPortalAmount(parseAmount(item.total_value ?? item.val), docType),
          ims_action_in_file: extractImsAction(item),
        }),
      );
    }
    return docs.filter((d) => d.invoice_no || d.supplier_gstin);
  }

  const root = (data ?? {}) as Record<string, unknown>;
  const inner = ((root.data as Record<string, unknown>) ?? root) as Record<string, unknown>;
  const recipientGstin = String(inner.gstin ?? root.gstin ?? '');
  const docdata = ((inner.docdata as Record<string, unknown>) ?? inner) as Record<string, unknown>;

  const walkSuppliers = (list: unknown, docType: ReconDocType, itemsKey: string) => {
    if (!Array.isArray(list)) return;
    for (const sup of list as Array<Record<string, unknown>>) {
      const ctin = String(sup.ctin ?? '');
      const name = String(sup.trdnm ?? sup.name ?? '');
      const items = (sup[itemsKey] ?? sup.inv ?? sup.nt ?? sup.docs) as PortalInv[] | undefined;
      if (!Array.isArray(items)) continue;
      for (const inv of items) {
        let dt = docType;
        const ntty = String(inv.ntty ?? inv.typ ?? '').toUpperCase();
        if (ntty === 'C' || ntty === 'CR') dt = 'credit_note';
        if (ntty === 'D' || ntty === 'DR') dt = 'debit_note';
        docs.push(portalInvToDoc(inv, ctin, name, dt, sourceFile, recipientGstin));
      }
    }
  };

  walkSuppliers(docdata.b2b, 'invoice', 'inv');
  walkSuppliers(docdata.b2ba, 'invoice', 'inv');
  walkSuppliers(docdata.cdnr, 'credit_note', 'nt');
  walkSuppliers(docdata.cdnra, 'credit_note', 'nt');
  walkSuppliers(docdata.cdn, 'credit_note', 'nt');
  walkSuppliers(docdata.ims, 'invoice', 'inv');
  // Flat IMS-style arrays sometimes sit at the top level.
  if (docs.length === 0 && Array.isArray(inner.docs)) {
    return parsePortalJson(inner.docs, sourceFile);
  }
  return docs.filter((d) => d.invoice_no || d.supplier_gstin);
}

export interface ParsedFile {
  docs: ReconDoc[];
  headers: string[];
  header_index: number;
  mapping: ColumnMapping;
  rows: string[][];
  kind: 'json' | 'delimited';
  warnings: string[];
}

/** Parses one uploaded file's text content (JSON or CSV/TSV/semicolon). */
export function parseReconFileText(
  fileName: string,
  text: string,
  source: ReconSource,
  mappingOverride?: ColumnMapping,
): ParsedFile {
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const docs = parsePortalJson(JSON.parse(trimmed), fileName).map((d) => ({ ...d, source }));
      return { docs, headers: [], header_index: 0, mapping: {}, rows: [], kind: 'json', warnings: [] };
    } catch {
      return { docs: [], headers: [], header_index: 0, mapping: {}, rows: [], kind: 'json', warnings: [`${fileName}: could not parse JSON`] };
    }
  }
  const rows = parseDelimited(text);
  const found = findHeaderRow(rows);
  const mapping = mappingOverride && Object.keys(mappingOverride).length > 0 ? mappingOverride : found.mapping;
  const docs = rowsToDocs(rows, found.index, mapping, source, fileName);
  const warnings: string[] = [];
  if (mapping.invoice_no === undefined) warnings.push(`${fileName}: invoice number column not detected`);
  if (mapping.supplier_gstin === undefined) warnings.push(`${fileName}: supplier GSTIN column not detected`);
  return {
    docs,
    headers: rows[found.index] ?? [],
    header_index: found.index,
    mapping,
    rows,
    kind: 'delimited',
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 3) return 99;
  const dp: number[] = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

function docKey(d: ReconDoc, opts?: { clean?: boolean; stripFy?: boolean }): string {
  return `${d.supplier_gstin}|${cleanInvoiceNoForMatch(d.invoice_no, opts)}|${d.doc_type}`;
}

function isTaxHeadMismatch(a: ReconDoc, b: ReconDoc, tol: number): boolean {
  const aIgst = Math.abs(a.igst);
  const bIgst = Math.abs(b.igst);
  const aLocal = Math.abs(a.cgst) + Math.abs(a.sgst);
  const bLocal = Math.abs(b.cgst) + Math.abs(b.sgst);
  // Only compare tax heads when both documents provide a CGST/SGST/IGST breakdown
  if (aIgst + aLocal <= 0.01 || bIgst + bLocal <= 0.01) return false;
  const igstSplitSwap = (aIgst > tol && bLocal > tol && bIgst <= tol) || (bIgst > tol && aLocal > tol && aIgst <= tol);
  if (igstSplitSwap) return true;
  if (Math.abs(a.igst - b.igst) > tol || Math.abs(a.cgst - b.cgst) > tol || Math.abs(a.sgst - b.sgst) > tol) {
    return true;
  }
  return false;
}

function isExactAmount(a: ReconDoc, b: ReconDoc): boolean {
  return Math.abs(a.taxable_value - b.taxable_value) <= 0.01 && Math.abs(a.total_tax - b.total_tax) <= 0.01;
}

function amountsEqual(a: ReconDoc, b: ReconDoc, tol: number): boolean {
  return Math.abs(a.taxable_value - b.taxable_value) <= tol && Math.abs(a.total_tax - b.total_tax) <= tol;
}

function smartChecks(doc: ReconDoc, opts: ReconOptions): string[] {
  const checks: string[] = [];
  if (doc.supplier_gstin && !isValidGstinFormat(doc.supplier_gstin)) {
    checks.push(`Invalid supplier GSTIN format: ${doc.supplier_gstin}`);
  }
  if (!doc.supplier_gstin) checks.push('Supplier GSTIN missing');
  if (
    opts.company_gstin &&
    doc.recipient_gstin &&
    doc.recipient_gstin !== opts.company_gstin.toUpperCase()
  ) {
    checks.push(`Recipient GSTIN ${doc.recipient_gstin} is not your GSTIN — wrong-GSTIN document`);
  }
  const pFrom = (opts.period_from || '').slice(0, 7);
  const pTo = (opts.period_to || '').slice(0, 7);
  if (doc.period && pFrom && doc.period < pFrom) {
    checks.push(`Document period ${doc.period} is before selected range`);
  }
  if (doc.period && pTo && doc.period > pTo) {
    checks.push(`Document period ${doc.period} is after selected range`);
  }
  if (!doc.invoice_no) checks.push('Invoice number missing');
  if (!doc.invoice_date) checks.push('Invoice date missing/unreadable');
  // s.16(4): ITC for a document cannot be claimed after 30 Nov following
  // its FY. Warn when the period under reconciliation is past that month.
  const referencePeriod = (opts.period_to || opts.current_period || '').slice(0, 7);
  if (doc.doc_type !== 'credit_note' && referencePeriod && doc.invoice_date) {
    const deadline = itcClaimDeadline(doc.invoice_date);
    if (deadline && referencePeriod > deadline.slice(0, 7)) {
      checks.push(
        `ITC time limit u/s 16(4) expired on ${deadline} (30 Nov following the invoice FY) — ITC on this document cannot be claimed now if not already claimed`,
      );
    }
  }
  if (normalizeImsAction(doc.ims_action_in_file) === 'reject') {
    checks.push('Rejected in IMS — ITC must not be claimed on this document');
  } else if (normalizeImsAction(doc.ims_action_in_file) === 'pending') {
    checks.push('Kept pending in IMS — not in GSTR-2B yet, hold ITC until accepted');
  }
  return checks;
}

function imsSuggestion(row: {
  status: ReconStatus;
  portal: ReconDoc | null;
  checks: string[];
  tax_diff: number;
  date_diff_days: number;
}): ImsSuggestion {
  if (!row.portal) return { action: 'na', reason: 'Not on portal — nothing to action in IMS' };
  if (row.checks.some((c) => c.includes('not your GSTIN'))) {
    return { action: 'reject', reason: 'Document issued to a different GSTIN' };
  }
  if (row.status === 'ims_rejected' || normalizeImsAction(row.portal.ims_action_in_file) === 'reject') {
    return {
      action: 'reject',
      reason: 'Already rejected in IMS — do not claim ITC. If the supply is genuine, get the supplier to amend/re-report it and accept it in IMS before claiming.',
    };
  }
  if (
    (row.status === 'matched' || row.status === 'minor_diff') &&
    (!row.portal.supplier_gstin || row.checks.some((c) => c.includes('Supplier GSTIN missing')))
  ) {
    return { action: 'pending', reason: 'Supplier GSTIN is missing — verify the supplier before accepting or claiming ITC' };
  }
  switch (row.status) {
    case 'matched':
      return { action: 'accept', reason: 'Matches purchase register' };
    case 'minor_diff':
      return { action: 'accept', reason: 'Matches within allowed tolerance — review minor difference' };
    case 'duplicate':
      return { action: 'reject', reason: 'Duplicate document on portal' };
    case 'tax_head_mismatch':
      return { action: 'pending', reason: 'IGST vs CGST/SGST tax head differs — keep pending and verify place of supply' };
    case 'date_mismatch':
      return { action: 'pending', reason: `Invoice date differs by ${Math.abs(row.date_diff_days)} day(s) — keep pending and verify` };
    case 'amount_mismatch':
      return {
        action: 'pending',
        reason: `Amount differs from books by ₹${Math.abs(row.tax_diff).toFixed(2)} tax — reject or keep pending until amended`,
      };
    case 'missing_in_books':
      return { action: 'pending', reason: 'Not in purchase register — keep pending or reject if goods/services not received' };
    case 'suggested':
      return { action: 'pending', reason: 'Close match in books needs confirmation — keep pending' };
    case 'only_in_one_source':
      return { action: 'pending', reason: 'Present in only one source — keep pending and verify supplier filing' };
    default:
      return { action: 'pending', reason: 'Review manually' };
  }
}

export function computeItcAvailability(row: {
  status: ReconStatus;
  portal: ReconDoc | null;
  books: ReconDoc | null;
  ims: ImsSuggestion;
  checks: string[];
}): ItcAvailability {
  if (row.checks.some((c) => c.includes('not your GSTIN')) || row.ims.action === 'reject') return 'not_to_claim';
  if (row.status === 'duplicate' || row.status === 'ims_rejected') return 'not_to_claim';
  // A document already rejected in IMS is out of GSTR-2B: never claimable,
  // whatever the books say.
  if (row.portal && normalizeImsAction(row.portal.ims_action_in_file) === 'reject') return 'not_to_claim';
  if (row.status === 'matched' || row.status === 'minor_diff') {
    // No supplier GSTIN on the portal doc (or flagged missing) = supplier
    // identity unverified: hold, do not claim.
    if (!row.portal?.supplier_gstin || row.checks.some((c) => c.includes('Supplier GSTIN missing'))) return 'hold';
    // Kept pending in IMS = not in 2B yet: hold until accepted.
    if (row.portal && normalizeImsAction(row.portal.ims_action_in_file) === 'pending') return 'hold';
    return 'claimable';
  }
  if (row.status === 'missing_in_portal') return 'hold';
  if (!row.portal && row.books) return 'hold';
  return 'hold';
}

export function summarizeRecon(
  rows: ReconRow[],
  totalPortal?: number,
  totalBooks?: number,
): { summary: ReconSummary; vendors: VendorSummary[] } {
  const count = (s: ReconStatus) => rows.filter((r) => r.status === s).length;
  const matchedCount = count('matched');
  const minorCount = count('minor_diff');
  const portalCount = totalPortal ?? rows.filter((r) => Boolean(r.portal || r.gstr2b || r.gstr2a)).length;
  const booksCount = totalBooks ?? rows.filter((r) => Boolean(r.books)).length;
  const totalUnique = rows.length;
  const matchPct = totalUnique > 0 ? round2(((matchedCount + minorCount) / totalUnique) * 100) : 0;

  const portalTax = round2(rows.reduce((s, r) => s + (r.portal?.total_tax ?? 0), 0));
  const booksTax = round2(rows.reduce((s, r) => s + (r.books?.total_tax ?? 0), 0));
  const matchedTax = round2(
    rows
      .filter((r) => r.status === 'matched' || r.status === 'minor_diff')
      .reduce((s, r) => s + (r.portal?.total_tax ?? r.gstr2b?.total_tax ?? r.gstr2a?.total_tax ?? 0), 0),
  );
  const notToClaimTax = round2(
    rows
      .filter((r) => r.itc_availability === 'not_to_claim')
      .reduce((s, r) => s + (r.portal?.total_tax ?? r.books?.total_tax ?? r.gstr2a?.total_tax ?? 0), 0),
  );
  const rowAtRiskTax = (r: ReconRow): number =>
    r.status === 'amount_mismatch'
      ? Math.abs(r.tax_diff)
      : (r.portal?.total_tax ?? r.books?.total_tax ?? r.gstr2a?.total_tax ?? 0);

  const atRiskTax = round2(
    rows
      .filter((r) => r.status !== 'matched' && r.status !== 'minor_diff' && r.itc_availability !== 'not_to_claim')
      .reduce((s, r) => s + rowAtRiskTax(r), 0),
  );

  const cfRows = rows.filter((r) => r.is_carry_forward);
  const cfResolved = cfRows.filter((r) => r.status === 'matched' || r.status === 'minor_diff').length;

  const summary: ReconSummary = {
    total_portal: portalCount,
    total_books: booksCount,
    matched: matchedCount,
    minor_diff: minorCount,
    amount_mismatch: count('amount_mismatch'),
    date_mismatch: count('date_mismatch'),
    tax_head_mismatch: count('tax_head_mismatch'),
    missing_in_books: count('missing_in_books'),
    missing_in_portal: count('missing_in_portal'),
    only_in_one_source: count('only_in_one_source'),
    duplicate: count('duplicate'),
    ims_rejected: count('ims_rejected'),
    suggested: count('suggested'),
    credit_debit_notes: rows.filter((r) => {
      const d = r.portal ?? r.books ?? r.gstr2a ?? r.gstr2b;
      return d && d.doc_type !== 'invoice';
    }).length,
    match_pct: matchPct,
    portal_tax: portalTax,
    books_tax: booksTax,
    total_itc: portalTax || booksTax,
    matched_tax: matchedTax,
    at_risk_tax: atRiskTax,
    not_to_claim_tax: notToClaimTax,
    cf_total: cfRows.length,
    cf_resolved: cfResolved,
    cf_pending: cfRows.length - cfResolved,
    ims_accept: rows.filter((r) => r.ims.action === 'accept').length,
    ims_reject: rows.filter((r) => r.ims.action === 'reject').length,
    ims_pending: rows.filter((r) => r.ims.action === 'pending').length,
  };

  const vendorMap = new Map<string, VendorSummary>();
  for (const r of rows) {
    const doc = r.portal ?? r.books ?? r.gstr2a ?? r.gstr2b;
    if (!doc) continue;
    const key = doc.supplier_gstin || doc.supplier_name || 'UNKNOWN';
    const v =
      vendorMap.get(key) ??
      ({
        supplier_gstin: doc.supplier_gstin,
        supplier_name: doc.supplier_name,
        docs: 0,
        matched: 0,
        issues: 0,
        portal_tax: 0,
        books_tax: 0,
        tax_diff: 0,
        at_risk_tax: 0,
        not_to_claim_tax: 0,
      } as VendorSummary);
    v.docs++;
    const isClean = r.status === 'matched' || r.status === 'minor_diff';
    if (isClean) v.matched++;
    else v.issues++;
    v.portal_tax = round2(v.portal_tax + (r.portal?.total_tax ?? 0));
    v.books_tax = round2(v.books_tax + (r.books?.total_tax ?? 0));
    v.tax_diff = round2(v.portal_tax - v.books_tax);
    const rowTax = r.portal?.total_tax ?? r.books?.total_tax ?? r.gstr2a?.total_tax ?? 0;
    if (r.itc_availability === 'not_to_claim') {
      v.not_to_claim_tax = round2(v.not_to_claim_tax + rowTax);
    } else if (!isClean) {
      v.at_risk_tax = round2(v.at_risk_tax + rowAtRiskTax(r));
    }
    if (!v.supplier_name && doc.supplier_name) v.supplier_name = doc.supplier_name;
    vendorMap.set(key, v);
  }

  const vendors = [...vendorMap.values()].sort(
    (a, b) => b.at_risk_tax - a.at_risk_tax || b.issues - a.issues || a.supplier_name.localeCompare(b.supplier_name),
  );
  return { summary, vendors };
}

export function reconcile(portalDocs: ReconDoc[], bookDocs: ReconDoc[], opts: ReconOptions = {}): ReconResult {
  const mode: ReconMode = opts.mode ?? '2B_vs_PR';
  const ignoreAmt = opts.ignore_amount_diff !== false;
  const tol = ignoreAmt ? Math.max(0, opts.tolerance ?? 1) : 0;
  const ignoreDate = opts.ignore_date_diff === true;
  const dateTolDays = ignoreDate ? Math.max(0, opts.date_tolerance_days ?? 0) : 0;
  const cleanOpts = { clean: opts.clean_invoice_no !== false, stripFy: opts.strip_fy_suffix === true };
  const allowPan = opts.pan_level_match !== false;
  const allowSuggest = opts.suggest_matches !== false;

  const is2A2B = mode === '2A_vs_2B';
  const isThreeWay = mode === '2A_vs_2B_vs_PR';

  // Decide primary left (portal) and right (books) lists by mode
  const rawLeft = is2A2B ? (opts.gstr2a_docs ?? portalDocs) : isThreeWay ? (opts.gstr2b_docs?.length ? opts.gstr2b_docs : portalDocs) : portalDocs;
  const rawRight = is2A2B ? (opts.gstr2b_docs ?? bookDocs) : bookDocs;
  const aux2A = isThreeWay ? (opts.gstr2a_docs ?? []) : [];

  const currentPeriod = (
    opts.current_period ||
    opts.period_to ||
    rawLeft.map((d) => d.period).filter(Boolean).sort().pop() ||
    ''
  ).slice(0, 7);

  // Carry-forward: merge earlier pending portal docs not already present.
  const portal: ReconDoc[] = [...rawLeft];
  // Only a real supplier GSTIN identifies a document. With a blank GSTIN,
  // invoice "001" from two different suppliers must not suppress each other.
  const presentKeys = new Set(portal.filter((d) => d.supplier_gstin).map((d) => docKey(d, cleanOpts)));
  for (const cf of opts.carry_forward ?? []) {
    if (cf.supplier_gstin && presentKeys.has(docKey(cf, cleanOpts))) continue;
    const age = cf.period && currentPeriod ? Math.max(0, monthsBetween(cf.period, currentPeriod)) : (cf.age_months ?? 0);
    portal.push({
      ...cf,
      age_months: age,
      is_carry_forward: true,
      carry_forward_from: cf.carry_forward_from || opts.carry_forward_from || 'Previous period',
    });
    if (cf.supplier_gstin) presentKeys.add(docKey(cf, cleanOpts));
  }

  const rows: ReconRow[] = [];
  let rowSeq = 0;
  const pushRow = (
    r: Omit<ReconRow, 'id' | 'ims' | 'itc_availability' | 'date_diff_days' | 'tax_head_diff' | 'is_carry_forward' | 'carry_forward_status'> & {
      ims?: ImsSuggestion;
      date_diff_days?: number;
      tax_head_diff?: boolean;
      is_carry_forward?: boolean;
    },
  ) => {
    const dateDiff = r.date_diff_days ?? 0;
    const taxHeadDiff = r.tax_head_diff ?? false;
    const isCf = r.is_carry_forward ?? Boolean(r.portal?.is_carry_forward);
    const cfStatus = isCf
      ? r.status === 'matched' || r.status === 'minor_diff'
        ? 'resolved'
        : 'still_pending'
      : undefined;
    const ims = r.ims ?? imsSuggestion({ ...r, date_diff_days: dateDiff });
    const itc = computeItcAvailability({ status: r.status, portal: r.portal, books: r.books, ims, checks: r.checks });
    const row: ReconRow = {
      ...r,
      id: `row-${++rowSeq}`,
      ims,
      itc_availability: itc,
      date_diff_days: dateDiff,
      tax_head_diff: taxHeadDiff,
      is_carry_forward: isCf,
      ...(cfStatus ? { carry_forward_status: cfStatus } : {}),
    };
    rows.push(row);
    return row;
  };

  // Duplicate detection within each side. A document is a duplicate only
  // when supplier GSTIN + invoice number + doc type AND amount AND date
  // agree (date may be missing on one copy). Invoice "001" from two
  // different suppliers — or the same supplier reusing a number on another
  // date for another amount — is NOT a duplicate.
  const markDuplicates = (docs: ReconDoc[]): Set<string> => {
    const seen = new Map<string, ReconDoc[]>();
    const dupIds = new Set<string>();
    for (const d of docs) {
      if (!d.supplier_gstin) continue; // supplier unknown: cannot call it a duplicate
      if (!cleanInvoiceNoForMatch(d.invoice_no, cleanOpts)) continue;
      const key = docKey(d, cleanOpts);
      const earlier = seen.get(key) ?? [];
      const isDup = earlier.some(
        (e) =>
          Math.abs(e.taxable_value - d.taxable_value) <= 1 &&
          Math.abs(e.total_tax - d.total_tax) <= 1 &&
          (!e.invoice_date || !d.invoice_date || e.invoice_date === d.invoice_date),
      );
      if (isDup) dupIds.add(d.id);
      else {
        earlier.push(d);
        seen.set(key, earlier);
      }
    }
    return dupIds;
  };
  const portalDup = markDuplicates(portal);
  const booksDup = markDuplicates(rawRight);

  const booksPool = rawRight.filter((d) => !booksDup.has(d.id));
  const usedBooks = new Set<string>();
  const unmatchedPortal: ReconDoc[] = [];

  const tryMatch = (predicate: (b: ReconDoc) => boolean): ReconDoc | undefined =>
    booksPool.find((b) => !usedBooks.has(b.id) && predicate(b));

  // Optional 2A lookup map for 3-way reconciliation
  const aux2AMap = new Map<string, ReconDoc>();
  const used2A = new Set<string>();
  for (const d of aux2A) {
    if (!d.supplier_gstin) continue; // blank GSTIN cannot identify a supplier's document
    const k = docKey(d, cleanOpts);
    if (!aux2AMap.has(k)) aux2AMap.set(k, d);
  }
  const pick2A = (p: ReconDoc | null, b: ReconDoc | null): ReconDoc | null => {
    if (!isThreeWay) return undefined as unknown as null;
    for (const ref of [p, b]) {
      if (!ref || !ref.supplier_gstin) continue;
      const hit = aux2AMap.get(docKey(ref, cleanOpts));
      if (hit && !used2A.has(hit.id)) {
        used2A.add(hit.id);
        return hit;
      }
    }
    return null;
  };

  const classifyMatch = (
    p: ReconDoc,
    b: ReconDoc,
    matchType: ReconRow['match_type'],
  ): { status: ReconStatus; reason: string; dateDiff: number; taxHeadDiff: boolean } => {
    const exactAmt = isExactAmount(p, b);
    const withinAmtTol = amountsEqual(p, b, tol);
    const taxHeadDiff = isTaxHeadMismatch(p, b, Math.max(tol, 0.01));
    const dateDiff = daysBetweenDates(p.invoice_date, b.invoice_date);
    const absDateDiff = Math.abs(dateDiff);
    const dateHasBoth = Boolean(p.invoice_date && b.invoice_date);
    const dateDiffers = dateHasBoth && absDateDiff > 0;
    const withinDateTol = ignoreDate && absDateDiff <= dateTolDays;

    if (!withinAmtTol) {
      return {
        status: 'amount_mismatch',
        reason:
          matchType === 'pan'
            ? 'Matched on PAN + invoice no., amounts differ beyond tolerance'
            : 'Invoice matched, amounts differ beyond tolerance',
        dateDiff,
        taxHeadDiff,
      };
    }
    if (taxHeadDiff) {
      return {
        status: 'tax_head_mismatch',
        reason: 'Total tax matches, but IGST vs CGST/SGST tax head differs',
        dateDiff,
        taxHeadDiff: true,
      };
    }
    if (dateDiffers && !withinDateTol) {
      return {
        status: 'date_mismatch',
        reason: `Amounts match, invoice date differs by ${absDateDiff} day(s) (limit: ${dateTolDays})`,
        dateDiff,
        taxHeadDiff: false,
      };
    }
    if (!exactAmt && withinAmtTol) {
      const amtGap = round2(Math.abs(p.total_tax - b.total_tax) || Math.abs(p.taxable_value - b.taxable_value));
      return {
        status: 'minor_diff',
        reason: `Within tolerance (₹${amtGap.toFixed(2)} diff, limit ₹${tol.toFixed(2)})`,
        dateDiff,
        taxHeadDiff: false,
      };
    }
    if (dateDiffers && withinDateTol) {
      return {
        status: 'minor_diff',
        reason: `Date differs by ${absDateDiff} day(s) (within ${dateTolDays}-day tolerance)`,
        dateDiff,
        taxHeadDiff: false,
      };
    }
    return {
      status: 'matched',
      reason:
        matchType === 'pan'
          ? 'Matched on PAN + invoice number (supplier GSTIN state differs)'
          : is2A2B
            ? 'GSTR-2A and GSTR-2B agree'
            : 'GSTIN, invoice number and amounts agree',
      dateDiff,
      taxHeadDiff: false,
    };
  };

  for (const p of portal) {
    const checks = smartChecks(p, opts);
    if (portalDup.has(p.id)) {
      pushRow({
        status: 'duplicate',
        portal: p,
        books: null,
        ...(is2A2B ? { gstr2a: p, gstr2b: null } : {}),
        ...(isThreeWay ? { gstr2b: p, gstr2a: pick2A(p, null) } : {}),
        match_type: 'none',
        match_score: 0,
        reason: `Same supplier GSTIN + invoice number + date + amount appears more than once in ${is2A2B ? 'GSTR-2A' : 'portal files'}`,
        checks: [...checks, 'Duplicate in portal data'],
        age_months: p.age_months ?? 0,
        taxable_diff: 0,
        tax_diff: 0,
      });
      continue;
    }

    const pNorm = cleanInvoiceNoForMatch(p.invoice_no, cleanOpts);
    // Tier 1: exact GSTIN + invoice + doc type. A blank GSTIN on both sides
    // is NOT a match — invoice "001" with no supplier identity could be any
    // supplier, so it stays unmatched/review and ITC is never claimable.
    let match = p.supplier_gstin
      ? tryMatch(
          (b) =>
            b.supplier_gstin === p.supplier_gstin &&
            cleanInvoiceNoForMatch(b.invoice_no, cleanOpts) === pNorm &&
            b.doc_type === p.doc_type,
        )
      : undefined;
    let matchType: ReconRow['match_type'] = 'exact';
    let score = 100;
    // Tier 2: same PAN (different state GSTIN) + invoice.
    if (!match && allowPan && panFromGstin(p.supplier_gstin)) {
      match = tryMatch(
        (b) =>
          panFromGstin(b.supplier_gstin) === panFromGstin(p.supplier_gstin) &&
          cleanInvoiceNoForMatch(b.invoice_no, cleanOpts) === pNorm &&
          b.doc_type === p.doc_type,
      );
      matchType = 'pan';
      score = 90;
    }

    if (match) {
      usedBooks.add(match.id);
      const cls = classifyMatch(p, match, matchType);
      // Already rejected in IMS: pair it with the books entry for review,
      // but it is not "matched" and ITC is not claimable.
      const imsRejected = normalizeImsAction(p.ims_action_in_file) === 'reject';
      pushRow({
        status: imsRejected ? 'ims_rejected' : cls.status,
        portal: p,
        books: is2A2B ? null : match,
        ...(is2A2B ? { gstr2a: p, gstr2b: match } : {}),
        ...(isThreeWay ? { gstr2b: p, gstr2a: pick2A(p, match) } : {}),
        match_type: matchType,
        match_score: score,
        reason: imsRejected
          ? 'Found in purchase register, but this document was REJECTED in IMS — ITC must not be claimed'
          : cls.reason,
        checks: cls.status === 'tax_head_mismatch' ? [...checks, 'Tax head mismatch (IGST vs CGST/SGST)'] : checks,
        age_months: p.age_months ?? 0,
        taxable_diff: round2(p.taxable_value - match.taxable_value),
        tax_diff: round2(p.total_tax - match.total_tax),
        date_diff_days: cls.dateDiff,
        tax_head_diff: cls.taxHeadDiff,
      });
    } else {
      unmatchedPortal.push(p);
    }
  }

  // Tier 3: close-match suggestions for the leftovers (NEVER auto-accepted).
  const stillUnmatched: ReconDoc[] = [];
  for (const p of unmatchedPortal) {
    if (!allowSuggest || normalizeImsAction(p.ims_action_in_file) === 'reject') {
      stillUnmatched.push(p);
      continue;
    }
    const pNorm = cleanInvoiceNoForMatch(p.invoice_no, cleanOpts);
    let best: { doc: ReconDoc; score: number; why: string } | null = null;
    for (const b of booksPool) {
      if (usedBooks.has(b.id) || b.doc_type !== p.doc_type) continue;
      const sameGstin = p.supplier_gstin !== '' && b.supplier_gstin === p.supplier_gstin;
      const samePan = allowPan && panFromGstin(b.supplier_gstin) !== '' && panFromGstin(b.supplier_gstin) === panFromGstin(p.supplier_gstin);
      // GSTIN blank on both sides: only an exact invoice + amount + date
      // agreement may be *suggested* for manual review — never matched,
      // never claimable (supplier identity is unverified).
      const bothBlankGstin = !p.supplier_gstin && !b.supplier_gstin;
      if (!sameGstin && !samePan && !bothBlankGstin) continue;
      const dist = editDistance(pNorm, cleanInvoiceNoForMatch(b.invoice_no, cleanOpts));
      const amtClose = Math.abs(p.taxable_value - b.taxable_value) <= Math.max(tol, Math.abs(p.taxable_value) * 0.01);
      const taxClose = Math.abs(p.total_tax - b.total_tax) <= tol;
      const sameDate = Boolean(p.invoice_date && p.invoice_date === b.invoice_date);
      if (bothBlankGstin && !(dist === 0 && amtClose && taxClose && sameDate)) continue;
      let score = 0;
      const why: string[] = [];
      if (dist > 0 && dist <= 2) {
        score += 50 - dist * 10;
        why.push(`invoice number differs by ${dist} character${dist > 1 ? 's' : ''}`);
      }
      if (amtClose && taxClose) {
        score += 40;
        why.push('amounts agree');
      }
      if (sameDate) {
        score += 10;
        why.push('same date');
      }
      if (bothBlankGstin) {
        why.push('but supplier GSTIN is missing on both sides — verify the supplier before claiming ITC');
      }
      if (score >= 50 && (!best || score > best.score)) best = { doc: b, score, why: why.join(', ') };
    }
    if (best) {
      usedBooks.add(best.doc.id);
      pushRow({
        status: 'suggested',
        portal: p,
        books: is2A2B ? null : best.doc,
        ...(is2A2B ? { gstr2a: p, gstr2b: best.doc } : {}),
        ...(isThreeWay ? { gstr2b: p, gstr2a: pick2A(p, best.doc) } : {}),
        match_type: 'close',
        match_score: Math.min(95, best.score),
        reason: `Possible match: ${best.why}`,
        checks: [
          ...smartChecks(p, opts),
          ...(!best.doc.supplier_gstin && p.supplier_gstin
            ? ['Supplier GSTIN missing in purchase register — verify supplier before claiming ITC']
            : []),
        ],
        age_months: p.age_months ?? 0,
        taxable_diff: round2(p.taxable_value - best.doc.taxable_value),
        tax_diff: round2(p.total_tax - best.doc.total_tax),
        date_diff_days: daysBetweenDates(p.invoice_date, best.doc.invoice_date),
        tax_head_diff: isTaxHeadMismatch(p, best.doc, Math.max(tol, 0.01)),
      });
    } else {
      stillUnmatched.push(p);
    }
  }

  for (const p of stillUnmatched) {
    const matched2A = isThreeWay ? pick2A(p, null) : null;
    const imsRejected = normalizeImsAction(p.ims_action_in_file) === 'reject';
    pushRow({
      status: imsRejected ? 'ims_rejected' : is2A2B ? 'only_in_one_source' : 'missing_in_books',
      portal: p,
      books: null,
      ...(is2A2B ? { gstr2a: p, gstr2b: null } : {}),
      ...(isThreeWay ? { gstr2b: p, gstr2a: matched2A } : {}),
      match_type: 'none',
      match_score: 0,
      reason: imsRejected
        ? 'REJECTED in IMS and not in purchase register — ITC must not be claimed'
        : is2A2B
          ? 'In GSTR-2A only — not present in GSTR-2B'
          : isThreeWay && matched2A
            ? 'In GSTR-2A & 2B, missing in Purchase Register'
            : 'On portal but not found in purchase register',
      checks: smartChecks(p, opts),
      age_months: p.age_months ?? 0,
      taxable_diff: p.taxable_value,
      tax_diff: p.total_tax,
    });
  }

  for (const b of rawRight) {
    if (usedBooks.has(b.id)) continue;
    const isDup = booksDup.has(b.id);
    const matched2A = isThreeWay ? pick2A(null, b) : null;
    pushRow({
      status: isDup ? 'duplicate' : is2A2B ? 'only_in_one_source' : 'missing_in_portal',
      portal: is2A2B ? b : null,
      books: is2A2B ? null : b,
      ...(is2A2B ? { gstr2a: null, gstr2b: b } : {}),
      ...(isThreeWay ? { gstr2b: null, gstr2a: matched2A } : {}),
      match_type: 'none',
      match_score: 0,
      reason: isDup
        ? `Same supplier GSTIN + invoice number + date + amount appears more than once in ${is2A2B ? 'GSTR-2B' : 'purchase register'}`
        : is2A2B
          ? 'In GSTR-2B only — not present in GSTR-2A'
          : isThreeWay && matched2A
            ? 'In GSTR-2A & PR, missing in GSTR-2B'
            : 'In purchase register but not on portal — supplier may not have filed',
      checks: [...smartChecks(b, opts), ...(isDup ? ['Duplicate in books'] : [])],
      age_months: b.age_months ?? 0,
      taxable_diff: is2A2B ? b.taxable_value : -b.taxable_value,
      tax_diff: is2A2B ? b.total_tax : -b.total_tax,
    });
  }

  // In 3-way mode, add any remaining GSTR-2A-only documents
  if (isThreeWay) {
    for (const d of aux2A) {
      if (used2A.has(d.id)) continue;
      pushRow({
        status: 'only_in_one_source',
        portal: null,
        books: null,
        gstr2a: d,
        gstr2b: null,
        match_type: 'none',
        match_score: 0,
        reason: 'In GSTR-2A only — missing in both GSTR-2B and Purchase Register',
        checks: smartChecks(d, opts),
        age_months: d.age_months ?? 0,
        taxable_diff: d.taxable_value,
        tax_diff: d.total_tax,
      });
    }
  }

  const { summary, vendors } = summarizeRecon(rows, portal.length, is2A2B ? 0 : rawRight.length);
  return { rows, summary, vendors, mode };
}

/** Portal docs still pending in a result — feed into the next recon as carry-forward. */
export function pendingPortalDocs(result: ReconResult): ReconDoc[] {
  const pendingStatuses: ReconStatus[] = [
    'missing_in_books',
    'amount_mismatch',
    'date_mismatch',
    'tax_head_mismatch',
    'suggested',
    'only_in_one_source',
  ];
  return result.rows
    .filter((r) => r.portal && pendingStatuses.includes(r.status))
    .map((r) => ({ ...(r.portal as ReconDoc), is_carry_forward: true }));
}
