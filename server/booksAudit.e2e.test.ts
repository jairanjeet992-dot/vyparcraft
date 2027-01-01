// Books / audit-trail audit (real-life accounting scenarios).
//
// Every expectation below is plain double-entry accounting, NOT whatever the
// current code happens to produce:
//   * Trial balance Dr == Cr, Balance Sheet Assets == Liabilities, and the
//     difference must be 0 WITHOUT any plug figure (no back-solved
//     "Opening Capital / Retained Adjustment" row hiding a gap).
//   * Opening balances (party / bank / stock) have a capital counterpart.
//   * Unsold stock is not expensed: P&L charges COGS, closing stock is an
//     asset, excess ITC is an asset, cess/additional charges/round-off are
//     real ledger amounts.
//   * GST invoice serials are unique per financial year (Rule 46): the same
//     number next FY is legal, a cancelled number is NOT reused in the same
//     FY, and a supplier's purchase-bill number is the supplier's series.
//   * Locked books cannot be changed by ANY route (create, cancel, delete),
//     and every edit/delete leaves an audit-trail record that cannot be
//     switched off.
//
// Each test uses its own fresh company in one throwaway DB so scenarios do
// not pollute each other. Soft checks collect ALL mismatches in a test and
// report them together as "expected X, actual Y" instead of stopping at the
// first failure, so one run gives the full bug list for that scenario.

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

const tmpDb = path.join(os.tmpdir(), `vyparcraft-books-audit-${Date.now()}.db`);
process.env.VYPARCRAFT_DB_PATH = tmpDb;

let server: Server;
let baseUrl = '';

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

