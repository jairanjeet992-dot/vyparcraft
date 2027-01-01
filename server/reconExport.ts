/**
 * Builds Excel workbooks (full / mismatches / per-vendor) and vendor email
 * bodies from a GST reconciliation result. Pure logic over gstRecon types;
 * binary generation lives in xlsxWriter.ts.
 */

import type { ReconResult, ReconRow, ReconStatus } from './gstRecon.ts';
import { buildXlsx, buildZip, type XlsxRow, type XlsxSheetInput } from './xlsxWriter.ts';

export type ManualOverrides = Record<string, 'matched' | 'unmatched'>;

export interface ReconExportMeta {
  company_name?: string;
  company_gstin?: string;
  period_from?: string;
  period_to?: string;
  source_type?: string;
}

export const STATUS_LABEL: Record<ReconStatus, string> = {
  matched: 'Matched',
  minor_diff: 'Minor Difference',
  amount_mismatch: 'Amount Difference',
  date_mismatch: 'Date Difference',
  tax_head_mismatch: 'Tax-Head Difference',
  missing_in_books: 'Missing in PR',
  missing_in_portal: 'Missing in 2A/2B',
  only_in_one_source: 'Only in One Source',
  duplicate: 'Duplicate',
  suggested: 'Suggested Match',
  ims_rejected: 'IMS Rejected',
};

export function effectiveStatus(row: ReconRow, manual: ManualOverrides = {}): ReconStatus {
  // IMS-rejected documents must never become claimable via a manual
  // override — the portal rejection stands until the supplier re-files.
  if (row.status === 'ims_rejected') return 'ims_rejected';
  if (manual[row.id] === 'matched') return 'matched';
  if (manual[row.id] === 'unmatched') return 'missing_in_books';
  return row.status;
}

const isCleanStatus = (s: ReconStatus) => s === 'matched' || s === 'minor_diff';

const money = (v: number | undefined) => ({ value: v ?? null, format: 'money' as const });
const asDate = (iso: string | undefined) => {
  if (!iso) return null;
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime()) ? iso : { value: d, format: 'date' as const };
};

export const DOC_HEADER = [
  'Status', 'Supplier', 'Supplier GSTIN', 'Doc Type',
  'Portal Invoice', 'Portal Date', 'Portal Taxable', 'Portal CGST', 'Portal SGST', 'Portal IGST', 'Portal Tax', 'Portal Total',
  'Book Invoice', 'Book Date', 'Book Taxable', 'Book CGST', 'Book SGST', 'Book IGST', 'Book Tax', 'Book Total',
  'Taxable Diff', 'Tax Diff', 'Date Diff (days)', 'Tax-Head Diff', 'ITC Availability',
  'Match Type', 'Score', 'IMS Action (File)', 'IMS Suggestion', 'IMS Reason', 'Carry Forward', 'Age (months)', 'Reason', 'Checks',
];

const DOC_WIDTHS = [20, 26, 17, 13, 16, 12, 14, 11, 11, 11, 12, 14, 16, 12, 14, 11, 11, 11, 12, 14, 13, 12, 12, 12, 15, 11, 8, 16, 14, 34, 14, 11, 34, 30];

export function docRow(row: ReconRow, manual: ManualOverrides = {}): XlsxRow {
  const p = row.portal ?? row.gstr2b ?? row.gstr2a;
  const b = row.books;
  const st = effectiveStatus(row, manual);
  return [
    STATUS_LABEL[st],
    p?.supplier_name || b?.supplier_name || '',
    p?.supplier_gstin || b?.supplier_gstin || '',
    (p?.doc_type || b?.doc_type || 'invoice').replace('_', ' '),
    p?.invoice_no ?? '',
    asDate(p?.invoice_date),
    money(p?.taxable_value), money(p?.cgst), money(p?.sgst), money(p?.igst), money(p?.total_tax), money(p?.total_value),
    b?.invoice_no ?? '',
    asDate(b?.invoice_date),
    money(b?.taxable_value), money(b?.cgst), money(b?.sgst), money(b?.igst), money(b?.total_tax), money(b?.total_value),
    money(row.taxable_diff),
    money(row.tax_diff),
    row.date_diff_days ?? 0,
    row.tax_head_diff ? 'Yes' : 'No',
    st === 'ims_rejected' ? 'not_to_claim' : (row.itc_availability ?? 'hold'),
    row.match_type,
    row.match_score || null,
    p?.ims_action_in_file ?? '',
    row.ims.action === 'na' ? '' : row.ims.action,
    row.ims.reason,
    row.is_carry_forward ? (row.carry_forward_status === 'resolved' ? 'Resolved' : 'Pending') : '',
    row.age_months || 0,
    row.reason,
    row.checks.join('; '),
  ];
}

