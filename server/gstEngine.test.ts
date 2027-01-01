import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEInvoiceJson,
  buildGstReturnSummary,
  canGenerateEInvoice,
  compositionTurnoverLimit,
  computeInvoiceTax,
  creditNoteAdjustmentDeadline,
  isCreditNoteWithinTimeLimit,
  isEinvoiceMandatory,
  isUtgstSupply,
  isValidGstin,
  isValidIrn,
  isValidPlaceOfSupplyCode,
  minHsnDigits,
} from './gstEngine.ts';
import {
  DEFAULT_VYAPAR_PREFS,
  getCompanyBoolPref,
  getCompanyNumPref,
  getVyaparPrefs,
  saveVyaparPrefs,
  setCompanyBoolPref,
  setCompanyNumPref,
} from '../src/utils/appPrefs.ts';
import { formatINR, setPrefsCompanyId } from '../src/api.ts';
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

  it('validates GSTIN format, state code, PAN and checksum', () => {
    assert.equal(isValidGstin('29AABCU9603R1ZJ'), true);
    assert.equal(isValidGstin('INVALID'), false);
    // Same GSTIN with a wrong last (checksum) character must fail.
    assert.equal(isValidGstin('29AABCU9603R1ZM'), false);
    assert.equal(isValidGstin('99AABCU9603R1ZJ'), false);
  });

  it('subtracts B2B credit notes in GSTR-1 HSN summary, CDNR, and GSTR-3B', () => {
    const company = { id: 1, name: 'Test', gstin: '29AABCA1234F1Z5', state_code: '29', state_name: 'Karnataka', tax_regime: 'regular' } as Company;
    const b2bParty = { id: 1, name: 'Reg Party', gstin: '29AABCK4321L1ZG' } as Party;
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

    const compCompany = { id: 3, name: 'Cafe', gstin: '29AABCC1234F1Z3', state_code: '29', state_name: 'Karnataka', tax_regime: 'composition', registration_type: 'composition', composition_rate: 5 } as Company;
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
    const party = { id: 1, name: 'Buyer Co', gstin: '27AABCB1234K1ZX', gst_treatment: 'registered', state_code: '27', state_name: 'Maharashtra', address: 'Mumbai 400001' } as Party;
    const b2cParty = { id: 2, name: 'Walk-in', gstin: '', gst_treatment: 'unregistered' } as Party;
    const inv = {
      id: 1, company_id: 1, invoice_no: 'INV-100', doc_type: 'sale', invoice_date: '2026-12-15',
      party_id: 1, place_of_supply: '27', is_interstate: 1, subtotal: 1000, cgst_total: 0, sgst_total: 0, igst_total: 180, cess_total: 0,
      round_off: 0, grand_total: 1180, status: 'posted', irn: null, ack_no: null, eway_bill_no: null, notes: '', created_at: '',
    } as Invoice;
    const items4 = [{ id: 1, invoice_id: 1, item_name: 'Mouse', hsn_sac: '8471', qty: 2, rate: 500, discount_pct: 0, taxable_value: 1000, gst_rate: 18, cgst: 0, sgst: 0, igst: 180, cess: 0, line_total: 1180 }] as InvoiceItem[];
    const items6 = [{ ...items4[0], hsn_sac: '847160' }] as InvoiceItem[];

    const offComp = { id: 1, name: 'Seller', gstin: '29AABCS1234F1ZN', state_code: '29', state_name: 'Karnataka', tax_regime: 'regular', registration_type: 'regular', einvoice_enabled: 0 } as Company;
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

  it('charges 0% GST on debit notes for composition/unregistered, keeps supplier GST on purchases', () => {
    const line = [{ item_name: 'Goods', hsn_sac: '8471', qty: 1, rate: 1000, discount_pct: 0, gst_rate: 18, cess_rate: 0 }];
    for (const reg of ['composition', 'unregistered'] as const) {
      const dn = computeInvoiceTax('29', '29', reg, 'debit_note', line);
      assert.equal(dn.cgst_total + dn.sgst_total + dn.igst_total, 0, `${reg} debit note must not charge GST`);
      assert.equal(dn.grand_total, 1000);
      const cn = computeInvoiceTax('29', '27', reg, 'credit_note', line);
      assert.equal(cn.igst_total, 0, `${reg} credit note must not charge GST`);
    }
    // Purchase: GST on supplier bill is still recorded (cost / ITC record).
    const pur = computeInvoiceTax('29', '29', 'unregistered', 'purchase', line);
    assert.equal(pur.cgst_total, 90);
    assert.equal(pur.sgst_total, 90);
    // Regular debit note still charges GST.
    const regDn = computeInvoiceTax('29', '29', 'regular', 'debit_note', line);
    assert.equal(regDn.cgst_total, 90);
  });

  it('blocks e-invoice JSON when seller or buyer PIN is missing, maps additional charges to OthChrg', () => {
    const party = { id: 1, name: 'Buyer Co', gstin: '27AABCB1234K1ZX', gst_treatment: 'registered', state_code: '27', state_name: 'Maharashtra', address: 'Mumbai 400001' } as Party;
    const inv = {
      id: 1, company_id: 1, invoice_no: 'INV-200', doc_type: 'sale', invoice_date: '2026-12-15',
      party_id: 1, place_of_supply: '27', is_interstate: 1, subtotal: 1000, cgst_total: 0, sgst_total: 0, igst_total: 180, cess_total: 0,
      round_off: 0, additional_charges: 50, grand_total: 1230, status: 'posted', irn: null, ack_no: null, eway_bill_no: null, notes: '', created_at: '',
    } as Invoice;
    const items = [{ id: 1, invoice_id: 1, item_name: 'Mouse', hsn_sac: '847160', qty: 2, rate: 500, discount_pct: 0, taxable_value: 1000, gst_rate: 18, cgst: 0, sgst: 0, igst: 180, cess: 0, line_total: 1180 }] as InvoiceItem[];
    const seller = { id: 1, name: 'Seller', gstin: '29AABCS1234F1ZN', state_code: '29', state_name: 'Karnataka', tax_regime: 'regular', registration_type: 'regular', einvoice_enabled: 1, address: 'Bengaluru 560001' } as Company;

    const noSellerPin = buildEInvoiceJson({ ...seller, address: 'Bengaluru, Karnataka' } as Company, inv, party, items);
    assert.equal(noSellerPin.ok, false);
    assert.match(noSellerPin.errors.join(' '), /Seller PIN/i);

    const noBuyerPin = buildEInvoiceJson(seller, inv, { ...party, address: 'Mumbai, Maharashtra' } as Party, items);
    assert.equal(noBuyerPin.ok, false);
    assert.match(noBuyerPin.errors.join(' '), /Buyer PIN/i);

    const valid = buildEInvoiceJson(seller, inv, party, items);
    assert.equal(valid.ok, true, valid.errors.join('; '));
    const valDtls = valid.json?.ValDtls as { OthChrg: number; TotInvVal: number };
    assert.equal(valDtls.OthChrg, 50);
    assert.equal(valDtls.TotInvVal, 1230);
    assert.equal((valid.json?.SellerDtls as { Pin: number }).Pin, 560001);
    assert.equal((valid.json?.BuyerDtls as { Pin: number }).Pin, 400001);
  });

  it('validates manual IRN as 64-char hex hash', () => {
    assert.equal(isValidIrn('a'.repeat(64)), true);
    assert.equal(isValidIrn('0123456789abcdef'.repeat(4)), true);
    assert.equal(isValidIrn('a'.repeat(63)), false);
    assert.equal(isValidIrn('a'.repeat(65)), false);
    assert.equal(isValidIrn('xyz-not-an-irn'), false);
    assert.equal(isValidIrn(''), false);
  });

  it('legacy global prefs never force TDS/TCS/RCM on; decimals/loyalty/low-stock stay per-company', () => {
    const store = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    };
    (globalThis as { window?: unknown }).window = {};
    try {
      // Legacy global prefs with tax features on (pre per-company era).
      store.set('vyparcraft_prefs_v1', JSON.stringify({ ...DEFAULT_VYAPAR_PREFS, enableTds: true, enableTcs: true, enableReverseCharge: true }));
      const inherited = getVyaparPrefs(7);
      assert.equal(inherited.enableTds, false);
      assert.equal(inherited.enableTcs, false);
      assert.equal(inherited.enableReverseCharge, false);
      // Explicit per-company opt-in still works.
      saveVyaparPrefs({ ...DEFAULT_VYAPAR_PREFS, enableTcs: true }, 7);
      assert.equal(getVyaparPrefs(7).enableTcs, true);
      assert.equal(getVyaparPrefs(8).enableTcs, false);

      // Decimals / loyalty / low-stock isolation between companies.
      setCompanyNumPref('vyparcraft_decimals', 0, 1);
      setCompanyNumPref('vyparcraft_decimals', 2, 2);
      setCompanyBoolPref('vyparcraft_party_loyalty', false, 1);
      setCompanyBoolPref('vyparcraft_party_loyalty', true, 2);
      setCompanyNumPref('vyparcraft_item_low_stock', 3, 1);
      setCompanyNumPref('vyparcraft_item_low_stock', 9, 2);
      assert.equal(getCompanyBoolPref('vyparcraft_party_loyalty', true, 1), false);
      assert.equal(getCompanyBoolPref('vyparcraft_party_loyalty', false, 2), true);
      assert.equal(getCompanyNumPref('vyparcraft_item_low_stock', 5, 1), 3);
      assert.equal(getCompanyNumPref('vyparcraft_item_low_stock', 5, 2), 9);

      setPrefsCompanyId(1);
      assert.ok(!formatINR(1234.56).includes('.'), `company 1 decimals=0, got ${formatINR(1234.56)}`);
      setPrefsCompanyId(2);
      assert.ok(formatINR(1234.56).includes('.56'), `company 2 decimals=2, got ${formatINR(1234.56)}`);
    } finally {
      setPrefsCompanyId(null);
      (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });
});

describe('GST law checks (place/time limits, composition, e-invoice, export/SEZ)', () => {
  const company = {
    id: 1, name: 'Test', gstin: '29AABCA1234F1Z5', state_code: '29', state_name: 'Karnataka',
    tax_regime: 'regular', registration_type: 'regular', address: 'Bengaluru 560001',
  } as Company;
  const walkIn = { id: 2, name: 'Walk-in', gstin: '', gst_treatment: 'unregistered' } as Party;
  const doc = (over: Partial<Invoice> & { party?: Party }): Invoice & { party?: Party; items: InvoiceItem[] } =>
    ({
      id: 1, company_id: 1, invoice_no: 'INV-1', doc_type: 'sale', invoice_date: '2026-12-01',
      party_id: 2, place_of_supply: '29', is_interstate: 0, subtotal: 10000, cgst_total: 900,
      sgst_total: 900, igst_total: 0, cess_total: 0, round_off: 0, grand_total: 11800,
      status: 'posted', irn: null, ack_no: null, eway_bill_no: null, notes: '', created_at: '',
      party: walkIn, items: [], ...over,
    }) as Invoice & { party?: Party; items: InvoiceItem[] };

  it('credit note s.34(2) deadline is 30 Nov following the FY of original supply', () => {
    assert.equal(creditNoteAdjustmentDeadline('2026-12-01'), '2027-11-30');
    assert.equal(creditNoteAdjustmentDeadline('2027-03-31'), '2027-11-30');
    assert.equal(creditNoteAdjustmentDeadline('2027-04-01'), '2028-11-30');
    assert.equal(isCreditNoteWithinTimeLimit('2027-11-30', '2026-12-01'), true);
    assert.equal(isCreditNoteWithinTimeLimit('2027-12-01', '2026-12-01'), false);
    const late = buildGstReturnSummary('2027-12', company, [
      doc({ doc_type: 'credit_note', invoice_no: 'CN-LATE', invoice_date: '2027-12-05', orig_invoice_no: 'INV-1', orig_invoice_date: '2026-12-01' }),
    ]);
    assert.ok(late.gstr1.errors.invoice.some((e) => /34\(2\)/.test(e.message)));
    const inTime = buildGstReturnSummary('2027-11', company, [
      doc({ doc_type: 'credit_note', invoice_no: 'CN-OK', invoice_date: '2027-11-30', orig_invoice_no: 'INV-1', orig_invoice_date: '2026-12-01' }),
    ]);
    assert.ok(!inTime.gstr1.errors.invoice.some((e) => /34\(2\)/.test(e.message)));
  });

  it('debit notes increase CDNR, HSN summary and GSTR-3B outward (were dropped)', () => {
    const regParty = { id: 3, name: 'Reg', gstin: '29AABCK4321L1ZG', gst_treatment: 'registered' } as Party;
    const sale = doc({ party: regParty, party_id: 3 });
    const dn = doc({
      id: 2, doc_type: 'debit_note', invoice_no: 'DN-1', party: regParty, party_id: 3,
      subtotal: 2000, cgst_total: 180, sgst_total: 180, grand_total: 2360,
      orig_invoice_no: 'INV-1', orig_invoice_date: '2026-12-01',
    });
    const ret = buildGstReturnSummary('2026-12', company, [sale, dn]);
    assert.equal(ret.gstr1.cdnr_count, 1);
    assert.equal(ret.gstr1.cdnr_taxable, 2000);
    assert.equal(ret.gstr3b.outward_taxable, 12000);
    assert.equal(ret.gstr3b.outward_cgst, 1080);
  });

  it('export (POS 96) is Export section, not B2C(L); B2C(L) recomputed from POS not stored flag', () => {
    const exp = buildGstReturnSummary('2026-12', company, [
      doc({ place_of_supply: '96', is_interstate: 1, subtotal: 200000, cgst_total: 0, sgst_total: 0, igst_total: 36000, grand_total: 236000 }),
    ]);
    assert.equal(exp.gstr1.export_count, 1);
    assert.equal(exp.gstr1.b2cl_count, 0);
    // Stored flag says intra-state but POS is another state: still B2C(L).
    const stale = buildGstReturnSummary('2026-12', company, [
      doc({ place_of_supply: '27', is_interstate: 0, subtotal: 127119, cgst_total: 0, sgst_total: 0, igst_total: 22881, grand_total: 150000 }),
    ]);
    assert.equal(stale.gstr1.b2cl_count, 1);
    assert.equal(isValidPlaceOfSupplyCode('96'), true);
    assert.equal(isValidPlaceOfSupplyCode('97'), true);
    assert.equal(isValidPlaceOfSupplyCode('99'), false);
    const badPos = buildGstReturnSummary('2026-12', company, [doc({ place_of_supply: '99' })]);
    assert.ok(badPos.gstr1.errors.invoice.some((e) => /Place of Supply code/.test(e.message)));
  });

  it('SEZ/export deemed inter-state IGST, LUT zero-rated, state codes normalised', () => {
    const line = [{ item_name: 'Goods', hsn_sac: '8471', qty: 1, rate: 10000, discount_pct: 0, gst_rate: 18, cess_rate: 0 }];
    const sezSameState = computeInvoiceTax('29', '29', 'regular', 'sale', line, { deemedInterstate: true });
    assert.equal(sezSameState.is_interstate, true);
    assert.equal(sezSameState.igst_total, 1800);
    assert.equal(sezSameState.cgst_total, 0);
    const lut = computeInvoiceTax('29', '96', 'regular', 'sale', line, { deemedInterstate: true, zeroRatedWithoutPayment: true });
    assert.equal(lut.igst_total, 0);
    assert.equal(lut.grand_total, 10000);
    const unpadded = computeInvoiceTax('7', '07', 'regular', 'sale', line);
    assert.equal(unpadded.is_interstate, false);
    assert.equal(unpadded.cgst_total, 900);
  });

  it('composition: inter-state sale and turnover above 1.5cr/50L flagged', () => {
    assert.equal(compositionTurnoverLimit(1), 15000000);
    assert.equal(compositionTurnoverLimit(5), 15000000);
    assert.equal(compositionTurnoverLimit(6), 5000000);
    const comp = { ...company, tax_regime: 'composition', registration_type: 'composition', composition_rate: 1, annual_turnover: 16000000 } as Company;
    const ret = buildGstReturnSummary('2026-12', comp, [
      doc({ place_of_supply: '27', is_interstate: 1, cgst_total: 0, sgst_total: 0, grand_total: 10000 }),
    ]);
    assert.ok(ret.gstr1.errors.invoice.some((e) => /inter-state/.test(e.message)));
    assert.ok(ret.gstr1.errors.business.some((e) => /composition limit/.test(e.message)));
    const svc = { ...comp, composition_rate: 6, annual_turnover: 5100000 } as Company;
    const ret2 = buildGstReturnSummary('2026-12', svc, [doc({ cgst_total: 0, sgst_total: 0, grand_total: 10000 })]);
    assert.ok(ret2.gstr1.errors.business.some((e) => /50,00,000/.test(e.message)));
  });

  it('e-invoice mandatory only above Rs 5cr; HSN 6 digits only above Rs 5cr', () => {
    assert.equal(isEinvoiceMandatory(50000000), false);
    assert.equal(isEinvoiceMandatory(50000001), true);
    assert.equal(minHsnDigits(50000000), 4);
    assert.equal(minHsnDigits(60000000), 6);
    const big = { ...company, annual_turnover: 60000000, einvoice_enabled: 0 } as Company;
    const ret = buildGstReturnSummary('2026-12', big, [
      doc({ items: [{ id: 1, invoice_id: 1, item_name: 'Mouse', hsn_sac: '8471', qty: 1, rate: 10000, discount_pct: 0, taxable_value: 10000, gst_rate: 18, cgst: 900, sgst: 900, igst: 0, cess: 0, line_total: 11800 }] as InvoiceItem[] }),
    ]);
    assert.ok(ret.gstr1.errors.business.some((e) => /e-invoicing is mandatory/.test(e.message)));
    assert.ok(ret.gstr1.errors.item.some((e) => /min 6 digits/.test(e.message)));
  });

  it('e-invoice SEZWOP when no tax paid; Buyer Stcd is GSTIN state, Pos is place of supply', () => {
    const sezParty = { id: 4, name: 'SEZ Unit', gstin: '29AABCS9999F1ZJ', gst_treatment: 'sez', state_code: '29', state_name: 'Karnataka', address: 'Bengaluru 560100' } as Party;
    const seller = { ...company, einvoice_enabled: 1 } as Company;
    const inv = doc({ party: sezParty, party_id: 4, place_of_supply: '27', is_interstate: 1, subtotal: 1000, cgst_total: 0, sgst_total: 0, igst_total: 0, grand_total: 1000 }) as Invoice;
    const items = [{ id: 1, invoice_id: 1, item_name: 'Goods', hsn_sac: '847160', qty: 1, rate: 1000, discount_pct: 0, taxable_value: 1000, gst_rate: 0, cgst: 0, sgst: 0, igst: 0, cess: 0, line_total: 1000 }] as InvoiceItem[];
    const res = buildEInvoiceJson(seller, inv, sezParty, items);
    assert.equal(res.ok, true, res.errors.join('; '));
    assert.equal((res.json?.TranDtls as { SupTyp: string }).SupTyp, 'SEZWOP');
    assert.equal((res.json?.BuyerDtls as { Stcd: string }).Stcd, '29');
    assert.equal((res.json?.BuyerDtls as { Pos: string }).Pos, '27');
  });
});
