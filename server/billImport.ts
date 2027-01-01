// Phase 2 — Bill / invoice register import (Excel/CSV with column mapping),
// duplicate + GSTIN checks, GSTR-2B match hint, e-invoice QR text parsing,
// and an honest OCR status (no fake extraction when OCR is unavailable).
// Pure functions only: DB access and posting live in server/index.ts, and
// nothing is posted to books without the explicit review -> post step.

import { isValidGstin, round2 } from './gstEngine.ts';
import { parseAmountCell, parseBankDate } from './bankImport.ts';
import { normalizeInvoiceNo } from './gstRecon.ts';

export type RegisterField =
  | 'invoice_no'
  | 'invoice_date'
  | 'doc_type'
  | 'party_name'
  | 'party_gstin'
  | 'place_of_supply'
  | 'item_name'
  | 'hsn_sac'
  | 'qty'
  | 'rate'
  | 'discount_pct'
  | 'gst_rate'
  | 'taxable_value'
  | 'cgst'
  | 'sgst'
  | 'igst'
  | 'total'
  | 'ignore';

export const REGISTER_FIELDS: Array<{ field: RegisterField; label: string }> = [
  { field: 'invoice_no', label: 'Invoice / Bill No' },
  { field: 'invoice_date', label: 'Invoice Date' },
  { field: 'doc_type', label: 'Sale or Purchase' },
  { field: 'party_name', label: 'Party Name' },
  { field: 'party_gstin', label: 'Party GSTIN' },
  { field: 'place_of_supply', label: 'Place of Supply (state code)' },
  { field: 'item_name', label: 'Item Name' },
  { field: 'hsn_sac', label: 'HSN / SAC' },
  { field: 'qty', label: 'Quantity' },
  { field: 'rate', label: 'Rate (per unit, before tax)' },
  { field: 'discount_pct', label: 'Discount %' },
  { field: 'gst_rate', label: 'GST Rate %' },
  { field: 'taxable_value', label: 'Taxable Value' },
  { field: 'cgst', label: 'CGST Amount' },
  { field: 'sgst', label: 'SGST Amount' },
  { field: 'igst', label: 'IGST Amount' },
  { field: 'total', label: 'Invoice Total (with tax)' },
  { field: 'ignore', label: 'Ignore this column' },
];

/** Column index (as string key, JSON-safe) -> register field. */
export type RegisterMapping = Record<string, RegisterField>;

