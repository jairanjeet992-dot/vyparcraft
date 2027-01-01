import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import {
  buildReviewRows,
  detectHeaderAndMapping,
  extractNarrationInfo,
  parseAmountCell,
  parseBankDate,
  parseStatementTextLines,
  patternKeyFor,
  splitDelimitedText,
  summarizeImport,
  tabularRowsToTxns,
  type EnrichContext,
} from './bankImport.ts';
import { buildXlsx } from './xlsxWriter.ts';
import type { BankImportParseResult, BankImportRow } from '../src/types.ts';

const EMPTY_CTX: EnrichContext = { learned: [], parties: [], keywordRules: [], existing: [] };

function parseCsv(text: string, ctx: EnrichContext = EMPTY_CTX) {
  const split = splitDelimitedText(text);
  assert.ok(split, 'expected tabular text');
  const det = detectHeaderAndMapping(split.rows);
  const extract = tabularRowsToTxns(split.rows, det.headerIndex, det.mapping, det.preamble);
  const rows = buildReviewRows(extract, ctx);
  const { summary, warnings } = summarizeImport(rows, extract.opening_balance, extract.stated_closing_balance);
  return { det, extract, rows, summary, warnings };
}

// Sample kit files (~/workspace/proactivity/bank-statement-test-kit)
const SBI_CSV = `Txn Date,Description,Debit,Credit,Balance
01/12/2026,UPI/CR/512345678901/SHREE TRADERS/UTIB/shreetraders@okaxis,,25000.00,125000.00
02/12/2026,NEFT*HDFC0001234*MAA ENTERPRISES*INV 1042,18400.00,,106600.00
03/12/2026,GST CHALLAN 23AABCE1234F1ZD CPIN 26122300012345,12420.00,,94180.00
05/12/2026,CASH DEPOSIT SELF BRANCH INDORE,,50000.00,144180.00
07/12/2026,UPI/DR/512398765432/AMAZON PAY/amazon@apl,2999.00,,141181.00
10/12/2026,SALARY DEC 2026 STAFF PAYMENT,45000.00,,96181.00
12/12/2026,BANK CHARGES SMS ALERT QTR,118.00,,96063.00
15/12/2026,IMPS/CR/RAHUL SHARMA/9876543210,,7500.00,103563.00
15/12/2026,IMPS/CR/RAHUL SHARMA/9876543210,,7500.00,111063.00
20/12/2026,INTEREST CREDIT QTR,,1240.00,112303.00
22/12/2026,EMI HDFC LOAN A/C XXXX4521,15600.00,,96703.00`;

const HDFC_CSV = `Date,Narration,Withdrawal Amt.,Deposit Amt.,Closing Balance
01-Dec-2026,UPI-GUPTA STORES-guptastores@okhdfcbank,,11250.00,36250.00
04-Dec-2026,NEFT DR-ICIC0005678-PATEL PACKAGING,9300.00,,26950.00
09-Dec-2026,TDS CHALLAN BSR 0510308 TAN BPLX12345E,3600.00,,23350.00
14-Dec-2026,CHQ PAID 000123 RENT OFFICE DEC,12000.00,,11350.00
18-Dec-2026,RTGS CR-VERMA INDUSTRIES,,60000.00,71350.00
21-Dec-2026,ATM CASH WDL INDORE,10000.00,,61350.00`;

describe('bank import: date & amount variants', () => {
  it('parses every common Indian statement date format', () => {
    assert.equal(parseBankDate('01/12/26'), '2026-12-01');
    assert.equal(parseBankDate('01/12/2026'), '2026-12-01');
    assert.equal(parseBankDate('01-12-2026'), '2026-12-01');
    assert.equal(parseBankDate('01.12.2026'), '2026-12-01');
    assert.equal(parseBankDate('01-Dec-2026'), '2026-12-01');
    assert.equal(parseBankDate('1 Dec 2026'), '2026-12-01');
    assert.equal(parseBankDate('2026-12-01'), '2026-12-01');
    assert.equal(parseBankDate('46357'), '2026-12-01'); // Excel serial
    assert.equal(parseBankDate('32/13/2026'), null);
    assert.equal(parseBankDate('not a date'), null);
  });

  it('parses Indian-format amounts, Dr/Cr suffixes and bracket negatives', () => {
    assert.deepEqual(parseAmountCell('1,25,000.00'), { value: 125000, tag: null });
    assert.deepEqual(parseAmountCell('₹ 2,999.00'), { value: 2999, tag: null });
    assert.deepEqual(parseAmountCell('500.00 Dr'), { value: 500, tag: 'DR' });
    assert.deepEqual(parseAmountCell('500.00Cr'), { value: 500, tag: 'CR' });
    assert.deepEqual(parseAmountCell('(1,200.00)'), { value: -1200, tag: null });
    assert.deepEqual(parseAmountCell('-450.50'), { value: -450.5, tag: null });
    assert.equal(parseAmountCell(''), null);
    assert.equal(parseAmountCell('-'), null);
  });
});

