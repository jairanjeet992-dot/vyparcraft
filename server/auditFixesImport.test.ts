// Audit fixes — real-life import scenarios:
//  1. E-commerce refund rows must become credit notes, never positive sales.
//  2. GST recon: blank supplier GSTIN never matches/claims; IMS-rejected
//     documents never match/claim; invoice "001" from different suppliers
//     is not a duplicate.
//  3. Bill/bank duplicates need supplier + date + amount + reference.
//  4. Missing GST rate / HSN is flagged blank/0, never guessed as 18%/8471.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { detectSettlementMapping, rowsToSettlement } from './ecommerce.ts';
import { makeDoc, reconcile, type ReconDoc } from './gstRecon.ts';
import { detectRegisterMapping, markRegisterDuplicates, rowsToRegisterBills } from './billImport.ts';
import {
  buildReviewRows,
  detectHeaderAndMapping,
  splitDelimitedText,
  tabularRowsToTxns,
  type EnrichContext,
} from './bankImport.ts';

const SUP_A = '29AABCN5544K1Z4'; // Nandi Wholesale Traders (Karnataka)
const SUP_B = '27AABCM1234K1ZM'; // Mehta Retail Mart (Maharashtra)

describe('audit fix 1: e-commerce refund becomes a credit note', () => {
  const SHEET = [
    ['Order ID', 'Order Date', 'Item Name', 'HSN', 'Quantity', 'Gross Amount', 'GST Rate', 'Commission Fee', 'TCS', 'Net Payout', 'Buyer State'],
    // Normal sale; marketplace prints the fee as a negative deduction.
    ['AMZ-5001', '05/12/2026', 'Thermal Printer', '8443', '1', '1180', '18', '-100', '0', '1080', 'Karnataka'],
    // Same order returned: gross and fee reversal are negative.
    ['AMZ-5001', '09/12/2026', 'Thermal Printer', '8443', '1', '-1180', '18', '-100', '0', '-1080', 'Karnataka'],
  ];

  it('negative -1180 refund row is a credit_note, not a +1180 sale', () => {
    const det = detectSettlementMapping(SHEET);
    const rows = rowsToSettlement(SHEET, det.headerIndex, det.mapping, { companyStateCode: '29' });
    assert.equal(rows.length, 2);

    const sale = rows[0];
    assert.equal(sale.doc_type, 'sale');
    assert.equal(sale.taxable, 1000);
    assert.equal(sale.total, 1180);
    assert.equal(sale.fees, 100); // fee deduction magnitude on a sale
    assert.equal(sale.selected, true);

    const refund = rows[1];
    assert.equal(refund.doc_type, 'credit_note');
    // Positive magnitudes, doc_type carries the sign (books convention).
    assert.equal(refund.taxable, 1000);
    assert.equal(refund.cgst, 90);
    assert.equal(refund.sgst, 90);
    assert.equal(refund.total, 1180);
    assert.equal(refund.fees, -100); // fee refunded by marketplace, not a new expense
    assert.equal(refund.selected, false); // held for review
    assert.ok(refund.warnings.some((w) => w.includes('CREDIT NOTE')));
    assert.ok(!refund.warnings.some((w) => w.includes('Net payout')));
  });

  it('negative taxable/tax cells also make a credit note', () => {
    const sheet = [
      ['Order ID', 'Order Date', 'Item Name', 'HSN', 'Taxable Value', 'CGST', 'SGST', 'Buyer State'],
      ['FK-77', '10/12/2026', 'Paper Roll', '4802', '-1000', '-90', '-90', 'Karnataka'],
    ];
    const det = detectSettlementMapping(sheet);
    const rows = rowsToSettlement(sheet, det.headerIndex, det.mapping, { companyStateCode: '29' });
    assert.equal(rows[0].doc_type, 'credit_note');
    assert.equal(rows[0].taxable, 1000);
    assert.equal(rows[0].total, 1180);
    assert.equal(rows[0].gst_rate, 18); // derived from tax amounts in sheet
    assert.equal(rows[0].selected, false);
  });
});

