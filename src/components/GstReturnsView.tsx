import { useState } from 'react';
import { Download, FileCode2, GitCompare } from 'lucide-react';
import { api, csvCell, formatINR } from '../api';
import type { GstReturnSummary, Gstr2bMatchRow } from '../types';

interface GstReturnsViewProps {
  period: string;
  onChangePeriod: (p: string) => void;
  summary: GstReturnSummary | null;
}

export function GstReturnsView({ period, onChangePeriod, summary }: GstReturnsViewProps) {
  const [subTab, setSubTab] = useState<'gstr1' | 'gstr3b' | 'gstr2b' | 'gstr4' | 'gstr9' | 'recon'>('gstr1');
  const [compRate, setCompRate] = useState<number>(1);
  const [reconRows, setReconRows] = useState<Gstr2bMatchRow[] | null>(null);
  const [reconSummary, setReconSummary] = useState<{ matched: number; mismatch: number; missing_in_books: number; missing_in_2b: number } | null>(null);

  const runRecon = async (portalBills: Array<{ invoice_no: string; supplier_gstin: string; taxable_value: number; tax: number }>) => {
    if (!summary) return;
    const res = await api.reconcileGstr2b(summary.company.id, period, portalBills);
    setReconRows(res.rows);
    setReconSummary(res.summary);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (Array.isArray(parsed)) void runRecon(parsed);
      } catch {
        // ignore invalid JSON
      }
    };
    reader.readAsText(file);
  };

  const exportJson = () => {
    if (!summary) return;
    const blob = new Blob([JSON.stringify(summary, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vyparcraft-${summary.company.gstin || 'return'}-${summary.period}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportHsnCsv = () => {
    if (!summary) return;
    const header = ['HSN/SAC', 'Qty', 'Taxable Value', 'CGST', 'SGST', 'IGST', 'Cess', 'Total Tax'];
    const rows = summary.gstr1.hsn_summary.map((h) => [
      csvCell(h.hsn_sac),
      h.qty,
      h.taxable_value,
      h.cgst,
      h.sgst,
      h.igst,
      h.cess,
      h.total_tax,
    ]);
    const csv = '\uFEFF' + [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vyparcraft-hsn-${summary.period}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">GST Returns &amp; Compliance</h2>
          <p className="text-sm text-slate-500">Auto-computed GSTR-1, GSTR-3B, GSTR-2B ITC &amp; HSN Summary</p>
        </div>
        <div className="flex items-center gap-3">
          <input
            type="month"
            value={period}
            onChange={(e) => onChangePeriod(e.target.value)}
            className="border border-slate-300 bg-white rounded-lg px-3 py-2 text-sm"
          />
          <button
            onClick={exportJson}
            disabled={!summary}
            className="inline-flex items-center gap-2 bg-slate-900 hover:bg-slate-800 text-white px-4 py-2 rounded-lg text-sm font-medium"
          >
            <Download className="w-4 h-4" /> Export GST JSON
          </button>
          <button
            onClick={exportHsnCsv}
            disabled={!summary}
            className="inline-flex items-center gap-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 px-3 py-2 rounded-lg text-sm font-medium"
          >
            <Download className="w-4 h-4 text-emerald-600" /> HSN Excel CSV
          </button>
          {summary && (
            <a
              href={`/api/export/tally-xml?companyId=${summary.company.id}`}
              className="inline-flex items-center gap-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 px-3 py-2 rounded-lg text-sm font-medium"
            >
              <FileCode2 className="w-4 h-4 text-indigo-600" /> Tally XML
            </a>
          )}
        </div>
      </div>

      <div className="flex gap-2 border-b border-slate-200">
        {[
          { id: 'gstr1', label: 'GSTR-1 (Outward Supplies)' },
          { id: 'gstr3b', label: 'GSTR-3B (Tax Liability & ITC)' },
          { id: 'gstr2b', label: 'GSTR-2B (Purchase ITC)' },
          { id: 'gstr4', label: 'GSTR-4 (Composition)' },
          { id: 'gstr9', label: 'GSTR-9 (Annual Summary)' },
          { id: 'recon', label: '2B Reconciliation' },
        ].map((t) => (
          <button
            key={t.id}
            onClick={() => setSubTab(t.id as 'gstr1' | 'gstr3b' | 'gstr2b' | 'gstr4' | 'gstr9' | 'recon')}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${
              subTab === t.id
                ? 'border-rose-600 text-rose-600'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {!summary ? (
        <div className="p-8 text-center text-slate-400">Loading GST data...</div>
      ) : subTab === 'gstr1' ? (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-white rounded-xl border border-slate-200 p-5">
              <p className="text-xs uppercase text-slate-500 font-medium">B2B Invoices (4A)</p>
              <p className="text-xl font-bold text-slate-900 mt-1">{formatINR(summary.gstr1.b2b_taxable)}</p>
              <p className="text-xs text-slate-500 mt-1">
                {summary.gstr1.b2b_count} invoices &bull; Tax: {formatINR(summary.gstr1.b2b_tax)}
              </p>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-5">
              <p className="text-xs uppercase text-slate-500 font-medium">B2C Supplies (7)</p>
              <p className="text-xl font-bold text-slate-900 mt-1">{formatINR(summary.gstr1.b2c_taxable)}</p>
              <p className="text-xs text-slate-500 mt-1">
                {summary.gstr1.b2c_count} invoices &bull; Tax: {formatINR(summary.gstr1.b2c_tax)}
              </p>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-5">
              <p className="text-xs uppercase text-slate-500 font-medium">Credit/Debit Notes (9B)</p>
              <p className="text-xl font-bold text-slate-900 mt-1">{formatINR(summary.gstr1.cdnr_taxable)}</p>
              <p className="text-xs text-slate-500 mt-1">
                {summary.gstr1.cdnr_count} notes &bull; Tax: {formatINR(summary.gstr1.cdnr_tax)}
              </p>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 font-semibold text-slate-800 text-sm">
              HSN-wise Summary of Outward Supplies (Table 12)
            </div>
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase">
                <tr>
                  <th className="px-4 py-3">HSN/SAC</th>
                  <th className="px-4 py-3 text-right">Total Qty</th>
                  <th className="px-4 py-3 text-right">Taxable Value</th>
                  <th className="px-4 py-3 text-right">CGST</th>
                  <th className="px-4 py-3 text-right">SGST</th>
                  <th className="px-4 py-3 text-right">IGST</th>
                  <th className="px-4 py-3 text-right">Total Tax</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {summary.gstr1.hsn_summary.map((h) => (
                  <tr key={h.hsn_sac}>
                    <td className="px-4 py-3 font-mono font-medium">{h.hsn_sac}</td>
                    <td className="px-4 py-3 text-right">{h.qty}</td>
                    <td className="px-4 py-3 text-right">{formatINR(h.taxable_value)}</td>
                    <td className="px-4 py-3 text-right">{formatINR(h.cgst)}</td>
                    <td className="px-4 py-3 text-right">{formatINR(h.sgst)}</td>
                    <td className="px-4 py-3 text-right">{formatINR(h.igst)}</td>
                    <td className="px-4 py-3 text-right font-semibold">{formatINR(h.total_tax)}</td>
                  </tr>
                ))}
                {summary.gstr1.hsn_summary.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-4 py-6 text-center text-slate-400">
                      No outward supplies recorded for {period}.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : subTab === 'gstr3b' ? (
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b border-slate-200">
              <tr>
                <th className="px-4 py-3">GSTR-3B Section</th>
                <th className="px-4 py-3 text-right">CGST</th>
                <th className="px-4 py-3 text-right">SGST</th>
                <th className="px-4 py-3 text-right">IGST</th>
                <th className="px-4 py-3 text-right">Cess</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              <tr>
                <td className="px-4 py-3 font-medium">3.1 Outward Taxable Supplies (Taxable: {formatINR(summary.gstr3b.outward_taxable)})</td>
                <td className="px-4 py-3 text-right">{formatINR(summary.gstr3b.outward_cgst)}</td>
                <td className="px-4 py-3 text-right">{formatINR(summary.gstr3b.outward_sgst)}</td>
                <td className="px-4 py-3 text-right">{formatINR(summary.gstr3b.outward_igst)}</td>
                <td className="px-4 py-3 text-right">{formatINR(summary.gstr3b.outward_cess)}</td>
              </tr>
              <tr>
                <td className="px-4 py-3 font-medium text-emerald-700">4. Eligible Input Tax Credit (ITC)</td>
                <td className="px-4 py-3 text-right text-emerald-700">- {formatINR(summary.gstr3b.itc_cgst)}</td>
                <td className="px-4 py-3 text-right text-emerald-700">- {formatINR(summary.gstr3b.itc_sgst)}</td>
                <td className="px-4 py-3 text-right text-emerald-700">- {formatINR(summary.gstr3b.itc_igst)}</td>
                <td className="px-4 py-3 text-right text-emerald-700">- {formatINR(summary.gstr3b.itc_cess)}</td>
              </tr>
              <tr className="bg-slate-50 font-bold">
                <td className="px-4 py-3 text-slate-900">Net Tax Payable in Cash (Total: {formatINR(summary.gstr3b.total_net_payable)})</td>
                <td className="px-4 py-3 text-right text-rose-600">{formatINR(summary.gstr3b.net_cgst_payable)}</td>
                <td className="px-4 py-3 text-right text-rose-600">{formatINR(summary.gstr3b.net_sgst_payable)}</td>
                <td className="px-4 py-3 text-right text-rose-600">{formatINR(summary.gstr3b.net_igst_payable)}</td>
                <td className="px-4 py-3 text-right text-rose-600">{formatINR(summary.gstr3b.net_cess_payable)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      ) : subTab === 'gstr2b' ? (
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b border-slate-200">
              <tr>
                <th className="px-4 py-3">Bill No</th>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Supplier</th>
                <th className="px-4 py-3">GSTIN</th>
                <th className="px-4 py-3 text-right">Taxable</th>
                <th className="px-4 py-3 text-right">Total ITC</th>
                <th className="px-4 py-3">Eligibility</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {summary.gstr2b_itc.map((p) => (
                <tr key={p.invoice_id}>
                  <td className="px-4 py-3 font-medium">{p.invoice_no}</td>
                  <td className="px-4 py-3 text-slate-500">{p.invoice_date}</td>
                  <td className="px-4 py-3">{p.supplier_name}</td>
                  <td className="px-4 py-3 font-mono text-xs">{p.supplier_gstin}</td>
                  <td className="px-4 py-3 text-right">{formatINR(p.taxable_value)}</td>
                  <td className="px-4 py-3 text-right font-medium">{formatINR(p.cgst + p.sgst + p.igst + p.cess)}</td>
                  <td className="px-4 py-3">
                    <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${p.itc_eligible ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                      {p.itc_eligible ? 'Eligible' : 'Ineligible'}
                    </span>
                  </td>
                </tr>
              ))}
              {summary.gstr2b_itc.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center text-slate-400">
                    No purchase bills recorded for {period}.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      ) : subTab === 'gstr9' ? (
        <div className="bg-white rounded-xl border border-slate-200 p-6 max-w-2xl space-y-4">
          <div className="flex items-center justify-between border-b pb-3">
            <div>
              <h3 className="font-bold text-slate-900">GSTR-9 Annual Return Summary</h3>
              <p className="text-xs text-slate-500">{summary.gstr9?.fy_label || 'FY 2026-27'} • {summary.company.name}</p>
            </div>
            <span className="px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 text-xs font-semibold">
              {summary.gstr9?.invoice_count ?? 0} Sales • {summary.gstr9?.credit_note_count ?? 0} Credit Notes
            </span>
          </div>
          <div className="space-y-2.5 text-sm">
            <div className="flex justify-between"><span>Table 4: Annual Outward Taxable Supplies</span><span className="font-semibold">{formatINR(summary.gstr9?.outward_taxable ?? 0)}</span></div>
            <div className="flex justify-between"><span>Table 4: Annual Outward GST Liability</span><span className="font-semibold text-rose-700">{formatINR(summary.gstr9?.outward_tax ?? 0)}</span></div>
            <div className="flex justify-between"><span>Table 6: Annual Eligible Input Tax Credit (ITC)</span><span className="font-semibold text-emerald-700">- {formatINR(summary.gstr9?.inward_itc ?? 0)}</span></div>
            <div className="flex justify-between border-t pt-2.5 text-base font-bold"><span>Table 9: Net Annual GST Payable</span><span>{formatINR(summary.gstr9?.net_payable ?? 0)}</span></div>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-slate-200 p-5 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="font-semibold text-slate-800">GSTR-2B vs. Purchase Register Reconciliation</h3>
              <p className="text-xs text-slate-500">Upload a GSTR-2B JSON array or run a sample match against your recorded purchases</p>
            </div>
            <div className="flex items-center gap-2">
              <label className="cursor-pointer bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 px-3 py-2 rounded-lg text-xs font-medium">
                Upload 2B JSON
                <input type="file" accept=".json" onChange={handleFileUpload} className="hidden" />
              </label>
              <button
                onClick={() =>
                  void runRecon([
                    { invoice_no: 'PUR-2627-001', supplier_gstin: '29AABCN5544K1Z7', taxable_value: 48000, tax: 8640 },
                    { invoice_no: 'PORTAL-ONLY-99', supplier_gstin: '29AABCT1111A1Z1', taxable_value: 10000, tax: 1800 },
                  ])
                }
                className="inline-flex items-center gap-1.5 bg-rose-600 hover:bg-rose-700 text-white px-3 py-2 rounded-lg text-xs font-medium"
              >
                <GitCompare className="w-4 h-4" /> Run Sample Match
              </button>
            </div>
          </div>

          {reconSummary && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
              <div className="bg-emerald-50 text-emerald-800 p-3 rounded-lg font-medium">Matched: {reconSummary.matched}</div>
              <div className="bg-amber-50 text-amber-800 p-3 rounded-lg font-medium">Mismatch: {reconSummary.mismatch}</div>
              <div className="bg-rose-50 text-rose-800 p-3 rounded-lg font-medium">Missing in Books: {reconSummary.missing_in_books}</div>
              <div className="bg-slate-100 text-slate-700 p-3 rounded-lg font-medium">Missing in 2B: {reconSummary.missing_in_2b}</div>
            </div>
          )}

          {reconRows && (
            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                  <tr>
                    <th className="px-4 py-3">Invoice No</th>
                    <th className="px-4 py-3">Supplier GSTIN</th>
                    <th className="px-4 py-3 text-right">Portal Taxable</th>
                    <th className="px-4 py-3 text-right">Book Taxable</th>
                    <th className="px-4 py-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {reconRows.map((r, i) => (
                    <tr key={i}>
                      <td className="px-4 py-3 font-medium">{r.invoice_no}</td>
                      <td className="px-4 py-3 font-mono text-xs">{r.supplier_gstin}</td>
                      <td className="px-4 py-3 text-right">{formatINR(r.portal_taxable)}</td>
                      <td className="px-4 py-3 text-right">{formatINR(r.book_taxable)}</td>
                      <td className="px-4 py-3">
                        <span className={`px-2 py-0.5 rounded-full text-xs font-medium capitalize ${
                          r.status === 'matched' ? 'bg-emerald-50 text-emerald-700' :
                          r.status === 'mismatch' ? 'bg-amber-50 text-amber-700' :
                          'bg-rose-50 text-rose-700'
                        }`}>
                          {r.status.replace(/_/g, ' ')}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {summary && subTab === 'gstr4' && (() => {
        const outwardTurnover = (summary.gstr1.b2b_taxable || 0) + (summary.gstr1.b2c_taxable || 0);
        const compTax = (outwardTurnover * compRate) / 100;
        return (
          <div className="space-y-4">
            <div className="bg-white rounded-xl border border-slate-200 p-5 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="font-bold text-slate-900">GSTR-4 / CMP-08 Composition Return</h3>
                <p className="text-xs text-slate-500">Annual &amp; quarterly composition dealer tax computation on aggregate turnover</p>
              </div>
              <div className="flex items-center gap-2 text-xs">
                <span className="text-slate-600 font-medium">Composition Rate:</span>
                {[1, 2, 5, 6].map((r) => (
                  <button
                    key={r}
                    onClick={() => setCompRate(r)}
                    className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${compRate === r ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'}`}
                  >
                    {r}%
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="bg-white rounded-xl border border-slate-200 p-5">
                <p className="text-xs uppercase text-slate-500 font-medium">Table 6 — Outward Turnover</p>
                <p className="text-xl font-bold text-slate-900 mt-1">{formatINR(outwardTurnover)}</p>
                <p className="text-xs text-slate-500 mt-1">B2B + B2C taxable supplies</p>
              </div>
              <div className="bg-white rounded-xl border border-slate-200 p-5">
                <p className="text-xs uppercase text-slate-500 font-medium">Composition Tax ({compRate}%)</p>
                <p className="text-xl font-bold text-rose-700 mt-1">{formatINR(compTax)}</p>
                <p className="text-xs text-slate-500 mt-1">CGST {(compRate / 2).toFixed(1)}% + SGST {(compRate / 2).toFixed(1)}%</p>
              </div>
              <div className="bg-white rounded-xl border border-slate-200 p-5">
                <p className="text-xs uppercase text-slate-500 font-medium">Table 4A/B — Inward Supplies</p>
                <p className="text-xl font-bold text-slate-900 mt-1">
                  {formatINR(summary.gstr3b.itc_cgst + summary.gstr3b.itc_sgst + summary.gstr3b.itc_igst + summary.gstr3b.itc_cess)}
                </p>
                <p className="text-xs text-slate-500 mt-1">Purchase GST (No ITC under Composition)</p>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
