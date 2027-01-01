import { useEffect, useState } from 'react';
import { Calendar, Download, FileText, Plus, Printer, Search } from 'lucide-react';
import { api, csvCell, formatINR } from '../api';
import type { Estimate, Expense, FinancialReportData, GstReturnSummary, Invoice, LoanAccount, Party, PartyLedgerEntry, Payment } from '../types';

type ReportTab =
  | 'sale_invoices'
  | 'purchase_invoices'
  | 'day_book'
  | 'all_txns'
  | 'pnl'
  | 'bill_pnl'
  | 'cash_flow'
  | 'trial_balance'
  | 'balance_sheet'
  | 'party_statement'
  | 'party_pnl'
  | 'all_parties'
  | 'sale_purchase_party'
  | 'item_pnl'
  | 'aging'
  | 'expense_list'
  | 'expense_cat'
  | 'expense_item'
  | 'stock_summary'
  | 'low_stock'
  | 'hsn_summary'
  | 'tax_rate_summary'
  | 'gstr1_report'
  | 'gstr2_report'
  | 'discounts'
  | 'bank_statement'
  | 'tds_report'
  | 'tcs_report'
  | 'tds_tcs'
  | 'form_27eq'
  | 'tcs_receivable'
  | 'tds_payable'
  | 'tds_receivable'
  | 'orders_report'
  | 'order_items_report'
  | 'loan_statement'
  | 'h1';

interface ReportsViewProps {
  data: FinancialReportData | null;
  invoices?: Invoice[];
  parties?: Party[];
  payments?: Payment[];
  expenses?: Expense[];
  estimates?: Estimate[];
  loans?: LoanAccount[];
  gstSummary?: GstReturnSummary | null;
  initialTab?: string;
  companyName?: string;
  onAddSale?: () => void;
  onOpenGstReturns?: () => void;
}

const REPORT_GROUPS: Array<{
  title: string;
  items: Array<{ id: ReportTab; label: string }>;
}> = [
  {
    title: 'Transaction report',
    items: [
      { id: 'sale_invoices', label: 'Sale' },
      { id: 'purchase_invoices', label: 'Purchase' },
      { id: 'day_book', label: 'Day book' },
      { id: 'all_txns', label: 'All Transactions' },
      { id: 'pnl', label: 'Profit And Loss' },
      { id: 'bill_pnl', label: 'Bill Wise Profit' },
      { id: 'cash_flow', label: 'Cash flow' },
      { id: 'trial_balance', label: 'Trial Balance Report' },
      { id: 'balance_sheet', label: 'Balance Sheet' },
    ],
  },
  {
    title: 'Party report',
    items: [
      { id: 'party_statement', label: 'Party Statement' },
      { id: 'party_pnl', label: 'Party wise Profit & Loss' },
      { id: 'all_parties', label: 'All parties' },
      { id: 'item_pnl', label: 'Party Report By Item' },
      { id: 'sale_purchase_party', label: 'Sale Purchase By Party' },
      { id: 'aging', label: 'Sale Aging' },
    ],
  },
  {
    title: 'GST & Item reports',
    items: [
      { id: 'gstr1_report', label: 'GSTR 1' },
      { id: 'gstr2_report', label: 'GSTR 2' },
      { id: 'hsn_summary', label: 'HSN-wise Summary' },
      { id: 'stock_summary', label: 'Stock Summary' },
      { id: 'low_stock', label: 'Low Stock Summary' },
      { id: 'h1', label: 'Schedule H1' },
    ],
  },
  {
    title: 'Business Status',
    items: [
      { id: 'bank_statement', label: 'Bank Statement' },
      { id: 'discounts', label: 'Discount Report' },
    ],
  },
  {
    title: 'Taxes',
    items: [
      { id: 'tds_tcs', label: 'GST & TDS/TCS Summary' },
      { id: 'tax_rate_summary', label: 'GST Rate Report' },
      { id: 'form_27eq', label: 'Form No. 27EQ' },
      { id: 'tcs_receivable', label: 'TCS Receivable' },
      { id: 'tds_payable', label: 'TDS Payable' },
      { id: 'tds_receivable', label: 'TDS Receivable' },
    ],
  },
  {
    title: 'Expense report',
    items: [
      { id: 'expense_list', label: 'Expense' },
      { id: 'expense_cat', label: 'Expense Category Report' },
      { id: 'expense_item', label: 'Expense Item Report' },
    ],
  },
  {
    title: 'Sale/ Purchase Order report',
    items: [
      { id: 'orders_report', label: 'Sale/ Purchase Orders' },
      { id: 'order_items_report', label: 'Sale/ Purchase Order Item' },
    ],
  },
  {
    title: 'Loan Accounts',
    items: [
      { id: 'loan_statement', label: 'Loan Statement' },
    ],
  },
];

const REPORT_TITLES: Record<ReportTab, string> = {
  sale_invoices: 'Sale Invoices',
  purchase_invoices: 'Purchase Bills',
  day_book: 'Day Book',
  all_txns: 'All Transactions',
  pnl: 'Profit And Loss',
  bill_pnl: 'Bill Wise Profit',
  cash_flow: 'Cash Flow',
  trial_balance: 'Trial Balance Report',
  balance_sheet: 'Balance Sheet',
  party_statement: 'Party Statement',
  party_pnl: 'Party wise Profit & Loss',
  all_parties: 'All Parties',
  sale_purchase_party: 'Sale Purchase By Party',
  item_pnl: 'Party Report By Item',
  aging: 'Sale Aging',
  expense_list: 'Expense Report',
  expense_cat: 'Expense Category Report',
  expense_item: 'Expense Item Report',
  stock_summary: 'Stock Summary',
  low_stock: 'Low Stock Summary',
  hsn_summary: 'HSN-wise Transaction Summary',
  tax_rate_summary: 'GST Rate Report (Tax Slabs)',
  gstr1_report: 'GSTR-1 Report',
  gstr2_report: 'GSTR-2 Report',
  discounts: 'Discount Report',
  bank_statement: 'Bank Statement',
  tds_report: 'TDS Report (194C / 194J / 194H / 194I)',
  tcs_report: 'TCS Report (206C(1H))',
  tds_tcs: 'GST & TDS / TCS Summary',
  form_27eq: 'Form No. 27EQ (TCS Quarterly Return)',
  tcs_receivable: 'TCS Receivable',
  tds_payable: 'TDS Payable',
  tds_receivable: 'TDS Receivable',
  orders_report: 'Sale / Purchase Orders',
  order_items_report: 'Sale / Purchase Order Item',
  loan_statement: 'Loan Statement',
  h1: 'Schedule H1 Register',
};

