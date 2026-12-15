import { useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Download, FileCode2, GitCompare } from 'lucide-react';
import { api, csvCell, formatINR } from '../api';
import { getVyaparPrefs } from '../utils/appPrefs';
import type { GstReturnSummary, Gstr2bMatchRow } from '../types';

interface GstReturnsViewProps {
  period: string;
  onChangePeriod: (p: string) => void;
  summary: GstReturnSummary | null;
}

export function GstReturnsView({ period, onChangePeriod, summary }: GstReturnsViewProps) {
  const [subTab, setSubTab] = useState<'gstr1' | 'gstr3b' | 'gstr2b' | 'gstr4' | 'gstr9' | 'recon'>('gstr1');
  const [gstr1Mode, setGstr1Mode] = useState<'summary' | 'transactions'>('summary');
  const [gstr1SectionFilter, setGstr1SectionFilter] = useState<string>('ALL');
  const [showErrorsDetail, setShowErrorsDetail] = useState(false);
  const [compRate, setCompRate] = useState<number>(1);
  const [reconRows, setReconRows] = useState<Gstr2bMatchRow[] | null>(null);
  const [reconSummary, setReconSummary] = useState<{ matched: number; mismatch: number; missing_in_books: number; missing_in_2b: number } | null>(null);
  const prefs = getVyaparPrefs();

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
      ) : subTab === 'gstr1' ? (() => {
        const g1 = summary.gstr1;
        const errs = g1.errors ?? { business: [], item: [], party: [], invoice: [], total: 0 };
        const allErrs = [...errs.business, ...errs.item, ...errs.party, ...errs.invoice];
        const sections = [
          { key: 'B2B', label: 'B2B (4A, 4B, 4C, 6B, 6C)', count: g1.b2b_count, taxable: g1.b2b_taxable, tax: g1.b2b_tax },
          { key: 'B2C(L)', label: 'B2C (L) (5A, 5B)', count: g1.b2cl_count ?? 0, taxable: g1.b2cl_taxable ?? 0, tax: g1.b2cl_tax ?? 0 },
          { key: 'B2C(S)', label: 'B2C (S) (7)', count: g1.b2c_count, taxable: g1.b2c_taxable, tax: g1.b2c_tax },
          { key: 'CDNR', label: 'Credit/Debit Notes Registered — CDNR (9A)', count: g1.cdnr_count, taxable: g1.cdnr_taxable, tax: g1.cdnr_tax },
          { key: 'CDNUR', label: 'Credit/Debit Notes Unregistered — CDNUR (9B)', count: g1.cdnur_count ?? 0, taxable: g1.cdnur_taxable ?? 0, tax: g1.cdnur_tax ?? 0 },
          { key: 'Export', label: 'Export / SEZ Supplies (6)', count: g1.export_count ?? 0, taxable: g1.export_taxable ?? 0, tax: g1.export_tax ?? 0 },
          { key: 'Nil', label: 'Nil Rated, Exempted and Non GST (8)', count: g1.nil_count ?? 0, taxable: g1.nil_taxable ?? 0, tax: 0 },
          { key: '11A', label: 'Advance Received (11A)', count: 0, taxable: g1.advance_received ?? 0, tax: 0 },
          { key: '11B', label: 'Advance Adjusted (11B)', count: 0, taxable: g1.advance_adjusted ?? 0, tax: 0 },
        ];
        const txRows = (g1.transactions ?? []).filter((row) => gstr1SectionFilter === 'ALL' || row.section === gstr1SectionFilter);
        return (
        <div className="space-y-5">
          {prefs.showGstr1Errors && (
            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
              <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70">
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <span className="font-bold text-slate-800 uppercase tracking-wide flex items-center gap-1.5">
                    {errs.total > 0 ? <AlertTriangle className="w-4 h-4 text-amber-500" /> : <CheckCircle2 className="w-4 h-4 text-emerald-600" />}
                    GSTR Errors
                  </span>
                  {[
                    { label: 'Business', n: errs.business.length },
                    { label: 'Item', n: errs.item.length },
                    { label: 'Party', n: errs.party.length },
                    { label: 'Invoice', n: errs.invoice.length },
                  ].map((pill) => (
                    <span
                      key={pill.label}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full font-semibold ${
                        pill.n > 0 ? 'bg-rose-50 text-rose-700 border border-rose-200' : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      }`}
                    >
                      {pill.label}: {pill.n > 0 ? `${pill.n} error${pill.n > 1 ? 's' : ''}` : '✓'}
                    </span>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setShowErrorsDetail((v) => !v)}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:underline cursor-pointer"
                >
                  {showErrorsDetail ? 'Hide Errors' : `See All Errors (${errs.total})`}
                  {showErrorsDetail ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                </button>
              </div>
              {showErrorsDetail && (
                <div className="border-t border-slate-200 p-4">
                  {allErrs.length === 0 ? (
                    <p className="text-xs text-emerald-700 font-medium">All GSTR-1 validation checks passed! Ready for portal JSON filing.</p>
                  ) : (
                    <table className="w-full text-xs text-left">
                      <thead className="text-slate-500 uppercase border-b border-slate-200">
                        <tr>
                          <th className="py-2 pr-3">Category</th>
                          <th className="py-2 pr-3">Ref / Doc</th>
                          <th className="py-2 pr-3">Entity</th>
                          <th className="py-2 pr-3">Validation Issue</th>
                          <th className="py-2">Suggested Fix</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {allErrs.map((er, idx) => (
                          <tr key={idx}>
                            <td className="py-2 pr-3 uppercase font-bold text-rose-600">{er.category}</td>
                            <td className="py-2 pr-3 font-mono">{er.doc_no}</td>
                            <td className="py-2 pr-3 font-medium text-slate-800">{er.entity_name}</td>
                            <td className="py-2 pr-3 text-slate-700">{er.message}</td>
                            <td className="py-2 text-blue-700">{er.fix_hint}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex rounded-lg border border-slate-200 bg-white p-1 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setGstr1Mode('summary')}
                className={`px-3 py-1.5 rounded-md cursor-pointer ${gstr1Mode === 'summary' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
              >
                Summary View
              </button>
              <button
                type="button"
                onClick={() => setGstr1Mode('transactions')}
                className={`px-3 py-1.5 rounded-md cursor-pointer ${gstr1Mode === 'transactions' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
              >
                Transaction View ({(g1.transactions ?? []).length})
              </button>
            </div>
            {gstr1Mode === 'transactions' && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                {['ALL', 'B2B', 'B2C(L)', 'B2C(S)', 'CDNR', 'CDNUR', 'Export', 'Nil'].map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => setGstr1SectionFilter(sec)}
                    className={`px-2.5 py-1 rounded-full font-medium cursor-pointer ${
                      gstr1SectionFilter === sec ? 'bg-rose-600 text-white' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {sec}
                  </button>
                ))}
              </div>
            )}
          </div>

          {gstr1Mode === 'summary' ? (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="bg-white rounded-xl border border-slate-200 p-5">
                  <p className="text-xs uppercase text-slate-500 font-medium">B2B Invoices (4A)</p>
                  <p className="text-xl font-bold text-slate-900 mt-1">{formatINR(g1.b2b_taxable)}</p>
                  <p className="text-xs text-slate-500 mt-1">
                    {g1.b2b_count} invoices &bull; Tax: {formatINR(g1.b2b_tax)}
                  </p>
                </div>
                <div className="bg-white rounded-xl border border-slate-200 p-5">
                  <p className="text-xs uppercase text-slate-500 font-medium">B2C Supplies (7)</p>
                  <p className="text-xl font-bold text-slate-900 mt-1">{formatINR(g1.b2c_taxable)}</p>
                  <p className="text-xs text-slate-500 mt-1">
                    {g1.b2c_count} invoices &bull; Tax: {formatINR(g1.b2c_tax)}
                  </p>
                </div>
                <div className="bg-white rounded-xl border border-slate-200 p-5">
                  <p className="text-xs uppercase text-slate-500 font-medium">CDNR Registered Notes (9A)</p>
                  <p className="text-xl font-bold text-slate-900 mt-1">{formatINR(g1.cdnr_taxable)}</p>
                  <p className="text-xs text-slate-500 mt-1">
                    {g1.cdnr_count} notes &bull; Tax: {formatINR(g1.cdnr_tax)}
                  </p>
                </div>
              </div>

              <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                <div className="px-5 py-3 border-b border-slate-200 font-semibold text-slate-800 text-sm">
                  GSTR-1 Table-wise Return Summary
                </div>
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 text-xs text-slate-500 uppercase">
                    <tr>
                      <th className="px-4 py-3">Particulars / GST Table</th>
                      <th className="px-4 py-3 text-right">No. of Records</th>
                      <th className="px-4 py-3 text-right">Taxable Value</th>
                      <th className="px-4 py-3 text-right">Total Tax</th>
                      <th className="px-4 py-3 text-right">Invoice Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {sections.map((sec) => (
                      <tr
                        key={sec.key}
                        onClick={() => {
                          if (sec.count > 0) {
                            setGstr1SectionFilter(sec.key);
                            setGstr1Mode('transactions');
                          }
                        }}
                        className={sec.count > 0 ? 'hover:bg-slate-50 cursor-pointer' : ''}
                      >
                        <td className="px-4 py-2.5 font-medium text-slate-800">{sec.label}</td>
                        <td className="px-4 py-2.5 text-right">{sec.count}</td>
                        <td className="px-4 py-2.5 text-right">{formatINR(sec.taxable)}</td>
                        <td className="px-4 py-2.5 text-right">{formatINR(sec.tax)}</td>
                        <td className="px-4 py-2.5 text-right font-semibold">{formatINR(sec.taxable + sec.tax)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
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
                    {g1.hsn_summary.map((h) => (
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
                    {g1.hsn_summary.length === 0 && (
                      <tr>
                        <td colSpan={7} className="px-4 py-6 text-center text-slate-400">
                          No outward supplies recorded for {period}.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-500 uppercase border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-3">Section</th>
                    <th className="px-3 py-3">Date</th>
                    <th className="px-3 py-3">Invoice / Note No.</th>
                    <th className="px-3 py-3">Orig Ref</th>
                    <th className="px-3 py-3">Party &amp; GSTIN</th>
                    <th className="px-3 py-3">POS</th>
                    <th className="px-3 py-3 text-right">Taxable</th>
                    <th className="px-3 py-3 text-right">CGST</th>
                    <th className="px-3 py-3 text-right">SGST</th>
                    <th className="px-3 py-3 text-right">IGST</th>
                    <th className="px-3 py-3 text-right">Total Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {txRows.map((row) => (
                    <tr key={row.id} className="hover:bg-slate-50">
                      <td className="px-3 py-2.5">
                        <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-800 font-semibold">{row.section}</span>
                      </td>
                      <td className="px-3 py-2.5 text-slate-500">{row.invoice_date}</td>
                      <td className="px-3 py-2.5 font-semibold text-slate-900">
                        {row.invoice_no} {row.doc_type === 'credit_note' && <span className="text-rose-600">(CN)</span>}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-slate-500">{row.orig_invoice_no || '-'}</td>
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-slate-800">{row.party_name}</div>
                        <div className="text-[11px] font-mono text-slate-400">{row.party_gstin}</div>
                      </td>
                      <td className="px-3 py-2.5 font-mono">{row.place_of_supply}</td>
                      <td className="px-3 py-2.5 text-right">{formatINR(row.taxable_value)}</td>
                      <td className="px-3 py-2.5 text-right">{formatINR(row.cgst)}</td>
                      <td className="px-3 py-2.5 text-right">{formatINR(row.sgst)}</td>
                      <td className="px-3 py-2.5 text-right">{formatINR(row.igst)}</td>
                      <td className="px-3 py-2.5 text-right font-bold text-slate-900">{formatINR(row.grand_total)}</td>
                    </tr>
                  ))}
                  {txRows.length === 0 && (
                    <tr>
                      <td colSpan={11} className="px-4 py-8 text-center text-slate-400">
                        No GSTR-1 transactions match this section for {period}.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
        );
      })() : subTab === 'gstr3b' ? (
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
