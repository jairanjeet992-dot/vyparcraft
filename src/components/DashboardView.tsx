import { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Bot,
  ChevronRight,
  FileCheck2,
  Landmark,
  PackageCheck,
  Plus,
  ShieldCheck,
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
  const [showWidgetPicker, setShowWidgetPicker] = useState(false);
  const [widgets, setWidgets] = useState<{ cash_stock: boolean; recent_txns: boolean }>(() => {
    try {
      const raw = localStorage.getItem('vyparcraft_home_widgets');
      return raw ? JSON.parse(raw) : { cash_stock: false, recent_txns: false };
    } catch {
      return { cash_stock: false, recent_txns: false };
    }
  });

  const toggleWidget = (key: 'cash_stock' | 'recent_txns') => {
    setWidgets((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      localStorage.setItem('vyparcraft_home_widgets', JSON.stringify(next));
      return next;
    });
  };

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
  const lowStockCount = items.filter((it) => it.stock_qty <= it.min_stock).length;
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
  const h = 155;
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
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
      {/* Left 2/3 Column matching VyaparApp Home 1:1 */}
      <div className="lg:col-span-2 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div
            onClick={() => onNavigate('parties')}
            className="bg-white rounded-xl border border-slate-200 p-5 shadow-2xs flex items-start justify-between cursor-pointer hover:border-slate-300 transition-colors"
          >
            <div>
              <p className="text-xs font-medium text-slate-500">Total Receivable</p>
              <p className="text-2xl font-bold text-slate-900 mt-1">{formatINR(receivable)}</p>
              <p className="text-xs text-slate-500 mt-2">
                {receivablePartyCount > 0 ? `From ${receivablePartyCount} ${receivablePartyCount === 1 ? 'Party' : 'Parties'}` : 'No pending receivables'}
              </p>
            </div>
            <div className="w-9 h-9 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
              <ArrowDown className="w-4 h-4" />
            </div>
          </div>

          <div
            onClick={() => onNavigate('parties')}
            className="bg-white rounded-xl border border-slate-200 p-5 shadow-2xs flex items-start justify-between cursor-pointer hover:border-slate-300 transition-colors"
          >
            <div>
              <p className="text-xs font-medium text-slate-500">Total Payable</p>
              <p className="text-2xl font-bold text-slate-900 mt-1">{formatINR(payable)}</p>
              <p className="text-xs text-slate-500 mt-2">
                {payablePartyCount > 0 ? `To ${payablePartyCount} ${payablePartyCount === 1 ? 'Party' : 'Parties'}` : "You don't have any payables as of now."}
              </p>
            </div>
            <div className="w-9 h-9 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center shrink-0">
              <ArrowUp className="w-4 h-4" />
            </div>
          </div>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-2xs space-y-3">
          <div className="flex items-start justify-between">
            <div>
              <p className="text-xs font-medium text-slate-500">Total Sale</p>
              <p className="text-2xl font-bold text-slate-900 mt-0.5">{formatINR(salesTotal)}</p>
            </div>
            <select
              value={chartRange}
              onChange={(e) => setChartRange(e.target.value as 'month' | 'all')}
              className="bg-blue-50/70 border border-blue-100 text-slate-700 rounded-full px-3 py-1 text-xs font-medium focus:outline-none"
            >
              <option value="month">This Month</option>
              <option value="all">Monthly Trend</option>
            </select>
          </div>

          <div className="w-full overflow-hidden">
            <svg viewBox={`0 0 ${w} ${h + 18}`} className="w-full h-48">
              <defs>
                <linearGradient id="saleAreaGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#0075e8" stopOpacity="0.28" />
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

        {/* Most Used Reports Quick Links */}
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-slate-700">Most Used Reports</h3>
            <button
              type="button"
              onClick={() => (onOpenReport ? onOpenReport('sale_invoices') : onNavigate('reports'))}
              className="text-xs font-semibold text-blue-600 hover:underline"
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
                className="flex items-center justify-between px-3 py-2.5 rounded-lg border border-slate-200 bg-slate-50/50 hover:bg-blue-50/50 hover:border-blue-200 text-xs font-medium text-slate-700 transition-colors"
              >
                <span className="truncate">{r.label}</span>
                <ChevronRight className="w-3.5 h-3.5 text-blue-600 shrink-0" />
              </button>
            ))}
          </div>
        </div>

        {/* Optional Recent Transactions Widget (when added via Add Widget of Your Choice) */}
        {widgets.recent_txns && (
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-semibold text-sm text-slate-800">Recent Transactions</h3>
              <button onClick={() => onNavigate('billing')} className="text-xs font-semibold text-blue-600 hover:underline">
                View All
              </button>
            </div>
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-500 uppercase border-b border-slate-100">
                <tr>
                  <th className="px-4 py-2">Doc No</th>
                  <th className="px-4 py-2">Party</th>
                  <th className="px-4 py-2 text-right">Total</th>
                  <th className="px-4 py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {invoices.slice(0, 5).map((inv) => (
                  <tr key={inv.id} className="hover:bg-slate-50">
                    <td className="px-4 py-2 font-medium text-slate-900">{inv.invoice_no}</td>
                    <td className="px-4 py-2 text-slate-700">{inv.party_name}</td>
                    <td className="px-4 py-2 text-right font-semibold">{formatINR(inv.grand_total)}</td>
                    <td className="px-4 py-2 capitalize">{inv.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Right 1/3 Column matching VyaparApp Right Rail */}
      <div className="space-y-4 flex flex-col">
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-2 text-sm font-semibold text-slate-800">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block" /> WhatsApp Connect
            </span>
            <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 text-[10px] font-semibold">BULK HUB</span>
          </div>
          <p className="text-xs text-slate-500">Send bulk payment &amp; GST document reminders directly via WhatsApp.</p>
          <button
            type="button"
            onClick={() => onNavigate('parties')}
            className="w-full py-2 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-semibold transition-colors"
          >
            Open WhatsApp Reminders
          </button>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs space-y-3">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-2 text-sm font-semibold text-slate-800">
              <Bot className="w-4 h-4 text-emerald-600" /> Smart Tax Assistant
            </span>
            <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 text-[10px] font-semibold">OFFLINE AI</span>
          </div>
          <p className="text-xs text-slate-500">Ask live GST payable, GSTR-3B, TDS 194C/194J, and E-Way Bill questions offline.</p>
          <button
            type="button"
            onClick={() => onNavigate('tax_assistant')}
            className="w-full py-2 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold transition-colors"
          >
            Open Tax Assistant
          </button>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs space-y-3">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-2 text-sm font-semibold text-slate-800">
              <ShieldCheck className="w-4 h-4 text-rose-600" /> GST &amp; CA Scrutiny
            </span>
            <span className="text-xs font-bold text-rose-600">{formatINR(netGst)}</span>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100">
              <p className="text-slate-500">GSTR-1 Ready</p>
              <p className="font-bold text-slate-900 mt-0.5">{(gstSummary?.gstr1.b2b_count ?? 0) + (gstSummary?.gstr1.b2c_count ?? 0)} bills</p>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100">
              <p className="text-slate-500">Low Stock</p>
              <p className="font-bold text-amber-600 mt-0.5">{lowStockCount} items</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('returns')}
            className="w-full py-2 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold inline-flex items-center justify-center gap-1.5"
          >
            <FileCheck2 className="w-3.5 h-3.5" /> View GSTR-1 / 3B / 9
          </button>
        </div>

        {widgets.cash_stock && (
          <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs space-y-2 text-xs">
            <h4 className="font-semibold uppercase tracking-wider text-slate-500">Cash &amp; Inventory Snapshot</h4>
            <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
              <span className="flex items-center gap-1.5 text-slate-600"><Landmark className="w-3.5 h-3.5 text-blue-600" /> Cash / Bank Net</span>
              <span className="font-bold text-slate-900">{formatINR(netCashFlow)}</span>
            </div>
            <div className="flex items-center justify-between py-1.5">
              <span className="flex items-center gap-1.5 text-slate-600"><PackageCheck className="w-3.5 h-3.5 text-indigo-600" /> Stock Valuation</span>
              <span className="font-bold text-slate-900">{formatINR(stockValue)}</span>
            </div>
          </div>
        )}

        {/* VyaparApp-style "Add Widget of Your Choice +" */}
        <div className="mt-auto bg-white rounded-xl border border-slate-200 p-3 shadow-2xs space-y-2">
          <button
            type="button"
            onClick={() => setShowWidgetPicker((v) => !v)}
            className="w-full flex items-center justify-between px-2 py-1 text-xs font-medium text-slate-600 hover:text-slate-900"
          >
            <span>Add Widget of Your Choice</span>
            <Plus className="w-4 h-4 text-slate-500" />
          </button>
          {showWidgetPicker && (
            <div className="pt-2 border-t border-slate-100 space-y-1.5 text-xs text-slate-700 px-2">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={widgets.cash_stock} onChange={() => toggleWidget('cash_stock')} />
                Cash &amp; Inventory Snapshot
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={widgets.recent_txns} onChange={() => toggleWidget('recent_txns')} />
                Recent Transactions Table
              </label>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
