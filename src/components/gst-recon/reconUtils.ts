import {
  findHeaderRow,
  makeDoc,
  parseReconFileText,
  rowsToDocs,
  type ColumnMapping,
  type ItcAvailability,
  type ReconDoc,
  type ReconMode,
  type ReconSource,
  type ReconStatus,
} from '../../../server/gstRecon';
import { readXlsxSheets } from '../../../server/xlsxReader';

export interface LoadedFile {
  name: string;
  source: ReconSource;
  kind: 'json' | 'delimited' | 'xlsx';
  headers: string[];
  header_index: number;
  mapping: ColumnMapping;
  rows: string[][];
  docs: ReconDoc[];
  warnings: string[];
}

export interface SessionMeta {
  id: number;
  name: string;
  period_from: string;
  period_to: string;
  updated_at: string;
}

export interface SmartMatchOptions {
  ignore_amount_diff: boolean;
  tolerance: number;
  ignore_date_diff: boolean;
  date_tolerance_days: number;
  clean_invoice_no: boolean;
  strip_fy_suffix: boolean;
  pan_level_match: boolean;
  suggest_matches: boolean;
}

export const DEFAULT_SMART_OPTIONS: SmartMatchOptions = {
  ignore_amount_diff: true,
  tolerance: 10,
  ignore_date_diff: false,
  date_tolerance_days: 0,
  clean_invoice_no: true,
  strip_fy_suffix: true,
  pan_level_match: true,
  suggest_matches: true,
};

export type PeriodMode = 'month' | 'quarter' | 'custom';

export const MODE_OPTIONS: Array<{ id: ReconMode; label: string; desc: string }> = [
  { id: '2B_vs_PR', label: '2B vs PR', desc: 'GSTR-2B vs Purchase Register' },
  { id: '2A_vs_PR', label: '2A vs PR', desc: 'GSTR-2A vs Purchase Register' },
  { id: '2A_vs_2B', label: '2A vs 2B', desc: 'Compare GSTR-2A against GSTR-2B' },
  { id: '2A_vs_2B_vs_PR', label: '2A vs 2B vs PR', desc: '3-way check across all 3 sources' },
  { id: 'IMS_vs_PR', label: 'IMS vs PR', desc: 'Invoice Management System vs PR' },
];

export const STATUS_LABEL: Record<ReconStatus, string> = {
  matched: 'Matched',
  minor_diff: 'Minor diff',
  amount_mismatch: 'Amount diff',
  date_mismatch: 'Date diff',
  tax_head_mismatch: 'Tax-head diff',
  missing_in_books: 'Missing in PR',
  missing_in_portal: 'Missing in 2A/2B',
  only_in_one_source: 'Only in 1 source',
  duplicate: 'Duplicate',
  suggested: 'Suggested match',
  ims_rejected: 'IMS rejected',
};

export const STATUS_CLASS: Record<ReconStatus, string> = {
  matched: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  minor_diff: 'bg-teal-50 text-teal-700 border-teal-200',
  amount_mismatch: 'bg-amber-50 text-amber-800 border-amber-200',
  date_mismatch: 'bg-sky-50 text-sky-800 border-sky-200',
  tax_head_mismatch: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  missing_in_books: 'bg-rose-50 text-rose-700 border-rose-200',
  missing_in_portal: 'bg-orange-50 text-orange-700 border-orange-200',
  only_in_one_source: 'bg-fuchsia-50 text-fuchsia-700 border-fuchsia-200',
  duplicate: 'bg-purple-50 text-purple-700 border-purple-200',
  suggested: 'bg-blue-50 text-blue-700 border-blue-200',
  ims_rejected: 'bg-rose-100 text-rose-800 border-rose-300',
};

export const ITC_LABEL: Record<ItcAvailability, string> = {
  claimable: 'Claimable',
  hold: 'On hold / Review',
  not_to_claim: 'Do not claim',
  na: 'N/A',
};

export const ITC_CLASS: Record<ItcAvailability, string> = {
  claimable: 'bg-emerald-100 text-emerald-800',
  hold: 'bg-amber-100 text-amber-800',
  not_to_claim: 'bg-rose-100 text-rose-800',
  na: 'bg-slate-100 text-slate-500',
};