function portal(partial: Partial<ReconDoc>): ReconDoc {
  return makeDoc({ source: 'portal', supplier_gstin: SUP_A, supplier_name: 'Nandi', ...partial });
}
function books(partial: Partial<ReconDoc>): ReconDoc {
  return makeDoc({ source: 'books', supplier_gstin: SUP_A, supplier_name: 'Nandi', ...partial });
}

describe('audit fix 2: GST recon blank GSTIN / IMS rejected / duplicates', () => {
  it('blank GSTIN on both sides never matches and ITC is not claimable', () => {
    const res = reconcile(
      [portal({ supplier_gstin: '', supplier_name: '', invoice_no: '001', invoice_date: '2026-12-05', taxable_value: 1000, igst: 180 })],
      [books({ supplier_gstin: '', supplier_name: '', invoice_no: '001', invoice_date: '2026-12-05', taxable_value: 1000, igst: 180 })],
    );
    assert.equal(res.summary.matched, 0);
    assert.equal(res.summary.minor_diff, 0);
    assert.equal(res.summary.matched_tax, 0);
    for (const row of res.rows) {
      assert.notEqual(row.status, 'matched');
      assert.notEqual(row.itc_availability, 'claimable');
      assert.notEqual(row.ims.action, 'accept');
    }
    // Exact invoice+amount+date may be suggested for manual review only.
    assert.equal(res.rows[0].status, 'suggested');
    assert.equal(res.rows[0].itc_availability, 'hold');
    assert.ok(res.rows[0].checks.some((c) => c.includes('Supplier GSTIN missing')));
  });

  it('blank GSTIN with different dates stays fully unmatched', () => {
    const res = reconcile(
      [portal({ supplier_gstin: '', invoice_no: '001', invoice_date: '2026-12-05', taxable_value: 1000, igst: 180 })],
      [books({ supplier_gstin: '', invoice_no: '001', invoice_date: '2026-11-05', taxable_value: 1000, igst: 180 })],
    );
    assert.equal(res.summary.matched, 0);
    assert.equal(res.summary.suggested, 0);
    assert.equal(res.summary.missing_in_books, 1);
    assert.equal(res.summary.missing_in_portal, 1);
    assert.ok(res.rows.every((r) => r.itc_availability !== 'claimable'));
  });

  it('GSTIN on portal but blank in books does not match either', () => {
    const res = reconcile(
      [portal({ invoice_no: '001', invoice_date: '2026-12-05', taxable_value: 1000, igst: 180 })],
      [books({ supplier_gstin: '', invoice_no: '001', invoice_date: '2026-12-05', taxable_value: 1000, igst: 180 })],
    );
    assert.equal(res.summary.matched, 0);
    assert.ok(res.rows.every((r) => r.itc_availability !== 'claimable'));
  });

  it('IMS-rejected document in books is not matched and not claimable', () => {
    const res = reconcile(
      [portal({ invoice_no: 'INV-9', invoice_date: '2026-12-05', taxable_value: 1000, igst: 180, ims_action_in_file: 'Rejected' })],
      [books({ invoice_no: 'INV-9', invoice_date: '2026-12-05', taxable_value: 1000, igst: 180 })],
    );
    assert.equal(res.summary.matched, 0);
    assert.equal(res.summary.ims_rejected, 1);
    assert.equal(res.summary.matched_tax, 0);
    assert.equal(res.summary.not_to_claim_tax, 180);
    const row = res.rows[0];
    assert.equal(row.status, 'ims_rejected');
    assert.equal(row.itc_availability, 'not_to_claim');
    assert.equal(row.ims.action, 'reject');
    assert.ok(row.books); // paired for review, books entry is not lost
    assert.ok(row.checks.some((c) => c.includes('Rejected in IMS')));
  });

  it('IMS-rejected document without a books entry is ims_rejected, not missing_in_books', () => {
    const res = reconcile(
      [portal({ invoice_no: 'INV-10', invoice_date: '2026-12-05', taxable_value: 1000, igst: 180, ims_action_in_file: 'reject' })],
      [],
    );
    assert.equal(res.rows[0].status, 'ims_rejected');
    assert.equal(res.rows[0].itc_availability, 'not_to_claim');
    assert.equal(res.summary.missing_in_books, 0);
  });

  it('IMS-pending matched document holds ITC until accepted', () => {
    const res = reconcile(
      [portal({ invoice_no: 'INV-11', invoice_date: '2026-12-05', taxable_value: 1000, igst: 180, ims_action_in_file: 'pending' })],
      [books({ invoice_no: 'INV-11', invoice_date: '2026-12-05', taxable_value: 1000, igst: 180 })],
    );
    assert.equal(res.rows[0].status, 'matched');
    assert.equal(res.rows[0].itc_availability, 'hold');
  });

  it('invoice 001 from two different suppliers is not a duplicate; both match', () => {
    const res = reconcile(
      [
        portal({ invoice_no: '001', invoice_date: '2026-12-05', taxable_value: 1000, igst: 180 }),
        portal({ supplier_gstin: SUP_B, supplier_name: 'Mehta', invoice_no: '001', invoice_date: '2026-12-05', taxable_value: 1000, igst: 180 }),
      ],
      [
        books({ invoice_no: '001', invoice_date: '2026-12-05', taxable_value: 1000, igst: 180 }),
        books({ supplier_gstin: SUP_B, supplier_name: 'Mehta', invoice_no: '001', invoice_date: '2026-12-05', taxable_value: 1000, igst: 180 }),
      ],
    );
    assert.equal(res.summary.duplicate, 0);
    assert.equal(res.summary.matched, 2);
  });

  it('same supplier reusing 001 on another date for another amount is not a duplicate', () => {
    const res = reconcile(
      [
        portal({ invoice_no: '001', invoice_date: '2026-04-05', taxable_value: 1000, igst: 180 }),
        portal({ invoice_no: '001', invoice_date: '2026-12-05', taxable_value: 2000, igst: 360 }),
      ],
      [],
    );
    assert.equal(res.summary.duplicate, 0);
    assert.equal(res.summary.missing_in_books, 2);
  });

  it('same supplier + invoice + date + amount twice is a duplicate', () => {
    const res = reconcile(
      [
        portal({ invoice_no: '001', invoice_date: '2026-12-05', taxable_value: 1000, igst: 180 }),
        portal({ invoice_no: '001', invoice_date: '2026-12-05', taxable_value: 1000, igst: 180 }),
      ],
      [books({ invoice_no: '001', invoice_date: '2026-12-05', taxable_value: 1000, igst: 180 })],
    );
    assert.equal(res.summary.duplicate, 1);
    assert.equal(res.summary.matched, 1);
    const dup = res.rows.find((r) => r.status === 'duplicate');
    assert.equal(dup?.itc_availability, 'not_to_claim');
  });
});

