// Phase 3 — E-commerce settlement sheet import (Amazon / Flipkart / Meesho
// style sheets) with generic column mapping. Each settlement row becomes a
// reviewed sales-invoice draft; marketplace fees become expense drafts.
// Pure functions; posting lives in index.ts after explicit review.

import { isValidGstin, round2 } from './gstEngine.ts';
import { parseAmountCell, parseBankDate } from './bankImport.ts';

export type SettlementField =
  | 'order_id'
  | 'order_date'
  | 'item_name'
  | 'hsn_sac'
  | 'qty'
  | 'gross_amount'
  | 'discount'
  | 'shipping_charged'
  | 'gst_rate'
  | 'taxable_value'
  | 'cgst'
  | 'sgst'
  | 'igst'
  | 'fees'
  | 'tcs'
  | 'tds'
  | 'net_payout'
  | 'buyer_state'
  | 'buyer_gstin'
  | 'ignore';

export const SETTLEMENT_FIELDS: Array<{ field: SettlementField; label: string }> = [
  { field: 'order_id', label: 'Order ID' },
  { field: 'order_date', label: 'Order / Shipment Date' },
  { field: 'item_name', label: 'Item / Product Name' },
  { field: 'hsn_sac', label: 'HSN / SAC' },
  { field: 'qty', label: 'Quantity' },
  { field: 'gross_amount', label: 'Gross / Item Price Total' },
  { field: 'discount', label: 'Discount Given' },
  { field: 'shipping_charged', label: 'Shipping Charged to Buyer' },
  { field: 'gst_rate', label: 'GST Rate %' },
  { field: 'taxable_value', label: 'Taxable Value' },
  { field: 'cgst', label: 'CGST Amount' },
  { field: 'sgst', label: 'SGST Amount' },
  { field: 'igst', label: 'IGST Amount' },
  { field: 'fees', label: 'Marketplace Fees / Commission' },
  { field: 'tcs', label: 'TCS Deducted' },
  { field: 'tds', label: 'TDS Deducted' },
  { field: 'net_payout', label: 'Net Payout / Settlement Amount' },
  { field: 'buyer_state', label: 'Buyer State (code or name)' },
  { field: 'buyer_gstin', label: 'Buyer GSTIN' },
  { field: 'ignore', label: 'Ignore this column' },
];

export type SettlementMapping = Record<string, SettlementField>;

const SYNONYMS: Array<{ field: SettlementField; patterns: RegExp[] }> = [
  { field: 'order_id', patterns: [/order\s*(id|no|number)/, /sub\s*order/, /^order$/] },
  { field: 'order_date', patterns: [/(order|shipment|invoice|transaction|settlement)?\s*date/, /^date$/] },
  { field: 'buyer_gstin', patterns: [/gstin/] },
  { field: 'buyer_state', patterns: [/(buyer|customer|ship|delivery|place of supply).*(state|pos)/, /^state$/] },
  { field: 'item_name', patterns: [/(item|product|sku|title|description)/] },
  { field: 'hsn_sac', patterns: [/hsn/, /sac/] },
  { field: 'qty', patterns: [/^(qty|quantity|units?|nos)$/, /quantity/] },
  { field: 'taxable_value', patterns: [/taxable/] },
  { field: 'cgst', patterns: [/cgst/] },
  { field: 'sgst', patterns: [/sgst/, /utgst/] },
  { field: 'igst', patterns: [/igst/] },
  { field: 'gst_rate', patterns: [/(gst|tax)\s*(rate|%)/, /^gst%$/] },
  { field: 'discount', patterns: [/discount/, /promo/] },
  { field: 'shipping_charged', patterns: [/shipping.*(charge|fee|amount|revenue)/, /^shipping$/] },
  { field: 'fees', patterns: [/(commission|referral|closing|marketplace|platform|service)\s*(fee|charge)?/, /^fees?$/, /total\s*fees/] },
  { field: 'tcs', patterns: [/tcs/] },
  { field: 'tds', patterns: [/tds/] },
  { field: 'net_payout', patterns: [/(net|settlement|payout|bank|final)\s*(amount|payout|settlement)?$/, /amount\s*(paid|settled|transferred)/] },
  { field: 'gross_amount', patterns: [/(gross|item\s*price|sale\s*price|selling\s*price|mrp|total\s*sales|invoice\s*value)/, /^amount$/] },
];

