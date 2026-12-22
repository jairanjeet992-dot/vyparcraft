import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, History, Landmark, Trash2, Upload } from 'lucide-react';
import { api, formatINR } from '../api';
import type {
  BankAccount,
  BankColumnMapping,
  BankColumnRole,
  BankImportParseResult,
  BankImportPostResult,
  BankImportRow,
  BankImportSession,
  BankLedgerTarget,
  Company,
  Party,
} from '../types';

const EXPENSE_LEDGERS = [
  'GST Payable', 'TDS Payable', 'Income Tax Payable', 'Staff Salary', 'Office Rent',
  'Bank Charges', 'Loan EMI', 'Interest Expense', 'Electricity', 'Telephone & Internet',
  'Fuel', 'Courier & Freight', 'Printing & Stationery', 'Repairs & Maintenance',
  'Professional Fees', 'Credit Card Payment', 'Other Expense',
];
const INCOME_LEDGERS = ['Interest Income', 'Rent Income', 'Salary Received', 'Other Income'];

const ROLE_LABELS: Record<BankColumnRole, string> = {
  date: 'Date',
  value_date: 'Value Date (ignore)',
  narration: 'Narration / Description',
  debit: 'Debit / Withdrawal',
  credit: 'Credit / Deposit',
  amount: 'Amount (single column)',
  drcr: 'Dr/Cr indicator',
  balance: 'Balance',
  ref: 'Cheque / Reference No',
  ignore: 'Ignore this column',
};

type Filter = 'all' | 'sure' | 'maybe' | 'unknown' | 'duplicate' | 'inbooks';

interface Props {
  company: Company;
  banks: BankAccount[];
  onRefresh: () => Promise<void>;
}

function fileToBase64(file: File): Promise<string> {
  return file.arrayBuffer().then((buf) => {
    const bytes = new Uint8Array(buf);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  });
}

