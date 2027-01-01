import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

// ---------------------------------------------------------------------------
// Accountant month-end check: one full month (Dec 2026) of day-to-day books
// for a regular GST company in Karnataka (29), closed in January — so every
// voucher is backdated to December, exactly how an accountant posts a month.
//
// Expected values below are CORRECT accounting, computed by hand in the
// comments. Where the software disagrees, the test is left FAILING on
// purpose so the bug is visible; do not "fix" the expected value to match
// wrong output.
//
// Scenario arithmetic (all GST 18%):
//   Opening: bank 2,00,000 | cash 30,000 | stock A 5x8,000=40,000
//            Kaveri (customer) Dr 10,000 | Nandi (supplier) Cr 20,000
//            => opening capital = 2,80,000 assets - 20,000 payable = 2,60,000
//   Purchases: intra A 10x8,000=80,000 (+CGST/SGST 7,200 ea)
//              inter B 20x2,000=40,000 (+IGST 7,200)
//              PO convert B 10x2,000=20,000 (+CGST/SGST 1,800 ea)
//              purchase return (DN to inter supplier) B 2x2,000=4,000 (IGST 720)
//              => net purchases 1,36,000; ITC CGST 9,000 SGST 9,000 IGST 6,480
//   Sales: estimate-convert 20,000 | sale-order-convert 15,000 (IGST)
//          challan-convert 10,000 | intra 12,000 | inter 30,000 (IGST)
//          B2C 3,000 | inter 10,000 (IGST)  => gross 1,00,000
//          less credit note 3,000, plus outward debit note 1,000
//          => net sales 98,000; output CGST 3,870 SGST 3,870 IGST 9,900
//   Expense ITC: rent 20,000+GST 3,600, electricity 3,000+GST 540
//          => ITC CGST 11,070 SGST 11,070 IGST 6,480
//          IGST shortfall 3,420 is covered by excess CGST credit
//          (CGST credit can pay IGST) => GSTR-3B payable 0,
//          ITC carry-forward CGST 3,780 + SGST 7,200 = 10,980.
//   Stock: A 5+10-2-1-3-1 = 8 (x8,000=64,000)
//          B 20-5-4-1+10+1(CN)-2(DN) = 19, less expired write-off 9
//          => 10 (x2,000=20,000); closing stock 84,000
//          COGS = 40,000 + 1,36,000 - 84,000 = 92,000; gross = 6,000
//   Expenses (base): rent 20,000 + salary 45,000 + electricity 3,000
//          + travel 2,000 + bank charges 590 + cheque-return 250 = 70,840
//          interest income 1,240 => net profit 6,000-70,840+1,240 = -63,600
//   Receivables: Kaveri 47,200 + MH customer 53,100 + walk-in 3,540 = 1,03,840
//   Payables: Nandi 88,000 + inter supplier 0 = 88,000
//   Bank statement closing 76,120; cash in hand 9,460 => cash+bank 85,580
//
// Known API gaps used as-is (no journal-voucher API exists, so salary/rent
// go through /expenses, contra through /cash-adjustments + bank import,
// other income through bank import). Convert endpoints are sent an explicit
// December date; if they ignore it and stamp "today", that is a bug.
// ---------------------------------------------------------------------------

const tmpDb = path.join(os.tmpdir(), `vyparcraft-acct-month-${Date.now()}.db`);
process.env.VYPARCRAFT_DB_PATH = tmpDb;

let server: Server;
let baseUrl = '';
const S: Record<string, any> = {};
const d = (day: number) => `2026-12-${String(day).padStart(2, '0')}`;

async function api<T = any>(p: string, method = 'GET', body?: unknown): Promise<{ status: number; data: T }> {
  const res = await fetch(baseUrl + p, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, data };
}

function must<T = any>(r: { status: number; data: T }, status: number, what: string): T {
  if (r.status !== status) throw new Error(`${what}: expected HTTP ${status}, got ${r.status}: ${JSON.stringify(r.data)}`);
  return r.data;
}

const line = (item: any, qty: number, rate: number) => ({
  item_id: item.id, item_name: item.name, hsn_sac: item.hsn_sac,
  qty, rate, discount_pct: 0, gst_rate: 18, cess_rate: 0,
});

async function invoice(no: string, docType: string, day: number, party: any, pos: string, items: unknown[], extra: Record<string, unknown> = {}) {
  return must(await api('/invoices', 'POST', {
    company_id: S.cid, invoice_no: no, doc_type: docType, invoice_date: d(day),
    party_id: party.id, place_of_supply: pos, status: 'posted', items, ...extra,
  }), 201, `invoice ${no}`);
}

