// Phase 5 — Smart checks: 26AS/AIS TDS credit import + books match,
// large-cash warnings (269ST / 40A(3) / 194N), cheque bounce list from bank
// import rows, and an auto month-end checklist. Pure functions; DB and
// endpoints live in index.ts. Warnings are flags for review, not legal advice.

import { round2 } from './gstEngine.ts';
import { parseAmountCell, parseBankDate } from './bankImport.ts';

// ---------------------------------------------------------------------------
// 26AS / AIS TDS credits
// ---------------------------------------------------------------------------

export type TdsField =
  | 'deductor_name'
  | 'deductor_tan'
  | 'section'
  | 'credit_date'
  | 'amount_paid'
  | 'tds_amount'
  | 'ignore';

export const TDS_FIELDS: Array<{ field: TdsField; label: string }> = [
  { field: 'deductor_name', label: 'Deductor Name' },
  { field: 'deductor_tan', label: 'Deductor TAN' },
  { field: 'section', label: 'TDS Section (194C, 194J…)' },
  { field: 'credit_date', label: 'Date of Payment / Credit' },
  { field: 'amount_paid', label: 'Amount Paid / Credited' },
  { field: 'tds_amount', label: 'TDS Deducted' },
  { field: 'ignore', label: 'Ignore this column' },
];

export type TdsMapping = Record<string, TdsField>;

const TDS_SYNONYMS: Array<{ field: TdsField; patterns: RegExp[] }> = [
  { field: 'deductor_tan', patterns: [/tan/] },
  { field: 'deductor_name', patterns: [/deductor/, /payer/, /^name$/] },
  { field: 'section', patterns: [/section/, /^sec$/] },
  { field: 'credit_date', patterns: [/date/] },
  { field: 'tds_amount', patterns: [/tds/, /tax\s*deducted/, /amount\s*of\s*tax/] },
  { field: 'amount_paid', patterns: [/amount\s*(paid|credited)/, /gross/, /^amount$/] },
];