describe('bank import: sample kit statements', () => {
  it('SBI kit: 11 rows, debit 94537, credit 91240, closing 96703, duplicate flagged', () => {
    const { det, rows, summary, warnings } = parseCsv(SBI_CSV);
    assert.equal(det.confident, true);
    assert.equal(summary.row_count, 11);
    assert.equal(summary.total_debit, 94537);
    assert.equal(summary.total_credit, 91240);
    assert.equal(summary.opening_balance, 100000);
    assert.equal(summary.closing_balance, 96703);
    assert.equal(summary.balance_ok, true);
    assert.deepEqual(warnings, []);
    const dup = rows[8];
    assert.equal(dup.party_name, 'Rahul Sharma');
    assert.equal(dup.duplicate_of, 8);
    assert.equal(dup.selected, false);
    assert.equal(rows[7].selected, true);
    // Suggestions from the kit expectations
    assert.equal(rows[2].suggested_ledger, 'GST Payable');
    assert.equal(rows[2].confidence, 'sure');
    assert.equal(rows[2].gstin, '23AABCE1234F1ZD');
    assert.equal(rows[3].target_type, 'contra');
    assert.equal(rows[5].suggested_ledger, 'Staff Salary');
    assert.equal(rows[6].suggested_ledger, 'Bank Charges');
    assert.equal(rows[9].suggested_ledger, 'Interest Income');
    assert.equal(rows[9].target_type, 'income');
    assert.equal(rows[10].suggested_ledger, 'Loan EMI');
    assert.equal(rows[0].party_name, 'Shree Traders');
    assert.equal(rows[1].party_name, 'Maa Enterprises');
  });

  it('HDFC kit: 6 rows, debit 34900, credit 71250, closing 61350 (Withdrawal/Deposit headers)', () => {
    const { det, rows, summary } = parseCsv(HDFC_CSV);
    assert.equal(det.confident, true);
    assert.equal(summary.row_count, 6);
    assert.equal(summary.total_debit, 34900);
    assert.equal(summary.total_credit, 71250);
    assert.equal(summary.opening_balance, 25000);
    assert.equal(summary.closing_balance, 61350);
    assert.equal(summary.balance_ok, true);
    assert.equal(rows[0].party_name, 'Gupta Stores');
    assert.equal(rows[1].party_name, 'Patel Packaging');
    assert.equal(rows[2].suggested_ledger, 'TDS Payable');
    assert.equal(rows[3].suggested_ledger, 'Office Rent');
    assert.equal(rows[3].cheque_no, '000123');
    assert.equal(rows[4].party_name, 'Verma Industries');
    assert.equal(rows[5].target_type, 'contra');
  });
});