function summarySheet(result: ReconResult, meta: ReconExportMeta, manual: ManualOverrides): XlsxSheetInput {
  const s = result.summary;
  const countEff = (st: ReconStatus) => result.rows.filter((r) => effectiveStatus(r, manual) === st).length;
  const matchedTotal = countEff('matched') + countEff('minor_diff');
  const matchPct = result.rows.length > 0 ? Math.round((matchedTotal / result.rows.length) * 10000) / 100 : 0;
  const rows: XlsxRow[] = [
    ['GST Reconciliation Summary', ''],
    ['Company', meta.company_name || ''],
    ['Company GSTIN', meta.company_gstin || ''],
    ['Reconciliation mode', meta.source_type || result.mode || '2B vs PR'],
    ['Period', `${meta.period_from || ''} to ${meta.period_to || ''}`],
    ['Generated', new Date().toISOString().slice(0, 10)],
    ['', ''],
    ['Metric', 'Value'],
    ['Portal documents', s.total_portal],
    ['Book documents', s.total_books],
    ['Match percentage (%)', matchPct],
    ['Matched', countEff('matched')],
    ['Minor difference (within tolerance)', countEff('minor_diff')],
    ['Amount difference', countEff('amount_mismatch')],
    ['Date difference', countEff('date_mismatch')],
    ['Tax-head difference (IGST vs CGST/SGST)', countEff('tax_head_mismatch')],
    ['Missing in PR (Books)', countEff('missing_in_books')],
    ['Missing in 2A/2B (Portal)', countEff('missing_in_portal')],
    ['Only in one source', countEff('only_in_one_source')],
    ['Suggested matches (awaiting review)', countEff('suggested')],
    ['Duplicates', countEff('duplicate')],
    ['Credit / Debit notes', s.credit_debit_notes ?? 0],
    ['Portal tax', money(s.portal_tax)],
    ['Books tax', money(s.books_tax)],
    ['Matched ITC', money(s.matched_tax)],
    ['ITC at risk', money(s.at_risk_tax)],
    ['ITC not to claim', money(s.not_to_claim_tax ?? 0)],
    ['Carry-forward resolved', s.cf_resolved ?? 0],
    ['Carry-forward still pending', s.cf_pending ?? 0],
    ['IMS suggested — Accept', s.ims_accept ?? 0],
    ['IMS suggested — Reject', s.ims_reject ?? 0],
    ['IMS suggested — Keep pending', s.ims_pending ?? 0],
  ];
  return { name: 'Summary', rows, columnWidths: [44, 22], headerRow: false, autoFilter: false };
}

function vendorSheet(result: ReconResult): XlsxSheetInput {
  const rows: XlsxRow[] = [
    ['Supplier', 'Supplier GSTIN', 'Docs', 'Matched', 'Issues', 'Portal Tax', 'Books Tax', 'Tax Diff', 'ITC at Risk', 'Not to Claim'],
    ...result.vendors.map((v): XlsxRow => [
      v.supplier_name, v.supplier_gstin, v.docs, v.matched, v.issues,
      money(v.portal_tax), money(v.books_tax), money(v.tax_diff),
      money(v.at_risk_tax ?? 0), money(v.not_to_claim_tax ?? 0),
    ]),
  ];
  return { name: 'Vendor Summary', rows, columnWidths: [30, 18, 10, 10, 10, 15, 15, 15, 15, 15] };
}

function documentsSheet(name: string, rows: ReconRow[], manual: ManualOverrides): XlsxSheetInput {
  return {
    name,
    rows: [DOC_HEADER, ...rows.map((r) => docRow(r, manual))],
    columnWidths: DOC_WIDTHS,
  };
}

export function vendorRowsOf(result: ReconResult, gstin: string): ReconRow[] {
  return result.rows.filter((r) => ((r.portal ?? r.books ?? r.gstr2a ?? r.gstr2b)?.supplier_gstin || '') === gstin);
}

/** Full workbook: Summary + Documents + Vendor Summary. */
export function fullWorkbookSheets(result: ReconResult, meta: ReconExportMeta, manual: ManualOverrides = {}): XlsxSheetInput[] {
  return [summarySheet(result, meta, manual), documentsSheet('Documents', result.rows, manual), vendorSheet(result)];
}

/** Mismatches-only workbook: Summary + issue documents. */
export function mismatchWorkbookSheets(result: ReconResult, meta: ReconExportMeta, manual: ManualOverrides = {}): XlsxSheetInput[] {
  const issues = result.rows.filter((r) => !isCleanStatus(effectiveStatus(r, manual)));
  return [summarySheet(result, meta, manual), documentsSheet('Mismatches', issues, manual)];
}