const HEADER_SYNONYMS: Array<{ field: RegisterField; patterns: RegExp[] }> = [
  { field: 'invoice_no', patterns: [/^(invoice|bill|voucher|doc(ument)?)\s*(no|number|#|num)?$/, /^inv\.?\s*(no|#)$/, /^billno$/] },
  { field: 'invoice_date', patterns: [/^(invoice|bill|voucher|doc)?\s*date$/, /^date$/] },
  { field: 'doc_type', patterns: [/^(doc(ument)?\s*)?type$/, /^(sale|purchase)\s*type$/, /^voucher\s*type$/] },
  { field: 'party_gstin', patterns: [/gstin/, /^gst\s*(no|number)$/, /^(buyer|seller|supplier|customer|party)\s*gst/] },
  { field: 'party_name', patterns: [/^(party|customer|supplier|vendor|buyer|seller|client)\s*(name)?$/, /^name$/, /^particulars$/] },
  { field: 'place_of_supply', patterns: [/place\s*of\s*supply/, /^pos$/, /^state(\s*code)?$/] },
  { field: 'item_name', patterns: [/^(item|product|goods|description|particulars)\s*(name|description)?$/, /^item$/] },
  { field: 'hsn_sac', patterns: [/hsn/, /sac/] },
  { field: 'qty', patterns: [/^(qty|quantity|nos|units?)$/] },
  { field: 'rate', patterns: [/^(rate|price|unit\s*price|basic\s*rate)$/] },
  { field: 'discount_pct', patterns: [/discount\s*(%|pct|percent)?$/] },
  { field: 'gst_rate', patterns: [/^(gst|tax)\s*(rate|%)$/, /^gst%$/, /^rate\s*of\s*tax$/] },
  { field: 'taxable_value', patterns: [/taxable/, /^(basic|assessable)\s*(value|amount)$/, /^amount\s*before\s*tax$/] },
  { field: 'cgst', patterns: [/^cgst(\s*(amount|amt))?$/] },
  { field: 'sgst', patterns: [/^sgst(\s*(amount|amt))?$/, /^utgst(\s*(amount|amt))?$/] },
  { field: 'igst', patterns: [/^igst(\s*(amount|amt))?$/] },
  { field: 'total', patterns: [/^(grand\s*)?total(\s*(amount|value))?$/, /^invoice\s*(value|amount|total)$/, /^net\s*(amount|total)$/, /^amount$/] },
];

function normalizeHeader(h: string): string {
  return String(h || '')
    .toLowerCase()
    .replace(/[_\-./()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function registerFieldForHeader(header: string): RegisterField | null {
  const h = normalizeHeader(header);
  if (!h) return null;
  for (const { field, patterns } of HEADER_SYNONYMS) {
    if (patterns.some((p) => p.test(h))) return field;
  }
  return null;
}

export interface RegisterDetection {
  headerIndex: number;
  headers: string[];
  mapping: RegisterMapping;
  confident: boolean;
  missing: string[];
}

/** Find the header row of a sales/purchase register and auto-map its columns. */
export function detectRegisterMapping(rows: string[][]): RegisterDetection {
  let best: RegisterDetection = { headerIndex: -1, headers: [], mapping: {}, confident: false, missing: [] };
  let bestScore = -1;
  const scan = Math.min(rows.length, 15);
  for (let i = 0; i < scan; i++) {
    const headers = (rows[i] || []).map((c) => String(c ?? '').trim());
    const mapping: RegisterMapping = {};
    const used = new Set<RegisterField>();
    headers.forEach((h, idx) => {
      const field = registerFieldForHeader(h);
      if (field && !used.has(field)) {
        mapping[String(idx)] = field;
        used.add(field);
      }
    });
    const score = used.size;
    if (score > bestScore) {
      bestScore = score;
      best = { headerIndex: i, headers, mapping, confident: false, missing: [] };
    }
  }
  const fields = new Set(Object.values(best.mapping));
  const missing: string[] = [];
  if (!fields.has('invoice_no')) missing.push('Invoice / Bill No');
  if (!fields.has('invoice_date')) missing.push('Invoice Date');
  if (!fields.has('party_name') && !fields.has('party_gstin')) missing.push('Party Name or GSTIN');
  const hasAmount = fields.has('taxable_value') || fields.has('total') || (fields.has('qty') && fields.has('rate'));
  if (!hasAmount) missing.push('Amount (Taxable Value / Total / Qty+Rate)');
  best.missing = missing;
  best.confident = missing.length === 0 && bestScore >= 4;
  return best;
}

export interface RegisterLine {
  item_name: string;
  hsn_sac: string;
  qty: number;
  rate: number;
  discount_pct: number;
  gst_rate: number;
  taxable_value: number;
}

export interface RegisterBill {
  row_no: number; // first source row (1-based in file data)
  invoice_no: string;
  invoice_date: string; // YYYY-MM-DD or ''
  doc_type: 'sale' | 'purchase';
  party_name: string;
  party_gstin: string;
  place_of_supply: string;
  lines: RegisterLine[];
  taxable_total: number;
  cgst: number;
  sgst: number;
  igst: number;
  stated_total: number | null;
  grand_total: number;
  warnings: string[];
  duplicate: string | null; // reason when already in books / repeated in file
  two_b_hint: 'in_2b' | 'not_in_2b' | 'na';
  selected: boolean;
}

function cellNum(raw: string | undefined): number | null {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const parsed = parseAmountCell(String(raw));
  return parsed ? parsed.value : null;
}

function parseDocType(raw: string, fallback: 'sale' | 'purchase'): 'sale' | 'purchase' {
  const v = String(raw || '').toLowerCase();
  if (/purch|inward|supplier|expense/.test(v)) return 'purchase';
  if (/sale|outward|sales/.test(v)) return 'sale';
  return fallback;
}

export interface RegisterParseOptions {
  defaultDocType: 'sale' | 'purchase';
  companyStateCode: string;
  defaultGstRate?: number;
}

/**
 * Turn register rows into grouped bills (rows sharing invoice no + party +
 * date become one bill with multiple lines). Amounts are derived honestly:
 * taxable from the file when present, else qty x rate; tax split from the
 * file when present, else from GST rate + place of supply. Every derived or
 * doubtful value adds a plain-English warning for the review screen.
 */
export function rowsToRegisterBills(
  rows: string[][],
  headerIndex: number,
  mapping: RegisterMapping,
  opts: RegisterParseOptions,
): RegisterBill[] {
  const colOf = (field: RegisterField): number => {
    for (const [idx, f] of Object.entries(mapping)) if (f === field) return Number(idx);
    return -1;
  };
  const get = (row: string[], field: RegisterField): string => {
    const idx = colOf(field);
    return idx >= 0 ? String(row[idx] ?? '').trim() : '';
  };

  const bills: RegisterBill[] = [];
  const byKey = new Map<string, RegisterBill>();
  const start = headerIndex >= 0 ? headerIndex + 1 : 0;

  for (let i = start; i < rows.length; i++) {
    const row = rows[i] || [];
    if (row.every((c) => !String(c ?? '').trim())) continue;
    const invoiceNo = get(row, 'invoice_no');
    const partyName = get(row, 'party_name');
    const partyGstin = get(row, 'party_gstin').toUpperCase().replace(/\s+/g, '');
    const rawDate = get(row, 'invoice_date');
    const invoiceDate = rawDate ? parseBankDate(rawDate) || '' : '';
    const docType = parseDocType(get(row, 'doc_type'), opts.defaultDocType);
    const taxableCell = cellNum(get(row, 'taxable_value'));
    const totalCell = cellNum(get(row, 'total'));
    const qtyCell = cellNum(get(row, 'qty'));
    const rateCell = cellNum(get(row, 'rate'));
    // Skip footer/total rows that carry no bill identity.
    if (!invoiceNo && !partyName && !partyGstin) continue;
    if (/^total/i.test(invoiceNo) || /^total/i.test(partyName)) continue;

    const warnings: string[] = [];
    if (!invoiceNo) warnings.push('Invoice number is missing');
    if (!invoiceDate) warnings.push(`Invoice date "${rawDate || 'blank'}" could not be read`);
    if (partyGstin && !isValidGstin(partyGstin)) warnings.push(`GSTIN ${partyGstin} looks wrong (check the 15 characters)`);
    if (!partyName && !partyGstin) warnings.push('Party name is missing');

    let pos = get(row, 'place_of_supply').replace(/[^0-9]/g, '').slice(0, 2);
    if (!pos && partyGstin.length >= 2) pos = partyGstin.slice(0, 2);
    if (!pos) pos = opts.companyStateCode;

    const qty = qtyCell && qtyCell > 0 ? qtyCell : 1;
    const discountPct = cellNum(get(row, 'discount_pct')) ?? 0;
    let taxable: number;
    let rate: number;
    if (taxableCell !== null) {
      taxable = round2(Math.abs(taxableCell));
      rate = rateCell !== null ? Math.abs(rateCell) : round2(taxable / qty);
    } else if (rateCell !== null) {
      rate = Math.abs(rateCell);
      taxable = round2(qty * rate * (1 - discountPct / 100));
    } else if (totalCell !== null) {
      // Only a with-tax total is known; taxable is derived after tax below.
      taxable = 0;
      rate = 0;
    } else {
      taxable = 0;
      rate = 0;
      warnings.push('No amount found in this row');
    }

    const cgstCell = cellNum(get(row, 'cgst'));
    const sgstCell = cellNum(get(row, 'sgst'));
    const igstCell = cellNum(get(row, 'igst'));
    const taxFromFile =
      cgstCell !== null || sgstCell !== null || igstCell !== null
        ? round2(Math.abs(cgstCell ?? 0) + Math.abs(sgstCell ?? 0) + Math.abs(igstCell ?? 0))
        : null;

    let gstRate = cellNum(get(row, 'gst_rate'));
    if (gstRate !== null && gstRate > 0 && gstRate < 1) gstRate = round2(gstRate * 100); // 0.18 -> 18
    if (gstRate === null && taxFromFile !== null && taxable > 0) {
      // Rate is arithmetic from the file's own tax amounts, not a guess.
      gstRate = round2((taxFromFile / taxable) * 100);
    }
    // Never silently invent 18%: an unknown rate stays 0 and the bill is
    // held unselected until the user fills the real rate. An explicit
    // caller-chosen default is the only exception.
    let gstRateUnknown = false;
    if (gstRate === null) {
      if (opts.defaultGstRate !== undefined && opts.defaultGstRate !== null) {
        gstRate = opts.defaultGstRate;
        if (taxable > 0 || totalCell !== null) {
          warnings.push(`GST rate not in file — using the default ${gstRate}% you chose (please check)`);
        }
      } else {
        gstRate = 0;
        gstRateUnknown = taxable > 0 || totalCell !== null;
        if (gstRateUnknown) {
          warnings.push('GST rate not in file — left at 0% (not assumed). Please fill the correct GST rate before posting.');
        }
      }
    }

    if (taxable === 0 && totalCell !== null) {
      if (taxFromFile !== null) {
        taxable = round2(Math.abs(totalCell) - taxFromFile);
        if (gstRateUnknown && taxable > 0) {
          gstRate = round2((taxFromFile / taxable) * 100);
          gstRateUnknown = false;
          // Rate now derived from the file's tax amounts; drop the stale warning.
          for (let w = warnings.length - 1; w >= 0; w--) {
            if (warnings[w].includes('GST rate not in file')) warnings.splice(w, 1);
          }
        }
      } else {
        taxable = round2(Math.abs(totalCell) / (1 + gstRate / 100));
      }
      rate = round2(taxable / qty);
      warnings.push('Only the total was in the file — taxable value worked back from it (please check)');
    }

    const tax = taxFromFile !== null ? taxFromFile : round2((taxable * gstRate) / 100);
    const interstate = pos !== opts.companyStateCode;
    let cgst = 0;
    let sgst = 0;
    let igst = 0;
    if (taxFromFile !== null) {
      cgst = round2(Math.abs(cgstCell ?? 0));
      sgst = round2(Math.abs(sgstCell ?? 0));
      igst = round2(Math.abs(igstCell ?? 0));
      if (interstate && cgst + sgst > 0 && igst === 0) warnings.push('Place of supply is another state but tax is CGST+SGST (should be IGST)');
      if (!interstate && igst > 0 && cgst + sgst === 0) warnings.push('Place of supply is home state but tax is IGST (should be CGST+SGST)');
    } else if (interstate) {
      igst = tax;
    } else {
      cgst = round2(tax / 2);
      sgst = round2(tax - cgst);
    }

    const grand = round2(taxable + cgst + sgst + igst);
    if (totalCell !== null && Math.abs(Math.abs(totalCell) - grand) > 1.5) {
      warnings.push(`File total ₹${Math.abs(totalCell)} does not match taxable + tax ₹${grand}`);
    }
    const hsn = get(row, 'hsn_sac').replace(/[^0-9]/g, '');
    if (!hsn) warnings.push('HSN/SAC is missing — left blank (not guessed). Please fill it before posting.');
    else if (hsn.length < 4) warnings.push(`HSN/SAC "${hsn}" is shorter than 4 digits`);
    // Hard flag: unknown GST rate or missing HSN must be filled by the user,
    // so the bill starts unselected instead of posting guessed values.
    const needsReview = gstRateUnknown || !hsn;

    const line: RegisterLine = {
      item_name: get(row, 'item_name') || 'Goods / Service',
      hsn_sac: hsn,
      qty,
      rate: round2(rate),
      discount_pct: discountPct,
      gst_rate: gstRate,
      taxable_value: taxable,
    };

    const key = `${docType}|${normalizeInvoiceNo(invoiceNo)}|${partyGstin || partyName.toLowerCase()}|${invoiceDate}`;
    const existing = invoiceNo ? byKey.get(key) : undefined;
    if (existing) {
      existing.lines.push(line);
      existing.taxable_total = round2(existing.taxable_total + taxable);
      existing.cgst = round2(existing.cgst + cgst);
      existing.sgst = round2(existing.sgst + sgst);
      existing.igst = round2(existing.igst + igst);
      existing.grand_total = round2(existing.taxable_total + existing.cgst + existing.sgst + existing.igst);
      if (totalCell !== null) existing.stated_total = round2((existing.stated_total ?? 0) + Math.abs(totalCell));
      for (const w of warnings) if (!existing.warnings.includes(w)) existing.warnings.push(w);
      if (needsReview) existing.selected = false;
      continue;
    }

    const bill: RegisterBill = {
      row_no: i - start + 1,
      invoice_no: invoiceNo,
      invoice_date: invoiceDate,
      doc_type: docType,
      party_name: partyName,
      party_gstin: partyGstin,
      place_of_supply: pos,
      lines: [line],
      taxable_total: taxable,
      cgst,
      sgst,
      igst,
      stated_total: totalCell !== null ? round2(Math.abs(totalCell)) : null,
      grand_total: grand,
      warnings,
      duplicate: null,
      two_b_hint: 'na',
      selected: !needsReview,
    };
    bills.push(bill);
    if (invoiceNo) byKey.set(key, bill);
  }
  return bills;
}

export interface ExistingInvoiceLite {
  invoice_no: string;
  doc_type: string;
  party_name: string;
  party_gstin: string;
  invoice_date: string;
  grand_total: number;
}

function normalizePartyNameKey(name: string): string {
  return String(name ?? '')
    .toLowerCase()
    .replace(/\b(m\/s|ms|mr|mrs|pvt|private|ltd|limited|llp|huf|co|company|and|&)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Same supplier? GSTIN decides when both sides have one (two branches with
 * the same name are different suppliers); otherwise the party name must
 * match. No identity on a side = cannot call it the same supplier.
 */
function sameSupplier(
  a: { party_name: string; party_gstin: string },
  b: { party_name: string; party_gstin: string },
): boolean {
  const ga = (a.party_gstin || '').trim().toUpperCase();
  const gb = (b.party_gstin || '').trim().toUpperCase();
  if (ga && gb) return ga === gb;
  const na = normalizePartyNameKey(a.party_name);
  const nb = normalizePartyNameKey(b.party_name);
  return na !== '' && na === nb;
}

/**
 * Flag bills already in books, and bills repeated inside the same file.
 *
 * A bill is a hard duplicate only when supplier + invoice number + date +
 * amount ALL agree. Invoice "001" from two different suppliers is two
 * different bills and both must import. Same supplier + same number but a
 * different date/amount is only a warning (number reuse or a repeat —
 * the user decides), never an automatic block.
 */
export function markRegisterDuplicates(bills: RegisterBill[], existing: ExistingInvoiceLite[]): void {
  const earlierInFile: RegisterBill[] = [];
  for (const bill of bills) {
    if (bill.invoice_no) {
      const sameNumberInBooks = existing.filter(
        (e) =>
          e.doc_type === bill.doc_type &&
          normalizeInvoiceNo(e.invoice_no) === normalizeInvoiceNo(bill.invoice_no) &&
          sameSupplier(bill, e),
      );
      const inBooks = sameNumberInBooks.find(
        (e) =>
          bill.invoice_date !== '' &&
          e.invoice_date === bill.invoice_date &&
          Math.abs(e.grand_total - bill.grand_total) <= 1,
      );
      if (inBooks) {
        bill.duplicate = `Already in books as ${inBooks.invoice_no} (${inBooks.party_name}, ${inBooks.invoice_date}, ₹${inBooks.grand_total})`;
        bill.selected = false;
        earlierInFile.push(bill);
        continue;
      }
      if (sameNumberInBooks.length > 0) {
        const e = sameNumberInBooks[0];
        bill.warnings.push(
          `Possible duplicate: books already have invoice ${e.invoice_no} from this supplier (${e.invoice_date || 'no date'}, ₹${e.grand_total}) — date/amount differs from this bill, please check it is not a repeat`,
        );
      }

      const sameNumberEarlier = earlierInFile.filter(
        (e) =>
          e.doc_type === bill.doc_type &&
          normalizeInvoiceNo(e.invoice_no) === normalizeInvoiceNo(bill.invoice_no) &&
          sameSupplier(bill, e),
      );
      const earlier = sameNumberEarlier.find(
        (e) =>
          bill.invoice_date !== '' &&
          e.invoice_date === bill.invoice_date &&
          Math.abs(e.grand_total - bill.grand_total) <= 1,
      );
      if (earlier) {
        bill.duplicate = `Same supplier, invoice number, date and amount appears again in this file (row ${earlier.row_no})`;
        bill.selected = false;
        earlierInFile.push(bill);
        continue;
      }
      if (sameNumberEarlier.length > 0) {
        bill.warnings.push(
          `Possible duplicate: invoice ${bill.invoice_no} from this supplier appears again in this file (row ${sameNumberEarlier[0].row_no}) with a different date/amount — please check it is not a repeat`,
        );
      }
      earlierInFile.push(bill);
    }
    // Same supplier + same amount + same date under a different number: possible duplicate.
    const twin = existing.find(
      (e) =>
        e.doc_type === bill.doc_type &&
        sameSupplier(bill, e) &&
        bill.invoice_date !== '' &&
        e.invoice_date === bill.invoice_date &&
        Math.abs(e.grand_total - bill.grand_total) <= 1 &&
        normalizeInvoiceNo(e.invoice_no) !== normalizeInvoiceNo(bill.invoice_no),
    );
    if (twin) bill.warnings.push(`Possible duplicate: books already have ${twin.invoice_no} from this party for ₹${twin.grand_total} on the same date`);
  }
}

export interface TwoBLite {
  supplier_gstin: string;
  invoice_no: string;
  total_value: number;
}

/** For purchase bills: is this bill visible in the latest GSTR-2B recon data? */
export function applyTwoBHints(bills: RegisterBill[], twoBDocs: TwoBLite[]): void {
  if (twoBDocs.length === 0) return; // no 2B data loaded -> hint stays 'na'
  for (const bill of bills) {
    if (bill.doc_type !== 'purchase' || !bill.party_gstin) continue;
    const hit = twoBDocs.find(
      (d) => d.supplier_gstin === bill.party_gstin && normalizeInvoiceNo(d.invoice_no) === normalizeInvoiceNo(bill.invoice_no),
    );
    bill.two_b_hint = hit ? 'in_2b' : 'not_in_2b';
    if (!hit) bill.warnings.push('Not seen in GSTR-2B yet — ITC may not be available until the supplier files');
    else if (Math.abs(hit.total_value - bill.grand_total) > 1.5) {
      bill.warnings.push(`GSTR-2B shows ₹${hit.total_value} for this bill, file shows ₹${bill.grand_total}`);
    }
  }
}

// ---------------------------------------------------------------------------
// E-invoice QR code text (the signed QR printed on e-invoices is a JWT whose
// payload carries the invoice summary). We decode the payload only — the
// signature is NOT verified, and the UI says so.
// ---------------------------------------------------------------------------

export interface EinvoiceQrData {
  seller_gstin: string;
  buyer_gstin: string;
  doc_no: string;
  doc_type: string;
  doc_date: string;
  total_value: number;
  item_count: number;
  main_hsn: string;
  irn: string;
  irn_date: string;
  signature_verified: false;
}

export function parseEinvoiceQrText(text: string): { ok: true; data: EinvoiceQrData } | { ok: false; error: string } {
  const raw = String(text || '').trim();
  if (!raw) return { ok: false, error: 'Paste the QR code text first.' };
  let payload: Record<string, unknown> | null = null;

  const jwtParts = raw.split('.');
  if (jwtParts.length === 3) {
    try {
      const b64 = jwtParts[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      payload = JSON.parse(Buffer.from(padded, 'base64').toString('utf8')) as Record<string, unknown>;
      // IRP wraps the summary in a "data" field (sometimes a JSON string).
      if (payload && typeof payload.data === 'string') payload = JSON.parse(payload.data) as Record<string, unknown>;
      else if (payload && payload.data && typeof payload.data === 'object') payload = payload.data as Record<string, unknown>;
    } catch {
      return { ok: false, error: 'This looks like a QR/JWT text but its middle part could not be read. Copy the full QR text and try again.' };
    }
  } else {
    try {
      payload = JSON.parse(raw) as Record<string, unknown>;
      if (payload && typeof payload.data === 'string') payload = JSON.parse(payload.data) as Record<string, unknown>;
    } catch {
      return { ok: false, error: 'Could not read this text. Paste the full e-invoice QR code text (it is a long text with dots) or the QR JSON.' };
    }
  }
  if (!payload || typeof payload !== 'object') return { ok: false, error: 'QR text did not contain invoice details.' };

  const str = (...keys: string[]): string => {
    for (const k of keys) if (payload && payload[k] !== undefined && payload[k] !== null) return String(payload[k]);
    return '';
  };
  const num = (...keys: string[]): number => {
    for (const k of keys) {
      const v = Number(payload?.[k]);
      if (Number.isFinite(v) && v !== 0) return v;
    }
    return 0;
  };
  const data: EinvoiceQrData = {
    seller_gstin: str('SellerGstin', 'sellerGstin', 'SellerGSTIN').toUpperCase(),
    buyer_gstin: str('BuyerGstin', 'buyerGstin', 'BuyerGSTIN').toUpperCase(),
    doc_no: str('DocNo', 'docNo', 'InvoiceNo'),
    doc_type: str('DocTyp', 'docTyp', 'DocType'),
    doc_date: parseBankDate(str('DocDt', 'docDt', 'InvoiceDate')) || str('DocDt', 'docDt'),
    total_value: num('TotInvVal', 'totInvVal', 'TotalValue'),
    item_count: num('ItemCnt', 'itemCnt'),
    main_hsn: str('MainHsnCode', 'mainHsnCode'),
    irn: str('Irn', 'irn', 'IRN'),
    irn_date: str('IrnDt', 'irnDt'),
    signature_verified: false,
  };
  if (!data.doc_no && !data.seller_gstin && !data.irn) {
    return { ok: false, error: 'This QR text does not look like an e-invoice QR (no invoice number, GSTIN or IRN found).' };
  }
  return { ok: true, data };
}

// ---------------------------------------------------------------------------
// OCR honesty: photo OCR only works through Windows.Media.Ocr on Windows.
// Everywhere else we must say "needs OCR" instead of inventing bill data.
// ---------------------------------------------------------------------------

export interface OcrCapability {
  photo_ocr_available: boolean;
  engine: string;
  message: string;
}

export function ocrCapability(platform: string = process.platform): OcrCapability {
  if (platform === 'win32') {
    return {
      photo_ocr_available: true,
      engine: 'windows-media-ocr',
      message: 'Photo OCR uses the built-in Windows OCR on this computer. Always review the extracted bill before posting.',
    };
  }
  return {
    photo_ocr_available: false,
    engine: 'none',
    message:
      'Photo/scan OCR is not available on this computer (it needs the Windows built-in OCR, or a paid OCR service which is not connected). ' +
      'Text-based PDF bills, Excel/CSV registers and e-invoice QR text work without OCR.',
  };
}

/** Decide whether extracted document text is real bill text or an OCR dead-end. */
export function classifyDocumentText(text: string): 'bill_text' | 'needs_ocr' {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length < 40) return 'needs_ocr';
  const hasMoney = /[0-9][0-9,]*(\.[0-9]{1,2})?/.test(clean);
  const hasBillWord = /invoice|bill|gstin|total|tax/i.test(clean);
  return hasMoney && hasBillWord ? 'bill_text' : 'needs_ocr';
}
