import { useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  BarChart3,
  Bot,
  ChevronRight,
  FileCheck2,
  IndianRupee,
  Landmark,
  Package,
  PackageCheck,
  Plus,
  ReceiptText,
  Scale,
  ShieldCheck,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react';
import { formatINR } from '../api';
import type { Expense, FinancialReportData, GstReturnSummary, Invoice, Item, Payment } from '../types';
import type { NavTab } from './Sidebar';

interface DashboardViewProps {
  invoices: Invoice[];
  items: Item[];
  payments: Payment[];
  expenses: Expense[];
  gstSummary: GstReturnSummary | null;
  finReports?: FinancialReportData | null;
  onNavigate: (tab: NavTab) => void;
  onOpenReport?: (reportTab: string) => void;
}

const MOST_USED_REPORTS: Array<{ label: string; reportTab: string }> = [
  { label: 'Sale Report', reportTab: 'sale_invoices' },
  { label: 'All Transactions', reportTab: 'all_txns' },
  { label: 'Daybook Report', reportTab: 'day_book' },
  { label: 'Party Statement', reportTab: 'party_statement' },
];

export function DashboardView({
  invoices,
  items,
  payments,
  expenses,
  gstSummary,
  finReports,
  onNavigate,
  onOpenReport,
}: DashboardViewProps) {
  const [chartRange, setChartRange] = useState<'month' | 'all'>('month');

  const saleInvoices = invoices.filter((i) => i.doc_type === 'sale' && i.status !== 'cancelled');
  const purchaseInvoices = invoices.filter((i) => i.doc_type === 'purchase' && i.status !== 'cancelled');

  const salesTotal = saleInvoices.reduce((s, i) => s + i.grand_total, 0);
  const receivableInvoices = saleInvoices.filter((i) => i.status === 'posted');
  const receivable = receivableInvoices.reduce((s, i) => s + i.grand_total, 0);
  const receivablePartyCount = new Set(receivableInvoices.map((i) => i.party_id)).size;

  const payableInvoices = purchaseInvoices.filter((i) => i.status === 'posted');
  const payable = payableInvoices.reduce((s, i) => s + i.grand_total, 0);
  const payablePartyCount = new Set(payableInvoices.map((i) => i.party_id)).size;

  const cashIn = payments.filter((p) => p.payment_type === 'in').reduce((s, p) => s + p.amount, 0);
  const cashOut = payments.filter((p) => p.payment_type === 'out').reduce((s, p) => s + p.amount, 0);
  const totalExp = expenses.reduce((s, e) => s + e.amount, 0);
  const netCashFlow = cashIn - cashOut - totalExp;

  const stockValue = items.reduce((s, it) => s + it.stock_qty * it.purchase_price, 0);
  const lowStockItems = items.filter((it) => it.stock_qty <= it.min_stock);
  const netGst = gstSummary?.gstr3b.total_net_payable ?? 0;

  const chartPoints = useMemo(() => {
    const pts: Array<{ label: string; value: number }> = [];
    if (chartRange === 'all' && finReports && finReports.monthly_series.length > 0) {
      for (const m of finReports.monthly_series) {
        pts.push({ label: m.month, value: m.sales });
      }
    } else {
      const byDay = new Map<string, number>();
      for (const inv of saleInvoices) {
        const d = inv.invoice_date.slice(0, 10);
        byDay.set(d, (byDay.get(d) ?? 0) + inv.grand_total);
      }
      const sorted = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0]));
      if (sorted.length === 1) {
        pts.push({ label: 'Start', value: 0 });
        pts.push({ label: sorted[0][0].slice(5), value: sorted[0][1] });
        pts.push({ label: 'End', value: 0 });
      } else {
        for (const [d, v] of sorted) pts.push({ label: d.slice(5), value: v });
      }
    }
    if (pts.length === 0) {
      pts.push({ label: '1 Dec', value: 0 }, { label: '15 Dec', value: 0 }, { label: '31 Dec', value: 0 });
    }
    return pts;
  }, [chartRange, finReports, saleInvoices]);

  const maxChart = Math.max(100, ...chartPoints.map((p) => p.value));
  const w = 600;
  const h = 150;
  const padX = 20;
  const padY = 14;
  const coords = chartPoints.map((p, i) => {
    const x = chartPoints.length === 1 ? w / 2 : padX + (i / (chartPoints.length - 1)) * (w - padX * 2);
    const y = h - padY - (p.value / maxChart) * (h - padY * 2);
    return { x, y, ...p };
  });
  const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(h - padY).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(h - padY).toFixed(1)} Z`;

  return (
    <div className="space-y-5">
      {/* Quick Actions Strip */}
      <div className="bg-white rounded-xl border border-slate-200 p-3.5 shadow-2xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider mr-1">Quick Actions:</span>
          <button
            type="button"
            onClick={() => onNavigate('billing')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> Sale Invoice
          </button>
          <button
            type="button"
            onClick={() => onNavigate('estimates')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold cursor-pointer"
          >
            <ReceiptText className="w-3.5 h-3.5" /> Estimate / Quote
          </button>
          <button
            type="button"
            onClick={() => onNavigate('payments')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-xs font-semibold cursor-pointer"
          >
            <Wallet className="w-3.5 h-3.5" /> Payment In / Out
          </button>
          <button
            type="button"
            onClick={() => onNavigate('parties')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold cursor-pointer"
          >
            <Users className="w-3.5 h-3.5" /> Parties
          </button>
          <button
            type="button"
            onClick={() => onNavigate('items')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold cursor-pointer"
          >
            <Package className="w-3.5 h-3.5" /> Items
          </button>
          <button
            type="button"
            onClick={() => onNavigate('inventory_adv')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-xs font-semibold cursor-pointer"
          >
            <Scale className="w-3.5 h-3.5" /> Bill OCR / Stock
          </button>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('reports')}
          className="text-xs font-semibold text-blue-600 hover:underline inline-flex items-center gap-1 cursor-pointer"
        >
          <BarChart3 className="w-3.5 h-3.5" /> All Reports
        </button>
      </div>

      {/* Top 4 KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div
          onClick={() => onNavigate('billing')}
          className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs flex items-start justify-between cursor-pointer hover:border-blue-300 transition-colors"
        >
          <div>
            <p className="text-xs font-medium text-slate-500">Total Sales</p>
            <p className="text-xl font-bold text-slate-900 mt-1">{formatINR(salesTotal)}</p>
            <p className="text-[11px] text-slate-500 mt-1.5">{saleInvoices.length} invoices recorded</p>
          </div>
          <div className="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
            <TrendingUp className="w-4 h-4" />
          </div>
        </div>

        <div
          onClick={() => onNavigate('parties')}
          className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs flex items-start justify-between cursor-pointer hover:border-emerald-300 transition-colors"
        >
          <div>
            <p className="text-xs font-medium text-slate-500">To Receive (Receivable)</p>
            <p className="text-xl font-bold text-emerald-700 mt-1">{formatINR(receivable)}</p>
            <p className="text-[11px] text-slate-500 mt-1.5">
              {receivablePartyCount > 0 ? `From ${receivablePartyCount} ${receivablePartyCount === 1 ? 'Party' : 'Parties'}` : 'All caught up'}
            </p>
          </div>
          <div className="w-9 h-9 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
            <ArrowDownLeft className="w-4 h-4" />
          </div>
        </div>

        <div
          onClick={() => onNavigate('parties')}
          className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs flex items-start justify-between cursor-pointer hover:border-rose-300 transition-colors"
        >
          <div>
            <p className="text-xs font-medium text-slate-500">To Pay (Payable)</p>
            <p className="text-xl font-bold text-rose-600 mt-1">{formatINR(payable)}</p>
            <p className="text-[11px] text-slate-500 mt-1.5">
              {payablePartyCount > 0 ? `To ${payablePartyCount} ${payablePartyCount === 1 ? 'Party' : 'Parties'}` : 'No pending payables'}
            </p>
          </div>
          <div className="w-9 h-9 rounded-lg bg-rose-50 text-rose-600 flex items-center justify-center shrink-0">
            <ArrowUpRight className="w-4 h-4" />
          </div>
        </div>

        <div
          onClick={() => onNavigate('banking')}
          className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs flex items-start justify-between cursor-pointer hover:border-indigo-300 transition-colors"
        >
          <div>
            <p className="text-xs font-medium text-slate-500">Net Cash &amp; Bank Flow</p>
            <p className="text-xl font-bold text-slate-900 mt-1">{formatINR(netCashFlow)}</p>
            <p className="text-[11px] text-slate-500 mt-1.5">Stock Value: {formatINR(stockValue)}</p>
          </div>
          <div className="w-9 h-9 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
            <IndianRupee className="w-4 h-4" />
          </div>
        </div>
      </div>

      {/* Main 2/3 + 1/3 Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Left 2/3 Column */}
        <div className="lg:col-span-2 space-y-4">
          {/* Sales Trend Chart */}
          <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-2xs space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Sales Trend</h3>
                <p className="text-xs text-slate-500">Revenue performance over time</p>
              </div>
              <select
                value={chartRange}
                onChange={(e) => setChartRange(e.target.value as 'month' | 'all')}
                className="bg-slate-50 border border-slate-200 text-slate-700 rounded-lg px-3 py-1.5 text-xs font-medium focus:outline-none"
              >
                <option value="month">This Month</option>
                <option value="all">Monthly Trend</option>
              </select>
            </div>

            <div className="w-full overflow-hidden">
              <svg viewBox={`0 0 ${w} ${h + 18}`} className="w-full h-44">
                <defs>
                  <linearGradient id="saleAreaGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#0075e8" stopOpacity="0.24" />
                    <stop offset="100%" stopColor="#0075e8" stopOpacity="0.02" />
                  </linearGradient>
                </defs>
                {[0.25, 0.5, 0.75, 1].map((frac) => {
                  const y = h - padY - frac * (h - padY * 2);
                  return <line key={frac} x1={padX} y1={y} x2={w - padX} y2={y} stroke="#eef1f6" strokeWidth="1" />;
                })}
                <line x1={padX} y1={h - padY} x2={w - padX} y2={h - padY} stroke="#dde2e7" strokeWidth="1" />
                <path d={areaPath} fill="url(#saleAreaGrad)" />
                <path d={linePath} fill="none" stroke="#0075e8" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
                {coords.map((c, idx) => (
                  <g key={idx}>
                    <circle cx={c.x} cy={c.y} r="3" fill="#0075e8" />
                    <text x={c.x} y={h + 10} textAnchor="middle" fontSize="10" fill="#64748b">
                      {c.label}
                    </text>
                  </g>
                ))}
              </svg>
            </div>
          </div>

          {/* Recent Transactions */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-bold text-sm text-slate-900">Recent Transactions</h3>
              <button
                type="button"
                onClick={() => onNavigate('billing')}
                className="text-xs font-semibold text-blue-600 hover:underline cursor-pointer"
              >
                View All →
              </button>
            </div>
            {invoices.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No invoices yet. Click <strong>+ Sale Invoice</strong> above to create your first bill.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-500 uppercase border-b border-slate-100">
                    <tr>
                      <th className="px-4 py-2.5">Doc No</th>
                      <th className="px-4 py-2.5">Type</th>
                      <th className="px-4 py-2.5">Party</th>
                      <th className="px-4 py-2.5 text-right">Total</th>
                      <th className="px-4 py-2.5">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {invoices.slice(0, 6).map((inv) => (
                      <tr key={inv.id} className="hover:bg-slate-50">
                        <td className="px-4 py-2.5 font-semibold text-slate-900">{inv.invoice_no}</td>
                        <td className="px-4 py-2.5 capitalize text-slate-600">{inv.doc_type.replace('_', ' ')}</td>
                        <td className="px-4 py-2.5 text-slate-700">{inv.party_name}</td>
                        <td className="px-4 py-2.5 text-right font-semibold text-slate-900">{formatINR(inv.grand_total)}</td>
                        <td className="px-4 py-2.5">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold capitalize ${
                              inv.status === 'paid'
                                ? 'bg-emerald-50 text-emerald-700'
                                : inv.status === 'posted'
                                  ? 'bg-amber-50 text-amber-700'
                                  : 'bg-slate-100 text-slate-600'
                            }`}
                          >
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

          {/* Most Used Reports Quick Links */}
          <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">Most Used Reports</h3>
              <button
                type="button"
                onClick={() => (onOpenReport ? onOpenReport('sale_invoices') : onNavigate('reports'))}
                className="text-xs font-semibold text-blue-600 hover:underline cursor-pointer"
              >
                View All
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {MOST_USED_REPORTS.map((r) => (
                <button
                  key={r.reportTab}
                  type="button"
                  onClick={() => (onOpenReport ? onOpenReport(r.reportTab) : onNavigate('reports'))}
                  className="flex items-center justify-between px-3 py-2.5 rounded-lg border border-slate-200 bg-slate-50/50 hover:bg-blue-50/50 hover:border-blue-200 text-xs font-medium text-slate-700 transition-colors cursor-pointer"
                >
                  <span className="truncate">{r.label}</span>
                  <ChevronRight className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Right 1/3 Column */}
        <div className="space-y-4">
          {/* GST & Compliance Card */}
          <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs space-y-3">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <ShieldCheck className="w-4 h-4 text-rose-600" /> GST &amp; Filing Status
              </span>
              <span className="text-xs font-bold text-rose-600">{formatINR(netGst)}</span>
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100">
                <p className="text-slate-500">GSTR-1 Ready</p>
                <p className="font-bold text-slate-900 mt-0.5">
                  {(gstSummary?.gstr1.b2b_count ?? 0) + (gstSummary?.gstr1.b2c_count ?? 0)} bills
                </p>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100">
                <p className="text-slate-500">GSTR-3B Net</p>
                <p className="font-bold text-slate-900 mt-0.5">{netGst > 0 ? 'Payable' : 'Nil'}</p>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => onNavigate('returns')}
                className="py-2 px-2.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <FileCheck2 className="w-3.5 h-3.5" /> GST Returns
              </button>
              <button
                type="button"
                onClick={() => onNavigate('ca_suite')}
                className="py-2 px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                CA &amp; Tally
              </button>
            </div>
          </div>

          {/* Inventory & Low Stock Alert */}
          <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs space-y-3">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <PackageCheck className="w-4 h-4 text-amber-600" /> Stock Alerts
              </span>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                  lowStockItems.length > 0 ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700'
                }`}
              >
                {lowStockItems.length} Low Stock
              </span>
            </div>
            {lowStockItems.length === 0 ? (
              <p className="text-xs text-slate-500">All {items.length} items are sufficiently stocked.</p>
            ) : (
              <div className="space-y-1.5 max-h-36 overflow-y-auto">
                {lowStockItems.slice(0, 4).map((it) => (
                  <div key={it.id} className="flex items-center justify-between text-xs bg-amber-50/50 border border-amber-100 rounded-lg px-2.5 py-1.5">
                    <span className="font-medium text-slate-800 truncate">{it.name}</span>
                    <span className="text-amber-700 font-bold shrink-0">{it.stock_qty} left</span>
                  </div>
                ))}
              </div>
            )}
            <button
              type="button"
              onClick={() => onNavigate('items')}
              className="w-full py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold cursor-pointer"
            >
              Manage Inventory
            </button>
          </div>

          {/* Cash & Banking Snapshot */}
          <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <Landmark className="w-4 h-4 text-blue-600" /> Cash &amp; Expenses
              </span>
              <button type="button" onClick={() => onNavigate('banking')} className="text-blue-600 font-semibold hover:underline cursor-pointer">
                Open
              </button>
            </div>
            <div className="flex items-center justify-between py-1 border-b border-slate-100">
              <span className="text-slate-600">Payments Received</span>
              <span className="font-bold text-emerald-700">{formatINR(cashIn)}</span>
            </div>
            <div className="flex items-center justify-between py-1 border-b border-slate-100">
              <span className="text-slate-600">Payments Paid</span>
              <span className="font-bold text-rose-600">{formatINR(cashOut)}</span>
            </div>
            <div className="flex items-center justify-between py-1">
              <span className="text-slate-600">Other Expenses</span>
              <span className="font-bold text-slate-900">{formatINR(totalExp)}</span>
            </div>
          </div>

          {/* Offline AI Tax Assistant */}
          <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <Bot className="w-4 h-4 text-emerald-600" /> Smart Tax Assistant
              </span>
              <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 text-[10px] font-semibold">OFFLINE AI</span>
            </div>
            <p className="text-xs text-slate-500">Ask GST payable, GSTR-3B, TDS 194C/194J, and ITR-4 questions offline.</p>
            <button
              type="button"
              onClick={() => onNavigate('tax_assistant')}
              className="w-full py-2 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-semibold transition-colors cursor-pointer"
            >
              Open Tax Assistant
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
