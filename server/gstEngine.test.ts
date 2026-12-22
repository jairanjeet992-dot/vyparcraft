import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEInvoiceJson,
  buildGstReturnSummary,
  canGenerateEInvoice,
  computeInvoiceTax,
  isUtgstSupply,
  isValidGstin,
} from './gstEngine.ts';
import { DEFAULT_VYAPAR_PREFS, getCompanyBoolPref, getVyaparPrefs, saveVyaparPrefs, setCompanyBoolPref } from '../src/utils/appPrefs.ts';
import { suggestGstRate } from '../src/utils/hsnRates.ts';
import type { Company, Invoice, InvoiceItem, Party } from '../src/types.ts';

describe('GST Engine', () => {
  it('computes intra-state CGST + SGST split', () => {
    const res = computeInvoiceTax('29', '29', 'regular', 'sale', [
      { item_name: 'Laptop', hsn_sac: '8471', qty: 2, rate: 50000, discount_pct: 10, gst_rate: 18, cess_rate: 0 },
    ]);
    assert.equal(res.is_interstate, false);
    assert.equal(res.subtotal, 90000);
    assert.equal(res.cgst_total, 8100);
    assert.equal(res.sgst_total, 8100);
    assert.equal(res.igst_total, 0);
    assert.equal(res.grand_total, 106200);
  });

  it('computes inter-state IGST', () => {
    const res = computeInvoiceTax('29', '27', 'regular', 'sale', [
      { item_name: 'Software License', hsn_sac: '9983', qty: 1, rate: 10000, discount_pct: 0, gst_rate: 18, cess_rate: 0 },
    ]);
    assert.equal(res.is_interstate, true);
    assert.equal(res.subtotal, 10000);
    assert.equal(res.cgst_total, 0);
    assert.equal(res.sgst_total, 0);
    assert.equal(res.igst_total, 1800);
    assert.equal(res.grand_total, 11800);
  });

  it('charges 0% GST on outward sales under composition scheme', () => {
    const res = computeInvoiceTax('29', '29', 'composition', 'sale', [
      { item_name: 'Paper Ream', hsn_sac: '4802', qty: 10, rate: 250, discount_pct: 0, gst_rate: 12, cess_rate: 0 },
    ]);
    assert.equal(res.subtotal, 2500);
    assert.equal(res.cgst_total, 0);
    assert.equal(res.sgst_total, 0);
    assert.equal(res.grand_total, 2500);
  });

  it('validates GSTIN format', () => {
    assert.equal(isValidGstin('29AABCU9603R1ZM'), true);
    assert.equal(isValidGstin('INVALID'), false);
  });

  it('subtracts B2B credit notes in GSTR-1 HSN summary, CDNR, and GSTR-3B', () => {
    const company = { id: 1, name: 'Test', gstin: '29AABCA1234F1Z5', state_code: '29', state_name: 'Karnataka', tax_regime: 'regular' } as Company;
    const b2bParty = { id: 1, name: 'Reg Party', gstin: '29AABCK4321L1Z2' } as Party;
    const saleInv = {
      id: 1, company_id: 1, invoice_no: 'INV-1', doc_type: 'sale', invoice_date: '2026-12-01',
      party_id: 1, place_of_supply: '29', is_interstate: 0, subtotal: 10000, cgst_total: 900, sgst_total: 900, igst_total: 0, cess_total: 0,
      round_off: 0, grand_total: 11800, status: 'posted', irn: null, ack_no: null, eway_bill_no: null, notes: '', created_at: '',
      party: b2bParty,
      items: [{ id: 1, invoice_id: 1, item_name: 'Scanner', hsn_sac: '8471', qty: 5, rate: 2000, discount_pct: 0, taxable_value: 10000, gst_rate: 18, cgst: 900, sgst: 900, igst: 0, cess: 0, line_total: 11800 }] as InvoiceItem[],
    } as Invoice & { party?: Party; items: InvoiceItem[] };
    const cnInv = {
      ...saleInv, id: 2, invoice_no: 'CN-1', doc_type: 'credit_note' as const, subtotal: 2000, cgst_total: 180, sgst_total: 180, grand_total: 2360,
      items: [{ id: 2, invoice_id: 2, item_name: 'Scanner', hsn_sac: '8471', qty: 1, rate: 2000, discount_pct: 0, taxable_value: 2000, gst_rate: 18, cgst: 180, sgst: 180, igst: 0, cess: 0, line_total: 2360 }] as InvoiceItem[],
    };
    const ret = buildGstReturnSummary('2026-12', company, [saleInv, cnInv]);
    assert.equal(ret.gstr1.cdnr_count, 1);
    assert.equal(ret.gstr1.hsn_summary[0].qty, 4);
    assert.equal(ret.gstr1.hsn_summary[0].taxable_value, 8000);
    assert.equal(ret.gstr3b.outward_taxable, 8000);
    assert.equal(ret.gstr3b.total_net_payable, 1440);
  });

  it('auto-detects UTGST for Union Territories and resolves HSN/SAC rates', () => {
    assert.equal(isUtgstSupply('04', '04'), true);
    assert.equal(isUtgstSupply('29', '29'), false);
    const utRes = computeInvoiceTax('04', '04', 'regular', 'sale', [
      { item_name: 'Laptop', hsn_sac: '8471', qty: 1, rate: 10000, discount_pct: 0, gst_rate: 18, cess_rate: 0 },
    ]);
    assert.equal(utRes.is_utgst, true);
    assert.equal(utRes.cgst_total, 900);
    assert.equal(utRes.sgst_total, 900);
    assert.equal(suggestGstRate('8471')?.rate, 18);
    assert.equal(suggestGstRate('6109')?.rate, 5);
    assert.equal(suggestGstRate('998314')?.rate, 18);
  });

  it('computes GSTR-1 Errors (business, item, party, invoice) and nets B2C(S) credit notes', () => {
    const company = { id: 1, name: 'NoGSTIN Co', gstin: '', state_code: '29', state_name: 'Karnataka', tax_regime: 'regular', address: '' } as Company;
    const unregParty = { id: 2, name: 'Walk-in', gstin: '', gst_treatment: 'unregistered' } as Party;
    const regNoGstin = { id: 3, name: 'Broken Reg', gstin: 'BAD', gst_treatment: 'registered' } as Party;
    const b2cSale = {
      id: 10, company_id: 1, invoice_no: 'INV-10', doc_type: 'sale', invoice_date: '2026-12-10',
      party_id: 2, place_of_supply: '29', is_interstate: 0, subtotal: 1000, cgst_total: 90, sgst_total: 90, igst_total: 0, cess_total: 0,
      round_off: 0, grand_total: 1180, status: 'posted', irn: null, ack_no: null, eway_bill_no: null, notes: '', created_at: '',
      party: unregParty,
      items: [{ id: 10, invoice_id: 10, item_name: 'Sample Item', hsn_sac: 'NA', qty: 1, rate: 1000, discount_pct: 0, taxable_value: 1000, gst_rate: 18, cgst: 90, sgst: 90, igst: 0, cess: 0, line_total: 1180 }] as InvoiceItem[],
    } as Invoice & { party?: Party; items: InvoiceItem[] };
    const b2cCn = {
      ...b2cSale, id: 11, invoice_no: 'CN-10', doc_type: 'credit_note' as const, orig_invoice_no: '',
    };
    const badPartySale = {
      ...b2cSale, id: 12, invoice_no: 'INV-12', party_id: 3, party: regNoGstin,
      subtotal: 500, cgst_total: 45, sgst_total: 45, grand_total: 590,
      items: [{ id: 12, invoice_id: 12, item_name: 'Scanner', hsn_sac: '8471', qty: 1, rate: 500, discount_pct: 0, taxable_value: 500, gst_rate: 18, cgst: 45, sgst: 45, igst: 0, cess: 0, line_total: 590 }] as InvoiceItem[],
    };
    const ret = buildGstReturnSummary('2026-12', company, [b2cSale, b2cCn, badPartySale]);
    assert.equal(ret.gstr1.b2c_taxable, 500);
    assert.ok((ret.gstr1.transactions?.length ?? 0) === 3);
    assert.ok((ret.gstr1.errors?.business.length ?? 0) >= 2);
    assert.ok((ret.gstr1.errors?.item.length ?? 0) >= 1);
    assert.ok((ret.gstr1.errors?.party.length ?? 0) >= 1);
    assert.ok((ret.gstr1.errors?.invoice.length ?? 0) >= 1);
  });

  it('handles unregistered 0% GST, cess_enabled off, and composition_rate tax calculation', () => {
    const unregRes = computeInvoiceTax('29', '29', 'unregistered', 'sale', [
      { item_name: 'Soap', hsn_sac: '3401', qty: 10, rate: 100, discount_pct: 0, gst_rate: 18, cess_rate: 5 },
    ]);
    assert.equal(unregRes.cgst_total, 0);
    assert.equal(unregRes.sgst_total, 0);
    assert.equal(unregRes.cess_total, 0);
    assert.equal(unregRes.grand_total, 1000);

    const noCess = computeInvoiceTax('29', '29', 'regular', 'sale', [
      { item_name: 'Luxury Item', hsn_sac: '8703', qty: 1, rate: 1000, discount_pct: 0, gst_rate: 28, cess_rate: 15 },
    ], { cessEnabled: false });
    assert.equal(noCess.cess_total, 0);
    assert.equal(noCess.cgst_total, 140);

    const unregComp = { id: 2, name: 'Small Shop', gstin: '', state_code: '29', state_name: 'Karnataka', tax_regime: 'regular', registration_type: 'unregistered' } as Company;
    const unregRet = buildGstReturnSummary('2026-12', unregComp, []);
    assert.equal(unregRet.applicable, false);
    assert.equal(unregRet.gstr1.errors.total, 0);

    const compCompany = { id: 3, name: 'Cafe', gstin: '29AABCC1234F1Z5', state_code: '29', state_name: 'Karnataka', tax_regime: 'composition', registration_type: 'composition', composition_rate: 5 } as Company;
    const sale = {
      id: 1, company_id: 3, invoice_no: 'BOS-1', doc_type: 'sale', invoice_date: '2026-12-01',
      party_id: 1, place_of_supply: '29', is_interstate: 0, subtotal: 20000, cgst_total: 0, sgst_total: 0, igst_total: 0, cess_total: 0,
      round_off: 0, grand_total: 20000, status: 'posted', irn: null, ack_no: null, eway_bill_no: null, notes: '', created_at: '',
      items: [],
    } as Invoice & { party?: Party; items: InvoiceItem[] };
    const compRet = buildGstReturnSummary('2026-12', compCompany, [sale]);
    assert.equal(compRet.composition?.rate, 5);
    assert.equal(compRet.composition?.tax_payable, 1000);
    assert.equal(compRet.gstr3b.total_net_payable, 1000);
  });

  it('enforces e-invoice eligibility and builds valid IRP JSON with 6-digit HSN check above ₹5 Cr', () => {
    const party = { id: 1, name: 'Buyer Co', gstin: '27AABCB1234K1Z5', gst_treatment: 'registered', state_code: '27', state_name: 'Maharashtra', address: 'Mumbai 400001' } as Party;
    const b2cParty = { id: 2, name: 'Walk-in', gstin: '', gst_treatment: 'unregistered' } as Party;
    const inv = {
      id: 1, company_id: 1, invoice_no: 'INV-100', doc_type: 'sale', invoice_date: '2026-12-15',
      party_id: 1, place_of_supply: '27', is_interstate: 1, subtotal: 1000, cgst_total: 0, sgst_total: 0, igst_total: 180, cess_total: 0,
      round_off: 0, grand_total: 1180, status: 'posted', irn: null, ack_no: null, eway_bill_no: null, notes: '', created_at: '',
    } as Invoice;
    const items4 = [{ id: 1, invoice_id: 1, item_name: 'Mouse', hsn_sac: '8471', qty: 2, rate: 500, discount_pct: 0, taxable_value: 1000, gst_rate: 18, cgst: 0, sgst: 0, igst: 180, cess: 0, line_total: 1180 }] as InvoiceItem[];
    const items6 = [{ ...items4[0], hsn_sac: '847160' }] as InvoiceItem[];

    const offComp = { id: 1, name: 'Seller', gstin: '29AABCS1234F1Z5', state_code: '29', state_name: 'Karnataka', tax_regime: 'regular', registration_type: 'regular', einvoice_enabled: 0 } as Company;
    assert.equal(canGenerateEInvoice(offComp, inv, party).ok, false);

    const compComp = { ...offComp, registration_type: 'composition', tax_regime: 'composition', einvoice_enabled: 1 } as Company;
    assert.equal(canGenerateEInvoice(compComp, inv, party).ok, false);
    assert.match(canGenerateEInvoice(compComp, inv, party).error || '', /Composition/i);

    const onComp = { ...offComp, einvoice_enabled: 1, annual_turnover: 60000000, address: 'Bengaluru 560001' } as Company;
    assert.equal(canGenerateEInvoice(onComp, inv, b2cParty).ok, false);
    assert.match(canGenerateEInvoice(onComp, inv, b2cParty).error || '', /B2B|Buyer GSTIN/i);

    const shortHsn = buildEInvoiceJson(onComp, inv, party, items4);
    assert.equal(shortHsn.ok, false);
    assert.match(shortHsn.errors.join(' '), /6 digits/i);

    const valid = buildEInvoiceJson(onComp, inv, party, items6);
    assert.equal(valid.ok, true);
    assert.ok(valid.json);
    assert.equal(valid.json.Version, '1.1');
    assert.ok(valid.json.TranDtls);
    assert.ok(valid.json.DocDtls);
    assert.ok(valid.json.SellerDtls);
    assert.ok(valid.json.BuyerDtls);
    assert.ok(Array.isArray(valid.json.ItemList));
    assert.ok(valid.json.ValDtls);
  });

  it('isolates billing preferences per company', () => {
    const store = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    };
    try {
      saveVyaparPrefs({ ...DEFAULT_VYAPAR_PREFS, docPrefixes: { ...DEFAULT_VYAPAR_PREFS.docPrefixes, sale: 'AAA' } }, 1);
      saveVyaparPrefs({ ...DEFAULT_VYAPAR_PREFS, docPrefixes: { ...DEFAULT_VYAPAR_PREFS.docPrefixes, sale: 'BBB' } }, 2);
      setCompanyBoolPref('vyparcraft_show_gstin', false, 1);
      setCompanyBoolPref('vyparcraft_show_gstin', true, 2);

      assert.equal(getVyaparPrefs(1).docPrefixes.sale, 'AAA');
      assert.equal(getVyaparPrefs(2).docPrefixes.sale, 'BBB');
      assert.equal(getCompanyBoolPref('vyparcraft_show_gstin', true, 1), false);
      assert.equal(getCompanyBoolPref('vyparcraft_show_gstin', false, 2), true);
    } finally {
      (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
    }
  });
});
