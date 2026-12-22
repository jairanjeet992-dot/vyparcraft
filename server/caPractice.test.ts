import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { defaultChecklist, dueDatesForCompany, validateGstr, whatsappDocRequestTemplate } from './caPractice.ts';
import type { Company, Invoice, InvoiceItem, Party } from '../src/types.ts';

const TODAY = '2026-12-22';

describe('due-date calendar (Phase 4)', () => {
  it('monthly regular company gets GSTR-1 11th and GSTR-3B 20th', () => {
    const dues = dueDatesForCompany({ registration_type: 'regular', gst_filing_frequency: 'monthly' }, TODAY, 2);
    const gstr1Dec = dues.find((d) => d.type === 'GSTR1' && d.period_label === 'Dec 2026');
    const gstr3bDec = dues.find((d) => d.type === 'GSTR3B' && d.period_label === 'Dec 2026');
    assert.equal(gstr1Dec?.due_date, '2027-01-11');
    assert.equal(gstr3bDec?.due_date, '2027-01-20');
    // November GSTR-3B (due 20 Dec) is overdue on 22 Dec.
    const nov3b = dues.find((d) => d.type === 'GSTR3B' && d.period_label === 'Nov 2026');
    assert.equal(nov3b?.status, 'overdue');
    assert.equal(nov3b?.days_left, -2);
  });

  it('QRMP company gets quarterly dates, composition gets CMP-08, unregistered gets no GST', () => {
    const qrmp = dueDatesForCompany({ registration_type: 'regular', gst_filing_frequency: 'quarterly' }, TODAY, 3);
    assert.ok(qrmp.some((d) => d.type === 'GSTR1' && d.due_date === '2027-01-13'));
    assert.ok(qrmp.some((d) => d.type === 'GSTR3B' && d.due_date === '2027-01-22'));
    assert.ok(!qrmp.some((d) => d.type === 'GSTR1' && d.due_date === '2027-01-11'));

    const comp = dueDatesForCompany({ registration_type: 'composition' }, TODAY, 3);
    assert.ok(comp.some((d) => d.type === 'CMP08' && d.due_date === '2027-01-18'));
    assert.ok(!comp.some((d) => d.type === 'GSTR3B'));

    const unreg = dueDatesForCompany({ registration_type: 'unregistered', advance_tax_applicable: 0 }, TODAY, 3);
    assert.equal(unreg.length, 0);
  });

  it('TDS payment on 7th and advance tax instalments appear only when applicable', () => {
    const withTds = dueDatesForCompany({ registration_type: 'regular', tds_enabled: 1 }, TODAY, 2);
    assert.ok(withTds.some((d) => d.type === 'TDS_PAY' && d.due_date === '2027-01-07' && d.period_label === 'Dec 2026'));
    assert.ok(withTds.some((d) => d.type === 'ADVANCE_TAX' && d.due_date === '2026-12-15'));
    const without = dueDatesForCompany({ registration_type: 'regular', tds_enabled: 0, advance_tax_applicable: 0 }, TODAY, 2);
    assert.ok(!without.some((d) => d.type.startsWith('TDS')));
    assert.ok(!without.some((d) => d.type === 'ADVANCE_TAX'));
  });
});

describe('document checklist + WhatsApp template (Phase 4)', () => {
  it('checklist follows registration type and TDS setting', () => {
    const regular = defaultChecklist({ registration_type: 'regular', tds_enabled: 1 }).map((d) => d.doc_key);
    assert.ok(regular.includes('gstr2b'));
    assert.ok(regular.includes('tds'));
    const unreg = defaultChecklist({ registration_type: 'unregistered' }).map((d) => d.doc_key);
    assert.ok(!unreg.includes('gstr2b'));
    assert.ok(!unreg.includes('tds'));
  });

  it('template lists pending documents and the next due date, sends nothing', () => {
    const text = whatsappDocRequestTemplate({
      companyName: 'Kaveri Retail',
      period: '2026-12',
      pendingLabels: ['Purchase bills', 'Bank statement'],
      nextDue: { label: 'GSTR-1 (outward supplies)', due_date: '2027-01-11' },
    });
    assert.ok(text.includes('Kaveri Retail'));
    assert.ok(text.includes('Dec 2026'));
    assert.ok(text.includes('1. Purchase bills'));
    assert.ok(text.includes('2027-01-11'));
    const done = whatsappDocRequestTemplate({ companyName: 'X', period: '2026-12', pendingLabels: [] });
    assert.ok(done.includes('All documents received'));
  });
});