describe('bank import: other bank formats (no fixed layout assumed)', () => {
  it('(a) single Amount column + Dr/Cr column, DD/MM/YY dates, preamble + opening row, Indian commas', () => {
    const csv = [
      'KOTAK MAHINDRA BANK',
      'Account No: 1234567890,Branch: Indore',
      'Txn Date,Particulars,Amount,Dr/Cr,Balance',
      '01/12/26,Opening Balance,,,"50,000.00"',
      '02/12/26,UPI/DR/512300000001/SWIGGY/swiggy@okhdfc,"1,250.00",Dr,"48,750.00"',
      '03/12/26,NEFT CR-HDFC0009999-KAVERI RETAIL,"30,000.00",Cr,"78,750.00"',
      '05/12/26,ATM CASH WDL INDORE,"5,000.00",Dr,"73,750.00"',
    ].join('\n');
    const { det, rows, summary } = parseCsv(csv);
    assert.equal(det.confident, true);
    assert.equal(summary.row_count, 3);
    assert.equal(summary.total_debit, 6250);
    assert.equal(summary.total_credit, 30000);
    assert.equal(summary.opening_balance, 50000);
    assert.equal(summary.closing_balance, 73750);
    assert.equal(summary.balance_ok, true);
    assert.equal(rows[0].party_name, 'Swiggy');
    assert.equal(rows[1].party_name, 'Kaveri Retail');
    assert.equal(rows[2].target_type, 'contra');
  });

  it('(b) DD-Mon-YYYY with value-date + cheque columns and different header names', () => {
    const csv = [
      'Value Date,Date,Description,Cheque No,Withdrawal,Deposit,Balance',
      '02-Dec-2026,02-Dec-2026,RTGS CR-VERMA INDUSTRIES,, ,40000.00,60000.00',
      '04-Dec-2026,04-Dec-2026,CHQ PAID RENT OFFICE,000456,12000.00,,48000.00',
      '06-Dec-2026,06-Dec-2026,BANK CHARGES QTR,,236.00,,47764.00',
    ].join('\n');
    const { det, rows, summary } = parseCsv(csv);
    assert.equal(det.confident, true);
    assert.equal(summary.row_count, 3);
    assert.equal(summary.total_debit, 12236);
    assert.equal(summary.total_credit, 40000);
    assert.equal(summary.opening_balance, 20000);
    assert.equal(summary.closing_balance, 47764);
    assert.equal(summary.balance_ok, true);
    assert.equal(rows[1].cheque_no, '000456');
    assert.equal(rows[1].suggested_ledger, 'Office Rent');
  });

  it('(c) no balance column, YYYY-MM-DD dates, multi-line narration continuation row', () => {
    const csv = [
      'Date,Narration,Debit,Credit',
      '2026-12-01,NEFT*SBIN0001234*OM SAI TRADERS*PAYMENT FOR,15000,',
      ',INVOICE 55 AND 56,,',
      '2026-12-03,INTEREST CREDIT,,850',
      '2026-12-05,CASH DEPOSIT SELF,,20000',
    ].join('\n');
    const { rows, summary } = parseCsv(csv);
    assert.equal(summary.row_count, 3);
    assert.equal(summary.total_debit, 15000);
    assert.equal(summary.total_credit, 20850);
    assert.equal(summary.opening_balance, null);
    assert.equal(summary.closing_balance, null);
    assert.ok(rows[0].narration.includes('INVOICE 55 AND 56'));
    assert.equal(rows[0].party_name, 'Om Sai Traders');
  });

  it('unknown headers are NOT guessed: mapping screen is required', () => {
    const csv = ['Dt,Details of Entry,Out,In,Bal', '01/12/2026,UPI SWIGGY,1250,,48750'].join('\n');
    const split = splitDelimitedText(csv)!;
    const det = detectHeaderAndMapping(split.rows);
    assert.equal(det.confident, false);
  });

  it('balance mismatch and wrong running balance produce clear warnings', () => {
    const csv = [
      'Date,Narration,Debit,Credit,Balance',
      '01/12/2026,Opening Balance,,,10000.00',
      '02/12/2026,UPI/DR/512300000001/SWIGGY,1000.00,,8500.00', // should be 9000
      '03/12/2026,CLOSING BALANCE,,,8500.00',
    ].join('\n');
    const { rows, summary, warnings } = parseCsv(csv);
    assert.equal(summary.balance_ok, false);
    assert.ok(warnings.some((w) => w.includes('Balance mismatch')));
    assert.ok(warnings.some((w) => w.includes('Running balance')));
    assert.equal(rows[0].balance_ok, false);
  });
});

describe('bank import: PDF/text line format', () => {
  const lines = [
    'STATE BANK OF INDIA',
    'Account Statement from 01/12/2026 to 31/12/2026',
    'Date Narration Debit Credit Balance',
    'Opening Balance 1,00,000.00',
    '01/12/2026 UPI/CR/512345678901/SHREE TRADERS/UTIB/shreetraders@okaxis 25,000.00 1,25,000.00',
    'Page 1 of 2',
    'Date Narration Debit Credit Balance',
    '02/12/2026 NEFT*HDFC0001234*MAA ENTERPRISES*INV 1042',
    '18,400.00 1,06,600.00',
    '03/12/2026 GST CHALLAN 23AABCE1234F1ZD CPIN 26122300012345 12,420.00 Dr 94,180.00',
    '05/12/2026 CASH DEPOSIT SELF',
    'BRANCH INDORE 50,000.00 1,44,180.00',
    'Closing Balance 1,44,180.00',
    'This is a computer generated statement',
  ];

  it('handles noise lines, multi-line narration, amount+balance direction from delta', () => {
    const extract = parseStatementTextLines(lines);
    const rows = buildReviewRows(extract, EMPTY_CTX);
    const { summary, warnings } = summarizeImport(rows, extract.opening_balance, extract.stated_closing_balance);
    assert.equal(summary.row_count, 4);
    assert.equal(summary.total_debit, 30820);
    assert.equal(summary.total_credit, 75000);
    assert.equal(summary.opening_balance, 100000);
    assert.equal(summary.closing_balance, 144180);
    assert.equal(summary.balance_ok, true);
    assert.deepEqual(warnings, []);
    assert.equal(rows[0].credit, 25000);
    assert.equal(rows[1].debit, 18400);
    assert.ok(rows[3].narration.includes('BRANCH INDORE'));
    assert.equal(rows[3].target_type, 'contra');
  });

  it('no-balance text statement uses Dr/Cr tags and narration direction', () => {
    const extract = parseStatementTextLines([
      '01-Dec-2026 UPI-GUPTA STORES-guptastores@okhdfcbank 11,250.00 Cr',
      '04-Dec-2026 NEFT DR-ICIC0005678-PATEL PACKAGING 9,300.00',
      '09-Dec-2026 TDS CHALLAN BSR 0510308 3,600.00 Dr',
    ]);
    const rows = buildReviewRows(extract, EMPTY_CTX);
    assert.equal(rows.length, 3);
    assert.equal(rows[0].credit, 11250);
    assert.equal(rows[1].debit, 9300);
    assert.equal(rows[2].debit, 3600);
    assert.equal(rows[2].suggested_ledger, 'TDS Payable');
  });
});

