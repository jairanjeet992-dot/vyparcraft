import React, { useEffect, useState } from 'react';
import { AlertTriangle, BookmarkPlus, CheckCircle2, FileSpreadsheet, Landmark, MessageSquare, ShieldCheck, Trash2, Upload, XCircle } from 'lucide-react';
import { api, formatINR } from '../api';
import type { BankAccount, BankStatementEntry, CaClientPortfolioRow, Company, FilingStatus, GstScrutinyCheck, LedgerRule } from '../types';

interface CaAutomationViewProps {
  company: Company;
  period: string;
  banks: BankAccount[];
  onSwitchCompany: (id: number) => void;
  onRefresh: () => Promise<void>;
}

export function CaAutomationView({ company, period, banks, onSwitchCompany, onRefresh }: CaAutomationViewProps) {
  const [subTab, setSubTab] = useState<'portfolio' | 'scrutiny' | 'bank_push' | 'bulk_import'>('portfolio');
  const [portfolio, setPortfolio] = useState<CaClientPortfolioRow[]>([]);
  const [scrutiny, setScrutiny] = useState<{ score: number; checks: GstScrutinyCheck[] } | null>(null);

  const [bankCsv, setBankCsv] = useState(
    'Date,Description,Debit,Credit\n2026-12-10,UPI Receipt - Kaveri Traders,0,12500\n2026-12-11,NEFT Office Rent Dec,15000,0\n2026-12-12,Airtel Broadband Fiber,1499,0\n2026-12-13,GST Portal Challan,4200,0',
  );
  const [bankEntries, setBankEntries] = useState<BankStatementEntry[]>([]);
  const [selectedBankId, setSelectedBankId] = useState<number | ''>(banks[0]?.id ?? '');
  const [bankStatusMsg, setBankStatusMsg] = useState('');
  const [ledgerRules, setLedgerRules] = useState<LedgerRule[]>([]);

  const [bulkCsv, setBulkCsv] = useState(
    'invoice_no,date,doc_type,party_name,party_gstin,pos,item,hsn,qty,rate,gst_rate\nBULK-2627-101,2026-12-14,sale,Mehta Retail Mart,27AABCM1234K1Z8,,POS Terminal,8471,3,6500,18\nBULK-2627-102,2026-12-14,purchase,Nandi Wholesale Traders,29AABCN5544K1Z7,,Paper Box,4802,20,300,12',
  );
  const [bulkResult, setBulkResult] = useState<{ imported: number; skipped: string[] } | null>(null);

  const loadCaData = async () => {
    const [port, scr, rules] = await Promise.all([
      api.getCaPortfolio(period),
      api.getGstScrutiny(company.id, period),
      api.getLedgerRules(company.id),
    ]);
    setPortfolio(port);
    setScrutiny(scr);
    setLedgerRules(rules);
  };

  useEffect(() => {
    void loadCaData();
  }, [company.id, period]);

  const updateRowCompliance = async (row: CaClientPortfolioRow, patch: Partial<CaClientPortfolioRow>) => {
    await api.updateCaCompliance({ ...row, ...patch, company_id: row.company_id, period });
    await loadCaData();
  };

  const remindClientWhatsApp = (row: CaClientPortfolioRow) => {
    const missing: string[] = [];
    if (!row.docs_sales) missing.push('Sales Register');
    if (!row.docs_purchase) missing.push('Purchase Bills');
    if (!row.docs_bank) missing.push('Bank Statement');
    if (!row.docs_gstr2b) missing.push('GSTR-2B JSON');
    const txt = `Hello ${row.company_name}, gentle reminder for period ${row.period}. Pending documents for GST filing: ${missing.join(', ') || 'All received'}. Please share at your earliest.`;
    window.open(`https://wa.me/?text=${encodeURIComponent(txt)}`, '_blank', 'noopener,noreferrer');
  };

  const handleBankFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    if (f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf') {
      reader.onload = async () => {
        const dataUrl = String(reader.result || '');
        const res = await api.parseBankPdf(dataUrl, f.name, company.id);
        if (res.csv) setBankCsv(res.csv);
        setBankEntries(res.entries);
        setBankStatusMsg(
          res.entries.length > 0
            ? `Extracted ${res.entries.length} entries directly from ${f.name}`
            : `No transactions matched in ${f.name} — check raw PDF text or paste CSV`,
        );
      };
      reader.readAsDataURL(f);
    } else {
      reader.onload = () => setBankCsv(String(reader.result || ''));
      reader.readAsText(f);
    }
  };

  const handleBulkFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => setBulkCsv(String(reader.result || ''));
    reader.readAsText(f);
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">CA Practice &amp; Automation Suite</h2>
        <p className="text-sm text-slate-500">
          Multi-client GST compliance tracker, 7-point pre-filing scrutiny, Bank Statement auto-push &amp; bulk voucher importer
        </p>
      </div>

      <div className="flex flex-wrap gap-2 border-b border-slate-200">
        {[
          { id: 'portfolio', label: 'Multi-Client Tracker & Docs' },
          { id: 'scrutiny', label: `Pre-Filing Scrutiny (${scrutiny?.score ?? '—'}/100)` },
          { id: 'bank_push', label: 'Bank Statement Auto-Push' },
          { id: 'bulk_import', label: 'Bulk CSV Voucher Import' },
        ].map((t) => (
          <button
            key={t.id}
            onClick={() => setSubTab(t.id as 'portfolio' | 'scrutiny' | 'bank_push' | 'bulk_import')}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${
              subTab === t.id ? 'border-rose-600 text-rose-600' : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {subTab === 'portfolio' && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
              <tr>
                <th className="px-4 py-3">Client / GSTIN</th>
                <th className="px-4 py-3 text-right">Vouchers</th>
                <th className="px-4 py-3 text-right">Net GST</th>
                <th className="px-4 py-3">GSTR-1</th>
                <th className="px-4 py-3">GSTR-3B</th>
                <th className="px-4 py-3">2B Recon</th>
                <th className="px-4 py-3">Client Docs (S / P / B / 2B)</th>
                <th className="px-4 py-3 text-right">Follow-up</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {portfolio.map((row) => (
                <tr key={row.company_id} className={row.company_id === company.id ? 'bg-rose-50/40' : 'hover:bg-slate-50'}>
                  <td className="px-4 py-3">
                    <button onClick={() => onSwitchCompany(row.company_id)} className="font-semibold text-slate-900 hover:text-rose-600 text-left">
                      {row.company_name}
                    </button>
                    <div className="text-xs font-mono text-slate-500">{row.gstin || 'Unregistered'}</div>
                  </td>
                  <td className="px-4 py-3 text-right">{row.voucher_count}</td>
                  <td className="px-4 py-3 text-right font-semibold">{formatINR(row.net_gst_payable)}</td>
                  <td className="px-4 py-3">
                    <select
                      value={row.gstr1_status}
                      onChange={(e) => void updateRowCompliance(row, { gstr1_status: e.target.value as FilingStatus })}
                      className="border border-slate-200 rounded px-2 py-1 text-xs"
                    >
                      <option value="pending">Pending</option>
                      <option value="prepared">Prepared</option>
                      <option value="filed">Filed</option>
                    </select>
                  </td>
                  <td className="px-4 py-3">
                    <select
                      value={row.gstr3b_status}
                      onChange={(e) => void updateRowCompliance(row, { gstr3b_status: e.target.value as FilingStatus })}
                      className="border border-slate-200 rounded px-2 py-1 text-xs"
                    >
                      <option value="pending">Pending</option>
                      <option value="prepared">Prepared</option>
                      <option value="filed">Filed</option>
                    </select>
                  </td>
                  <td className="px-4 py-3">
                    <select
                      value={row.recon2b_status}
                      onChange={(e) => void updateRowCompliance(row, { recon2b_status: e.target.value as FilingStatus })}
                      className="border border-slate-200 rounded px-2 py-1 text-xs"
                    >
                      <option value="pending">Pending</option>
                      <option value="prepared">Matched</option>
                      <option value="filed">Verified</option>
                    </select>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2 text-xs">
                      {(
                        [
                          ['docs_sales', 'S'],
                          ['docs_purchase', 'P'],
                          ['docs_bank', 'B'],
                          ['docs_gstr2b', '2B'],
                        ] as const
                      ).map(([field, label]) => (
                        <label key={field} className="inline-flex items-center gap-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(row[field])}
                            onChange={(e) => void updateRowCompliance(row, { [field]: e.target.checked ? 1 : 0 })}
                          />
                          <span>{label}</span>
                        </label>
                      ))}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      onClick={() => remindClientWhatsApp(row)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1 rounded-lg"
                    >
                      <MessageSquare className="w-3.5 h-3.5" /> Remind
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {subTab === 'scrutiny' && scrutiny && (
        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-slate-200 p-5 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <ShieldCheck className={`w-8 h-8 ${scrutiny.score >= 85 ? 'text-emerald-600' : 'text-amber-600'}`} />
              <div>
                <h3 className="font-bold text-slate-900">GST Pre-Filing Health Score: {scrutiny.score}/100</h3>
                <p className="text-xs text-slate-500">Automated checks for GSTIN validity, Place of Supply, HSN, E-Way Bill, IRN &amp; Rule 36 ITC</p>
              </div>
            </div>
            <button onClick={() => void loadCaData()} className="bg-slate-900 text-white px-4 py-2 rounded-lg text-xs font-medium">
              Re-run Scrutiny
            </button>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
            {scrutiny.checks.map((c, idx) => (
              <div key={idx} className="p-4 flex items-start justify-between gap-4">
                <div className="flex items-start gap-3">
                  {c.severity === 'pass' ? (
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                  ) : c.severity === 'warn' ? (
                    <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
                  ) : (
                    <XCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                  )}
                  <div>
                    <p className="font-semibold text-sm text-slate-900">{c.title}</p>
                    <p className="text-xs text-slate-600 mt-0.5">{c.detail}</p>
                  </div>
                </div>
                <span className={`px-2 py-0.5 rounded-full text-xs font-semibold uppercase ${
                  c.severity === 'pass' ? 'bg-emerald-50 text-emerald-700' : c.severity === 'warn' ? 'bg-amber-50 text-amber-700' : 'bg-rose-50 text-rose-700'
                }`}>
                  {c.severity}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {subTab === 'bank_push' && (
        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="font-semibold text-slate-800 flex items-center gap-2">
                <Landmark className="w-4 h-4 text-blue-600" /> Bank Statement PDF / CSV Auto-Categorizer
              </h3>
              <label className="cursor-pointer bg-slate-100 hover:bg-slate-200 text-slate-700 px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1">
                <Upload className="w-3.5 h-3.5" /> Upload Bank PDF / CSV
                <input type="file" accept=".pdf,.csv,.txt" onChange={handleBankFile} className="hidden" />
              </label>
            </div>
            <textarea value={bankCsv} onChange={(e) => setBankCsv(e.target.value)} rows={4} className="w-full border border-slate-300 rounded-lg p-3 text-xs font-mono" />
            <div className="flex flex-wrap items-center gap-3">
              <button
                onClick={async () => {
                  const res = await api.parseBankStatement(bankCsv, company.id);
                  setBankEntries(res.entries);
                  setBankStatusMsg('');
                }}
                className="bg-slate-900 text-white px-4 py-2 rounded-lg text-xs font-medium"
              >
                Auto-Categorize Entries
              </button>
              {banks.length > 0 && (
                <select value={selectedBankId} onChange={(e) => setSelectedBankId(Number(e.target.value))} className="border border-slate-300 rounded-lg px-3 py-2 text-xs">
                  <option value="">Update Cash / General Ledger</option>
                  {banks.map((b) => <option key={b.id} value={b.id}>{b.account_name} ({b.bank_name})</option>)}
                </select>
              )}
              {bankEntries.length > 0 && (
                <button
                  onClick={async () => {
                    const res = await api.pushBankStatement(company.id, selectedBankId ? Number(selectedBankId) : null, bankEntries);
                    setBankStatusMsg(`Pushed ${res.pushed} entries (Net Bank Delta: ${formatINR(res.bank_delta)})`);
                    setBankEntries([]);
                    await onRefresh();
                  }}
                  className="bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 rounded-lg text-xs font-medium"
                >
                  Push {bankEntries.length} Vouchers to Books
                </button>
              )}
              {bankStatusMsg && <span className="text-xs font-semibold text-emerald-700">{bankStatusMsg}</span>}
            </div>
          </div>

          {bankEntries.length > 0 && (
            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-500 uppercase border-b">
                  <tr><th className="p-3">Date</th><th className="p-3">Description</th><th className="p-3 text-right">Debit</th><th className="p-3 text-right">Credit</th><th className="p-3">Category</th><th className="p-3">Ledger Action</th><th className="p-3 text-right">Rule</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {bankEntries.map((ent, idx) => (
                    <tr key={ent.row_no}>
                      <td className="p-3">{ent.date}</td>
                      <td className="p-3 font-medium">{ent.description}</td>
                      <td className="p-3 text-right text-rose-700">{ent.debit ? formatINR(ent.debit) : '—'}</td>
                      <td className="p-3 text-right text-emerald-700">{ent.credit ? formatINR(ent.credit) : '—'}</td>
                      <td className="p-3">
                        <input
                          value={ent.suggested_category}
                          onChange={(e) => setBankEntries((p) => p.map((x, i) => (i === idx ? { ...x, suggested_category: e.target.value } : x)))}
                          className="border border-slate-200 rounded px-2 py-1 text-xs w-40"
                        />
                      </td>
                      <td className="p-3 uppercase font-semibold text-slate-600">{ent.target_type.replace('_', ' ')}</td>
                      <td className="p-3 text-right">
                        <button
                          onClick={async () => {
                            const keyword = ent.description.split(/[-–,/]/)[0].trim() || ent.description.trim();
                            await api.createLedgerRule({
                              company_id: company.id,
                              keyword,
                              target_category: ent.suggested_category,
                              target_type: ent.target_type,
                            });
                            setBankStatusMsg(`Saved TaxOne rule: "${keyword}" -> ${ent.suggested_category}`);
                            await loadCaData();
                          }}
                          title="Remember this ledger mapping for future CSVs"
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-blue-50 hover:bg-blue-100 text-blue-700 font-medium cursor-pointer"
                        >
                          <BookmarkPlus className="w-3.5 h-3.5" /> Save Rule
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {ledgerRules.length > 0 && (
            <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-2">
              <h4 className="text-xs font-bold uppercase text-slate-500">Saved TaxOne Auto-Ledger Rules ({ledgerRules.length})</h4>
              <div className="flex flex-wrap gap-2">
                {ledgerRules.map((r) => (
                  <span key={r.id} className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-slate-100 text-xs text-slate-700">
                    <strong>{r.keyword}</strong> &rarr; {r.target_category} ({r.target_type.replace('_', ' ')})
                    <button
                      onClick={async () => {
                        await api.deleteLedgerRule(r.id);
                        await loadCaData();
                      }}
                      className="text-slate-400 hover:text-rose-600 cursor-pointer"
                      aria-label="Delete rule"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {subTab === 'bulk_import' && (
        <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="font-semibold text-slate-800 flex items-center gap-2">
              <FileSpreadsheet className="w-4 h-4 text-emerald-600" /> Bulk CSV Sales &amp; Purchase Voucher Importer
            </h3>
            <label className="cursor-pointer bg-slate-100 hover:bg-slate-200 text-slate-700 px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1">
              <Upload className="w-3.5 h-3.5" /> Upload Vouchers CSV
              <input type="file" accept=".csv,.txt" onChange={handleBulkFile} className="hidden" />
            </label>
          </div>
          <p className="text-xs text-slate-500">
            Columns: <code>invoice_no, date, doc_type, party_name, party_gstin, pos, item, hsn, qty, rate, gst_rate</code> (missing parties &amp; GST splits are auto-resolved).
          </p>
          <textarea value={bulkCsv} onChange={(e) => setBulkCsv(e.target.value)} rows={5} className="w-full border border-slate-300 rounded-lg p-3 text-xs font-mono" />
          <div className="flex items-center gap-3">
            <button
              onClick={async () => {
                const res = await api.bulkImportInvoices(company.id, bulkCsv);
                setBulkResult(res);
                await onRefresh();
                await loadCaData();
              }}
              className="bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 rounded-lg text-xs font-medium"
            >
              Validate &amp; Bulk Import Vouchers
            </button>
            {bulkResult && (
              <span className="text-xs font-medium text-emerald-700">
                Imported {bulkResult.imported} voucher(s){bulkResult.skipped.length ? ` • Skipped: ${bulkResult.skipped.join(', ')}` : ''}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