function makeCompany(patch: Partial<Company> = {}): Company {
  return {
    id: 1, name: 'Sample Traders', gstin: '29AABCA0000A1Z5', state_code: '29', state_name: 'Karnataka',
    tax_regime: 'regular', registration_type: 'regular', fy_start: '2026-04-01', address: '', phone: '', email: '',
    created_at: '', einvoice_enabled: 0, cess_enabled: 0, ...patch,
  } as Company;
}

function makeInvoice(patch: Partial<Invoice> & { party?: Party; items?: InvoiceItem[] } = {}): Invoice & { party?: Party; items: InvoiceItem[] } {
  const party: Party = {
    id: 1, company_id: 1, name: 'Kaveri Retail', type: 'customer', gstin: '29AABCK4321L1Z2',
    gst_treatment: 'registered', state_code: '29', state_name: 'Karnataka', phone: '', email: '', address: '',
    opening_balance: 0, created_at: '',
  };
  const item: InvoiceItem = {
    id: 1, invoice_id: 1, item_id: null, item_name: 'Printer', hsn_sac: '8443', qty: 1, rate: 10000,
    discount_pct: 0, taxable_value: 10000, gst_rate: 18, cgst: 900, sgst: 900, igst: 0, cess: 0, cess_rate: 0, line_total: 11800,
  };
  return {
    id: 1, company_id: 1, invoice_no: 'INV-1', doc_type: 'sale', invoice_date: '2026-12-05', party_id: 1,
    place_of_supply: '29', is_interstate: 0, subtotal: 10000, cgst_total: 900, sgst_total: 900, igst_total: 0,
    cess_total: 0, round_off: 0, additional_charges: 0, grand_total: 11800, status: 'posted', irn: null,
    ack_no: null, eway_bill_no: null, notes: '', created_at: '', party, items: [item], ...patch,
  } as Invoice & { party?: Party; items: InvoiceItem[] };
}

describe('GSTR validation (Phase 4)', () => {
  it('clean invoice passes with score 100', () => {
    const res = validateGstr(makeCompany(), [makeInvoice()], '2026-12', TODAY);
    assert.equal(res.issues.length, 0);
    assert.equal(res.score, 100);
  });

  it('catches bad GSTIN, B2B without GSTIN, HSN missing, tax and total mismatch', () => {
    const badGstin = makeInvoice({
      invoice_no: 'INV-2',
      party: { ...makeInvoice().party!, gstin: '29SHORT' },
      items: [{ ...makeInvoice().items[0], hsn_sac: '' }],
    });
    const noGstin = makeInvoice({
      id: 2, invoice_no: 'INV-3',
      party: { ...makeInvoice().party!, gstin: '' },
    });
    const taxMismatch = makeInvoice({
      id: 3, invoice_no: 'INV-4', cgst_total: 100, sgst_total: 100, grand_total: 99999,
      items: [{ ...makeInvoice().items[0], cgst: 100, sgst: 100 }],
    });
    const res = validateGstr(makeCompany(), [badGstin, noGstin, taxMismatch], '2026-12', TODAY);
    const codes = res.issues.map((i) => i.code);
    assert.ok(codes.includes('GSTIN_INVALID'));
    assert.ok(codes.includes('HSN_MISSING'));
    assert.ok(codes.includes('B2B_NO_GSTIN'));
    assert.ok(codes.includes('TAX_MISMATCH'));
    assert.ok(codes.includes('TOTAL_MISMATCH'));
    assert.ok(res.summary.fail >= 3);
    assert.ok(res.score < 100);
  });

  it('catches POS/tax split, duplicates, credit note without original, ITC risk', () => {
    const wrongSplit = makeInvoice({ invoice_no: 'INV-5', place_of_supply: '27' }); // CGST+SGST but inter-state
    const dupA = makeInvoice({ id: 4, invoice_no: 'INV-6' });
    const dupB = makeInvoice({ id: 5, invoice_no: 'INV-6' });
    const note = makeInvoice({ id: 6, invoice_no: 'CN-1', doc_type: 'credit_note', orig_invoice_no: '' });
    const purchase = makeInvoice({
      id: 7, invoice_no: 'PUR-1', doc_type: 'purchase',
      party: { ...makeInvoice().party!, name: 'Local Supplier', gstin: '', gst_treatment: 'unregistered' },
    });
    const res = validateGstr(makeCompany(), [wrongSplit, dupA, dupB, note, purchase], '2026-12', TODAY);
    const codes = res.issues.map((i) => i.code);
    assert.ok(codes.includes('POS_TAX_SPLIT'));
    assert.ok(codes.includes('DUPLICATE_NUMBER'));
    assert.ok(codes.includes('NOTE_NO_ORIGINAL'));
    assert.ok(codes.includes('ITC_NO_SUPPLIER_GSTIN'));
  });
});