describe('bank import: narration party extraction variants', () => {
  it('extracts party names across bank narration styles', () => {
    const cases: Array<[string, string]> = [
      ['UPI/CR/512345678901/SHREE TRADERS/UTIB/shreetraders@okaxis', 'Shree Traders'],
      ['UPI-GUPTA STORES-guptastores@okhdfcbank', 'Gupta Stores'],
      ['NEFT*HDFC0001234*MAA ENTERPRISES*INV 1042', 'Maa Enterprises'],
      ['NEFT DR-ICIC0005678-PATEL PACKAGING', 'Patel Packaging'],
      ['IMPS/CR/RAHUL SHARMA/9876543210', 'Rahul Sharma'],
      ['RTGS CR-VERMA INDUSTRIES', 'Verma Industries'],
      ['ACH DR LIC OF INDIA', 'Lic Of India'],
      ['BY TRANSFER-KAVERI RETAIL', 'Kaveri Retail'],
      ['TRF TO OM SAI TRADERS', 'Om Sai Traders'],
    ];
    for (const [narration, expected] of cases) {
      assert.equal(extractNarrationInfo(narration).party_name, expected, narration);
    }
    assert.equal(extractNarrationInfo('UPI-GUPTA STORES-guptastores@okhdfcbank').vpa, 'guptastores@okhdfcbank');
    assert.equal(extractNarrationInfo('CHQ PAID 000123 RENT').cheque_no, '000123');
  });
});

describe('bank import: suggestions, learned mapping, already-in-books', () => {
  it('learned mapping beats keyword rules; party master match is sure; unknown is suspense', () => {
    const csv = [
      'Date,Narration,Debit,Credit,Balance',
      '01/12/2026,UPI/DR/512300000001/SWIGGY/swiggy@okhdfc,1250.00,,48750.00',
      '02/12/2026,UPI/CR/512300000002/SHREE TRADERS/UTIB,,25000.00,73750.00',
      '03/12/2026,MISC TXN XYZ123,999.00,,72751.00',
    ].join('\n');
    const { rows } = parseCsv(csv, {
      learned: [
        {
          pattern_key: patternKeyFor('Swiggy', ''),
          ledger_label: 'Staff Food',
          target_type: 'expense',
          party_id: null,
        },
      ],
      parties: [{ id: 7, name: 'Shree Traders', type: 'customer' }],
      keywordRules: [],
      existing: [],
    });
    assert.equal(rows[0].suggested_ledger, 'Staff Food');
    assert.equal(rows[0].confidence, 'sure');
    assert.equal(rows[1].party_id, 7);
    assert.equal(rows[1].confidence, 'sure');
    assert.equal(rows[2].confidence, 'unknown');
    assert.equal(rows[2].suggested_ledger, 'Suspense');
  });

  it('already-in-books: same amount, ±2 days, same party is flagged and unselected', () => {
    const { rows } = parseCsv(SBI_CSV, {
      ...EMPTY_CTX,
      existing: [
        {
          date: '2026-12-02',
          amount: 25000,
          direction: 'credit',
          label: 'Shree Traders',
          narration: 'Payment received',
          source: 'Payment PAY-1 (Shree Traders)',
        },
      ],
    });
    assert.ok(rows[0].already_in_books?.includes('PAY-1'));
    assert.equal(rows[0].selected, false);
  });
});

// ------------------------------------------------------------------ API ---

const tmpDb = path.join(os.tmpdir(), `vyparcraft-bankimport-${Date.now()}.db`);
process.env.VYPARCRAFT_DB_PATH = tmpDb;
let server: Server;
let baseUrl = '';

before(async () => {
  const { startServer } = await import('./index.ts');
  server = startServer(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  // Fresh DB has no auto demo company; create one explicitly for API tests.
  const created = await fetch(baseUrl + '/companies', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Bank Import Test Co', gstin: '23AABCE1234F1ZD', state_code: '23', state_name: 'Madhya Pradesh', registration_type: 'regular', fy_start: '2026-04-01' }),
  });
  if (!created.ok) throw new Error('test company create failed: ' + created.status);
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  const { db } = await import('./db.ts');
  db.close();
  for (const suffix of ['', '-shm', '-wal']) fs.rmSync(tmpDb + suffix, { force: true });
});

