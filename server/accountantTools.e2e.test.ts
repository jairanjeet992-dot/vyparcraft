import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

// End-to-end API coverage for accountant automation Phase 2-5 endpoints,
// against a throwaway database. Nothing here touches real books.
const tmpDb = path.join(os.tmpdir(), `vyparcraft-acct-e2e-${Date.now()}.db`);
process.env.VYPARCRAFT_DB_PATH = tmpDb;

let server: Server;
let baseUrl = '';

before(async () => {
  const { startServer } = await import('./index.ts');
  server = startServer(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}/api`;
  // Fresh DB must have NO auto-created demo company; create one explicitly.
  const existing = await (await fetch(baseUrl + '/companies')).json() as unknown[];
  if (!Array.isArray(existing) || existing.length !== 0) throw new Error('fresh DB should start with zero companies');
  // These tests need sample parties/invoices: load demo explicitly (opt-in).
  const created = await fetch(baseUrl + '/demo-data', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  if (!created.ok) throw new Error('e2e company create failed: ' + created.status);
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
  const data = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, data };
}

const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');

describe('Accountant automation Phase 2-5 API', () => {
  it('bill register import: parse with mapping memory, review, post, duplicate guard', async () => {
    const companies = await apiJson<Array<{ id: number }>>('/companies');
    const cid = companies.data[0].id;

    const csv = [
      'Invoice No,Invoice Date,Party Name,GSTIN,Item,HSN,Qty,Rate,GST %,Taxable Value,CGST,SGST,Total',
      'PUR-E2E-1,05/12/2026,Nandi Wholesale Traders,29AABCN5544K1Z7,Thermal Printer,8443,2,4800,18,9600,864,864,11328',
    ].join('\n');
    const parsed = await apiJson<{ needs_mapping: boolean; bills: Array<Record<string, unknown>> }>('/bill-import/parse', 'POST', {
      company_id: cid,
      doc_type: 'purchase',
      file_name: 'purchase-register.csv',
      data_base64: b64(csv),
    });
    assert.equal(parsed.status, 200);
    assert.equal(parsed.data.needs_mapping, false);
    assert.equal(parsed.data.bills.length, 1);
    assert.equal(parsed.data.bills[0].grand_total, 11328);

    const posted = await apiJson<{ posted: number; skipped: string[] }>('/bill-import/post', 'POST', {
      company_id: cid,
      bills: parsed.data.bills,
    });
    assert.equal(posted.data.posted, 1);

    // Same file again: duplicate flagged at parse, and post skips it.
    const again = await apiJson<{ bills: Array<{ duplicate: string | null; selected: boolean }> }>('/bill-import/parse', 'POST', {
      company_id: cid,
      doc_type: 'purchase',
      file_name: 'purchase-register.csv',
      data_base64: b64(csv),
    });
    assert.ok(again.data.bills[0].duplicate);
    assert.equal(again.data.bills[0].selected, false);

    // Unknown format asks for mapping.
    const unknown = await apiJson<{ needs_mapping: boolean }>('/bill-import/parse', 'POST', {
      company_id: cid,
      doc_type: 'sale',
      file_name: 'weird.csv',
      data_base64: b64('Col A,Col B\nx,y'),
    });
    assert.equal(unknown.data.needs_mapping, true);
  });

  it('bill document: text bill extracted, photo without OCR is honest needs_ocr, QR parsed', async () => {
    const textBill = [
      'TAX INVOICE',
      'Nandi Wholesale Traders',
      'GSTIN: 29AABCN5544K1Z7',
      'Invoice No: PUR-DOC-1',
      'Date: 05/12/2026',
      '1. Thermal Printer | 8443 | 2 | 4800 | 18% | 11328',
      'Sub Total: 9600.00',
      'CGST: 864.00',
      'SGST: 864.00',
      'Grand Total: Rs. 11,328.00',
    ].join('\n');
    const doc = await apiJson<{ status: string; bill: { invoice_no: string; grand_total: number } | null }>(
      '/bill-import/parse-document',
      'POST',
      { file_name: 'bill.txt', data_base64: b64(textBill) },
    );
    assert.equal(doc.data.status, 'extracted');
    assert.equal(doc.data.bill?.invoice_no, 'PUR-DOC-1');

    const photo = await apiJson<{ status: string; bill: unknown; message: string }>('/bill-import/parse-document', 'POST', {
      file_name: 'photo.jpg',
      data_base64: b64('not-a-real-jpeg'),
    });
    if (process.platform !== 'win32') {
      assert.equal(photo.data.status, 'needs_ocr');
      assert.equal(photo.data.bill, null);
      assert.ok(photo.data.message.includes('No data was guessed'));
    }

    const payload = { SellerGstin: '29AABCN5544K1Z7', DocNo: 'INV-QR-1', DocTyp: 'INV', DocDt: '05/12/2026', TotInvVal: 11328, Irn: 'b'.repeat(64) };
    const jwt = `${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ data: JSON.stringify(payload) })).toString('base64url')}.sig`;
    const qr = await apiJson<{ doc_no: string; signature_verified: boolean }>('/bill-import/parse-qr', 'POST', { text: jwt });
    assert.equal(qr.data.doc_no, 'INV-QR-1');
    assert.equal(qr.data.signature_verified, false);
  });

  it('tally export contains masters+vouchers; tally import posts after review', async () => {
    const companies = await apiJson<Array<{ id: number }>>('/companies');
    const cid = companies.data[0].id;
    const res = await fetch(`${baseUrl}/tally/export?companyId=${cid}&kind=both`);
    const xml = await res.text();
    assert.ok(xml.includes('All Masters'));
    assert.ok(xml.includes('Sundry Debtors'));
    assert.ok(xml.includes('VCHTYPE="Sales"'));

    const importXml = `<ENVELOPE><BODY><IMPORTDATA><REQUESTDATA>
      <TALLYMESSAGE><LEDGER NAME="Tally Buyer" ACTION="Create"><NAME>Tally Buyer</NAME><PARENT>Sundry Debtors</PARENT><PARTYGSTIN>27AABCT1111A1Z5</PARTYGSTIN></LEDGER></TALLYMESSAGE>
      <TALLYMESSAGE><VOUCHER VCHTYPE="Sales"><DATE>20261210</DATE><VOUCHERNUMBER>TLY-1</VOUCHERNUMBER><PARTYLEDGERNAME>Tally Buyer</PARTYLEDGERNAME>
      <ALLLEDGERENTRIES.LIST><LEDGERNAME>Tally Buyer</LEDGERNAME><AMOUNT>-11800</AMOUNT></ALLLEDGERENTRIES.LIST>
      <ALLLEDGERENTRIES.LIST><LEDGERNAME>Sales A/c</LEDGERNAME><AMOUNT>10000</AMOUNT></ALLLEDGERENTRIES.LIST>
      <ALLLEDGERENTRIES.LIST><LEDGERNAME>IGST</LEDGERNAME><AMOUNT>1800</AMOUNT></ALLLEDGERENTRIES.LIST>
      </VOUCHER></TALLYMESSAGE>
    </REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
    const parsed = await apiJson<{ ledgers: unknown[]; vouchers: Array<Record<string, unknown>> }>('/tally/import/parse', 'POST', {
      company_id: cid,
      xml_text: importXml,
    });
    assert.equal(parsed.data.vouchers.length, 1);
    assert.equal(parsed.data.vouchers[0].total, 11800);
    const posted = await apiJson<{ invoices_posted: number; parties_created: number }>('/tally/import/post', 'POST', {
      company_id: cid,
      ledgers: parsed.data.ledgers,
      stock_items: [],
      vouchers: parsed.data.vouchers,
    });
    assert.equal(posted.data.invoices_posted, 1);
    assert.equal(posted.data.parties_created, 1);
  });

  it('e-commerce settlement parse + post creates sale and fee expense', async () => {
    const companies = await apiJson<Array<{ id: number }>>('/companies');
    const cid = companies.data[0].id;
    const csv = [
      'Order ID,Order Date,Item Name,HSN,Quantity,Gross Amount,GST Rate,Commission Fee,TCS,Net Payout,Buyer State',
      'AMZ-E2E-1,05/12/2026,Thermal Printer,8443,1,11800,18,1180,118,10502,Karnataka',
    ].join('\n');
    const parsed = await apiJson<{ needs_mapping: boolean; rows: Array<Record<string, unknown>> }>('/ecommerce/parse', 'POST', {
      company_id: cid,
      marketplace: 'Amazon',
      file_name: 'settlement.csv',
      data_base64: b64(csv),
    });
    assert.equal(parsed.data.needs_mapping, false);
    assert.equal(parsed.data.rows[0].total, 11800);
    const posted = await apiJson<{ posted: number; fee_expenses: number }>('/ecommerce/post', 'POST', {
      company_id: cid,
      marketplace: 'Amazon',
      rows: parsed.data.rows,
    });
    assert.equal(posted.data.posted, 1);
    assert.equal(posted.data.fee_expenses, 1);
  });

  it('client dashboard, due dates, checklist, template, validation, notices', async () => {
    const companies = await apiJson<Array<{ id: number }>>('/companies');
    const cid = companies.data[0].id;

    const dash = await apiJson<{ rows: Array<{ company_id: number; pending_work: string[] }> }>('/ca/dashboard?period=2026-12&today=2026-12-22');
    assert.ok(dash.data.rows.some((r) => r.company_id === cid));

    const dues = await apiJson<{ due_dates: Array<{ type: string; due_date: string }> }>(
      `/ca/due-dates?companyId=${cid}&today=2026-12-22&months=2`,
    );
    assert.ok(dues.data.due_dates.some((d) => d.type === 'GSTR1' && d.due_date === '2027-01-11'));

    const checklist = await apiJson<{ items: Array<{ doc_key: string; label: string; status: string; note: string }> }>(
      `/ca/checklist?companyId=${cid}&period=2026-12`,
    );
    assert.ok(checklist.data.items.length >= 5);
    const updatedItems = checklist.data.items.map((i) => (i.doc_key === 'sales' ? { ...i, status: 'received' } : i));
    const saved = await apiJson<{ items: Array<{ doc_key: string; status: string }> }>('/ca/checklist', 'PUT', {
      company_id: cid,
      period: '2026-12',
      items: updatedItems,
    });
    assert.equal(saved.data.items.find((i) => i.doc_key === 'sales')?.status, 'received');

    const tmpl = await apiJson<{ text: string; pending: string[] }>(`/ca/doc-request-template?companyId=${cid}&period=2026-12&today=2026-12-22`);
    assert.ok(tmpl.data.text.includes('Purchase bills'));
    assert.ok(!tmpl.data.pending.some((p) => p.includes('Sales register')));

    const validation = await apiJson<{ summary: { checked: number }; score: number }>(
      `/ca/gstr-validation?companyId=${cid}&period=2026-12&today=2026-12-22`,
    );
    assert.ok(validation.data.summary.checked > 0);

    const notice = await apiJson<{ id: number }>('/ca/notices', 'POST', {
      company_id: cid,
      notice_type: 'GST',
      reference_no: 'ASMT-10/2026/1',
      section: 'ASMT-10',
      period: '2026-11',
      due_date: '2026-12-20',
      amount: 50000,
    });
    assert.equal(notice.status, 201);
    const notices = await apiJson<Array<{ id: number; overdue: boolean }>>(`/ca/notices?companyId=${cid}&today=2026-12-22`);
    assert.equal(notices.data.find((n) => n.id === notice.data.id)?.overdue, true);
    const closed = await apiJson<{ status: string }>(`/ca/notices/${notice.data.id}`, 'PUT', {
      company_id: cid,
      status: 'replied',
    });
    assert.equal(closed.data.status, 'replied');
    // Company isolation: another company cannot delete this notice.
    const wrong = await apiJson<{ error: string }>(`/ca/notices/${notice.data.id}?companyId=99999`, 'DELETE');
    assert.equal(wrong.status, 404);
  });

  it('26AS import, save, match; smart checks month-end', async () => {
    const companies = await apiJson<Array<{ id: number }>>('/companies');
    const cid = companies.data[0].id;
    const csv = [
      'Name of Deductor,TAN of Deductor,Section,Date of Payment,Amount Paid/Credited,TDS Deducted',
      'Kaveri Retail Solutions,BLRK12345A,194C,05/12/2026,10000,100',
    ].join('\n');
    const parsed = await apiJson<{ needs_mapping: boolean; credits: Array<Record<string, unknown>> }>('/smart-checks/tds-parse', 'POST', {
      company_id: cid,
      file_name: '26as.csv',
      data_base64: b64(csv),
    });
    assert.equal(parsed.data.needs_mapping, false);
    assert.equal(parsed.data.credits.length, 1);
    const saved = await apiJson<{ saved: number }>('/smart-checks/tds-post', 'POST', {
      company_id: cid,
      fy: '2026-27',
      source: '26as',
      credits: parsed.data.credits,
    });
    assert.equal(saved.data.saved, 1);
    const match = await apiJson<{ summary: { total_credits: number; total_tds: number } }>(
      `/smart-checks/tds-match?companyId=${cid}&fy=2026-27`,
    );
    assert.equal(match.data.summary.total_credits, 1);
    assert.equal(match.data.summary.total_tds, 100);

    const checks = await apiJson<{ month_end: Array<{ key: string; status: string }>; cash_warnings: unknown[] }>(
      `/smart-checks?companyId=${cid}&period=2026-12&today=2026-12-22`,
    );
    assert.ok(checks.data.month_end.some((i) => i.key === 'bank_recon'));
    assert.ok(Array.isArray(checks.data.cash_warnings));
  });
});