export function ReportsView({
  data,
  invoices = [],
  parties = [],
  payments = [],
  expenses = [],
  estimates = [],
  loans = [],
  gstSummary = null,
  initialTab,
  companyName = 'All Firms',
  onAddSale,
  onOpenGstReturns,
}: ReportsViewProps) {
  const [tab, setTab] = useState<ReportTab>((initialTab as ReportTab) || 'sale_invoices');
  const [pnlViewMode, setPnlViewMode] = useState<'vyapar' | 'accounting'>('vyapar');
  const [filterQ, setFilterQ] = useState('');
  const [periodPreset, setPeriodPreset] = useState<'all' | 'this_month' | 'last_month'>('all');
  const [fromDate, setFromDate] = useState('2026-04-01');
  const [toDate, setToDate] = useState('2027-03-31');
  const [stmtPartyId, setStmtPartyId] = useState<number>(parties[0]?.id ?? 0);
  const [stmtLedger, setStmtLedger] = useState<{ ledger: PartyLedgerEntry[]; closing_balance: number } | null>(null);
  const [tdsSectionFilter, setTdsSectionFilter] = useState<string>('all');

  useEffect(() => {
    if (initialTab && initialTab in REPORT_TITLES) {
      setTab(initialTab as ReportTab);
    }
  }, [initialTab]);

  useEffect(() => {
    const pid = stmtPartyId || parties[0]?.id;
    if (tab !== 'party_statement' || !pid) return;
    let cancelled = false;
    void api.getPartyLedger(pid).then((res) => {
      if (!cancelled) setStmtLedger({ ledger: res.ledger, closing_balance: res.closing_balance });
    });
    return () => {
      cancelled = true;
    };
  }, [tab, stmtPartyId, parties]);

  if (!data) return <div className="p-8 text-center text-slate-400">Loading financial reports...</div>;

  const q = filterQ.trim().toLowerCase();
  const matches = (...vals: Array<string | undefined>) => !q || vals.some((v) => (v || '').toLowerCase().includes(q));

  const inDateRange = (dateStr: string) => {
    if (periodPreset === 'all') return true;
    const d = dateStr.slice(0, 10);
    return (!fromDate || d >= fromDate) && (!toDate || d <= toDate);
  };

  const applyPreset = (preset: 'all' | 'this_month' | 'last_month') => {
    setPeriodPreset(preset);
    if (preset === 'this_month') {
      const now = new Date();
      const y = now.getFullYear();
      const m = String(now.getMonth() + 1).padStart(2, '0');
      const lastDay = new Date(y, now.getMonth() + 1, 0).getDate();
      setFromDate(`${y}-${m}-01`);
      setToDate(`${y}-${m}-${String(lastDay).padStart(2, '0')}`);
    } else if (preset === 'last_month') {
      const now = new Date();
      const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const y = prev.getFullYear();
      const m = String(prev.getMonth() + 1).padStart(2, '0');
      const lastDay = new Date(y, prev.getMonth() + 1, 0).getDate();
      setFromDate(`${y}-${m}-01`);
      setToDate(`${y}-${m}-${String(lastDay).padStart(2, '0')}`);
    } else {
      setFromDate('2026-04-01');
      setToDate('2027-03-31');
    }
  };

  const saleInvoices = invoices.filter(
    (inv) => inv.doc_type === 'sale' && inDateRange(inv.invoice_date) && matches(inv.invoice_no, inv.party_name),
  );
  const purchaseInvoices = invoices.filter(
    (inv) => inv.doc_type === 'purchase' && inDateRange(inv.invoice_date) && matches(inv.invoice_no, inv.party_name),
  );

  const exportCurrentCsv = () => {
    let header: string[] = [];
    let rows: Array<Array<string | number>> = [];
    if (tab === 'sale_invoices' || tab === 'purchase_invoices') {
      const list = tab === 'sale_invoices' ? saleInvoices : purchaseInvoices;
      header = ['Date', 'Invoice No', 'Party', 'Taxable', 'GST', 'Total', 'Status'];
      rows = list.map((inv) => [
        csvCell(inv.invoice_date),
        csvCell(inv.invoice_no),
        csvCell(inv.party_name || 'Cash'),
        inv.subtotal,
        inv.cgst_total + inv.sgst_total + inv.igst_total,
        inv.grand_total,
        csvCell(inv.status),
      ]);
    } else if (tab === 'party_pnl') {
      header = ['Party', 'Invoices', 'Sales', 'Cost', 'Profit'];
      rows = data.party_wise_pnl.map((r) => [csvCell(r.party_name), r.invoice_count, r.sales, r.cost, r.profit]);
    } else if (tab === 'item_pnl') {
      header = ['Item', 'HSN', 'Qty Sold', 'Revenue', 'Cost', 'Profit', 'Margin %'];
      rows = data.item_wise_pnl.map((r) => [csvCell(r.item_name), csvCell(r.hsn_sac), r.qty_sold, r.revenue, r.cost, r.profit, r.margin_pct]);
    } else if (tab === 'stock_summary' || tab === 'low_stock') {
      const list = tab === 'low_stock' ? data.stock_summary.filter((r) => r.low_stock) : data.stock_summary;
      header = ['Item', 'SKU', 'HSN', 'Qty', 'Min Qty', 'Purchase Price', 'Sale Price', 'Stock Value'];
      rows = list.map((r) => [csvCell(r.item_name), csvCell(r.sku), csvCell(r.hsn_sac), r.stock_qty, r.min_stock, r.purchase_price, r.sale_price, r.stock_value]);
    } else if (tab === 'hsn_summary') {
      header = ['HSN/SAC', 'Qty', 'Taxable Value', 'CGST', 'SGST', 'IGST', 'Total Tax', 'Total Value'];
      rows = (data.hsn_summary || []).map((r) => [csvCell(r.hsn_sac), r.qty, r.taxable_value, r.cgst, r.sgst, r.igst, r.total_tax, r.total_value]);
    } else if (tab === 'tax_rate_summary') {
      header = ['GST Rate %', 'Taxable Value', 'CGST', 'SGST', 'IGST', 'Total Tax'];
      rows = (data.tax_rate_summary || []).map((r) => [r.gst_rate, r.taxable_value, r.cgst, r.sgst, r.igst, r.total_tax]);
    } else if (tab === 'expense_cat') {
      header = ['Category', 'Count', 'GST', 'Total'];
      rows = data.expense_categories.map((r) => [csvCell(r.category), r.count, r.gst_amount, r.total_amount]);
    } else if (tab === 'trial_balance') {
      header = ['Account', 'Debit', 'Credit'];
      rows = data.trial_balance.map((r) => [csvCell(r.account), r.debit, r.credit]);
    } else if (tab === 'bank_statement') {
      header = ['Date', 'Particulars', 'Mode', 'Deposit', 'Withdrawal'];
      const bankTxns = [
        ...payments
          .filter((p) => p.mode !== 'cash' && inDateRange(p.payment_date))
          .map((p) => ({
            date: p.payment_date,
            particulars: `${p.party_name || 'Party'} (${p.reference_no || p.payment_no})`,
            mode: p.mode,
            deposit: p.payment_type === 'in' ? p.amount : 0,
            withdrawal: p.payment_type === 'out' ? p.amount : 0,
          })),
        ...expenses
          .filter((e) => e.payment_mode !== 'cash' && inDateRange(e.expense_date))
          .map((e) => ({
            date: e.expense_date,
            particulars: `Expense: ${e.category}${e.notes ? ` - ${e.notes}` : ''}`,
            mode: e.payment_mode,
            deposit: 0,
            withdrawal: e.amount + e.gst_amount,
          })),
      ].sort((a, b) => a.date.localeCompare(b.date));
      rows = bankTxns.map((t) => [csvCell(t.date), csvCell(t.particulars), csvCell(t.mode), t.deposit, t.withdrawal]);
    } else if (tab === 'tds_report') {
      header = ['Doc No', 'Date', 'Party', 'GSTIN', 'Section', 'Base Amount', 'Rate %', 'TDS Amount'];
      const list = (data.tds_report || []).filter((t) => tdsSectionFilter === 'all' || t.section.startsWith(tdsSectionFilter));
      rows = list.map((t) => [csvCell(t.invoice_no), csvCell(t.date), csvCell(t.party_name), csvCell(t.gstin), csvCell(t.section), t.base_amount, t.rate_pct, t.tax_amount]);
    } else if (tab === 'tcs_report') {
      header = ['Doc No', 'Date', 'Party', 'GSTIN', 'Section', 'Base Amount', 'Rate %', 'TCS Amount'];
      rows = (data.tcs_report || []).map((t) => [csvCell(t.invoice_no), csvCell(t.date), csvCell(t.party_name), csvCell(t.gstin), csvCell(t.section), t.base_amount, t.rate_pct, t.tax_amount]);
    } else {
      header = ['Date', 'Ref', 'Type', 'Party', 'Inflow', 'Outflow'];
      rows = data.day_book.map((d) => [csvCell(d.date), csvCell(d.ref), csvCell(d.kind), csvCell(d.party), d.debit, d.credit]);
    }
    const csv = '\uFEFF' + [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vyparcraft-${tab}-report.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const renderInvoiceReport = (list: Invoice[], kind: 'sale' | 'purchase') => {
    const totalAmount = list.reduce((s, x) => s + x.grand_total, 0);
    const receivedAmount = list.reduce((s, x) => s + (x.status === 'paid' ? x.grand_total : 0), 0);
    const balanceAmount = totalAmount - receivedAmount;

    return (
      <div className="space-y-4">
        {/* Summary KPI Card matching VyaparApp */}
        <div className="bg-white rounded-xl border border-slate-200 p-4 max-w-xs shadow-2xs">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>{kind === 'sale' ? 'Total Sales Amount' : 'Total Purchase Amount'}</span>
            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-medium">
              {list.length} {list.length === 1 ? 'bill' : 'bills'}
            </span>
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-1">{formatINR(totalAmount)}</p>
          <div className="mt-2 pt-2 border-t border-slate-100 flex items-center gap-4 text-xs text-slate-500">
            <span>{kind === 'sale' ? 'Received' : 'Paid'}: <strong className="text-slate-800">{formatINR(receivedAmount)}</strong></span>
            <span>Balance: <strong className="text-slate-800">{formatINR(balanceAmount)}</strong></span>
          </div>
        </div>

        {list.length === 0 ? (
          <div className="bg-white rounded-xl border border-slate-200 py-14 px-6 flex flex-col items-center justify-center text-center">
            <div className="w-16 h-16 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center mb-3">
              <FileText className="w-8 h-8" />
            </div>
            <h3 className="text-sm font-bold text-slate-900">No Transactions to show</h3>
            <p className="text-xs text-slate-500 mt-1">You haven&apos;t added any {kind} transactions for this filter yet.</p>
            {onAddSale && (
              <button
                type="button"
                onClick={onAddSale}
                className="mt-4 inline-flex items-center gap-1.5 bg-rose-600 hover:bg-rose-700 text-white px-5 py-2 rounded-full text-xs font-semibold shadow-xs"
              >
                <Plus className="w-3.5 h-3.5" /> Add Sale
              </button>
            )}
          </div>
        ) : (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Invoice No</th>
                  <th className="px-4 py-3">Party Name</th>
                  <th className="px-4 py-3 text-right">Taxable</th>
                  <th className="px-4 py-3 text-right">GST</th>
                  <th className="px-4 py-3 text-right">Total</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {list.map((inv) => (
                  <tr key={inv.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 text-slate-500">{inv.invoice_date}</td>
                    <td className="px-4 py-2.5 font-mono text-xs font-semibold text-slate-800">{inv.invoice_no}</td>
                    <td className="px-4 py-2.5 font-medium text-slate-900">{inv.party_name || 'Cash Party'}</td>
                    <td className="px-4 py-2.5 text-right">{formatINR(inv.subtotal)}</td>
                    <td className="px-4 py-2.5 text-right text-slate-500">{formatINR(inv.cgst_total + inv.sgst_total + inv.igst_total)}</td>
                    <td className="px-4 py-2.5 text-right font-semibold">{formatINR(inv.grand_total)}</td>
                    <td className="px-4 py-2.5">
                      <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold capitalize ${
                        inv.status === 'paid'
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-amber-50 text-amber-700'
                      }`}>
                        {inv.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex flex-col lg:flex-row bg-white rounded-xl border border-slate-200 overflow-hidden min-h-[72vh]">
      {/* VyaparApp-style Left Grouped Report Sub-Sidebar */}
      <aside className="no-print w-full lg:w-56 shrink-0 bg-slate-50/90 border-b lg:border-b-0 lg:border-r border-slate-200 py-3">
        {REPORT_GROUPS.map((group) => (
          <div key={group.title} className="mb-3">
            <div className="px-4 py-1.5 text-[11px] font-semibold text-slate-400 bg-emerald-50/40 border-y border-slate-100">
              {group.title}
            </div>
            <div className="mt-1 space-y-0.5">
              {group.items.map((item) => {
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTab(item.id)}
                    className={`w-full text-left px-4 py-2 text-xs transition-colors ${
                      active
                        ? 'bg-slate-200/80 text-slate-900 font-semibold border-l-3 border-blue-600'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
        {onOpenGstReturns && (
          <div className="px-3 pt-1">
            <button
              type="button"
              onClick={onOpenGstReturns}
              className="w-full text-left px-2 py-1.5 rounded text-xs font-medium text-blue-600 hover:bg-blue-50"
            >
              Open GSTR 1 / 3B / 2B →
            </button>
          </div>
        )}
      </aside>

      {/* Main Report Content Pane */}
      <div className="flex-1 p-5 space-y-4 bg-slate-50/40 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-bold text-slate-900">{REPORT_TITLES[tab]}</h2>
          <div className="no-print flex items-center gap-2">
            <button
              type="button"
              onClick={exportCurrentCsv}
              className="inline-flex items-center gap-1.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 px-3 py-1.5 rounded-lg text-xs font-semibold"
            >
              <Download className="w-3.5 h-3.5" /> Export CSV
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 text-white px-3 py-1.5 rounded-lg text-xs font-semibold"
            >
              <Printer className="w-3.5 h-3.5" /> Print
            </button>
          </div>
        </div>

        {/* VyaparApp-style "Filter by :" pill chip bar */}
        <div className="no-print flex flex-wrap items-center gap-2 bg-white px-3.5 py-2.5 rounded-lg border border-slate-200 text-xs">
          <span className="font-semibold text-slate-600 mr-1">Filter by :</span>
          <select
            value={periodPreset}
            onChange={(e) => applyPreset(e.target.value as 'all' | 'this_month' | 'last_month')}
            className="bg-blue-50/70 border border-blue-100 text-slate-700 rounded-full px-3 py-1 text-xs font-medium focus:outline-none"
          >
            <option value="all">All Time (FY 26-27)</option>
            <option value="this_month">This Month</option>
            <option value="last_month">Last Month</option>
          </select>
          <div className="inline-flex items-center gap-1.5 bg-blue-50/70 border border-blue-100 rounded-full px-3 py-1 text-slate-700">
            <Calendar className="w-3.5 h-3.5 text-slate-500" />
            <input
              type="date"
              value={fromDate}
              onChange={(e) => {
                setPeriodPreset('this_month');
                setFromDate(e.target.value);
              }}
              className="bg-transparent text-xs focus:outline-none"
            />
            <span className="text-slate-400">To</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => {
                setPeriodPreset('this_month');
                setToDate(e.target.value);
              }}
              className="bg-transparent text-xs focus:outline-none"
            />
          </div>
          <span className="bg-blue-50/70 border border-blue-100 text-slate-700 rounded-full px-3 py-1 font-medium truncate max-w-40">
            {companyName}
          </span>
          <span className="bg-blue-50/70 border border-blue-100 text-slate-700 rounded-full px-3 py-1 font-medium">
            All Users
          </span>
          <div className="relative ml-auto">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={filterQ}
              onChange={(e) => setFilterQ(e.target.value)}
              placeholder="Search rows..."
              className="pl-7 pr-3 py-1 border border-slate-200 rounded-full text-xs bg-slate-50 w-40 focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
          </div>
        </div>

        {tab === 'sale_invoices' && renderInvoiceReport(saleInvoices, 'sale')}
        {tab === 'purchase_invoices' && renderInvoiceReport(purchaseInvoices, 'purchase')}

        {tab === 'all_txns' && (() => {
          const allRows = [
            ...invoices.map((i) => ({ date: i.invoice_date, ref: i.invoice_no, kind: i.doc_type.replace('_', ' '), party: i.party_name || 'Cash', amount: i.grand_total, status: i.status })),
            ...payments.map((p) => ({ date: p.payment_date, ref: p.payment_no, kind: p.payment_type === 'in' ? 'payment in' : 'payment out', party: p.party_name || 'Party', amount: p.amount, status: p.mode })),
            ...expenses.map((e) => ({ date: e.expense_date, ref: `EXP-${e.id}`, kind: 'expense', party: e.vendor_name || e.category, amount: e.amount, status: e.payment_mode })),
          ]
            .filter((r) => inDateRange(r.date) && matches(r.ref, r.kind, r.party))
            .sort((a, b) => b.date.localeCompare(a.date));
          return (
            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                  <tr><th className="px-4 py-3">Date</th><th className="px-4 py-3">Ref</th><th className="px-4 py-3">Type</th><th className="px-4 py-3">Party / Particulars</th><th className="px-4 py-3 text-right">Amount</th><th className="px-4 py-3">Mode / Status</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {allRows.map((r, idx) => (
                    <tr key={idx}>
                      <td className="px-4 py-2.5 text-slate-500">{r.date}</td>
                      <td className="px-4 py-2.5 font-mono text-xs">{r.ref}</td>
                      <td className="px-4 py-2.5 uppercase text-xs font-semibold">{r.kind}</td>
                      <td className="px-4 py-2.5">{r.party}</td>
                      <td className="px-4 py-2.5 text-right font-semibold">{formatINR(r.amount)}</td>
                      <td className="px-4 py-2.5 capitalize text-xs text-slate-500">{r.status}</td>
                    </tr>
                  ))}
                  {allRows.length === 0 && <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-400">No transactions found.</td></tr>}
                </tbody>
              </table>
            </div>
          );
        })()}

        {tab === 'party_statement' && (
          <div className="space-y-4">
            <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <label className="text-xs font-semibold text-slate-600">Select Party:</label>
                <select
                  value={stmtPartyId || parties[0]?.id || ''}
                  onChange={(e) => setStmtPartyId(Number(e.target.value))}
                  className="border border-slate-300 rounded-lg px-3 py-1.5 text-xs bg-white"
                >
                  {parties.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>
              {stmtLedger && (
                <span className="px-3 py-1 rounded-full bg-emerald-50 text-emerald-700 text-xs font-bold">
                  Closing Balance: {formatINR(stmtLedger.closing_balance)}
                </span>
              )}
            </div>
            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                  <tr><th className="px-4 py-3">Date</th><th className="px-4 py-3">Ref</th><th className="px-4 py-3">Particulars</th><th className="px-4 py-3 text-right">Debit</th><th className="px-4 py-3 text-right">Credit</th><th className="px-4 py-3 text-right">Balance</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {stmtLedger?.ledger.map((row, i) => (
                    <tr key={i}>
                      <td className="px-4 py-2.5 text-slate-500">{row.date}</td>
                      <td className="px-4 py-2.5 font-mono text-xs">{row.ref}</td>
                      <td className="px-4 py-2.5">{row.notes}</td>
                      <td className="px-4 py-2.5 text-right">{row.debit ? formatINR(row.debit) : '—'}</td>
                      <td className="px-4 py-2.5 text-right">{row.credit ? formatINR(row.credit) : '—'}</td>
                      <td className="px-4 py-2.5 text-right font-semibold">{formatINR(row.balance)}</td>
                    </tr>
                  ))}
                  {(!stmtLedger || stmtLedger.ledger.length === 0) && (
                    <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-400">No entries for selected party.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'sale_purchase_party' && (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr><th className="px-4 py-3">Party Name</th><th className="px-4 py-3 text-right">Sale Amount</th><th className="px-4 py-3 text-right">Purchase Amount</th><th className="px-4 py-3 text-right">Net Difference</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {parties.filter((p) => matches(p.name)).map((p) => {
                  const sAmt = invoices.filter((i) => i.party_id === p.id && i.doc_type === 'sale' && i.status !== 'cancelled').reduce((s, x) => s + x.grand_total, 0);
                  const pAmt = invoices.filter((i) => i.party_id === p.id && i.doc_type === 'purchase' && i.status !== 'cancelled').reduce((s, x) => s + x.grand_total, 0);
                  return (
                    <tr key={p.id}>
                      <td className="px-4 py-2.5 font-medium">{p.name}</td>
                      <td className="px-4 py-2.5 text-right text-emerald-700 font-medium">{formatINR(sAmt)}</td>
                      <td className="px-4 py-2.5 text-right text-rose-700 font-medium">{formatINR(pAmt)}</td>
                      <td className="px-4 py-2.5 text-right font-semibold">{formatINR(sAmt - pAmt)}</td>
                    </tr>
                  );
                })}
                {parties.length === 0 && <tr><td colSpan={4} className="px-4 py-6 text-center text-slate-400">No parties recorded.</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'pnl' && (
          <div className="bg-white rounded-xl border border-slate-200 p-6 max-w-2xl space-y-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
              <h3 className="font-bold text-base text-slate-900">PROFIT AND LOSS REPORT</h3>
              <div className="flex items-center gap-3 text-xs">
                <span className="text-slate-500 font-medium">View :</span>
                <label className="inline-flex items-center gap-1 cursor-pointer">
                  <input type="radio" name="pnlView" checked={pnlViewMode === 'vyapar'} onChange={() => setPnlViewMode('vyapar')} />
                  <span className={pnlViewMode === 'vyapar' ? 'font-semibold text-blue-700' : 'text-slate-600'}>Vyapar</span>
                </label>
                <label className="inline-flex items-center gap-1 cursor-pointer">
                  <input type="radio" name="pnlView" checked={pnlViewMode === 'accounting'} onChange={() => setPnlViewMode('accounting')} />
                  <span className={pnlViewMode === 'accounting' ? 'font-semibold text-blue-700' : 'text-slate-600'}>Accounting</span>
                </label>
              </div>
            </div>
            <div className="flex justify-between"><span>Sale (+)</span><span className="font-semibold text-emerald-700">{formatINR(data.pnl.sales_revenue)}</span></div>
            <div className="flex justify-between"><span>Purchase (-)</span><span className="text-rose-600">- {formatINR(data.pnl.purchase_cost)}</span></div>
            <div className="flex justify-between border-t pt-2 font-semibold"><span>Gross Profit</span><span>{formatINR(data.pnl.gross_profit)}</span></div>
            <div className="flex justify-between"><span>Direct &amp; Operating Expenses (-)</span><span className="text-rose-600">- {formatINR(data.pnl.operating_expenses)}</span></div>
            {pnlViewMode === 'vyapar' && (
              <>
                <div className="flex justify-between text-xs text-slate-600 pt-1">
                  <span>GST Payable (-)</span>
                  <span>
                    {formatINR(
                      (gstSummary?.gstr3b.outward_cgst ?? 0) +
                        (gstSummary?.gstr3b.outward_sgst ?? 0) +
                        (gstSummary?.gstr3b.outward_igst ?? 0) +
                        (gstSummary?.gstr3b.outward_cess ?? 0),
                    )}
                  </span>
                </div>
                <div className="flex justify-between text-xs text-emerald-700">
                  <span>GST Receivable (+) / ITC</span>
                  <span>
                    {formatINR(
                      (gstSummary?.gstr3b.itc_cgst ?? 0) +
                        (gstSummary?.gstr3b.itc_sgst ?? 0) +
                        (gstSummary?.gstr3b.itc_igst ?? 0) +
                        (gstSummary?.gstr3b.itc_cess ?? 0),
                    )}
                  </span>
                </div>
              </>
            )}
            <div className="flex justify-between border-t pt-2 text-base font-bold">
              <span>Net Profit / (Loss)</span>
              <span className={data.pnl.net_profit >= 0 ? 'text-emerald-700' : 'text-rose-700'}>{formatINR(data.pnl.net_profit)}</span>
            </div>
          </div>
        )}

        {tab === 'balance_sheet' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-2.5 text-sm">
              <h3 className="font-bold text-slate-900 border-b pb-2">Assets</h3>
              <div className="flex justify-between"><span>Cash &amp; Bank Balances</span><span>{formatINR(data.balance_sheet.assets.cash_and_bank)}</span></div>
              <div className="flex justify-between"><span>Sundry Debtors (Receivables)</span><span>{formatINR(data.balance_sheet.assets.receivables)}</span></div>
              <div className="flex justify-between"><span>Closing Stock Value</span><span>{formatINR(data.balance_sheet.assets.closing_stock)}</span></div>
              <div className="flex justify-between font-bold border-t pt-2"><span>Total Assets</span><span>{formatINR(data.balance_sheet.assets.total)}</span></div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-2.5 text-sm">
              <h3 className="font-bold text-slate-900 border-b pb-2">Liabilities &amp; Equity</h3>
              <div className="flex justify-between"><span>Sundry Creditors (Payables)</span><span>{formatINR(data.balance_sheet.liabilities.payables)}</span></div>
              <div className="flex justify-between"><span>Net GST Payable</span><span>{formatINR(data.balance_sheet.liabilities.net_gst_payable)}</span></div>
              <div className="flex justify-between"><span>Loan Accounts</span><span>{formatINR(data.balance_sheet.liabilities.loans)}</span></div>
              <div className="flex justify-between"><span>Retained Earnings (Net Profit)</span><span>{formatINR(data.balance_sheet.liabilities.retained_earnings)}</span></div>
              <div className="flex justify-between"><span>Opening Capital / Equity</span><span>{formatINR(data.balance_sheet.liabilities.opening_capital)}</span></div>
              <div className="flex justify-between font-bold border-t pt-2"><span>Total Liabilities &amp; Equity</span><span>{formatINR(data.balance_sheet.liabilities.total)}</span></div>
            </div>
            {!data.balance_sheet.balanced && (
              <div className="md:col-span-2 bg-amber-50 border border-amber-200 text-amber-800 rounded-xl px-4 py-3">
                Balance sheet difference: {formatINR(data.balance_sheet.difference)} (Assets − Liabilities). Opening capital is shown as {formatINR(data.balance_sheet.liabilities.opening_capital)} because no capital balance is recorded in the books — the difference is NOT hidden inside a plug figure. Record opening balances / capital to make both sides tally.
              </div>
            )}
            {data.balance_sheet.balanced && (
              <div className="md:col-span-2 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl px-4 py-3">Balance sheet tallies (difference {formatINR(data.balance_sheet.difference)}).</div>
            )}
          </div>
        )}

        {tab === 'trial_balance' && (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr><th className="px-4 py-3">Ledger Account</th><th className="px-4 py-3 text-right">Debit</th><th className="px-4 py-3 text-right">Credit</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.trial_balance.filter((r) => matches(r.account)).map((r, i) => (
                  <tr key={i}><td className="px-4 py-3 font-medium">{r.account}</td><td className="px-4 py-3 text-right">{r.debit ? formatINR(r.debit) : '—'}</td><td className="px-4 py-3 text-right">{r.credit ? formatINR(r.credit) : '—'}</td></tr>
                ))}
                {data.trial_balance_summary && (
                  <tr className="font-bold bg-slate-50"><td className="px-4 py-3">Total{data.trial_balance_summary.balanced ? ' (tallied)' : ` — difference ${formatINR(data.trial_balance_summary.difference)} (no plug figure; opening capital / opening balances are not recorded)`}</td><td className="px-4 py-3 text-right">{formatINR(data.trial_balance_summary.total_debit)}</td><td className="px-4 py-3 text-right">{formatINR(data.trial_balance_summary.total_credit)}</td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'day_book' && (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr><th className="px-4 py-3">Date</th><th className="px-4 py-3">Ref</th><th className="px-4 py-3">Type</th><th className="px-4 py-3">Party / Particulars</th><th className="px-4 py-3 text-right">Inflow</th><th className="px-4 py-3 text-right">Outflow</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.day_book.filter((d) => inDateRange(d.date) && matches(d.ref, d.kind, d.party)).map((d, i) => (
                  <tr key={i}><td className="px-4 py-2.5 text-slate-500">{d.date}</td><td className="px-4 py-2.5 font-mono text-xs">{d.ref}</td><td className="px-4 py-2.5 text-xs font-semibold">{d.kind}</td><td className="px-4 py-2.5">{d.party}</td><td className="px-4 py-2.5 text-right text-emerald-700">{d.debit ? formatINR(d.debit) : '—'}</td><td className="px-4 py-2.5 text-right text-rose-700">{d.credit ? formatINR(d.credit) : '—'}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'cash_flow' && (
          <div className="bg-white rounded-xl border border-slate-200 p-6 max-w-lg space-y-3 text-sm">
            <h3 className="font-bold text-base text-slate-900 border-b pb-2">Cash Flow Summary</h3>
            <div className="flex justify-between"><span>Operating Cash In (Payments-In)</span><span className="text-emerald-700 font-semibold">{formatINR(data.cash_flow.operating_in)}</span></div>
            <div className="flex justify-between"><span>Operating Cash Out (Payments-Out)</span><span className="text-rose-600">- {formatINR(data.cash_flow.operating_out)}</span></div>
            <div className="flex justify-between"><span>Business Expenses Out</span><span className="text-rose-600">- {formatINR(data.cash_flow.expenses_out)}</span></div>
            <div className="flex justify-between font-bold border-t pt-2 text-base"><span>Net Cash Flow</span><span>{formatINR(data.cash_flow.net_cash_flow)}</span></div>
          </div>
        )}

        {tab === 'aging' && (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr><th className="px-4 py-3">Invoice</th><th className="px-4 py-3">Party</th><th className="px-4 py-3">Date</th><th className="px-4 py-3">Age Bucket</th><th className="px-4 py-3 text-right">Due Amount</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.sale_aging.filter((a) => matches(a.invoice_no, a.party_name, a.bucket)).map((a, i) => (
                  <tr key={i}><td className="px-4 py-3 font-medium">{a.invoice_no}</td><td className="px-4 py-3">{a.party_name}</td><td className="px-4 py-3 text-slate-500">{a.invoice_date}</td><td className="px-4 py-3"><span className="px-2 py-0.5 rounded bg-amber-50 text-amber-700 text-xs font-medium">{a.bucket} ({a.days_old}d)</span></td><td className="px-4 py-3 text-right font-semibold">{formatINR(a.amount)}</td></tr>
                ))}
                {data.sale_aging.length === 0 && <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-400">No overdue receivables.</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'bill_pnl' && (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr><th className="px-4 py-3">Invoice</th><th className="px-4 py-3">Party</th><th className="px-4 py-3 text-right">Sale Value</th><th className="px-4 py-3 text-right">Est. Cost</th><th className="px-4 py-3 text-right">Margin</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.bill_wise_pnl.filter((b) => matches(b.invoice_no, b.party_name)).map((b, i) => (
                  <tr key={i}><td className="px-4 py-3 font-medium">{b.invoice_no}</td><td className="px-4 py-3">{b.party_name}</td><td className="px-4 py-3 text-right">{formatINR(b.sale_value)}</td><td className="px-4 py-3 text-right text-slate-500">{formatINR(b.est_cost)}</td><td className="px-4 py-3 text-right font-semibold text-emerald-700">{formatINR(b.margin)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'tds_tcs' && (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr><th className="px-4 py-3">Doc No</th><th className="px-4 py-3">Party</th><th className="px-4 py-3">Section</th><th className="px-4 py-3 text-right">Base</th><th className="px-4 py-3 text-right">Rate</th><th className="px-4 py-3 text-right">TDS / TCS</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.tds_tcs.filter((t) => matches(t.invoice_no, t.party_name, t.section)).map((t, i) => (
                  <tr key={i}><td className="px-4 py-3 font-medium">{t.invoice_no}</td><td className="px-4 py-3">{t.party_name}</td><td className="px-4 py-3 text-xs font-semibold">{t.section}</td><td className="px-4 py-3 text-right">{formatINR(t.base_amount)}</td><td className="px-4 py-3 text-right">{t.rate_pct}%</td><td className="px-4 py-3 text-right font-semibold">{formatINR(t.tax_amount)}</td></tr>
                ))}
                {data.tds_tcs.length === 0 && <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-400">No high-value transactions (&ge; ₹30,000) for TDS/TCS.</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'bank_statement' && (() => {
          const bankTxns = [
            ...payments
              .filter((p) => p.mode !== 'cash' && inDateRange(p.payment_date))
              .map((p) => ({
                date: p.payment_date,
                particulars: `${p.party_name || 'Party'} (${p.reference_no || p.payment_no})`,
                mode: p.mode,
                deposit: p.payment_type === 'in' ? p.amount : 0,
                withdrawal: p.payment_type === 'out' ? p.amount : 0,
              })),
            ...expenses
              .filter((e) => e.payment_mode !== 'cash' && inDateRange(e.expense_date))
              .map((e) => ({
                date: e.expense_date,
                particulars: `Expense: ${e.category}${e.notes ? ` - ${e.notes}` : ''}`,
                mode: e.payment_mode,
                deposit: 0,
                withdrawal: e.amount + e.gst_amount,
              })),
          ]
            .filter((t) => matches(t.particulars, t.mode, t.date))
            .sort((a, b) => a.date.localeCompare(b.date));
          const totalDep = bankTxns.reduce((s, t) => s + t.deposit, 0);
          const totalWd = bankTxns.reduce((s, t) => s + t.withdrawal, 0);
          return (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="bg-white rounded-xl border border-slate-200 p-4">
                  <p className="text-xs text-slate-500">Total Deposits</p>
                  <p className="text-xl font-bold text-emerald-700 mt-1">{formatINR(totalDep)}</p>
                </div>
                <div className="bg-white rounded-xl border border-slate-200 p-4">
                  <p className="text-xs text-slate-500">Total Withdrawals</p>
                  <p className="text-xl font-bold text-rose-700 mt-1">{formatINR(totalWd)}</p>
                </div>
                <div className="bg-white rounded-xl border border-slate-200 p-4">
                  <p className="text-xs text-slate-500">Net Bank Movement</p>
                  <p className="text-xl font-bold text-slate-900 mt-1">{formatINR(totalDep - totalWd)}</p>
                </div>
              </div>
              <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                    <tr><th className="px-4 py-3">Date</th><th className="px-4 py-3">Particulars</th><th className="px-4 py-3">Mode</th><th className="px-4 py-3 text-right">Deposit</th><th className="px-4 py-3 text-right">Withdrawal</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {bankTxns.map((t, i) => (
                      <tr key={i}>
                        <td className="px-4 py-3 text-slate-500">{t.date}</td>
                        <td className="px-4 py-3 font-medium text-slate-800">{t.particulars}</td>
                        <td className="px-4 py-3 uppercase text-xs text-slate-500">{t.mode}</td>
                        <td className="px-4 py-3 text-right text-emerald-700 font-medium">{t.deposit > 0 ? formatINR(t.deposit) : '—'}</td>
                        <td className="px-4 py-3 text-right text-rose-700 font-medium">{t.withdrawal > 0 ? formatINR(t.withdrawal) : '—'}</td>
                      </tr>
                    ))}
                    {bankTxns.length === 0 && <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-400">No non-cash bank transactions found for this period.</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })()}

        {tab === 'tds_report' && (() => {
          const rows = (data.tds_report || [])
            .filter((t) => tdsSectionFilter === 'all' || t.section.startsWith(tdsSectionFilter))
            .filter((t) => matches(t.invoice_no, t.party_name, t.section, t.gstin));
          const totalTax = rows.reduce((s, t) => s + t.tax_amount, 0);
          return (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 bg-white rounded-xl border border-slate-200 p-4">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-slate-600">Section:</span>
                  {['all', '194C', '194J', '194H', '194I'].map((sec) => (
                    <button
                      key={sec}
                      onClick={() => setTdsSectionFilter(sec)}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${tdsSectionFilter === sec ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
                    >
                      {sec === 'all' ? 'All Sections' : sec}
                    </button>
                  ))}
                </div>
                <div className="text-xs text-slate-600">Total TDS Deductible: <strong className="text-slate-900">{formatINR(totalTax)}</strong></div>
              </div>
              <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                    <tr><th className="px-4 py-3">Doc No</th><th className="px-4 py-3">Date</th><th className="px-4 py-3">Party</th><th className="px-4 py-3">GSTIN</th><th className="px-4 py-3">Section</th><th className="px-4 py-3 text-right">Base</th><th className="px-4 py-3 text-right">Rate</th><th className="px-4 py-3 text-right">TDS</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {rows.map((t, i) => (
                      <tr key={i}><td className="px-4 py-3 font-medium">{t.invoice_no}</td><td className="px-4 py-3 text-slate-500">{t.date}</td><td className="px-4 py-3">{t.party_name}</td><td className="px-4 py-3 font-mono text-xs text-slate-500">{t.gstin || '—'}</td><td className="px-4 py-3 text-xs font-semibold text-blue-700">{t.section}</td><td className="px-4 py-3 text-right">{formatINR(t.base_amount)}</td><td className="px-4 py-3 text-right">{t.rate_pct}%</td><td className="px-4 py-3 text-right font-semibold">{formatINR(t.tax_amount)}</td></tr>
                    ))}
                    {rows.length === 0 && <tr><td colSpan={8} className="px-4 py-8 text-center text-slate-400">No purchase/expense transactions qualify for TDS (&ge; ₹30,000).</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })()}

        {tab === 'tcs_report' && (() => {
          const rows = (data.tcs_report || []).filter((t) => matches(t.invoice_no, t.party_name, t.section, t.gstin));
          const totalTax = rows.reduce((s, t) => s + t.tax_amount, 0);
          return (
            <div className="space-y-4">
              <div className="bg-white rounded-xl border border-slate-200 p-4 flex items-center justify-between">
                <span className="text-xs text-slate-600">Section 206C(1H) — Sale of Goods (&ge; ₹50,000 threshold preview)</span>
                <span className="text-xs text-slate-600">Total TCS Collectible: <strong className="text-slate-900">{formatINR(totalTax)}</strong></span>
              </div>
              <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                    <tr><th className="px-4 py-3">Doc No</th><th className="px-4 py-3">Date</th><th className="px-4 py-3">Party</th><th className="px-4 py-3">GSTIN</th><th className="px-4 py-3">Section</th><th className="px-4 py-3 text-right">Base</th><th className="px-4 py-3 text-right">Rate</th><th className="px-4 py-3 text-right">TCS</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {rows.map((t, i) => (
                      <tr key={i}><td className="px-4 py-3 font-medium">{t.invoice_no}</td><td className="px-4 py-3 text-slate-500">{t.date}</td><td className="px-4 py-3">{t.party_name}</td><td className="px-4 py-3 font-mono text-xs text-slate-500">{t.gstin || '—'}</td><td className="px-4 py-3 text-xs font-semibold text-emerald-700">{t.section}</td><td className="px-4 py-3 text-right">{formatINR(t.base_amount)}</td><td className="px-4 py-3 text-right">{t.rate_pct}%</td><td className="px-4 py-3 text-right font-semibold">{formatINR(t.tax_amount)}</td></tr>
                    ))}
                    {rows.length === 0 && <tr><td colSpan={8} className="px-4 py-8 text-center text-slate-400">No sale invoices qualify for TCS (&ge; ₹50,000).</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })()}

        {tab === 'h1' && (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr><th className="px-4 py-3">Invoice</th><th className="px-4 py-3">Date</th><th className="px-4 py-3">Patient / Party</th><th className="px-4 py-3">Drug / Item</th><th className="px-4 py-3">HSN</th><th className="px-4 py-3 text-right">Qty</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.schedule_h1.filter((h) => matches(h.invoice_no, h.party_name, h.item_name, h.hsn_sac)).map((h, i) => (
                  <tr key={i}><td className="px-4 py-3 font-medium">{h.invoice_no}</td><td className="px-4 py-3">{h.date}</td><td className="px-4 py-3">{h.party_name}</td><td className="px-4 py-3">{h.item_name}</td><td className="px-4 py-3 font-mono text-xs">{h.hsn_sac}</td><td className="px-4 py-3 text-right">{h.qty}</td></tr>
                ))}
                {data.schedule_h1.length === 0 && <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-400">No Schedule H1 (HSN 30xx) drug sales recorded.</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'party_pnl' && (
          <div className="space-y-4">
            {data.party_wise_pnl.length > 0 && (
              <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-2.5">
                <h3 className="text-xs font-semibold uppercase text-slate-500">Top Parties by Sales</h3>
                {(() => {
                  const maxS = Math.max(1, ...data.party_wise_pnl.map((x) => x.sales));
                  return data.party_wise_pnl.slice(0, 6).map((p, i) => (
                    <div key={i} className="space-y-1 text-xs">
                      <div className="flex justify-between font-medium"><span>{p.party_name}</span><span>{formatINR(p.sales)} (Profit: {formatINR(p.profit)})</span></div>
                      <div className="h-2 bg-slate-100 rounded-full overflow-hidden"><div className="h-full bg-rose-600 rounded-full" style={{ width: `${Math.max(3, (p.sales / maxS) * 100)}%` }} /></div>
                    </div>
                  ));
                })()}
              </div>
            )}
            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                  <tr><th className="px-4 py-3">Party</th><th className="px-4 py-3 text-right">Invoices</th><th className="px-4 py-3 text-right">Sales</th><th className="px-4 py-3 text-right">COGS</th><th className="px-4 py-3 text-right">Profit</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.party_wise_pnl.filter((p) => matches(p.party_name)).map((p, i) => (
                    <tr key={i}><td className="px-4 py-3 font-medium">{p.party_name}</td><td className="px-4 py-3 text-right">{p.invoice_count}</td><td className="px-4 py-3 text-right">{formatINR(p.sales)}</td><td className="px-4 py-3 text-right text-slate-500">{formatINR(p.cost)}</td><td className={`px-4 py-3 text-right font-semibold ${p.profit >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>{formatINR(p.profit)}</td></tr>
                  ))}
                  {data.party_wise_pnl.length === 0 && <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-400">No party sales recorded.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'item_pnl' && (
          <div className="space-y-4">
            {data.item_wise_pnl.length > 0 && (
              <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-2.5">
                <h3 className="text-xs font-semibold uppercase text-slate-500">Top Items by Revenue</h3>
                {(() => {
                  const maxR = Math.max(1, ...data.item_wise_pnl.map((x) => x.revenue));
                  return data.item_wise_pnl.slice(0, 6).map((it, i) => (
                    <div key={i} className="space-y-1 text-xs">
                      <div className="flex justify-between font-medium"><span>{it.item_name}</span><span>{formatINR(it.revenue)} ({it.margin_pct}% margin)</span></div>
                      <div className="h-2 bg-slate-100 rounded-full overflow-hidden"><div className="h-full bg-blue-600 rounded-full" style={{ width: `${Math.max(3, (it.revenue / maxR) * 100)}%` }} /></div>
                    </div>
                  ));
                })()}
              </div>
            )}
            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                  <tr><th className="px-4 py-3">Item</th><th className="px-4 py-3">HSN</th><th className="px-4 py-3 text-right">Qty Sold</th><th className="px-4 py-3 text-right">Revenue</th><th className="px-4 py-3 text-right">Cost</th><th className="px-4 py-3 text-right">Profit</th><th className="px-4 py-3 text-right">Margin</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.item_wise_pnl.filter((it) => matches(it.item_name, it.hsn_sac)).map((it, i) => (
                    <tr key={i}><td className="px-4 py-3 font-medium">{it.item_name}</td><td className="px-4 py-3 font-mono text-xs">{it.hsn_sac}</td><td className="px-4 py-3 text-right">{it.qty_sold}</td><td className="px-4 py-3 text-right">{formatINR(it.revenue)}</td><td className="px-4 py-3 text-right text-slate-500">{formatINR(it.cost)}</td><td className="px-4 py-3 text-right font-semibold text-emerald-700">{formatINR(it.profit)}</td><td className="px-4 py-3 text-right">{it.margin_pct}%</td></tr>
                  ))}
                  {data.item_wise_pnl.length === 0 && <tr><td colSpan={7} className="px-4 py-6 text-center text-slate-400">No item sales recorded.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'expense_cat' && (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr><th className="px-4 py-3">Expense Category</th><th className="px-4 py-3 text-right">Entries</th><th className="px-4 py-3 text-right">GST Input</th><th className="px-4 py-3 text-right">Total Spend</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.expense_categories.filter((e) => matches(e.category)).map((e, i) => (
                  <tr key={i}><td className="px-4 py-3 font-medium">{e.category}</td><td className="px-4 py-3 text-right">{e.count}</td><td className="px-4 py-3 text-right">{formatINR(e.gst_amount)}</td><td className="px-4 py-3 text-right font-semibold text-rose-700">{formatINR(e.total_amount)}</td></tr>
                ))}
                {data.expense_categories.length === 0 && <tr><td colSpan={4} className="px-4 py-6 text-center text-slate-400">No expenses recorded yet.</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'stock_summary' && (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr><th className="px-4 py-3">Item</th><th className="px-4 py-3">SKU</th><th className="px-4 py-3">HSN</th><th className="px-4 py-3 text-right">Stock Qty</th><th className="px-4 py-3 text-right">Purchase Rate</th><th className="px-4 py-3 text-right">Stock Value</th><th className="px-4 py-3">Status</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.stock_summary.filter((s) => matches(s.item_name, s.sku, s.hsn_sac)).map((s, i) => (
                  <tr key={i}><td className="px-4 py-3 font-medium">{s.item_name}</td><td className="px-4 py-3 font-mono text-xs">{s.sku}</td><td className="px-4 py-3 font-mono text-xs">{s.hsn_sac}</td><td className="px-4 py-3 text-right font-semibold">{s.stock_qty}</td><td className="px-4 py-3 text-right">{formatINR(s.purchase_price)}</td><td className="px-4 py-3 text-right font-semibold">{formatINR(s.stock_value)}</td><td className="px-4 py-3">{s.low_stock ? <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-700 text-xs font-semibold">Low Stock</span> : <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 text-xs font-semibold">Healthy</span>}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'low_stock' && (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr><th className="px-4 py-3">Item</th><th className="px-4 py-3">SKU</th><th className="px-4 py-3 text-right">Current Qty</th><th className="px-4 py-3 text-right">Min Stock</th><th className="px-4 py-3 text-right">Reorder Value</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.stock_summary.filter((s) => s.low_stock && matches(s.item_name, s.sku, s.hsn_sac)).map((s, i) => (
                  <tr key={i}><td className="px-4 py-3 font-medium">{s.item_name}</td><td className="px-4 py-3 font-mono text-xs">{s.sku}</td><td className="px-4 py-3 text-right font-semibold text-rose-700">{s.stock_qty}</td><td className="px-4 py-3 text-right">{s.min_stock}</td><td className="px-4 py-3 text-right font-semibold">{formatINR(Math.max(0, s.min_stock - s.stock_qty) * s.purchase_price)}</td></tr>
                ))}
                {data.stock_summary.filter((s) => s.low_stock).length === 0 && (
                  <tr><td colSpan={5} className="px-4 py-6 text-center text-emerald-600 font-medium">All items are above minimum stock levels.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'hsn_summary' && (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr><th className="px-4 py-3">HSN / SAC</th><th className="px-4 py-3 text-right">Qty</th><th className="px-4 py-3 text-right">Taxable Value</th><th className="px-4 py-3 text-right">CGST</th><th className="px-4 py-3 text-right">SGST</th><th className="px-4 py-3 text-right">IGST</th><th className="px-4 py-3 text-right">Total Value</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(data.hsn_summary || []).filter((h) => matches(h.hsn_sac)).map((h, i) => (
                  <tr key={i}><td className="px-4 py-3 font-mono text-xs font-semibold">{h.hsn_sac}</td><td className="px-4 py-3 text-right">{h.qty}</td><td className="px-4 py-3 text-right">{formatINR(h.taxable_value)}</td><td className="px-4 py-3 text-right">{formatINR(h.cgst)}</td><td className="px-4 py-3 text-right">{formatINR(h.sgst)}</td><td className="px-4 py-3 text-right">{formatINR(h.igst)}</td><td className="px-4 py-3 text-right font-semibold">{formatINR(h.total_value)}</td></tr>
                ))}
                {(data.hsn_summary || []).length === 0 && <tr><td colSpan={7} className="px-4 py-6 text-center text-slate-400">No HSN-wise sales recorded.</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'gstr1_report' && (() => {
          const g1 = gstSummary?.gstr1;
          const errs = g1?.errors;
          return (
            <div className="space-y-4">
              {errs && (
                <div className="bg-white rounded-xl border border-slate-200 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-slate-800 uppercase">GSTR Errors:</span>
                    <span className={`px-2 py-0.5 rounded-full font-semibold ${errs.business.length > 0 ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-700'}`}>
                      Business: {errs.business.length || '✓'}
                    </span>
                    <span className={`px-2 py-0.5 rounded-full font-semibold ${errs.item.length > 0 ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-700'}`}>
                      Item: {errs.item.length || '✓'}
                    </span>
                    <span className={`px-2 py-0.5 rounded-full font-semibold ${errs.party.length > 0 ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-700'}`}>
                      Party: {errs.party.length || '✓'}
                    </span>
                    <span className={`px-2 py-0.5 rounded-full font-semibold ${errs.invoice.length > 0 ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-700'}`}>
                      Invoice: {errs.invoice.length || '✓'}
                    </span>
                  </div>
                  {onOpenGstReturns && (
                    <button type="button" onClick={onOpenGstReturns} className="font-semibold text-blue-600 hover:underline cursor-pointer">
                      See All Errors &amp; Transaction View →
                    </button>
                  )}
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="bg-white rounded-xl border border-slate-200 p-4">
                  <p className="text-xs text-slate-500">B2B Supplies ({g1?.b2b_count ?? 0})</p>
                  <p className="text-lg font-bold text-slate-900 mt-1">{formatINR(g1?.b2b_taxable ?? 0)}</p>
                </div>
                <div className="bg-white rounded-xl border border-slate-200 p-4">
                  <p className="text-xs text-slate-500">B2C Supplies ({g1?.b2c_count ?? 0})</p>
                  <p className="text-lg font-bold text-slate-900 mt-1">{formatINR(g1?.b2c_taxable ?? 0)}</p>
                </div>
                <div className="bg-white rounded-xl border border-slate-200 p-4">
                  <p className="text-xs text-slate-500">CDNR Registered Notes ({g1?.cdnr_count ?? 0})</p>
                  <p className="text-lg font-bold text-rose-700 mt-1">{formatINR(g1?.cdnr_taxable ?? 0)}</p>
                </div>
              </div>
              {onOpenGstReturns && (
                <button type="button" onClick={onOpenGstReturns} className="text-xs font-semibold text-blue-600 hover:underline cursor-pointer">
                  Open Full GSTR-1 / 3B / 9 Filing &amp; JSON Export →
                </button>
              )}
            </div>
          );
        })()}

        {tab === 'gstr2_report' && (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr>
                  <th className="px-4 py-3">GSTIN / UIN</th>
                  <th className="px-4 py-3">Party Name</th>
                  <th className="px-4 py-3">No.</th>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3 text-right">Value</th>
                  <th className="px-4 py-3 text-right">ITC Tax</th>
                  <th className="px-4 py-3">ITC Eligible</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(gstSummary?.gstr2b_itc || []).filter((r) => matches(r.supplier_name, r.supplier_gstin, r.invoice_no)).map((r) => (
                  <tr key={r.invoice_id}>
                    <td className="px-4 py-2.5 font-mono text-xs">{r.supplier_gstin}</td>
                    <td className="px-4 py-2.5 font-medium">{r.supplier_name}</td>
                    <td className="px-4 py-2.5 font-mono text-xs">{r.invoice_no}</td>
                    <td className="px-4 py-2.5 text-slate-500">{r.invoice_date}</td>
                    <td className="px-4 py-2.5 text-right">{formatINR(r.taxable_value)}</td>
                    <td className="px-4 py-2.5 text-right font-semibold">{formatINR(r.cgst + r.sgst + r.igst + r.cess)}</td>
                    <td className="px-4 py-2.5">
                      <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${r.itc_eligible ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                        {r.itc_eligible ? 'Eligible' : 'Unregistered'}
                      </span>
                    </td>
                  </tr>
                ))}
                {(gstSummary?.gstr2b_itc || []).length === 0 && (
                  <tr><td colSpan={7} className="px-4 py-6 text-center text-slate-400">No purchase bills for GSTR-2 in this period.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'tax_rate_summary' && (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr><th className="px-4 py-3">GST Slab</th><th className="px-4 py-3 text-right">Taxable Value</th><th className="px-4 py-3 text-right">CGST</th><th className="px-4 py-3 text-right">SGST</th><th className="px-4 py-3 text-right">IGST</th><th className="px-4 py-3 text-right">Total Tax</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(data.tax_rate_summary || []).map((r, i) => (
                  <tr key={i}><td className="px-4 py-3 font-semibold">{r.gst_rate}% GST</td><td className="px-4 py-3 text-right">{formatINR(r.taxable_value)}</td><td className="px-4 py-3 text-right">{formatINR(r.cgst)}</td><td className="px-4 py-3 text-right">{formatINR(r.sgst)}</td><td className="px-4 py-3 text-right">{formatINR(r.igst)}</td><td className="px-4 py-3 text-right font-semibold text-rose-700">{formatINR(r.total_tax)}</td></tr>
                ))}
                {(data.tax_rate_summary || []).length === 0 && <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-400">No taxable sales recorded.</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'discounts' && (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr><th className="px-4 py-3">Invoice</th><th className="px-4 py-3">Date</th><th className="px-4 py-3">Party</th><th className="px-4 py-3 text-right">Discount Allowed</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.discount_summary.filter((d) => matches(d.invoice_no, d.party_name)).map((d, i) => (
                  <tr key={i}><td className="px-4 py-3 font-medium">{d.invoice_no}</td><td className="px-4 py-3">{d.date}</td><td className="px-4 py-3">{d.party_name}</td><td className="px-4 py-3 text-right font-semibold text-rose-700">{formatINR(d.discount_amount)}</td></tr>
                ))}
                {data.discount_summary.length === 0 && <tr><td colSpan={4} className="px-4 py-6 text-center text-slate-400">No invoice discounts recorded.</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'all_parties' && (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr>
                  <th className="px-4 py-3">Party Name</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3">GSTIN</th>
                  <th className="px-4 py-3">State</th>
                  <th className="px-4 py-3">Phone</th>
                  <th className="px-4 py-3 text-right">Opening Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {parties.filter((p) => matches(p.name, p.gstin, p.phone)).map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-2.5 font-medium text-slate-900">{p.name}</td>
                    <td className="px-4 py-2.5 capitalize text-xs text-slate-600">{p.type}</td>
                    <td className="px-4 py-2.5 font-mono text-xs">{p.gstin || 'Unregistered'}</td>
                    <td className="px-4 py-2.5 text-slate-600">{p.state_name}</td>
                    <td className="px-4 py-2.5 text-slate-600">{p.phone || '—'}</td>
                    <td className="px-4 py-2.5 text-right font-semibold">{formatINR(p.opening_balance)}</td>
                  </tr>
                ))}
                {parties.length === 0 && <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-400">No parties added yet.</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {(tab === 'expense_list' || tab === 'expense_item') && (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Category</th>
                  <th className="px-4 py-3">Vendor / Item</th>
                  <th className="px-4 py-3">Mode</th>
                  <th className="px-4 py-3 text-right">Amount</th>
                  <th className="px-4 py-3 text-right">GST</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {expenses.filter((e) => matches(e.category, e.vendor_name, e.notes)).map((e) => (
                  <tr key={e.id}>
                    <td className="px-4 py-2.5 text-slate-500">{e.expense_date}</td>
                    <td className="px-4 py-2.5 font-medium text-slate-900">{e.category}</td>
                    <td className="px-4 py-2.5">{e.vendor_name || e.notes || '—'}</td>
                    <td className="px-4 py-2.5 uppercase text-xs text-slate-600">{e.payment_mode}</td>
                    <td className="px-4 py-2.5 text-right font-semibold">{formatINR(e.amount)}</td>
                    <td className="px-4 py-2.5 text-right text-slate-600">{formatINR(e.gst_amount)}</td>
                  </tr>
                ))}
                {expenses.length === 0 && <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-400">No expenses recorded in this period.</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {(tab === 'orders_report' || tab === 'order_items_report') && (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Ref No.</th>
                  <th className="px-4 py-3">Order Type</th>
                  <th className="px-4 py-3">Party</th>
                  <th className="px-4 py-3 text-right">Amount</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {estimates
                  .filter((e) => e.doc_kind === 'sale_order' || e.doc_kind === 'purchase_order' || e.doc_kind === 'estimate')
                  .filter((e) => matches(e.quote_no, e.party_name || ''))
                  .map((e) => (
                    <tr key={e.id}>
                      <td className="px-4 py-2.5 text-slate-500">{e.quote_date}</td>
                      <td className="px-4 py-2.5 font-mono text-xs font-semibold">{e.quote_no}</td>
                      <td className="px-4 py-2.5 uppercase text-xs text-slate-600">{e.doc_kind.replace('_', ' ')}</td>
                      <td className="px-4 py-2.5">{e.party_name}</td>
                      <td className="px-4 py-2.5 text-right font-semibold">{formatINR(e.grand_total)}</td>
                      <td className="px-4 py-2.5">
                        <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${e.status === 'converted' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                          {e.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                {estimates.length === 0 && <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-400">No sale or purchase orders yet.</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'loan_statement' && (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr>
                  <th className="px-4 py-3">Loan Name</th>
                  <th className="px-4 py-3">Lender</th>
                  <th className="px-4 py-3 text-right">Principal</th>
                  <th className="px-4 py-3 text-right">Interest %</th>
                  <th className="px-4 py-3 text-right">Outstanding Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loans.filter((l) => matches(l.account_no, l.lender_name)).map((l) => (
                  <tr key={l.id}>
                    <td className="px-4 py-2.5 font-medium text-slate-900">{l.account_no}</td>
                    <td className="px-4 py-2.5 text-slate-600">{l.lender_name}</td>
                    <td className="px-4 py-2.5 text-right">{formatINR(l.principal)}</td>
                    <td className="px-4 py-2.5 text-right">{l.interest_rate}%</td>
                    <td className="px-4 py-2.5 text-right font-semibold text-rose-700">{formatINR(l.balance)}</td>
                  </tr>
                ))}
                {loans.length === 0 && <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-400">No loan accounts added yet.</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {(tab === 'form_27eq' || tab === 'tcs_receivable' || tab === 'tds_payable' || tab === 'tds_receivable') && (
          <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-center justify-between border-b pb-3">
              <div>
                <h3 className="font-bold text-slate-900">{REPORT_TITLES[tab]}</h3>
                <p className="text-xs text-slate-500">Auto-computed from {invoices.length} invoices &amp; {payments.length} payment vouchers</p>
              </div>
              <span className="px-3 py-1 rounded-full text-xs font-semibold bg-blue-50 text-blue-700">FY 2026-27</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
              <div className="bg-slate-50 rounded-lg p-4">
                <div className="text-xs text-slate-500">Eligible Turnover / Base</div>
                <div className="text-lg font-bold text-slate-900 mt-1">
                  {formatINR(invoices.filter((i) => i.doc_type === 'sale').reduce((s, i) => s + i.subtotal, 0))}
                </div>
              </div>
              <div className="bg-slate-50 rounded-lg p-4">
                <div className="text-xs text-slate-500">TDS / TCS Computed</div>
                <div className="text-lg font-bold text-emerald-700 mt-1">
                  {formatINR(data.tds_tcs.reduce((s, i) => s + i.tax_amount, 0))}
                </div>
              </div>
              <div className="bg-slate-50 rounded-lg p-4">
                <div className="text-xs text-slate-500">Filing Status</div>
                <div className="text-sm font-semibold text-slate-800 mt-1.5">Ready for Quarterly Return</div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
