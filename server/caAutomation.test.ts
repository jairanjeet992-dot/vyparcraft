import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { answerTaxQuestion, categorizeBankStatementCsv, extractBankCsvFromRawText, parseBulkInvoiceCsv, runGstScrutiny } from './caAutomation.ts';
import { computeItrComparison } from '../src/utils/itr.ts';
import type { Company, Invoice, InvoiceItem, Party } from '../src/types.ts';

describe('CA Automation & Scrutiny Engine', () => {
  it('auto-categorizes bank statement CSV rows', () => {
    const csv = `Date,Description,Debit,Credit
2026-12-01,UPI/Receipt from Kaveri Traders,0,15000
2026-12-02,NEFT Office Rent Dec,18000,0
2026-12-03,GST Challan Payment,5400,0`;
    const rows = categorizeBankStatementCsv(csv);
    assert.equal(rows.length, 3);
    assert.equal(rows[0].target_type, 'payment_in');
    assert.equal(rows[0].suggested_category, 'Customer Receipt');
    assert.equal(rows[1].suggested_category, 'Office Rent');
    assert.equal(rows[2].suggested_category, 'GST / Statutory Tax');
  });

  it('parses bulk invoice CSV rows with GSTIN state code fallback', () => {
    const csv = `invoice_no,date,doc_type,party_name,party_gstin,pos,item,hsn,qty,rate,gst_rate
BULK-001,2026-12-10,sale,Demo Buyer,27AABCS8765M1Z9,,Thermal Printer,8443,2,5000,18`;
    const rows = parseBulkInvoiceCsv(csv, '29');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].place_of_supply, '27');
    assert.equal(rows[0].qty, 2);
    assert.equal(rows[0].gst_rate, 18);
  });

  it('flags place-of-supply tax mismatch and missing E-Way Bill in GST Scrutiny', () => {
    const company = { id: 1, name: 'Demo', gstin: '29AABCA0000A1Z5', state_code: '29', tax_regime: 'regular' } as Company;
    const badInv = {
      id: 1, company_id: 1, invoice_no: 'INV-BAD', doc_type: 'sale', invoice_date: '2026-12-10',
      party_id: 1, place_of_supply: '27', is_interstate: 1, subtotal: 60000,
      cgst_total: 5400, sgst_total: 5400, igst_total: 0, cess_total: 0,
      round_off: 0, grand_total: 70800, status: 'posted', irn: null, ack_no: null, eway_bill_no: null, notes: '', created_at: '',
      party: { id: 1, name: 'Interstate Buyer', gst_treatment: 'registered', gstin: '27AABCS8765M1Z9' } as Party,
      items: [{ id: 1, invoice_id: 1, item_name: 'POS', hsn_sac: '8443', qty: 10, rate: 6000, discount_pct: 0, taxable_value: 60000, gst_rate: 18, cgst: 5400, sgst: 5400, igst: 0, cess: 0, line_total: 70800 }] as InvoiceItem[],
    } as Invoice & { party?: Party; items: InvoiceItem[] };

    const res = runGstScrutiny(company, [badInv]);
    assert.ok(res.score < 100);
    assert.ok(res.checks.some((c) => c.code === 'POS_TAX' && c.severity === 'fail'));
    assert.ok(res.checks.some((c) => c.code === 'EWB_REQ' && c.severity === 'warn'));

    const reply = answerTaxQuestion('show eway bill issues', company, res, 10800, 70800);
    assert.match(reply, /INV-BAD/);
  });

  it('extracts normalized CSV from raw bank statement PDF text', () => {
    const rawPdfText = [
      'HDFC BANK STATEMENT',
      '12/12/2026 UPI Receipt Kaveri Traders 25,000.00 Cr 1,25,000.00',
      '13/12/2026 NEFT Office Rent 15,000.00 Dr 1,10,000.00',
    ].join('\n');
    const csv = extractBankCsvFromRawText(rawPdfText);
    const rows = categorizeBankStatementCsv(csv);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].date, '2026-12-12');
    assert.equal(rows[0].credit, 25000);
    assert.equal(rows[0].target_type, 'payment_in');
    assert.equal(rows[1].debit, 15000);
    assert.equal(rows[1].suggested_category, 'Office Rent');
  });

  it('computes ITR-4 44AD/44ADA Old vs New Regime with 87A rebate and 234B/C interest', () => {
    const under12L = computeItrComparison({
      scheme: '44AD',
      digitalTurnover: 10_000_000,
      cashTurnover: 2_000_000,
      otherIncome: 0,
      deductions80C_80D: 150_000,
      age: 35,
      tdsTcsPaid: 0,
      advanceTaxPaid: 0,
    });
    assert.equal(under12L.presumptiveProfit, 760_000);
    assert.equal(under12L.newRegime.netPayable, 0);
    assert.equal(under12L.recommended, 'new');

    const highProf = computeItrComparison({
      scheme: '44ADA',
      digitalTurnover: 4_000_000,
      cashTurnover: 0,
      otherIncome: 0,
      deductions80C_80D: 0,
      age: 35,
      tdsTcsPaid: 0,
      advanceTaxPaid: 0,
    });
    assert.equal(highProf.presumptiveProfit, 2_000_000);
    assert.ok(highProf.newRegime.totalTax > 0);
    assert.ok(highProf.newRegime.interest234B > 0);
    assert.ok(highProf.newRegime.interest234C > 0);
  });

  it('omits B2B IRN warning when einvoice_enabled is OFF and respects eway_enabled/threshold', () => {
    const b2bInv = {
      id: 2, company_id: 1, invoice_no: 'INV-B2B', doc_type: 'sale', invoice_date: '2026-12-10',
      party_id: 1, place_of_supply: '29', is_interstate: 0, subtotal: 40000,
      cgst_total: 3600, sgst_total: 3600, igst_total: 0, cess_total: 0,
      round_off: 0, grand_total: 47200, status: 'posted', irn: null, ack_no: null, eway_bill_no: null, notes: '', created_at: '',
      party: { id: 1, name: 'Buyer', gst_treatment: 'registered', gstin: '29AABCS8765M1Z9' } as Party,
      items: [{ id: 1, invoice_id: 2, item_name: 'POS', hsn_sac: '8443', qty: 1, rate: 40000, discount_pct: 0, taxable_value: 40000, gst_rate: 18, cgst: 3600, sgst: 3600, igst: 0, cess: 0, line_total: 47200 }] as InvoiceItem[],
    } as Invoice & { party?: Party; items: InvoiceItem[] };

    const compOff = { id: 1, name: 'Off Co', gstin: '29AABCA0000A1Z5', state_code: '29', tax_regime: 'regular', registration_type: 'regular', einvoice_enabled: 0, eway_enabled: 0, eway_threshold: 30000 } as Company;
    const resOff = runGstScrutiny(compOff, [b2bInv]);
    assert.equal(resOff.checks.some((c) => c.code === 'B2B_IRN'), false);
    assert.equal(resOff.checks.some((c) => c.code === 'EWB_REQ'), false);
    assert.match(answerTaxQuestion('e-invoice status', compOff, resOff, 0, 0), /disabled/i);

    const compOn = { ...compOff, einvoice_enabled: 1, eway_enabled: 1, eway_threshold: 30000 } as Company;
    const resOn = runGstScrutiny(compOn, [b2bInv]);
    assert.ok(resOn.checks.some((c) => c.code === 'B2B_IRN' && c.severity === 'warn'));
    assert.ok(resOn.checks.some((c) => c.code === 'EWB_REQ' && c.severity === 'warn'));

    const unreg = { id: 2, name: 'Unreg Co', gstin: '', state_code: '29', tax_regime: 'regular', registration_type: 'unregistered', einvoice_enabled: 1 } as Company;
    const resUnreg = runGstScrutiny(unreg, [b2bInv]);
    assert.equal(resUnreg.checks.some((c) => c.code === 'B2B_IRN'), false);
    assert.ok(resUnreg.checks.some((c) => c.code === 'COMP_GSTIN' && c.severity === 'pass'));
  });
});
