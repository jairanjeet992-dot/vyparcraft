// Phase 4 — CA practice tools: due-date calendar per company settings,
// document checklist + WhatsApp request template (text only, never sent),
// and GSTR-1/3B pre-filing validation checks. Pure functions; DB and
// endpoints live in index.ts.

import { B2CL_THRESHOLD, getCompanyRegistrationType, isEinvoiceEnabled, isValidGstin, round2 } from './gstEngine.ts';
import type { Company, Invoice, InvoiceItem, Party } from '../src/types.ts';

export interface DueDateEvent {
  type: string; // GSTR1 | GSTR3B | CMP08 | GSTR4 | GSTR9 | TDS_PAY | TDS_RETURN | ADVANCE_TAX
  label: string;
  period_label: string;
  due_date: string; // YYYY-MM-DD
  days_left: number;
  status: 'overdue' | 'due_soon' | 'upcoming';
  detail: string;
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function iso(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function addMonths(y: number, m: number, delta: number): { y: number; m: number } {
  const total = y * 12 + (m - 1) + delta;
  return { y: Math.floor(total / 12), m: (total % 12) + 1 };
}

function daysBetween(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}

export interface CompanyDueSettings {
  registration_type?: string;
  tax_regime?: string;
  gst_filing_frequency?: string; // monthly | quarterly (QRMP)
  tds_enabled?: number | boolean;
  advance_tax_applicable?: number | boolean;
}

/**
 * Due dates around `todayIso`: from 2 months back (to surface recent
 * overdues) to `horizonMonths` ahead, based on the company's registration
 * type and settings. Dates are the standard statutory dates; government
 * extensions are not tracked, and the UI says so.
 */
export function dueDatesForCompany(
  company: CompanyDueSettings,
  todayIso: string,
  horizonMonths = 3,
): DueDateEvent[] {
  const regType = getCompanyRegistrationType(company as Pick<Company, 'tax_regime' | 'registration_type'>);
  const quarterly = String(company.gst_filing_frequency || 'monthly') === 'quarterly';
  const tdsOn = Boolean(company.tds_enabled);
  const advTaxOn = company.advance_tax_applicable === undefined ? true : Boolean(company.advance_tax_applicable);
  const [ty, tm] = todayIso.split('-').map(Number);
  const events: DueDateEvent[] = [];
  const push = (type: string, label: string, periodLabel: string, due: string, detail: string) => {
    const days = daysBetween(todayIso, due);
    events.push({
      type,
      label,
      period_label: periodLabel,
      due_date: due,
      days_left: days,
      status: days < 0 ? 'overdue' : days <= 7 ? 'due_soon' : 'upcoming',
      detail,
    });
  };

  // Monthly obligations for each period month in the window.
  for (let delta = -3; delta <= horizonMonths; delta++) {
    const { y, m } = addMonths(ty, tm, delta);
    const periodLabel = `${MONTH_NAMES[m - 1]} ${y}`;
    const next = addMonths(y, m, 1);
    if ((regType === 'regular' || regType === 'sez') && !quarterly) {
      push('GSTR1', 'GSTR-1 (outward supplies)', periodLabel, iso(next.y, next.m, 11), 'Monthly GSTR-1 due on the 11th of next month.');
      push('GSTR3B', 'GSTR-3B (tax payment + summary)', periodLabel, iso(next.y, next.m, 20), 'Monthly GSTR-3B due on the 20th of next month.');
    }
    if (tdsOn) {
      // March TDS can be paid by 30 April.
      const due = m === 3 ? iso(y, 4, 30) : iso(next.y, next.m, 7);
      push('TDS_PAY', 'TDS payment (challan)', periodLabel, due, m === 3 ? 'March TDS due by 30 April.' : 'TDS deducted in a month is due by the 7th of next month.');
    }
  }

  // Quarterly obligations.
  for (let delta = -6; delta <= horizonMonths + 3; delta += 3) {
    const { y, m } = addMonths(ty, tm, delta);
    // Quarter containing (y,m): Apr-Jun, Jul-Sep, Oct-Dec, Jan-Mar.
    const qStartMonth = [1, 4, 7, 10].filter((q) => q <= m).pop() || 1;
    const qEnd = addMonths(y, qStartMonth, 2);
    const afterQ = addMonths(y, qStartMonth, 3);
    const qLabel = `${MONTH_NAMES[qStartMonth - 1]}–${MONTH_NAMES[qEnd.m - 1]} ${qEnd.y}`;
    if ((regType === 'regular' || regType === 'sez') && quarterly) {
      push('GSTR1', 'GSTR-1 (QRMP quarterly)', qLabel, iso(afterQ.y, afterQ.m, 13), 'QRMP GSTR-1 due on the 13th after the quarter.');
      push('GSTR3B', 'GSTR-3B (QRMP quarterly)', qLabel, iso(afterQ.y, afterQ.m, 22), 'QRMP GSTR-3B due on the 22nd after the quarter (24th for some states — please confirm for your state).');
    }
    if (regType === 'composition') {
      push('CMP08', 'CMP-08 (composition tax payment)', qLabel, iso(afterQ.y, afterQ.m, 18), 'CMP-08 due on the 18th after the quarter.');
    }
    if (tdsOn) {
      const returnDue: Record<number, { m: number; d: number; yDelta: number }> = {
        4: { m: 7, d: 31, yDelta: 0 }, // Apr-Jun -> 31 Jul
        7: { m: 10, d: 31, yDelta: 0 }, // Jul-Sep -> 31 Oct
        10: { m: 1, d: 31, yDelta: 1 }, // Oct-Dec -> 31 Jan
        1: { m: 5, d: 31, yDelta: 0 }, // Jan-Mar -> 31 May
      };
      const rd = returnDue[qStartMonth];
      if (rd) push('TDS_RETURN', 'TDS return (24Q/26Q)', qLabel, iso(y + rd.yDelta, rd.m, rd.d), 'Quarterly TDS return due date.');
    }
  }

  // Annual / fixed-date obligations for nearby financial years.
  for (const y of [ty - 1, ty, ty + 1]) {
    if (regType === 'composition') {
      push('GSTR4', 'GSTR-4 (composition annual return)', `FY ${y - 1}-${String(y).slice(2)}`, iso(y, 4, 30), 'GSTR-4 due on 30 April after the financial year.');
    }
    if (regType === 'regular' || regType === 'sez') {
      push('GSTR9', 'GSTR-9 (annual return, if applicable)', `FY ${y - 1}-${String(y).slice(2)}`, iso(y, 12, 31), 'GSTR-9 due on 31 December if your turnover crosses the limit — confirm applicability.');
    }
    if (advTaxOn) {
      push('ADVANCE_TAX', 'Advance tax instalment (15%)', `FY ${y}-${String(y + 1).slice(2)}`, iso(y, 6, 15), 'First advance tax instalment: 15% by 15 June.');
      push('ADVANCE_TAX', 'Advance tax instalment (45%)', `FY ${y}-${String(y + 1).slice(2)}`, iso(y, 9, 15), 'Second advance tax instalment: 45% cumulative by 15 September.');
      push('ADVANCE_TAX', 'Advance tax instalment (75%)', `FY ${y}-${String(y + 1).slice(2)}`, iso(y, 12, 15), 'Third advance tax instalment: 75% cumulative by 15 December.');
      push('ADVANCE_TAX', 'Advance tax instalment (100%)', `FY ${y}-${String(y + 1).slice(2)}`, iso(y + 1, 3, 15), 'Fourth advance tax instalment: 100% by 15 March.');
    }
  }

  const windowStart = iso(...(() => { const s = addMonths(ty, tm, -2); return [s.y, s.m, 1] as const; })());
  const end = addMonths(ty, tm, horizonMonths + 1);
  const windowEnd = iso(end.y, end.m, 28);
  const seen = new Set<string>();
  return events
    .filter((e) => e.due_date >= windowStart && e.due_date <= windowEnd)
    .filter((e) => {
      const key = `${e.type}|${e.period_label}|${e.due_date}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.due_date.localeCompare(b.due_date));
}

// ---------------------------------------------------------------------------
// Document checklist per client/period + WhatsApp request template.
// ---------------------------------------------------------------------------

export interface ChecklistItemDef {
  doc_key: string;
  label: string;
}

export function defaultChecklist(company: CompanyDueSettings): ChecklistItemDef[] {
  const regType = getCompanyRegistrationType(company as Pick<Company, 'tax_regime' | 'registration_type'>);
  const items: ChecklistItemDef[] = [
    { doc_key: 'sales', label: 'Sales register / sale bills' },
    { doc_key: 'purchase', label: 'Purchase bills' },
    { doc_key: 'bank', label: 'Bank statement' },
    { doc_key: 'expenses', label: 'Expense bills / vouchers' },
  ];
  if (regType === 'regular' || regType === 'sez') {
    items.push({ doc_key: 'gstr2b', label: 'GSTR-2B (portal download)' });
  }
  if (company.tds_enabled) {
    items.push({ doc_key: 'tds', label: 'TDS challans / deduction details' });
  }
  items.push({ doc_key: 'other', label: 'Other documents (notices, agreements)' });
  return items;
}

export function periodLabel(period: string): string {
  const m = String(period || '').match(/^(\d{4})-(\d{2})$/);
  if (!m) return period;
  return `${MONTH_NAMES[Number(m[2]) - 1]} ${m[1]}`;
}

/** Ready-to-send WhatsApp text. Generated only — sending stays with the user. */
export function whatsappDocRequestTemplate(input: {
  companyName: string;
  period: string;
  pendingLabels: string[];
  nextDue?: { label: string; due_date: string } | null;
}): string {
  const lines = [
    `Namaste ${input.companyName},`,
    '',
    `For ${periodLabel(input.period)} accounting/GST work, these documents are still pending from your side:`,
  ];
  if (input.pendingLabels.length === 0) {
    lines.push('- All documents received. Thank you!');
  } else {
    input.pendingLabels.forEach((label, i) => lines.push(`${i + 1}. ${label}`));
  }
  if (input.nextDue && input.pendingLabels.length > 0) {
    lines.push('', `Please share them soon — ${input.nextDue.label} is due on ${input.nextDue.due_date}.`);
  } else if (input.pendingLabels.length > 0) {
    lines.push('', 'Please share them at the earliest so filing is not delayed.');
  }
  lines.push('', 'Thank you.');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// GSTR-1/3B pre-filing validation.
// ---------------------------------------------------------------------------

export interface GstrValidationIssue {
  code: string;
  severity: 'fail' | 'warn';
  invoice_no: string;
  detail: string;
}

const GST_SLABS = [0, 0.1, 0.25, 1, 1.5, 3, 5, 7.5, 12, 18, 28, 40];

export function validateGstr(
  company: Company,
  invoices: Array<Invoice & { party?: Party; items: InvoiceItem[] }>,
  period: string,
  todayIso: string,
): { issues: GstrValidationIssue[]; summary: { fail: number; warn: number; checked: number }; score: number } {
  const issues: GstrValidationIssue[] = [];
  const regType = getCompanyRegistrationType(company);
  const einvoiceOn = isEinvoiceEnabled(company);
  const active = invoices.filter((i) => i.status !== 'cancelled' && i.status !== 'draft');
  const add = (code: string, severity: 'fail' | 'warn', inv: Invoice, detail: string) =>
    issues.push({ code, severity, invoice_no: inv.invoice_no, detail });

  const seenNumbers = new Map<string, number>();
  for (const inv of active) {
    const key = `${inv.doc_type}|${inv.invoice_no.toUpperCase()}`;
    seenNumbers.set(key, (seenNumbers.get(key) ?? 0) + 1);
  }

  for (const inv of active) {
    const party = inv.party;
    const gstin = (party?.gstin || '').trim().toUpperCase();
    const taxTotal = round2(inv.cgst_total + inv.sgst_total + inv.igst_total);
    const interstate = company.state_code !== inv.place_of_supply;

    if (gstin && !isValidGstin(gstin)) {
      add('GSTIN_INVALID', 'fail', inv, `Party ${party?.name || ''} GSTIN "${gstin}" is not a valid 15-character GSTIN.`);
    }
    if ((inv.doc_type === 'sale' || inv.doc_type === 'credit_note') && party?.gst_treatment === 'registered' && !gstin) {
      add('B2B_NO_GSTIN', 'fail', inv, `${party.name} is marked registered but has no GSTIN — this sale will go as B2C in GSTR-1 and the buyer gets no ITC.`);
    }
    if (gstin && isValidGstin(gstin) && party && gstin.slice(0, 2) !== party.state_code) {
      add('GSTIN_STATE_MISMATCH', 'warn', inv, `GSTIN state ${gstin.slice(0, 2)} does not match party state ${party.state_code}.`);
    }
    if ((inv.doc_type === 'sale' || inv.doc_type === 'credit_note') && gstin && isValidGstin(gstin) && inv.place_of_supply !== gstin.slice(0, 2)) {
      add('POS_NOT_BUYER_STATE', 'warn', inv, `Place of supply ${inv.place_of_supply} is not the buyer's GSTIN state ${gstin.slice(0, 2)}. Confirm this is correct (e.g. bill-to/ship-to).`);
    }
    if (interstate && inv.cgst_total + inv.sgst_total > 0) {
      add('POS_TAX_SPLIT', 'fail', inv, 'Inter-state supply but CGST+SGST charged instead of IGST.');
    }
    if (!interstate && inv.igst_total > 0) {
      add('POS_TAX_SPLIT', 'fail', inv, 'Intra-state supply but IGST charged instead of CGST+SGST.');
    }
    if ((regType === 'composition' || regType === 'unregistered') && inv.doc_type === 'sale' && taxTotal > 0) {
      add('GST_CHARGED_NOT_ALLOWED', 'fail', inv, `${regType} company cannot charge GST on sales, but this invoice charges ₹${taxTotal}.`);
    }
    if (inv.doc_type === 'purchase' && taxTotal > 0 && !(gstin && isValidGstin(gstin))) {
      add('ITC_NO_SUPPLIER_GSTIN', 'warn', inv, `Purchase charges ₹${taxTotal} GST but supplier GSTIN is missing/invalid — ITC will be blocked.`);
    }
    if (!gstin && inv.doc_type === 'sale' && interstate && inv.grand_total > B2CL_THRESHOLD) {
      add('B2CL_HIGH_VALUE', 'warn', inv, `Inter-state B2C sale of ₹${inv.grand_total} (above ₹1 lakh) — check place of supply; it is reported in B2CL.`);
    }
    if ((inv.doc_type === 'credit_note' || inv.doc_type === 'debit_note') && !(inv.orig_invoice_no || '').trim()) {
      add('NOTE_NO_ORIGINAL', 'warn', inv, 'Credit/debit note has no original invoice reference.');
    }
    if (period && !inv.invoice_date.startsWith(period)) {
      add('DATE_OUTSIDE_PERIOD', 'warn', inv, `Invoice date ${inv.invoice_date} is outside period ${period}.`);
    }
    if (inv.invoice_date > todayIso) {
      add('FUTURE_DATE', 'warn', inv, `Invoice date ${inv.invoice_date} is in the future.`);
    }
    if (Math.abs(inv.round_off) > 1) {
      add('ROUND_OFF_HIGH', 'warn', inv, `Round-off ₹${inv.round_off} is more than ₹1.`);
    }
    const expectedTotal = round2(inv.subtotal + taxTotal + inv.cess_total + inv.round_off + (inv.additional_charges || 0));
    if (Math.abs(expectedTotal - inv.grand_total) > 1.5) {
      add('TOTAL_MISMATCH', 'fail', inv, `Total ₹${inv.grand_total} does not match taxable + tax + round-off (₹${expectedTotal}).`);
    }
    if (einvoiceOn && regType !== 'composition' && regType !== 'unregistered' && inv.doc_type === 'sale' && gstin && isValidGstin(gstin) && !inv.irn) {
      add('IRN_MISSING', 'warn', inv, 'B2B sale without IRN while e-invoicing is enabled.');
    }
    if ((seenNumbers.get(`${inv.doc_type}|${inv.invoice_no.toUpperCase()}`) ?? 0) > 1) {
      add('DUPLICATE_NUMBER', 'fail', inv, `Invoice number ${inv.invoice_no} is used more than once for ${inv.doc_type}.`);
    }

    for (const line of inv.items) {
      if (!line.hsn_sac || line.hsn_sac.trim().length < 4) {
        add('HSN_MISSING', 'warn', inv, `Item "${line.item_name}" HSN/SAC "${line.hsn_sac || 'blank'}" is missing or under 4 digits.`);
      } else if (!/^\d+$/.test(line.hsn_sac.trim())) {
        add('HSN_NOT_NUMERIC', 'warn', inv, `Item "${line.item_name}" HSN/SAC "${line.hsn_sac}" is not numeric.`);
      }
      if (!GST_SLABS.includes(line.gst_rate)) {
        add('GST_RATE_ODD', 'warn', inv, `Item "${line.item_name}" GST rate ${line.gst_rate}% is not a standard slab.`);
      }
      const lineTax = round2(line.cgst + line.sgst + line.igst);
      const expectedTax = round2((line.taxable_value * line.gst_rate) / 100);
      if (regType !== 'composition' && regType !== 'unregistered' && Math.abs(lineTax - expectedTax) > 1) {
        add('TAX_MISMATCH', 'fail', inv, `Item "${line.item_name}" tax ₹${lineTax} does not match ${line.gst_rate}% of taxable ₹${line.taxable_value} (₹${expectedTax}).`);
      }
      if (line.qty <= 0 || line.rate < 0 || line.taxable_value < 0) {
        add('NEGATIVE_LINE', 'warn', inv, `Item "${line.item_name}" has qty ${line.qty}, rate ₹${line.rate}, taxable ₹${line.taxable_value}.`);
      }
    }
  }

  const fail = issues.filter((i) => i.severity === 'fail').length;
  const warn = issues.filter((i) => i.severity === 'warn').length;
  const score = Math.max(0, Math.min(100, 100 - fail * 10 - warn * 3));
  return { issues, summary: { fail, warn, checked: active.length }, score };
}