async function api<T>(p: string, method = 'GET', body?: unknown): Promise<{ status: number; data: T }> {
  const res = await fetch(baseUrl + p, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: T;
  try { data = JSON.parse(text) as T; } catch { data = text as T; }
  return { status: res.status, data };
}

// --- soft-check collector: report every expected-vs-actual mismatch at once
function checks() {
  const failures: string[] = [];
  return {
    eq(label: string, actual: unknown, expected: unknown) {
      const a = typeof actual === 'number' ? Math.round(actual * 100) / 100 : actual;
      const e = typeof expected === 'number' ? Math.round(expected * 100) / 100 : expected;
      if (a !== e) failures.push(`${label}: expected ${JSON.stringify(e)}, actual ${JSON.stringify(a)}`);
    },
    ok(label: string, cond: boolean, detail: string) {
      if (!cond) failures.push(`${label}: expected ${detail}`);
    },
    done() {
      if (failures.length) throw new Error(`\n  - ${failures.join('\n  - ')}`);
    },
  };
}

interface Fin {
  pnl: { sales_revenue: number; purchase_cost: number; gross_profit: number; operating_expenses: number; net_profit: number };
  balance_sheet: {
    assets: { cash_and_bank: number; receivables: number; closing_stock: number; total: number };
    liabilities: { payables: number; net_gst_payable: number; loans: number; retained_earnings: number; opening_capital: number; total: number };
    difference: number; balanced: boolean;
  };
  trial_balance: Array<{ account: string; debit: number; credit: number }>;
  trial_balance_summary: { total_debit: number; total_credit: number; difference: number; balanced: boolean };
}
interface LedgerRow { date: string; ref: string; type: string; debit: number; credit: number; balance: number }
interface AuditRow { id: number; action: string; entity_type: string; entity_id: number | null; summary: string; timestamp: string }

let companySeq = 0;
async function makeCompany(label: string): Promise<number> {
  companySeq += 1;
  const r = await api<{ id: number }>('/companies', 'POST', {
    name: `Books Audit ${label} ${companySeq}`,
    gstin: '29AABCE1234K1ZQ', state_code: '29', state_name: 'Karnataka',
    registration_type: 'regular', fy_start: '2026-04-01',
  });
  assert.equal(r.status, 201, `setup: company ${label} create failed (${r.status})`);
  return r.data.id;
}

async function party(cid: number, name: string, type: 'customer' | 'supplier', opening_balance = 0): Promise<number> {
  const r = await api<{ id: number }>('/parties', 'POST', {
    company_id: cid, name, type, state_code: '29', state_name: 'Karnataka', opening_balance,
  });
  assert.equal(r.status, 201, `setup: party ${name} create failed (${r.status})`);
  return r.data.id;
}

async function item(cid: number, name: string, stock_qty: number, purchase_price: number): Promise<number> {
  const r = await api<{ id: number }>('/items', 'POST', {
    company_id: cid, name, sku: name, hsn_sac: '8471', unit: 'PCS',
    sale_price: purchase_price * 1.5, purchase_price, gst_rate: 18, cess_rate: 0, stock_qty, min_stock: 0,
  });
  assert.equal(r.status, 201, `setup: item ${name} create failed (${r.status})`);
  return r.data.id;
}

// Service line (no item_id): never touches stock, isolates the money side.
const svc = (rate: number, gst_rate = 18, cess_rate = 0) => ({
  item_name: 'Service', hsn_sac: '9983', qty: 1, rate, discount_pct: 0, gst_rate, cess_rate,
});
const goods = (item_id: number, qty: number, rate: number, gst_rate = 18) => ({
  item_id, item_name: 'Goods', hsn_sac: '8471', qty, rate, discount_pct: 0, gst_rate, cess_rate: 0,
});

async function invoice(
  cid: number, partyId: number, doc_type: string, invoice_no: string, invoice_date: string,
  lines: unknown[], extra: Record<string, unknown> = {},
) {
  return api<{ id: number; grand_total: number; subtotal: number; error?: string }>('/invoices', 'POST', {
    company_id: cid, invoice_no, doc_type, invoice_date, party_id: partyId,
    place_of_supply: '29', status: 'posted', notes: '', items: lines, ...extra,
  });
}
async function mustInvoice(...args: Parameters<typeof invoice>) {
  const r = await invoice(...args);
  assert.equal(r.status, 201, `setup: invoice ${args[3]} failed (${r.status} ${JSON.stringify(r.data)})`);
  return r.data;
}

async function pay(cid: number, partyId: number, payment_type: 'in' | 'out', amount: number, payment_date: string, invoice_id?: number, mode = 'bank') {
  const r = await api<{ id: number; error?: string }>('/payments', 'POST', {
    company_id: cid, payment_type, payment_date, party_id: partyId,
    ...(invoice_id ? { invoice_id } : {}), mode, amount,
  });
  assert.equal(r.status, 201, `setup: payment ${payment_type} ${amount} failed (${r.status} ${JSON.stringify(r.data)})`);
  return r.data;
}

async function expense(cid: number, category: string, amount: number, expense_date: string, gst_amount = 0, payment_mode = 'bank') {
  const r = await api<{ id: number; error?: string }>('/expenses', 'POST', {
    company_id: cid, expense_date, category, vendor_name: category, amount, gst_amount, payment_mode, notes: '',
  });
  assert.equal(r.status, 201, `setup: expense ${category} failed (${r.status} ${JSON.stringify(r.data)})`);
  return r.data;
}

async function fin(cid: number, query = ''): Promise<Fin> {
  const r = await api<Fin>(`/reports/financial?companyId=${cid}${query}`);
  assert.equal(r.status, 200, `setup: financial report failed (${r.status})`);
  return r.data;
}
async function ledger(partyId: number): Promise<{ ledger: LedgerRow[]; closing_balance: number }> {
  const r = await api<{ ledger: LedgerRow[]; closing_balance: number }>(`/parties/${partyId}/ledger`);
  assert.equal(r.status, 200, `setup: ledger failed (${r.status})`);
  return r.data;
}
async function audit(cid: number): Promise<AuditRow[]> {
  const r = await api<AuditRow[]>(`/audit-trails?companyId=${cid}`);
  assert.equal(r.status, 200, `setup: audit trails failed (${r.status})`);
  return r.data;
}

describe('VyparCraft books audit: trial balance / P&L / balance sheet', () => {
  it('clean trading cycle tallies with no plug: purchase, sale, receipt, supplier payment, rent + salary expense', async () => {
    const cid = await makeCompany('base');
    const cust = await party(cid, 'Base Customer', 'customer');
    const supp = await party(cid, 'Base Supplier', 'supplier');
    const it1 = await item(cid, 'BASE-GOODS', 0, 1000);

    const pur = await mustInvoice(cid, supp, 'purchase', 'PUR-1', '2026-04-05', [goods(it1, 10, 1000)]); // 10000 + 1800 GST
    const sale = await mustInvoice(cid, cust, 'sale', 'INV-1', '2026-04-10', [goods(it1, 10, 1500)]); // 15000 + 2700 GST
    await pay(cid, cust, 'in', 17700, '2026-04-15', sale.id);
    await pay(cid, supp, 'out', 11800, '2026-04-16', pur.id);
    await expense(cid, 'Office Rent', 1000, '2026-04-30');
    await expense(cid, 'Staff Salary', 2000, '2026-04-30');

    const f = await fin(cid);
    const c = checks();
    c.eq('P&L sales_revenue', f.pnl.sales_revenue, 15000);
    c.eq('P&L purchase_cost', f.pnl.purchase_cost, 10000);
    c.eq('P&L gross_profit', f.pnl.gross_profit, 5000);
    c.eq('P&L operating_expenses (rent+salary)', f.pnl.operating_expenses, 3000);
    c.eq('P&L net_profit', f.pnl.net_profit, 2000);
    c.eq('BS cash_and_bank (17700-11800-3000)', f.balance_sheet.assets.cash_and_bank, 2900);
    c.eq('BS receivables', f.balance_sheet.assets.receivables, 0);
    c.eq('BS closing_stock', f.balance_sheet.assets.closing_stock, 0);
    c.eq('BS assets total', f.balance_sheet.assets.total, 2900);
    c.eq('BS payables', f.balance_sheet.liabilities.payables, 0);
    c.eq('BS net_gst_payable (2700-1800)', f.balance_sheet.liabilities.net_gst_payable, 900);
    c.eq('BS liabilities total (GST 900 + profit 2000)', f.balance_sheet.liabilities.total, 2900);
    c.eq('BS difference (no plug)', f.balance_sheet.difference, 0);
    c.eq('BS balanced', f.balance_sheet.balanced, true);
    c.eq('TB total_debit', f.trial_balance_summary.total_debit, 15900);
    c.eq('TB total_credit', f.trial_balance_summary.total_credit, 15900);
    c.eq('TB difference (no plug)', f.trial_balance_summary.difference, 0);
    c.eq('TB balanced', f.trial_balance_summary.balanced, true);
    c.ok('TB has no plug/adjustment account',
      !f.trial_balance.some((r) => /plug|adjustment|suspense/i.test(r.account)),
      `no plug row, actual accounts: ${f.trial_balance.map((r) => r.account).join(', ')}`);
    c.done();
  });

  it('unsold closing stock: P&L charges COGS only, balance sheet still tallies', async () => {
    const cid = await makeCompany('stock');
    const cust = await party(cid, 'Stock Customer', 'customer');
    const supp = await party(cid, 'Stock Supplier', 'supplier');
    const it1 = await item(cid, 'STOCK-GOODS', 0, 1000);

    const pur = await mustInvoice(cid, supp, 'purchase', 'PUR-1', '2026-04-05', [goods(it1, 10, 1000)]); // 11800
    const sale = await mustInvoice(cid, cust, 'sale', 'INV-1', '2026-04-10', [goods(it1, 6, 2000)]); // 12000 + 2160 GST
    await pay(cid, cust, 'in', 14160, '2026-04-15', sale.id);
    await pay(cid, supp, 'out', 5000, '2026-04-16', pur.id);
    await expense(cid, 'Office Rent', 1000, '2026-04-30');
    // Real books: COGS 6x1000=6000, closing stock 4x1000=4000,
    // NP = 12000-6000-1000 = 5000. Cash = 14160-5000-1000 = 8160.
    // Assets 8160+4000 = 12160; Liabilities payable 6800 + GST 360 + NP 5000 = 12160.
    const f = await fin(cid);
    const c = checks();
    c.eq('P&L gross_profit (12000 - COGS 6000)', f.pnl.gross_profit, 6000);
    c.eq('P&L net_profit', f.pnl.net_profit, 5000);
    c.eq('BS closing_stock (4 x 1000)', f.balance_sheet.assets.closing_stock, 4000);
    c.eq('BS assets total', f.balance_sheet.assets.total, 12160);
    c.eq('BS liabilities total', f.balance_sheet.liabilities.total, 12160);
    c.eq('BS difference (no plug)', f.balance_sheet.difference, 0);
    c.eq('BS balanced', f.balance_sheet.balanced, true);
    c.eq('TB difference (pre-adjustment TB: Dr 19160 = Cr 19160)', f.trial_balance_summary.difference, 0);
    c.done();
  });

  it('excess ITC (input GST > output GST) is an asset, not floored to zero', async () => {
    const cid = await makeCompany('itc');
    const cust = await party(cid, 'ITC Customer', 'customer');
    const supp = await party(cid, 'ITC Supplier', 'supplier');
    const it1 = await item(cid, 'ITC-GOODS', 0, 1000);

    const pur = await mustInvoice(cid, supp, 'purchase', 'PUR-1', '2026-04-05', [goods(it1, 10, 1000)]); // GST in 1800
    const sale = await mustInvoice(cid, cust, 'sale', 'INV-1', '2026-04-10', [goods(it1, 10, 900)]); // GST out 1620, sold below cost
    await pay(cid, cust, 'in', 10620, '2026-04-15', sale.id);
    await pay(cid, supp, 'out', 10000, '2026-04-16', pur.id);
    // Real books: NP = 9000-10000 = -1000. Cash 620, ITC receivable 180,
    // payable 1800. Assets 800 = Liabilities 1800-1000. TB Dr = Cr = 10800.
    const f = await fin(cid);
    const c = checks();
    c.eq('P&L net_profit', f.pnl.net_profit, -1000);
    c.eq('BS net_gst_payable', f.balance_sheet.liabilities.net_gst_payable, 0);
    c.eq('BS assets total (cash 620 + ITC receivable 180)', f.balance_sheet.assets.total, 800);
    c.eq('BS liabilities total (payable 1800 - loss 1000)', f.balance_sheet.liabilities.total, 800);
    c.eq('BS difference (no plug)', f.balance_sheet.difference, 0);
    c.eq('BS balanced', f.balance_sheet.balanced, true);
    c.eq('TB total_debit (incl. ITC Dr 180)', f.trial_balance_summary.total_debit, 10800);
    c.eq('TB difference (no plug)', f.trial_balance_summary.difference, 0);
    c.done();
  });

  it('additional charges on a sale invoice are income in P&L / balance sheet', async () => {
    const cid = await makeCompany('addcharges');
    const cust = await party(cid, 'Freight Customer', 'customer');
    const sale = await mustInvoice(cid, cust, 'sale', 'INV-1', '2026-04-10', [svc(10000)], { additional_charges: 500 });
    assert.equal(sale.grand_total, 12300, 'setup: grand total 10000+1800 GST+500 charges');
    await pay(cid, cust, 'in', 12300, '2026-04-15', sale.id);
    // Real books: income 10500, GST payable 1800, cash 12300, NP 10500.
    const f = await fin(cid);
    const c = checks();
    c.eq('P&L sales_revenue (10000 + 500 charges)', f.pnl.sales_revenue, 10500);
    c.eq('P&L net_profit', f.pnl.net_profit, 10500);
    c.eq('BS difference (no plug)', f.balance_sheet.difference, 0);
    c.eq('BS balanced', f.balance_sheet.balanced, true);
    c.eq('TB difference (no plug)', f.trial_balance_summary.difference, 0);
    c.done();
  });

  it('cess collected on a sale is a payable in balance sheet / trial balance', async () => {
    const cid = await makeCompany('cess');
    const cust = await party(cid, 'Cess Customer', 'customer');
    const sale = await mustInvoice(cid, cust, 'sale', 'INV-1', '2026-04-10', [svc(10000, 18, 12)]);
    assert.equal(sale.grand_total, 13000, 'setup: grand total 10000+1800 GST+1200 cess');
    await pay(cid, cust, 'in', 13000, '2026-04-15', sale.id);
    // Real books: GST+cess payable 3000, NP 10000, cash 13000.
    const f = await fin(cid);
    const c = checks();
    c.eq('P&L net_profit', f.pnl.net_profit, 10000);
    c.eq('BS net_gst_payable (1800 GST + 1200 cess)', f.balance_sheet.liabilities.net_gst_payable, 3000);
    c.eq('BS difference (no plug)', f.balance_sheet.difference, 0);
    c.eq('BS balanced', f.balance_sheet.balanced, true);
    c.eq('TB difference (no plug)', f.trial_balance_summary.difference, 0);
    c.done();
  });

  it('invoice round-off is booked, so books tally to the paisa', async () => {
    const cid = await makeCompany('roundoff');
    const cust = await party(cid, 'Round Customer', 'customer');
    const sale = await mustInvoice(cid, cust, 'sale', 'INV-1', '2026-04-10', [svc(100.4, 0)]);
    assert.equal(sale.grand_total, 100, 'setup: 100.40 rounds to 100');
    await pay(cid, cust, 'in', 100, '2026-04-15', sale.id);
    // Real books: sales 100.40 - round-off 0.40 = NP 100, cash 100.
    const f = await fin(cid);
    const c = checks();
    c.eq('P&L net_profit (100.40 - 0.40 round-off)', f.pnl.net_profit, 100);
    c.eq('BS difference (no plug)', f.balance_sheet.difference, 0);
    c.eq('BS balanced', f.balance_sheet.balanced, true);
    c.eq('TB difference (no plug)', f.trial_balance_summary.difference, 0);
    c.done();
  });

  it('GST paid on an expense is ITC, not extra expense in P&L', async () => {
    const cid = await makeCompany('expgst');
    const cust = await party(cid, 'ExpGST Customer', 'customer');
    const sale = await mustInvoice(cid, cust, 'sale', 'INV-1', '2026-04-10', [svc(10000)]);
    await pay(cid, cust, 'in', 11800, '2026-04-15', sale.id);
    // Expense amount is the BASE amount app-wide (UI shows withdrawal =
    // amount + gst_amount): rent base 10000 + GST 1800 = 11800 paid.
    await expense(cid, 'Office Rent', 10000, '2026-04-30', 1800);
    // Real books: expense 10000, ITC 1800 offsets output GST 1800, NP 0, cash 0.
    const f = await fin(cid);
    const c = checks();
    c.eq('P&L operating_expenses (base, GST is ITC)', f.pnl.operating_expenses, 10000);
    c.eq('P&L net_profit', f.pnl.net_profit, 0);
    c.eq('BS net_gst_payable (1800 output - 1800 expense ITC)', f.balance_sheet.liabilities.net_gst_payable, 0);
    c.eq('BS cash_and_bank', f.balance_sheet.assets.cash_and_bank, 0);
    c.eq('BS difference (no plug)', f.balance_sheet.difference, 0);
    c.done();
  });

  it('opening bank balance has a capital counterpart and books tally', async () => {
    const cid = await makeCompany('openbank');
    const bank = await api<{ id: number }>('/bank-accounts', 'POST', {
      company_id: cid, account_name: 'HDFC Main', bank_name: 'HDFC', account_no: '1234', ifsc: 'HDFC0001', opening_balance: 50000,
    });
    assert.equal(bank.status, 201, 'setup: bank account create failed');
    const f = await fin(cid);
    const c = checks();
    c.eq('BS cash_and_bank', f.balance_sheet.assets.cash_and_bank, 50000);
    c.eq('BS opening_capital (counterpart of opening bank)', f.balance_sheet.liabilities.opening_capital, 50000);
    c.eq('BS liabilities total', f.balance_sheet.liabilities.total, 50000);
    c.eq('BS difference (no plug)', f.balance_sheet.difference, 0);
    c.eq('BS balanced', f.balance_sheet.balanced, true);
    c.eq('TB difference (Dr bank 50000 = Cr capital 50000)', f.trial_balance_summary.difference, 0);
    c.done();
  });

  it('opening party balances appear in receivables/payables and books tally', async () => {
    const cid = await makeCompany('openparty');
    const cust = await party(cid, 'Opening Customer', 'customer', 20000); // Dr: owes us 20000
    const supp = await party(cid, 'Opening Supplier', 'supplier', -15000); // Cr: we owe 15000
    const f = await fin(cid);
    const c = checks();
    c.eq('BS receivables (customer opening)', f.balance_sheet.assets.receivables, 20000);
    c.eq('BS payables (supplier opening)', f.balance_sheet.liabilities.payables, 15000);
    c.eq('BS opening_capital (20000-15000)', f.balance_sheet.liabilities.opening_capital, 5000);
    c.eq('BS difference (no plug)', f.balance_sheet.difference, 0);
    c.eq('BS balanced', f.balance_sheet.balanced, true);
    c.eq('TB total_debit (debtors 20000)', f.trial_balance_summary.total_debit, 20000);
    c.eq('TB total_credit (creditors 15000 + capital 5000)', f.trial_balance_summary.total_credit, 20000);
    c.eq('customer ledger closing', (await ledger(cust)).closing_balance, 20000);
    c.eq('supplier ledger closing', (await ledger(supp)).closing_balance, -15000);
    c.done();
  });

  it('opening stock is a balance-sheet asset with a capital counterpart', async () => {
    const cid = await makeCompany('openstock');
    await item(cid, 'OPEN-STOCK', 5, 1000);
    const f = await fin(cid);
    const c = checks();
    c.eq('BS closing_stock (5 x 1000)', f.balance_sheet.assets.closing_stock, 5000);
    c.eq('BS opening_capital (counterpart of opening stock)', f.balance_sheet.liabilities.opening_capital, 5000);
    c.eq('BS difference (no plug)', f.balance_sheet.difference, 0);
    c.eq('BS balanced', f.balance_sheet.balanced, true);
    c.done();
  });

  it('other income reaches P&L and cash', async () => {
    const cid = await makeCompany('otherincome');
    const r = await api('/other-incomes', 'POST', {
      company_id: cid, income_date: '2026-04-30', category: 'Interest Received', amount: 5000, payment_mode: 'bank', notes: '',
    });
    assert.equal(r.status, 201, 'setup: other income create failed');
    const f = await fin(cid);
    const c = checks();
    c.eq('P&L net_profit (interest income)', f.pnl.net_profit, 5000);
    c.eq('BS cash_and_bank', f.balance_sheet.assets.cash_and_bank, 5000);
    c.eq('BS difference (no plug)', f.balance_sheet.difference, 0);
    c.eq('TB difference (no plug)', f.trial_balance_summary.difference, 0);
    c.done();
  });

  it('loan taken is cash in and a liability; books tally', async () => {
    const cid = await makeCompany('loan');
    const r = await api('/loans', 'POST', {
      company_id: cid, lender_name: 'SIDBI', principal: 100000, interest_rate: 9.5, emi_amount: 4500,
    });
    assert.equal(r.status, 201, 'setup: loan create failed');
    const f = await fin(cid);
    const c = checks();
    c.eq('BS loans liability', f.balance_sheet.liabilities.loans, 100000);
    c.eq('BS cash_and_bank (loan disbursed)', f.balance_sheet.assets.cash_and_bank, 100000);
    c.eq('BS difference (no plug)', f.balance_sheet.difference, 0);
    c.eq('BS balanced', f.balance_sheet.balanced, true);
    c.eq('TB difference (Dr bank = Cr loan)', f.trial_balance_summary.difference, 0);
    c.done();
  });

  it('customer advance (unlinked receipt) is a liability, not free cash', async () => {
    const cid = await makeCompany('advance');
    const cust = await party(cid, 'Advance Customer', 'customer');
    await pay(cid, cust, 'in', 5000, '2026-04-10'); // advance, no invoice yet
    const f = await fin(cid);
    const c = checks();
    c.eq('BS cash_and_bank', f.balance_sheet.assets.cash_and_bank, 5000);
    c.eq('BS liabilities total (customer advance 5000)', f.balance_sheet.liabilities.total, 5000);
    c.eq('BS difference (no plug)', f.balance_sheet.difference, 0);
    c.eq('BS balanced', f.balance_sheet.balanced, true);
    c.eq('TB difference (Dr cash = Cr advance)', f.trial_balance_summary.difference, 0);
    c.eq('party ledger closing (credit balance)', (await ledger(cust)).closing_balance, -5000);
    c.done();
  });
});

describe('VyparCraft books audit: journal / contra / salary accrual', () => {
  it('journal voucher: salary accrued but unpaid (Dr Salary, Cr Salary Payable)', async () => {
    const cid = await makeCompany('journal');
    // Month-end salary accrual is the classic journal entry. Paid salary via
    // expense already works (base test); unpaid salary needs a journal.
    const r = await api<{ id?: number; error?: string }>('/journal-entries', 'POST', {
      company_id: cid, journal_date: '2026-04-30', narration: 'April salary accrued',
      lines: [
        { account: 'Staff Salary', debit: 30000, credit: 0 },
        { account: 'Salary Payable', debit: 0, credit: 30000 },
      ],
    });
    const c = checks();
    c.eq('POST /journal-entries status', r.status, 201);
    if (r.status === 201) {
      const f = await fin(cid);
      c.eq('P&L operating_expenses (salary accrued)', f.pnl.operating_expenses, 30000);
      c.eq('P&L net_profit', f.pnl.net_profit, -30000);
      c.eq('BS cash_and_bank (unpaid, cash untouched)', f.balance_sheet.assets.cash_and_bank, 0);
      c.eq('BS liabilities total (salary payable)', f.balance_sheet.liabilities.total, 0); // payable 30000 + NP -30000
      c.eq('BS difference (no plug)', f.balance_sheet.difference, 0);
      c.eq('TB difference (no plug)', f.trial_balance_summary.difference, 0);
      const bad = await api('/journal-entries', 'POST', {
        company_id: cid, journal_date: '2026-04-30', narration: 'unbalanced',
        lines: [{ account: 'Staff Salary', debit: 1000, credit: 0 }],
      });
      c.eq('unbalanced journal (Dr != Cr) rejected', bad.status, 400);
    }
    c.done();
  });

  it('contra: cash deposited into bank moves cash->bank, bank balance updates, no P&L effect', async () => {
    const cid = await makeCompany('contra');
    const cust = await party(cid, 'Contra Customer', 'customer');
    const bank = await api<{ id: number }>('/bank-accounts', 'POST', {
      company_id: cid, account_name: 'HDFC Main', bank_name: 'HDFC', account_no: '1234', ifsc: 'HDFC0001', opening_balance: 0,
    });
    assert.equal(bank.status, 201, 'setup: bank account create failed');
    const sale = await mustInvoice(cid, cust, 'sale', 'INV-1', '2026-04-10', [svc(10000)]);
    await pay(cid, cust, 'in', 11800, '2026-04-11', sale.id, 'cash'); // cash in hand
    const contra = await api<{ id?: number; error?: string }>('/contra-entries', 'POST', {
      company_id: cid, contra_date: '2026-04-12', from_account: 'cash', to_account: 'bank',
      bank_account_id: bank.data.id, amount: 11800, narration: 'Cash deposited',
    });
    const banks = await api<Array<{ id: number; current_balance: number }>>(`/bank-accounts?companyId=${cid}`);
    const f = await fin(cid);
    const c = checks();
    c.eq('POST /contra-entries status', contra.status, 201);
    c.eq('bank current_balance after cash deposit', banks.data.find((b) => b.id === bank.data.id)?.current_balance, 11800);
    c.eq('BS cash_and_bank total unchanged by contra', f.balance_sheet.assets.cash_and_bank, 11800);
    c.eq('P&L net_profit unchanged by contra', f.pnl.net_profit, 10000);
    c.eq('BS difference (no plug)', f.balance_sheet.difference, 0);
    c.done();
  });

  it('bank account balance moves with bank receipts and bank expenses', async () => {
    const cid = await makeCompany('bankbal');
    const cust = await party(cid, 'BankBal Customer', 'customer');
    const bank = await api<{ id: number }>('/bank-accounts', 'POST', {
      company_id: cid, account_name: 'HDFC Main', bank_name: 'HDFC', account_no: '1234', ifsc: 'HDFC0001', opening_balance: 0,
    });
    assert.equal(bank.status, 201, 'setup: bank account create failed');
    const sale = await mustInvoice(cid, cust, 'sale', 'INV-1', '2026-04-10', [svc(10000)]);
    await pay(cid, cust, 'in', 11800, '2026-04-11', sale.id, 'bank');
    await expense(cid, 'Office Rent', 1000, '2026-04-30', 0, 'bank');
    const banks = await api<Array<{ id: number; current_balance: number }>>(`/bank-accounts?companyId=${cid}`);
    const c = checks();
    c.eq('bank current_balance (11800 receipt - 1000 rent)', banks.data.find((b) => b.id === bank.data.id)?.current_balance, 10800);
    c.eq('BS cash_and_bank aggregate', (await fin(cid)).balance_sheet.assets.cash_and_bank, 10800);
    c.done();
  });
});

describe('VyparCraft books audit: party ledger', () => {
  it('ledger runs opening -> invoice -> payment -> credit note in date order with running balance', async () => {
    const cid = await makeCompany('ledger');
    const cust = await party(cid, 'Ledger Customer', 'customer', 20000);
    const supp = await party(cid, 'Ledger Supplier', 'supplier', -15000);
    const sale = await mustInvoice(cid, cust, 'sale', 'INV-1', '2026-05-01', [svc(15000)]); // 17700
    await pay(cid, cust, 'in', 7000, '2026-05-10', sale.id);
    await mustInvoice(cid, cust, 'credit_note', 'CN-1', '2026-05-12', [svc(1000)]); // 1180 back
    const pur = await mustInvoice(cid, supp, 'purchase', 'PUR-1', '2026-05-02', [svc(10000)]); // 11800
    await pay(cid, supp, 'out', 5000, '2026-05-09', pur.id);

    const cl = await ledger(cust);
    const sl = await ledger(supp);
    const c = checks();
    const payRef = cl.ledger.find((r) => r.type === 'payment')?.ref || '?';
    c.eq('customer ledger order', cl.ledger.map((r) => r.ref).join(','), `OPENING,INV-1,${payRef},CN-1`);
    c.eq('customer ledger first row is OPENING', cl.ledger[0]?.ref, 'OPENING');
    c.ok('opening row dated at/before FY start 2026-04-01', (cl.ledger[0]?.date || '9999') <= '2026-04-01',
      `opening date <= 2026-04-01, actual ${cl.ledger[0]?.date}`);
    c.eq('customer running balances', cl.ledger.map((r) => r.balance).join(','), '20000,37700,30700,29520');
    c.eq('customer closing (20000+17700-7000-1180)', cl.closing_balance, 29520);
    c.eq('supplier ledger first row is OPENING', sl.ledger[0]?.ref, 'OPENING');
    c.eq('supplier running balances', sl.ledger.map((r) => r.balance).join(','), '-15000,-26800,-21800');
    c.eq('supplier closing (-15000-11800+5000)', sl.closing_balance, -21800);
    c.done();
  });

  it('backdated entry inside the FY posts, ledger re-sorts chronologically, audit shows real entry order', async () => {
    const cid = await makeCompany('backdated');
    const cust = await party(cid, 'Backdate Customer', 'customer');
    const june = await mustInvoice(cid, cust, 'sale', 'INV-JUN', '2026-06-01', [svc(10000)]); // 11800
    await pay(cid, cust, 'in', 11800, '2026-06-05', june.id);
    const april = await mustInvoice(cid, cust, 'sale', 'INV-APR', '2026-04-15', [svc(5000)]); // backdated, 5900

    const l = await ledger(cust);
    const rows = await audit(cid);
    const createJun = rows.find((r) => r.action === 'CREATE' && r.entity_type === 'invoice' && r.entity_id === june.id);
    const createApr = rows.find((r) => r.action === 'CREATE' && r.entity_type === 'invoice' && r.entity_id === april.id);
    const f = await fin(cid);
    const c = checks();
    c.eq('ledger chronological order', l.ledger.filter((r) => r.type !== 'opening').map((r) => r.ref).join(','),
      `INV-APR,INV-JUN,${l.ledger.find((r) => r.type === 'payment')?.ref}`);
    c.eq('ledger closing (only April sale outstanding)', l.closing_balance, 5900);
    c.eq('P&L sales_revenue (10000+5000)', f.pnl.sales_revenue, 15000);
    c.eq('BS receivables', f.balance_sheet.assets.receivables, 5900);
    c.ok('audit trail records backdated invoice as entered later (higher audit id)',
      !!createJun && !!createApr && createApr.id > createJun.id,
      `audit id of INV-APR > INV-JUN, actual apr=${createApr?.id} jun=${createJun?.id}`);
    c.done();
  });
});

describe('VyparCraft books audit: duplicate invoice numbers', () => {
  it('same FY duplicate sale number rejected; cancelled number not reused in same FY', async () => {
    const cid = await makeCompany('dup-same-fy');
    const cust = await party(cid, 'Dup Customer', 'customer');
    await mustInvoice(cid, cust, 'sale', 'INV-1', '2026-05-01', [svc(1000)]);
    const dup = await invoice(cid, cust, 'sale', 'INV-1', '2026-06-01', [svc(2000)]);
    const inv2 = await mustInvoice(cid, cust, 'sale', 'INV-2', '2026-05-02', [svc(1000)]);
    const cancel = await api(`/invoices/${inv2.id}/cancel`, 'POST', {});
    assert.equal(cancel.status, 200, 'setup: cancel INV-2 failed');
    // GST serial continuity: a cancelled number stays in the series and is
    // reported as cancelled; reusing it creates a duplicate serial.
    const reuse = await invoice(cid, cust, 'sale', 'INV-2', '2026-06-02', [svc(3000)]);
    const rows = await audit(cid);
    const c = checks();
    c.eq('duplicate INV-1 in same FY rejected', dup.status, 409);
    c.eq('reuse of cancelled INV-2 in same FY rejected', reuse.status, 409);
    c.ok('audit trail has CANCEL record for INV-2',
      rows.some((r) => r.action === 'CANCEL' && r.entity_type === 'invoice' && r.entity_id === inv2.id),
      'CANCEL audit row present');
    c.done();
  });

  it('same invoice number in a different FY is legal; supplier purchase numbers are their own series', async () => {
    const cid = await makeCompany('dup-fy');
    await api(`/companies/${cid}`, 'PUT', { fy_start: '2025-04-01' });
    const cust = await party(cid, 'FY Customer', 'customer');
    const suppA = await party(cid, 'Supplier A', 'supplier');
    const suppB = await party(cid, 'Supplier B', 'supplier');
    await mustInvoice(cid, cust, 'sale', 'INV-1', '2025-05-01', [svc(1000)]); // FY 2025-26
    const nextFy = await invoice(cid, cust, 'sale', 'INV-1', '2026-05-01', [svc(1000)]); // FY 2026-27, series resets
    await mustInvoice(cid, suppA, 'purchase', 'PINV-1', '2026-05-01', [svc(1000)]);
    const otherSupplier = await invoice(cid, suppB, 'purchase', 'PINV-1', '2026-05-02', [svc(1000)]);
    const saleSameNo = await invoice(cid, cust, 'sale', 'PINV-1', '2026-05-03', [svc(1000)]);
    const c = checks();
    c.eq('INV-1 again in next FY accepted', nextFy.status, 201);
    c.eq('second supplier bill also numbered PINV-1 accepted', otherSupplier.status, 201);
    c.eq('own sale PINV-1 vs purchase PINV-1 accepted', saleSameNo.status, 201);
    c.done();
  });

  it('invoice number uniqueness ignores surrounding spaces and case', async () => {
    const cid = await makeCompany('dup-norm');
    const cust = await party(cid, 'Norm Customer', 'customer');
    await mustInvoice(cid, cust, 'sale', 'INV-9', '2026-05-01', [svc(1000)]);
    const sneaky = await invoice(cid, cust, 'sale', ' inv-9 ', '2026-05-02', [svc(1000)]);
    const c = checks();
    c.eq('" inv-9 " treated as duplicate of INV-9', sneaky.status, 409);
    c.done();
  });
});

describe('VyparCraft books audit: dates and FY period', () => {
  it('invalid, pre-FY and future invoice/payment/expense dates are rejected', async () => {
    const cid = await makeCompany('dates');
    const cust = await party(cid, 'Date Customer', 'customer');
    const preFy = await invoice(cid, cust, 'sale', 'INV-OLD', '2025-06-15', [svc(1000)]); // before fy_start 2026-04-01
    const future = await invoice(cid, cust, 'sale', 'INV-FUT', '2099-01-01', [svc(1000)]);
    const invalid = await invoice(cid, cust, 'sale', 'INV-BAD', '2026-13-45', [svc(1000)]);
    const badPay = await api('/payments', 'POST', {
      company_id: cid, payment_type: 'in', payment_date: 'not-a-date', party_id: cust, mode: 'bank', amount: 100,
    });
    const badExp = await api('/expenses', 'POST', {
      company_id: cid, expense_date: '2026-02-30', category: 'Office Rent', vendor_name: 'X', amount: 100, gst_amount: 0, payment_mode: 'bank',
    });
    const c = checks();
    c.eq('invoice dated before FY start rejected', preFy.status, 400);
    c.eq('future-dated tax invoice rejected', future.status, 400);
    c.eq('invoice date 2026-13-45 rejected', invalid.status, 400);
    c.eq('payment date "not-a-date" rejected', badPay.status, 400);
    c.eq('expense date 2026-02-30 rejected', badExp.status, 400);
    c.done();
  });

  it('financial report can be taken for one FY period only', async () => {
    const cid = await makeCompany('period');
    await api(`/companies/${cid}`, 'PUT', { fy_start: '2025-04-01' });
    const cust = await party(cid, 'Period Customer', 'customer');
    await mustInvoice(cid, cust, 'sale', 'INV-1', '2025-05-01', [svc(10000)]); // FY 2025-26
    await mustInvoice(cid, cust, 'sale', 'INV-2', '2026-05-01', [svc(20000)]); // FY 2026-27
    const f = await fin(cid, '&from=2025-04-01&to=2026-03-31');
    const c = checks();
    c.eq('FY 2025-26 sales_revenue (next-FY sale excluded)', f.pnl.sales_revenue, 10000);
    c.done();
  });
});

describe('VyparCraft books audit: books lock', () => {
  it('locked period rejects new invoice/payment/expense; day after lock is open', async () => {
    const cid = await makeCompany('lock-create');
    const cust = await party(cid, 'Lock Customer', 'customer');
    const lock = await api(`/companies/${cid}`, 'PUT', { books_locked_until: '2026-06-30' });
    assert.equal(lock.status, 200, 'setup: set books lock failed');
    const invOnLock = await invoice(cid, cust, 'sale', 'INV-L1', '2026-06-30', [svc(1000)]);
    const invAfter = await invoice(cid, cust, 'sale', 'INV-L2', '2026-07-01', [svc(1000)]);
    const payLocked = await api('/payments', 'POST', {
      company_id: cid, payment_type: 'in', payment_date: '2026-06-30', party_id: cust, mode: 'bank', amount: 100,
    });
    const expLocked = await api('/expenses', 'POST', {
      company_id: cid, expense_date: '2026-06-15', category: 'Office Rent', vendor_name: 'X', amount: 100, gst_amount: 0, payment_mode: 'bank',
    });
    const c = checks();
    c.eq('invoice on lock date rejected', invOnLock.status, 403);
    c.eq('invoice day after lock accepted', invAfter.status, 201);
    c.eq('payment in locked period rejected', payLocked.status, 403);
    c.eq('expense in locked period rejected', expLocked.status, 403);
    c.done();
  });

  it('locked period cannot be changed by cancel or delete either', async () => {
    const cid = await makeCompany('lock-delete');
    const cust = await party(cid, 'LockDel Customer', 'customer');
    const inv = await mustInvoice(cid, cust, 'sale', 'INV-1', '2026-05-01', [svc(1000)]);
    const exp = await expense(cid, 'Office Rent', 1000, '2026-05-02');
    const inc = await api<{ id: number }>('/other-incomes', 'POST', {
      company_id: cid, income_date: '2026-05-03', category: 'Interest Received', amount: 500, payment_mode: 'bank',
    });
    assert.equal(inc.status, 201, 'setup: other income failed');
    const asset = await api<{ id: number }>('/fixed-assets', 'POST', {
      company_id: cid, asset_name: 'Laptop', category: 'Machinery', purchase_date: '2026-05-04', purchase_cost: 50000, depreciation_pct: 10,
    });
    assert.equal(asset.status, 201, 'setup: fixed asset failed');
    const lock = await api(`/companies/${cid}`, 'PUT', { books_locked_until: '2026-06-30' });
    assert.equal(lock.status, 200, 'setup: set books lock failed');

    const cancel = await api(`/invoices/${inv.id}/cancel`, 'POST', {});
    const delExp = await api(`/expenses/${exp.id}`, 'DELETE');
    const delInc = await api(`/other-incomes/${inc.data.id}`, 'DELETE');
    const delAsset = await api(`/fixed-assets/${asset.data.id}`, 'DELETE');
    const c = checks();
    c.eq('cancel invoice in locked period rejected', cancel.status, 403);
    c.eq('delete expense in locked period rejected', delExp.status, 403);
    c.eq('delete other-income in locked period rejected', delInc.status, 403);
    c.eq('delete fixed-asset in locked period rejected', delAsset.status, 403);
    c.done();
  });
});

describe('VyparCraft books audit: audit trail completeness', () => {
  it('every delete/cancel leaves an audit record (expense, other income, fixed asset, invoice)', async () => {
    const cid = await makeCompany('audit-delete');
    const cust = await party(cid, 'AuditDel Customer', 'customer');
    const inv = await mustInvoice(cid, cust, 'sale', 'INV-1', '2026-05-01', [svc(1000)]);
    const exp = await expense(cid, 'Office Rent', 1000, '2026-05-02');
    const inc = await api<{ id: number }>('/other-incomes', 'POST', {
      company_id: cid, income_date: '2026-05-03', category: 'Interest Received', amount: 500, payment_mode: 'bank',
    });
    const asset = await api<{ id: number }>('/fixed-assets', 'POST', {
      company_id: cid, asset_name: 'Laptop', category: 'Machinery', purchase_date: '2026-05-04', purchase_cost: 50000, depreciation_pct: 10,
    });
    assert.equal(inc.status, 201, 'setup: other income failed');
    assert.equal(asset.status, 201, 'setup: fixed asset failed');
    await api(`/expenses/${exp.id}`, 'DELETE');
    await api(`/other-incomes/${inc.data.id}`, 'DELETE');
    await api(`/fixed-assets/${asset.data.id}`, 'DELETE');
    await api(`/invoices/${inv.id}/cancel`, 'POST', {});

    const rows = await audit(cid);
    const has = (action: string, entity: string, id: number) =>
      rows.some((r) => r.action === action && r.entity_type === entity && r.entity_id === id);
    const c = checks();
    c.ok('audit DELETE expense record', has('DELETE', 'expense', exp.id), `DELETE/expense/${exp.id} row present`);
    c.ok('audit DELETE other_income record', has('DELETE', 'other_income', inc.data.id), `DELETE/other_income/${inc.data.id} row present`);
    c.ok('audit DELETE fixed_asset record', has('DELETE', 'fixed_asset', asset.data.id), `DELETE/fixed_asset/${asset.data.id} row present`);
    c.ok('audit CANCEL invoice record', has('CANCEL', 'invoice', inv.id), `CANCEL/invoice/${inv.id} row present`);
    c.done();
  });

  it('audit trail shows what changed (old -> new) and cannot be switched off', async () => {
    const cid = await makeCompany('audit-edit');
    const cust = await party(cid, 'AuditEdit Customer', 'customer');
    const lock = await api(`/companies/${cid}`, 'PUT', { books_locked_until: '2026-06-30' });
    assert.equal(lock.status, 200, 'setup: set books lock failed');
    let rows = await audit(cid);
    const lockRow = rows.find((r) => r.action === 'UPDATE' && r.entity_type === 'company');
    // Companies (Audit and Auditors) Rules: audit trail logs each change and
    // the feature shall not be disabled.
    const disable = await api<{ audit_logging_enabled: number }>(`/companies/${cid}`, 'PUT', { audit_logging_enabled: false });
    const inv = await mustInvoice(cid, cust, 'sale', 'INV-1', '2026-07-01', [svc(1000)]);
    rows = await audit(cid);
    const c = checks();
    c.ok('lock-change audit summary records the new lock date',
      !!lockRow && lockRow.summary.includes('2026-06-30'),
      `summary containing 2026-06-30, actual "${lockRow?.summary}"`);
    c.eq('audit logging stays enabled (cannot disable)', disable.data.audit_logging_enabled, 1);
    c.ok('invoice created after disable attempt is still audit-logged',
      rows.some((r) => r.action === 'CREATE' && r.entity_type === 'invoice' && r.entity_id === inv.id),
      'CREATE/invoice audit row present');
    c.done();
  });

  it('full audit trail is retrievable beyond 100 records', async () => {
    const cid = await makeCompany('audit-limit');
    for (let i = 1; i <= 105; i++) await party(cid, `Bulk Party ${i}`, 'customer');
    const r = await api<AuditRow[]>(`/audit-trails?companyId=${cid}&limit=200`);
    const c = checks();
    c.ok('audit-trails returns all 106 records (company + 105 parties) when limit=200',
      Array.isArray(r.data) && r.data.length >= 106,
      `>=106 rows, actual ${Array.isArray(r.data) ? r.data.length : 'non-array'}`);
    c.done();
  });

  it('a fully paid invoice cannot be cancelled out from under its payment', async () => {
    const cid = await makeCompany('cancel-paid');
    const cust = await party(cid, 'CancelPaid Customer', 'customer');
    const sale = await mustInvoice(cid, cust, 'sale', 'INV-1', '2026-05-01', [svc(10000)]); // 11800
    await pay(cid, cust, 'in', 11800, '2026-05-05', sale.id);
    const cancel = await api(`/invoices/${sale.id}/cancel`, 'POST', {});
    const l = await ledger(cust);
    const f = await fin(cid);
    const c = checks();
    c.eq('cancel of paid invoice rejected (refund/credit note first)', cancel.status, 409);
    c.eq('party ledger closing stays 0', l.closing_balance, 0);
    c.eq('P&L sales_revenue stays 10000', f.pnl.sales_revenue, 10000);
    c.eq('BS difference (no plug)', f.balance_sheet.difference, 0);
    c.done();
  });

  it('party with payments cannot be deleted (money must not vanish from books)', async () => {
    const cid = await makeCompany('party-delete');
    const cust = await party(cid, 'Delete Customer', 'customer');
    await pay(cid, cust, 'in', 5000, '2026-05-01'); // advance, no invoice
    const del = await api(`/parties/${cust}`, 'DELETE');
    const f = await fin(cid);
    const c = checks();
    c.eq('delete party with existing payment rejected', del.status, 409);
    c.eq('BS cash_and_bank still shows the 5000 received', f.balance_sheet.assets.cash_and_bank, 5000);
    c.done();
  });
});
