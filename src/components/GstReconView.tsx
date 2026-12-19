import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  GitCompare,
  Mail,
  Printer,
  Save,
  Send,
  Settings2,
  Trash2,
  Upload,
} from 'lucide-react';
import { api, csvCell, formatINR } from '../api';
import {
  RECON_FIELDS,
  findHeaderRow,
  makeDoc,
  parseReconFileText,
  pendingPortalDocs,
  rowsToDocs,
  type ColumnMapping,
  type ReconDoc,
  type ReconField,
  type ReconResult,
  type ReconRow,
  type ReconSource,
  type ReconStatus,
} from '../../server/gstRecon';
import { readXlsxSheets } from '../../server/xlsxReader';

interface LoadedFile {
  name: string;
  source: ReconSource;
  kind: 'json' | 'delimited' | 'xlsx';
  headers: string[];
  header_index: number;
  mapping: ColumnMapping;
  rows: string[][];
  docs: ReconDoc[];
  warnings: string[];
}

interface SessionMeta {
  id: number;
  name: string;
  period_from: string;
  period_to: string;
  updated_at: string;
}

const MAPPING_STORE_KEY = 'vyparcraft_recon_mappings';
const DRAFT_STORE_KEY = 'vyparcraft_recon_draft';

function loadMappingMemory(): Record<string, ColumnMapping> {
  try {
    return JSON.parse(localStorage.getItem(MAPPING_STORE_KEY) || '{}') as Record<string, ColumnMapping>;
  } catch {
    return {};
  }
}

function rememberMapping(headers: string[], mapping: ColumnMapping) {
  if (headers.length === 0) return;
  const all = loadMappingMemory();
  all[headers.join('|')] = mapping;
  localStorage.setItem(MAPPING_STORE_KEY, JSON.stringify(all));
}

const STATUS_LABEL: Record<ReconStatus, string> = {
  matched: 'Matched',
  amount_mismatch: 'Amount Mismatch',
  missing_in_books: 'Missing in Books',
  missing_in_portal: 'Missing in Portal',
  duplicate: 'Duplicate',
  suggested: 'Suggested Match',
};

const STATUS_CLASS: Record<ReconStatus, string> = {
  matched: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  amount_mismatch: 'bg-amber-50 text-amber-700 border-amber-200',
  missing_in_books: 'bg-rose-50 text-rose-700 border-rose-200',
  missing_in_portal: 'bg-orange-50 text-orange-700 border-orange-200',
  duplicate: 'bg-purple-50 text-purple-700 border-purple-200',
  suggested: 'bg-blue-50 text-blue-700 border-blue-200',
};

async function parseUploadedFile(file: File, source: ReconSource): Promise<LoadedFile> {
  const memory = loadMappingMemory();
  if (/\.xlsx$/i.test(file.name)) {
    const sheets = await readXlsxSheets(await file.arrayBuffer());
    // Pick the sheet whose headers look most like a GST register.
    let best: { rows: string[][]; header_index: number; mapping: ColumnMapping; score: number } | null = null;
    for (const sheet of sheets) {
      const found = findHeaderRow(sheet.rows);
      const score = Object.keys(found.mapping).length + sheet.rows.length / 100000;
      if (!best || score > best.score) best = { rows: sheet.rows, header_index: found.index, mapping: found.mapping, score };
    }
    const rows = best?.rows ?? [];
    const headerIndex = best?.header_index ?? 0;
    const headers = rows[headerIndex] ?? [];
    const mapping = memory[headers.join('|')] ?? best?.mapping ?? {};
    return {
      name: file.name,
      source,
      kind: 'xlsx',
      headers,
      header_index: headerIndex,
      mapping,
      rows,
      docs: rowsToDocs(rows, headerIndex, mapping, source, file.name),
      warnings: mapping.invoice_no === undefined ? [`${file.name}: invoice number column not detected`] : [],
    };
  }
  const text = await file.text();
  const parsed = parseReconFileText(file.name, text, source);
  if (parsed.kind === 'delimited' && memory[parsed.headers.join('|')]) {
    const mapping = memory[parsed.headers.join('|')];
    return {
      name: file.name,
      source,
      kind: 'delimited',
      headers: parsed.headers,
      header_index: parsed.header_index,
      mapping,
      rows: parsed.rows,
      docs: rowsToDocs(parsed.rows, parsed.header_index, mapping, source, file.name),
      warnings: parsed.warnings,
    };
  }
  return {
    name: file.name,
    source,
    kind: parsed.kind,
    headers: parsed.headers,
    header_index: parsed.header_index,
    mapping: parsed.mapping,
    rows: parsed.rows,
    docs: parsed.docs,
    warnings: parsed.warnings,
  };
}