const REGISTER_HEAD = ['Invoice No', 'Invoice Date', 'Party Name', 'GSTIN', 'Item', 'HSN', 'Qty', 'Rate', 'GST %', 'Taxable Value', 'CGST', 'SGST', 'IGST', 'Total'];

function registerBills(rows: string[][]) {
  const sheet = [REGISTER_HEAD, ...rows];
  const det = detectRegisterMapping(sheet);
  return rowsToRegisterBills(sheet, det.headerIndex, det.mapping, {
    defaultDocType: 'purchase',
    companyStateCode: '29',
  });
}

describe('audit fix 3: bill duplicate needs supplier + date + amount + number', () => {
  it('bill 001 from two different suppliers both import', () => {
    const bills = registerBills([
      ['001', '05/12/2026', 'Nandi Wholesale Traders', SUP_A, 'Thermal Printer', '8443', '1', '1000', '18', '1000', '90', '90', '0', '1180'],
      ['001', '05/12/2026', 'Mehta Retail Mart', SUP_B, 'POS Terminal', '8471', '1', '1000', '18', '1000', '0', '0', '180', '1180'],
    ]);
    assert.equal(bills.length, 2);
    // Even when supplier A's 001 is already in books, supplier B's 001 is not a duplicate.
    markRegisterDuplicates(bills, [
      {
        invoice_no: '001',
        doc_type: 'purchase',
        party_name: 'Nandi Wholesale Traders',
        party_gstin: SUP_A,
        invoice_date: '2026-12-05',
        grand_total: 1180,
      },
    ]);
    assert.ok(bills[0].duplicate?.includes('Already in books'));
    assert.equal(bills[0].selected, false);
    assert.equal(bills[1].duplicate, null);
    assert.equal(bills[1].selected, true);
  });

  it('same supplier + number but different date/amount is a warning, not a block', () => {
    const bills = registerBills([
      ['001', '05/12/2026', 'Nandi Wholesale Traders', SUP_A, 'Thermal Printer', '8443', '1', '2000', '18', '2000', '180', '180', '0', '2360'],
    ]);
    markRegisterDuplicates(bills, [
      {
        invoice_no: '001',
        doc_type: 'purchase',
        party_name: 'Nandi Wholesale Traders',
        party_gstin: SUP_A,
        invoice_date: '2026-04-05',
        grand_total: 1180,
      },
    ]);
    assert.equal(bills[0].duplicate, null);
    assert.equal(bills[0].selected, true);
    assert.ok(bills[0].warnings.some((w) => w.includes('Possible duplicate')));
  });
});