async function estimate(no: string, kind: string, day: number, party: any, pos: string, items: unknown[]) {
  return must(await api('/estimates', 'POST', {
    company_id: S.cid, quote_no: no, doc_kind: kind, quote_date: d(day),
    party_id: party.id, place_of_supply: pos, items,
  }), 201, `estimate ${no}`);
}

async function convert(est: any, day: number) {
  // Accountant converts on a December date; the API must honour it.
  return must(await api(`/estimates/${est.id}/convert`, 'POST', {
    invoice_date: d(day), convert_date: d(day), date: d(day),
  }), 200, `convert ${est.quote_no}`);
}

async function pay(no: string, type: string, day: number, party: any, amount: number, mode: string, ref: string, invoiceId?: number) {
  return must(await api('/payments', 'POST', {
    company_id: S.cid, payment_no: no, payment_type: type, payment_date: d(day),
    party_id: party.id, invoice_id: invoiceId ?? null, mode, amount, reference_no: ref,
  }), 201, `payment ${no}`);
}

async function stockOf(itemId: number): Promise<number> {
  const items = must(await api(`/items?companyId=${S.cid}`), 200, 'items');
  return items.find((i: any) => i.id === itemId).stock_qty;
}

async function invoiceByNo(no: string) {
  const rows = must(await api(`/invoices?companyId=${S.cid}`), 200, 'invoices');
  return rows.find((i: any) => i.invoice_no === no);
}