function normalizeHeader(h: string): string {
  return String(h || '')
    .toLowerCase()
    .replace(/[_\-./()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectTdsMapping(rows: string[][]): {
  headerIndex: number;
  headers: string[];
  mapping: TdsMapping;
  confident: boolean;
  missing: string[];
} {
  let best = { headerIndex: -1, headers: [] as string[], mapping: {} as TdsMapping, confident: false, missing: [] as string[] };
  let bestScore = -1;
  const scan = Math.min(rows.length, 15);
  for (let i = 0; i < scan; i++) {
    const headers = (rows[i] || []).map((c) => String(c ?? '').trim());
    const mapping: TdsMapping = {};
    const used = new Set<TdsField>();
    headers.forEach((h, idx) => {
      const norm = normalizeHeader(h);
      for (const { field, patterns } of TDS_SYNONYMS) {
        if (!used.has(field) && patterns.some((p) => p.test(norm))) {
          mapping[String(idx)] = field;
          used.add(field);
          break;
        }
      }
    });
    if (used.size > bestScore) {
      bestScore = used.size;
      best = { headerIndex: i, headers, mapping, confident: false, missing: [] };
    }
  }
  const fields = new Set(Object.values(best.mapping));
  const missing: string[] = [];
  if (!fields.has('amount_paid')) missing.push('Amount Paid / Credited');
  if (!fields.has('tds_amount')) missing.push('TDS Deducted');
  if (!fields.has('deductor_name') && !fields.has('deductor_tan')) missing.push('Deductor Name or TAN');
  best.missing = missing;
  best.confident = missing.length === 0 && bestScore >= 3;
  return best;
}

export interface TdsCredit {
  row_no: number;
  deductor_name: string;
  deductor_tan: string;
  section: string;
  credit_date: string;
  amount_paid: number;
  tds_amount: number;
  warnings: string[];
  duplicate: string | null;
  selected: boolean;
}

function cellNum(raw: string | undefined): number | null {
  if (raw === undefined || String(raw).trim() === '') return null;
  const parsed = parseAmountCell(String(raw));
  return parsed ? parsed.value : null;
}

export function rowsToTdsCredits(rows: string[][], headerIndex: number, mapping: TdsMapping): TdsCredit[] {
  const colOf = (field: TdsField): number => {
    for (const [idx, f] of Object.entries(mapping)) if (f === field) return Number(idx);
    return -1;
  };
  const get = (row: string[], field: TdsField): string => {
    const idx = colOf(field);
    return idx >= 0 ? String(row[idx] ?? '').trim() : '';
  };
  const out: TdsCredit[] = [];
  const start = headerIndex >= 0 ? headerIndex + 1 : 0;
  for (let i = start; i < rows.length; i++) {
    const row = rows[i] || [];
    if (row.every((c) => !String(c ?? '').trim())) continue;
    const amountPaid = cellNum(get(row, 'amount_paid'));
    const tds = cellNum(get(row, 'tds_amount'));
    const name = get(row, 'deductor_name');
    if (amountPaid === null && tds === null) continue;
    if (/^total/i.test(name)) continue;
    const warnings: string[] = [];
    const rawDate = get(row, 'credit_date');
    const date = rawDate ? parseBankDate(rawDate) || '' : '';
    if (rawDate && !date) warnings.push(`Date "${rawDate}" could not be read`);
    const tan = get(row, 'deductor_tan').toUpperCase().replace(/\s+/g, '');
    if (tan && !/^[A-Z]{4}[0-9]{5}[A-Z]$/.test(tan)) warnings.push(`TAN "${tan}" does not look like a TAN`);
    if (amountPaid !== null && tds !== null && amountPaid > 0) {
      const rate = (Math.abs(tds) / Math.abs(amountPaid)) * 100;
      if (rate > 30) warnings.push(`TDS is ${round2(rate)}% of amount paid — unusually high, please check columns`);
    }
    out.push({
      row_no: i - start + 1,
      deductor_name: name,
      deductor_tan: tan,
      section: get(row, 'section').toUpperCase(),
      credit_date: date,
      amount_paid: round2(Math.abs(amountPaid ?? 0)),
      tds_amount: round2(Math.abs(tds ?? 0)),
      warnings,
      duplicate: null,
      selected: true,
    });
  }
  return out;
}

export function tdsDedupeKey(c: Pick<TdsCredit, 'deductor_tan' | 'deductor_name' | 'section' | 'credit_date' | 'amount_paid' | 'tds_amount'>): string {
  return [c.deductor_tan || c.deductor_name.toLowerCase(), c.section, c.credit_date, c.amount_paid, c.tds_amount].join('|');
}

export interface BookEntryForTds {
  ref: string; // invoice no / income label
  date: string;
  party_name: string;
  taxable: number;
  total: number;
}

export interface TdsMatchRow {
  credit: TdsCredit & { id?: number };
  status: 'matched' | 'possible' | 'unmatched';
  matched_ref: string;
  detail: string;
}

function nameTokens(name: string): Set<string> {
  return new Set(
    String(name || '')
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !['pvt', 'ltd', 'private', 'limited', 'india', 'the', 'and'].includes(t)),
  );
}

function namesOverlap(a: string, b: string): boolean {
  const ta = nameTokens(a);
  for (const t of nameTokens(b)) if (ta.has(t)) return true;
  return false;
}

/**
 * Match 26AS/AIS credits against books: a credit matches when the amount
 * paid equals a sale invoice taxable/total (within ₹10 or 0.5%) and the
 * deductor name overlaps the party name. Amount-only matches are "possible".
 */
export function matchTdsCredits(credits: Array<TdsCredit & { id?: number }>, books: BookEntryForTds[]): {
  rows: TdsMatchRow[];
  summary: { total_credits: number; total_tds: number; matched: number; possible: number; unmatched: number; unmatched_tds: number };
} {
  const used = new Set<number>();
  const rows: TdsMatchRow[] = credits.map((credit) => {
    let bestIdx = -1;
    let bestKind: 'matched' | 'possible' | null = null;
    books.forEach((book, idx) => {
      if (used.has(idx)) return;
      const amountClose = [book.taxable, book.total].some(
        (amt) => Math.abs(amt - credit.amount_paid) <= Math.max(10, credit.amount_paid * 0.005),
      );
      if (!amountClose) return;
      const nameOk = namesOverlap(credit.deductor_name, book.party_name);
      const kind = nameOk ? 'matched' : 'possible';
      if (bestKind !== 'matched' || kind === 'matched') {
        if (bestKind === 'matched' && kind !== 'matched') return;
        bestIdx = idx;
        bestKind = kind;
      }
    });
    if (bestIdx >= 0 && bestKind) {
      used.add(bestIdx);
      const book = books[bestIdx];
      return {
        credit,
        status: bestKind,
        matched_ref: book.ref,
        detail:
          bestKind === 'matched'
            ? `Amount and party match books entry ${book.ref} (${book.party_name}, ${book.date}).`
            : `Amount matches books entry ${book.ref} (${book.party_name}) but deductor name differs — please confirm.`,
      };
    }
    return {
      credit,
      status: 'unmatched' as const,
      matched_ref: '',
      detail: 'No books entry with this amount. Income may be missing from books, or it belongs to another period/company.',
    };
  });
  return {
    rows,
    summary: {
      total_credits: credits.length,
      total_tds: round2(credits.reduce((s, c) => s + c.tds_amount, 0)),
      matched: rows.filter((r) => r.status === 'matched').length,
      possible: rows.filter((r) => r.status === 'possible').length,
      unmatched: rows.filter((r) => r.status === 'unmatched').length,
      unmatched_tds: round2(rows.filter((r) => r.status === 'unmatched').reduce((s, r) => s + r.credit.tds_amount, 0)),
    },
  };
}

// ---------------------------------------------------------------------------
// Large cash warnings
// ---------------------------------------------------------------------------

export interface CashPaymentLite {
  payment_no: string;
  payment_type: string; // in | out
  payment_date: string;
  party_name: string;
  mode: string;
  amount: number;
}

export interface CashExpenseLite {
  expense_date: string;
  category: string;
  vendor_name: string;
  amount: number;
  payment_mode: string;
}

export interface SmartWarning {
  code: string;
  severity: 'warn' | 'info';
  title: string;
  detail: string;
  date: string;
  amount: number;
}

export function cashWarnings(payments: CashPaymentLite[], expenses: CashExpenseLite[]): SmartWarning[] {
  const warnings: SmartWarning[] = [];
  const cashIn = payments.filter((p) => p.payment_type === 'in' && p.mode === 'cash');
  for (const p of cashIn) {
    if (p.amount >= 200000) {
      warnings.push({
        code: '269ST_SINGLE',
        severity: 'warn',
        title: 'Cash receipt of ₹2 lakh or more (Section 269ST)',
        detail: `${p.payment_no}: ₹${p.amount} cash received from ${p.party_name} on ${p.payment_date}. Receiving ₹2 lakh+ in cash from one person can attract penalty equal to the amount. Confirm this entry and take CA advice.`,
        date: p.payment_date,
        amount: p.amount,
      });
    }
  }
  const byPartyDay = new Map<string, { total: number; party: string; date: string; count: number }>();
  for (const p of cashIn) {
    const key = `${p.party_name.toLowerCase()}|${p.payment_date}`;
    const cur = byPartyDay.get(key) || { total: 0, party: p.party_name, date: p.payment_date, count: 0 };
    cur.total = round2(cur.total + p.amount);
    cur.count++;
    byPartyDay.set(key, cur);
  }
  for (const agg of byPartyDay.values()) {
    if (agg.count > 1 && agg.total >= 200000) {
      warnings.push({
        code: '269ST_AGGREGATE',
        severity: 'warn',
        title: 'Cash receipts from one person in a day total ₹2 lakh+ (Section 269ST)',
        detail: `${agg.count} cash receipts from ${agg.party} on ${agg.date} total ₹${agg.total}. Section 269ST also covers aggregate receipts from one person in a day.`,
        date: agg.date,
        amount: agg.total,
      });
    }
  }
  for (const p of payments.filter((x) => x.payment_type === 'out' && x.mode === 'cash')) {
    if (p.amount > 10000) {
      warnings.push({
        code: '40A3_PAYMENT',
        severity: 'warn',
        title: 'Cash payment above ₹10,000 (Section 40A(3))',
        detail: `${p.payment_no}: ₹${p.amount} cash paid to ${p.party_name} on ${p.payment_date}. Cash business payments above ₹10,000 in a day are generally disallowed as expense.`,
        date: p.payment_date,
        amount: p.amount,
      });
    }
  }
  for (const e of expenses.filter((x) => x.payment_mode === 'cash')) {
    if (e.amount > 10000) {
      warnings.push({
        code: '40A3_EXPENSE',
        severity: 'warn',
        title: 'Cash expense above ₹10,000 (Section 40A(3))',
        detail: `${e.category}${e.vendor_name ? ` (${e.vendor_name})` : ''}: ₹${e.amount} cash on ${e.expense_date}. Cash business expenses above ₹10,000 in a day are generally disallowed.`,
        date: e.expense_date,
        amount: e.amount,
      });
    }
  }
  return warnings.sort((a, b) => b.date.localeCompare(a.date));
}

export interface BankRowLite {
  date: string;
  narration: string;
  debit: number;
  credit: number;
  cheque_no?: string;
}

export function chequeBounces(bankRows: BankRowLite[]): SmartWarning[] {
  const bounceRe = /chq|cheque|ecs|nach/i;
  const returnRe = /return|bounce|dishonou?r|insufficient|unpaid|rejected/i;
  return bankRows
    .filter((r) => returnRe.test(r.narration) && (bounceRe.test(r.narration) || /bounce|dishonou?r/i.test(r.narration)))
    .map((r) => ({
      code: 'CHEQUE_BOUNCE',
      severity: 'warn' as const,
      title: 'Cheque / ECS return seen in bank statement',
      detail: `${r.date}: "${r.narration}" ${r.debit ? `debit ₹${r.debit}` : `credit ₹${r.credit}`}${r.cheque_no ? `, cheque ${r.cheque_no}` : ''}. Follow up with the party and record bounce charges if any.`,
      date: r.date,
      amount: r.debit || r.credit,
    }))
    .sort((a, b) => b.date.localeCompare(a.date));
}

export function cashWithdrawalWarnings(bankRows: BankRowLite[]): SmartWarning[] {
  const withdrawals = bankRows.filter(
    (r) => r.debit > 0 && /(atm|cash\s*(withdrawal|wdl|w\/d)|self\s*cheque|cash\s*paid)/i.test(r.narration),
  );
  const total = round2(withdrawals.reduce((s, r) => s + r.debit, 0));
  const warnings: SmartWarning[] = [];
  if (total > 10000000) {
    warnings.push({
      code: '194N_1CR',
      severity: 'warn',
      title: 'Cash withdrawals above ₹1 crore (Section 194N)',
      detail: `Bank statements imported here show ₹${total} cash withdrawals. Banks deduct TDS under 194N above ₹1 crore in a financial year (₹20 lakh if ITR not filed). Reconcile with Form 26AS.`,
      date: withdrawals[withdrawals.length - 1]?.date || '',
      amount: total,
    });
  } else if (total > 2000000) {
    warnings.push({
      code: '194N_20L',
      severity: 'info',
      title: 'Cash withdrawals above ₹20 lakh — watch Section 194N',
      detail: `Bank statements imported here show ₹${total} cash withdrawals. If income-tax returns were not filed for the last 3 years, 194N TDS starts above ₹20 lakh; otherwise the limit is ₹1 crore.`,
      date: withdrawals[withdrawals.length - 1]?.date || '',
      amount: total,
    });
  }
  return warnings;
}

// ---------------------------------------------------------------------------
// Month-end checklist
// ---------------------------------------------------------------------------

export interface MonthEndItem {
  key: string;
  label: string;
  status: 'done' | 'pending' | 'warn';
  detail: string;
}

export function monthEndChecklist(input: {
  period: string;
  bankStatementImported: boolean;
  recon2bStatus: string;
  docsPending: string[];
  negativeStock: Array<{ name: string; stock_qty: number }>;
  draftInvoices: number;
  topReceivables: Array<{ party_name: string; balance: number }>;
  overdueNotices: number;
  cashWarningCount: number;
  chequeBounceCount: number;
}): MonthEndItem[] {
  const items: MonthEndItem[] = [];
  items.push({
    key: 'bank_recon',
    label: 'Bank statement imported & reconciled',
    status: input.bankStatementImported ? 'done' : 'pending',
    detail: input.bankStatementImported
      ? 'A bank statement covering this period was imported. Check unmatched entries in Bank Import history.'
      : 'No bank statement import found for this period. Import the statement and post reviewed entries.',
  });
  items.push({
    key: 'recon_2b',
    label: 'GSTR-2B reconciliation',
    status: input.recon2bStatus === 'filed' ? 'done' : 'pending',
    detail:
      input.recon2bStatus === 'filed'
        ? '2B recon marked complete for this period.'
        : '2B recon is not marked complete. Run GST Recon and follow up missing supplier bills before claiming ITC.',
  });
  items.push({
    key: 'documents',
    label: 'Client documents received',
    status: input.docsPending.length === 0 ? 'done' : 'pending',
    detail: input.docsPending.length === 0 ? 'All checklist documents received.' : `Pending: ${input.docsPending.join(', ')}`,
  });
  items.push({
    key: 'negative_stock',
    label: 'No negative stock',
    status: input.negativeStock.length === 0 ? 'done' : 'warn',
    detail:
      input.negativeStock.length === 0
        ? 'No item has negative stock.'
        : input.negativeStock.map((i) => `${i.name}: ${i.stock_qty}`).join(', '),
  });
  items.push({
    key: 'draft_invoices',
    label: 'No draft invoices left',
    status: input.draftInvoices === 0 ? 'done' : 'warn',
    detail: input.draftInvoices === 0 ? 'No drafts in this period.' : `${input.draftInvoices} draft invoice(s) in this period — post or delete them.`,
  });
  const bigReceivables = input.topReceivables.filter((r) => r.balance > 0);
  items.push({
    key: 'party_balances',
    label: 'Party balances reviewed',
    status: bigReceivables.length === 0 ? 'done' : 'warn',
    detail:
      bigReceivables.length === 0
        ? 'No outstanding customer balances.'
        : `Top receivables: ${bigReceivables.slice(0, 5).map((r) => `${r.party_name} ₹${round2(r.balance)}`).join(', ')}. Confirm balances with parties.`,
  });
  items.push({
    key: 'notices',
    label: 'No overdue notices',
    status: input.overdueNotices === 0 ? 'done' : 'warn',
    detail: input.overdueNotices === 0 ? 'No overdue notice replies.' : `${input.overdueNotices} notice(s) past reply due date.`,
  });
  items.push({
    key: 'cash_checks',
    label: 'Cash / cheque warnings reviewed',
    status: input.cashWarningCount + input.chequeBounceCount === 0 ? 'done' : 'warn',
    detail:
      input.cashWarningCount + input.chequeBounceCount === 0
        ? 'No large-cash or cheque-return warnings.'
        : `${input.cashWarningCount} cash warning(s), ${input.chequeBounceCount} cheque return(s) to review below.`,
  });
  return items;
}
