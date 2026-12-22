import { useState } from 'react';
import { FileSpreadsheet, Mail, Printer, Save, Send, Settings2, Upload, X } from 'lucide-react';
import { api, formatINR } from '../../api';
import { parseDelimited, type ReconResult, type ReconRow } from '../../../server/gstRecon';
import { readXlsxSheets } from '../../../server/xlsxReader';
import { downloadBlob, STATUS_LABEL } from './reconUtils';

export interface SmtpForm {
  host: string;
  port: number;
  security: 'starttls' | 'tls' | 'none';
  username: string;
  password: string;
  has_password: boolean;
  from_name: string;
  from_email: string;
}

const SMTP_PRESET_UI: Record<string, { label: string; host: string; port: number; security: SmtpForm['security']; note: string }> = {
  gmail: {
    label: 'Gmail',
    host: 'smtp.gmail.com',
    port: 587,
    security: 'starttls',
    note: 'Gmail needs an App Password (Google Account → Security → App passwords), not your normal password.',
  },
  outlook: {
    label: 'Outlook / Microsoft 365',
    host: 'smtp.office365.com',
    port: 587,
    security: 'starttls',
    note: 'Use your full email as username. Some Microsoft 365 tenants disable SMTP AUTH.',
  },
  custom: { label: 'Custom SMTP', host: '', port: 587, security: 'starttls', note: '' },
};

interface VendorFollowUpPanelProps {
  companyId: number;
  companyName: string;
  companyGstin: string;
  periodFrom: string;
  periodTo: string;
  result: ReconResult;
  vendorFilter: string;
  vendorEmails: Record<string, string>;
  smtp: SmtpForm;
  busy: boolean;
  onVendorFilterChange: (gstin: string) => void;
  onVendorEmailsChange: (emails: Record<string, string>) => void;
  onSmtpChange: (smtp: SmtpForm) => void;
  onExportVendorCsv: (gstin: string) => void;
  onExportVendorExcel: (gstin: string) => void;
  onError: (msg: string) => void;
}

