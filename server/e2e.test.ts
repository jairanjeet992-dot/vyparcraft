import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import zlib from 'node:zlib';

const tmpDb = path.join(os.tmpdir(), `vyparcraft-e2e-${Date.now()}.db`);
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
  const created = await fetch(baseUrl + '/companies', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'E2E Test Company', gstin: '29AABCE1234K1ZQ', state_code: '29', state_name: 'Karnataka', registration_type: 'regular', fy_start: '2026-04-01', address: '100 Test Road, Bengaluru 560001', phone: '9000000001' }),
  });
  if (!created.ok) throw new Error('e2e company create failed: ' + created.status);
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  const { db } = await import('./db.ts');
  db.close();
  for (const suffix of ['', '-shm', '-wal']) {
    fs.rmSync(tmpDb + suffix, { force: true });
  }
});

async function apiJson<T>(p: string, method = 'GET', body?: unknown): Promise<{ status: number; data: T }> {
  const res = await fetch(baseUrl + p, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

describe('VyparCraft Full Feature E2E Suite', () => {
  it('runs core billing, banking, inventory, OCR, reports, GST, lock, and CA workflows end-to-end', async () => {
    const health = await apiJson<{ ok: boolean; app: string }>('/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.app, 'VyparCraft');

    const companies = await apiJson<Array<{ id: number }>>('/companies');
    const cid = companies.data[0].id;

    // 1. Party + Item + Negative Qty guard
    const partyRes = await apiJson<{ id: number }>('/parties', 'POST', {
      company_id: cid,
      name: 'E2E Buyer Pvt Ltd',
      type: 'customer',
      gstin: '27AABCE1234K1ZU',
      gst_treatment: 'registered',
      state_code: '27',
      state_name: 'Maharashtra',
      phone: '9999900000',
      address: 'Andheri West, Mumbai 400053',
    });
    assert.equal(partyRes.status, 201);

    const itemRes = await apiJson<{ id: number }>('/items', 'POST', {
      company_id: cid,
      name: 'POS Counter Kit',
      sku: 'E2E-POS',
      hsn_sac: '8471',
      unit: 'PCS',
      sale_price: 60000,
      purchase_price: 45000,
      gst_rate: 18,
      cess_rate: 0,
      stock_qty: 10,
      min_stock: 2,
    });
    assert.equal(itemRes.status, 201);

    const badInv = await apiJson<{ error: string }>('/invoices', 'POST', {
      company_id: cid,
      invoice_no: 'BAD-1',
      doc_type: 'sale',
      invoice_date: '2026-12-14',
      party_id: partyRes.data.id,
      place_of_supply: '27',
      status: 'posted',
      notes: '',
      items: [{ item_id: itemRes.data.id, item_name: 'POS Counter Kit', hsn_sac: '8471', qty: -1, rate: 100, discount_pct: 0, gst_rate: 18, cess_rate: 0 }],
    });
    assert.equal(badInv.status, 400);

    // 2. Inter-state Sale Invoice >= 50k -> fake IRN/EWB endpoints removed, einvoice_enabled OFF blocks export
    const inv = await apiJson<{ id: number; igst_total: number; grand_total: number }>('/invoices', 'POST', {
      company_id: cid,
      invoice_no: 'E2E-INV-001',
      doc_type: 'sale',
      invoice_date: '2026-12-14',
      party_id: partyRes.data.id,
      place_of_supply: '27',
      status: 'posted',
      notes: 'E2E sale',
      items: [{ item_id: itemRes.data.id, item_name: 'POS Counter Kit', hsn_sac: '8471', qty: 1, rate: 60000, discount_pct: 10, gst_rate: 18, cess_rate: 0 }],
    });
    assert.equal(inv.status, 201);
    assert.equal(inv.data.igst_total, 9720);
    // Fake deterministic endpoints must be gone
    const fakeIrn = await fetch(`${baseUrl}/invoices/${inv.data.id}/einvoice`, { method: 'POST' });
    assert.equal(fakeIrn.status, 404);
    const fakeEwb = await fetch(`${baseUrl}/invoices/${inv.data.id}/ewaybill`, { method: 'POST' });
    assert.equal(fakeEwb.status, 404);
    // E-Invoice OFF blocks JSON export
    const blockedJson = await apiJson<{ error: string }>(`/invoices/${inv.data.id}/einvoice-json`);
    assert.equal(blockedJson.status, 403);
    // Enable E-Invoice on company -> JSON export succeeds with official IRP schema
    const updComp = await apiJson<{ einvoice_enabled: number }>(`/companies/${cid}`, 'PUT', { einvoice_enabled: true, einvoice_mode: 'json_export' });
    assert.equal(updComp.status, 200);
    assert.equal(updComp.data.einvoice_enabled, 1);
    const expJson = await apiJson<{ filename: string; einvoice_json: Record<string, unknown> }>(`/invoices/${inv.data.id}/einvoice-json`);
    assert.equal(expJson.status, 200);
    assert.ok(expJson.data.einvoice_json.TranDtls);
    assert.ok(expJson.data.einvoice_json.DocDtls);
    assert.ok(expJson.data.einvoice_json.SellerDtls);
    assert.ok(expJson.data.einvoice_json.BuyerDtls);
    assert.ok(Array.isArray(expJson.data.einvoice_json.ItemList));
    assert.ok(expJson.data.einvoice_json.ValDtls);
    // Manual IRN saves & locks invoice
    const manualIrn = await apiJson<{ irn: string; ack_no: string }>(`/invoices/${inv.data.id}/einvoice-manual`, 'POST', {
      irn: 'a'.repeat(64),
      ack_no: '112410099123456',
      ack_date: '2026-12-14',
      signed_qr: 'SIGNED-QR-JWT-SAMPLE',
    });
    assert.equal(manualIrn.status, 200);
    assert.equal(manualIrn.data.ack_no, '112410099123456');
    const lockCheck = await apiJson<{ error: string }>(`/invoices/${inv.data.id}/status`, 'PATCH', { status: 'cancelled' });
    assert.equal(lockCheck.status, 409);
    const overwriteCheck = await apiJson<{ error: string }>(`/invoices/${inv.data.id}/einvoice-manual`, 'POST', {
      irn: 'b'.repeat(64),
      ack_no: '999999',
    });
    assert.equal(overwriteCheck.status, 409);
    // Manual E-Way Bill entry
    const ewb = await apiJson<{ eway_bill_no: string; eway_valid_until: string }>(`/invoices/${inv.data.id}/ewaybill-manual`, 'POST', {
      eway_bill_no: '181234567890',
      eway_valid_until: '2026-12-16T23:59',
    });
    assert.equal(ewb.status, 200);
    assert.equal(ewb.data.eway_bill_no, '181234567890');
    assert.equal(ewb.data.eway_valid_until, '2026-12-16T23:59');

    // 3. Estimate -> Convert
    const est = await apiJson<{ id: number }>('/estimates', 'POST', {
      company_id: cid,
      quote_no: 'EST-E2E-1',
      doc_kind: 'estimate',
      quote_date: '2026-12-14',
      valid_until: '',
      party_id: partyRes.data.id,
      place_of_supply: '27',
      notes: '',
      items: [{ item_id: itemRes.data.id, item_name: 'POS Counter Kit', hsn_sac: '8471', qty: 1, rate: 1000, discount_pct: 0, gst_rate: 18, cess_rate: 0 }],
    });
    assert.equal(est.status, 201);
    const conv = await apiJson<{ invoice_id: number }>(`/estimates/${est.data.id}/convert`, 'POST');
    assert.equal(conv.status, 200);

    // 4. Banking, Cheques, Loans, Batch, Transfer, Manufacturing
    const bank = await apiJson<{ id: number }>('/bank-accounts', 'POST', {
      company_id: cid, account_name: 'HDFC Main', bank_name: 'HDFC', account_no: '1234', ifsc: 'HDFC0001', opening_balance: 50000,
    });
    assert.equal(bank.status, 201);
    assert.equal((await apiJson('/cheques', 'POST', { company_id: cid, cheque_no: 'CHQ-1', cheque_type: 'received', party_name: 'E2E Buyer', amount: 5000, due_date: '2026-12-20' })).status, 201);
    assert.equal((await apiJson('/loans', 'POST', { company_id: cid, lender_name: 'SIDBI', principal: 100000, interest_rate: 9.5, emi_amount: 4500 })).status, 201);
    assert.equal((await apiJson('/batches', 'POST', { company_id: cid, item_id: itemRes.data.id, batch_no: 'B-1', serial_no: 'S-1', expiry_date: '2027-12-31', godown: 'Main', qty: 5 })).status, 201);
    assert.equal((await apiJson('/stock-transfers', 'POST', { company_id: cid, item_id: itemRes.data.id, from_godown: 'Main', to_godown: 'Branch', qty: 2 })).status, 201);
    const rawItem = await apiJson<{ id: number }>('/items', 'POST', { company_id: cid, name: 'Raw Material', sku: 'E2E-RAW', hsn_sac: '8471', unit: 'PCS', sale_price: 1000, purchase_price: 500, gst_rate: 18, cess_rate: 0, stock_qty: 10, min_stock: 1 });
    assert.equal(rawItem.status, 201);
    assert.equal((await apiJson('/manufacturing', 'POST', { company_id: cid, finished_item_id: itemRes.data.id, finished_qty: 1, raw_item_id: rawItem.data.id, raw_qty: 1 })).status, 201);

    // 5. PDF OCR Parse
    const pdfStream = 'BT\n(TAX INVOICE) Tj\n(GSTIN: 27AABCE1234K1ZU) Tj\n(Invoice No: E2E-PDF-7) Tj\n(Grand Total: 2360.00) Tj\nET';
    const comp = zlib.deflateSync(Buffer.from(pdfStream, 'latin1'));
    const pdf = Buffer.concat([Buffer.from(`%PDF-1.4\n<< /Length ${comp.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'), comp, Buffer.from('\nendstream\n%%EOF', 'latin1')]);
    const ocr = await apiJson<{ engine: string; invoice_no: string }>('/ocr/parse-file', 'POST', {
      filename: 'e2e.pdf', mime_type: 'application/pdf', base64: pdf.toString('base64'),
    });
    assert.equal(ocr.status, 200);
    assert.equal(ocr.data.engine, 'pdf-stream');
    assert.equal(ocr.data.invoice_no, 'E2E-PDF-7');

    // 6. Financial Reports (Balance Sheet & Trial Balance report their real
    // difference/balanced flag — no plug figure forces them to tally)
    const fin = await apiJson<{
      balance_sheet: { assets: { total: number }; liabilities: { total: number; opening_capital: number }; difference: number; balanced: boolean };
      trial_balance: Array<{ debit: number; credit: number }>;
      trial_balance_summary: { total_debit: number; total_credit: number; difference: number; balanced: boolean };
      party_wise_pnl: unknown[];
      item_wise_pnl: unknown[];
      discount_summary: unknown[];
      monthly_series: unknown[];
      hsn_summary: unknown[];
      tax_rate_summary: unknown[];
    }>(`/reports/financial?companyId=${cid}`);
    assert.equal(fin.status, 200);
    const bsDiff = Math.round((fin.data.balance_sheet.assets.total - fin.data.balance_sheet.liabilities.total) * 100) / 100;
    assert.equal(fin.data.balance_sheet.difference, bsDiff);
    assert.equal(fin.data.balance_sheet.balanced, Math.abs(bsDiff) <= 0.01);
    assert.equal(fin.data.balance_sheet.liabilities.opening_capital, 505000, 'opening capital = opening bank 50000 + opening stock 455000, not a plug');
    const tbDeb = Math.round(fin.data.trial_balance.reduce((s, r) => s + r.debit, 0) * 100) / 100;
    const tbCred = Math.round(fin.data.trial_balance.reduce((s, r) => s + r.credit, 0) * 100) / 100;
    assert.equal(fin.data.trial_balance_summary.total_debit, tbDeb);
    assert.equal(fin.data.trial_balance_summary.total_credit, tbCred);
    assert.equal(fin.data.trial_balance_summary.difference, Math.round((tbDeb - tbCred) * 100) / 100);
    assert.equal(fin.data.trial_balance_summary.balanced, Math.abs(tbDeb - tbCred) <= 0.01);
    assert.ok(fin.data.party_wise_pnl.length >= 1);
    assert.ok(fin.data.item_wise_pnl.length >= 1);
    assert.ok(fin.data.discount_summary.length >= 1);
    assert.ok(fin.data.monthly_series.length >= 1);
    assert.ok(fin.data.hsn_summary.length >= 1);
    assert.ok(fin.data.tax_rate_summary.length >= 1);

    // 6b. 1-Click Sale -> Credit Note Return & GSTR-9 Annual Summary
    const ret = await apiJson<{ doc_type: string; invoice_no: string; orig_invoice_no?: string; orig_invoice_date?: string }>(`/invoices/${inv.data.id}/convert-return`, 'POST');
    assert.equal(ret.status, 201);
    assert.equal(ret.data.doc_type, 'credit_note');
    assert.ok(ret.data.invoice_no.startsWith('CN-'));
    assert.equal(ret.data.orig_invoice_no, 'E2E-INV-001');
    assert.equal(ret.data.orig_invoice_date, '2026-12-14');

    const manualCn = await apiJson<{ id: number; orig_invoice_no: string; meta_json: string }>('/invoices', 'POST', {
      company_id: cid,
      invoice_no: 'CN-MANUAL-001',
      doc_type: 'credit_note',
      invoice_date: '2026-12-15',
      party_id: partyRes.data.id,
      place_of_supply: '27',
      status: 'posted',
      notes: 'Manual CN',
      orig_invoice_no: 'E2E-INV-001',
      orig_invoice_date: '2026-12-14',
      meta_json: JSON.stringify({ po_no: 'PO-99', reverse_charge: false }),
      items: [{ item_id: itemRes.data.id, item_name: 'POS Counter Kit', hsn_sac: '8471', qty: 1, rate: 1000, discount_pct: 0, gst_rate: 18, cess_rate: 0 }],
    });
    assert.equal(manualCn.status, 201);
    assert.equal(manualCn.data.orig_invoice_no, 'E2E-INV-001');

    const gstRet = await apiJson<{ gstr1: { errors?: { total: number }; transactions?: unknown[] }; gstr9?: { invoice_count: number; credit_note_count: number } }>(`/gst-returns?companyId=${cid}&period=2026-12`);
    assert.equal(gstRet.status, 200);
    assert.ok((gstRet.data.gstr9?.invoice_count ?? 0) >= 1);
    assert.ok((gstRet.data.gstr9?.credit_note_count ?? 0) >= 2);
    assert.ok(Array.isArray(gstRet.data.gstr1.transactions));
    assert.ok(typeof gstRet.data.gstr1.errors?.total === 'number');

    // 6c. Purchase Order -> Purchase Invoice, Delivery Challan, Fixed Assets & Other Income
    const po = await apiJson<{ id: number }>('/estimates', 'POST', {
      company_id: cid, quote_no: 'PO-E2E-1', doc_kind: 'purchase_order', quote_date: '2026-12-14',
      party_id: partyRes.data.id, place_of_supply: '27',
      items: [{ item_id: itemRes.data.id, item_name: 'POS Counter Kit', hsn_sac: '8471', qty: 1, rate: 500, discount_pct: 0, gst_rate: 18, cess_rate: 0 }],
    });
    assert.equal(po.status, 201);
    const poConv = await apiJson<{ invoice_no: string }>(`/estimates/${po.data.id}/convert`, 'POST');
    assert.equal(poConv.status, 200);
    assert.ok(poConv.data.invoice_no.startsWith('PINV-'));
    const fa = await apiJson<{ id: number }>('/fixed-assets', 'POST', {
      company_id: cid, asset_name: 'Thermal Printer', category: 'Computers & IT', purchase_cost: 12000, depreciation_pct: 40,
    });
    assert.equal(fa.status, 201);
    const oi = await apiJson<{ id: number }>('/other-incomes', 'POST', {
      company_id: cid, category: 'Interest Received', amount: 1500, payment_mode: 'bank',
    });
    assert.equal(oi.status, 201);

    // 7. CA Suite (Bank push, Bulk import, Scrutiny, Tax Assistant)
    const bp = await apiJson<{ entries: Array<{ suggested_category: string }> }>('/ca/bank-parse', 'POST', {
      csv: 'Date,Description,Debit,Credit\n2026-12-14,NEFT Office Rent,12000,0',
    });
    assert.equal(bp.data.entries[0].suggested_category, 'Office Rent');
    const push = await apiJson<{ pushed: number }>('/ca/bank-push', 'POST', {
      company_id: cid, bank_account_id: bank.data.id, entries: bp.data.entries,
    });
    assert.equal(push.data.pushed, 1);

    const ast = await apiJson<{ answer: string }>('/ca/tax-assistant', 'POST', {
      company_id: cid, period: '2026-12', question: 'What is my net GSTR-3B payable?',
    });
    assert.ok(ast.data.answer.includes('GSTR-3B'));

    // 8. Cash Adjustments, TaxOne Ledger Rules, Service Reminders, Loyalty & TDS/TCS reports
    const cashAdj = await apiJson<{ id: number; amount: number }>('/cash-adjustments', 'POST', {
      company_id: cid, adj_type: 'add', amount: 5000, notes: 'Petty cash topup', adj_date: '2026-12-14',
    });
    assert.equal(cashAdj.status, 201);
    const cashList = await apiJson<Array<{ id: number; amount: number }>>(`/cash-adjustments?companyId=${cid}`);
    assert.equal(cashList.status, 200);
    assert.ok(cashList.data.some((c) => c.id === cashAdj.data.id && c.amount === 5000));

    const rule = await apiJson<{ id: number }>('/ledger-rules', 'POST', {
      company_id: cid, keyword: 'AWS CLOUD', target_category: 'Cloud Hosting', target_type: 'expense',
    });
    assert.equal(rule.status, 201);
    const parsedBank = await apiJson<{ entries: Array<{ suggested_category: string; target_type: string }> }>('/ca/bank-parse', 'POST', {
      company_id: cid,
      csv: 'Date,Description,Debit,Credit\n2026-12-14,NEFT AWS CLOUD INDIA,4500,0',
    });
    assert.equal(parsedBank.status, 200);
    assert.equal(parsedBank.data.entries[0].suggested_category, 'Cloud Hosting');
    assert.equal(parsedBank.data.entries[0].target_type, 'expense');
    const delRule = await apiJson<{ ok: boolean }>(`/ledger-rules/${rule.data.id}`, 'DELETE');
    assert.equal(delRule.status, 200);

    const rem = await apiJson<{ id: number; status: string }>('/service-reminders', 'POST', {
      company_id: cid, party_id: partyRes.data.id, item_name: 'Annual AMC', due_date: '2027-01-15', notes: 'Check filters',
    });
    assert.equal(rem.status, 201);
    const remPatch = await apiJson<{ ok: boolean }>(`/service-reminders/${rem.data.id}/status`, 'PATCH', { status: 'sent' });
    assert.equal(remPatch.status, 200);
    const remList = await apiJson<Array<{ id: number; status: string }>>(`/service-reminders?companyId=${cid}`);
    assert.ok(remList.data.some((r) => r.id === rem.data.id && r.status === 'sent'));

    const loyEarn = await apiJson<{ id: number }>('/loyalty', 'POST', {
      company_id: cid, party_id: partyRes.data.id, points_delta: 120, reason: 'Welcome bonus',
    });
    assert.equal(loyEarn.status, 201);
    const loyGet = await apiJson<{ txns: Array<{ id: number; points_delta: number }> }>(`/loyalty?companyId=${cid}`);
    assert.equal(loyGet.status, 200);
    assert.ok(loyGet.data.txns.some((t) => t.id === loyEarn.data.id && t.points_delta === 120));

    const finRep = await apiJson<{ tds_report: unknown[]; tcs_report: unknown[] }>(`/reports/financial?companyId=${cid}`);
    assert.equal(finRep.status, 200);
    assert.ok(Array.isArray(finRep.data.tds_report));
    assert.ok(Array.isArray(finRep.data.tcs_report));

    // 8b. Recurring Invoices & Bulk Item Update
    const rec = await apiJson<{ id: number }>('/recurring', 'POST', {
      company_id: cid, title: 'Monthly Support', party_id: partyRes.data.id, item_id: itemRes.data.id, qty: 1, frequency: 'monthly', next_run_date: '2026-12-15',
    });
    assert.equal(rec.status, 201);
    const recGen = await apiJson<{ invoice: { id: number }; next_run_date: string }>(`/recurring/${rec.data.id}/generate`, 'POST');
    assert.equal(recGen.status, 201);
    assert.equal(recGen.data.next_run_date, '2027-01-15');
    const bulkUpd = await apiJson<{ updated: number }>('/items/bulk-update', 'POST', {
      company_id: cid,
      updates: [{ id: itemRes.data.id, sale_price: 62000, purchase_price: 46000, gst_rate: 18, min_stock: 3 }],
    });
    assert.equal(bulkUpd.status, 200);
    assert.equal(bulkUpd.data.updated, 1);

    // 8c. Additional Charges & Cancel Invoice
    const addInv = await apiJson<{ id: number; grand_total: number; additional_charges: number }>('/invoices', 'POST', {
      company_id: cid,
      invoice_no: 'ADD-CHG-001',
      doc_type: 'sale',
      invoice_date: '2026-12-15',
      party_id: partyRes.data.id,
      place_of_supply: '29',
      status: 'posted',
      additional_charges: 250,
      items: [{ item_id: itemRes.data.id, item_name: 'POS Counter Kit', hsn_sac: '8471', qty: 1, rate: 1000, discount_pct: 0, gst_rate: 18, cess_rate: 0 }],
    });
    assert.equal(addInv.status, 201);
    assert.equal(addInv.data.additional_charges, 250);
    assert.equal(addInv.data.grand_total, 1430);
    const cancelRes = await apiJson<{ ok: boolean }>(`/invoices/${addInv.data.id}/cancel`, 'POST');
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.data.ok, true);

    // 9. Close-Book Lock enforcement
    await apiJson(`/companies/${cid}`, 'PUT', {
      name: 'Locked Co', gstin: '29AABCE1234F1Z1', state_code: '29', state_name: 'Karnataka',
      tax_regime: 'regular', books_locked_until: '2026-12-31', address: '',
    });
    const lockedRes = await apiJson<{ error: string }>('/expenses', 'POST', {
      company_id: cid, category: 'Travel', vendor_name: 'Cab', amount: 500, gst_amount: 0, payment_mode: 'cash', expense_date: '2026-12-14',
    });
    assert.equal(lockedRes.status, 403);

    // 10. Advanced GST Recon E2E (3-way mode, session save/reopen, vendor email import)
    const reconRes = await apiJson<{ summary: { matched: number; minor_diff: number; tax_head_mismatch: number; only_in_one_source: number; cf_total: number } }>(
      '/gst-recon/run',
      'POST',
      {
        company_id: cid,
        mode: '2A_vs_2B_vs_PR',
        period_from: '2026-12',
        period_to: '2026-12',
        ignore_amount_diff: true,
        tolerance: 10,
        strip_fy_suffix: true,
        gstr2a_docs: [
          { source: 'gstr2a', supplier_gstin: '29AABCN5544K1Z4', supplier_name: 'Acme', invoice_no: 'INV/2026-27/001', invoice_date: '2026-12-05', taxable_value: 1000, cgst: 90, sgst: 90 },
          { source: 'gstr2a', supplier_gstin: '29AABCN5544K1Z4', supplier_name: 'Acme', invoice_no: 'ONLY-2A', invoice_date: '2026-12-07', taxable_value: 500, igst: 90 },
        ],
        gstr2b_docs: [
          { source: 'gstr2b', supplier_gstin: '29AABCN5544K1Z4', supplier_name: 'Acme', invoice_no: 'INV/2026-27/001', invoice_date: '2026-12-05', taxable_value: 1000, cgst: 90, sgst: 90 },
        ],
        book_docs: [
          { source: 'books', supplier_gstin: '29AABCN5544K1Z4', supplier_name: 'Acme', invoice_no: 'inv-1', invoice_date: '2026-12-05', taxable_value: 1000, cgst: 90, sgst: 90 },
        ],
      },
    );
    assert.equal(reconRes.status, 200);
    assert.equal(reconRes.data.summary.matched, 1);
    assert.equal(reconRes.data.summary.only_in_one_source, 1);

    const tplRes = await fetch(`${baseUrl}/gst-recon/vendor-emails/template.xlsx`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vendors: [{ supplier_gstin: '29AABCN5544K1Z4', supplier_name: 'Acme' }] }),
    });
    assert.equal(tplRes.status, 200);
    const tplBytes = new Uint8Array(await tplRes.arrayBuffer());
    assert.equal(tplBytes[0], 0x50);

    const impRes = await apiJson<{ ok: boolean; imported: number; skipped: number; vendor_emails: Record<string, string> }>(
      '/gst-recon/vendor-emails/import',
      'POST',
      {
        company_id: cid,
        entries: [
          { supplier_gstin: '29AABCN5544K1Z4', email: 'ap@acme.in' },
          { supplier_gstin: '29BAD', email: 'not-an-email' },
        ],
      },
    );
    assert.equal(impRes.status, 200);
    assert.equal(impRes.data.imported, 1);
    assert.equal(impRes.data.skipped, 1);
    assert.equal(impRes.data.vendor_emails['29AABCN5544K1Z4'], 'ap@acme.in');

    // 11. Vendor email safety helpers (batching, 3-10s random delay, filename sanitization)
    const { randomEmailDelayMs, sanitizeAttachmentGstin, sendVendorEmailsInBatches } = await import('./index.ts');
    assert.equal(sanitizeAttachmentGstin('29AABCN5544K1Z4'), '29AABCN5544K1Z4');
    assert.equal(sanitizeAttachmentGstin('../29ABC\r\n"evil/\\name'), '29ABC_evil_name');
    assert.equal(sanitizeAttachmentGstin('   ///   '), 'vendor');
    for (let i = 0; i < 20; i++) {
      const ms = randomEmailDelayMs();
      assert.ok(ms >= 3000 && ms <= 10000, `delay ${ms} out of [3000, 10000]`);
    }
    const delays: number[] = [];
    const visited: string[] = [];
    const vendorItems = [
      { gstin: 'G1', email: 'a@example.com' },
      { gstin: 'G2', email: 'bad-email' },
      { gstin: 'G3', email: 'b@example.com' },
      { gstin: 'G4', email: 'c@example.com' },
    ];
    const batchRes = await sendVendorEmailsInBatches(
      vendorItems,
      async (v) => {
        visited.push(v.gstin);
        if (!v.email.includes('@')) return { ok: false, attempted: false };
        return { ok: true, attempted: true };
      },
      {
        batchSize: 2,
        delayFn: async (ms) => {
          delays.push(ms);
        },
        shouldWait: (v) => v.email.includes('@'),
      },
    );
    assert.equal(batchRes.batches, 2);
    assert.deepEqual(visited, ['G1', 'G2', 'G3', 'G4']);
    // 3 valid sends -> exactly 2 delays (between G1->G3 and G3->G4), none for invalid G2
    assert.equal(delays.length, 2);
    for (const ms of delays) assert.ok(ms >= 3000 && ms <= 10000);
  });

  it('enforces per-company compliance settings, negative stock check, and audit logging toggle on backend', async () => {
    // GSP mode rejected
    const gspRes = await apiJson<{ error: string }>('/companies', 'POST', {
      name: 'GSP Test Co',
      state_code: '29',
      einvoice_mode: 'gsp',
    });
    assert.equal(gspRes.status, 400);
    assert.match(gspRes.data.error, /coming soon/i);

    // Composition company forces einvoice_enabled off & blocks JSON export
    const compCo = await apiJson<{ id: number; einvoice_enabled: number; tax_regime: string }>('/companies', 'POST', {
      name: 'Comp Bakery',
      gstin: '29AABCB1111F1ZC',
      state_code: '29',
      registration_type: 'composition',
      composition_rate: 5,
      einvoice_enabled: true,
    });
    assert.equal(compCo.status, 201);
    assert.equal(compCo.data.einvoice_enabled, 0);
    assert.equal(compCo.data.tax_regime, 'composition');

    const compParty = await apiJson<{ id: number }>('/parties', 'POST', {
      company_id: compCo.data.id,
      name: 'Comp Buyer',
      type: 'customer',
      gstin: '29AABCC2222F1Z5',
      gst_treatment: 'registered',
      state_code: '29',
    });
    const compItem = await apiJson<{ id: number }>('/items', 'POST', {
      company_id: compCo.data.id,
      name: 'Cake Box',
      hsn_sac: '1905',
      sale_price: 500,
      purchase_price: 300,
      gst_rate: 18,
      stock_qty: 2,
    });
    // Backend negative stock blocks overselling (qty 5 > stock 2)
    const oversell = await apiJson<{ error: string }>('/invoices', 'POST', {
      company_id: compCo.data.id,
      invoice_no: 'OVER-1',
      doc_type: 'sale',
      invoice_date: '2026-12-15',
      party_id: compParty.data.id,
      place_of_supply: '29',
      status: 'posted',
      items: [{ item_id: compItem.data.id, item_name: 'Cake Box', hsn_sac: '1905', qty: 5, rate: 500, discount_pct: 0, gst_rate: 18, cess_rate: 0 }],
    });
    assert.equal(oversell.status, 400);
    assert.match(oversell.data.error, /Insufficient stock/i);

    const compInv = await apiJson<{ id: number; cgst_total: number; igst_total: number }>('/invoices', 'POST', {
      company_id: compCo.data.id,
      invoice_no: 'COMP-1',
      doc_type: 'sale',
      invoice_date: '2026-12-15',
      party_id: compParty.data.id,
      place_of_supply: '29',
      status: 'posted',
      items: [{ item_id: compItem.data.id, item_name: 'Cake Box', hsn_sac: '1905', qty: 1, rate: 500, discount_pct: 0, gst_rate: 18, cess_rate: 0 }],
    });
    assert.equal(compInv.status, 201);
    assert.equal(compInv.data.cgst_total, 0);
    const compEinv = await apiJson<{ error: string }>(`/invoices/${compInv.data.id}/einvoice-json`);
    assert.ok(compEinv.status === 400 || compEinv.status === 403);

    // Composition report uses configured 5% rate
    const compRet = await apiJson<{ composition?: { rate: number; tax_payable: number } }>(`/gst-returns?companyId=${compCo.data.id}&period=2026-12`);
    assert.equal(compRet.data.composition?.rate, 5);
    assert.equal(compRet.data.composition?.tax_payable, 25);

    // Unregistered company requires no GSTIN & charges 0% GST
    const unregCo = await apiJson<{ id: number; gstin: string }>('/companies', 'POST', {
      name: 'Local Kirana',
      state_code: '29',
      registration_type: 'unregistered',
      gstin: 'SHOULD-BE-CLEARED',
    });
    assert.equal(unregCo.status, 201);
    assert.equal(unregCo.data.gstin, '');

    // Audit trail cannot be disabled (MCA rule): attempt is ignored, entries keep logging
    const disableAttempt = await apiJson<{ audit_logging_enabled: number }>(`/companies/${unregCo.data.id}`, 'PUT', { audit_logging_enabled: false });
    assert.equal(disableAttempt.data.audit_logging_enabled, 1);
    const beforeTrails = await apiJson<Array<{ id: number }>>(`/audit-trails?companyId=${unregCo.data.id}`);
    await apiJson('/parties', 'POST', {
      company_id: unregCo.data.id,
      name: 'No Audit Customer',
      type: 'customer',
      state_code: '29',
    });
    const afterTrails = await apiJson<Array<{ id: number }>>(`/audit-trails?companyId=${unregCo.data.id}`);
    assert.ok(afterTrails.data.length > beforeTrails.data.length);
  });

  it('settings bugfixes: no GST leak on estimate-convert/bulk/recurring/debit-note, IRN lock, negative stock on all paths', async () => {
    // --- Unregistered company: every outward path must charge 0 GST ---
    const unreg = await apiJson<{ id: number }>('/companies', 'POST', {
      name: 'Unreg Leak Test',
      state_code: '29',
      registration_type: 'unregistered',
    });
    assert.equal(unreg.status, 201);
    const uid = unreg.data.id;
    const uParty = await apiJson<{ id: number }>('/parties', 'POST', {
      company_id: uid, name: 'Walk-in Buyer', type: 'customer', state_code: '29',
    });
    const uItem = await apiJson<{ id: number }>('/items', 'POST', {
      company_id: uid, name: 'Soap Bar', hsn_sac: '3401', sale_price: 100, purchase_price: 60, gst_rate: 18, stock_qty: 10,
    });

    // Estimate -> convert
    const est = await apiJson<{ id: number }>('/estimates', 'POST', {
      company_id: uid, quote_no: 'EST-LEAK-1', doc_kind: 'estimate', quote_date: '2026-12-15',
      party_id: uParty.data.id, place_of_supply: '29',
      items: [{ item_id: uItem.data.id, item_name: 'Soap Bar', hsn_sac: '3401', qty: 2, rate: 100, discount_pct: 0, gst_rate: 18, cess_rate: 0 }],
    });
    assert.equal(est.status, 201);
    const converted = await apiJson<{ invoice_id: number }>(`/estimates/${est.data.id}/convert`, 'POST');
    assert.equal(converted.status, 200);
    const convInv = await apiJson<Array<{ id: number; cgst_total: number; sgst_total: number; igst_total: number; grand_total: number }>>(
      `/invoices?companyId=${uid}`,
    );
    const convRow = convInv.data.find((i) => i.id === converted.data.invoice_id);
    assert.ok(convRow);
    assert.equal(convRow.cgst_total + convRow.sgst_total + convRow.igst_total, 0, 'estimate-convert leaked GST');
    assert.equal(convRow.grand_total, 200);

    // Estimate convert oversell blocked by negative-stock guard (stock now 8)
    const estBig = await apiJson<{ id: number }>('/estimates', 'POST', {
      company_id: uid, quote_no: 'EST-LEAK-2', doc_kind: 'estimate', quote_date: '2026-12-15',
      party_id: uParty.data.id, place_of_supply: '29',
      items: [{ item_id: uItem.data.id, item_name: 'Soap Bar', hsn_sac: '3401', qty: 50, rate: 100, discount_pct: 0, gst_rate: 18, cess_rate: 0 }],
    });
    const convBig = await apiJson<{ error: string }>(`/estimates/${estBig.data.id}/convert`, 'POST');
    assert.equal(convBig.status, 400);
    assert.match(convBig.data.error, /Insufficient stock/i);

    // Bulk CSV import (sale)
    const bulk = await apiJson<{ imported: number }>('/ca/bulk-import-invoices', 'POST', {
      company_id: uid,
      csv: 'invoice_no,date,doc_type,party,gstin,pos,item,hsn,qty,rate,gst\nBULK-LEAK-1,2026-12-15,sale,Bulk Buyer,,29,Soap Bar,3401,1,100,18',
    });
    assert.equal(bulk.status, 200);
    assert.equal(bulk.data.imported, 1);
    const afterBulk = await apiJson<Array<{ invoice_no: string; cgst_total: number; sgst_total: number; igst_total: number; grand_total: number }>>(
      `/invoices?companyId=${uid}`,
    );
    const bulkRow = afterBulk.data.find((i) => i.invoice_no === 'BULK-LEAK-1');
    assert.ok(bulkRow);
    assert.equal(bulkRow.cgst_total + bulkRow.sgst_total + bulkRow.igst_total, 0, 'bulk import leaked GST');
    assert.equal(bulkRow.grand_total, 100);

    // Recurring generate + oversell guard
    const rec = await apiJson<{ id: number }>('/recurring', 'POST', {
      company_id: uid, title: 'Monthly Soap', party_id: uParty.data.id, item_id: uItem.data.id, qty: 1, frequency: 'monthly', next_run_date: '2026-12-15',
    });
    assert.equal(rec.status, 201);
    const recGen = await apiJson<{ invoice: { cgst_total: number; sgst_total: number; igst_total: number; grand_total: number } }>(
      `/recurring/${rec.data.id}/generate`, 'POST',
    );
    assert.equal(recGen.status, 201);
    assert.equal(recGen.data.invoice.cgst_total + recGen.data.invoice.sgst_total + recGen.data.invoice.igst_total, 0, 'recurring leaked GST');
    assert.equal(recGen.data.invoice.grand_total, 100);

    const recBig = await apiJson<{ id: number }>('/recurring', 'POST', {
      company_id: uid, title: 'Too Much Soap', party_id: uParty.data.id, item_id: uItem.data.id, qty: 999, frequency: 'monthly', next_run_date: '2026-12-15',
    });
    const recBigGen = await apiJson<{ error: string }>(`/recurring/${recBig.data.id}/generate`, 'POST');
    assert.equal(recBigGen.status, 400);
    assert.match(recBigGen.data.error, /Insufficient stock/i);

    // Debit note (outward) for unregistered + composition: 0 GST
    const dn = await apiJson<{ cgst_total: number; sgst_total: number; grand_total: number }>('/invoices', 'POST', {
      company_id: uid, invoice_no: 'DN-LEAK-1', doc_type: 'debit_note', invoice_date: '2026-12-15',
      party_id: uParty.data.id, place_of_supply: '29', status: 'posted',
      items: [{ item_name: 'Extra Charge', hsn_sac: '3401', qty: 1, rate: 500, discount_pct: 0, gst_rate: 18, cess_rate: 0 }],
    });
    assert.equal(dn.status, 201);
    assert.equal(dn.data.cgst_total + dn.data.sgst_total, 0, 'debit note leaked GST');
    assert.equal(dn.data.grand_total, 500);

    // --- IRN lock: manual IRN validation, duplicate check, cancel reject ---
    const reg = await apiJson<{ id: number }>('/companies', 'POST', {
      name: 'IRN Lock Co', gstin: '29AABCI1234F1ZX', state_code: '29', registration_type: 'regular',
      einvoice_enabled: true, address: 'Bengaluru 560001',
    });
    assert.equal(reg.status, 201);
    const rid = reg.data.id;
    const rParty = await apiJson<{ id: number }>('/parties', 'POST', {
      company_id: rid, name: 'B2B Buyer', type: 'customer', gstin: '27AABCB1234K1ZX',
      gst_treatment: 'registered', state_code: '27', address: 'Mumbai 400001',
    });
    const mkInv = async (no: string) =>
      apiJson<{ id: number }>('/invoices', 'POST', {
        company_id: rid, invoice_no: no, doc_type: 'sale', invoice_date: '2026-12-15',
        party_id: rParty.data.id, place_of_supply: '27', status: 'posted',
        items: [{ item_name: 'Service', hsn_sac: '998314', qty: 1, rate: 1000, discount_pct: 0, gst_rate: 18, cess_rate: 0 }],
      });
    const inv1 = await mkInv('IRN-1');
    const inv2 = await mkInv('IRN-2');
    assert.equal(inv1.status, 201);

    const shortIrn = await apiJson<{ error: string }>(`/invoices/${inv1.data.id}/einvoice-manual`, 'POST', {
      irn: 'abc123', ack_no: 'ACK1',
    });
    assert.equal(shortIrn.status, 400);
    assert.match(shortIrn.data.error, /64-character/i);

    const goodIrn = '0123456789abcdef'.repeat(4);
    const savedIrn = await apiJson<{ irn: string }>(`/invoices/${inv1.data.id}/einvoice-manual`, 'POST', {
      irn: goodIrn, ack_no: 'ACK1', ack_date: '2026-12-15',
    });
    assert.equal(savedIrn.status, 200);
    assert.equal(savedIrn.data.irn, goodIrn);

    const dupIrn = await apiJson<{ error: string }>(`/invoices/${inv2.data.id}/einvoice-manual`, 'POST', {
      irn: goodIrn.toUpperCase(), ack_no: 'ACK2',
    });
    assert.equal(dupIrn.status, 409);
    assert.match(dupIrn.data.error, /already saved/i);

    const cancelIrn = await apiJson<{ error: string }>(`/invoices/${inv1.data.id}/cancel`, 'POST');
    assert.equal(cancelIrn.status, 409);
    assert.match(cancelIrn.data.error, /locked after IRN/i);

    // Non-IRN invoice still cancels fine.
    const cancelOk = await apiJson<{ ok: boolean }>(`/invoices/${inv2.data.id}/cancel`, 'POST');
    assert.equal(cancelOk.status, 200);

    // --- Purchase return (convert-return) negative-stock guard ---
    const pItem = await apiJson<{ id: number }>('/items', 'POST', {
      company_id: rid, name: 'Return Widget', hsn_sac: '8471', sale_price: 200, purchase_price: 100, gst_rate: 18, stock_qty: 0,
    });
    const supplier = await apiJson<{ id: number }>('/parties', 'POST', {
      company_id: rid, name: 'Widget Supplier', type: 'supplier', gstin: '29AABCS9999F1ZJ', gst_treatment: 'registered', state_code: '29',
    });
    const pur = await apiJson<{ id: number }>('/invoices', 'POST', {
      company_id: rid, invoice_no: 'PUR-RET-1', doc_type: 'purchase', invoice_date: '2026-12-15',
      party_id: supplier.data.id, place_of_supply: '29', status: 'posted',
      items: [{ item_id: pItem.data.id, item_name: 'Return Widget', hsn_sac: '8471', qty: 5, rate: 100, discount_pct: 0, gst_rate: 18, cess_rate: 0 }],
    });
    assert.equal(pur.status, 201);
    const saleAll = await apiJson<{ id: number }>('/invoices', 'POST', {
      company_id: rid, invoice_no: 'SALE-RET-1', doc_type: 'sale', invoice_date: '2026-12-15',
      party_id: rParty.data.id, place_of_supply: '29', status: 'posted',
      items: [{ item_id: pItem.data.id, item_name: 'Return Widget', hsn_sac: '8471', qty: 5, rate: 200, discount_pct: 0, gst_rate: 18, cess_rate: 0 }],
    });
    assert.equal(saleAll.status, 201);
    // Stock is now 0; returning the purchase would drive it negative.
    const ret = await apiJson<{ error: string }>(`/invoices/${pur.data.id}/convert-return`, 'POST');
    assert.equal(ret.status, 400);
    assert.match(ret.data.error, /Insufficient stock/i);
  });
});
