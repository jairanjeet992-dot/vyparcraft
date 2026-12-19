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
  amount_mismatch: 'Amount Mismatch',
  missing_in_books: 'Missing in Books',
  missing_in_portal: 'Missing in Portal',
  duplicate: 'Duplicate',
  suggested: 'Suggested Match',
};

export function effectiveStatus(row: ReconRow, manual: ManualOverrides = {}): ReconStatus {
  if (manual[row.id] === 'matched') return 'matched';
  if (manual[row.id] === 'unmatched') return 'missing_in_books';
  return row.status;
}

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
  'Taxable Diff', 'Tax Diff', 'Match Type', 'Score', 'IMS Suggestion', 'IMS Reason', 'Age (months)', 'Reason', 'Checks',
];

const DOC_WIDTHS = [18, 26, 17, 12, 16, 12, 14, 11, 11, 11, 12, 14, 16, 12, 14, 11, 11, 11, 12, 14, 13, 12, 11, 8, 14, 30, 11, 34, 30];

export function docRow(row: ReconRow, manual: ManualOverrides = {}): XlsxRow {
  const p = row.portal;
  const b = row.books;
  return [
    STATUS_LABEL[effectiveStatus(row, manual)],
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
    row.match_type,
    row.match_score || null,
    row.ims.action === 'na' ? '' : row.ims.action,
    row.ims.reason,
    row.age_months || 0,
    row.reason,
    row.checks.join('; '),
  ];
}

function summarySheet(result: ReconResult, meta: ReconExportMeta, manual: ManualOverrides): XlsxSheetInput {
  const s = result.summary;
  const rows: XlsxRow[] = [
    ['GST Reconciliation Summary', ''],
    ['Company', meta.company_name || ''],
    ['Company GSTIN', meta.company_gstin || ''],
    ['Portal source', meta.source_type ? `GSTR-${meta.source_type}` : ''],
    ['Period', `${meta.period_from || ''} to ${meta.period_to || ''}`],
    ['Generated', new Date().toISOString().slice(0, 10)],
    ['', ''],
    ['Metric', 'Value'],
    ['Portal documents', s.total_portal],
    ['Book documents', s.total_books],
    ['Matched', result.rows.filter((r) => effectiveStatus(r, manual) === 'matched').length],
    ['Amount mismatch', s.amount_mismatch],
    ['Missing in books', s.missing_in_books],
    ['Missing in portal', s.missing_in_portal],
    ['Suggested matches', s.suggested],
    ['Duplicates', s.duplicate],
    ['Portal tax', money(s.portal_tax)],
    ['Books tax', money(s.books_tax)],
    ['Matched tax', money(s.matched_tax)],
    ['ITC at risk (unmatched portal tax)', money(s.at_risk_tax)],
  ];
  return { name: 'Summary', rows, columnWidths: [42, 22], headerRow: false, autoFilter: false };
}

function vendorSheet(result: ReconResult): XlsxSheetInput {
  const rows: XlsxRow[] = [
    ['Supplier', 'Supplier GSTIN', 'Docs', 'Matched', 'Issues', 'Portal Tax', 'Books Tax', 'Tax Diff'],
    ...result.vendors.map((v): XlsxRow => [
      v.supplier_name, v.supplier_gstin, v.docs, v.matched, v.issues,
      money(v.portal_tax), money(v.books_tax), money(v.tax_diff),
    ]),
  ];
  return { name: 'Vendor Summary', rows, columnWidths: [30, 18, 10, 10, 10, 15, 15, 15] };
}

function documentsSheet(name: string, rows: ReconRow[], manual: ManualOverrides): XlsxSheetInput {
  return {
    name,
    rows: [DOC_HEADER, ...rows.map((r) => docRow(r, manual))],
    columnWidths: DOC_WIDTHS,
  };
}

export function vendorRowsOf(result: ReconResult, gstin: string): ReconRow[] {
  return result.rows.filter((r) => (r.portal?.supplier_gstin || r.books?.supplier_gstin || '') === gstin);
}

/** Full workbook: Summary + Documents + Vendor Summary. */
export function fullWorkbookSheets(result: ReconResult, meta: ReconExportMeta, manual: ManualOverrides = {}): XlsxSheetInput[] {
  return [summarySheet(result, meta, manual), documentsSheet('Documents', result.rows, manual), vendorSheet(result)];
}

/** Mismatches-only workbook: Summary + issue documents. */
export function mismatchWorkbookSheets(result: ReconResult, meta: ReconExportMeta, manual: ManualOverrides = {}): XlsxSheetInput[] {
  const issues = result.rows.filter((r) => effectiveStatus(r, manual) !== 'matched');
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
    ],
  };
  return [summary, documentsSheet('Documents', rows, manual)];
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
  for (const v of result.vendors) {
    const label = (v.supplier_gstin || v.supplier_name || 'vendor').replace(/[^\w.-]+/g, '_');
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