/** One vendor's workbook: their summary line + their documents. */
export function vendorWorkbookSheets(
  result: ReconResult,
  gstin: string,
  meta: ReconExportMeta,
  manual: ManualOverrides = {},
): XlsxSheetInput[] {
  const vendor = result.vendors.find((v) => v.supplier_gstin === gstin);
  const rows = vendorRowsOf(result, gstin);
  const summary: XlsxSheetInput = {
    name: 'Summary',
    headerRow: false,
    autoFilter: false,
    columnWidths: [42, 26],
    rows: [
      ['GST Reconciliation — Vendor Report', ''],
      ['Supplier', vendor?.supplier_name || ''],
      ['Supplier GSTIN', gstin],
      ['Buyer', meta.company_name || ''],
      ['Buyer GSTIN', meta.company_gstin || ''],
      ['Period', `${meta.period_from || ''} to ${meta.period_to || ''}`],
      ['', ''],
      ['Documents', vendor?.docs ?? rows.length],
      ['Matched', vendor?.matched ?? 0],
      ['Issues to correct', vendor?.issues ?? 0],
      ['Portal tax', money(vendor?.portal_tax)],
      ['Books tax', money(vendor?.books_tax)],
      ['Tax difference', money(vendor?.tax_diff)],
      ['ITC at risk', money(vendor?.at_risk_tax ?? 0)],
    ],
  };
  return [summary, documentsSheet('Documents', rows, manual)];
}

/** Vendor email import Excel template (pre-filled with current vendors if supplied). */
export async function buildVendorEmailTemplateXlsx(
  vendors: Array<{ supplier_gstin: string; supplier_name: string; email?: string }> = [],
): Promise<Uint8Array> {
  const rows: XlsxRow[] = [
    ['Supplier GSTIN', 'Supplier Name', 'Email'],
    ...(vendors.length > 0
      ? vendors.map((v): XlsxRow => [v.supplier_gstin, v.supplier_name, v.email || ''])
      : [['29AABCN5544K1Z4', 'Sample Traders Pvt Ltd', 'accounts@sampletraders.in']]),
  ];
  return buildXlsx([{ name: 'Vendor Emails', rows, columnWidths: [20, 32, 34] }]);
}

export async function buildReconXlsx(
  kind: 'full' | 'mismatches' | 'vendor',
  result: ReconResult,
  meta: ReconExportMeta,
  manual: ManualOverrides = {},
  vendorGstin = '',
): Promise<Uint8Array> {
  const sheets =
    kind === 'full'
      ? fullWorkbookSheets(result, meta, manual)
      : kind === 'mismatches'
        ? mismatchWorkbookSheets(result, meta, manual)
        : vendorWorkbookSheets(result, vendorGstin, meta, manual);
  return buildXlsx(sheets);
}

/** ZIP with one Excel file per vendor (vendors with issues first). */
export async function buildAllVendorsZip(
  result: ReconResult,
  meta: ReconExportMeta,
  manual: ManualOverrides = {},
): Promise<Uint8Array> {
  const files = [];
  const usedNames = new Map<string, number>();
  for (const v of result.vendors) {
    const base = (v.supplier_gstin || v.supplier_name || 'vendor').replace(/[^\w.-]+/g, '_');
    const seen = usedNames.get(base) ?? 0;
    usedNames.set(base, seen + 1);
    const label = seen === 0 ? base : `${base}_${seen + 1}`;
    files.push({
      name: `gst-recon-${label}.xlsx`,
      data: await buildReconXlsx('vendor', result, meta, manual, v.supplier_gstin),
    });
  }
  if (files.length === 0) throw new Error('No vendors in this reconciliation');
  return buildZip(files);
}

// ---------------------------------------------------------------------------
// Vendor email content
// ---------------------------------------------------------------------------

export function vendorEmailSubject(gstin: string, meta: ReconExportMeta): string {
  return `GST reconciliation differences — ${gstin} (${meta.period_from || ''} to ${meta.period_to || ''})`;
}

export function vendorEmailBody(
  result: ReconResult,
  gstin: string,
  meta: ReconExportMeta,
  manual: ManualOverrides = {},
): string {
  const vendor = result.vendors.find((v) => v.supplier_gstin === gstin);
  const issues = vendorRowsOf(result, gstin).filter((r) => effectiveStatus(r, manual) !== 'matched');
  const lines = issues.map((r) => {
    const doc = r.portal ?? r.books;
    return `- ${doc?.invoice_no || ''} dated ${doc?.invoice_date || ''}: ${STATUS_LABEL[effectiveStatus(r, manual)]} — ${r.reason}`;
  });
  return [
    `Dear ${vendor?.supplier_name || 'Sir/Madam'},`,
    '',
    `GST reconciliation for ${meta.period_from || ''} to ${meta.period_to || ''} shows ${issues.length} difference(s) for your GSTIN ${gstin}` +
      (meta.company_name ? ` against our books (${meta.company_name}${meta.company_gstin ? `, GSTIN ${meta.company_gstin}` : ''})` : '') +
      '. The attached Excel file has the document-wise details.',
    '',
    ...(lines.length ? lines : ['No differences — all documents matched.']),
    '',
    'Please check and correct/amend in your GSTR-1 (or issue the missing documents) so that our Input Tax Credit matches your filing.',
    '',
    'Regards,',
    meta.company_name || 'Accounts Team',
  ].join('\n');
}
