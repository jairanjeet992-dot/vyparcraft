import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  GitCompare,
  Printer,
  Save,
  SlidersHorizontal,
  Trash2,
  Unlink,
  Upload,
} from 'lucide-react';
import { api, csvCell, formatINR } from '../api';
import {
  RECON_FIELDS,
  computeItcAvailability,
  daysBetweenDates,
  detectPeriods,
  pendingPortalDocs,
  rowsToDocs,
  summarizeRecon,
  type ColumnMapping,
  type ReconDoc,
  type ReconField,
  type ReconMode,
  type ReconResult,
  type ReconRow,
  type ReconSource,
  type ReconStatus,
} from '../../server/gstRecon';
import { ReconDetailModal } from './gst-recon/ReconDetailModal';
import { VendorFollowUpPanel, type SmtpForm } from './gst-recon/VendorFollowUpPanel';
import {
  DEFAULT_SMART_OPTIONS,
  ITC_CLASS,
  ITC_LABEL,
  MODE_OPTIONS,
  STATUS_CLASS,
  STATUS_LABEL,
  buildSampleReconData,
  downloadBlob,
  downloadCsv,
  parseUploadedReconFile,
  quarterBounds,
  rememberMapping,
  type LoadedFile,
  type PeriodMode,
  type SessionMeta,
  type SmartMatchOptions,
} from './gst-recon/reconUtils';

const DRAFT_STORE_KEY = 'vyparcraft_recon_draft_v2';