export function quarterBounds(fyStartYear: number, q: 'Q1' | 'Q2' | 'Q3' | 'Q4'): { from: string; to: string } {
  switch (q) {
    case 'Q1':
      return { from: `${fyStartYear}-04`, to: `${fyStartYear}-06` };
    case 'Q2':
      return { from: `${fyStartYear}-07`, to: `${fyStartYear}-09` };
    case 'Q3':
      return { from: `${fyStartYear}-10`, to: `${fyStartYear}-12` };
    case 'Q4':
      return { from: `${fyStartYear + 1}-01`, to: `${fyStartYear + 1}-03` };
  }
}

const MAPPING_STORE_KEY = 'vyparcraft_recon_mappings';

export function loadMappingMemory(): Record<string, ColumnMapping> {
  try {
    return JSON.parse(localStorage.getItem(MAPPING_STORE_KEY) || '{}') as Record<string, ColumnMapping>;
  } catch {
    return {};
  }
}

export function rememberMapping(headers: string[], mapping: ColumnMapping) {
  if (headers.length === 0) return;
  const all = loadMappingMemory();
  all[headers.join('|')] = mapping;
  localStorage.setItem(MAPPING_STORE_KEY, JSON.stringify(all));
}

export function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function downloadCsv(filename: string, rows: string[][]) {
  const csv = '\uFEFF' + rows.map((r) => r.join(',')).join('\n');
  downloadBlob(filename, new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
}

export async function parseUploadedReconFile(file: File, source: ReconSource): Promise<LoadedFile> {
  const memory = loadMappingMemory();
  if (/\.(xlsx|xls)$/i.test(file.name)) {
    const sheets = await readXlsxSheets(await file.arrayBuffer());
    let best: { rows: string[][]; header_index: number; mapping: ColumnMapping; score: number } | null = null;
    for (const sheet of sheets) {
      const found = findHeaderRow(sheet.rows);
      const score = Object.keys(found.mapping).length + sheet.rows.length / 100000;
      if (!best || score > best.score) {
        best = { rows: sheet.rows, header_index: found.index, mapping: found.mapping, score };
      }
    }
    const rows = best?.rows ?? [];
    const headerIndex = best?.header_index ?? 0;
    const headers = rows[headerIndex] ?? [];
    const mapping = memory[headers.join('|')] ?? best?.mapping ?? {};
    return {
      name: file.name,
      source,
      kind: 'xlsx',
      headers,
      header_index: headerIndex,
      mapping,
      rows,
      docs: rowsToDocs(rows, headerIndex, mapping, source, file.name),
      warnings: mapping.invoice_no === undefined ? [`${file.name}: invoice number column not detected`] : [],
    };
  }
  const text = await file.text();
  const parsed = parseReconFileText(file.name, text, source);
  if (parsed.kind === 'delimited' && memory[parsed.headers.join('|')]) {
    const mapping = memory[parsed.headers.join('|')];
    return {
      name: file.name,
      source,
      kind: 'delimited',
      headers: parsed.headers,
      header_index: parsed.header_index,
      mapping,
      rows: parsed.rows,
      docs: rowsToDocs(parsed.rows, parsed.header_index, mapping, source, file.name),
      warnings: parsed.warnings,
    };
  }
  return {
    name: file.name,
    source,
    kind: parsed.kind,
    headers: parsed.headers,
    header_index: parsed.header_index,
    mapping: parsed.mapping,
    rows: parsed.rows,
    docs: parsed.docs,
    warnings: parsed.warnings,
  };
}

/** Rich sample data demonstrating every reconciliation category and smart check. */
export function buildSampleReconData(period: string, companyGstin = '29AAAPL1234C1ZA'): {
  portal2B: LoadedFile;
  portal2A: LoadedFile;
  books: LoadedFile;
} {
  const ym = (period || '2026-12').slice(0, 7);
  const acme = '29AABCN5544K1Z4';
  const acmeMh = '27AABCN5544K1Z8'; // Same PAN as acme
  const sharma = '27AAKCS1234F1ZI';
  const kiran = '29AABCK7788M1ZL';
  const metro = '07AABCM9900P1Z1';

  const portal2BDocs: ReconDoc[] = [
    // 1. Clean exact match (invoice format differs: slashes + leading zero + FY suffix)
    makeDoc({ source: 'gstr2b', source_file: 'sample-2b.json', supplier_gstin: acme, supplier_name: 'Acme Traders', recipient_gstin: companyGstin, invoice_no: 'INV/2026-27/001', invoice_date: `${ym}-05`, taxable_value: 10000, cgst: 900, sgst: 900, ims_action_in_file: 'accept' }),
    // 2. Minor diff (₹4 rounding within ₹10 tolerance)
    makeDoc({ source: 'gstr2b', source_file: 'sample-2b.json', supplier_gstin: acme, supplier_name: 'Acme Traders', recipient_gstin: companyGstin, invoice_no: 'INV-002', invoice_date: `${ym}-06`, taxable_value: 5000, cgst: 450, sgst: 450, ims_action_in_file: 'pending' }),
    // 3. Amount difference (beyond tolerance)
    makeDoc({ source: 'gstr2b', source_file: 'sample-2b.json', supplier_gstin: sharma, supplier_name: 'Sharma Enterprises', recipient_gstin: companyGstin, invoice_no: 'SE-77', invoice_date: `${ym}-08`, taxable_value: 25000, igst: 4500, ims_action_in_file: 'accept' }),
    // 4. Tax-head mismatch (IGST vs CGST+SGST)
    makeDoc({ source: 'gstr2b', source_file: 'sample-2b.json', supplier_gstin: metro, supplier_name: 'Metro Logistics', recipient_gstin: companyGstin, invoice_no: 'ML-401', invoice_date: `${ym}-10`, taxable_value: 12000, igst: 2160, ims_action_in_file: 'pending' }),
    // 5. Missing in PR (books)
    makeDoc({ source: 'gstr2b', source_file: 'sample-2b.json', supplier_gstin: sharma, supplier_name: 'Sharma Enterprises', recipient_gstin: companyGstin, invoice_no: 'SE-88', invoice_date: `${ym}-12`, taxable_value: 18000, igst: 3240, ims_action_in_file: 'pending' }),
    // 6. Suggested match (typo: K-1005 vs K-1006)
    makeDoc({ source: 'gstr2b', source_file: 'sample-2b.json', supplier_gstin: kiran, supplier_name: 'Kiran Hardware', recipient_gstin: companyGstin, invoice_no: 'K-1005', invoice_date: `${ym}-14`, taxable_value: 8000, cgst: 720, sgst: 720 }),
    // 7. Credit note matched
    makeDoc({ source: 'gstr2b', source_file: 'sample-2b.json', doc_type: 'credit_note', supplier_gstin: acme, supplier_name: 'Acme Traders', recipient_gstin: companyGstin, invoice_no: 'CN-11', invoice_date: `${ym}-15`, taxable_value: 2000, cgst: 180, sgst: 180, ims_action_in_file: 'accept' }),
    // 8. Wrong recipient GSTIN (not to be claimed!)
    makeDoc({ source: 'gstr2b', source_file: 'sample-2b.json', supplier_gstin: metro, supplier_name: 'Metro Logistics', recipient_gstin: '27ZZZZZ9999Z1Z1', invoice_no: 'ML-999', invoice_date: `${ym}-16`, taxable_value: 6000, igst: 1080, ims_action_in_file: 'reject' }),
    // 9. PAN-level match (supplier filed from MH GSTIN, booked under KA GSTIN)
    makeDoc({ source: 'gstr2b', source_file: 'sample-2b.json', supplier_gstin: acmeMh, supplier_name: 'Acme Traders (MH)', recipient_gstin: companyGstin, invoice_no: 'MH-303', invoice_date: `${ym}-17`, taxable_value: 15000, igst: 2700 }),
    // 10. Duplicate in 2B
    makeDoc({ source: 'gstr2b', source_file: 'sample-2b.json', supplier_gstin: kiran, supplier_name: 'Kiran Hardware', recipient_gstin: companyGstin, invoice_no: 'K-2001', invoice_date: `${ym}-18`, taxable_value: 4000, cgst: 360, sgst: 360 }),
    makeDoc({ source: 'gstr2b', source_file: 'sample-2b.json', supplier_gstin: kiran, supplier_name: 'Kiran Hardware', recipient_gstin: companyGstin, invoice_no: 'K-2001', invoice_date: `${ym}-18`, taxable_value: 4000, cgst: 360, sgst: 360 }),
  ];

  const portal2ADocs: ReconDoc[] = [
    ...portal2BDocs.slice(0, 7).map((d) => ({ ...d, id: `2a-${d.id}`, source: 'gstr2a' as const, source_file: 'sample-2a.json' })),
    // Extra invoice only in 2A (late supplier filing after 2B cut-off)
    makeDoc({ source: 'gstr2a', source_file: 'sample-2a.json', supplier_gstin: sharma, supplier_name: 'Sharma Enterprises', recipient_gstin: companyGstin, invoice_no: 'SE-95', invoice_date: `${ym}-20`, taxable_value: 9500, igst: 1710 }),
  ];

  const bookDocs: ReconDoc[] = [
    makeDoc({ source: 'books', source_file: 'sample-pr.csv', supplier_gstin: acme, supplier_name: 'Acme Traders', recipient_gstin: companyGstin, invoice_no: 'inv-1', invoice_date: `${ym}-05`, taxable_value: 10000, cgst: 900, sgst: 900 }),
    makeDoc({ source: 'books', source_file: 'sample-pr.csv', supplier_gstin: acme, supplier_name: 'Acme Traders', recipient_gstin: companyGstin, invoice_no: 'INV-002', invoice_date: `${ym}-06`, taxable_value: 5004, cgst: 450, sgst: 450 }),
    makeDoc({ source: 'books', source_file: 'sample-pr.csv', supplier_gstin: sharma, supplier_name: 'Sharma Enterprises', recipient_gstin: companyGstin, invoice_no: 'SE-77', invoice_date: `${ym}-08`, taxable_value: 22000, igst: 3960 }),
    makeDoc({ source: 'books', source_file: 'sample-pr.csv', supplier_gstin: metro, supplier_name: 'Metro Logistics', recipient_gstin: companyGstin, invoice_no: 'ML-401', invoice_date: `${ym}-10`, taxable_value: 12000, cgst: 1080, sgst: 1080 }),
    makeDoc({ source: 'books', source_file: 'sample-pr.csv', supplier_gstin: kiran, supplier_name: 'Kiran Hardware', recipient_gstin: companyGstin, invoice_no: 'K-1006', invoice_date: `${ym}-14`, taxable_value: 8000, cgst: 720, sgst: 720 }),
    makeDoc({ source: 'books', source_file: 'sample-pr.csv', doc_type: 'credit_note', supplier_gstin: acme, supplier_name: 'Acme Traders', recipient_gstin: companyGstin, invoice_no: 'CN-11', invoice_date: `${ym}-15`, taxable_value: 2000, cgst: 180, sgst: 180 }),
    makeDoc({ source: 'books', source_file: 'sample-pr.csv', supplier_gstin: acme, supplier_name: 'Acme Traders', recipient_gstin: companyGstin, invoice_no: 'MH-303', invoice_date: `${ym}-17`, taxable_value: 15000, igst: 2700 }),
    makeDoc({ source: 'books', source_file: 'sample-pr.csv', supplier_gstin: kiran, supplier_name: 'Kiran Hardware', recipient_gstin: companyGstin, invoice_no: 'K-2001', invoice_date: `${ym}-18`, taxable_value: 4000, cgst: 360, sgst: 360 }),
    // Missing in 2A/2B (supplier hasn't filed yet)
    makeDoc({ source: 'books', source_file: 'sample-pr.csv', supplier_gstin: sharma, supplier_name: 'Sharma Enterprises', recipient_gstin: companyGstin, invoice_no: 'SE-99', invoice_date: `${ym}-21`, taxable_value: 11000, igst: 1980 }),
  ];

  const wrap = (name: string, source: ReconSource, kind: LoadedFile['kind'], docs: ReconDoc[]): LoadedFile => ({
    name,
    source,
    kind,
    headers: [],
    header_index: 0,
    mapping: {},
    rows: [],
    warnings: [],
    docs,
  });

  return {
    portal2B: wrap('sample-gstr2b.json', 'gstr2b', 'json', portal2BDocs),
    portal2A: wrap('sample-gstr2a.json', 'gstr2a', 'json', portal2ADocs),
    books: wrap('sample-purchase-register.csv', 'books', 'delimited', bookDocs),
  };
}