export function BankImportView({ company, banks, onRefresh }: Props) {
  const [bankAccountId, setBankAccountId] = useState<number>(banks[0]?.id ?? 0);
  const [bankName, setBankName] = useState<string>(banks[0]?.bank_name ?? '');
  const [file, setFile] = useState<{ name: string; base64: string } | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [errorCode, setErrorCode] = useState('');
  const [result, setResult] = useState<BankImportParseResult | null>(null);
  const [rows, setRows] = useState<BankImportRow[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  const [mappingDraft, setMappingDraft] = useState<BankColumnMapping>({});
  const [showMapping, setShowMapping] = useState(false);
  const [postResult, setPostResult] = useState<BankImportPostResult | null>(null);
  const [parties, setParties] = useState<Party[]>([]);
  const [history, setHistory] = useState<BankImportSession[]>([]);
  const [historyDetail, setHistoryDetail] = useState<BankImportSession | null>(null);

  const loadHistory = useCallback(async () => {
    try {
      setHistory(await api.getBankImportHistory(company.id));
    } catch {
      /* history is best-effort */
    }
  }, [company.id]);

  useEffect(() => {
    void loadHistory();
    api.getParties(company.id).then(setParties).catch(() => setParties([]));
  }, [company.id, loadHistory]);

  const ledgerOptions = useMemo(() => {
    const opts: Array<{ label: string; target: BankLedgerTarget; party_id: number | null }> = [];
    for (const p of parties) opts.push({ label: p.name, target: 'payment_in', party_id: p.id });
    for (const l of EXPENSE_LEDGERS) opts.push({ label: l, target: 'expense', party_id: null });
    for (const l of INCOME_LEDGERS) opts.push({ label: l, target: 'income', party_id: null });
    opts.push({ label: 'Cash', target: 'contra', party_id: null });
    opts.push({ label: 'Suspense', target: 'suspense', party_id: null });
    return opts;
  }, [parties]);

  const runParse = async (mapping?: BankColumnMapping, saveMapping = false) => {
    if (!file) {
      setError('Pehle statement file choose karo (PDF / Excel / CSV).');
      return;
    }
    setBusy(true);
    setError('');
    setErrorCode('');
    try {
      const res = await api.parseBankImport({
        company_id: company.id,
        bank_account_id: bankAccountId || null,
        bank_name: bankName.trim(),
        file_name: file.name,
        data_base64: file.base64,
        password: password || undefined,
        mapping,
        save_mapping: saveMapping,
        session_id: result?.session_id ?? null,
      });
      setResult(res);
      setRows(res.rows);
      setMappingDraft(res.mapping);
      setShowMapping(res.needs_mapping);
      setPostResult(null);
      setFilter('all');
      if (!res.needs_mapping) setPassword(''); // do not keep it around
    } catch (err) {
      const e = err as Error & { code?: string };
      setError(e.message);
      setErrorCode(e.code ?? '');
    } finally {
      setBusy(false);
    }
  };

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > 20 * 1024 * 1024) {
      setError('File is too large (max 20 MB).');
      return;
    }
    setFile({ name: f.name, base64: await fileToBase64(f) });
    setResult(null);
    setRows([]);
    setPostResult(null);
    setError('');
  };

  const updateRow = (rowNo: number, patch: Partial<BankImportRow>) => {
    setRows((prev) => prev.map((r) => (r.row_no === rowNo ? { ...r, ...patch } : r)));
  };

  const onLedgerChange = (row: BankImportRow, label: string) => {
    const opt = ledgerOptions.find((o) => o.label.toLowerCase() === label.trim().toLowerCase());
    if (opt) {
      const target =
        opt.target === 'payment_in' ? (row.debit > 0 ? 'payment_out' : 'payment_in') : opt.target;
      updateRow(row.row_no, {
        suggested_ledger: opt.label,
        target_type: target,
        party_id: opt.party_id,
        party_name: opt.party_id ? opt.label : row.party_name,
        confidence: 'sure',
        suggestion_reason: 'Chosen by you (will be remembered)',
      });
    } else {
      // Free-typed name: treated as a (possibly new) party unless the type
      // dropdown next to it says otherwise.
      const keepTarget =
        row.target_type === 'expense' || row.target_type === 'income' || row.target_type === 'contra'
          ? row.target_type
          : row.debit > 0
            ? 'payment_out'
            : 'payment_in';
      updateRow(row.row_no, {
        suggested_ledger: label,
        target_type: keepTarget,
        party_id: null,
        party_name: keepTarget.startsWith('payment') ? label : row.party_name,
        confidence: 'sure',
        suggestion_reason: 'Chosen by you (will be remembered)',
      });
    }
  };

  const onTargetChange = (row: BankImportRow, kind: string) => {
    const target: BankLedgerTarget =
      kind === 'party'
        ? row.debit > 0
          ? 'payment_out'
          : 'payment_in'
        : (kind as BankLedgerTarget);
    updateRow(row.row_no, {
      target_type: target,
      party_id: target.startsWith('payment') ? row.party_id : null,
      party_name: target.startsWith('payment') ? row.suggested_ledger : row.party_name,
      confidence: 'sure',
      suggestion_reason: 'Chosen by you (will be remembered)',
    });
  };

  const visibleRows = rows.filter((r) => {
    switch (filter) {
      case 'sure':
      case 'maybe':
      case 'unknown':
        return r.confidence === filter;
      case 'duplicate':
        return r.duplicate_of !== null;
      case 'inbooks':
        return r.already_in_books !== null;
      default:
        return true;
    }
  });

  const selected = rows.filter((r) => r.selected);
  const selectedDebit = selected.reduce((s, r) => s + r.debit, 0);
  const selectedCredit = selected.reduce((s, r) => s + r.credit, 0);
  const counts = {
    sure: rows.filter((r) => r.confidence === 'sure').length,
    maybe: rows.filter((r) => r.confidence === 'maybe').length,
    unknown: rows.filter((r) => r.confidence === 'unknown').length,
    duplicate: rows.filter((r) => r.duplicate_of !== null).length,
    inbooks: rows.filter((r) => r.already_in_books !== null).length,
  };

  const doPost = async () => {
    if (!result?.session_id || selected.length === 0) return;
    const unknownSelected = selected.filter((r) => r.confidence === 'unknown').length;
    const msg =
      `${selected.length} entries books me post hongi (Debit ${formatINR(selectedDebit)}, Credit ${formatINR(selectedCredit)}).` +
      (unknownSelected ? `\n${unknownSelected} unknown entries Suspense me jayengi.` : '') +
      '\nPakka post karu?';
    if (!window.confirm(msg)) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.postBankImport({
        company_id: company.id,
        session_id: result.session_id,
        bank_account_id: bankAccountId || null,
        rows,
      });
      setPostResult(res);
      await loadHistory();
      await onRefresh();
      api.getParties(company.id).then(setParties).catch(() => undefined);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const mappingValid = useMemo(() => {
    const roles = Object.values(mappingDraft);
    return (
      roles.includes('date') &&
      roles.includes('narration') &&
      (roles.includes('amount') || roles.includes('debit') || roles.includes('credit'))
    );
  }, [mappingDraft]);

  const summary = result?.summary;
  const locked = postResult !== null;

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <div>
          <h3 className="font-bold text-slate-900 flex items-center gap-2">
            <Landmark className="w-5 h-5 text-rose-600" /> Bank Statement Import
          </h3>
          <p className="text-sm text-slate-500">
            Kisi bhi bank ka statement (PDF / Excel / CSV) upload karo. Har bank ka format alag hota hai —
            naya format pehli baar map karna padega, phir yaad rahega. Entries review ke baad hi books me post hongi.
          </p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
          <label className="text-sm">
            <span className="text-slate-500">Bank account (books me)</span>
            <select
              value={bankAccountId}
              onChange={(e) => {
                const id = Number(e.target.value);
                setBankAccountId(id);
                const acct = banks.find((b) => b.id === id);
                if (acct) setBankName(acct.bank_name);
              }}
              className="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2"
            >
              <option value={0}>— Select bank account —</option>
              {banks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.account_name} ({b.bank_name}) · {formatINR(b.current_balance)}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            <span className="text-slate-500">Bank name (format yaad rakhne ke liye)</span>
            <input
              value={bankName}
              onChange={(e) => setBankName(e.target.value)}
              placeholder="e.g. SBI, HDFC, ICICI"
              className="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2"
            />
          </label>
          <label className="text-sm">
            <span className="text-slate-500">Statement file</span>
            <input
              type="file"
              accept=".pdf,.xlsx,.xls,.csv,.tsv,.txt"
              onChange={(e) => void onFile(e.target.files?.[0])}
              className="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2"
            />
          </label>
          <label className="text-sm">
            <span className="text-slate-500">PDF password (agar protected hai)</span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Sirf file kholne ke liye — save nahi hota"
              className={`mt-1 w-full border rounded-lg px-3 py-2 ${
                errorCode === 'password_required' || errorCode === 'wrong_password'
                  ? 'border-red-500 bg-red-50'
                  : 'border-slate-300'
              }`}
            />
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={() => void runParse()}
            disabled={busy || !file}
            className="bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white px-5 py-2.5 rounded-lg font-medium inline-flex items-center gap-2"
          >
            <Upload className="w-4 h-4" /> {busy ? 'Reading…' : 'Upload & Read Statement'}
          </button>
          {file && <span className="text-sm text-slate-500">{file.name}</span>}
          {result && !result.needs_mapping && result.headers.length > 0 && !locked && (
            <button
              onClick={() => setShowMapping((v) => !v)}
              className="text-sm text-blue-600 underline"
            >
              Column mapping badlo
            </button>
          )}
          {result && (
            <span className="text-xs text-slate-400">
              Format: {result.source_type}
              {result.mapping_source === 'saved' && ' · saved mapping use hui'}
              {result.mapping_source === 'auto' && ' · columns auto-detect hue'}
            </span>
          )}
        </div>
        {error && (
          <div className="bg-red-50 border border-red-200 text-red-700 rounded-lg px-4 py-3 text-sm flex gap-2">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" /> {error}
          </div>
        )}
      </div>

      {showMapping && result && (
        <div className="bg-amber-50 rounded-xl border border-amber-200 p-5 space-y-3">
          <h4 className="font-bold text-slate-900">Column mapping — har column kya hai, confirm karo</h4>
          <p className="text-sm text-slate-600">
            Ye mapping {bankName || 'is bank'} ke liye yaad rakh li jayegi. Agli baar usi bank ka statement seedha review par jayega.
          </p>
          <div className="overflow-x-auto">
            <table className="text-sm w-full">
              <thead>
                <tr className="text-left text-slate-500">
                  <th className="py-1 pr-3">Statement column</th>
                  <th className="py-1 pr-3">Sample values</th>
                  <th className="py-1">Ye column hai…</th>
                </tr>
              </thead>
              <tbody>
                {result.headers.map((h, i) => (
                  <tr key={i} className="border-t border-amber-100">
                    <td className="py-2 pr-3 font-medium">{h || `Column ${i + 1}`}</td>
                    <td className="py-2 pr-3 text-slate-500 max-w-xs truncate">
                      {result.sample_rows.map((r) => r[i]).filter(Boolean).slice(0, 3).join(' · ')}
                    </td>
                    <td className="py-2">
                      <select
                        value={mappingDraft[String(i)] ?? 'ignore'}
                        onChange={(e) =>
                          setMappingDraft((prev) => ({ ...prev, [String(i)]: e.target.value as BankColumnRole }))
                        }
                        className="border border-slate-300 rounded-lg px-2 py-1.5 bg-white"
                      >
                        {(Object.keys(ROLE_LABELS) as BankColumnRole[]).map((role) => (
                          <option key={role} value={role}>
                            {ROLE_LABELS[role]}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!mappingValid && (
            <p className="text-sm text-red-600">Date, Narration aur Debit/Credit (ya single Amount) column zaroor choose karo.</p>
          )}
          <button
            onClick={() => void runParse(mappingDraft, true)}
            disabled={busy || !mappingValid}
            className="bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white px-5 py-2.5 rounded-lg font-medium"
          >
            Mapping save karo &amp; statement padho
          </button>
        </div>
      )}

      {result && !result.needs_mapping && summary && (
        <>
          {result.warnings.length > 0 && (
            <div className="bg-amber-50 border border-amber-300 text-amber-900 rounded-xl px-4 py-3 text-sm space-y-1">
              {result.warnings.map((w, i) => (
                <p key={i} className="flex gap-2">
                  <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" /> {w}
                </p>
              ))}
            </div>
          )}

          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            {[
              { label: 'Entries', value: String(summary.row_count) },
              { label: 'Total Debit (out)', value: formatINR(summary.total_debit) },
              { label: 'Total Credit (in)', value: formatINR(summary.total_credit) },
              {
                label: 'Opening → Closing',
                value: `${summary.opening_balance !== null ? formatINR(summary.opening_balance) : '—'} → ${
                  summary.closing_balance !== null ? formatINR(summary.closing_balance) : '—'
                }`,
              },
              {
                label: 'Balance check',
                value: summary.balance_ok ? '✓ Match' : '✗ Mismatch — check karo',
              },
            ].map((c) => (
              <div key={c.label} className="bg-white border border-slate-200 rounded-xl px-4 py-3">
                <div className="text-xs text-slate-500">{c.label}</div>
                <div className="font-bold text-slate-900">{c.value}</div>
              </div>
            ))}
          </div>

          {postResult ? (
            <div className="bg-green-50 border border-green-300 text-green-900 rounded-xl px-4 py-4 text-sm space-y-1">
              <p className="font-bold flex items-center gap-2">
                <CheckCircle2 className="w-5 h-5" /> Post ho gaya: {postResult.posted} entries books me gayi,{' '}
                {postResult.skipped} skip hui.
              </p>
              {postResult.bank_balance_after !== null && (
                <p>
                  Books me bank balance ab {formatINR(postResult.bank_balance_after)}
                  {postResult.statement_closing_balance !== null &&
                    ` · Statement closing ${formatINR(postResult.statement_closing_balance)}` +
                      (postResult.balance_difference === 0
                        ? ' · ✓ dono match'
                        : ` · difference ${formatINR(postResult.balance_difference ?? 0)} (purani entries / opening balance ki wajah se ho sakta hai)`)}
                </p>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  ['all', `All (${rows.length})`],
                  ['sure', `Sure (${counts.sure})`],
                  ['maybe', `Maybe (${counts.maybe})`],
                  ['unknown', `Unknown (${counts.unknown})`],
                  ['duplicate', `Duplicate (${counts.duplicate})`],
                  ['inbooks', `Already in books (${counts.inbooks})`],
                ] as Array<[Filter, string]>
              ).map(([f, label]) => (
                <button
                  key={f}
                  onClick={() => setFilter(f)}
                  className={`px-3 py-1.5 rounded-full text-sm border ${
                    filter === f ? 'bg-rose-600 text-white border-rose-600' : 'bg-white text-slate-600 border-slate-300'
                  }`}
                >
                  {label}
                </button>
              ))}
              <span className="mx-2 text-slate-300">|</span>
              <button
                className="text-sm text-blue-600 underline"
                onClick={() =>
                  setRows((prev) =>
                    prev.map((r) => (visibleRows.some((v) => v.row_no === r.row_no) ? { ...r, selected: true } : r)),
                  )
                }
              >
                Select all (visible)
              </button>
              <button
                className="text-sm text-blue-600 underline"
                onClick={() =>
                  setRows((prev) =>
                    prev.map((r) => (visibleRows.some((v) => v.row_no === r.row_no) ? { ...r, selected: false } : r)),
                  )
                }
              >
                Select none
              </button>
              <span className="ml-auto text-sm text-slate-600">
                Selected: <b>{selected.length}</b> · Debit <b>{formatINR(selectedDebit)}</b> · Credit{' '}
                <b>{formatINR(selectedCredit)}</b>
              </span>
            </div>
          )}

          <datalist id="bank-import-ledgers">
            {ledgerOptions.map((o) => (
              <option key={`${o.target}-${o.label}`} value={o.label} />
            ))}
          </datalist>

          <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto">
            <table className="w-full text-sm text-left min-w-[980px]">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr>
                  <th className="px-3 py-3">Post?</th>
                  <th className="px-3 py-3">Date</th>
                  <th className="px-3 py-3">Narration / Party</th>
                  <th className="px-3 py-3 text-right">Debit</th>
                  <th className="px-3 py-3 text-right">Credit</th>
                  <th className="px-3 py-3 text-right">Balance</th>
                  <th className="px-3 py-3">Ledger (suggested)</th>
                  <th className="px-3 py-3">Confidence</th>
                  <th className="px-3 py-3"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleRows.map((r) => (
                  <tr
                    key={r.row_no}
                    className={
                      r.confidence === 'unknown'
                        ? 'bg-red-50/60'
                        : r.duplicate_of !== null || r.already_in_books
                          ? 'bg-amber-50/60'
                          : ''
                    }
                  >
                    <td className="px-3 py-2">
                      <input
                        type="checkbox"
                        checked={r.selected}
                        disabled={locked}
                        onChange={(e) => updateRow(r.row_no, { selected: e.target.checked })}
                        className="w-4 h-4"
                      />
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <input
                        type="date"
                        value={r.date}
                        disabled={locked}
                        onChange={(e) => updateRow(r.row_no, { date: e.target.value })}
                        className="border border-transparent hover:border-slate-300 rounded px-1 py-0.5"
                      />
                    </td>
                    <td className="px-3 py-2 max-w-sm">
                      <input
                        value={r.narration}
                        disabled={locked}
                        onChange={(e) => updateRow(r.row_no, { narration: e.target.value })}
                        className="w-full border border-transparent hover:border-slate-300 rounded px-1 py-0.5"
                        title={r.narration}
                      />
                      <div className="text-xs text-slate-400 px-1">
                        {r.mode !== 'OTHER' && `${r.mode} · `}
                        {r.party_name && `Party: ${r.party_name} · `}
                        {r.cheque_no && `Chq ${r.cheque_no} · `}
                        {r.gstin && `GSTIN ${r.gstin}`}
                      </div>
                      {r.duplicate_of !== null && (
                        <div className="text-xs font-medium text-amber-700 px-1">
                          ⚠ Duplicate lagti hai (row {r.duplicate_of} jaisi hi hai) — default unselected
                        </div>
                      )}
                      {r.already_in_books && (
                        <div className="text-xs font-medium text-amber-700 px-1">
                          ⚠ Already in books: {r.already_in_books}
                        </div>
                      )}
                      {r.balance_ok === false && (
                        <div className="text-xs font-medium text-red-600 px-1">⚠ Running balance match nahi ho raha</div>
                      )}
                      {r.direction_uncertain && (
                        <div className="text-xs font-medium text-red-600 px-1">
                          ⚠ Debit/Credit pakka nahi — verify karo
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <input
                        type="number"
                        step="0.01"
                        value={r.debit || ''}
                        disabled={locked}
                        onChange={(e) =>
                          updateRow(r.row_no, { debit: Number(e.target.value) || 0, credit: Number(e.target.value) ? 0 : r.credit })
                        }
                        className="w-24 text-right border border-transparent hover:border-slate-300 rounded px-1 py-0.5"
                      />
                    </td>
                    <td className="px-3 py-2 text-right">
                      <input
                        type="number"
                        step="0.01"
                        value={r.credit || ''}
                        disabled={locked}
                        onChange={(e) =>
                          updateRow(r.row_no, { credit: Number(e.target.value) || 0, debit: Number(e.target.value) ? 0 : r.debit })
                        }
                        className="w-24 text-right border border-transparent hover:border-slate-300 rounded px-1 py-0.5"
                      />
                    </td>
                    <td className="px-3 py-2 text-right text-slate-500 whitespace-nowrap">
                      {r.balance !== null ? formatINR(r.balance) : '—'}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex gap-1">
                        <input
                          list="bank-import-ledgers"
                          value={r.suggested_ledger}
                          disabled={locked}
                          onChange={(e) => onLedgerChange(r, e.target.value)}
                          className="w-44 border border-slate-300 rounded-lg px-2 py-1.5"
                          placeholder="Ledger choose / type karo"
                        />
                        <select
                          value={
                            r.target_type === 'payment_in' || r.target_type === 'payment_out'
                              ? 'party'
                              : r.target_type
                          }
                          disabled={locked}
                          onChange={(e) => onTargetChange(r, e.target.value)}
                          className="border border-slate-300 rounded-lg px-1 py-1.5 text-xs"
                          title="Entry type"
                        >
                          <option value="party">Party</option>
                          <option value="expense">Expense</option>
                          <option value="income">Income</option>
                          <option value="contra">Cash (Contra)</option>
                          <option value="suspense">Suspense</option>
                        </select>
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5">{r.suggestion_reason}</div>
                    </td>
                    <td className="px-3 py-2">
                      <span
                        className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                          r.confidence === 'sure'
                            ? 'bg-green-100 text-green-700'
                            : r.confidence === 'maybe'
                              ? 'bg-amber-100 text-amber-700'
                              : 'bg-red-100 text-red-700'
                        }`}
                      >
                        {r.confidence}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      {!locked && (
                        <button
                          title="Row hatao"
                          onClick={() => setRows((prev) => prev.filter((x) => x.row_no !== r.row_no))}
                          className="text-slate-400 hover:text-red-600"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {visibleRows.length === 0 && (
                  <tr>
                    <td colSpan={9} className="px-3 py-6 text-center text-slate-400">
                      Is filter me koi entry nahi hai.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {!locked && (
            <button
              onClick={() => void doPost()}
              disabled={busy || selected.length === 0}
              className="w-full bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white text-lg font-bold py-4 rounded-xl"
            >
              ✓ Approve &amp; Post {selected.length} Entries to Books
            </button>
          )}
        </>
      )}

      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
        <h4 className="font-bold text-slate-900 flex items-center gap-2">
          <History className="w-4 h-4 text-slate-500" /> Import History
        </h4>
        {history.length === 0 && <p className="text-sm text-slate-400">Abhi tak koi statement import nahi hua.</p>}
        {history.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="text-xs text-slate-500 uppercase border-b">
                <tr>
                  <th className="py-2 pr-3">File</th>
                  <th className="py-2 pr-3">Bank</th>
                  <th className="py-2 pr-3">Period</th>
                  <th className="py-2 pr-3 text-right">Rows</th>
                  <th className="py-2 pr-3 text-right">Posted / Skipped</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Imported</th>
                  <th className="py-2"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {history.map((h) => (
                  <tr key={h.id}>
                    <td className="py-2 pr-3 font-medium">{h.file_name}</td>
                    <td className="py-2 pr-3">{h.bank_name || '—'}</td>
                    <td className="py-2 pr-3 whitespace-nowrap">
                      {h.period_from} → {h.period_to}
                    </td>
                    <td className="py-2 pr-3 text-right">{h.row_count}</td>
                    <td className="py-2 pr-3 text-right">
                      {h.posted_count} / {h.skipped_count}
                    </td>
                    <td className="py-2 pr-3">
                      <span
                        className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                          h.status === 'posted' ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700'
                        }`}
                      >
                        {h.status}
                      </span>
                    </td>
                    <td className="py-2 pr-3 whitespace-nowrap">{h.created_at}</td>
                    <td className="py-2">
                      <button
                        className="text-blue-600 underline text-sm"
                        onClick={() =>
                          api
                            .getBankImportSession(company.id, h.id)
                            .then(setHistoryDetail)
                            .catch((e: Error) => setError(e.message))
                        }
                      >
                        Dekho
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {historyDetail?.payload && (
          <div className="border border-slate-200 rounded-lg p-4 space-y-2">
            <div className="flex items-center justify-between">
              <b className="text-sm">
                {historyDetail.file_name} — {historyDetail.posted_count} posted, {historyDetail.skipped_count} skipped
              </b>
              <button className="text-sm text-slate-500 underline" onClick={() => setHistoryDetail(null)}>
                Band karo
              </button>
            </div>
            <div className="max-h-64 overflow-y-auto">
              <table className="w-full text-sm">
                <tbody className="divide-y divide-slate-100">
                  {historyDetail.payload.rows.map((r) => (
                    <tr key={r.row_no} className={r.posted_ref ? '' : 'text-slate-400'}>
                      <td className="py-1 pr-2 whitespace-nowrap">{r.date}</td>
                      <td className="py-1 pr-2">{r.narration}</td>
                      <td className="py-1 pr-2 text-right">{r.debit ? formatINR(r.debit) : ''}</td>
                      <td className="py-1 pr-2 text-right">{r.credit ? formatINR(r.credit) : ''}</td>
                      <td className="py-1 pr-2">{r.suggested_ledger}</td>
                      <td className="py-1">{r.posted_ref ? '✓ posted' : 'skipped'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
