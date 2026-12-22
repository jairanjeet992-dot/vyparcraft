import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTallyCombinedXml,
  buildTallyMastersXml,
  buildTallyVouchersXml,
  invoiceToTallyVoucher,
  parseTallyXml,
  paymentToTallyVoucher,
} from './tally.ts';
import { detectSettlementMapping, rowsToSettlement, stateCodeFromText } from './ecommerce.ts';

const PARTIES = [
  { name: 'Kaveri Retail & Co', type: 'customer', gstin: '29AABCK4321L1Z2', state_name: 'Karnataka', opening_balance: 0 },
  { name: 'Nandi Wholesale Traders', type: 'supplier', gstin: '29AABCN5544K1Z7', state_name: 'Karnataka', opening_balance: 0 },
];
const ITEMS = [{ name: 'Thermal Printer', hsn_sac: '8443', unit: 'PCS', gst_rate: 18, sale_price: 6500 }];
const SALE = {
  invoice_no: 'INV-1',
  doc_type: 'sale',
  invoice_date: '2026-12-05',
  party_name: 'Kaveri Retail & Co',
  subtotal: 10000,
  cgst_total: 900,
  sgst_total: 900,
  igst_total: 0,
  cess_total: 0,
  grand_total: 11800,
  notes: 'December sale',
  items: [{ item_name: 'Thermal Printer', qty: 2, rate: 5000, taxable_value: 10000 }],
};

describe('Tally XML export (Phase 3)', () => {
  it('builds masters with party ledgers, GSTIN, stock item HSN and GST rates', () => {
    const xml = buildTallyMastersXml('Sample Traders', PARTIES, ITEMS);
    assert.ok(xml.includes('<REPORTNAME>All Masters</REPORTNAME>'));
    assert.ok(xml.includes('Sundry Debtors'));
    assert.ok(xml.includes('Sundry Creditors'));
    assert.ok(xml.includes('<PARTYGSTIN>29AABCK4321L1Z2</PARTYGSTIN>'));
    assert.ok(xml.includes('Kaveri Retail &amp; Co'));
    assert.ok(xml.includes('<HSNCODE>8443</HSNCODE>'));
    assert.ok(xml.includes('<GSTRATE>18</GSTRATE>'));
  });

  it('sale voucher entries balance to zero with Tally sign convention', () => {
    const v = invoiceToTallyVoucher(SALE);
    assert.equal(v.voucher_type, 'Sales');
    const sum = v.entries.reduce((s, e) => s + e.amount, 0);
    assert.equal(Math.round(sum * 100) / 100, 0);
    assert.equal(v.entries[0].amount, -11800); // party debit = negative in Tally
    assert.ok(v.entries.some((e) => e.ledger === 'CGST' && e.amount === 900));
    const xml = buildTallyVouchersXml('Sample Traders', [v, paymentToTallyVoucher({
      payment_no: 'PAY-1', payment_type: 'in', payment_date: '2026-12-10',
      party_name: 'Kaveri Retail & Co', mode: 'bank', amount: 11800, notes: '',
    })]);
    assert.ok(xml.includes('VCHTYPE="Sales"'));
    assert.ok(xml.includes('VCHTYPE="Receipt"'));
    assert.ok(xml.includes('<DATE>20261205</DATE>'));
    assert.ok(xml.includes('<STOCKITEMNAME>Thermal Printer</STOCKITEMNAME>'));
  });

  it('purchase voucher credits the supplier', () => {
    const v = invoiceToTallyVoucher({ ...SALE, doc_type: 'purchase', invoice_no: 'PUR-1', party_name: 'Nandi Wholesale Traders' });
    assert.equal(v.voucher_type, 'Purchase');
    assert.equal(v.entries[0].amount, 11800);
    assert.ok(v.entries.some((e) => e.ledger === 'Purchase A/c' && e.amount === -10000));
  });
});