const EMPTY_CTX: EnrichContext = { learned: [], parties: [], keywordRules: [], existing: [] };

function bankRows(csv: string, ctx: EnrichContext = EMPTY_CTX) {
  const split = splitDelimitedText(csv);
  assert.ok(split, 'expected tabular text');
  const det = detectHeaderAndMapping(split.rows);
  const extract = tabularRowsToTxns(split.rows, det.headerIndex, det.mapping, det.preamble);
  return buildReviewRows(extract, ctx);
}

describe('audit fix 3: bank duplicate needs party + date + amount + reference', () => {
  const HEAD = 'Date,Narration,Ref No,Debit,Credit,Balance';

  it('same party, same amount, same day, different UTR = two real payments', () => {
    const rows = bankRows(
      [
        HEAD,
        '05/12/2026,UPI/DR/512300000001/SHREE TRADERS,UTR111111111,5000.00,,95000.00',
        '05/12/2026,UPI/DR/512300000002/SHREE TRADERS,UTR222222222,5000.00,,90000.00',
      ].join('\n'),
    );
    assert.equal(rows.length, 2);
    assert.equal(rows[0].duplicate_of, null);
    assert.equal(rows[1].duplicate_of, null);
    assert.equal(rows[1].selected, true);
  });

  it('same reference repeated is a duplicate', () => {
    const rows = bankRows(
      [
        HEAD,
        '05/12/2026,UPI/DR/512300000001/SHREE TRADERS,UTR111111111,5000.00,,95000.00',
        '05/12/2026,UPI/DR/512300000001/SHREE TRADERS,UTR111111111,5000.00,,95000.00',
      ].join('\n'),
    );
    assert.equal(rows[1].duplicate_of, 1);
    assert.equal(rows[1].selected, false);
  });

  it('already-in-books: different reference is a different transaction', () => {
    const csv = [HEAD, '05/12/2026,UPI/DR/512300000002/SHREE TRADERS,UTR222222222,5000.00,,90000.00'].join('\n');
    const differentRef = bankRows(csv, {
      ...EMPTY_CTX,
      existing: [
        {
          date: '2026-12-05',
          amount: 5000,
          direction: 'debit',
          label: 'Shree Traders',
          narration: 'Part payment',
          source: 'Payment PAY-1 (Shree Traders)',
          ref_no: 'UTR111111111',
        },
      ],
    });
    assert.equal(differentRef[0].already_in_books, null);
    assert.equal(differentRef[0].selected, true);

    const sameRef = bankRows(csv, {
      ...EMPTY_CTX,
      existing: [
        {
          date: '2026-12-05',
          amount: 5000,
          direction: 'debit',
          label: 'Shree Traders',
          narration: 'Part payment',
          source: 'Payment PAY-1 (Shree Traders)',
          ref_no: 'UTR222222222',
        },
      ],
    });
    assert.ok(sameRef[0].already_in_books?.includes('PAY-1'));
    assert.equal(sameRef[0].selected, false);
  });
});

