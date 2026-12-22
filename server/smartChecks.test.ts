import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  cashWarnings,
  cashWithdrawalWarnings,
  chequeBounces,
  detectTdsMapping,
  matchTdsCredits,
  monthEndChecklist,
  rowsToTdsCredits,
} from './smartChecks.ts';

const SHEET_26AS = [
  ['Name of Deductor', 'TAN of Deductor', 'Section', 'Date of Payment', 'Amount Paid/Credited', 'TDS Deducted'],
  ['Kaveri Retail Solutions', 'BLRK12345A', '194C', '05/12/2026', '100000', '1000'],
  ['Unknown Payer Ltd', 'MUMU98765B', '194J', '10/12/2026', '50000', '5000'],
];

describe('26AS/AIS import + books match (Phase 5)', () => {
  it('auto-detects 26AS columns and reads credits', () => {
    const det = detectTdsMapping(SHEET_26AS);
    assert.equal(det.confident, true);
    const credits = rowsToTdsCredits(SHEET_26AS, det.headerIndex, det.mapping);
    assert.equal(credits.length, 2);
    assert.equal(credits[0].deductor_tan, 'BLRK12345A');
    assert.equal(credits[0].credit_date, '2026-12-05');
    assert.equal(credits[0].amount_paid, 100000);
    assert.equal(credits[0].tds_amount, 1000);
  });

  it('matches credits to books by amount + party, flags unmatched', () => {
    const det = detectTdsMapping(SHEET_26AS);
    const credits = rowsToTdsCredits(SHEET_26AS, det.headerIndex, det.mapping);
    const result = matchTdsCredits(credits, [
      { ref: 'INV-9', date: '2026-12-04', party_name: 'Kaveri Retail Solutions', taxable: 100000, total: 118000 },
    ]);
    assert.equal(result.rows[0].status, 'matched');
    assert.equal(result.rows[0].matched_ref, 'INV-9');
    assert.equal(result.rows[1].status, 'unmatched');
    assert.equal(result.summary.total_tds, 6000);
    assert.equal(result.summary.unmatched_tds, 5000);
  });

  it('amount-only match is marked possible, not matched', () => {
    const det = detectTdsMapping(SHEET_26AS);
    const credits = rowsToTdsCredits(SHEET_26AS, det.headerIndex, det.mapping);
    const result = matchTdsCredits([credits[1]], [
      { ref: 'INV-10', date: '2026-12-09', party_name: 'Somebody Else', taxable: 50000, total: 59000 },
    ]);
    assert.equal(result.rows[0].status, 'possible');
  });
});

describe('cash and cheque warnings (Phase 5)', () => {
  it('flags 269ST single + aggregate and 40A(3) cash payments/expenses', () => {
    const warnings = cashWarnings(
      [
        { payment_no: 'P1', payment_type: 'in', payment_date: '2026-12-05', party_name: 'Big Buyer', mode: 'cash', amount: 250000 },
        { payment_no: 'P2', payment_type: 'in', payment_date: '2026-12-06', party_name: 'Split Buyer', mode: 'cash', amount: 120000 },
        { payment_no: 'P3', payment_type: 'in', payment_date: '2026-12-06', party_name: 'Split Buyer', mode: 'cash', amount: 90000 },
        { payment_no: 'P4', payment_type: 'out', payment_date: '2026-12-07', party_name: 'Supplier', mode: 'cash', amount: 15000 },
        { payment_no: 'P5', payment_type: 'in', payment_date: '2026-12-07', party_name: 'Bank Buyer', mode: 'bank', amount: 500000 },
      ],
      [{ expense_date: '2026-12-08', category: 'Rent', vendor_name: 'Landlord', amount: 20000, payment_mode: 'cash' }],
    );
    const codes = warnings.map((w) => w.code);
    assert.ok(codes.includes('269ST_SINGLE'));
    assert.ok(codes.includes('269ST_AGGREGATE'));
    assert.ok(codes.includes('40A3_PAYMENT'));
    assert.ok(codes.includes('40A3_EXPENSE'));
    assert.equal(warnings.length, 4); // bank receipt not flagged
  });

  it('finds cheque bounces and 194N withdrawal levels in bank rows', () => {
    const rows = [
      { date: '2026-12-05', narration: 'CHQ RETURN 123456 INSUFFICIENT FUNDS', debit: 50000, credit: 0, cheque_no: '123456' },
      { date: '2026-12-06', narration: 'UPI RECEIPT SHARMA', debit: 0, credit: 5000 },
      { date: '2026-12-07', narration: 'ATM CASH WITHDRAWAL', debit: 1500000, credit: 0 },
      { date: '2026-12-08', narration: 'CASH WITHDRAWAL SELF', debit: 800000, credit: 0 },
    ];
    const bounces = chequeBounces(rows);
    assert.equal(bounces.length, 1);
    assert.equal(bounces[0].amount, 50000);
    const withdrawals = cashWithdrawalWarnings(rows);
    assert.equal(withdrawals.length, 1);
    assert.equal(withdrawals[0].code, '194N_20L');
    assert.equal(withdrawals[0].amount, 2300000);
  });
});

describe('month-end checklist (Phase 5)', () => {
  it('marks pending bank/2B/docs and warnings for stock, drafts, balances', () => {
    const items = monthEndChecklist({
      period: '2026-12',
      bankStatementImported: false,
      recon2bStatus: 'pending',
      docsPending: ['Purchase bills'],
      negativeStock: [{ name: 'Printer', stock_qty: -2 }],
      draftInvoices: 1,
      topReceivables: [{ party_name: 'Kaveri Retail', balance: 11800 }],
      overdueNotices: 1,
      cashWarningCount: 2,
      chequeBounceCount: 1,
    });
    const byKey = Object.fromEntries(items.map((i) => [i.key, i.status]));
    assert.equal(byKey.bank_recon, 'pending');
    assert.equal(byKey.recon_2b, 'pending');
    assert.equal(byKey.documents, 'pending');
    assert.equal(byKey.negative_stock, 'warn');
    assert.equal(byKey.draft_invoices, 'warn');
    assert.equal(byKey.party_balances, 'warn');
    assert.equal(byKey.notices, 'warn');
    assert.equal(byKey.cash_checks, 'warn');
  });

  it('all-done month shows done everywhere', () => {
    const items = monthEndChecklist({
      period: '2026-12',
      bankStatementImported: true,
      recon2bStatus: 'filed',
      docsPending: [],
      negativeStock: [],
      draftInvoices: 0,
      topReceivables: [],
      overdueNotices: 0,
      cashWarningCount: 0,
      chequeBounceCount: 0,
    });
    assert.ok(items.every((i) => i.status === 'done'));
  });
});
