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

export type ReconSource = 'portal' | 'books';
export type ReconDocType = 'invoice' | 'credit_note' | 'debit_note';
export type ReconStatus =
  | 'matched'
  | 'amount_mismatch'
  | 'missing_in_books'
  | 'missing_in_portal'
  | 'duplicate'
  | 'suggested';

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
  match_type: 'exact' | 'pan' | 'close' | 'manual' | 'none';
  match_score: number; // 0-100
  reason: string;
  checks: string[];
  ims: ImsSuggestion;
  age_months: number;
  taxable_diff: number;
  tax_diff: number;
}

export interface ReconSummary {
  total_portal: number;
  total_books: number;
  matched: number;
  amount_mismatch: number;
  missing_in_books: number;
  missing_in_portal: number;
  duplicate: number;
  suggested: number;
  portal_tax: number;
  books_tax: number;
  matched_tax: number;
  at_risk_tax: number; // tax on portal docs not cleanly matched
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
}

export interface ReconResult {
  rows: ReconRow[];
  summary: ReconSummary;
  vendors: VendorSummary[];
}

export interface ReconOptions {
  company_gstin?: string;
  period_from?: string; // yyyy-mm
  period_to?: string; // yyyy-mm
  /** Rupee tolerance for treating amounts as equal. Default 1. */
  tolerance?: number;
  /** Pending portal docs from earlier saved recons, for carry-forward. */
  carry_forward?: ReconDoc[];
  /** Current period yyyy-mm used to age carry-forward docs. */
  current_period?: string;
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
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function periodOf(isoDate: string): string {
  return /^\d{4}-\d{2}/.test(isoDate) ? isoDate.slice(0, 7) : '';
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
  supplier_gstin: ['supplier gstin', 'gstin of supplier', 'supplier gstin uin', 'ctin', 'vendor gstin', 'party gstin', 'gstin'],
  supplier_name: ['supplier name', 'trade legal name', 'trade name', 'vendor name', 'party name', 'supplier', 'vendor', 'name of supplier'],
  recipient_gstin: ['recipient gstin', 'gstin of recipient', 'buyer gstin', 'customer gstin'],
  invoice_no: ['invoice number', 'invoice no', 'document number', 'document no', 'bill number', 'bill no', 'note number', 'note no', 'inum', 'nt num', 'voucher number', 'voucher no', 'invoice'],
  invoice_date: ['invoice date', 'document date', 'bill date', 'note date', 'date', 'idt', 'nt dt'],
  doc_type: ['document type', 'doc type', 'type of document', 'invoice type', 'voucher type', 'ntty', 'type'],
  taxable_value: ['taxable value', 'taxable amount', 'taxable', 'assessable value', 'txval', 'value of supply'],
  cgst: ['central tax', 'cgst amount', 'cgst', 'camt'],
  sgst: ['state ut tax', 'state tax', 'sgst amount', 'sgst', 'samt'],
  igst: ['integrated tax', 'igst amount', 'igst', 'iamt'],
  cess: ['cess amount', 'cess', 'csamt'],
  total_tax: ['total tax', 'tax amount', 'gst amount', 'total gst'],
  total_value: ['invoice value', 'total invoice value', 'document value', 'total value', 'bill amount', 'grand total', 'val', 'amount'],
  ims_action: ['ims action', 'action taken', 'action', 'status'],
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
  for (let i = headerIndex + 1; i < rows.length; i++) {
    const row = rows[i];
    const invoiceNo = get(row, 'invoice_no');
    const gstin = get(row, 'supplier_gstin');
    if (!invoiceNo && !gstin) continue;
    if (/^(total|grand total|sub total)/i.test(invoiceNo)) continue;
    const docTypeText = get(row, 'doc_type');
    docs.push(
      makeDoc({
        source,
        source_file: sourceFile,
        doc_type: docTypeText ? detectDocType(docTypeText) : detectDocType(invoiceNo),
        supplier_gstin: gstin,
        supplier_name: get(row, 'supplier_name'),
        recipient_gstin: get(row, 'recipient_gstin'),
        invoice_no: invoiceNo,
        invoice_date: get(row, 'invoice_date'),
        taxable_value: parseAmount(get(row, 'taxable_value')),
        cgst: parseAmount(get(row, 'cgst')),
        sgst: parseAmount(get(row, 'sgst')),
        igst: parseAmount(get(row, 'igst')),
        cess: parseAmount(get(row, 'cess')),
        total_tax: parseAmount(get(row, 'total_tax')),
        total_value: parseAmount(get(row, 'total_value')),
        ims_action_in_file: get(row, 'ims_action') || undefined,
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
    taxable_value: parseAmount(inv.txval),
    cgst: parseAmount(inv.camt),
    sgst: parseAmount(inv.samt),
    igst: parseAmount(inv.iamt),
    cess: parseAmount(inv.csamt),
    total_value: parseAmount(inv.val),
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
      const tax = parseAmount(item.tax ?? item.total_tax);
      docs.push(
        makeDoc({
          source: 'portal',
          source_file: sourceFile,
          doc_type: detectDocType(String(item.doc_type ?? item.type ?? item.invoice_no ?? '')),
          supplier_gstin: String(item.supplier_gstin ?? item.ctin ?? item.gstin ?? ''),
          supplier_name: String(item.supplier_name ?? item.name ?? ''),
          recipient_gstin: String(item.recipient_gstin ?? ''),
          invoice_no: String(item.invoice_no ?? item.inum ?? item.bill_no ?? ''),
          invoice_date: String(item.invoice_date ?? item.idt ?? item.date ?? ''),
          taxable_value: parseAmount(item.taxable_value ?? item.txval),
          cgst: parseAmount(item.cgst ?? item.camt),
          sgst: parseAmount(item.sgst ?? item.samt),
          igst: parseAmount(item.igst ?? item.iamt),
          cess: parseAmount(item.cess ?? item.csamt),
          total_tax: tax,
          total_value: parseAmount(item.total_value ?? item.val),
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

function docKey(d: ReconDoc): string {
  return `${d.supplier_gstin}|${normalizeInvoiceNo(d.invoice_no)}|${d.doc_type}`;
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
  if (doc.period && opts.period_from && doc.period < opts.period_from) {
    checks.push(`Document period ${doc.period} is before selected range`);
  }
  if (doc.period && opts.period_to && doc.period > opts.period_to) {
    checks.push(`Document period ${doc.period} is after selected range`);
  }
  if (!doc.invoice_no) checks.push('Invoice number missing');
  if (!doc.invoice_date) checks.push('Invoice date missing/unreadable');
  return checks;
}

function imsSuggestion(row: {
  status: ReconStatus;
  portal: ReconDoc | null;
  checks: string[];
  tax_diff: number;
}): ImsSuggestion {
  if (!row.portal) return { action: 'na', reason: 'Not on portal — nothing to action in IMS' };
  if (row.checks.some((c) => c.includes('not your GSTIN'))) {
    return { action: 'reject', reason: 'Document issued to a different GSTIN' };
  }
  switch (row.status) {
    case 'matched':
      return { action: 'accept', reason: 'Matches purchase register' };
    case 'duplicate':
      return { action: 'reject', reason: 'Duplicate document on portal' };
    case 'amount_mismatch':
      return {
        action: 'pending',
        reason: `Amount differs from books by ₹${Math.abs(row.tax_diff).toFixed(2)} tax — verify before accepting`,
      };
    case 'missing_in_books':
      return { action: 'pending', reason: 'Not in purchase register — confirm goods/services received' };
    case 'suggested':
      return { action: 'pending', reason: 'Close match in books needs confirmation' };
    default:
      return { action: 'pending', reason: 'Review manually' };
  }
}

export function reconcile(portalDocs: ReconDoc[], bookDocs: ReconDoc[], opts: ReconOptions = {}): ReconResult {
  const tol = opts.tolerance ?? 1;
  const currentPeriod =
    opts.current_period || opts.period_to || portalDocs.map((d) => d.period).filter(Boolean).sort().pop() || '';

  // Carry-forward: merge earlier pending portal docs not already present.
  const portal: ReconDoc[] = [...portalDocs];
  const presentKeys = new Set(portal.map(docKey));
  for (const cf of opts.carry_forward ?? []) {
    if (presentKeys.has(docKey(cf))) continue;
    const age = cf.period && currentPeriod ? Math.max(0, monthsBetween(cf.period, currentPeriod)) : (cf.age_months ?? 0);
    portal.push({ ...cf, age_months: age });
    presentKeys.add(docKey(cf));
  }

  const rows: ReconRow[] = [];
  let rowSeq = 0;
  const pushRow = (r: Omit<ReconRow, 'id' | 'ims'> & { ims?: ImsSuggestion }) => {
    const row: ReconRow = { ...r, id: `row-${++rowSeq}`, ims: r.ims ?? imsSuggestion(r) };
    rows.push(row);
    return row;
  };

  // Duplicate detection within each side (same GSTIN + invoice + type).
  const markDuplicates = (docs: ReconDoc[]): Set<string> => {
    const seen = new Map<string, ReconDoc>();
    const dupIds = new Set<string>();
    for (const d of docs) {
      const key = docKey(d);
      if (!normalizeInvoiceNo(d.invoice_no)) continue;
      if (seen.has(key)) dupIds.add(d.id);
      else seen.set(key, d);
    }
    return dupIds;
  };
  const portalDup = markDuplicates(portal);
  const booksDup = markDuplicates(bookDocs);

  const booksPool = bookDocs.filter((d) => !booksDup.has(d.id));
  const usedBooks = new Set<string>();
  const unmatchedPortal: ReconDoc[] = [];

  const tryMatch = (predicate: (b: ReconDoc) => boolean): ReconDoc | undefined => booksPool.find((b) => !usedBooks.has(b.id) && predicate(b));

  for (const p of portal) {
    const checks = smartChecks(p, opts);
    if (portalDup.has(p.id)) {
      pushRow({
        status: 'duplicate',
        portal: p,
        books: null,
        match_type: 'none',
        match_score: 0,
        reason: 'Same GSTIN + invoice number appears more than once in portal files',
        checks: [...checks, 'Duplicate in portal data'],
        age_months: p.age_months ?? 0,
        taxable_diff: 0,
        tax_diff: 0,
      });
      continue;
    }

    const pNorm = normalizeInvoiceNo(p.invoice_no);
    // Tier 1: exact GSTIN + invoice + doc type.
    let match = tryMatch((b) => b.supplier_gstin === p.supplier_gstin && normalizeInvoiceNo(b.invoice_no) === pNorm && b.doc_type === p.doc_type,
    );
    let matchType: ReconRow['match_type'] = 'exact';
    let score = 100;
    // Tier 2: same PAN (different state GSTIN) + invoice.
    if (!match && panFromGstin(p.supplier_gstin)) {
      match = tryMatch((b) =>
          panFromGstin(b.supplier_gstin) === panFromGstin(p.supplier_gstin) &&
          normalizeInvoiceNo(b.invoice_no) === pNorm &&
          b.doc_type === p.doc_type,
      );
      matchType = 'pan';
      score = 90;
    }

    if (match) {
      usedBooks.add(match.id);
      const equal = amountsEqual(p, match, tol);
      pushRow({
        status: equal ? 'matched' : 'amount_mismatch',
        portal: p,
        books: match,
        match_type: matchType,
        match_score: score,
        reason:
          matchType === 'pan'
            ? 'Matched on PAN + invoice number (supplier GSTIN state differs)'
            : equal
              ? 'GSTIN, invoice number and amounts agree'
              : 'GSTIN and invoice number agree, amounts differ',
        checks,
        age_months: p.age_months ?? 0,
        taxable_diff: round2(p.taxable_value - match.taxable_value),
        tax_diff: round2(p.total_tax - match.total_tax),
      });
    } else {
      unmatchedPortal.push(p);
    }
  }

  // Tier 3: close-match suggestions for the leftovers (not auto-matched).
  const stillUnmatched: ReconDoc[] = [];
  for (const p of unmatchedPortal) {
    const pNorm = normalizeInvoiceNo(p.invoice_no);
    let best: { doc: ReconDoc; score: number; why: string } | null = null;
    for (const b of booksPool) {
      if (usedBooks.has(b.id) || b.doc_type !== p.doc_type) continue;
      const sameGstin = b.supplier_gstin === p.supplier_gstin;
      const samePan = panFromGstin(b.supplier_gstin) !== '' && panFromGstin(b.supplier_gstin) === panFromGstin(p.supplier_gstin);
      if (!sameGstin && !samePan) continue;
      const dist = editDistance(pNorm, normalizeInvoiceNo(b.invoice_no));
      const amtClose = Math.abs(p.taxable_value - b.taxable_value) <= Math.max(tol, p.taxable_value * 0.01);
      const taxClose = Math.abs(p.total_tax - b.total_tax) <= tol;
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
      if (p.invoice_date && p.invoice_date === b.invoice_date) {
        score += 10;
        why.push('same date');
      }
      if (score >= 50 && (!best || score > best.score)) best = { doc: b, score, why: why.join(', ') };
    }
    if (best) {
      usedBooks.add(best.doc.id);
      pushRow({
        status: 'suggested',
        portal: p,
        books: best.doc,
        match_type: 'close',
        match_score: Math.min(95, best.score),
        reason: `Possible match: ${best.why}`,
        checks: smartChecks(p, opts),
        age_months: p.age_months ?? 0,
        taxable_diff: round2(p.taxable_value - best.doc.taxable_value),
        tax_diff: round2(p.total_tax - best.doc.total_tax),
      });
    } else {
      stillUnmatched.push(p);
    }
  }

  for (const p of stillUnmatched) {
    pushRow({
      status: 'missing_in_books',
      portal: p,
      books: null,
      match_type: 'none',
      match_score: 0,
      reason: 'On portal but not found in purchase register',
      checks: smartChecks(p, opts),
      age_months: p.age_months ?? 0,
      taxable_diff: p.taxable_value,
      tax_diff: p.total_tax,
    });
  }

  for (const b of bookDocs) {
    if (usedBooks.has(b.id)) continue;
    const isDup = booksDup.has(b.id);
    pushRow({
      status: isDup ? 'duplicate' : 'missing_in_portal',
      portal: null,
      books: b,
      match_type: 'none',
      match_score: 0,
      reason: isDup
        ? 'Same GSTIN + invoice number appears more than once in purchase register'
        : 'In purchase register but not on portal — supplier may not have filed',
      checks: [...smartChecks(b, opts), ...(isDup ? ['Duplicate in books'] : [])],
      age_months: b.age_months ?? 0,
      taxable_diff: -b.taxable_value,
      tax_diff: -b.total_tax,
    });
  }

  const count = (s: ReconStatus) => rows.filter((r) => r.status === s).length;
  const summary: ReconSummary = {
    total_portal: portal.length,
    total_books: bookDocs.length,
    matched: count('matched'),
    amount_mismatch: count('amount_mismatch'),
    missing_in_books: count('missing_in_books'),
    missing_in_portal: count('missing_in_portal'),
    duplicate: count('duplicate'),
    suggested: count('suggested'),
    portal_tax: round2(portal.reduce((s, d) => s + d.total_tax, 0)),
    books_tax: round2(bookDocs.reduce((s, d) => s + d.total_tax, 0)),
    matched_tax: round2(rows.filter((r) => r.status === 'matched').reduce((s, r) => s + (r.portal?.total_tax ?? 0), 0)),
    at_risk_tax: round2(
      rows
        .filter((r) => r.portal && r.status !== 'matched')
        .reduce((s, r) => s + (r.portal?.total_tax ?? 0), 0),
    ),
  };

  const vendorMap = new Map<string, VendorSummary>();
  for (const r of rows) {
    const doc = r.portal ?? r.books;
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
      } as VendorSummary);
    v.docs++;
    if (r.status === 'matched') v.matched++;
    else v.issues++;
    v.portal_tax = round2(v.portal_tax + (r.portal?.total_tax ?? 0));
    v.books_tax = round2(v.books_tax + (r.books?.total_tax ?? 0));
    v.tax_diff = round2(v.portal_tax - v.books_tax);
    if (!v.supplier_name && doc.supplier_name) v.supplier_name = doc.supplier_name;
    vendorMap.set(key, v);
  }

  return { rows, summary, vendors: [...vendorMap.values()].sort((a, b) => b.issues - a.issues) };
}

/** Portal docs still pending in a result — feed into the next recon as carry-forward. */
export function pendingPortalDocs(result: ReconResult): ReconDoc[] {
  return result.rows
    .filter((r) => r.portal && (r.status === 'missing_in_books' || r.status === 'amount_mismatch' || r.status === 'suggested'))
    .map((r) => r.portal as ReconDoc);
}