function downloadCsv(filename: string, rows: string[][]) {
  const csv = '\uFEFF' + rows.map((r) => r.join(',')).join('\n');
  downloadBlob(filename, new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
}

function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

interface SmtpForm {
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

export function GstReconView({
  companyId,
  period,
}: {
  companyId: number;
  period: string;
}) {
  const [sourceType, setSourceType] = useState<'2B' | '2A' | 'IMS'>('2B');
  const [periodFrom, setPeriodFrom] = useState(period);
  const [periodTo, setPeriodTo] = useState(period);
  const [portalFiles, setPortalFiles] = useState<LoadedFile[]>([]);
  const [bookFiles, setBookFiles] = useState<LoadedFile[]>([]);
  const [useBooks, setUseBooks] = useState(true);
  const [result, setResult] = useState<ReconResult | null>(null);
  const [manual, setManual] = useState<Record<string, 'matched' | 'unmatched'>>({});
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [vendorFilter, setVendorFilter] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sessions, setSessions] = useState<SessionMeta[]>([]);
  const [sessionName, setSessionName] = useState('');
  const [sessionId, setSessionId] = useState<number | undefined>(undefined);
  const [carryFromId, setCarryFromId] = useState<string>('');
  const [mappingFileIdx, setMappingFileIdx] = useState<string>('');
  const [vendorEmails, setVendorEmails] = useState<Record<string, string>>({});
  const [smtp, setSmtp] = useState<SmtpForm>({
    host: '', port: 587, security: 'starttls', username: '', password: '', has_password: false, from_name: '', from_email: '',
  });
  const [smtpPreset, setSmtpPreset] = useState<string>('gmail');
  const [showSmtp, setShowSmtp] = useState(false);
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailNotice, setEmailNotice] = useState('');
  const [sendOutcomes, setSendOutcomes] = useState<Array<{ supplier_gstin: string; email: string; ok: boolean; error?: string }>>([]);
  const restoredDraft = useRef(false);

  const portalDocs = useMemo(() => portalFiles.flatMap((f) => f.docs), [portalFiles]);
  const bookDocs = useMemo(() => bookFiles.flatMap((f) => f.docs), [bookFiles]);
  const warnings = useMemo(
    () => [...portalFiles, ...bookFiles].flatMap((f) => f.warnings),
    [portalFiles, bookFiles],
  );

  const refreshSessions = useCallback(async () => {
    try {
      setSessions(await api.listReconSessions(companyId));
    } catch {
      // sessions are optional; ignore when API is unavailable
    }
  }, [companyId]);

  useEffect(() => {
    void refreshSessions();
  }, [refreshSessions]);

  // Load saved SMTP settings + remembered vendor emails.
  useEffect(() => {
    api
      .getReconEmailSettings(companyId)
      .then((data) => {
        if (data.settings) setSmtp({ ...data.settings, password: '' });
        setVendorEmails(data.vendor_emails || {});
      })
      .catch(() => undefined);
  }, [companyId]);

  // Restore auto-saved draft once.
  useEffect(() => {
    if (restoredDraft.current) return;
    restoredDraft.current = true;
    try {
      const raw = localStorage.getItem(DRAFT_STORE_KEY);
      if (!raw) return;
      const draft = JSON.parse(raw) as {
        result?: ReconResult;
        manual?: Record<string, 'matched' | 'unmatched'>;
        periodFrom?: string;
        periodTo?: string;
      };
      if (draft.result) setResult(draft.result);
      if (draft.manual) setManual(draft.manual);
      if (draft.periodFrom) setPeriodFrom(draft.periodFrom);
      if (draft.periodTo) setPeriodTo(draft.periodTo);
    } catch {
      // ignore corrupt draft
    }
  }, []);

  // Auto-save draft whenever the result changes.
  useEffect(() => {
    if (!result) return;
    localStorage.setItem(DRAFT_STORE_KEY, JSON.stringify({ result, manual, periodFrom, periodTo }));
  }, [result, manual, periodFrom, periodTo]);

  const handleFiles = async (files: FileList | null, source: ReconSource) => {
    if (!files || files.length === 0) return;
    setBusy(true);
    setError('');
    try {
      const loaded: LoadedFile[] = [];
      for (const file of Array.from(files)) {
        loaded.push(await parseUploadedFile(file, source));
      }
      if (source === 'portal') setPortalFiles((prev) => [...prev, ...loaded]);
      else setBookFiles((prev) => [...prev, ...loaded]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read file');
    } finally {
      setBusy(false);
    }
  };

  const updateMapping = (source: ReconSource, fileIdx: number, field: ReconField, col: string) => {
    const apply = (list: LoadedFile[]) =>
      list.map((f, i) => {
        if (i !== fileIdx) return f;
        const mapping: ColumnMapping = { ...f.mapping };
        if (col === '') delete mapping[field];
        else mapping[field] = Number(col);
        rememberMapping(f.headers, mapping);
        return { ...f, mapping, docs: rowsToDocs(f.rows, f.header_index, mapping, f.source, f.name) };
      });
    if (source === 'portal') setPortalFiles(apply);
    else setBookFiles(apply);
  };

  const runRecon = async () => {
    setBusy(true);
    setError('');
    try {
      let carryForward: ReconDoc[] = [];
      if (carryFromId) {
        const prev = await api.getReconSession(Number(carryFromId));
        const prevResult = (prev.payload as { result?: ReconResult }).result;
        if (prevResult) carryForward = pendingPortalDocs(prevResult);
      }
      const res = await api.runGstRecon({
        company_id: companyId,
        period_from: periodFrom,
        period_to: periodTo,
        portal_docs: portalDocs,
        book_docs: bookDocs,
        use_vyparcraft_books: useBooks,
        carry_forward: carryForward,
      });
      setResult(res);
      setManual({});
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Reconciliation failed');
    } finally {
      setBusy(false);
    }
  };

  const loadSample = () => {
    const sup = '29AABCN5544K1Z7';
    const samplePortal: LoadedFile = {
      name: 'sample-portal.json',
      source: 'portal',
      kind: 'json',
      headers: [],
      header_index: 0,
      mapping: {},
      rows: [],
      warnings: [],
      docs: [
        makeDoc({ source: 'portal', supplier_gstin: sup, supplier_name: 'Acme Traders', invoice_no: 'INV/001', invoice_date: `${period}-05`, taxable_value: 10000, cgst: 900, sgst: 900 }),
        makeDoc({ source: 'portal', supplier_gstin: sup, supplier_name: 'Acme Traders', invoice_no: 'INV-002', invoice_date: `${period}-08`, taxable_value: 5000, igst: 900 }),
        makeDoc({ source: 'portal', supplier_gstin: '27AAKCS1234F1Z2', supplier_name: 'Sharma Enterprises', invoice_no: 'SE-77', invoice_date: `${period}-11`, taxable_value: 20000, igst: 3600 }),
      ],
    };
    const sampleBooks: LoadedFile = {
      name: 'sample-register.csv',
      source: 'books',
      kind: 'delimited',
      headers: [],
      header_index: 0,
      mapping: {},
      rows: [],
      warnings: [],
      docs: [
        makeDoc({ source: 'books', supplier_gstin: sup, supplier_name: 'Acme Traders', invoice_no: 'inv-1', invoice_date: `${period}-05`, taxable_value: 10000, cgst: 900, sgst: 900 }),
        makeDoc({ source: 'books', supplier_gstin: sup, supplier_name: 'Acme Traders', invoice_no: 'INV-002', invoice_date: `${period}-08`, taxable_value: 4500, igst: 810 }),
      ],
    };
    setPortalFiles([samplePortal]);
    setBookFiles([sampleBooks]);
    setUseBooks(false);
  };

  const effectiveStatus = (row: ReconRow): ReconStatus =>
    manual[row.id] === 'matched' ? 'matched' : manual[row.id] === 'unmatched' ? 'missing_in_books' : row.status;

  const visibleRows = useMemo(() => {
    if (!result) return [];
    return result.rows.filter((r) => {
      const st = manual[r.id] === 'matched' ? 'matched' : manual[r.id] === 'unmatched' ? 'missing_in_books' : r.status;
      if (statusFilter !== 'ALL' && st !== statusFilter) return false;
      const doc = r.portal ?? r.books;
      if (vendorFilter !== 'ALL' && (doc?.supplier_gstin || '') !== vendorFilter) return false;
      if (search) {
        const hay = `${doc?.invoice_no} ${doc?.supplier_name} ${doc?.supplier_gstin} ${r.books?.invoice_no ?? ''}`.toLowerCase();
        if (!hay.includes(search.toLowerCase())) return false;
      }
      return true;
    });
  }, [result, statusFilter, vendorFilter, search, manual]);

  const exportRows = (rows: ReconRow[], filename: string) => {
    const header = [
      'Status', 'Supplier', 'Supplier GSTIN', 'Portal Invoice', 'Portal Date', 'Portal Taxable', 'Portal Tax',
      'Book Invoice', 'Book Date', 'Book Taxable', 'Book Tax', 'Tax Diff', 'Match', 'Score', 'IMS Suggestion',
      'IMS Reason', 'Age (months)', 'Reason', 'Checks',
    ].map(csvCell);
    const body = rows.map((r) =>
      [
        STATUS_LABEL[effectiveStatus(r)],
        r.portal?.supplier_name || r.books?.supplier_name || '',
        r.portal?.supplier_gstin || r.books?.supplier_gstin || '',
        r.portal?.invoice_no ?? '',
        r.portal?.invoice_date ?? '',
        r.portal?.taxable_value ?? '',
        r.portal?.total_tax ?? '',
        r.books?.invoice_no ?? '',
        r.books?.invoice_date ?? '',
        r.books?.taxable_value ?? '',
        r.books?.total_tax ?? '',
        r.tax_diff,
        r.match_type,
        r.match_score,
        r.ims.action,
        r.ims.reason,
        r.age_months,
        r.reason,
        r.checks.join('; '),
      ].map(csvCell),
    );
    downloadCsv(filename, [header, ...body]);
  };

  const vendorRows = (gstin: string) =>
    (result?.rows ?? []).filter((r) => (r.portal?.supplier_gstin || r.books?.supplier_gstin || '') === gstin);

  const emailVendor = (gstin: string, name: string) => {
    const rows = vendorRows(gstin).filter((r) => effectiveStatus(r) !== 'matched');
    const lines = rows.map(
      (r) =>
        `- ${r.portal?.invoice_no || r.books?.invoice_no || ''} (${r.portal?.invoice_date || r.books?.invoice_date || ''}): ${STATUS_LABEL[effectiveStatus(r)]} — ${r.reason}`,
    );
    const body = encodeURIComponent(
      `Dear ${name || 'Sir/Madam'},\n\nGST reconciliation for ${periodFrom} to ${periodTo} shows the following differences for GSTIN ${gstin}. Please check and correct/amend in your GSTR-1 so our ITC matches.\n\n${lines.join('\n') || 'No differences.'}\n\nRegards`,
    );
    window.location.href = `mailto:?subject=${encodeURIComponent(`GST reconciliation differences — ${gstin}`)}&body=${body}`;
  };

  const exportExcel = async (kind: 'full' | 'mismatches' | 'vendor' | 'all_vendors', vendorGstin?: string) => {
    if (!result) return;
    setBusy(true);
    setError('');
    try {
      const { blob, filename } = await api.exportReconExcel({
        company_id: companyId,
        kind,
        vendor_gstin: vendorGstin,
        result,
        manual,
        period_from: periodFrom,
        period_to: periodTo,
        source_type: sourceType,
      });
      downloadBlob(filename, blob);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Excel export failed');
    } finally {
      setBusy(false);
    }
  };

  const applySmtpPreset = (key: string) => {
    setSmtpPreset(key);
    const preset = SMTP_PRESET_UI[key];
    if (preset && key !== 'custom') {
      setSmtp((prev) => ({ ...prev, host: preset.host, port: preset.port, security: preset.security }));
    }
  };

  const saveSmtp = async () => {
    setEmailBusy(true);
    setError('');
    setEmailNotice('');
    try {
      const saved = await api.saveReconEmailSettings({ company_id: companyId, ...smtp });
      setSmtp((prev) => ({ ...prev, password: '', has_password: saved.has_password }));
      setEmailNotice('SMTP settings saved. Use "Send test email" to verify.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save SMTP settings');
    } finally {
      setEmailBusy(false);
    }
  };

  const testSmtp = async () => {
    setEmailBusy(true);
    setError('');
    setEmailNotice('');
    try {
      const res = await api.testReconEmail(companyId);
      setEmailNotice(`Test email sent to ${res.to}. Check the inbox (and spam folder).`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Test email failed');
    } finally {
      setEmailBusy(false);
    }
  };

  const sendVendorReports = async (vendors: Array<{ supplier_gstin: string; email: string }>) => {
    if (!result || vendors.length === 0) return;
    setEmailBusy(true);
    setError('');
    setEmailNotice('');
    try {
      const res = await api.sendVendorEmails({
        company_id: companyId,
        result,
        manual,
        period_from: periodFrom,
        period_to: periodTo,
        source_type: sourceType,
        vendors,
      });
      setSendOutcomes(res.outcomes);
      setEmailNotice(`Vendor emails: ${res.sent} sent, ${res.failed} failed. Each email has that vendor's Excel report attached.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Vendor email sending failed');
    } finally {
      setEmailBusy(false);
    }
  };

  const vendorsWithEmail = () =>
    (result?.vendors ?? [])
      .filter((v) => v.issues > 0 && (vendorEmails[v.supplier_gstin] || '').includes('@'))
      .map((v) => ({ supplier_gstin: v.supplier_gstin, email: vendorEmails[v.supplier_gstin].trim() }));

  const saveSession = async () => {
    if (!result) return;
    const name = sessionName.trim() || `Recon ${periodFrom} to ${periodTo}`;
    setBusy(true);
    try {
      const saved = await api.saveReconSession({
        id: sessionId,
        company_id: companyId,
        name,
        period_from: periodFrom,
        period_to: periodTo,
        payload: { result, manual, sourceType, useBooks, portalDocs, bookDocs },
      });
      setSessionId(saved.id);
      setSessionName(name);
      await refreshSessions();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save session');
    } finally {
      setBusy(false);
    }
  };

  const loadSession = async (id: number) => {
    setBusy(true);
    try {
      const s = await api.getReconSession(id);
      const p = s.payload as {
        result?: ReconResult;
        manual?: Record<string, 'matched' | 'unmatched'>;
        sourceType?: '2B' | '2A' | 'IMS';
      };
      if (p.result) setResult(p.result);
      setManual(p.manual ?? {});
      if (p.sourceType) setSourceType(p.sourceType);
      setPeriodFrom(s.period_from || periodFrom);
      setPeriodTo(s.period_to || periodTo);
      setSessionId(s.id);
      setSessionName(s.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load session');
    } finally {
      setBusy(false);
    }
  };

  const fileList = (files: LoadedFile[], source: ReconSource) => (
    <div className="space-y-1.5">
      {files.map((f, i) => (
        <div key={`${f.name}-${i}`} className="flex flex-wrap items-center gap-2 text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
          <span className="font-medium text-slate-800">{f.name}</span>
          <span className="text-slate-500">{f.docs.length} documents</span>
          {f.headers.length > 0 && (
            <button
              type="button"
              className="text-blue-600 font-semibold hover:underline cursor-pointer"
              onClick={() => setMappingFileIdx(mappingFileIdx === `${source}-${i}` ? '' : `${source}-${i}`)}
            >
              Column mapping
            </button>
          )}
          <button
            type="button"
            className="ml-auto text-rose-600 hover:text-rose-800 cursor-pointer"
            onClick={() =>
              source === 'portal'
                ? setPortalFiles(portalFiles.filter((_, j) => j !== i))
                : setBookFiles(bookFiles.filter((_, j) => j !== i))
            }
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
          {mappingFileIdx === `${source}-${i}` && (
            <div className="w-full grid grid-cols-2 md:grid-cols-3 gap-2 pt-2">
              {RECON_FIELDS.map(({ field, label }) => (
                <label key={field} className="flex flex-col gap-1 text-[11px] text-slate-600">
                  {label}
                  <select
                    value={f.mapping[field] ?? ''}
                    onChange={(e) => updateMapping(source, i, field, e.target.value)}
                    className="border border-slate-300 rounded-md px-2 py-1.5 bg-white text-xs"
                  >
                    <option value="">— not mapped —</option>
                    {f.headers.map((h, hi) => (
                      <option key={hi} value={hi}>
                        {h || `Column ${hi + 1}`}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
              <p className="col-span-full text-[11px] text-slate-400">
                Mapping is remembered for files with the same column layout.
              </p>
            </div>
          )}
        </div>
      ))}
    </div>
  );

  const summary = result?.summary;

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-semibold text-slate-800">GST Reconciliation — 2A / 2B / IMS vs Purchase Register</h3>
            <p className="text-xs text-slate-500">
              Upload portal JSON / Excel / CSV (multiple files, any layout) and your purchase register, or use
              VyparCraft purchases. 100% offline — files never leave this device.
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs">
            {(['2B', '2A', 'IMS'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setSourceType(t)}
                className={`px-3 py-1.5 rounded-md font-semibold cursor-pointer ${sourceType === t ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'}`}
              >
                GSTR-{t}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-2">
            <label className="flex items-center justify-center gap-2 border-2 border-dashed border-slate-300 hover:border-rose-400 rounded-xl px-4 py-5 cursor-pointer text-sm text-slate-600">
              <Upload className="w-4 h-4 text-rose-600" />
              Portal files (GSTR-{sourceType} JSON / Excel / CSV)
              <input
                type="file"
                multiple
                accept=".json,.csv,.tsv,.txt,.xlsx"
                className="hidden"
                onChange={(e) => void handleFiles(e.target.files, 'portal')}
              />
            </label>
            {fileList(portalFiles, 'portal')}
          </div>
          <div className="space-y-2">
            <label className="flex items-center justify-center gap-2 border-2 border-dashed border-slate-300 hover:border-emerald-400 rounded-xl px-4 py-5 cursor-pointer text-sm text-slate-600">
              <Upload className="w-4 h-4 text-emerald-600" />
              Purchase register (Excel / CSV / JSON)
              <input
                type="file"
                multiple
                accept=".json,.csv,.tsv,.txt,.xlsx"
                className="hidden"
                onChange={(e) => void handleFiles(e.target.files, 'books')}
              />
            </label>
            {fileList(bookFiles, 'books')}
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input type="checkbox" checked={useBooks} onChange={(e) => setUseBooks(e.target.checked)} />
              Also include VyparCraft purchase invoices for the selected period
            </label>
          </div>
        </div>

        <div className="flex flex-wrap items-end gap-3 text-xs">
          <label className="flex flex-col gap-1 text-slate-600">
            From
            <input type="month" value={periodFrom} onChange={(e) => setPeriodFrom(e.target.value)} className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white" />
          </label>
          <label className="flex flex-col gap-1 text-slate-600">
            To
            <input type="month" value={periodTo} onChange={(e) => setPeriodTo(e.target.value)} className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white" />
          </label>
          <label className="flex flex-col gap-1 text-slate-600">
            Carry forward pending from
            <select value={carryFromId} onChange={(e) => setCarryFromId(e.target.value)} className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white">
              <option value="">— none —</option>
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={busy || portalDocs.length === 0}
            onClick={() => void runRecon()}
            className="inline-flex items-center gap-1.5 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white px-4 py-2.5 rounded-lg text-sm font-medium cursor-pointer"
          >
            <GitCompare className="w-4 h-4" /> {busy ? 'Working…' : `Run Reconciliation (${portalDocs.length} portal docs)`}
          </button>
          <button type="button" onClick={loadSample} className="text-blue-600 font-semibold hover:underline cursor-pointer">
            Load sample data
          </button>
        </div>

        {warnings.length > 0 && (
          <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 space-y-0.5">
            {warnings.map((w, i) => (
              <p key={i} className="flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5" /> {w}
              </p>
            ))}
          </div>
        )}
        {error && <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">{error}</p>}
      </div>

      {summary && result && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-3 text-xs">
            {[
              { label: 'Matched', value: summary.matched, cls: 'bg-emerald-50 text-emerald-800' },
              { label: 'Amount Mismatch', value: summary.amount_mismatch, cls: 'bg-amber-50 text-amber-800' },
              { label: 'Missing in Books', value: summary.missing_in_books, cls: 'bg-rose-50 text-rose-800' },
              { label: 'Missing in Portal', value: summary.missing_in_portal, cls: 'bg-orange-50 text-orange-800' },
              { label: 'Suggested', value: summary.suggested, cls: 'bg-blue-50 text-blue-800' },
              { label: 'Duplicates', value: summary.duplicate, cls: 'bg-purple-50 text-purple-800' },
              { label: 'Portal Tax', value: formatINR(summary.portal_tax), cls: 'bg-slate-100 text-slate-800' },
              { label: 'ITC at Risk', value: formatINR(summary.at_risk_tax), cls: 'bg-rose-100 text-rose-900 font-bold' },
            ].map((c) => (
              <div key={c.label} className={`${c.cls} p-3 rounded-lg`}>
                <p className="opacity-70">{c.label}</p>
                <p className="text-base font-bold mt-0.5">{c.value}</p>
              </div>
            ))}
          </div>

          <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-wrap items-center gap-2 text-xs">
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white">
              <option value="ALL">All statuses</option>
              {(Object.keys(STATUS_LABEL) as ReconStatus[]).map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABEL[s]}
                </option>
              ))}
            </select>
            <select value={vendorFilter} onChange={(e) => setVendorFilter(e.target.value)} className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white max-w-56">
              <option value="ALL">All vendors</option>
              {result.vendors.map((v) => (
                <option key={v.supplier_gstin || v.supplier_name} value={v.supplier_gstin}>
                  {v.supplier_name || v.supplier_gstin} ({v.issues} issues)
                </option>
              ))}
            </select>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search invoice / vendor / GSTIN"
              className="border border-slate-300 rounded-lg px-3 py-2 flex-1 min-w-44"
            />
            <button type="button" onClick={() => exportRows(result.rows, `gst-recon-full-${periodFrom}-${periodTo}.csv`)} className="inline-flex items-center gap-1 border border-slate-300 rounded-lg px-3 py-2 font-medium hover:bg-slate-50 cursor-pointer">
              <Download className="w-3.5 h-3.5" /> Full CSV
            </button>
            <button
              type="button"
              onClick={() => exportRows(result.rows.filter((r) => effectiveStatus(r) !== 'matched'), `gst-recon-mismatches-${periodFrom}-${periodTo}.csv`)}
              className="inline-flex items-center gap-1 border border-slate-300 rounded-lg px-3 py-2 font-medium hover:bg-slate-50 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" /> Mismatches CSV
            </button>
            <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1 border border-slate-300 rounded-lg px-3 py-2 font-medium hover:bg-slate-50 cursor-pointer">
              <Printer className="w-3.5 h-3.5" /> Print / PDF
            </button>
            <button type="button" disabled={busy} onClick={() => void exportExcel('full')} className="inline-flex items-center gap-1 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white rounded-lg px-3 py-2 font-medium cursor-pointer">
              <FileSpreadsheet className="w-3.5 h-3.5" /> Full Excel
            </button>
            <button type="button" disabled={busy} onClick={() => void exportExcel('mismatches')} className="inline-flex items-center gap-1 border border-emerald-700 text-emerald-800 rounded-lg px-3 py-2 font-medium hover:bg-emerald-50 cursor-pointer disabled:opacity-50">
              <FileSpreadsheet className="w-3.5 h-3.5" /> Mismatches Excel
            </button>
            <button type="button" disabled={busy} onClick={() => void exportExcel('all_vendors')} className="inline-flex items-center gap-1 border border-emerald-700 text-emerald-800 rounded-lg px-3 py-2 font-medium hover:bg-emerald-50 cursor-pointer disabled:opacity-50">
              <FileSpreadsheet className="w-3.5 h-3.5" /> All Vendors ZIP
            </button>
            <span className="flex items-center gap-2 ml-auto">
              <input
                value={sessionName}
                onChange={(e) => setSessionName(e.target.value)}
                placeholder="Session name"
                className="border border-slate-300 rounded-lg px-3 py-2"
              />
              <button type="button" disabled={busy} onClick={() => void saveSession()} className="inline-flex items-center gap-1 bg-slate-900 text-white rounded-lg px-3 py-2 font-medium cursor-pointer disabled:opacity-50">
                <Save className="w-3.5 h-3.5" /> Save
              </button>
            </span>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-500 uppercase border-b">
                <tr>
                  <th className="px-3 py-3">Status</th>
                  <th className="px-3 py-3">Supplier</th>
                  <th className="px-3 py-3">Portal Doc</th>
                  <th className="px-3 py-3 text-right">Portal Taxable / Tax</th>
                  <th className="px-3 py-3">Book Doc</th>
                  <th className="px-3 py-3 text-right">Book Taxable / Tax</th>
                  <th className="px-3 py-3">IMS</th>
                  <th className="px-3 py-3">Reason</th>
                  <th className="px-3 py-3">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleRows.map((r) => {
                  const st = effectiveStatus(r);
                  return (
                    <tr key={r.id} className="hover:bg-slate-50 align-top">
                      <td className="px-3 py-2.5">
                        <span className={`px-2 py-0.5 rounded-full border font-medium whitespace-nowrap ${STATUS_CLASS[st]}`}>
                          {STATUS_LABEL[st]}
                        </span>
                        {r.age_months > 0 && (
                          <span className="ml-1 px-2 py-0.5 rounded-full bg-slate-800 text-white font-semibold whitespace-nowrap">
                            {r.age_months} mo old
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-slate-800">{r.portal?.supplier_name || r.books?.supplier_name || '—'}</div>
                        <div className="font-mono text-[11px] text-slate-400">{r.portal?.supplier_gstin || r.books?.supplier_gstin}</div>
                      </td>
                      <td className="px-3 py-2.5">
                        {r.portal ? (
                          <>
                            <div className="font-medium">{r.portal.invoice_no}</div>
                            <div className="text-slate-400">{r.portal.invoice_date} {r.portal.doc_type !== 'invoice' ? `· ${r.portal.doc_type.replace('_', ' ')}` : ''}</div>
                          </>
                        ) : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {r.portal ? `${formatINR(r.portal.taxable_value)} / ${formatINR(r.portal.total_tax)}` : '—'}
                      </td>
                      <td className="px-3 py-2.5">
                        {r.books ? (
                          <>
                            <div className="font-medium">{r.books.invoice_no}</div>
                            <div className="text-slate-400">{r.books.invoice_date}</div>
                          </>
                        ) : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {r.books ? `${formatINR(r.books.taxable_value)} / ${formatINR(r.books.total_tax)}` : '—'}
                      </td>
                      <td className="px-3 py-2.5">
                        {r.ims.action !== 'na' ? (
                          <span
                            title={r.ims.reason}
                            className={`px-2 py-0.5 rounded-full font-semibold capitalize ${
                              r.ims.action === 'accept'
                                ? 'bg-emerald-100 text-emerald-800'
                                : r.ims.action === 'reject'
                                  ? 'bg-rose-100 text-rose-800'
                                  : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {r.ims.action}
                          </span>
                        ) : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-slate-600 max-w-64">
                        {r.reason}
                        {r.match_score > 0 && r.status === 'suggested' && <span className="text-blue-600 font-semibold"> ({r.match_score}%)</span>}
                        {r.checks.length > 0 && (
                          <div className="text-rose-600 mt-0.5">{r.checks.join('; ')}</div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        {r.status === 'suggested' && manual[r.id] !== 'matched' && (
                          <button type="button" onClick={() => setManual({ ...manual, [r.id]: 'matched' })} className="text-emerald-700 font-semibold hover:underline cursor-pointer mr-2">
                            Accept match
                          </button>
                        )}
                        {manual[r.id] && (
                          <button
                            type="button"
                            onClick={() => {
                              const next = { ...manual };
                              delete next[r.id];
                              setManual(next);
                            }}
                            className="text-slate-500 font-semibold hover:underline cursor-pointer"
                          >
                            Undo
                          </button>
                        )}
                        {r.status === 'matched' && !manual[r.id] && (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 inline" />
                        )}
                      </td>
                    </tr>
                  );
                })}
                {visibleRows.length === 0 && (
                  <tr>
                    <td colSpan={9} className="px-4 py-8 text-center text-slate-400">
                      No documents match the current filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center gap-2">
              <span className="font-semibold text-slate-800 text-sm">
                Vendor-wise summary — send each vendor their own report
              </span>
              <span className="ml-auto flex gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setShowSmtp(!showSmtp)}
                  className="inline-flex items-center gap-1 border border-slate-300 rounded-lg px-3 py-2 font-medium hover:bg-slate-50 cursor-pointer"
                >
                  <Settings2 className="w-3.5 h-3.5" /> Email (SMTP) settings
                </button>
                <button
                  type="button"
                  disabled={emailBusy || vendorsWithEmail().length === 0}
                  onClick={() => void sendVendorReports(vendorsWithEmail())}
                  className="inline-flex items-center gap-1 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white rounded-lg px-3 py-2 font-medium cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" /> {emailBusy ? 'Sending…' : `Email all vendors with issues (${vendorsWithEmail().length})`}
                </button>
              </span>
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
                    <input value={smtp.host} onChange={(e) => setSmtp({ ...smtp, host: e.target.value })} placeholder="smtp.gmail.com" className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white" />
                  </label>
                  <label className="flex flex-col gap-1 text-slate-600">
                    Port
                    <input type="number" value={smtp.port} onChange={(e) => setSmtp({ ...smtp, port: Number(e.target.value) })} className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white" />
                  </label>
                  <label className="flex flex-col gap-1 text-slate-600">
                    Security
                    <select value={smtp.security} onChange={(e) => setSmtp({ ...smtp, security: e.target.value as SmtpForm['security'] })} className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white">
                      <option value="starttls">STARTTLS (587)</option>
                      <option value="tls">Implicit TLS (465)</option>
                      <option value="none">None (local relay)</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-slate-600">
                    Username
                    <input value={smtp.username} onChange={(e) => setSmtp({ ...smtp, username: e.target.value })} placeholder="you@gmail.com" className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white" />
                  </label>
                  <label className="flex flex-col gap-1 text-slate-600">
                    Password / App Password
                    <input
                      type="password"
                      value={smtp.password}
                      onChange={(e) => setSmtp({ ...smtp, password: e.target.value })}
                      placeholder={smtp.has_password ? 'Saved — leave blank to keep' : 'App password'}
                      className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-slate-600">
                    From name
                    <input value={smtp.from_name} onChange={(e) => setSmtp({ ...smtp, from_name: e.target.value })} placeholder="Your company" className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white" />
                  </label>
                  <label className="flex flex-col gap-1 text-slate-600">
                    From email
                    <input value={smtp.from_email} onChange={(e) => setSmtp({ ...smtp, from_email: e.target.value })} placeholder="you@gmail.com" className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white" />
                  </label>
                </div>
                <p className="text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  The password is stored only in VyparCraft's local database file on this computer (not encrypted).
                  Use a Gmail App Password or a dedicated mailbox password — never your main account password.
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
            {emailNotice && (
              <p className="mx-4 mt-3 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">{emailNotice}</p>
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
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-500 uppercase border-b">
                <tr>
                  <th className="px-3 py-2.5">Vendor</th>
                  <th className="px-3 py-2.5 text-right">Docs</th>
                  <th className="px-3 py-2.5 text-right">Matched</th>
                  <th className="px-3 py-2.5 text-right">Issues</th>
                  <th className="px-3 py-2.5 text-right">Portal Tax</th>
                  <th className="px-3 py-2.5 text-right">Book Tax</th>
                  <th className="px-3 py-2.5 text-right">Diff</th>
                  <th className="px-3 py-2.5">Vendor Email</th>
                  <th className="px-3 py-2.5">Report</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {result.vendors.map((v) => (
                  <tr key={v.supplier_gstin || v.supplier_name}>
                    <td className="px-3 py-2.5">
                      <div className="font-medium text-slate-800">{v.supplier_name || '—'}</div>
                      <div className="font-mono text-[11px] text-slate-400">{v.supplier_gstin}</div>
                    </td>
                    <td className="px-3 py-2.5 text-right">{v.docs}</td>
                    <td className="px-3 py-2.5 text-right text-emerald-700">{v.matched}</td>
                    <td className="px-3 py-2.5 text-right text-rose-700 font-semibold">{v.issues}</td>
                    <td className="px-3 py-2.5 text-right">{formatINR(v.portal_tax)}</td>
                    <td className="px-3 py-2.5 text-right">{formatINR(v.books_tax)}</td>
                    <td className="px-3 py-2.5 text-right font-medium">{formatINR(v.tax_diff)}</td>
                    <td className="px-3 py-2.5">
                      <input
                        type="email"
                        value={vendorEmails[v.supplier_gstin] || ''}
                        onChange={(e) => setVendorEmails({ ...vendorEmails, [v.supplier_gstin]: e.target.value })}
                        placeholder="vendor@example.com"
                        className="border border-slate-300 rounded-md px-2 py-1.5 w-48 bg-white"
                      />
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => exportRows(vendorRows(v.supplier_gstin), `gst-recon-${v.supplier_gstin || 'vendor'}.csv`)}
                        className="text-blue-600 font-semibold hover:underline cursor-pointer mr-3"
                      >
                        CSV
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void exportExcel('vendor', v.supplier_gstin)}
                        className="text-emerald-700 font-semibold hover:underline cursor-pointer mr-3 disabled:opacity-50"
                      >
                        Excel
                      </button>
                      <button
                        type="button"
                        disabled={emailBusy || !(vendorEmails[v.supplier_gstin] || '').includes('@')}
                        onClick={() =>
                          void sendVendorReports([
                            { supplier_gstin: v.supplier_gstin, email: (vendorEmails[v.supplier_gstin] || '').trim() },
                          ])
                        }
                        className="inline-flex items-center gap-1 text-rose-700 font-semibold hover:underline cursor-pointer mr-3 disabled:opacity-40"
                      >
                        <Send className="w-3.5 h-3.5" /> Send
                      </button>
                      <button
                        type="button"
                        onClick={() => emailVendor(v.supplier_gstin, v.supplier_name)}
                        className="inline-flex items-center gap-1 text-blue-600 font-semibold hover:underline cursor-pointer"
                        title="Open a draft in your mail app instead"
                      >
                        <Mail className="w-3.5 h-3.5" /> Draft
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {sessions.length > 0 && (
        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <h4 className="font-semibold text-slate-800 text-sm mb-2">Saved reconciliations</h4>
          <div className="space-y-1.5">
            {sessions.map((s) => (
              <div key={s.id} className="flex flex-wrap items-center gap-2 text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                <span className="font-medium text-slate-800">{s.name}</span>
                <span className="text-slate-500">
                  {s.period_from} → {s.period_to} · saved {s.updated_at}
                </span>
                <span className="ml-auto flex gap-3">
                  <button type="button" onClick={() => void loadSession(s.id)} className="text-blue-600 font-semibold hover:underline cursor-pointer">
                    Open
                  </button>
                  <button
                    type="button"
                    onClick={() => void api.deleteReconSession(s.id).then(refreshSessions)}
                    className="text-rose-600 font-semibold hover:underline cursor-pointer"
                  >
                    Delete
                  </button>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
