import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildGstr7aTable7,
  buildRcmSelfInvoiceJson,
  classifyExportOfServices,
  classifyRcmSelfInvoice,
  placeOfSupplyServicesOnGoods,
  selfInvoiceDeadline,
  validateConsolidatedEwayBillNo,
  validateEwayBillNo,
} from './gst2027.ts';
import type { Company, Invoice, InvoiceItem, Party } from '../src/types.ts';

const BIG = 60_000_000; // > Rs 5cr
const SMALL = 40_000_000;

describe('GST 1 Jan 2027: RCM self-invoice e-invoice (Notif. 04/2026-CT)', () => {
  it('unregistered domestic RCM purchase = RCMDOM, IRN mandatory >5cr from 1 Jan 2027', () => {
    const r = classifyRcmSelfInvoice({
      doc_type: 'purchase', invoice_date: '2027-01-10', supply_received_date: '2027-01-08',
      reverse_charge: true, supplier_gstin: '', supplier_gst_treatment: 'unregistered', annual_turnover: BIG,
    });
    assert.equal(r.supply_type, 'RCMDOM');
    assert.equal(r.self_invoice_required, true);
    assert.equal(r.irn_required, true);
    assert.equal(r.deadline, '2027-02-07');
    assert.ok(r.warnings.some((w) => w.includes('IRN mandatory')));
  });

  it('import of services = RCMIMP; small turnover needs self-invoice but no IRN', () => {
    const r = classifyRcmSelfInvoice({
      doc_type: 'purchase', invoice_date: '2027-01-10', reverse_charge: true,
      import_of_services: true, supplier_gstin: '', annual_turnover: SMALL,
    });
    assert.equal(r.supply_type, 'RCMIMP');
    assert.equal(r.irn_required, false);
    assert.ok(r.warnings.some((w) => w.includes('IRN mandatory nahi')));
  });

  it('before 1 Jan 2027 no IRN even for big turnover; registered supplier RCM needs no self-invoice', () => {
    const before = classifyRcmSelfInvoice({
      doc_type: 'purchase', invoice_date: '2026-12-20', reverse_charge: true,
      supplier_gst_treatment: 'unregistered', annual_turnover: BIG,
    });
    assert.equal(before.supply_type, 'RCMDOM');
    assert.equal(before.irn_required, false);
    const registered = classifyRcmSelfInvoice({
      doc_type: 'purchase', invoice_date: '2027-01-10', reverse_charge: true,
      supplier_gstin: '23AABCN5544K1Z9', supplier_gst_treatment: 'registered', annual_turnover: BIG,
    });
    assert.equal(registered.supply_type, null);
    assert.equal(registered.self_invoice_required, false);
  });

  it('Rule 47A: self-invoice after 30 days is flagged', () => {
    assert.equal(selfInvoiceDeadline('2027-01-01'), '2027-01-31');
    const late = classifyRcmSelfInvoice({
      doc_type: 'purchase', invoice_date: '2027-02-15', supply_received_date: '2027-01-01',
      self_invoice_date: '2027-02-15', reverse_charge: true,
      supplier_gst_treatment: 'unregistered', annual_turnover: BIG, irn: 'a'.repeat(64),
    });
    assert.ok(late.warnings.some((w) => w.includes('30-din deadline')));
  });

  it('builds schema 1.2 IRP JSON with SupTyp RCMDOM and RegRev Y', () => {
    const company = { id: 1, name: 'MP Traders', gstin: '23AABCS1234F1ZZ', state_code: '23', state_name: 'Madhya Pradesh', address: 'Indore 452001', annual_turnover: BIG } as Company;
    const party = { id: 2, name: 'Local Advocate', gstin: '', gst_treatment: 'unregistered', state_code: '23', state_name: 'Madhya Pradesh', address: 'Indore' } as Party;
    const inv = {
      id: 3, invoice_no: 'PUR-1', self_invoice_no: 'SI-PUR-1', self_invoice_date: '2027-01-10',
      invoice_date: '2027-01-10', place_of_supply: '23', subtotal: 10000, cgst_total: 900, sgst_total: 900,
      igst_total: 0, cess_total: 0, additional_charges: 0, round_off: 0, grand_total: 11800,
    } as unknown as Invoice;
    const items = [{ item_name: 'Legal fees', hsn_sac: '9982', qty: 1, rate: 10000, taxable_value: 10000, gst_rate: 18, cgst: 900, sgst: 900, igst: 0, cess: 0, cess_rate: 0, line_total: 11800 }] as InvoiceItem[];
    const built = buildRcmSelfInvoiceJson(company, inv as any, party, items, 'RCMDOM');
    assert.equal(built.ok, true, built.errors.join('; '));
    assert.equal((built.json as any).Version, '1.2');
    assert.equal((built.json as any).TranDtls.SupTyp, 'RCMDOM');
    assert.equal((built.json as any).TranDtls.RegRev, 'Y');
    assert.equal((built.json as any).SellerDtls.Gstin, 'URP');
    assert.equal((built.json as any).BuyerDtls.Gstin, '23AABCS1234F1ZZ');
  });
});