describe('Tally XML import (Phase 3)', () => {
  it('round-trips exported masters and vouchers', () => {
    const xml = buildTallyCombinedXml('Sample Traders', PARTIES, ITEMS, [invoiceToTallyVoucher(SALE)]);
    const parsed = parseTallyXml(xml);
    const kaveri = parsed.ledgers.find((l) => l.name === 'Kaveri Retail & Co');
    assert.equal(kaveri?.kind, 'customer');
    assert.equal(kaveri?.gstin, '29AABCK4321L1Z2');
    const nandi = parsed.ledgers.find((l) => l.name === 'Nandi Wholesale Traders');
    assert.equal(nandi?.kind, 'supplier');
    const item = parsed.stock_items.find((i) => i.name === 'Thermal Printer');
    assert.equal(item?.hsn_sac, '8443');
    assert.equal(item?.gst_rate, 18);
    assert.equal(parsed.vouchers.length, 1);
    const v = parsed.vouchers[0];
    assert.equal(v.kind, 'invoice');
    assert.equal(v.doc_type, 'sale');
    assert.equal(v.number, 'INV-1');
    assert.equal(v.date, '2026-12-05');
    assert.equal(v.taxable, 10000);
    assert.equal(v.cgst, 900);
    assert.equal(v.total, 11800);
    assert.equal(v.lines[0].item_name, 'Thermal Printer');
  });

  it('marks journal vouchers unsupported and reads receipt payments', () => {
    const xml = `<ENVELOPE><BODY><IMPORTDATA><REQUESTDATA>
      <TALLYMESSAGE><VOUCHER VCHTYPE="Journal"><DATE>20261201</DATE><VOUCHERNUMBER>JV-1</VOUCHERNUMBER>
      <ALLLEDGERENTRIES.LIST><LEDGERNAME>Rent</LEDGERNAME><AMOUNT>-5000</AMOUNT></ALLLEDGERENTRIES.LIST>
      <ALLLEDGERENTRIES.LIST><LEDGERNAME>Cash</LEDGERNAME><AMOUNT>5000</AMOUNT></ALLLEDGERENTRIES.LIST>
      </VOUCHER></TALLYMESSAGE>
      <TALLYMESSAGE><VOUCHER VCHTYPE="Receipt"><DATE>20261202</DATE><VOUCHERNUMBER>RC-1</VOUCHERNUMBER>
      <PARTYLEDGERNAME>Kaveri Retail</PARTYLEDGERNAME>
      <ALLLEDGERENTRIES.LIST><LEDGERNAME>Bank</LEDGERNAME><AMOUNT>-7000</AMOUNT></ALLLEDGERENTRIES.LIST>
      <ALLLEDGERENTRIES.LIST><LEDGERNAME>Kaveri Retail</LEDGERNAME><AMOUNT>7000</AMOUNT></ALLLEDGERENTRIES.LIST>
      </VOUCHER></TALLYMESSAGE>
    </REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
    const parsed = parseTallyXml(xml);
    assert.equal(parsed.vouchers[0].kind, 'unsupported');
    assert.equal(parsed.vouchers[0].selected, false);
    assert.equal(parsed.vouchers[1].kind, 'payment');
    assert.equal(parsed.vouchers[1].payment_type, 'in');
    assert.equal(parsed.vouchers[1].total, 7000);
  });
});

describe('e-commerce settlement import (Phase 3)', () => {
  const SHEET = [
    ['Order ID', 'Order Date', 'Item Name', 'HSN', 'Quantity', 'Gross Amount', 'Discount', 'GST Rate', 'Commission Fee', 'TCS', 'Net Payout', 'Buyer State'],
    ['AMZ-1001', '05/12/2026', 'Thermal Printer', '8443', '1', '11800', '0', '18', '1180', '118', '10502', 'Karnataka'],
    ['AMZ-1002', '06/12/2026', 'Paper Roll', '4802', '2', '1120', '0', '12', '100', '10', '1010', 'Maharashtra'],
  ];

  it('auto-detects settlement columns and derives taxable + tax split', () => {
    const det = detectSettlementMapping(SHEET);
    assert.equal(det.confident, true);
    const rows = rowsToSettlement(SHEET, det.headerIndex, det.mapping, { companyStateCode: '29' });
    assert.equal(rows.length, 2);
    assert.equal(rows[0].taxable, 10000);
    assert.equal(rows[0].cgst, 900);
    assert.equal(rows[0].sgst, 900);
    assert.equal(rows[0].total, 11800);
    assert.equal(rows[0].fees, 1180);
    assert.ok(!rows[0].warnings.some((w) => w.includes('Net payout')));
    // Inter-state buyer -> IGST
    assert.equal(rows[1].place_of_supply, '27');
    assert.equal(rows[1].igst, 120);
    assert.equal(rows[1].cgst, 0);
  });

  it('warns when net payout does not match and buyer state is missing', () => {
    const sheet = [
      ['Order ID', 'Date', 'Gross Amount', 'GST %', 'Fees', 'Net Payout'],
      ['FK-1', '2026-12-05', '1180', '18', '100', '500'],
    ];
    const det = detectSettlementMapping(sheet);
    const rows = rowsToSettlement(sheet, det.headerIndex, det.mapping, { companyStateCode: '29' });
    assert.equal(rows.length, 1);
    assert.ok(rows[0].warnings.some((w) => w.includes('Net payout')));
    assert.ok(rows[0].warnings.some((w) => w.includes('Buyer state')));
    assert.ok(rows[0].warnings.some((w) => w.includes('HSN')));
  });

  it('reads state codes from names, codes and GSTINs', () => {
    assert.equal(stateCodeFromText('Maharashtra'), '27');
    assert.equal(stateCodeFromText('29'), '29');
    assert.equal(stateCodeFromText('27AABCM1234K1Z8'), '27');
    assert.equal(stateCodeFromText(''), '');
  });
});