export function GstReconView({
  companyId,
  companyName: defaultCompanyName = '',
  companyGstin: defaultCompanyGstin = '',
  period,
}: {
  companyId: number;
  companyName?: string;
  companyGstin?: string;
  period: string;
}) {
  const [companyName, setCompanyName] = useState(defaultCompanyName);
  const [companyGstin, setCompanyGstin] = useState(defaultCompanyGstin);
  const [mode, setMode] = useState<ReconMode>('2B_vs_PR');
  const [periodMode, setPeriodMode] = useState<PeriodMode>('month');
  const [periodFrom, setPeriodFrom] = useState(period);
  const [periodTo, setPeriodTo] = useState(period);
  const [fyStartYear, setFyStartYear] = useState(() => Number((period || '2026-12').slice(0, 4)));
  const [quarter, setQuarter] = useState<'Q1' | 'Q2' | 'Q3' | 'Q4'>('Q3');
  const [smartOpts, setSmartOpts] = useState<SmartMatchOptions>(DEFAULT_SMART_OPTIONS);
  const [showOptions, setShowOptions] = useState(false);

  const [portalFiles, setPortalFiles] = useState<LoadedFile[]>([]);
  const [gstr2AFiles, setGstr2AFiles] = useState<LoadedFile[]>([]);
  const [bookFiles, setBookFiles] = useState<LoadedFile[]>([]);
  const [useBooks, setUseBooks] = useState(true);

  const [result, setResult] = useState<ReconResult | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [vendorFilter, setVendorFilter] = useState<string>('ALL');
  const [itcFilter, setItcFilter] = useState<string>('ALL');
  const [docTypeFilter, setDocTypeFilter] = useState<string>('ALL');
  const [cfFilter, setCfFilter] = useState<'ALL' | 'resolved' | 'still_pending'>('ALL');
  const [imsFilter, setImsFilter] = useState<'ALL' | 'accept' | 'reject' | 'pending'>('ALL');
  const [sortBy, setSortBy] = useState<'default' | 'biggest_diff' | 'date_desc' | 'date_asc'>('default');
  const [search, setSearch] = useState('');
  const [selectedRowId, setSelectedRowId] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sessions, setSessions] = useState<SessionMeta[]>([]);
  const [sessionName, setSessionName] = useState('');
  const [sessionId, setSessionId] = useState<number | undefined>(undefined);
  const [carryFromId, setCarryFromId] = useState<string>('');
  const [mappingFileKey, setMappingFileKey] = useState<string>('');
  const [vendorEmails, setVendorEmails] = useState<Record<string, string>>({});
  const [smtp, setSmtp] = useState<SmtpForm>({
    host: '', port: 587, security: 'starttls', username: '', password: '', has_password: false, from_name: '', from_email: '',
  });
  const restoredDraft = useRef(false);

  useEffect(() => {
    if (defaultCompanyName && !companyName) setCompanyName(defaultCompanyName);
  }, [defaultCompanyName, companyName]);

  useEffect(() => {
    if (defaultCompanyGstin && !companyGstin) setCompanyGstin(defaultCompanyGstin);
  }, [defaultCompanyGstin, companyGstin]);

  const portalDocs = useMemo(() => portalFiles.flatMap((f) => f.docs), [portalFiles]);
  const gstr2ADocs = useMemo(() => gstr2AFiles.flatMap((f) => f.docs), [gstr2AFiles]);
  const bookDocs = useMemo(() => bookFiles.flatMap((f) => f.docs), [bookFiles]);

  const is2A2B = mode === '2A_vs_2B';
  const isThreeWay = mode === '2A_vs_2B_vs_PR';

  // Period mismatch warnings at upload time (still allows proceeding!)
  const periodWarnings = useMemo(() => {
    const pFrom = periodFrom.slice(0, 7);
    const pTo = periodTo.slice(0, 7);
    if (!pFrom || !pTo) return [];
    const checks: Array<{ label: string; docs: ReconDoc[] }> = [
      { label: isThreeWay ? 'GSTR-2B' : is2A2B ? 'GSTR-2B' : 'Portal', docs: portalDocs },
      ...(is2A2B || isThreeWay ? [{ label: 'GSTR-2A', docs: gstr2ADocs }] : []),
      ...(!is2A2B ? [{ label: 'Purchase Register', docs: bookDocs }] : []),
    ];
    const msgs: string[] = [];
    for (const c of checks) {
      if (c.docs.length === 0) continue;
      const found = detectPeriods(c.docs);
      const out = found.filter((p) => p < pFrom || p > pTo);
      if (out.length > 0) {
        msgs.push(`${c.label} file contains dates from ${out.join(', ')}, outside selected period (${pFrom} to ${pTo}). You can still proceed.`);
      }
    }
    return msgs;
  }, [portalDocs, gstr2ADocs, bookDocs, periodFrom, periodTo, is2A2B, isThreeWay]);

  const fileWarnings = useMemo(
    () => [...portalFiles, ...gstr2AFiles, ...bookFiles].flatMap((f) => f.warnings),
    [portalFiles, gstr2AFiles, bookFiles],
  );
  const warnings = [...fileWarnings, ...periodWarnings];

  const refreshSessions = useCallback(async () => {
    try {
      setSessions(await api.listReconSessions(companyId));
    } catch {
      // optional
    }
  }, [companyId]);

  useEffect(() => {
    void refreshSessions();
  }, [refreshSessions]);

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
        mode?: ReconMode;
        periodFrom?: string;
        periodTo?: string;
        smartOpts?: SmartMatchOptions;
      };
      if (draft.result) setResult(draft.result);
      if (draft.mode) setMode(draft.mode);
      if (draft.periodFrom) setPeriodFrom(draft.periodFrom);
      if (draft.periodTo) setPeriodTo(draft.periodTo);
      if (draft.smartOpts) setSmartOpts({ ...DEFAULT_SMART_OPTIONS, ...draft.smartOpts });
    } catch {
      // ignore corrupt draft
    }
  }, []);

  useEffect(() => {
    if (!result) return;
    try {
      localStorage.setItem(DRAFT_STORE_KEY, JSON.stringify({ result, mode, periodFrom, periodTo, smartOpts }));
    } catch {
      // ignore quota errors
    }
  }, [result, mode, periodFrom, periodTo, smartOpts]);

  const applyPeriodMode = (nextMode: PeriodMode) => {
    setPeriodMode(nextMode);
    if (nextMode === 'month') {
      const ym = periodFrom.slice(0, 7) || period;
      setPeriodFrom(ym);
      setPeriodTo(ym);
    } else if (nextMode === 'quarter') {
      const b = quarterBounds(fyStartYear, quarter);
      setPeriodFrom(b.from);
      setPeriodTo(b.to);
    } else {
      const ym = periodFrom.slice(0, 7) || period;
      setPeriodFrom(`${ym}-01`);
      setPeriodTo(`${ym}-28`);
    }
  };

  const handleFiles = async (files: FileList | null, target: 'portal' | 'gstr2a' | 'books') => {
    if (!files || files.length === 0) return;
    setBusy(true);
    setError('');
    try {
      const src: ReconSource = target === 'gstr2a' ? 'gstr2a' : target === 'books' ? 'books' : 'gstr2b';
      const loaded: LoadedFile[] = [];
      for (const file of Array.from(files)) {
        loaded.push(await parseUploadedReconFile(file, src));
      }
      if (target === 'portal') setPortalFiles((prev) => [...prev, ...loaded]);
      else if (target === 'gstr2a') setGstr2AFiles((prev) => [...prev, ...loaded]);
      else setBookFiles((prev) => [...prev, ...loaded]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read file');
    } finally {
      setBusy(false);
    }
  };

  const updateMapping = (target: 'portal' | 'gstr2a' | 'books', fileIdx: number, field: ReconField, col: string) => {
    const apply = (list: LoadedFile[]) =>
      list.map((f, i) => {
        if (i !== fileIdx) return f;
        const mapping: ColumnMapping = { ...f.mapping };
        if (col === '') delete mapping[field];
        else mapping[field] = Number(col);
        rememberMapping(f.headers, mapping);
        return { ...f, mapping, docs: rowsToDocs(f.rows, f.header_index, mapping, f.source, f.name) };
      });
    if (target === 'portal') setPortalFiles(apply);
    else if (target === 'gstr2a') setGstr2AFiles(apply);
    else setBookFiles(apply);
  };

  // Recompute summary & vendor totals cleanly whenever rows change due to manual review actions
  const updateRows = (nextRows: ReconRow[]) => {
    setResult((prev) => {
      if (!prev) return prev;
      const { summary, vendors } = summarizeRecon(nextRows, prev.summary.total_portal, prev.summary.total_books);
      return { ...prev, rows: nextRows, summary, vendors };
    });
  };

  const acceptSuggestion = (rowId: string) => {
    if (!result) return;
    const nextRows = result.rows.map((r) => {
      if (r.id !== rowId) return r;
      const next: ReconRow = {
        ...r,
        status: 'matched',
        match_type: 'manual',
        match_score: 100,
        reason: 'Suggested match accepted by user',
        ims: r.portal ? { action: 'accept', reason: 'Confirmed by user' } : r.ims,
        carry_forward_status: r.is_carry_forward ? 'resolved' : undefined,
      };
      next.itc_availability = computeItcAvailability(next);
      return next;
    });
    updateRows(nextRows);
  };

  const splitRowIntoUnmatched = (rowId: string, reasonTag: string) => {
    if (!result) return;
    const nextRows: ReconRow[] = [];
    for (const r of result.rows) {
      if (r.id !== rowId) {
        nextRows.push(r);
        continue;
      }
      if (r.portal && r.books) {
        const pRow: ReconRow = {
          ...r,
          id: `${r.id}-p-${Date.now()}`,
          status: 'missing_in_books',
          books: null,
          match_type: 'none',
          match_score: 0,
          reason: `${reasonTag} — moved to Missing in PR`,
          taxable_diff: r.portal.taxable_value,
          tax_diff: r.portal.total_tax,
          date_diff_days: 0,
          tax_head_diff: false,
          ims: { action: 'pending', reason: reasonTag },
          carry_forward_status: r.is_carry_forward ? 'still_pending' : undefined,
        };
        pRow.itc_availability = computeItcAvailability(pRow);

        const bRow: ReconRow = {
          ...r,
          id: `${r.id}-b-${Date.now()}`,
          status: 'missing_in_portal',
          portal: null,
          gstr2a: null,
          gstr2b: null,
          match_type: 'none',
          match_score: 0,
          reason: `${reasonTag} — moved to Missing in 2A/2B`,
          taxable_diff: -r.books.taxable_value,
          tax_diff: -r.books.total_tax,
          date_diff_days: 0,
          tax_head_diff: false,
          is_carry_forward: false,
          carry_forward_status: undefined,
          ims: { action: 'na', reason: 'Not on portal' },
        };
        bRow.itc_availability = computeItcAvailability(bRow);
        nextRows.push(pRow, bRow);
      } else {
        nextRows.push(r);
      }
    }
    updateRows(nextRows);
  };

  const manualLinkRows = (portalRowId: string, bookRowId: string) => {
    if (!result) return;
    const pRow = result.rows.find((r) => r.id === portalRowId);
    const bRow = result.rows.find((r) => r.id === bookRowId);
    if (!pRow?.portal || !bRow?.books) return;
    const p = pRow.portal;
    const b = bRow.books;
    const merged: ReconRow = {
      ...pRow,
      id: `manual-${Date.now()}`,
      status: 'matched',
      portal: p,
      books: b,
      match_type: 'manual',
      match_score: 100,
      reason: 'Manually matched by user',
      taxable_diff: Math.round((p.taxable_value - b.taxable_value) * 100) / 100,
      tax_diff: Math.round((p.total_tax - b.total_tax) * 100) / 100,
      date_diff_days: daysBetweenDates(p.invoice_date, b.invoice_date),
      tax_head_diff: false,
      ims: { action: 'accept', reason: 'Manually matched by user' },
      carry_forward_status: pRow.is_carry_forward ? 'resolved' : undefined,
    };
    merged.itc_availability = computeItcAvailability(merged);
    const nextRows = [merged, ...result.rows.filter((r) => r.id !== portalRowId && r.id !== bookRowId)];
    updateRows(nextRows);
  };

  const runRecon = async () => {
    setBusy(true);
    setError('');
    try {
      let carryForward: ReconDoc[] = [];
      let carryForwardFrom = '';
      if (carryFromId) {
        const prev = await api.getReconSession(Number(carryFromId), companyId);
        carryForwardFrom = prev.name;
        const prevResult = (prev.payload as { result?: ReconResult }).result;
        if (prevResult) carryForward = pendingPortalDocs(prevResult);
      }
      const res = await api.runGstRecon({
        company_id: companyId,
        company_gstin: companyGstin,
        mode,
        period_from: periodFrom,
        period_to: periodTo,
        portal_docs: is2A2B || isThreeWay ? undefined : portalDocs,
        gstr2a_docs: is2A2B || isThreeWay ? gstr2ADocs : undefined,
        gstr2b_docs: is2A2B || isThreeWay ? portalDocs : undefined,
        book_docs: is2A2B ? undefined : bookDocs,
        use_vyparcraft_books: is2A2B ? false : useBooks,
        carry_forward: carryForward,
        carry_forward_from: carryForwardFrom,
        ...smartOpts,
      });
      setResult(res);
      setStatusFilter('ALL');
      setVendorFilter('ALL');
      setItcFilter('ALL');
      setDocTypeFilter('ALL');
      setCfFilter('ALL');
      setImsFilter('ALL');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Reconciliation failed');
    } finally {
      setBusy(false);
    }
  };

  const loadSample = () => {
    const sample = buildSampleReconData(periodFrom.slice(0, 7) || period, companyGstin || '29AAAPL1234C1Z5');
    setPortalFiles([sample.portal2B]);
    setGstr2AFiles([sample.portal2A]);
    setBookFiles([sample.books]);
    setUseBooks(false);
    if (!companyGstin) setCompanyGstin('29AAAPL1234C1Z5');
  };

  const visibleRows = useMemo(() => {
    if (!result) return [];
    const filtered = result.rows.filter((r) => {
      const doc = r.portal ?? r.books ?? r.gstr2a ?? r.gstr2b;
      if (statusFilter === 'CREDIT_DEBIT_NOTES') {
        if (!doc || doc.doc_type === 'invoice') return false;
      } else if (statusFilter !== 'ALL' && r.status !== statusFilter) {
        return false;
      }
      if (vendorFilter !== 'ALL' && (doc?.supplier_gstin || '') !== vendorFilter) return false;
      if (itcFilter !== 'ALL' && r.itc_availability !== itcFilter) return false;
      if (docTypeFilter !== 'ALL' && (doc?.doc_type || 'invoice') !== docTypeFilter) return false;
      if (cfFilter !== 'ALL' && r.carry_forward_status !== cfFilter) return false;
      if (imsFilter !== 'ALL' && r.ims.action !== imsFilter) return false;
      if (search.trim()) {
        const hay = `${doc?.invoice_no} ${doc?.supplier_name} ${doc?.supplier_gstin} ${r.books?.invoice_no ?? ''} ${r.gstr2a?.invoice_no ?? ''} ${r.reason}`.toLowerCase();
        if (!hay.includes(search.toLowerCase())) return false;
      }
      return true;
    });
    if (sortBy === 'biggest_diff') {
      return [...filtered].sort((a, b) => Math.abs(b.tax_diff) + Math.abs(b.taxable_diff) - (Math.abs(a.tax_diff) + Math.abs(a.taxable_diff)));
    }
    if (sortBy === 'date_desc' || sortBy === 'date_asc') {
      return [...filtered].sort((a, b) => {
        const da = (a.portal ?? a.books ?? a.gstr2a ?? a.gstr2b)?.invoice_date || '';
        const db = (b.portal ?? b.books ?? b.gstr2a ?? b.gstr2b)?.invoice_date || '';
        return sortBy === 'date_desc' ? db.localeCompare(da) : da.localeCompare(db);
      });
    }
    return filtered;
  }, [result, statusFilter, vendorFilter, itcFilter, docTypeFilter, cfFilter, imsFilter, search, sortBy]);

  const exportRowsCsv = (rows: ReconRow[], filename: string) => {
    const header = [
      'Status', 'Supplier', 'Supplier GSTIN', 'Doc Type', 'Portal Invoice', 'Portal Date', 'Portal Taxable', 'Portal Tax',
      'Book Invoice', 'Book Date', 'Book Taxable', 'Book Tax', 'Tax Diff', 'Date Diff (days)', 'ITC Availability',
      'Match', 'Score', 'IMS Action (File)', 'IMS Suggestion', 'Carry Forward', 'Age (months)', 'Reason', 'Checks',
    ].map(csvCell);
    const body = rows.map((r) => {
      const p = r.portal ?? r.gstr2b ?? r.gstr2a;
      const b = r.books;
      return [
        STATUS_LABEL[r.status], p?.supplier_name || b?.supplier_name || '', p?.supplier_gstin || b?.supplier_gstin || '',
        (p?.doc_type || b?.doc_type || 'invoice').replace('_', ' '),
        p?.invoice_no ?? '', p?.invoice_date ?? '', p?.taxable_value ?? '', p?.total_tax ?? '',
        b?.invoice_no ?? '', b?.invoice_date ?? '', b?.taxable_value ?? '', b?.total_tax ?? '',
        r.tax_diff, r.date_diff_days, ITC_LABEL[r.itc_availability],
        r.match_type, r.match_score, p?.ims_action_in_file ?? '', r.ims.action,
        r.is_carry_forward ? (r.carry_forward_status === 'resolved' ? 'Resolved' : 'Pending') : '',
        r.age_months, r.reason, r.checks.join('; '),
      ].map(csvCell);
    });
    downloadCsv(filename, [header, ...body]);
  };

  const exportExcel = async (kind: 'full' | 'mismatches' | 'vendor' | 'all_vendors', vendorGstin?: string) => {
    if (!result) return;
    setBusy(true);
    setError('');
    try {
      const { blob, filename } = await api.exportReconExcel({
        company_id: companyId,
        company_name: companyName,
        company_gstin: companyGstin,
        kind,
        vendor_gstin: vendorGstin,
        result,
        period_from: periodFrom,
        period_to: periodTo,
        source_type: MODE_OPTIONS.find((m) => m.id === mode)?.label,
      });
      downloadBlob(filename, blob);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Excel export failed');
    } finally {
      setBusy(false);
    }
  };

  const saveSession = async () => {
    if (!result) return;
    const name = sessionName.trim() || `${MODE_OPTIONS.find((m) => m.id === mode)?.label} (${periodFrom} to ${periodTo})`;
    setBusy(true);
    try {
      const saved = await api.saveReconSession({
        id: sessionId,
        company_id: companyId,
        name,
        period_from: periodFrom,
        period_to: periodTo,
        payload: { result, mode, companyName, companyGstin, smartOpts, useBooks, periodMode },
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
      const s = await api.getReconSession(id, companyId);
      const p = s.payload as {
        result?: ReconResult;
        mode?: ReconMode;
        companyName?: string;
        companyGstin?: string;
        smartOpts?: SmartMatchOptions;
        periodMode?: PeriodMode;
      };
      if (p.result) setResult(p.result);
      if (p.mode) setMode(p.mode);
      if (p.companyName) setCompanyName(p.companyName);
      if (p.companyGstin !== undefined) setCompanyGstin(p.companyGstin);
      if (p.smartOpts) setSmartOpts({ ...DEFAULT_SMART_OPTIONS, ...p.smartOpts });
      if (p.periodMode) setPeriodMode(p.periodMode);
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

  const fileList = (files: LoadedFile[], target: 'portal' | 'gstr2a' | 'books') => (
    <div className="space-y-1.5">
      {files.map((f, i) => {
        const key = `${target}-${i}`;
        const mappedCount = Object.keys(f.mapping).length;
        return (
          <div key={`${f.name}-${i}`} className="flex flex-wrap items-center gap-2 text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
            <span className="font-medium text-slate-800">{f.name}</span>
            <span className="text-slate-500">{f.docs.length} docs</span>
            {f.headers.length > 0 && (
              <button
                type="button"
                className="text-blue-600 font-semibold hover:underline cursor-pointer"
                onClick={() => setMappingFileKey(mappingFileKey === key ? '' : key)}
              >
                Map columns ({mappedCount} detected)
              </button>
            )}
            <button
              type="button"
              aria-label={`Remove ${f.name}`}
              className="ml-auto text-rose-600 hover:text-rose-800 cursor-pointer"
              onClick={() =>
                target === 'portal'
                  ? setPortalFiles(portalFiles.filter((_, j) => j !== i))
                  : target === 'gstr2a'
                    ? setGstr2AFiles(gstr2AFiles.filter((_, j) => j !== i))
                    : setBookFiles(bookFiles.filter((_, j) => j !== i))
              }
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
            {mappingFileKey === key && (
              <div className="w-full grid grid-cols-2 md:grid-cols-4 gap-2 pt-2 border-t border-slate-200 mt-1">
                {RECON_FIELDS.map(({ field, label }) => (
                  <label key={field} className="flex flex-col gap-1 text-[11px] text-slate-600">
                    {label}
                    <select
                      value={f.mapping[field] ?? ''}
                      onChange={(e) => updateMapping(target, i, field, e.target.value)}
                      className="border border-slate-300 rounded-md px-2 py-1 bg-white text-xs"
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
                  Changes apply immediately and are remembered for future uploads with the same columns.
                </p>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );

  const summary = result?.summary;
  const selectedRow = selectedRowId ? result?.rows.find((r) => r.id === selectedRowId) ?? null : null;
  const canRun = is2A2B
    ? gstr2ADocs.length > 0 || portalDocs.length > 0
    : isThreeWay
      ? gstr2ADocs.length > 0 || portalDocs.length > 0
      : portalDocs.length > 0;

  return (
    <div className="space-y-4">
      {/* 1. Create / Configure Reconciliation */}
      <div className="no-print bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="font-bold text-slate-900 text-base">GST Reconciliation</h3>
            <p className="text-xs text-slate-500">
              Compare GSTR-2A / 2B / IMS with your Purchase Register (including Tally exports) to protect Input Tax Credit. 100% offline.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5 text-xs">
            {MODE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                title={opt.desc}
                onClick={() => setMode(opt.id)}
                className={`px-3 py-1.5 rounded-md font-semibold cursor-pointer transition-colors ${
                  mode === opt.id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Company, GSTIN & Period */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
          <label className="flex flex-col gap-1 text-slate-600">
            Company name
            <input value={companyName} onChange={(e) => setCompanyName(e.target.value)} placeholder="Your business name" className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white" />
          </label>
          <label className="flex flex-col gap-1 text-slate-600">
            GSTIN (optional)
            <input value={companyGstin} onChange={(e) => setCompanyGstin(e.target.value.toUpperCase())} placeholder="29AAAPL1234C1Z5" className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white font-mono" />
          </label>
          <label className="flex flex-col gap-1 text-slate-600">
            Period type
            <select value={periodMode} onChange={(e) => applyPeriodMode(e.target.value as PeriodMode)} className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white">
              <option value="month">Month</option>
              <option value="quarter">Quarter</option>
              <option value="custom">Custom date range</option>
            </select>
          </label>
          {periodMode === 'month' && (
            <label className="flex flex-col gap-1 text-slate-600 lg:col-span-2">
              Month
              <input
                type="month"
                value={periodFrom.slice(0, 7)}
                onChange={(e) => {
                  setPeriodFrom(e.target.value);
                  setPeriodTo(e.target.value);
                }}
                className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white"
              />
            </label>
          )}
          {periodMode === 'quarter' && (
            <>
              <label className="flex flex-col gap-1 text-slate-600">
                Financial Year
                <select
                  value={fyStartYear}
                  onChange={(e) => {
                    const y = Number(e.target.value);
                    setFyStartYear(y);
                    const b = quarterBounds(y, quarter);
                    setPeriodFrom(b.from);
                    setPeriodTo(b.to);
                  }}
                  className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white"
                >
                  {[2024, 2025, 2026, 2027].map((y) => (
                    <option key={y} value={y}>FY {y}-{String(y + 1).slice(-2)}</option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-slate-600">
                Quarter
                <select
                  value={quarter}
                  onChange={(e) => {
                    const q = e.target.value as 'Q1' | 'Q2' | 'Q3' | 'Q4';
                    setQuarter(q);
                    const b = quarterBounds(fyStartYear, q);
                    setPeriodFrom(b.from);
                    setPeriodTo(b.to);
                  }}
                  className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white"
                >
                  <option value="Q1">Q1 (Apr–Jun)</option>
                  <option value="Q2">Q2 (Jul–Sep)</option>
                  <option value="Q3">Q3 (Oct–Dec)</option>
                  <option value="Q4">Q4 (Jan–Mar)</option>
                </select>
              </label>
            </>
          )}
          {periodMode === 'custom' && (
            <>
              <label className="flex flex-col gap-1 text-slate-600">
                From date
                <input type="date" value={periodFrom.length === 7 ? `${periodFrom}-01` : periodFrom} onChange={(e) => setPeriodFrom(e.target.value)} className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white" />
              </label>
              <label className="flex flex-col gap-1 text-slate-600">
                To date
                <input type="date" value={periodTo.length === 7 ? `${periodTo}-28` : periodTo} onChange={(e) => setPeriodTo(e.target.value)} className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white" />
              </label>
            </>
          )}
        </div>

        {/* 2. Upload Zones */}
        <div className={`grid grid-cols-1 gap-4 ${isThreeWay ? 'md:grid-cols-3' : 'md:grid-cols-2'}`}>
          {(is2A2B || isThreeWay) && (
            <div className="space-y-2">
              <label className="flex items-center justify-center gap-2 border-2 border-dashed border-slate-300 hover:border-blue-400 rounded-xl px-4 py-5 cursor-pointer text-xs font-medium text-slate-700 text-center">
                <Upload className="w-4 h-4 text-blue-600 shrink-0" />
                GSTR-2A (JSON / Excel / CSV)
                <input type="file" multiple accept=".json,.csv,.tsv,.txt,.xlsx,.xls" className="hidden" onChange={(e) => { void handleFiles(e.target.files, 'gstr2a'); e.target.value = ''; }} />
              </label>
              {fileList(gstr2AFiles, 'gstr2a')}
            </div>
          )}

          <div className="space-y-2">
            <label className="flex items-center justify-center gap-2 border-2 border-dashed border-slate-300 hover:border-rose-400 rounded-xl px-4 py-5 cursor-pointer text-xs font-medium text-slate-700 text-center">
              <Upload className="w-4 h-4 text-rose-600 shrink-0" />
              {is2A2B || isThreeWay ? 'GSTR-2B (JSON / Excel / CSV)' : `Portal ${mode === '2A_vs_PR' ? 'GSTR-2A' : mode === 'IMS_vs_PR' ? 'IMS' : 'GSTR-2B'} (JSON / Excel / CSV)`}
              <input type="file" multiple accept=".json,.csv,.tsv,.txt,.xlsx,.xls" className="hidden" onChange={(e) => { void handleFiles(e.target.files, 'portal'); e.target.value = ''; }} />
            </label>
            {fileList(portalFiles, 'portal')}
          </div>

          {!is2A2B && (
            <div className="space-y-2">
              <label className="flex items-center justify-center gap-2 border-2 border-dashed border-slate-300 hover:border-emerald-400 rounded-xl px-4 py-5 cursor-pointer text-xs font-medium text-slate-700 text-center">
                <Upload className="w-4 h-4 text-emerald-600 shrink-0" />
                Purchase Register (Excel / CSV / Tally)
                <input type="file" multiple accept=".json,.csv,.tsv,.txt,.xlsx,.xls" className="hidden" onChange={(e) => { void handleFiles(e.target.files, 'books'); e.target.value = ''; }} />
              </label>
              {fileList(bookFiles, 'books')}
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input type="checkbox" checked={useBooks} onChange={(e) => setUseBooks(e.target.checked)} />
                Also include VyparCraft purchases for this period
              </label>
            </div>
          )}
        </div>

        {/* 3. Smart Matching Options + Actions */}
        <div className="flex flex-wrap items-end gap-3 text-xs pt-1 border-t border-slate-100">
          <label className="flex flex-col gap-1 text-slate-600">
            Carry forward pending from
            <select value={carryFromId} onChange={(e) => setCarryFromId(e.target.value)} className="border border-slate-300 rounded-lg px-2.5 py-2 bg-white min-w-44">
              <option value="">— none —</option>
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={() => setShowOptions(!showOptions)}
            className="inline-flex items-center gap-1.5 border border-slate-300 rounded-lg px-3 py-2 font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" /> Smart matching rules
          </button>
          <button
            type="button"
            disabled={busy || !canRun}
            onClick={() => void runRecon()}
            className="inline-flex items-center gap-1.5 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-semibold cursor-pointer"
          >
            <GitCompare className="w-4 h-4" /> {busy ? 'Matching…' : 'Run Reconciliation'}
          </button>
          <button type="button" onClick={loadSample} className="text-blue-600 font-semibold hover:underline cursor-pointer py-2">
            Load sample data
          </button>
        </div>

        {showOptions && (
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
            <label className="flex items-center justify-between gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2">
              <span className="flex items-center gap-2 text-slate-700">
                <input type="checkbox" checked={smartOpts.ignore_amount_diff} onChange={(e) => setSmartOpts({ ...smartOpts, ignore_amount_diff: e.target.checked })} />
                Ignore amount diff up to (₹)
              </span>
              <input
                type="number"
                min={0}
                value={smartOpts.tolerance}
                disabled={!smartOpts.ignore_amount_diff}
                onChange={(e) => setSmartOpts({ ...smartOpts, tolerance: Math.max(0, Number(e.target.value) || 0) })}
                className="w-16 border border-slate-300 rounded px-2 py-1 text-right disabled:opacity-50"
              />
            </label>
            <label className="flex items-center justify-between gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2">
              <span className="flex items-center gap-2 text-slate-700">
                <input type="checkbox" checked={smartOpts.ignore_date_diff} onChange={(e) => setSmartOpts({ ...smartOpts, ignore_date_diff: e.target.checked })} />
                Ignore date diff up to (days)
              </span>
              <input
                type="number"
                min={0}
                value={smartOpts.date_tolerance_days}
                disabled={!smartOpts.ignore_date_diff}
                onChange={(e) => setSmartOpts({ ...smartOpts, date_tolerance_days: Math.max(0, Number(e.target.value) || 0) })}
                className="w-16 border border-slate-300 rounded px-2 py-1 text-right disabled:opacity-50"
              />
            </label>
            <label className="flex items-center gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2 text-slate-700">
              <input type="checkbox" checked={smartOpts.clean_invoice_no} onChange={(e) => setSmartOpts({ ...smartOpts, clean_invoice_no: e.target.checked })} />
              Clean invoice nos. (ignore /, -, 00)
            </label>
            <label className="flex items-center gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2 text-slate-700">
              <input type="checkbox" checked={smartOpts.strip_fy_suffix} disabled={!smartOpts.clean_invoice_no} onChange={(e) => setSmartOpts({ ...smartOpts, strip_fy_suffix: e.target.checked })} />
              Ignore FY suffix (/2026-27, -2627)
            </label>
            <label className="flex items-center gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2 text-slate-700">
              <input type="checkbox" checked={smartOpts.pan_level_match} onChange={(e) => setSmartOpts({ ...smartOpts, pan_level_match: e.target.checked })} />
              PAN-level match (same PAN GSTINs)
            </label>
            <label className="flex items-center gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2 text-slate-700">
              <input type="checkbox" checked={smartOpts.suggest_matches} onChange={(e) => setSmartOpts({ ...smartOpts, suggest_matches: e.target.checked })} />
              Suggest close matches (you confirm)
            </label>
          </div>
        )}

        {warnings.length > 0 && (
          <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 space-y-0.5">
            {warnings.map((w, i) => (
              <p key={i} className="flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" /> {w}
              </p>
            ))}
          </div>
        )}
        {error && <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">{error}</p>}
      </div>

      {/* 4. Dashboard KPIs + Clickable Category Cards */}
      {summary && result && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-slate-500 font-medium">Match Percentage</p>
              <p className="text-2xl font-bold text-emerald-700 mt-0.5">{summary.match_pct.toFixed(1)}%</p>
              <p className="text-[11px] text-slate-400 mt-0.5">{summary.matched + summary.minor_diff} of {result.rows.length} clean</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-slate-500 font-medium">Total ITC (Portal)</p>
              <p className="text-2xl font-bold text-slate-900 mt-0.5">{formatINR(summary.total_itc)}</p>
              <p className="text-[11px] text-slate-400 mt-0.5">Matched: {formatINR(summary.matched_tax)}</p>
            </div>
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
              <p className="text-amber-800 font-medium">ITC at Risk (Hold / Review)</p>
              <p className="text-2xl font-bold text-amber-900 mt-0.5">{formatINR(summary.at_risk_tax)}</p>
              <p className="text-[11px] text-amber-700 mt-0.5">Mismatches &amp; missing items</p>
            </div>
            <div className="bg-rose-50 border border-rose-200 rounded-xl p-4">
              <p className="text-rose-800 font-medium">ITC Not to Claim</p>
              <p className="text-2xl font-bold text-rose-900 mt-0.5">{formatINR(summary.not_to_claim_tax)}</p>
              <p className="text-[11px] text-rose-700 mt-0.5">Duplicates / wrong GSTIN</p>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-11 gap-2 text-[11px]">
            {[
              { key: 'ALL', label: 'All rows', value: result.rows.length, cls: 'bg-slate-100 text-slate-800' },
              { key: 'matched', label: 'Matched', value: summary.matched, cls: 'bg-emerald-50 text-emerald-800' },
              { key: 'minor_diff', label: 'Minor diff', value: summary.minor_diff, cls: 'bg-teal-50 text-teal-800' },
              { key: 'amount_mismatch', label: 'Amount diff', value: summary.amount_mismatch, cls: 'bg-amber-50 text-amber-800' },
              { key: 'date_mismatch', label: 'Date diff', value: summary.date_mismatch, cls: 'bg-sky-50 text-sky-800' },
              { key: 'tax_head_mismatch', label: 'Tax-head diff', value: summary.tax_head_mismatch, cls: 'bg-indigo-50 text-indigo-800' },
              { key: 'missing_in_portal', label: 'Missing in 2A/2B', value: summary.missing_in_portal, cls: 'bg-orange-50 text-orange-800' },
              { key: 'missing_in_books', label: 'Missing in PR', value: summary.missing_in_books, cls: 'bg-rose-50 text-rose-800' },
              { key: 'only_in_one_source', label: 'Only in 1 source', value: summary.only_in_one_source, cls: 'bg-fuchsia-50 text-fuchsia-800' },
              { key: 'suggested', label: 'Suggested', value: summary.suggested, cls: 'bg-blue-50 text-blue-800' },
              { key: 'duplicate', label: 'Duplicates', value: summary.duplicate, cls: 'bg-purple-50 text-purple-800' },
              { key: 'CREDIT_DEBIT_NOTES', label: 'CN / DN', value: summary.credit_debit_notes, cls: 'bg-slate-200 text-slate-900' },
            ].map((c) => {
              const active = statusFilter === c.key;
              return (
                <button
                  key={c.key}
                  type="button"
                  onClick={() => setStatusFilter(active && c.key !== 'ALL' ? 'ALL' : c.key)}
                  className={`${c.cls} p-2.5 rounded-lg text-left cursor-pointer transition-all border ${
                    active ? 'border-slate-900 ring-2 ring-slate-900/20' : 'border-transparent hover:border-slate-300'
                  }`}
                >
                  <p className="opacity-75 truncate">{c.label}</p>
                  <p className="text-base font-bold mt-0.5">{c.value}</p>
                </button>
              );
            })}
          </div>

          {summary.cf_total > 0 && (
            <div className="bg-slate-900 text-white rounded-xl px-4 py-2.5 flex flex-wrap items-center gap-3 text-xs">
              <span className="font-semibold">Carry-forward tracker:</span>
              <button type="button" onClick={() => setCfFilter(cfFilter === 'resolved' ? 'ALL' : 'resolved')} className="px-2.5 py-1 rounded-full bg-emerald-600/90 hover:bg-emerald-600 cursor-pointer font-semibold">
                Resolved this month: {summary.cf_resolved}
              </button>
              <button type="button" onClick={() => setCfFilter(cfFilter === 'still_pending' ? 'ALL' : 'still_pending')} className="px-2.5 py-1 rounded-full bg-amber-500/90 hover:bg-amber-500 text-slate-950 cursor-pointer font-semibold">
                Still pending: {summary.cf_pending}
              </button>
              {cfFilter !== 'ALL' && (
                <button type="button" onClick={() => setCfFilter('ALL')} className="underline text-slate-300 cursor-pointer ml-auto">
                  Clear tracker filter
                </button>
              )}
            </div>
          )}

          {(mode === 'IMS_vs_PR' || result.rows.some((r) => Boolean(r.portal?.ims_action_in_file))) && (
            <div className="bg-blue-50 border border-blue-200 rounded-xl px-4 py-2.5 flex flex-wrap items-center gap-2.5 text-xs">
              <span className="font-semibold text-blue-900">IMS Suggested Actions:</span>
              <button
                type="button"
                onClick={() => setImsFilter(imsFilter === 'accept' ? 'ALL' : 'accept')}
                className={`px-2.5 py-1 rounded-full font-semibold cursor-pointer border ${
                  imsFilter === 'accept'
                    ? 'bg-emerald-700 text-white border-emerald-700'
                    : 'bg-emerald-100 text-emerald-800 border-emerald-200 hover:bg-emerald-200'
                }`}
              >
                Accept: {summary.ims_accept ?? 0}
              </button>
              <button
                type="button"
                onClick={() => setImsFilter(imsFilter === 'reject' ? 'ALL' : 'reject')}
                className={`px-2.5 py-1 rounded-full font-semibold cursor-pointer border ${
                  imsFilter === 'reject'
                    ? 'bg-rose-700 text-white border-rose-700'
                    : 'bg-rose-100 text-rose-800 border-rose-200 hover:bg-rose-200'
                }`}
              >
                Reject: {summary.ims_reject ?? 0}
              </button>
              <button
                type="button"
                onClick={() => setImsFilter(imsFilter === 'pending' ? 'ALL' : 'pending')}
                className={`px-2.5 py-1 rounded-full font-semibold cursor-pointer border ${
                  imsFilter === 'pending'
                    ? 'bg-amber-600 text-white border-amber-600'
                    : 'bg-amber-100 text-amber-800 border-amber-200 hover:bg-amber-200'
                }`}
              >
                Keep pending: {summary.ims_pending ?? 0}
              </button>
              <span className="text-[11px] text-blue-800 ml-auto">
                Suggestion only — nothing is changed automatically on the GST portal.
              </span>
            </div>
          )}

          {/* 5. Review Filters, Exports & Save */}
          <div className="no-print bg-white rounded-xl border border-slate-200 p-4 flex flex-wrap items-center gap-2 text-xs">
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white">
              <option value="ALL">All categories</option>
              {(Object.keys(STATUS_LABEL) as ReconStatus[]).map((s) => (
                <option key={s} value={s}>{STATUS_LABEL[s]}</option>
              ))}
              <option value="CREDIT_DEBIT_NOTES">Credit / Debit Notes</option>
            </select>
            <select value={vendorFilter} onChange={(e) => setVendorFilter(e.target.value)} className="border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white max-w-48">
              <option value="ALL">All vendors</option>
              {result.vendors.map((v) => (
                <option key={v.supplier_gstin || v.supplier_name} value={v.supplier_gstin}>
                  {v.supplier_name || v.supplier_gstin} ({v.issues})
                </option>
              ))}
            </select>
            <select value={itcFilter} onChange={(e) => setItcFilter(e.target.value)} className="border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white">
              <option value="ALL">All ITC status</option>
              <option value="claimable">Claimable</option>
              <option value="hold">On hold / Review</option>
              <option value="not_to_claim">Do not claim</option>
            </select>
            <select value={imsFilter} onChange={(e) => setImsFilter(e.target.value as typeof imsFilter)} className="border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white">
              <option value="ALL">All IMS</option>
              <option value="accept">IMS: Accept</option>
              <option value="reject">IMS: Reject</option>
              <option value="pending">IMS: Keep pending</option>
            </select>
            <select value={docTypeFilter} onChange={(e) => setDocTypeFilter(e.target.value)} className="border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white">
              <option value="ALL">All doc types</option>
              <option value="invoice">Invoice</option>
              <option value="credit_note">Credit Note</option>
              <option value="debit_note">Debit Note</option>
            </select>
            <select value={sortBy} onChange={(e) => setSortBy(e.target.value as typeof sortBy)} className="border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white">
              <option value="default">Sort: Default</option>
              <option value="biggest_diff">Sort: Biggest difference</option>
              <option value="date_desc">Sort: Newest date</option>
              <option value="date_asc">Sort: Oldest date</option>
            </select>
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search invoice / vendor / GSTIN" className="border border-slate-300 rounded-lg px-3 py-1.5 flex-1 min-w-44" />

            <div className="w-full flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
              <button type="button" onClick={() => exportRowsCsv(result.rows, `gst-recon-full-${periodFrom}-${periodTo}.csv`)} className="inline-flex items-center gap-1 border border-slate-300 rounded-lg px-2.5 py-1.5 font-medium hover:bg-slate-50 cursor-pointer">
                <Download className="w-3.5 h-3.5" /> Full CSV
              </button>
              <button type="button" onClick={() => exportRowsCsv(result.rows.filter((r) => r.status !== 'matched' && r.status !== 'minor_diff'), `gst-recon-mismatches-${periodFrom}-${periodTo}.csv`)} className="inline-flex items-center gap-1 border border-slate-300 rounded-lg px-2.5 py-1.5 font-medium hover:bg-slate-50 cursor-pointer">
                <Download className="w-3.5 h-3.5" /> Mismatches CSV
              </button>
              <button type="button" disabled={busy} onClick={() => void exportExcel('full')} className="inline-flex items-center gap-1 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white rounded-lg px-2.5 py-1.5 font-medium cursor-pointer">
                <FileSpreadsheet className="w-3.5 h-3.5" /> Full Excel
              </button>
              <button type="button" disabled={busy} onClick={() => void exportExcel('mismatches')} className="inline-flex items-center gap-1 border border-emerald-700 text-emerald-800 rounded-lg px-2.5 py-1.5 font-medium hover:bg-emerald-50 cursor-pointer disabled:opacity-50">
                <FileSpreadsheet className="w-3.5 h-3.5" /> Mismatches Excel
              </button>
              <button type="button" disabled={busy} onClick={() => void exportExcel('all_vendors')} className="inline-flex items-center gap-1 border border-emerald-700 text-emerald-800 rounded-lg px-2.5 py-1.5 font-medium hover:bg-emerald-50 cursor-pointer disabled:opacity-50">
                <FileSpreadsheet className="w-3.5 h-3.5" /> All Vendors ZIP
              </button>
              <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1 border border-slate-300 rounded-lg px-2.5 py-1.5 font-medium hover:bg-slate-50 cursor-pointer">
                <Printer className="w-3.5 h-3.5" /> Print / PDF
              </button>
              <span className="flex items-center gap-1.5 ml-auto">
                <input value={sessionName} onChange={(e) => setSessionName(e.target.value)} placeholder="Save name (optional)" className="border border-slate-300 rounded-lg px-2.5 py-1.5 w-40" />
                <button type="button" disabled={busy} onClick={() => void saveSession()} className="inline-flex items-center gap-1 bg-slate-900 text-white rounded-lg px-3 py-1.5 font-semibold cursor-pointer disabled:opacity-50">
                  <Save className="w-3.5 h-3.5" /> Save
                </button>
              </span>
            </div>
          </div>

          {/* Review Table — clicking any row opens side-by-side detail modal */}
          <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-500 uppercase border-b">
                <tr>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5">Supplier</th>
                  <th className="px-3 py-2.5">{is2A2B ? 'GSTR-2A Doc' : 'Portal Doc'}</th>
                  <th className="px-3 py-2.5 text-right">{is2A2B ? '2A Tax' : 'Portal Taxable / Tax'}</th>
                  <th className="px-3 py-2.5">{is2A2B ? 'GSTR-2B Doc' : 'PR Doc'}</th>
                  <th className="px-3 py-2.5 text-right">{is2A2B ? '2B Tax' : 'PR Taxable / Tax'}</th>
                  <th className="px-3 py-2.5 text-right">Tax Diff</th>
                  <th className="px-3 py-2.5">ITC</th>
                  <th className="px-3 py-2.5">IMS (File / Suggest)</th>
                  <th className="px-3 py-2.5">Reason</th>
                  <th className="px-3 py-2.5 no-print">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleRows.map((r) => {
                  const leftDoc = is2A2B ? r.gstr2a : r.portal ?? r.gstr2b ?? r.gstr2a;
                  const rightDoc = is2A2B ? r.gstr2b : r.books;
                  const lead = leftDoc ?? rightDoc;
                  const canUnmatch = Boolean(r.portal && r.books) && r.status !== 'suggested';
                  return (
                    <tr
                      key={r.id}
                      onClick={() => setSelectedRowId(r.id)}
                      className="hover:bg-blue-50/40 align-top cursor-pointer"
                    >
                      <td className="px-3 py-2.5 space-y-1">
                        <div>
                          <span className={`px-2 py-0.5 rounded-full border font-medium whitespace-nowrap ${STATUS_CLASS[r.status]}`}>
                            {STATUS_LABEL[r.status]}
                          </span>
                        </div>
                        {r.is_carry_forward && (
                          <span className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap ${r.carry_forward_status === 'resolved' ? 'bg-emerald-600 text-white' : 'bg-slate-800 text-white'}`}>
                            {r.carry_forward_status === 'resolved' ? 'CF Resolved' : `CF · ${r.age_months}m old`}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-slate-800">{lead?.supplier_name || '—'}</div>
                        <div className="font-mono text-[11px] text-slate-400">{lead?.supplier_gstin}</div>
                      </td>
                      <td className="px-3 py-2.5">
                        {leftDoc ? (
                          <>
                            <div className="font-medium">{leftDoc.invoice_no}</div>
                            <div className="text-slate-400">
                              {leftDoc.invoice_date} {leftDoc.doc_type !== 'invoice' ? `· ${leftDoc.doc_type.replace('_', ' ')}` : ''}
                            </div>
                          </>
                        ) : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">
                        {leftDoc ? (is2A2B ? formatINR(leftDoc.total_tax) : `${formatINR(leftDoc.taxable_value)} / ${formatINR(leftDoc.total_tax)}`) : '—'}
                      </td>
                      <td className="px-3 py-2.5">
                        {rightDoc ? (
                          <>
                            <div className="font-medium">{rightDoc.invoice_no}</div>
                            <div className="text-slate-400">{rightDoc.invoice_date}</div>
                          </>
                        ) : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">
                        {rightDoc ? (is2A2B ? formatINR(rightDoc.total_tax) : `${formatINR(rightDoc.taxable_value)} / ${formatINR(rightDoc.total_tax)}`) : '—'}
                      </td>
                      <td className={`px-3 py-2.5 text-right font-semibold whitespace-nowrap ${Math.abs(r.tax_diff) > 0.01 ? 'text-rose-700' : 'text-slate-400'}`}>
                        {Math.abs(r.tax_diff) > 0.01 ? formatINR(r.tax_diff) : '—'}
                      </td>
                      <td className="px-3 py-2.5">
                        <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold whitespace-nowrap ${ITC_CLASS[r.itc_availability]}`}>
                          {ITC_LABEL[r.itc_availability]}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 space-y-1">
                        {r.portal?.ims_action_in_file && (
                          <div className="text-[10px] text-slate-600 whitespace-nowrap">
                            File: <span className="font-semibold capitalize">{r.portal.ims_action_in_file}</span>
                          </div>
                        )}
                        {r.ims.action !== 'na' ? (
                          <span
                            title={r.ims.reason}
                            className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-semibold whitespace-nowrap ${
                              r.ims.action === 'accept'
                                ? 'bg-emerald-100 text-emerald-800'
                                : r.ims.action === 'reject'
                                  ? 'bg-rose-100 text-rose-800'
                                  : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {r.ims.action === 'pending' ? 'Keep pending' : r.ims.action === 'accept' ? 'Accept' : 'Reject'}
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                        {r.portal?.ims_action_in_file && r.ims.action !== 'na' && r.portal.ims_action_in_file !== r.ims.action && (
                          <div className="text-[10px] font-semibold text-amber-700 whitespace-nowrap">Differs</div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-slate-600 max-w-60">
                        {r.reason}
                        {r.match_score > 0 && r.status === 'suggested' && (
                          <span className="text-blue-700 font-bold"> ({r.match_score}%)</span>
                        )}
                        {r.checks.length > 0 && <div className="text-rose-600 text-[11px] mt-0.5">{r.checks.join('; ')}</div>}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap no-print" onClick={(e) => e.stopPropagation()}>
                        {r.status === 'suggested' ? (
                          <div className="flex items-center gap-2">
                            <button type="button" onClick={() => acceptSuggestion(r.id)} className="text-emerald-700 font-semibold hover:underline cursor-pointer">
                              Accept
                            </button>
                            <button type="button" onClick={() => splitRowIntoUnmatched(r.id, 'Suggestion rejected')} className="text-rose-600 font-semibold hover:underline cursor-pointer">
                              Reject
                            </button>
                          </div>
                        ) : canUnmatch ? (
                          <button type="button" onClick={() => splitRowIntoUnmatched(r.id, 'Manually unmatched')} className="inline-flex items-center gap-1 text-amber-700 font-semibold hover:underline cursor-pointer">
                            <Unlink className="w-3 h-3" /> Unmatch
                          </button>
                        ) : r.status === 'matched' || r.status === 'minor_diff' ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                        ) : (
                          <button type="button" onClick={() => setSelectedRowId(r.id)} className="text-blue-600 font-semibold hover:underline cursor-pointer">
                            Review
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {visibleRows.length === 0 && (
                  <tr>
                    <td colSpan={11} className="px-4 py-8 text-center text-slate-400">
                      No documents match the current filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* 6. Vendor Follow-up Panel */}
          <VendorFollowUpPanel
            companyId={companyId}
            companyName={companyName}
            companyGstin={companyGstin}
            periodFrom={periodFrom}
            periodTo={periodTo}
            result={result}
            vendorFilter={vendorFilter}
            vendorEmails={vendorEmails}
            smtp={smtp}
            busy={busy}
            onVendorFilterChange={setVendorFilter}
            onVendorEmailsChange={setVendorEmails}
            onSmtpChange={setSmtp}
            onExportVendorCsv={(gstin) =>
              exportRowsCsv(
                result.rows.filter((r) => ((r.portal ?? r.books ?? r.gstr2a ?? r.gstr2b)?.supplier_gstin || '') === gstin),
                `gst-recon-${gstin || 'vendor'}.csv`,
              )
            }
            onExportVendorExcel={(gstin) => void exportExcel('vendor', gstin)}
            onError={setError}
          />
        </>
      )}

      {/* Saved Reconciliations */}
      {sessions.length > 0 && (
        <div className="no-print bg-white rounded-xl border border-slate-200 p-4">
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
                    onClick={() => void api.deleteReconSession(s.id, companyId).then(refreshSessions)}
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

      {selectedRow && (
        <ReconDetailModal
          row={selectedRow}
          mode={mode}
          allRows={result?.rows ?? []}
          onClose={() => setSelectedRowId(null)}
          onAcceptSuggestion={acceptSuggestion}
          onRejectSuggestion={(id) => splitRowIntoUnmatched(id, 'Suggestion rejected')}
          onUnmatch={(id) => splitRowIntoUnmatched(id, 'Manually unmatched')}
          onManualLink={manualLinkRows}
        />
      )}
    </div>
  );
}