describe('GST 1 Jan 2027: e-way bill digits (GSTN Advisory 687)', () => {
  it('accepts old 12 and new 14 digit e-way bills, rejects others', () => {
    assert.equal(validateEwayBillNo('181234567890').ok, true);
    assert.equal(validateEwayBillNo('18123456789012').ok, true);
    assert.equal(validateEwayBillNo('1812 3456 7890 12').normalized, '18123456789012');
    assert.equal(validateEwayBillNo('12345').ok, false);
    assert.equal(validateEwayBillNo('1812345678901').ok, false); // 13
    assert.equal(validateEwayBillNo('abcdefghijkl').ok, false);
  });
  it('accepts old 10 and new 11 digit consolidated e-way bills', () => {
    assert.equal(validateConsolidatedEwayBillNo('1812345678').ok, true);
    assert.equal(validateConsolidatedEwayBillNo('18123456789').ok, true);
    assert.equal(validateConsolidatedEwayBillNo('181234567890').ok, false);
  });
});

describe('IGST Amendment 2026: export of services from 1 Jan 2027', () => {
  const base = {
    supplier_in_india: true, recipient_outside_india: true,
    place_of_supply_outside_india: true, payment_in_forex_or_permitted_inr: true,
    same_establishment: true,
  };
  it('own foreign office: not export in Dec 2026, export from Jan 2027', () => {
    assert.equal(classifyExportOfServices({ ...base, supply_date: '2026-12-15' }).is_export, false);
    assert.equal(classifyExportOfServices({ ...base, supply_date: '2027-01-15' }).is_export, true);
  });
  it('other conditions still apply', () => {
    const r = classifyExportOfServices({ ...base, supply_date: '2027-01-15', payment_in_forex_or_permitted_inr: false });
    assert.equal(r.is_export, false);
    assert.ok(r.reasons.length > 0);
  });
  it('services on recipient goods: POS follows recipient from 2027', () => {
    assert.equal(placeOfSupplyServicesOnGoods({ supply_date: '2026-12-15', performed_in_india: true, recipient_outside_india: true }), 'india');
    assert.equal(placeOfSupplyServicesOnGoods({ supply_date: '2027-01-15', performed_in_india: true, recipient_outside_india: true }), 'outside_india');
  });
});

describe('GSTR-7A Table 7 invoice-wise (Notif. 05/2026-CT)', () => {
  it('builds invoice-wise rows with head-wise totals', () => {
    const r = buildGstr7aTable7([
      { invoice_no: '101', invoice_date: '2027-01-05', invoice_value: 354000, amount_paid: 300000, cgst_deducted: 3000, sgst_deducted: 3000 },
      { invoice_no: '102', invoice_date: '2027-01-20', invoice_value: 118000, amount_paid: 100000, igst_deducted: 2000 },
    ]);
    assert.deepEqual(r.errors, []);
    assert.equal(r.totals.amount_paid, 400000);
    assert.equal(r.totals.cgst_deducted, 3000);
    assert.equal(r.totals.igst_deducted, 2000);
  });
  it('missing invoice detail is an error now', () => {
    const r = buildGstr7aTable7([{ invoice_no: '', invoice_date: '', invoice_value: 100, amount_paid: 100 }]);
    assert.ok(r.errors.length > 0);
  });
});