before(async () => {
  const { startServer } = await import('./index.ts');
  server = startServer(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

  const company = must(await api('/companies', 'POST', {
    name: 'Month Books Traders', gstin: '29AABCE1234K1ZQ', state_code: '29',
    state_name: 'Karnataka', registration_type: 'regular', fy_start: '2026-04-01',
    address: 'MG Road, Bengaluru 560001',
  }), 201, 'company');
  S.cid = company.id;

  const party = async (body: Record<string, unknown>) =>
    must(await api('/parties', 'POST', { company_id: S.cid, ...body }), 201, `party ${body.name}`);
  S.supIntra = await party({ name: 'Nandi Wholesale Traders', type: 'supplier', gstin: '29AABCN5544K1Z4', gst_treatment: 'registered', state_code: '29', opening_balance: -20000 });
  S.supInter = await party({ name: 'Maa Enterprises', type: 'supplier', gstin: '27AABCT1111A1Z8', gst_treatment: 'registered', state_code: '27' });
  S.custIntra = await party({ name: 'Kaveri Retail Solutions', type: 'customer', gstin: '29AABCC2222F1Z5', gst_treatment: 'registered', state_code: '29', opening_balance: 10000 });
  S.custInter = await party({ name: 'E2E Buyer Pvt Ltd', type: 'customer', gstin: '27AABCE1234K1ZU', gst_treatment: 'registered', state_code: '27' });
  S.walkin = await party({ name: 'Walk-in Kirana', type: 'customer', gst_treatment: 'unregistered', state_code: '29' });

  const item = async (body: Record<string, unknown>) =>
    must(await api('/items', 'POST', { company_id: S.cid, unit: 'PCS', gst_rate: 18, cess_rate: 0, ...body }), 201, `item ${body.name}`);
  S.itemA = await item({ name: 'Thermal Printer', sku: 'TP-1', hsn_sac: '8443', sale_price: 10000, purchase_price: 8000, stock_qty: 5, min_stock: 1 });
  S.itemB = await item({ name: 'Barcode Scanner', sku: 'BS-1', hsn_sac: '8471', sale_price: 3000, purchase_price: 2000, stock_qty: 0, min_stock: 1 });

  S.bank = must(await api('/bank-accounts', 'POST', {
    company_id: S.cid, account_name: 'HDFC Current', bank_name: 'HDFC',
    account_no: '50200012345678', ifsc: 'HDFC0001234', opening_balance: 200000,
  }), 201, 'bank account');
  must(await api('/cash-adjustments', 'POST', {
    company_id: S.cid, adj_date: d(1), adj_type: 'add', amount: 30000, notes: 'Opening cash in hand',
  }), 201, 'opening cash');

  // --- Purchases -----------------------------------------------------------
  S.purIntra = await invoice('PUR-001', 'purchase', 2, S.supIntra, '29', [line(S.itemA, 10, 8000)]);
  S.purInter = await invoice('PUR-002', 'purchase', 3, S.supInter, '27', [line(S.itemB, 20, 2000)]);
  S.stockAfterPurchases = { a: await stockOf(S.itemA.id), b: await stockOf(S.itemB.id) };

  // Rent paid by bank on 5th: base 20,000 + GST 3,600 = 23,600 out of bank.
  must(await api('/expenses', 'POST', {
    company_id: S.cid, expense_date: d(5), category: 'Office Rent', vendor_name: 'City Properties',
    amount: 20000, gst_amount: 3600, payment_mode: 'bank', notes: 'December rent',
  }), 201, 'rent expense');

  // --- Estimate -> sale, sale order -> sale --------------------------------
  const est = await estimate('EST-001', 'estimate', 4, S.custIntra, '29', [line(S.itemA, 2, 10000)]);
  S.stockAfterEstimate = await stockOf(S.itemA.id);
  S.estConv = await convert(est, 4);
  S.estConvAgain = await api(`/estimates/${est.id}/convert`, 'POST', { invoice_date: d(4) });
  S.stockAfterEstConvert = await stockOf(S.itemA.id);

  const order = await estimate('SO-001', 'sale_order', 5, S.custInter, '27', [line(S.itemB, 5, 3000)]);
  S.stockAfterOrder = await stockOf(S.itemB.id);
  S.orderConv = await convert(order, 5);

  // --- Delivery challan: goods out on 6th, invoice on 8th ------------------
  const challan = await estimate('DC-001', 'delivery_challan', 6, S.custIntra, '29', [line(S.itemA, 1, 10000)]);
  S.stockAfterChallan = await stockOf(S.itemA.id);
  S.challanConv = await convert(challan, 8);
  S.stockAfterChallanConvert = await stockOf(S.itemA.id);

  // --- Direct sales ---------------------------------------------------------
  S.saleIntra = await invoice('INV-001', 'sale', 7, S.custIntra, '29', [line(S.itemB, 4, 3000)]);
  S.saleInter = await invoice('INV-002', 'sale', 9, S.custInter, '27', [line(S.itemA, 3, 10000)]);
  S.saleB2c = await invoice('INV-003', 'sale', 10, S.walkin, '29', [line(S.itemB, 1, 3000)]);

  // --- Purchase order -> purchase ------------------------------------------
  const po = await estimate('PO-001', 'purchase_order', 11, S.supIntra, '29', [line(S.itemB, 10, 2000)]);
  S.poConv = await convert(po, 11);

  // --- Returns: credit note (sale return) + debit notes ---------------------
  S.creditNote = await invoice('CN-001', 'credit_note', 12, S.custIntra, '29', [line(S.itemB, 1, 3000)],
    { orig_invoice_no: 'INV-001', orig_invoice_date: d(7), notes: 'Damaged scanner returned' });
  must(await api('/expenses', 'POST', {
    company_id: S.cid, expense_date: d(12), category: 'Electricity', vendor_name: 'BESCOM',
    amount: 3000, gst_amount: 540, payment_mode: 'cash',
  }), 201, 'electricity expense');
  // Outward debit note: freight charged extra to the customer.
  S.debitNoteOut = await invoice('DN-001', 'debit_note', 13, S.custIntra, '29',
    [{ item_name: 'Freight Charges', hsn_sac: '9965', qty: 1, rate: 1000, discount_pct: 0, gst_rate: 18, cess_rate: 0 }],
    { orig_invoice_no: 'INV-001', orig_invoice_date: d(7) });
  // Purchase return: debit note to the inter-state supplier.
  S.debitNotePur = await invoice('DN-002', 'debit_note', 14, S.supInter, '27', [line(S.itemB, 2, 2000)],
    { orig_invoice_no: 'PUR-002', orig_invoice_date: d(3), notes: 'Purchase return' });
  S.stockAfterReturns = { a: await stockOf(S.itemA.id), b: await stockOf(S.itemB.id) };

  // --- Advance, then sale it adjusts against --------------------------------
  S.advance = await pay('REC-ADV-1', 'in', 15, S.custInter, 10000, 'bank', 'UTRADV001');
  S.saleAdv = await invoice('INV-004', 'sale', 16, S.custInter, '27', [line(S.itemA, 1, 10000)]);
  await pay('REC-002', 'in', 16, S.custInter, 1800, 'bank', 'UTRMH002', S.saleAdv.id);

  // --- Partial receipt / payments -------------------------------------------
  const estInvoice = await invoiceByNo(S.estConv.invoice_no);
  await pay('REC-001', 'in', 17, S.custIntra, 10000, 'bank', 'UTRKAV003', estInvoice.id);
  S.estInvoiceAfterPartial = await invoiceByNo(S.estConv.invoice_no);
  S.overpayAttempt = await api('/payments', 'POST', {
    company_id: S.cid, payment_no: 'REC-OVER', payment_type: 'in', payment_date: d(17),
    party_id: S.custIntra.id, invoice_id: estInvoice.id, mode: 'bank', amount: 99999, reference_no: 'UTROVER99',
  });
  await pay('PAY-001', 'out', 18, S.supIntra, 50000, 'bank', 'UTRNAN004', S.purIntra.id);
  must(await api('/expenses', 'POST', {
    company_id: S.cid, expense_date: d(18), category: 'Travel', vendor_name: 'Cab',
    amount: 2000, gst_amount: 0, payment_mode: 'cash',
  }), 201, 'travel expense');
  // Inter supplier: 47,200 purchase - 4,720 debit note = 42,480 net payable.
  await pay('PAY-002', 'out', 19, S.supInter, 42480, 'bank', 'UTRMAA005', S.purInter.id);

  // --- Cheque received against INV-001, then bounced -------------------------
  S.chequePayment = await pay('REC-CHQ-1', 'in', 20, S.custIntra, 14160, 'cheque', 'CHQ000123', S.saleIntra.id);
  S.cheque = must(await api('/cheques', 'POST', {
    company_id: S.cid, cheque_no: '000123', cheque_type: 'received',
    party_name: S.custIntra.name, party_id: S.custIntra.id,
    invoice_id: S.saleIntra.id, payment_id: S.chequePayment.id,
    bank_name: 'HDFC', amount: 14160, due_date: d(20),
  }), 201, 'cheque');
  S.bounce = must(await api(`/cheques/${S.cheque.id}/status`, 'PATCH', {
    status: 'bounced', bounce_date: d(22), charges: 250,
  }), 200, 'cheque bounce');

  // --- Contra: cash deposited into bank --------------------------------------
  must(await api('/cash-adjustments', 'POST', {
    company_id: S.cid, adj_date: d(21), adj_type: 'reduce', amount: 15000,
    notes: 'Cash deposited to HDFC current account',
  }), 201, 'contra cash deposit');

  // --- Salary (paid 30th; statement line below) -------------------------------
  must(await api('/expenses', 'POST', {
    company_id: S.cid, expense_date: d(30), category: 'Staff Salary', vendor_name: 'Staff',
    amount: 45000, gst_amount: 0, payment_mode: 'bank', notes: 'December salary',
  }), 201, 'salary expense');

  // --- Batches, godown transfer (FEFO), expiry --------------------------------
  // Month-end batch position for B (19 pcs): 9 expire 20 Dec, 10 expire Mar.
  S.batchOld = must(await api('/batches', 'POST', {
    company_id: S.cid, item_id: S.itemB.id, batch_no: 'B-OLD', expiry_date: d(20), godown: 'Main Godown', qty: 9,
  }), 201, 'old batch');
  S.batchNew = must(await api('/batches', 'POST', {
    company_id: S.cid, item_id: S.itemB.id, batch_no: 'B-NEW', expiry_date: '2027-03-31', godown: 'Main Godown', qty: 10,
  }), 201, 'new batch');
  S.transfer = must(await api('/stock-transfers', 'POST', {
    company_id: S.cid, item_id: S.itemB.id, from_godown: 'Main Godown', to_godown: 'Branch Godown', qty: 4,
  }), 201, 'godown transfer');
  S.stockAfterTransfer = await stockOf(S.itemB.id);
  // 29th: only 10 of 19 scanners are sellable (9 expired on 20th).
  S.expiredSaleAttempt = await api('/invoices', 'POST', {
    company_id: S.cid, invoice_no: 'INV-EXP', doc_type: 'sale', invoice_date: d(29),
    party_id: S.walkin.id, place_of_supply: '29', status: 'posted', items: [line(S.itemB, 11, 3000)],
  });
  if (S.expiredSaleAttempt.status === 201) {
    // Undo the wrongly-allowed sale so later month-end totals stay readable;
    // the attempt itself is asserted below.
    await api(`/invoices/${S.expiredSaleAttempt.data.id}/cancel`, 'POST');
  }
  // Month-end write-off of the 9 expired scanners.
  must(await api(`/items/${S.itemB.id}/adjust-stock`, 'POST', { delta: -9, reason: 'Expired batch B-OLD write-off', date: d(31) }), 200, 'expiry write-off');

  // --- Bank reconciliation: December statement --------------------------------
  S.paymentsBeforeRecon = must(await api(`/payments?companyId=${S.cid}`), 200, 'payments before recon').length;
  S.kaveriLedgerBeforeRecon = must(await api(`/parties/${S.custIntra.id}/ledger`), 200, 'ledger before recon').closing_balance;
  const statement = [
    'Txn Date,Description,Debit,Credit,Balance',
    '05/12/2026,NEFT DR CITY PROPERTIES RENT DEC,23600.00,,176400.00',
    '15/12/2026,UPI CR E2E BUYER PVT LTD ADVANCE UTR UTRADV001,,10000.00,186400.00',
    '16/12/2026,UPI CR E2E BUYER PVT LTD UTR UTRMH002,,1800.00,188200.00',
    '17/12/2026,NEFT CR KAVERI RETAIL SOLUTIONS UTR UTRKAV003,,10000.00,198200.00',
    '18/12/2026,NEFT DR NANDI WHOLESALE TRADERS UTR UTRNAN004,50000.00,,148200.00',
    '19/12/2026,NEFT DR MAA ENTERPRISES UTR UTRMAA005,42480.00,,105720.00',
    '21/12/2026,CASH DEPOSIT SELF BRANCH,,15000.00,120720.00',
    '22/12/2026,CHEQUE RETURN CHARGES CHQ 000123,250.00,,120470.00',
    '28/12/2026,BANK CHARGES SMS ALERT,590.00,,119880.00',
    '29/12/2026,INTEREST CREDIT QTR,,1240.00,121120.00',
    '30/12/2026,SALARY DEC 2026 STAFF PAYMENT,45000.00,,76120.00',
  ].join('\n');
  S.bankParse = must(await api('/bank-import/parse', 'POST', {
    company_id: S.cid, bank_account_id: S.bank.id, bank_name: 'HDFC',
    file_name: 'hdfc-dec-2026.csv', data_base64: Buffer.from(statement).toString('base64'),
  }), 200, 'bank statement parse');
  S.bankPost = must(await api('/bank-import/post', 'POST', {
    company_id: S.cid, session_id: S.bankParse.session_id, bank_account_id: S.bank.id, rows: S.bankParse.rows,
  }), 200, 'bank statement post');

  // --- Month-end snapshots ------------------------------------------------------
  S.invoices = must(await api(`/invoices?companyId=${S.cid}`), 200, 'invoices');
  S.items = must(await api(`/items?companyId=${S.cid}`), 200, 'items');
  S.batches = must(await api(`/batches?companyId=${S.cid}`), 200, 'batches');
  S.expenses = must(await api(`/expenses?companyId=${S.cid}`), 200, 'expenses');
  S.payments = must(await api(`/payments?companyId=${S.cid}`), 200, 'payments');
  S.bankAccounts = must(await api(`/bank-accounts?companyId=${S.cid}`), 200, 'bank accounts');
  S.ledgerKaveri = must(await api(`/parties/${S.custIntra.id}/ledger`), 200, 'Kaveri ledger');
  S.ledgerMh = must(await api(`/parties/${S.custInter.id}/ledger`), 200, 'MH ledger');
  S.ledgerNandi = must(await api(`/parties/${S.supIntra.id}/ledger`), 200, 'Nandi ledger');
  S.ledgerMaa = must(await api(`/parties/${S.supInter.id}/ledger`), 200, 'Maa ledger');
  S.reports = must(await api(`/reports/financial?companyId=${S.cid}&asOf=${d(31)}&today=${d(31)}`), 200, 'financial reports');
  S.gst = must(await api(`/gst-returns?companyId=${S.cid}&period=2026-12`), 200, 'gst returns');
  S.gstr2b = must(await api('/gstr2b/reconcile', 'POST', {
    company_id: S.cid, period: '2026-12',
    portal_bills: [
      { invoice_no: 'PUR-001', supplier_gstin: '29AABCN5544K1Z4', taxable_value: 80000, tax: 14400 },
      // Supplier filed 7,000 tax against our book 7,200: mismatch to chase.
      { invoice_no: 'PUR-002', supplier_gstin: '27AABCT1111A1Z8', taxable_value: 40000, tax: 7000 },
      // In 2B but never entered in books.
      { invoice_no: 'PUR-999', supplier_gstin: '29AABCN5544K1Z4', taxable_value: 5000, tax: 900 },
      // PO-convert purchase is in books but missing from 2B (ITC at risk).
    ],
  }), 200, 'gstr2b reconcile');
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  const { db } = await import('./db.ts');
  db.close();
  for (const suffix of ['', '-shm', '-wal']) fs.rmSync(tmpDb + suffix, { force: true });
});

const inv = (no: string) => S.invoices.find((i: any) => i.invoice_no === no);

describe('Accountant month: December 2026 day-to-day books', () => {
  it('purchase intra/inter: CGST+SGST vs IGST, stock in', () => {
    assert.equal(S.purIntra.subtotal, 80000);
    assert.equal(S.purIntra.cgst_total, 7200);
    assert.equal(S.purIntra.sgst_total, 7200);
    assert.equal(S.purIntra.igst_total, 0);
    assert.equal(S.purIntra.grand_total, 94400);
    assert.equal(S.purInter.igst_total, 7200);
    assert.equal(S.purInter.cgst_total + S.purInter.sgst_total, 0);
    assert.equal(S.purInter.grand_total, 47200);
    assert.deepEqual(S.stockAfterPurchases, { a: 15, b: 20 });
  });

  it('estimate/sale-order convert on the December date, stock out once, no double convert', () => {
    assert.equal(S.stockAfterEstimate, 15, 'estimate alone must not move stock');
    const estInv = inv(S.estConv.invoice_no);
    assert.equal(estInv.doc_type, 'sale');
    assert.equal(estInv.invoice_date, d(4), 'converted invoice must carry the conversion date given (December), not system today');
    assert.equal(estInv.cgst_total, 1800);
    assert.equal(estInv.sgst_total, 1800);
    assert.equal(estInv.grand_total, 23600);
    assert.equal(S.stockAfterEstConvert, 13);
    assert.equal(S.estConvAgain.status, 400, 'second convert of same estimate must be rejected');

    assert.equal(S.stockAfterOrder, 20, 'sale order alone must not move stock');
    const orderInv = inv(S.orderConv.invoice_no);
    assert.equal(orderInv.invoice_date, d(5));
    assert.equal(orderInv.igst_total, 2700);
    assert.equal(orderInv.grand_total, 17700);
  });

  it('delivery challan: stock leaves on dispatch, receivable/GST only on invoice, no double stock-out', () => {
    assert.equal(S.stockAfterChallan, 12, 'challan dispatch must reduce stock (13 -> 12) before invoicing');
    const challanInv = inv(S.challanConv.invoice_no);
    assert.equal(challanInv.invoice_date, d(8));
    assert.equal(challanInv.grand_total, 11800);
    assert.equal(S.stockAfterChallanConvert, 12, 'converting challan to invoice must not reduce stock again');
  });

  it('sale intra/inter/B2C tax heads and totals', () => {
    assert.equal(S.saleIntra.cgst_total, 1080);
    assert.equal(S.saleIntra.sgst_total, 1080);
    assert.equal(S.saleIntra.grand_total, 14160);
    assert.equal(S.saleInter.igst_total, 5400);
    assert.equal(S.saleInter.grand_total, 35400);
    assert.equal(S.saleB2c.grand_total, 3540);
    assert.equal(S.saleAdv.igst_total, 1800);
  });

  it('credit note and debit notes: stock, direction and day book', () => {
    assert.equal(S.creditNote.grand_total, 3540);
    assert.equal(S.debitNoteOut.grand_total, 1180);
    assert.equal(S.debitNotePur.grand_total, 4720);
    assert.deepEqual(S.stockAfterReturns, { a: 9, b: 19 });
    const dayBook = S.reports.day_book as any[];
    const cn = dayBook.find((r) => r.ref === 'CN-001');
    assert.equal(cn.credit, 3540, 'credit note must appear as credit in day book');
    const dnOut = dayBook.find((r) => r.ref === 'DN-001');
    assert.equal(dnOut.debit, 1180, 'outward debit note must appear as debit in day book');
    const dnPur = dayBook.find((r) => r.ref === 'DN-002');
    assert.equal(dnPur.credit, 4720, 'purchase-return debit note must appear as credit in day book');
  });

  it('purchase order convert: purchase invoice in December, stock in', () => {
    const poInv = inv(S.poConv.invoice_no);
    assert.equal(poInv.doc_type, 'purchase');
    assert.equal(poInv.invoice_date, d(11), 'PO conversion must carry the December date given');
    assert.equal(poInv.cgst_total, 1800);
    assert.equal(poInv.grand_total, 23600);
  });

  it('advance + partial receipts/payments: balances, paid status, overpayment guard', () => {
    // Partial receipt leaves the estimate invoice open with 13,600 due.
    assert.equal(S.estInvoiceAfterPartial.status, 'posted');
    assert.equal(S.overpayAttempt.status, 400, 'receipt above outstanding must be rejected');
    // Advance 10,000 + receipt 1,800 fully settles INV-004 (11,800).
    assert.equal(inv('INV-004').status, 'paid', 'advance must be adjustable against the later invoice');
    // Inter supplier net of debit note is fully paid: 47,200 - 4,720 = 42,480.
    assert.equal(inv('PUR-002').status, 'paid', 'purchase net of purchase-return debit note must show paid');
    assert.equal(inv('PUR-001').status, 'posted', 'partially paid purchase stays open');
  });

  it('cheque bounce reverses the receipt: party owes again, invoice open', () => {
    assert.equal(S.bounce.status, 'bounced');
    assert.equal(inv('INV-001').status, 'posted', 'bounced cheque must reopen the invoice it had settled');
    const ageing = (S.reports.sale_aging as any[]).find((r) => r.invoice_no === 'INV-001');
    assert.equal(ageing?.amount, 14160, 'bounced cheque amount must be outstanding again');
  });

  it('expense/salary/contra: P&L expense base, cash in hand after deposit', () => {
    const cats = Object.fromEntries((S.reports.expense_categories as any[]).map((e) => [e.category, e.total_amount]));
    assert.equal(cats['Office Rent'], 20000, 'rent expense is base amount; GST is ITC, not expense');
    assert.equal(cats['Staff Salary'], 45000);
    // Cash: 30,000 opening - 3,540 electricity - 2,000 travel - 15,000 deposit.
    assert.equal(S.reports.balance_sheet.assets.cash_and_bank, 85580,
      'cash+bank = bank 76,120 + cash 9,460 (opening cash, cash expenses and contra must all count)');
  });

  it('stock return/expiry/godown: FEFO transfer, expired not sellable, write-off consistency', () => {
    assert.equal(S.stockAfterTransfer, 19, 'godown transfer must not change total stock');
    const branch = (S.batches as any[]).filter((b) => b.godown === 'Branch Godown');
    assert.equal(branch.reduce((s, b) => s + b.qty, 0), 4);
    assert.ok(branch.every((b) => b.batch_no === 'B-OLD'), 'FEFO: earliest-expiry batch moves first');
    assert.equal(S.expiredSaleAttempt.status, 400,
      'selling 11 when 9 of 19 are expired (only 10 sellable) must be blocked');
    const itemB = S.items.find((i: any) => i.id === S.itemB.id);
    assert.equal(itemB.stock_qty, 10, 'after expiry write-off');
    const batchTotal = (S.batches as any[]).reduce((s, b) => s + b.qty, 0);
    assert.equal(batchTotal, 10, 'batch quantities must agree with item stock after write-off');
    const itemA = S.items.find((i: any) => i.id === S.itemA.id);
    assert.equal(itemA.stock_qty, 8);
  });

  it('party ledger: opening first, closing balances', () => {
    assert.equal(S.ledgerKaveri.ledger[0].ref, 'OPENING', 'opening balance must be the first ledger line');
    assert.equal(S.ledgerKaveri.ledger[0].balance, 10000);
    assert.equal(S.ledgerKaveri.closing_balance, 47200);
    assert.equal(S.ledgerMh.closing_balance, 53100);
    assert.equal(S.ledgerNandi.closing_balance, -88000);
    assert.equal(S.ledgerMaa.closing_balance, 0);
  });

  it('outstanding ageing at month-end and receivables/payables incl. opening balances', () => {
    const ageing = Object.fromEntries((S.reports.sale_aging as any[]).map((r) => [r.invoice_no, r]));
    const expected: Record<string, number> = {
      [S.estConv.invoice_no]: 13600,
      [S.orderConv.invoice_no]: 17700,
      [S.challanConv.invoice_no]: 11800,
      'INV-001': 14160,
      'INV-002': 35400,
      'INV-003': 3540,
    };
    for (const [no, amount] of Object.entries(expected)) {
      assert.equal(ageing[no]?.amount, amount, `ageing outstanding for ${no}`);
      assert.equal(ageing[no]?.bucket, '0-30 Days', `ageing bucket for ${no} as of 31 Dec`);
    }
    assert.equal(ageing['INV-004'], undefined, 'advance-settled invoice must not age');
    assert.equal(S.reports.balance_sheet.assets.receivables, 103840,
      'receivables incl. opening Dr 10,000, net of CN, plus outward DN, bounce restored');
    assert.equal(S.reports.balance_sheet.liabilities.payables, 88000,
      'payables incl. opening Cr 20,000, net of purchase-return DN');
  });

  it('bank recon: statement lines already in books match, only charges/interest post, balance ties', () => {
    const rows = S.bankParse.rows as any[];
    const byNarration = (frag: string) => rows.find((r) => r.narration.toUpperCase().includes(frag));
    for (const frag of ['RENT', 'UTRADV001', 'UTRMH002', 'UTRKAV003', 'UTRNAN004', 'UTRMAA005', 'CASH DEPOSIT', 'SALARY']) {
      const row = byNarration(frag);
      assert.ok(row, `statement row ${frag}`);
      assert.ok(row.already_in_books, `${frag} is already in books and must be matched, not re-posted`);
      assert.equal(row.selected, false, `${frag} must not be selected for posting again`);
    }
    for (const frag of ['CHEQUE RETURN', 'BANK CHARGES', 'INTEREST']) {
      assert.equal(byNarration(frag)?.selected, true, `${frag} is new and must post`);
    }
    assert.equal(S.bankPost.bank_balance_after, 76120, 'book bank balance must equal statement closing');
    assert.equal(S.bankPost.balance_difference, 0);
    assert.equal(S.payments.length, S.paymentsBeforeRecon, 'recon must not duplicate payments');
    assert.ok(!(S.expenses as any[]).some((e) => e.amount === 23600),
      'rent (20,000 + 3,600 GST) must not be duplicated as a 23,600 expense');
    assert.equal(S.ledgerKaveri.closing_balance, S.kaveriLedgerBeforeRecon,
      'recon must not change party ledgers for matched lines');
    const bank = (S.bankAccounts as any[]).find((b) => b.id === S.bank.id);
    assert.equal(bank.current_balance, 76120);
  });

  it('month-end P&L, balance sheet and trial balance', () => {
    const pnl = S.reports.pnl;
    assert.equal(pnl.sales_revenue, 98000, 'sales net of CN, plus outward DN');
    assert.equal(pnl.purchase_cost, 136000, 'purchases net of purchase return only (not outward DN)');
    assert.equal(pnl.gross_profit, 6000, 'gross after opening/closing stock adjustment (COGS 92,000)');
    assert.equal(pnl.operating_expenses, 70840);
    assert.equal(pnl.net_profit, -63600, 'net incl. interest income 1,240');
    const bs = S.reports.balance_sheet;
    assert.equal(bs.assets.closing_stock, 84000);
    assert.equal(bs.assets.total, 284400, 'assets incl. ITC carry-forward 10,980');
    assert.equal(bs.liabilities.opening_capital, 260000, 'opening capital from opening balances');
    assert.equal(bs.liabilities.net_gst_payable, 0);
    assert.equal(bs.balanced, true, `balance sheet must balance (difference ${bs.difference})`);
    assert.equal(S.reports.trial_balance_summary.balanced, true,
      `trial balance must balance (difference ${S.reports.trial_balance_summary.difference})`);
  });

  it('GSTR-1 December: B2B/B2C/CDNR, debit note, advance table, HSN', () => {
    const g1 = S.gst.gstr1;
    assert.equal(g1.b2b_taxable, 97000);
    assert.equal(g1.b2b_count, 6);
    assert.equal(g1.b2c_taxable, 3000);
    // CDNR net effect: credit note -3,000 + outward debit note +1,000.
    // The purchase-return debit note (DN-002) is not an outward supply.
    assert.equal(g1.cdnr_taxable, -2000);
    const dnRow = (g1.transactions as any[]).find((t) => t.invoice_no === 'DN-001');
    assert.ok(dnRow, 'outward debit note must appear in GSTR-1 (CDNR table)');
    assert.equal(g1.advance_received, 10000, 'advance received in December (Table 11A)');
    assert.equal(g1.advance_adjusted, 10000, 'advance adjusted against INV-004 (Table 11B)');
    const hsnTaxable = (g1.hsn_summary as any[]).reduce((s, h) => s + h.taxable_value, 0);
    assert.equal(hsnTaxable, 98000, 'HSN summary must tie to net outward taxable');
  });

  it('GSTR-3B December: outward net of CN plus DN, ITC incl. expenses and purchase return, cross set-off', () => {
    const g3 = S.gst.gstr3b;
    assert.equal(g3.outward_taxable, 98000);
    assert.equal(g3.outward_cgst, 3870);
    assert.equal(g3.outward_sgst, 3870);
    assert.equal(g3.outward_igst, 9900);
    assert.equal(g3.itc_cgst, 11070, 'ITC incl. rent/electricity expense GST');
    assert.equal(g3.itc_sgst, 11070);
    assert.equal(g3.itc_igst, 6480, 'ITC net of purchase-return reversal 720');
    assert.equal(g3.net_igst_payable, 0, 'IGST shortfall covered by excess CGST credit');
    assert.equal(g3.total_net_payable, 0);
  });

  it('GSTR-2B reconcile: matched, mismatch, missing in books, missing in 2B', () => {
    assert.deepEqual(S.gstr2b.summary, {
      matched: 1, mismatch: 1, missing_in_books: 1, missing_in_2b: 1,
    });
    const missing2b = (S.gstr2b.rows as any[]).find((r) => r.status === 'missing_in_2b');
    assert.equal(missing2b.invoice_no, S.poConv.invoice_no, 'PO-convert purchase missing from 2B must be flagged');
  });
});