async function apiJson<T>(p: string, method = 'GET', body?: unknown): Promise<{ status: number; data: T }> {
  const res = await fetch(baseUrl + p, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: (await res.json()) as T };
}

function buildPdf(lines: string[]): Buffer {
  const content =
    'BT /F1 10 Tf 40 800 Td 14 TL\n' +
    lines.map((l) => `(${l.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')}) Tj T*`).join('\n') +
    '\nET';
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

// Password-protected (user password "test1234") statement PDF fixture:
// opening 1,00,000; UPI credit 25,000; NEFT debit 18,400; GST debit 12,420.
const ENCRYPTED_PDF_B64 = 'JVBERi0xLjcKJb/3ov4KMSAwIG9iago8PCAvRXh0ZW5zaW9ucyA8PCAvQURCRSA8PCAvQmFzZVZlcnNpb24gLzEuNyAvRXh0ZW5zaW9uTGV2ZWwgOCA+PiA+PiAvUGFnZXMgMiAwIFIgL1R5cGUgL0NhdGFsb2cgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL0NvdW50IDEgL0tpZHMgWyAzIDAgUiBdIC9UeXBlIC9QYWdlcyA+PgplbmRvYmoKMyAwIG9iago8PCAvQ29udGVudHMgNCAwIFIgL01lZGlhQm94IFsgMCAwIDU5NSA4NDIgXSAvUGFyZW50IDIgMCBSIC9SZXNvdXJjZXMgPDwgL0ZvbnQgPDwgL0YxIDUgMCBSID4+ID4+IC9UeXBlIC9QYWdlID4+CmVuZG9iago0IDAgb2JqCjw8IC9MZW5ndGggMjg4IC9GaWx0ZXIgL0ZsYXRlRGVjb2RlID4+CnN0cmVhbQqA1tJTfaS8Ali4cfuE9QDtCw+IaPEiWCemoisvkcbnRs8TnRIElFLtlYZ4r7oBOVkidBtRhdlLrNcIVlSjv6BV+i5YRxNS/m2l3KHV6pU1IveK0Lu05bvwW0wSRJ3vdCTfpEHaVNaKgMi5V5HcKJfHyA7XU66+qgvcMlym3XcBJx7nEbTWnqbheHkNF/5zvnjhTQ+M4zmkSxL93kFnMlJiO4QnCEXPDUtACLW1tborJENn6kRrHDkoFtFfNPuGqNlJ7eEvDPfmn2Y/dFYXrIxWp97ykWiRbu/x2n0j8uc8KpJD/An7TDwpv4qr0/Gkscbt9MXVakNvJGa2NYupb/R076+5ntTjCzUe1dGwBV5/kgJahPp83j+VThDBp3L5WUcKZW5kc3RyZWFtCmVuZG9iago1IDAgb2JqCjw8IC9CYXNlRm9udCAvSGVsdmV0aWNhIC9TdWJ0eXBlIC9UeXBlMSAvVHlwZSAvRm9udCA+PgplbmRvYmoKNiAwIG9iago8PCAvQ0YgPDwgL1N0ZENGIDw8IC9BdXRoRXZlbnQgL0RvY09wZW4gL0NGTSAvQUVTVjMgL0xlbmd0aCAzMiA+PiA+PiAvRmlsdGVyIC9TdGFuZGFyZCAvTGVuZ3RoIDI1NiAvTyA8ODg1NDYxM2M5ZmU2MWU5MGRkMGQ1ZjYzZTViZjA2YjgyYjk5ODQ5NzI4OTc5OGNhMWMyMWIwNDE3YTgwOTk2ZDIzZDVjMWJmMDgzNGNkYjZkNTU3ZmJmNTc4MmQ2MDQ2PiAvT0UgPDhlY2Y2YTU4ZDNhNzNiMTg3N2JlNjAwMzVmZjY3ODAxYmYzMzQxMzg3ZmE5NTZiNmU1MzkwNTA5ZWI1OWIxOTc+IC9QIC0xMDI4IC9QZXJtcyA8N2Y3YzYxZDE3MmUzYmFlMmZiNDNmMDQwZDU1NDE4MmU+IC9SIDYgL1N0bUYgL1N0ZENGIC9TdHJGIC9TdGRDRiAvVSA8NDMwNTUzMzQ3ODBkZjQ1N2I1Njc4OTU0NzBjNmNiODcwZTNmNTNiMGY1NzA3MjFjYmM3YTA5NTAwMWNhMTVmNmUyMjMwMjk0NzZmODM2OTRlOTgwODQyODBkODRjZjY4PiAvVUUgPGUzZGFhYjRjYzEwNThmMmM1NDgzYTVhNjU0ZTA4MDFhYjYzNjRjYzJmNjNjNDZiNDE2ODRiOTNlNWU4NGZkYzk+IC9WIDUgPj4KZW5kb2JqCnhyZWYKMCA3CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDAxNSAwMDAwMCBuIAowMDAwMDAwMTMwIDAwMDAwIG4gCjAwMDAwMDAxODkgMDAwMDAgbiAKMDAwMDAwMDMxNyAwMDAwMCBuIAowMDAwMDAwNjc3IDAwMDAwIG4gCjAwMDAwMDA3NDcgMDAwMDAgbiAKdHJhaWxlciA8PCAvUm9vdCAxIDAgUiAvU2l6ZSA3IC9JRCBbPDg2MjQ5MjY5NGU1YmEzMzViNTY2OWYxNjdkY2Q3NmVkPjw4NjI0OTI2OTRlNWJhMzM1YjU2NjlmMTY3ZGNkNzZlZD5dIC9FbmNyeXB0IDYgMCBSID4+CnN0YXJ0eHJlZgoxMjk3CiUlRU9GCg==';

describe('bank import API: parse -> review -> post', () => {
  it('full flow with kit numbers, no posting before approve, history + re-import warning', async () => {
    const companies = await apiJson<Array<{ id: number }>>('/companies');
    const cid = companies.data[0].id;
    const bank = await apiJson<{ id: number }>('/bank-accounts', 'POST', {
      company_id: cid,
      account_name: 'SBI Current',
      bank_name: 'SBI',
      opening_balance: 100000,
    });
    assert.equal(bank.status, 201);

    const paymentsBefore = await apiJson<unknown[]>(`/payments?companyId=${cid}`);
    const parse = await apiJson<BankImportParseResult>('/bank-import/parse', 'POST', {
      company_id: cid,
      bank_account_id: bank.data.id,
      bank_name: 'SBI',
      file_name: 'sample-sbi-statement.csv',
      data_base64: Buffer.from(SBI_CSV).toString('base64'),
    });
    assert.equal(parse.status, 200);
    assert.equal(parse.data.needs_mapping, false);
    assert.equal(parse.data.summary?.row_count, 11);
    assert.equal(parse.data.summary?.total_debit, 94537);
    assert.equal(parse.data.summary?.total_credit, 91240);
    assert.equal(parse.data.summary?.closing_balance, 96703);
    assert.ok(parse.data.session_id);
    // Nothing posted yet — review first, always.
    const paymentsAfterParse = await apiJson<unknown[]>(`/payments?companyId=${cid}`);
    assert.equal(paymentsAfterParse.data.length, paymentsBefore.data.length);

    const post = await apiJson<{ posted: number; skipped: number; bank_balance_after: number; balance_difference: number }>(
      '/bank-import/post',
      'POST',
      { company_id: cid, session_id: parse.data.session_id, bank_account_id: bank.data.id, rows: parse.data.rows },
    );
    assert.equal(post.status, 200);
    assert.equal(post.data.posted, 10); // duplicate Rahul Sharma row was unselected
    assert.equal(post.data.skipped, 1);
    assert.equal(post.data.bank_balance_after, 89203); // 100000 + 83740 - 94537
    assert.equal(post.data.balance_difference, -7500);

    const payments = await apiJson<Array<{ payment_no: string }>>(`/payments?companyId=${cid}`);
    assert.equal(payments.data.filter((p) => p.payment_no.startsWith('BNK-')).length, 4);
    const expenses = await apiJson<Array<{ category: string }>>(`/expenses?companyId=${cid}`);
    for (const cat of ['GST Payable', 'Staff Salary', 'Bank Charges', 'Loan EMI']) {
      assert.ok(expenses.data.some((e) => e.category === cat), cat);
    }
    const incomes = await apiJson<Array<{ category: string }>>(`/other-incomes?companyId=${cid}`);
    assert.ok(incomes.data.some((i) => i.category === 'Interest Income'));
    const cash = await apiJson<Array<{ adj_type: string; amount: number }>>(`/cash-adjustments?companyId=${cid}`);
    assert.ok(cash.data.some((c) => c.adj_type === 'contra_deposit' && c.amount === 50000));

    // Double-post is blocked.
    const repost = await apiJson<{ code: string }>('/bank-import/post', 'POST', {
      company_id: cid,
      session_id: parse.data.session_id,
      rows: parse.data.rows,
    });
    assert.equal(repost.status, 409);
    assert.equal(repost.data.code, 'already_posted');

    // Re-importing the same file warns, and posted rows show already-in-books.
    const reparse = await apiJson<BankImportParseResult>('/bank-import/parse', 'POST', {
      company_id: cid,
      bank_name: 'SBI',
      file_name: 'sample-sbi-statement.csv',
      data_base64: Buffer.from(SBI_CSV).toString('base64'),
    });
    assert.ok(reparse.data.reimport_warning);
    assert.ok(reparse.data.rows[0].already_in_books);
    assert.equal(reparse.data.rows[0].selected, false);
    // Learned mapping: Shree Traders now suggested as sure.
    assert.equal(reparse.data.rows[0].confidence, 'sure');

    const history = await apiJson<Array<{ id: number; status: string; posted_count: number }>>(
      `/bank-import/history?companyId=${cid}`,
    );
    assert.ok(history.data.some((h) => h.status === 'posted' && h.posted_count === 10));
    const detail = await apiJson<{ payload: { rows: BankImportRow[] } }>(
      `/bank-import/history/${parse.data.session_id}?companyId=${cid}`,
    );
    assert.equal(detail.data.payload.rows.filter((r) => r.posted_ref).length, 10);
  });

  it('new format needs mapping once, then mapping is remembered per bank', async () => {
    const companies = await apiJson<Array<{ id: number }>>('/companies');
    const cid = companies.data[0].id;
    const weird = ['Dt,Details of Entry,Out,In,Bal', '02/12/2026,UPI/DR/5123/SWIGGY,1250,,48750', '03/12/2026,CASH DEPOSIT,,5000,53750'].join('\n');
    const first = await apiJson<BankImportParseResult>('/bank-import/parse', 'POST', {
      company_id: cid,
      bank_name: 'Weird Bank',
      file_name: 'weird.csv',
      data_base64: Buffer.from(weird).toString('base64'),
    });
    assert.equal(first.data.needs_mapping, true);
    assert.equal(first.data.session_id, null);

    const mapped = await apiJson<BankImportParseResult>('/bank-import/parse', 'POST', {
      company_id: cid,
      bank_name: 'Weird Bank',
      file_name: 'weird.csv',
      data_base64: Buffer.from(weird).toString('base64'),
      mapping: { '0': 'date', '1': 'narration', '2': 'debit', '3': 'credit', '4': 'balance' },
      save_mapping: true,
    });
    assert.equal(mapped.data.needs_mapping, false);
    assert.equal(mapped.data.summary?.row_count, 2);
    assert.equal(mapped.data.summary?.total_debit, 1250);
    assert.equal(mapped.data.summary?.total_credit, 5000);

    const again = await apiJson<BankImportParseResult>('/bank-import/parse', 'POST', {
      company_id: cid,
      bank_name: 'Weird Bank',
      file_name: 'weird-dec.csv',
      data_base64: Buffer.from(weird.replace('1250', '2000').replace('48750', '48000')).toString('base64'),
    });
    assert.equal(again.data.needs_mapping, false);
    assert.equal(again.data.mapping_source, 'saved');
    assert.equal(again.data.summary?.total_debit, 2000);
  });

  it('Excel (.xlsx) statement with preamble row and real date cells', async () => {
    const companies = await apiJson<Array<{ id: number }>>('/companies');
    const cid = companies.data[0].id;
    const xlsx = await buildXlsx([
      {
        name: 'Statement',
        rows: [
          ['HDFC BANK - Account Statement'],
          ['Date', 'Narration', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance'],
          [new Date(Date.UTC(2026, 11, 1)), 'UPI-GUPTA STORES-guptastores@okhdfcbank', null, 11250, 36250],
          ['04-Dec-2026', 'NEFT DR-ICIC0005678-PATEL PACKAGING', 9300, null, 26950],
          ['21-Dec-2026', 'ATM CASH WDL INDORE', 10000, null, 16950],
        ],
      },
    ]);
    const parse = await apiJson<BankImportParseResult>('/bank-import/parse', 'POST', {
      company_id: cid,
      bank_name: 'HDFC',
      file_name: 'hdfc.xlsx',
      data_base64: Buffer.from(xlsx).toString('base64'),
    });
    assert.equal(parse.status, 200, JSON.stringify(parse.data));
    assert.equal(parse.data.source_type, 'excel');
    assert.equal(parse.data.summary?.row_count, 3);
    assert.equal(parse.data.summary?.total_debit, 19300);
    assert.equal(parse.data.summary?.total_credit, 11250);
    assert.equal(parse.data.rows[0].date, '2026-12-01');
  });

  it('text PDF statement parses; scanned PDF gives a clear message, no fake extract', async () => {
    const companies = await apiJson<Array<{ id: number }>>('/companies');
    const cid = companies.data[0].id;
    const pdf = buildPdf([
      'STATE BANK OF INDIA - ACCOUNT STATEMENT',
      'Opening Balance 1,00,000.00',
      '01/12/2026 UPI/CR/512345678901/SHREE TRADERS/UTIB 25,000.00 Cr 1,25,000.00',
      '02/12/2026 NEFT*HDFC0001234*MAA ENTERPRISES*INV 1042 18,400.00 Dr 1,06,600.00',
      'Page 1 of 1',
    ]);
    const parse = await apiJson<BankImportParseResult>('/bank-import/parse', 'POST', {
      company_id: cid,
      bank_name: 'SBI',
      file_name: 'sbi.pdf',
      data_base64: pdf.toString('base64'),
    });
    assert.equal(parse.status, 200, JSON.stringify(parse.data));
    assert.equal(parse.data.source_type, 'pdf');
    assert.equal(parse.data.summary?.row_count, 2);
    assert.equal(parse.data.summary?.total_credit, 25000);
    assert.equal(parse.data.summary?.total_debit, 18400);
    assert.equal(parse.data.summary?.closing_balance, 106600);

    const scanned = buildPdf(['Scanned Image']);
    const bad = await apiJson<{ code: string; error: string }>('/bank-import/parse', 'POST', {
      company_id: cid,
      bank_name: 'SBI',
      file_name: 'scan.pdf',
      data_base64: scanned.toString('base64'),
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.data.code, 'scanned_statement');
    assert.ok(bad.data.error.includes('Excel/CSV'));
  });

  it('password-protected PDF: password asked, wrong rejected, correct opens (never stored)', async () => {
    const companies = await apiJson<Array<{ id: number }>>('/companies');
    const cid = companies.data[0].id;
    const noPw = await apiJson<{ code: string }>('/bank-import/parse', 'POST', {
      company_id: cid,
      bank_name: 'SBI',
      file_name: 'protected.pdf',
      data_base64: ENCRYPTED_PDF_B64,
    });
    assert.equal(noPw.status, 400);
    assert.equal(noPw.data.code, 'password_required');

    const wrong = await apiJson<{ code: string }>('/bank-import/parse', 'POST', {
      company_id: cid,
      bank_name: 'SBI',
      file_name: 'protected.pdf',
      data_base64: ENCRYPTED_PDF_B64,
      password: 'wrong-password',
    });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.data.code, 'wrong_password');

    const ok = await apiJson<BankImportParseResult>('/bank-import/parse', 'POST', {
      company_id: cid,
      bank_name: 'SBI',
      file_name: 'protected.pdf',
      data_base64: ENCRYPTED_PDF_B64,
      password: 'test1234',
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.equal(ok.data.summary?.row_count, 3);
    assert.equal(ok.data.summary?.total_debit, 30820);
    assert.equal(ok.data.summary?.total_credit, 25000);
    assert.equal(ok.data.summary?.closing_balance, 94180);
    // Password must not appear anywhere in the stored session payload.
    const detail = await apiJson<unknown>(`/bank-import/history/${ok.data.session_id}?companyId=${cid}`);
    assert.ok(!JSON.stringify(detail.data).includes('test1234'));
  });

  it('per-company isolation: history, learned mappings and re-import are company-scoped', async () => {
    const companies = await apiJson<Array<{ id: number }>>('/companies');
    const cid = companies.data[0].id;
    const other = await apiJson<{ id: number }>('/companies', 'POST', {
      name: 'Other Company',
      gstin: '23AABCE1234F1ZD',
      state_code: '23',
      state_name: 'Madhya Pradesh',
    });
    assert.equal(other.status, 201);
    const otherId = other.data.id;

    const history = await apiJson<unknown[]>(`/bank-import/history?companyId=${otherId}`);
    assert.equal(history.data.length, 0);

    const parse = await apiJson<BankImportParseResult>('/bank-import/parse', 'POST', {
      company_id: otherId,
      bank_name: 'SBI',
      file_name: 'sample-sbi-statement.csv',
      data_base64: Buffer.from(SBI_CSV).toString('base64'),
    });
    assert.equal(parse.data.reimport_warning, null);
    // Learned "Shree Traders" mapping from company 1 must not leak here.
    assert.equal(parse.data.rows[0].confidence, 'maybe');
    assert.equal(parse.data.rows[0].already_in_books, null);

    // Posting company 1's session under company 2 is rejected.
    const cidHistory = await apiJson<Array<{ id: number }>>(`/bank-import/history?companyId=${cid}`);
    const cross = await apiJson<{ code: string }>('/bank-import/post', 'POST', {
      company_id: otherId,
      session_id: cidHistory.data[0].id,
      rows: parse.data.rows,
    });
    assert.equal(cross.status, 404);
  });
});