function normalizeHeader(h: string): string {
  return String(h || '')
    .toLowerCase()
    .replace(/[_\-./()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function settlementFieldForHeader(header: string): SettlementField | null {
  const h = normalizeHeader(header);
  if (!h) return null;
  for (const { field, patterns } of SYNONYMS) {
    if (patterns.some((p) => p.test(h))) return field;
  }
  return null;
}

export interface SettlementDetection {
  headerIndex: number;
  headers: string[];
  mapping: SettlementMapping;
  confident: boolean;
  missing: string[];
}

export function detectSettlementMapping(rows: string[][]): SettlementDetection {
  let best: SettlementDetection = { headerIndex: -1, headers: [], mapping: {}, confident: false, missing: [] };
  let bestScore = -1;
  const scan = Math.min(rows.length, 15);
  for (let i = 0; i < scan; i++) {
    const headers = (rows[i] || []).map((c) => String(c ?? '').trim());
    const mapping: SettlementMapping = {};
    const used = new Set<SettlementField>();
    headers.forEach((h, idx) => {
      const field = settlementFieldForHeader(h);
      if (field && !used.has(field)) {
        mapping[String(idx)] = field;
        used.add(field);
      }
    });
    if (used.size > bestScore) {
      bestScore = used.size;
      best = { headerIndex: i, headers, mapping, confident: false, missing: [] };
    }
  }
  const fields = new Set(Object.values(best.mapping));
  const missing: string[] = [];
  if (!fields.has('order_id')) missing.push('Order ID');
  if (!fields.has('order_date')) missing.push('Order Date');
  if (!fields.has('gross_amount') && !fields.has('taxable_value')) missing.push('Gross Amount or Taxable Value');
  best.missing = missing;
  best.confident = missing.length === 0 && bestScore >= 4;
  return best;
}

export interface SettlementRow {
  row_no: number;
  /**
   * 'sale' for a normal order, 'credit_note' for a refund/return row
   * (negative amount/taxable/tax in the sheet). Amounts on a credit_note row
   * are positive magnitudes — the same convention as credit notes already in
   * books, where doc_type carries the sign. A refund must NEVER post as a
   * positive sale.
   */
  doc_type: 'sale' | 'credit_note';
  order_id: string;
  date: string;
  item_name: string;
  hsn_sac: string;
  qty: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  gst_rate: number;
  total: number;
  fees: number;
  tcs: number;
  tds: number;
  net_payout: number | null;
  place_of_supply: string;
  buyer_gstin: string;
  warnings: string[];
  duplicate: string | null;
  selected: boolean;
}

function cellNum(raw: string | undefined): number | null {
  if (raw === undefined || String(raw).trim() === '') return null;
  const parsed = parseAmountCell(String(raw));
  return parsed ? parsed.value : null;
}

const STATE_NAME_TO_CODE: Record<string, string> = {
  'jammu and kashmir': '01', 'himachal pradesh': '02', punjab: '03', chandigarh: '04', uttarakhand: '05',
  haryana: '06', delhi: '07', rajasthan: '08', 'uttar pradesh': '09', bihar: '10', sikkim: '11',
  'arunachal pradesh': '12', nagaland: '13', manipur: '14', mizoram: '15', tripura: '16', meghalaya: '17',
  assam: '18', 'west bengal': '19', jharkhand: '20', odisha: '21', chhattisgarh: '22', 'madhya pradesh': '23',
  gujarat: '24', maharashtra: '27', karnataka: '29', goa: '30', kerala: '32', 'tamil nadu': '33',
  puducherry: '34', 'andaman and nicobar islands': '35', telangana: '36', 'andhra pradesh': '37', ladakh: '38',
};

export function stateCodeFromText(raw: string): string {
  const s = String(raw || '').trim().toLowerCase();
  if (/^\d{1,2}$/.test(s)) return s.padStart(2, '0');
  const gstinPrefix = s.match(/^(\d{2})[a-z]{5}/);
  if (gstinPrefix) return gstinPrefix[1];
  return STATE_NAME_TO_CODE[s] || '';
}

export interface SettlementOptions {
  companyStateCode: string;
  defaultGstRate?: number;
  /** True when gross amounts in the sheet already include GST (usual for marketplaces). */
  amountsIncludeTax?: boolean;
}

export function rowsToSettlement(
  rows: string[][],
  headerIndex: number,
  mapping: SettlementMapping,
  opts: SettlementOptions,
): SettlementRow[] {
  const colOf = (field: SettlementField): number => {
    for (const [idx, f] of Object.entries(mapping)) if (f === field) return Number(idx);
    return -1;
  };
  const get = (row: string[], field: SettlementField): string => {
    const idx = colOf(field);
    return idx >= 0 ? String(row[idx] ?? '').trim() : '';
  };
  const out: SettlementRow[] = [];
  const start = headerIndex >= 0 ? headerIndex + 1 : 0;
  for (let i = start; i < rows.length; i++) {
    const row = rows[i] || [];
    if (row.every((c) => !String(c ?? '').trim())) continue;
    const orderId = get(row, 'order_id');
    if (!orderId || /^total/i.test(orderId)) continue;
    const warnings: string[] = [];
    const rawDate = get(row, 'order_date');
    const date = rawDate ? parseBankDate(rawDate) || '' : '';
    if (!date) warnings.push(`Order date "${rawDate || 'blank'}" could not be read`);

    const buyerGstin = get(row, 'buyer_gstin').toUpperCase().replace(/\s+/g, '');
    if (buyerGstin && !isValidGstin(buyerGstin)) warnings.push(`Buyer GSTIN ${buyerGstin} looks wrong`);
    let pos = stateCodeFromText(get(row, 'buyer_state')) || (buyerGstin.length >= 2 ? buyerGstin.slice(0, 2) : '');
    if (!pos) {
      pos = opts.companyStateCode;
      warnings.push('Buyer state not in sheet — treated as home state (CGST+SGST). Check if this was an inter-state order.');
    }

    let gstRate = cellNum(get(row, 'gst_rate'));
    if (gstRate !== null && gstRate > 0 && gstRate < 1) gstRate = round2(gstRate * 100);
    const cgstCell = cellNum(get(row, 'cgst'));
    const sgstCell = cellNum(get(row, 'sgst'));
    const igstCell = cellNum(get(row, 'igst'));
    const taxFromFile =
      cgstCell !== null || sgstCell !== null || igstCell !== null
        ? round2(Math.abs(cgstCell ?? 0) + Math.abs(sgstCell ?? 0) + Math.abs(igstCell ?? 0))
        : null;

    const taxableCell = cellNum(get(row, 'taxable_value'));
    const gross = cellNum(get(row, 'gross_amount'));
    const qtyCell = cellNum(get(row, 'qty'));
    const discount = Math.abs(cellNum(get(row, 'discount')) ?? 0);
    const shipping = Math.abs(cellNum(get(row, 'shipping_charged')) ?? 0);

    // Refund / return row: any negative amount, taxable, tax or qty means
    // money went back to the buyer. It must become a credit note, never a
    // positive sale (Math.abs alone used to flip -1180 into a +1180 sale).
    const isRefund =
      (taxableCell !== null && taxableCell < 0) ||
      (gross !== null && gross < 0) ||
      (cgstCell !== null && cgstCell < 0) ||
      (sgstCell !== null && sgstCell < 0) ||
      (igstCell !== null && igstCell < 0) ||
      (qtyCell !== null && qtyCell < 0);
    const docType: SettlementRow['doc_type'] = isRefund ? 'credit_note' : 'sale';
    // Rows that need a human look before posting start unselected.
    let needsReview = false;
    if (isRefund) {
      needsReview = true;
      warnings.push(
        'Refund/return row (negative amount in sheet) — this will post as a CREDIT NOTE (sales return), not a sale. ' +
          'Please review and tick it only if the return is correct.',
      );
    }

    // GST rate: from the sheet, else derived from the tax amounts in the
    // sheet, else an explicit caller-chosen default. Never silently invent
    // 18% — an unknown rate stays 0 and the row is held for review.
    let gstRateUnknown = false;
    if (gstRate === null && taxFromFile === null) {
      if (opts.defaultGstRate !== undefined && opts.defaultGstRate !== null) {
        gstRate = opts.defaultGstRate;
        warnings.push(`GST rate not in sheet — using the default ${gstRate}% you chose (please check)`);
      } else {
        gstRate = 0;
        gstRateUnknown = true;
      }
    }

    let taxable: number;
    if (taxableCell !== null) {
      taxable = round2(Math.abs(taxableCell));
    } else if (gross !== null) {
      const base = Math.abs(gross) - discount + shipping;
      if (opts.amountsIncludeTax === false) {
        taxable = round2(base);
      } else if (gstRate === null && taxFromFile !== null) {
        // Gross includes tax and the sheet gives the tax: taxable = gross - tax.
        taxable = round2(base - taxFromFile);
      } else {
        taxable = round2(base / (1 + (gstRate ?? 0) / 100));
      }
    } else {
      taxable = 0;
      warnings.push('No sale amount found in this row');
    }
    if (gstRate === null) {
      // Tax amounts are in the sheet, so the rate is arithmetic, not a guess.
      gstRate = taxable > 0 && taxFromFile !== null ? round2((taxFromFile / taxable) * 100) : 0;
      if (gstRate === 0 && taxFromFile !== null && taxFromFile > 0) gstRateUnknown = true;
    }
    if (gstRateUnknown) {
      needsReview = true;
      warnings.push('GST rate not in sheet — left at 0% (not assumed). Please fill the correct GST rate before posting.');
    }
    if (taxFromFile !== null && taxable > 0 && gstRate > 0) {
      const expected = round2((taxable * gstRate) / 100);
      if (Math.abs(expected - taxFromFile) > Math.max(2, taxable * 0.01)) {
        warnings.push(`Tax in sheet ₹${taxFromFile} does not match ${gstRate}% of taxable ₹${taxable}`);
      }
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
    } else if (interstate) {
      igst = tax;
    } else {
      cgst = round2(tax / 2);
      sgst = round2(tax - cgst);
    }
    const total = round2(taxable + cgst + sgst + igst);
    // Sale rows: sheets often print fees/TCS/TDS as negative deductions, so
    // keep the magnitude. Credit-note rows: keep the sign from the sheet —
    // a negative fee there is a fee refunded by the marketplace, not a new
    // fee expense.
    const signedOrAbs = (v: number | null): number =>
      round2(isRefund ? (v ?? 0) : Math.abs(v ?? 0));
    const fees = signedOrAbs(cellNum(get(row, 'fees')));
    const tcs = signedOrAbs(cellNum(get(row, 'tcs')));
    const tds = signedOrAbs(cellNum(get(row, 'tds')));
    const netPayout = cellNum(get(row, 'net_payout'));
    if (netPayout !== null) {
      const signedTotal = isRefund ? -total : total;
      const expectedNet = round2(signedTotal - fees - tcs - tds);
      if (Math.abs(expectedNet - netPayout) > Math.max(2, total * 0.01)) {
        warnings.push(`Net payout ₹${netPayout} does not match total − fees − TCS − TDS (₹${expectedNet}). Returns/refunds may be mixed in this sheet.`);
      }
    }
    const hsn = get(row, 'hsn_sac').replace(/[^0-9]/g, '');
    if (!hsn) {
      needsReview = true;
      warnings.push('HSN/SAC is missing — left blank (not guessed). Please fill it before posting.');
    }

    out.push({
      row_no: i - start + 1,
      doc_type: docType,
      order_id: orderId,
      date,
      item_name: get(row, 'item_name') || (isRefund ? 'Marketplace Return' : 'Marketplace Sale'),
      hsn_sac: hsn,
      qty: Math.abs(qtyCell ?? 1) || 1,
      taxable,
      cgst,
      sgst,
      igst,
      gst_rate: gstRate,
      total,
      fees,
      tcs,
      tds,
      net_payout: netPayout,
      place_of_supply: pos,
      buyer_gstin: buyerGstin,
      warnings,
      duplicate: null,
      selected: !needsReview,
    });
  }
  return out;
}
