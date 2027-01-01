import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import { gstinCheckChar } from './gstEngine.ts';

// Real-scenario audit fixes: partial payment must not mark an invoice paid,
// outstanding must be grand_total - payments, reports must not hide the
// difference behind plug figures, drafts stay out of ledger/reports, and a
// full backup must restore deleted records without creating duplicates.
const tmpDb = path.join(os.tmpdir(), `vyparcraft-audit-payments-${Date.now()}.db`);
process.env.VYPARCRAFT_DB_PATH = tmpDb;

let server: Server;
let baseUrl = '';
let seq = 0;

before(async () => {
  const { startServer } = await import('./index.ts');
  server = startServer(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}/api`;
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

interface CompanyRow { id: number }
interface PartyRow { id: number }
interface InvoiceRow { id: number; invoice_no: string; grand_total: number; status: string }
interface PaymentRow { id: number; payment_no: string; amount: number }
interface FinancialReport {
  pnl: { sales_revenue: number };
  balance_sheet: {
    assets: { receivables: number; total: number };
    liabilities: { payables: number; opening_capital: number; total: number };
    difference: number;
    balanced: boolean;
  };
  trial_balance: Array<{ account: string; debit: number; credit: number }>;
  trial_balance_summary: { total_debit: number; total_credit: number; difference: number; balanced: boolean };
  day_book: Array<{ ref: string }>;
  sale_aging: Array<{ invoice_no: string; amount: number }>;
}

async function makeCompany(label: string): Promise<number> {
  seq += 1;
  const res = await apiJson<CompanyRow>('/companies', 'POST', {
    name: `${label} ${seq}`,
    gstin: (() => { const first14 = `29AABCA${String(1000 + seq)}A1Z`; return first14 + gstinCheckChar(first14); })(),
    state_code: '29',
    state_name: 'Karnataka',
    registration_type: 'regular',
    fy_start: '2026-04-01',
  });
  assert.equal(res.status, 201, `company create failed: ${JSON.stringify(res.data)}`);
  return res.data.id;
}

async function makeParty(companyId: number, name: string, type = 'customer'): Promise<number> {
  const res = await apiJson<PartyRow>('/parties', 'POST', {
    company_id: companyId, name, type, state_code: '29', state_name: 'Karnataka',
  });
  assert.equal(res.status, 201, `party create failed: ${JSON.stringify(res.data)}`);
  return res.data.id;
}

// GST rate 0 so grand_total is exactly the rate (e.g. 10000 -> grand_total 10000).
async function makeInvoice(
  companyId: number,
  partyId: number,
  invoiceNo: string,
  amount: number,
  docType = 'sale',
  status = 'posted',
): Promise<InvoiceRow> {
  const res = await apiJson<InvoiceRow>('/invoices', 'POST', {
    company_id: companyId,
    invoice_no: invoiceNo,
    doc_type: docType,
    invoice_date: '2026-12-10',
    party_id: partyId,
    place_of_supply: '29',
    status,
    items: [{ item_name: 'Audit Widget', hsn_sac: '8471', qty: 1, rate: amount, discount_pct: 0, gst_rate: 0, cess_rate: 0 }],
  });
  assert.equal(res.status, 201, `invoice create failed: ${JSON.stringify(res.data)}`);
  assert.equal(res.data.grand_total, amount);
  return res.data;
}

async function pay(body: Record<string, unknown>): Promise<{ status: number; data: PaymentRow & { error?: string } }> {
  return apiJson('/payments', 'POST', { payment_date: '2026-12-11', mode: 'upi', ...body });
}

async function invoiceStatus(companyId: number, invoiceId: number): Promise<string> {
  const res = await apiJson<InvoiceRow[]>(`/invoices?companyId=${companyId}`);
  const row = res.data.find((i) => i.id === invoiceId);
  assert.ok(row, 'invoice missing from list');
  return row.status;
}

async function financial(companyId: number): Promise<FinancialReport> {
  const res = await apiJson<FinancialReport>(`/reports/financial?companyId=${companyId}`);
  assert.equal(res.status, 200);
  return res.data;
}

describe('audit fixes: payments, outstanding, reports, backup/restore', () => {
  it('Rs 1 against a Rs 10000 invoice does NOT mark it paid; outstanding is 9999', async () => {
    const cid = await makeCompany('Partial Co');
    const party = await makeParty(cid, 'Partial Buyer');
    const inv = await makeInvoice(cid, party, 'AUD-PART-1', 10000);

    const res = await pay({ company_id: cid, party_id: party, invoice_id: inv.id, payment_type: 'in', amount: 1, payment_no: 'AUD-PAY-1', reference_no: 'UTR-PART-1' });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    assert.equal(await invoiceStatus(cid, inv.id), 'posted', 'partial payment must leave invoice posted, not paid');

    const report = await financial(cid);
    assert.equal(report.balance_sheet.assets.receivables, 9999, 'receivables must be grand_total - payments');
    assert.equal(report.sale_aging.find((a) => a.invoice_no === 'AUD-PART-1')?.amount, 9999);
  });

  it('split payments mark paid only when the total reaches grand_total', async () => {
    const cid = await makeCompany('Split Co');
    const party = await makeParty(cid, 'Split Buyer');
    const inv = await makeInvoice(cid, party, 'AUD-SPLIT-1', 10000);

    assert.equal((await pay({ company_id: cid, party_id: party, invoice_id: inv.id, payment_type: 'in', amount: 4000, payment_no: 'AUD-SP-1', reference_no: 'UTR-SP-1' })).status, 201);
    assert.equal(await invoiceStatus(cid, inv.id), 'posted');
    assert.equal((await financial(cid)).balance_sheet.assets.receivables, 6000);

    assert.equal((await pay({ company_id: cid, party_id: party, invoice_id: inv.id, payment_type: 'in', amount: 6000, payment_no: 'AUD-SP-2', reference_no: 'UTR-SP-2' })).status, 201);
    assert.equal(await invoiceStatus(cid, inv.id), 'paid');
    assert.equal((await financial(cid)).balance_sheet.assets.receivables, 0);
  });

  it('full payment marks paid; purchase payables are grand_total - payments out', async () => {
    const cid = await makeCompany('Full Co');
    const buyer = await makeParty(cid, 'Full Buyer');
    const supplier = await makeParty(cid, 'Full Supplier', 'supplier');
    const sale = await makeInvoice(cid, buyer, 'AUD-FULL-1', 10000);
    const purchase = await makeInvoice(cid, supplier, 'AUD-PUR-1', 5000, 'purchase');

    assert.equal((await pay({ company_id: cid, party_id: buyer, invoice_id: sale.id, payment_type: 'in', amount: 10000, payment_no: 'AUD-FP-1', reference_no: 'UTR-FP-1' })).status, 201);
    assert.equal(await invoiceStatus(cid, sale.id), 'paid');

    assert.equal((await pay({ company_id: cid, party_id: supplier, invoice_id: purchase.id, payment_type: 'out', amount: 2000, payment_no: 'AUD-FP-2', reference_no: 'UTR-FP-2' })).status, 201);
    assert.equal(await invoiceStatus(cid, purchase.id), 'posted', 'partial payment-out must not mark purchase paid');
    const report = await financial(cid);
    assert.equal(report.balance_sheet.liabilities.payables, 3000);
    assert.equal(report.balance_sheet.assets.receivables, 0);
  });

  it('overpayment is rejected and records nothing', async () => {
    const cid = await makeCompany('Overpay Co');
    const party = await makeParty(cid, 'Overpay Buyer');
    const inv = await makeInvoice(cid, party, 'AUD-OVER-1', 10000);

    const tooMuch = await pay({ company_id: cid, party_id: party, invoice_id: inv.id, payment_type: 'in', amount: 10001, payment_no: 'AUD-OV-1', reference_no: 'UTR-OV-1' });
    assert.ok(tooMuch.status >= 400, `overpayment accepted with ${tooMuch.status}`);

    assert.equal((await pay({ company_id: cid, party_id: party, invoice_id: inv.id, payment_type: 'in', amount: 9999, payment_no: 'AUD-OV-2', reference_no: 'UTR-OV-2' })).status, 201);
    const secondTooMuch = await pay({ company_id: cid, party_id: party, invoice_id: inv.id, payment_type: 'in', amount: 2, payment_no: 'AUD-OV-3', reference_no: 'UTR-OV-3' });
    assert.ok(secondTooMuch.status >= 400, 'payment beyond remaining outstanding accepted');

    const payments = await apiJson<PaymentRow[]>(`/payments?companyId=${cid}`);
    assert.equal(payments.data.length, 1, 'rejected overpayments must not be recorded');
    assert.equal(await invoiceStatus(cid, inv.id), 'posted');
    assert.equal((await financial(cid)).balance_sheet.assets.receivables, 1);
  });

  it('duplicate payment (same payment_no, or same reference+amount+party+date) is rejected', async () => {
    const cid = await makeCompany('Dup Co');
    const party = await makeParty(cid, 'Dup Buyer');
    const inv = await makeInvoice(cid, party, 'AUD-DUP-1', 10000);

    assert.equal((await pay({ company_id: cid, party_id: party, invoice_id: inv.id, payment_type: 'in', amount: 100, payment_no: 'AUD-DP-1', reference_no: 'UTR-DUP-1' })).status, 201);
    const sameNo = await pay({ company_id: cid, party_id: party, invoice_id: inv.id, payment_type: 'in', amount: 200, payment_no: 'AUD-DP-1', reference_no: 'UTR-OTHER' });
    assert.ok(sameNo.status >= 400, 'same payment_no accepted twice');
    const sameRef = await pay({ company_id: cid, party_id: party, invoice_id: inv.id, payment_type: 'in', amount: 100, payment_no: 'AUD-DP-2', reference_no: 'UTR-DUP-1' });
    assert.ok(sameRef.status >= 400, 'same reference+amount+party+date accepted twice');

    const payments = await apiJson<PaymentRow[]>(`/payments?companyId=${cid}`);
    assert.equal(payments.data.length, 1);
  });

  it('payment against another company / another party invoice, wrong direction, or amount <= 0 is rejected', async () => {
    const cidA = await makeCompany('Owner Co');
    const cidB = await makeCompany('Other Co');
    const partyA = await makeParty(cidA, 'Owner Buyer');
    const partyA2 = await makeParty(cidA, 'Unrelated Buyer');
    const partyB = await makeParty(cidB, 'Other Buyer');
    const inv = await makeInvoice(cidA, partyA, 'AUD-XCO-1', 10000);

    const crossCompany = await pay({ company_id: cidB, party_id: partyB, invoice_id: inv.id, payment_type: 'in', amount: 100, payment_no: 'AUD-X-1', reference_no: 'UTR-X-1' });
    assert.ok(crossCompany.status >= 400, 'payment from another company accepted against invoice');

    const crossParty = await pay({ company_id: cidA, party_id: partyA2, invoice_id: inv.id, payment_type: 'in', amount: 100, payment_no: 'AUD-X-2', reference_no: 'UTR-X-2' });
    assert.ok(crossParty.status >= 400, 'payment from another party accepted against invoice');

    const partyOfOtherCompany = await pay({ company_id: cidA, party_id: partyB, amount: 100, payment_no: 'AUD-X-3', reference_no: 'UTR-X-3', payment_type: 'in' });
    assert.ok(partyOfOtherCompany.status >= 400, 'party of another company accepted');

    const wrongDirection = await pay({ company_id: cidA, party_id: partyA, invoice_id: inv.id, payment_type: 'out', amount: 100, payment_no: 'AUD-X-4', reference_no: 'UTR-X-4' });
    assert.ok(wrongDirection.status >= 400, 'payment-out accepted against a sale invoice');

    for (const amount of [0, -5]) {
      const bad = await pay({ company_id: cidA, party_id: partyA, invoice_id: inv.id, payment_type: 'in', amount, payment_no: `AUD-X-BAD-${amount}`, reference_no: `UTR-X-BAD-${amount}` });
      assert.ok(bad.status >= 400, `amount ${amount} accepted`);
    }

    const payments = await apiJson<PaymentRow[]>(`/payments?companyId=${cidA}`);
    assert.equal(payments.data.length, 0, 'no rejected payment may be recorded');
    assert.equal(await invoiceStatus(cidA, inv.id), 'posted');
  });

  it('draft invoice stays out of party ledger and financial report', async () => {
    const cid = await makeCompany('Draft Co');
    const party = await makeParty(cid, 'Draft Buyer');
    await makeInvoice(cid, party, 'AUD-POSTED-1', 1000);
    await makeInvoice(cid, party, 'AUD-DRAFT-1', 7777, 'sale', 'draft');

    const ledger = await apiJson<{ ledger: Array<{ ref: string }>; closing_balance: number }>(`/parties/${party}/ledger`);
    assert.equal(ledger.status, 200);
    assert.ok(!ledger.data.ledger.some((e) => e.ref === 'AUD-DRAFT-1'), 'draft invoice leaked into party ledger');
    assert.equal(ledger.data.closing_balance, 1000);

    const report = await financial(cid);
    assert.equal(report.pnl.sales_revenue, 1000, 'draft leaked into sales revenue');
    assert.equal(report.balance_sheet.assets.receivables, 1000, 'draft leaked into receivables');
    assert.ok(!report.day_book.some((e) => e.ref === 'AUD-DRAFT-1'), 'draft leaked into day book');
    assert.ok(!report.sale_aging.some((a) => a.invoice_no === 'AUD-DRAFT-1'), 'draft leaked into aging');
  });

  it('trial balance / balance sheet show the difference instead of plug figures', async () => {
    const cid = await makeCompany('Plug Co');
    const party = await makeParty(cid, 'Plug Buyer');
    await makeInvoice(cid, party, 'AUD-PLUG-1', 10000);

    const report = await financial(cid);
    assert.ok(
      !report.trial_balance.some((r) => /opening capital|retained adjustment|plug|suspense/i.test(r.account)),
      `plug row still present: ${JSON.stringify(report.trial_balance)}`,
    );
    const debits = Math.round(report.trial_balance.reduce((s, r) => s + r.debit, 0) * 100) / 100;
    const credits = Math.round(report.trial_balance.reduce((s, r) => s + r.credit, 0) * 100) / 100;
    assert.equal(report.trial_balance_summary.total_debit, debits);
    assert.equal(report.trial_balance_summary.total_credit, credits);
    assert.equal(report.trial_balance_summary.difference, Math.round((debits - credits) * 100) / 100);
    assert.equal(report.trial_balance_summary.balanced, Math.abs(debits - credits) <= 0.01);

    assert.equal(report.balance_sheet.liabilities.opening_capital, 0, 'opening capital must not be a derived plug');
    const expectedDiff = Math.round((report.balance_sheet.assets.total - report.balance_sheet.liabilities.total) * 100) / 100;
    assert.equal(report.balance_sheet.difference, expectedDiff);
    assert.equal(report.balance_sheet.balanced, Math.abs(expectedDiff) <= 0.01);
  });

  it('full backup -> delete invoice+payment -> restore brings them back; second restore creates no duplicates', async () => {
    const cid = await makeCompany('Backup Co');
    const party = await makeParty(cid, 'Backup Buyer');
    const inv = await makeInvoice(cid, party, 'AUD-BKP-1', 10000);
    assert.equal((await pay({ company_id: cid, party_id: party, invoice_id: inv.id, payment_type: 'in', amount: 2500, payment_no: 'AUD-BKP-PAY-1', reference_no: 'UTR-BKP-1' })).status, 201);

    const backupRes = await apiJson<{
      app: string; version: number; exported_at: string;
      company: { id: number };
      tables: Record<string, Array<Record<string, unknown>>>;
    }>(`/backup?companyId=${cid}`);
    assert.equal(backupRes.status, 200, JSON.stringify(backupRes.data));
    const backup = backupRes.data;
    assert.equal(backup.app, 'VyparCraft');
    assert.ok(typeof backup.version === 'number' && backup.version >= 1);
    assert.ok(typeof backup.exported_at === 'string' && backup.exported_at.length > 0);
    assert.equal(backup.company.id, cid);
    assert.ok(backup.tables.invoices.some((r) => r.invoice_no === 'AUD-BKP-1'), 'invoice missing from backup');
    assert.ok(backup.tables.invoice_items.length >= 1, 'invoice items missing from backup');
    assert.ok(backup.tables.payments.some((r) => r.payment_no === 'AUD-BKP-PAY-1'), 'payment missing from backup');
    assert.ok(backup.tables.parties.some((r) => r.name === 'Backup Buyer'), 'party missing from backup');

    // Simulate accidental deletion of the payment + invoice (items cascade).
    const { db } = await import('./db.ts');
    db.prepare('DELETE FROM payments WHERE company_id = ?').run(cid);
    db.prepare('DELETE FROM invoices WHERE company_id = ?').run(cid);
    assert.equal((await apiJson<InvoiceRow[]>(`/invoices?companyId=${cid}`)).data.length, 0);
    assert.equal((await apiJson<PaymentRow[]>(`/payments?companyId=${cid}`)).data.length, 0);

    const restore = await apiJson<{ ok: boolean; company_id: number }>(`/backup/restore`, 'POST', { company_id: cid, backup });
    assert.equal(restore.status, 200, JSON.stringify(restore.data));
    assert.equal(restore.data.ok, true);

    const invoicesAfter = await apiJson<Array<InvoiceRow & { items: unknown[] }>>(`/invoices?companyId=${cid}`);
    assert.equal(invoicesAfter.data.length, 1, 'invoice not restored exactly once');
    assert.equal(invoicesAfter.data[0].invoice_no, 'AUD-BKP-1');
    assert.equal(invoicesAfter.data[0].grand_total, 10000);
    assert.equal(invoicesAfter.data[0].items.length, 1, 'invoice items not restored');
    const paymentsAfter = await apiJson<PaymentRow[]>(`/payments?companyId=${cid}`);
    assert.equal(paymentsAfter.data.length, 1, 'payment not restored exactly once');
    assert.equal(paymentsAfter.data[0].payment_no, 'AUD-BKP-PAY-1');
    assert.equal(paymentsAfter.data[0].amount, 2500);
    assert.equal((await financial(cid)).balance_sheet.assets.receivables, 7500);

    // Restoring the same file again must not duplicate anything.
    const restoreAgain = await apiJson<{ ok: boolean }>(`/backup/restore`, 'POST', { company_id: cid, backup });
    assert.equal(restoreAgain.status, 200, JSON.stringify(restoreAgain.data));
    assert.equal((await apiJson<InvoiceRow[]>(`/invoices?companyId=${cid}`)).data.length, 1, 'second restore duplicated invoice');
    assert.equal((await apiJson<PaymentRow[]>(`/payments?companyId=${cid}`)).data.length, 1, 'second restore duplicated payment');
    assert.equal((await apiJson<PartyRow[]>(`/parties?companyId=${cid}`)).data.length, 1, 'second restore duplicated party');
  });

  it('invalid backup file is rejected with an error and restores nothing', async () => {
    const cid = await makeCompany('Bad Backup Co');
    await makeParty(cid, 'Bad Backup Buyer');

    for (const backup of [
      { foo: 'bar' },
      { app: 'VyparCraft', version: 999, exported_at: '2026-12-11', company: { id: cid }, tables: {} },
      { app: 'VyparCraft', version: 1, exported_at: '2026-12-11', company: { id: cid }, tables: { not_a_table: [{ id: 1 }] } },
      'not-an-object',
    ]) {
      const res = await apiJson<{ error?: string }>(`/backup/restore`, 'POST', { company_id: cid, backup });
      assert.ok(res.status >= 400, `invalid backup accepted: ${JSON.stringify(backup)}`);
      assert.ok(res.data.error, 'invalid backup must return an error message');
    }
    assert.equal((await apiJson<InvoiceRow[]>(`/invoices?companyId=${cid}`)).data.length, 0);
    assert.equal((await apiJson<PartyRow[]>(`/parties?companyId=${cid}`)).data.length, 1);
  });
});

describe('integration: stock transfer moves batches; offline restart keeps data', () => {
  it('stock transfer deducts source batches (expiry first), adds to destination, total stock unchanged', async () => {
    const cid = await makeCompany('Transfer Co');
    const item = await apiJson<{ id: number; stock_qty: number }>('/items', 'POST', {
      company_id: cid, name: 'Transfer Widget', hsn_sac: '8471', unit: 'PCS',
      sale_price: 100, purchase_price: 60, gst_rate: 18, stock_qty: 15, min_stock: 1,
    });
    assert.equal(item.status, 201, JSON.stringify(item.data));
    const itemId = item.data.id;
    // Two batches in Main Godown: later expiry added first on purpose.
    for (const b of [
      { batch_no: 'B-LATE', expiry_date: '2027-06-30', qty: 10 },
      { batch_no: 'B-EARLY', expiry_date: '2027-01-31', qty: 5 },
    ]) {
      const r = await apiJson('/batches', 'POST', { company_id: cid, item_id: itemId, godown: 'Main Godown', ...b });
      assert.equal(r.status, 201, JSON.stringify(r.data));
    }
    const tr = await apiJson<{ id: number; qty: number }>('/stock-transfers', 'POST', {
      company_id: cid, item_id: itemId, from_godown: 'Main Godown', to_godown: 'Branch Godown', qty: 7,
    });
    assert.equal(tr.status, 201, JSON.stringify(tr.data));

    interface BatchRow { batch_no: string; godown: string; qty: number }
    const batches = (await apiJson<BatchRow[]>(`/batches?companyId=${cid}`)).data;
    const qtyOf = (batch: string, godown: string) =>
      batches.filter((b) => b.batch_no === batch && b.godown === godown).reduce((s, b) => s + b.qty, 0);
    // Earliest expiry (5) moved fully, then 2 from the later batch.
    assert.equal(qtyOf('B-EARLY', 'Main Godown'), 0);
    assert.equal(qtyOf('B-EARLY', 'Branch Godown'), 5);
    assert.equal(qtyOf('B-LATE', 'Main Godown'), 8);
    assert.equal(qtyOf('B-LATE', 'Branch Godown'), 2);
    const items = (await apiJson<Array<{ id: number; stock_qty: number }>>(`/items?companyId=${cid}`)).data;
    assert.equal(items.find((i) => i.id === itemId)?.stock_qty, 15, 'total stock_qty must not change on godown transfer');

    // More than source batch stock: clear error, nothing moves (no partial).
    const tooMuch = await apiJson<{ error?: string }>('/stock-transfers', 'POST', {
      company_id: cid, item_id: itemId, from_godown: 'Main Godown', to_godown: 'Branch Godown', qty: 99,
    });
    assert.equal(tooMuch.status, 400);
    assert.match(tooMuch.data.error || '', /no partial transfer/i);
    const after = (await apiJson<BatchRow[]>(`/batches?companyId=${cid}`)).data;
    assert.equal(after.filter((b) => b.godown === 'Branch Godown').reduce((s, b) => s + b.qty, 0), 7);
  });

  it('item with no batches: transfer says pehle batch banao', async () => {
    const cid = await makeCompany('No Batch Co');
    const item = await apiJson<{ id: number }>('/items', 'POST', {
      company_id: cid, name: 'Batchless Widget', hsn_sac: '8471', stock_qty: 10,
    });
    assert.equal(item.status, 201, JSON.stringify(item.data));
    const tr = await apiJson<{ error?: string }>('/stock-transfers', 'POST', {
      company_id: cid, item_id: item.data.id, from_godown: 'Main Godown', to_godown: 'Branch Godown', qty: 2,
    });
    assert.equal(tr.status, 400);
    assert.match(tr.data.error || '', /batch/i);
  });

  it('offline restart: server band karke dobara chalane par data wapas milta hai', async () => {
    const restartDb = path.join(os.tmpdir(), `vyparcraft-restart-${Date.now()}.db`);
    const freePort = await new Promise<number>((resolve, reject) => {
      const probe = net.createServer();
      probe.once('error', reject);
      probe.listen(0, '127.0.0.1', () => {
        const addr = probe.address() as AddressInfo;
        probe.close(() => resolve(addr.port));
      });
    });
    const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
    const startChild = (): ChildProcess =>
      spawn(process.execPath, ['--experimental-strip-types', 'server/index.ts'], {
        cwd: repoRoot,
        env: { ...process.env, VYPARCRAFT_DB_PATH: restartDb, VYPARCRAFT_PORT: String(freePort) },
        stdio: 'ignore',
      });
    const waitHealth = async (): Promise<void> => {
      for (let i = 0; i < 100; i++) {
        try {
          const r = await fetch(`http://127.0.0.1:${freePort}/api/health`);
          if (r.ok) return;
        } catch { /* not up yet */ }
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error('child server did not start');
    };
    const stopChild = async (child: ChildProcess): Promise<void> => {
      child.kill('SIGTERM');
      await Promise.race([
        new Promise((r) => child.once('exit', r)),
        new Promise((r) => setTimeout(r, 5000)).then(() => child.kill('SIGKILL')),
      ]);
    };
    let child = startChild();
    try {
      await waitHealth();
      const created = await fetch(`http://127.0.0.1:${freePort}/api/companies`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Restart Survival Co', gstin: '29AABCA1234F1Z5', state_code: '29',
          state_name: 'Karnataka', registration_type: 'regular', fy_start: '2026-04-01',
        }),
      });
      assert.equal(created.status, 201, await created.text());
    } finally {
      await stopChild(child);
    }
    child = startChild();
    try {
      await waitHealth();
      const companies = (await (await fetch(`http://127.0.0.1:${freePort}/api/companies`)).json()) as Array<{ name: string; gstin: string }>;
      assert.ok(
        companies.some((c) => c.name === 'Restart Survival Co' && c.gstin === '29AABCA1234F1Z5'),
        `company lost after restart: ${JSON.stringify(companies)}`,
      );
    } finally {
      await stopChild(child);
      for (const suffix of ['', '-shm', '-wal']) fs.rmSync(restartDb + suffix, { force: true });
    }
  });
});