describe('audit fix 4: missing GST rate / HSN is flagged, never guessed', () => {
  it('bill without GST rate or HSN: 0%, blank HSN, held unselected', () => {
    const bills = registerBills([
      ['B-1', '05/12/2026', 'Nandi Wholesale Traders', SUP_A, 'Widget', '', '1', '1000', '', '1000', '', '', '', ''],
    ]);
    const bill = bills[0];
    assert.equal(bill.lines[0].gst_rate, 0);
    assert.equal(bill.lines[0].hsn_sac, '');
    assert.equal(bill.grand_total, 1000); // not 1180 from an invented 18%
    assert.equal(bill.selected, false);
    assert.ok(bill.warnings.some((w) => w.includes('GST rate not in file')));
    assert.ok(bill.warnings.some((w) => w.includes('HSN/SAC is missing')));
  });

  it('bill with tax amounts but no rate column: rate derived from file, not guessed', () => {
    const bills = registerBills([
      ['B-2', '05/12/2026', 'Nandi Wholesale Traders', SUP_A, 'Thermal Printer', '8443', '1', '1000', '', '1000', '90', '90', '0', '1180'],
    ]);
    assert.equal(bills[0].lines[0].gst_rate, 18);
    assert.equal(bills[0].grand_total, 1180);
    assert.equal(bills[0].selected, true);
    assert.ok(!bills[0].warnings.some((w) => w.includes('GST rate not in file')));
  });

  it('bill with only total + tax amounts: taxable and rate worked out from file', () => {
    const bills = registerBills([
      ['B-3', '05/12/2026', 'Nandi Wholesale Traders', SUP_A, 'Thermal Printer', '8443', '1', '', '', '', '90', '90', '0', '1180'],
    ]);
    assert.equal(bills[0].taxable_total, 1000);
    assert.equal(bills[0].lines[0].gst_rate, 18);
    assert.equal(bills[0].grand_total, 1180);
  });

  it('settlement row without GST rate: 0% and held, total not inflated', () => {
    const sheet = [
      ['Order ID', 'Order Date', 'Item Name', 'HSN', 'Gross Amount', 'Buyer State'],
      ['AMZ-9', '05/12/2026', 'Widget', '8471', '1180', 'Karnataka'],
    ];
    const det = detectSettlementMapping(sheet);
    const rows = rowsToSettlement(sheet, det.headerIndex, det.mapping, { companyStateCode: '29' });
    assert.equal(rows[0].gst_rate, 0);
    assert.equal(rows[0].total, 1180);
    assert.equal(rows[0].selected, false);
    assert.ok(rows[0].warnings.some((w) => w.includes('GST rate not in sheet')));
  });

  it('settlement row without HSN: blank, not 8471, held unselected', () => {
    const sheet = [
      ['Order ID', 'Order Date', 'Item Name', 'Gross Amount', 'GST Rate', 'Buyer State'],
      ['AMZ-10', '05/12/2026', 'Widget', '1180', '18', 'Karnataka'],
    ];
    const det = detectSettlementMapping(sheet);
    const rows = rowsToSettlement(sheet, det.headerIndex, det.mapping, { companyStateCode: '29' });
    assert.equal(rows[0].hsn_sac, '');
    assert.equal(rows[0].selected, false);
    assert.ok(rows[0].warnings.some((w) => w.includes('HSN/SAC is missing')));
  });
});