export function VendorFollowUpPanel({
  companyId,
  companyName,
  companyGstin,
  periodFrom,
  periodTo,
  result,
  vendorFilter,
  vendorEmails,
  smtp,
  busy,
  onVendorFilterChange,
  onVendorEmailsChange,
  onSmtpChange,
  onExportVendorCsv,
  onExportVendorExcel,
  onError,
}: VendorFollowUpPanelProps) {
  const [smtpPreset, setSmtpPreset] = useState<string>('gmail');
  const [showSmtp, setShowSmtp] = useState(false);
  const [emailBusy, setEmailBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [sendOutcomes, setSendOutcomes] = useState<Array<{ supplier_gstin: string; email: string; ok: boolean; error?: string }>>([]);
  const [printVendorGstin, setPrintVendorGstin] = useState<string | null>(null);

  const vendorRows = (gstin: string): ReconRow[] =>
    result.rows.filter((r) => ((r.portal ?? r.books ?? r.gstr2a ?? r.gstr2b)?.supplier_gstin || '') === gstin);

  const vendorsWithEmail = () =>
    result.vendors
      .filter((v) => v.issues > 0 && (vendorEmails[v.supplier_gstin] || '').includes('@'))
      .map((v) => ({ supplier_gstin: v.supplier_gstin, email: vendorEmails[v.supplier_gstin].trim() }));

  const applySmtpPreset = (key: string) => {
    setSmtpPreset(key);
    const preset = SMTP_PRESET_UI[key];
    if (preset && key !== 'custom') {
      onSmtpChange({ ...smtp, host: preset.host, port: preset.port, security: preset.security });
    }
  };

  const saveSmtp = async () => {
    setEmailBusy(true);
    onError('');
    setNotice('');
    try {
      const saved = await api.saveReconEmailSettings({ company_id: companyId, ...smtp });
      onSmtpChange({ ...smtp, password: '', has_password: saved.has_password });
      setNotice('SMTP settings saved. Use "Send test email" to verify.');
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Could not save SMTP settings');
    } finally {
      setEmailBusy(false);
    }
  };

  const testSmtp = async () => {
    setEmailBusy(true);
    onError('');
    setNotice('');
    try {
      const res = await api.testReconEmail(companyId);
      setNotice(`Test email sent to ${res.to}. Check inbox and spam folder.`);
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Test email failed');
    } finally {
      setEmailBusy(false);
    }
  };

  const sendVendorReports = async (vendors: Array<{ supplier_gstin: string; email: string }>) => {
    if (vendors.length === 0) return;
    setEmailBusy(true);
    onError('');
    setNotice('');
    try {
      const res = await api.sendVendorEmails({
        company_id: companyId,
        result,
        period_from: periodFrom,
        period_to: periodTo,
        source_type: result.mode,
        vendors,
      });
      setSendOutcomes(res.outcomes);
      setNotice(`Vendor emails: ${res.sent} sent, ${res.failed} failed. Each email includes that vendor's Excel report.`);
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Vendor email sending failed');
    } finally {
      setEmailBusy(false);
    }
  };

  const emailVendorDraft = (gstin: string, name: string) => {
    const issues = vendorRows(gstin).filter((r) => r.status !== 'matched' && r.status !== 'minor_diff');
    const lines = issues.map((r) => {
      const d = r.portal ?? r.books ?? r.gstr2a ?? r.gstr2b;
      return `- ${d?.invoice_no || ''} (${d?.invoice_date || ''}): ${STATUS_LABEL[r.status]} — ${r.reason}`;
    });
    const to = (vendorEmails[gstin] || '').trim();
    const subject = encodeURIComponent(`GST reconciliation differences — ${gstin} (${periodFrom} to ${periodTo})`);
    const body = encodeURIComponent(
      `Dear ${name || 'Sir/Madam'},\n\nGST reconciliation for ${periodFrom} to ${periodTo} shows ${issues.length} issue(s) for GSTIN ${gstin}. Please verify and amend in your GSTR-1 so our ITC matches.\n\n${lines.join('\n') || 'No differences.'}\n\nRegards,\n${companyName}`,
    );
    window.location.href = `mailto:${encodeURIComponent(to)}?subject=${subject}&body=${body}`;
  };

  const downloadTemplate = async () => {
    onError('');
    try {
      const payload = result.vendors.map((v) => ({
        supplier_gstin: v.supplier_gstin,
        supplier_name: v.supplier_name,
        email: vendorEmails[v.supplier_gstin] || '',
      }));
      const { blob, filename } = await api.downloadVendorEmailTemplate(payload);
      downloadBlob(filename, blob);
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Could not download email template');
    }
  };

  const importEmailFile = async (file: File | null) => {
    if (!file) return;
    onError('');
    setNotice('');
    try {
      let rows: string[][];
      if (/\.(xlsx|xls)$/i.test(file.name)) {
        const sheets = await readXlsxSheets(await file.arrayBuffer());
        rows = sheets[0]?.rows ?? [];
      } else {
        rows = parseDelimited(await file.text());
      }
      if (rows.length < 2) {
        onError('Template file has no data rows.');
        return;
      }
      const header = rows[0].map((h) => h.toLowerCase());
      const gstinCol = header.findIndex((h) => h.includes('gstin'));
      const emailCol = header.findIndex((h) => h.includes('email') || h.includes('mail'));
      const gIdx = gstinCol >= 0 ? gstinCol : 0;
      const eIdx = emailCol >= 0 ? emailCol : 2;
      const entries = rows
        .slice(1)
        .map((r) => ({ supplier_gstin: String(r[gIdx] || '').trim(), email: String(r[eIdx] || '').trim() }))
        .filter((e) => e.supplier_gstin && e.email);
      const res = await api.importVendorEmails(companyId, entries);
      onVendorEmailsChange(res.vendor_emails);
      setNotice(`Imported ${res.imported} vendor email(s)${res.skipped ? ` (${res.skipped} skipped — invalid GSTIN/email)` : ''}.`);
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Could not import vendor emails');
    }
  };

  const printVendor = printVendorGstin !== null ? result.vendors.find((v) => v.supplier_gstin === printVendorGstin) : null;
  const printIssues = printVendorGstin !== null ? vendorRows(printVendorGstin).filter((r) => r.status !== 'matched' && r.status !== 'minor_diff') : [];

  return (
    <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center gap-2">
        <div>
          <h4 className="font-semibold text-slate-800 text-sm">Vendor-wise ITC Risk Summary</h4>
          <p className="text-[11px] text-slate-500">Highest ITC risk vendors listed first · click any vendor row to filter the review table above</p>
        </div>
        <div className="ml-auto flex flex-wrap gap-2 text-xs">
          <button
            type="button"
            onClick={() => void downloadTemplate()}
            className="inline-flex items-center gap-1 border border-slate-300 rounded-lg px-2.5 py-1.5 font-medium hover:bg-slate-50 cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" /> Email template
          </button>
          <label className="inline-flex items-center gap-1 border border-slate-300 rounded-lg px-2.5 py-1.5 font-medium hover:bg-slate-50 cursor-pointer">
            <Upload className="w-3.5 h-3.5 text-blue-600" /> Import emails
            <input
              type="file"
              accept=".xlsx,.xls,.csv,.tsv"
              className="hidden"
              onChange={(e) => {
                void importEmailFile(e.target.files?.[0] ?? null);
                e.target.value = '';
              }}
            />
          </label>
          <button
            type="button"
            onClick={() => setShowSmtp(!showSmtp)}
            className="inline-flex items-center gap-1 border border-slate-300 rounded-lg px-2.5 py-1.5 font-medium hover:bg-slate-50 cursor-pointer"
          >
            <Settings2 className="w-3.5 h-3.5" /> SMTP settings
          </button>
          <button
            type="button"
            disabled={emailBusy || vendorsWithEmail().length === 0}
            onClick={() => void sendVendorReports(vendorsWithEmail())}
            className="inline-flex items-center gap-1 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white rounded-lg px-3 py-1.5 font-medium cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" /> {emailBusy ? 'Sending…' : `Email all (${vendorsWithEmail().length})`}
          </button>
        </div>
      </div>

      {showSmtp && (
        <div className="px-4 py-4 border-b border-slate-200 bg-slate-50 space-y-3 text-xs">
          <div className="flex flex-wrap gap-2">
            {Object.entries(SMTP_PRESET_UI).map(([key, preset]) => (
              <button
                key={key}
                type="button"
                onClick={() => applySmtpPreset(key)}
                className={`px-3 py-1.5 rounded-md font-semibold cursor-pointer ${smtpPreset === key ? 'bg-slate-900 text-white' : 'bg-white border border-slate-300 text-slate-600'}`}
              >
                {preset.label}
              </button>
            ))}
          </div>
          {SMTP_PRESET_UI[smtpPreset]?.note && <p className="text-slate-500">{SMTP_PRESET_UI[smtpPreset].note}</p>}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <label className="flex flex-col gap-1 text-slate-600">
              SMTP host
              <input value={smtp.host} onChange={(e) => onSmtpChange({ ...smtp, host: e.target.value })} placeholder="smtp.gmail.com" className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white" />
            </label>
            <label className="flex flex-col gap-1 text-slate-600">
              Port
              <input type="number" value={smtp.port} onChange={(e) => onSmtpChange({ ...smtp, port: Number(e.target.value) })} className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white" />
            </label>
            <label className="flex flex-col gap-1 text-slate-600">
              Security
              <select value={smtp.security} onChange={(e) => onSmtpChange({ ...smtp, security: e.target.value as SmtpForm['security'] })} className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white">
                <option value="starttls">STARTTLS (587)</option>
                <option value="tls">Implicit TLS (465)</option>
                <option value="none">None (local relay)</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-slate-600">
              Username
              <input value={smtp.username} onChange={(e) => onSmtpChange({ ...smtp, username: e.target.value })} placeholder="you@gmail.com" className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white" />
            </label>
            <label className="flex flex-col gap-1 text-slate-600">
              Password / App Password
              <input
                type="password"
                value={smtp.password}
                onChange={(e) => onSmtpChange({ ...smtp, password: e.target.value })}
                placeholder={smtp.has_password ? 'Saved — leave blank to keep' : 'App password'}
                className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white"
              />
            </label>
            <label className="flex flex-col gap-1 text-slate-600">
              From name
              <input value={smtp.from_name} onChange={(e) => onSmtpChange({ ...smtp, from_name: e.target.value })} placeholder="Your company" className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white" />
            </label>
            <label className="flex flex-col gap-1 text-slate-600">
              From email
              <input value={smtp.from_email} onChange={(e) => onSmtpChange({ ...smtp, from_email: e.target.value })} placeholder="you@gmail.com" className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white" />
            </label>
          </div>
          <p className="text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
            Stored only in VyparCraft&apos;s local SQLite file (not encrypted). Use a Gmail App Password — never your main password.
          </p>
          <div className="flex gap-2">
            <button type="button" disabled={emailBusy} onClick={() => void saveSmtp()} className="inline-flex items-center gap-1 bg-slate-900 text-white rounded-lg px-3 py-2 font-medium cursor-pointer disabled:opacity-50">
              <Save className="w-3.5 h-3.5" /> Save settings
            </button>
            <button type="button" disabled={emailBusy} onClick={() => void testSmtp()} className="inline-flex items-center gap-1 border border-slate-300 bg-white rounded-lg px-3 py-2 font-medium hover:bg-slate-50 cursor-pointer disabled:opacity-50">
              <Mail className="w-3.5 h-3.5" /> Send test email
            </button>
          </div>
        </div>
      )}

      {notice && (
        <p className="mx-4 mt-3 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">{notice}</p>
      )}
      {sendOutcomes.length > 0 && (
        <div className="mx-4 mt-2 text-xs space-y-0.5">
          {sendOutcomes.map((o) => (
            <p key={o.supplier_gstin} className={o.ok ? 'text-emerald-700' : 'text-rose-700'}>
              {o.ok ? '✓' : '✗'} {o.supplier_gstin} → {o.email}
              {o.error ? ` — ${o.error}` : ''}
            </p>
          ))}
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-xs text-left">
          <thead className="bg-slate-50 text-slate-500 uppercase border-b">
            <tr>
              <th className="px-3 py-2.5">Vendor</th>
              <th className="px-3 py-2.5 text-right">Docs</th>
              <th className="px-3 py-2.5 text-right">Matched</th>
              <th className="px-3 py-2.5 text-right">Issues</th>
              <th className="px-3 py-2.5 text-right">ITC at Risk</th>
              <th className="px-3 py-2.5 text-right">Portal / Book Tax</th>
              <th className="px-3 py-2.5">Vendor Email</th>
              <th className="px-3 py-2.5">Report &amp; Follow-up</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {result.vendors.map((v) => {
              const active = vendorFilter === v.supplier_gstin && v.supplier_gstin !== '';
              return (
                <tr key={v.supplier_gstin || v.supplier_name} className={active ? 'bg-blue-50/70' : 'hover:bg-slate-50'}>
                  <td className="px-3 py-2.5">
                    <button
                      type="button"
                      onClick={() => onVendorFilterChange(active ? 'ALL' : v.supplier_gstin)}
                      className="text-left cursor-pointer group"
                    >
                      <div className="font-semibold text-slate-800 group-hover:text-blue-700 group-hover:underline">
                        {v.supplier_name || '—'}
                      </div>
                      <div className="font-mono text-[11px] text-slate-400">{v.supplier_gstin || 'No GSTIN'}</div>
                    </button>
                  </td>
                  <td className="px-3 py-2.5 text-right">{v.docs}</td>
                  <td className="px-3 py-2.5 text-right text-emerald-700">{v.matched}</td>
                  <td className="px-3 py-2.5 text-right text-rose-700 font-semibold">{v.issues}</td>
                  <td className="px-3 py-2.5 text-right font-bold text-rose-700">{formatINR(v.at_risk_tax ?? 0)}</td>
                  <td className="px-3 py-2.5 text-right text-slate-600">
                    {formatINR(v.portal_tax)} / {formatINR(v.books_tax)}
                  </td>
                  <td className="px-3 py-2.5">
                    <input
                      type="email"
                      value={vendorEmails[v.supplier_gstin] || ''}
                      onChange={(e) => onVendorEmailsChange({ ...vendorEmails, [v.supplier_gstin]: e.target.value })}
                      placeholder="vendor@example.com"
                      className="border border-slate-300 rounded-md px-2 py-1 w-44 bg-white"
                    />
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap space-x-2.5">
                    <button type="button" onClick={() => onExportVendorCsv(v.supplier_gstin)} className="text-blue-600 font-semibold hover:underline cursor-pointer">
                      CSV
                    </button>
                    <button type="button" disabled={busy} onClick={() => onExportVendorExcel(v.supplier_gstin)} className="text-emerald-700 font-semibold hover:underline cursor-pointer disabled:opacity-50">
                      Excel
                    </button>
                    <button type="button" onClick={() => setPrintVendorGstin(v.supplier_gstin)} className="text-slate-700 font-semibold hover:underline cursor-pointer inline-flex items-center gap-0.5">
                      <Printer className="w-3 h-3" /> PDF
                    </button>
                    <button
                      type="button"
                      disabled={emailBusy || !(vendorEmails[v.supplier_gstin] || '').includes('@')}
                      onClick={() =>
                        void sendVendorReports([{ supplier_gstin: v.supplier_gstin, email: (vendorEmails[v.supplier_gstin] || '').trim() }])
                      }
                      className="text-rose-700 font-semibold hover:underline cursor-pointer disabled:opacity-40"
                    >
                      Send
                    </button>
                    <button
                      type="button"
                      onClick={() => emailVendorDraft(v.supplier_gstin, v.supplier_name)}
                      className="text-blue-600 font-semibold hover:underline cursor-pointer"
                      title="Open draft in email app"
                    >
                      Draft
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Printable Vendor PDF Mismatch Report Modal */}
      {printVendorGstin !== null && printVendor && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-3xl max-h-[90vh] overflow-y-auto p-6 space-y-4">
            <div className="no-print flex items-center justify-between border-b pb-3">
              <h4 className="font-bold text-slate-900">Vendor Mismatch Report — Print / Save as PDF</h4>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 bg-slate-900 text-white px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" /> Print / Save PDF
                </button>
                <button type="button" onClick={() => setPrintVendorGstin(null)} aria-label="Close report" className="p-1.5 hover:bg-slate-100 rounded-lg cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="space-y-3 text-xs text-slate-800">
              <div className="flex justify-between items-start border-b pb-3">
                <div>
                  <h3 className="text-lg font-bold text-slate-900">{companyName}</h3>
                  {companyGstin && <p className="font-mono text-slate-600">GSTIN: {companyGstin}</p>}
                </div>
                <div className="text-right">
                  <p className="font-semibold">GST Reconciliation Notice</p>
                  <p className="text-slate-600">Period: {periodFrom} to {periodTo}</p>
                </div>
              </div>
              <p>
                <span className="font-semibold">To:</span> {printVendor.supplier_name}{' '}
                <span className="font-mono text-slate-600">({printVendor.supplier_gstin})</span>
              </p>
              <p>
                During our GST reconciliation, we noticed <strong>{printIssues.length}</strong> mismatched or missing document(s)
                with ITC at risk of <strong>{formatINR(printVendor.at_risk_tax ?? 0)}</strong>. Please check and update/amend in your GSTR-1.
              </p>
              <table className="w-full border border-slate-300 text-[11px]">
                <thead className="bg-slate-100">
                  <tr>
                    <th className="border px-2 py-1.5 text-left">Status</th>
                    <th className="border px-2 py-1.5 text-left">Invoice No</th>
                    <th className="border px-2 py-1.5 text-left">Date</th>
                    <th className="border px-2 py-1.5 text-right">Portal Tax</th>
                    <th className="border px-2 py-1.5 text-right">Book Tax</th>
                    <th className="border px-2 py-1.5 text-left">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {printIssues.map((r) => {
                    const d = r.portal ?? r.books ?? r.gstr2a ?? r.gstr2b;
                    return (
                      <tr key={r.id}>
                        <td className="border px-2 py-1.5 font-medium">{STATUS_LABEL[r.status]}</td>
                        <td className="border px-2 py-1.5 font-mono">{d?.invoice_no || '—'}</td>
                        <td className="border px-2 py-1.5">{d?.invoice_date || '—'}</td>
                        <td className="border px-2 py-1.5 text-right">{r.portal ? formatINR(r.portal.total_tax) : '—'}</td>
                        <td className="border px-2 py-1.5 text-right">{r.books ? formatINR(r.books.total_tax) : '—'}</td>
                        <td className="border px-2 py-1.5">{r.reason}</td>
                      </tr>
                    );
                  })}
                  {printIssues.length === 0 && (
                    <tr>
                      <td colSpan={6} className="border px-2 py-4 text-center text-slate-500">All documents matched cleanly.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