describe('integration: tally push DB log wiring', () => {
  it('second push skips duplicate via DB log; force_repush sends again', async () => {
    const { createServer } = await import('node:http');
    let tallyRequests = 0;
    const mock = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        tallyRequests++;
        res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8' });
        res.end('<?xml version="1.0"?><RESPONSE><CREATED>1</CREATED><ALTERED>0</ALTERED><DELETED>0</DELETED><LASTVCHID>99</LASTVCHID><IGNORED>0</IGNORED><ERRORS>0</ERRORS><CANCELLED>0</CANCELLED><EXCEPTIONS>0</EXCEPTIONS></RESPONSE>');
      });
    });
    await new Promise<void>((resolve) => mock.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = mock.address() as AddressInfo;
      const cid = await makeCompany('Tally Push Co');
      const party = await makeParty(cid, 'Tally Buyer');
      await makeInvoice(cid, party, 'TP-1', 5000);
      interface PushResult {
        ok: boolean;
        failed_vouchers: unknown[];
        skipped_duplicates: Array<{ voucherNumber: string }>;
        voucher_outcomes: Array<{ status: string }>;
      }
      const push = (extra: Record<string, unknown> = {}) =>
        apiJson<PushResult>('/tally/push', 'POST', {
          company_id: cid, url: `http://127.0.0.1:${port}`, kind: 'vouchers', ...extra,
        });
      const first = await push();
      assert.equal(first.status, 200, JSON.stringify(first.data));
      assert.equal(first.data.ok, true, JSON.stringify(first.data));
      assert.equal(tallyRequests, 1);
      assert.deepEqual(first.data.voucher_outcomes.map((o) => o.status), ['pushed']);

      const second = await push();
      assert.equal(second.data.ok, true, JSON.stringify(second.data));
      assert.equal(tallyRequests, 1, 'duplicate must not be re-sent');
      assert.equal(second.data.skipped_duplicates.length, 1);
      assert.equal(second.data.skipped_duplicates[0].voucherNumber, 'TP-1');
      assert.equal(second.data.failed_vouchers.length, 0);

      const forced = await push({ force_repush: true });
      assert.equal(forced.data.ok, true, JSON.stringify(forced.data));
      assert.equal(tallyRequests, 2, 'force_repush must send again');
    } finally {
      mock.closeAllConnections();
      await new Promise<void>((resolve) => mock.close(() => resolve()));
    }
  });
});
