import React, { useCallback, useEffect, useState } from 'react';
import { Download, Landmark, Plus, Upload } from 'lucide-react';
import { api, csvCell, formatINR } from '../api';
import type { BankAccount, BankStatementEntry, CashAdjustment, ChequeRecord, Company, Expense, LoanAccount, Payment } from '../types';

interface BankingViewProps {
  company: Company;
  banks: BankAccount[];
  cheques: ChequeRecord[];
  loans: LoanAccount[];
  cashInHand: number;
  initialTab?: 'banks' | 'statement' | 'cash' | 'cheques' | 'loans';
  quickLaunch?: { tab: 'banks' | 'cash' | 'cheques' | 'loans'; seq: number; openForm?: boolean } | null;
  onRefresh: () => Promise<void>;
}

export function BankingView({ company, banks, cheques, loans, cashInHand, initialTab, quickLaunch, onRefresh }: BankingViewProps) {
  const [tab, setTab] = useState<'banks' | 'statement' | 'cash' | 'cheques' | 'loans'>(initialTab || 'banks');

  useEffect(() => {
    if (initialTab) setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (quickLaunch) setTab(quickLaunch.tab);
  }, [quickLaunch]);
  const [selectedBankId, setSelectedBankId] = useState<number>(banks[0]?.id ?? 0);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [cashAdjs, setCashAdjs] = useState<CashAdjustment[]>([]);
  const [adjType, setAdjType] = useState<'add' | 'reduce'>('add');
  const [adjAmt, setAdjAmt] = useState('');
  const [adjNotes, setAdjNotes] = useState('');
  const [parsedBankRows, setParsedBankRows] = useState<BankStatementEntry[]>([]);
  const [bankUploadMsg, setBankUploadMsg] = useState('');

  const loadBankingExtras = useCallback(async () => {
    const [pays, exps, adjs] = await Promise.all([
      api.getPayments(company.id),
      api.getExpenses(company.id),
      api.getCashAdjustments(company.id),
    ]);
    setPayments(pays);
    setExpenses(exps);
    setCashAdjs(adjs);
  }, [company.id]);

  useEffect(() => {
    void loadBankingExtras();
  }, [loadBankingExtras]);

  const cashAdjNet = cashAdjs.reduce((s, a) => s + (a.adj_type === 'add' ? a.amount : -a.amount), 0);
  const effectiveCashInHand = cashInHand + cashAdjNet;

  const [accName, setAccName] = useState('');
  const [bankName, setBankName] = useState('');
  const [accNo, setAccNo] = useState('');
  const [ifsc, setIfsc] = useState('');
  const [openBal, setOpenBal] = useState('0');

  const [chqNo, setChqNo] = useState('');
  const [chqType, setChqType] = useState<'received' | 'issued'>('received');
  const [chqParty, setChqParty] = useState('');
  const [chqAmt, setChqAmt] = useState('');
  const [chqDue, setChqDue] = useState(new Date().toISOString().slice(0, 10));

  const [lender, setLender] = useState('');
  const [principal, setPrincipal] = useState('');
  const [rate, setRate] = useState('10.5');
  const [emi, setEmi] = useState('');

  const addBank = async (e: React.FormEvent) => {
    e.preventDefault();
    await api.createBankAccount({ company_id: company.id, account_name: accName, bank_name: bankName, account_no: accNo, ifsc, opening_balance: Number(openBal) });
    setAccName(''); setBankName(''); setAccNo(''); setIfsc('');
    await onRefresh();
  };

  const addCheque = async (e: React.FormEvent) => {
    e.preventDefault();
    await api.createCheque({ company_id: company.id, cheque_no: chqNo, cheque_type: chqType, party_name: chqParty, amount: Number(chqAmt), due_date: chqDue });
    setChqNo(''); setChqParty(''); setChqAmt('');
    await onRefresh();
  };

  const addLoan = async (e: React.FormEvent) => {
    e.preventDefault();
    await api.createLoan({ company_id: company.id, lender_name: lender, principal: Number(principal), interest_rate: Number(rate), emi_amount: Number(emi || 0) });
    setLender(''); setPrincipal(''); setEmi('');
    await onRefresh();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Banking, Cash-in-Hand, Cheques &amp; Loans</h2>
          <p className="text-sm text-slate-500">Manage bank accounts, cheque clearing status, cash register, and business loans</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-2.5 flex items-center gap-2 text-sm">
          <Landmark className="w-4 h-4 text-blue-600" />
          <span className="text-slate-500">Cash-in-Hand:</span>
          <span className="font-bold text-slate-900">{formatINR(effectiveCashInHand)}</span>
        </div>
      </div>

      <div className="flex flex-wrap gap-2 border-b border-slate-200">
        {[
          { id: 'banks', label: 'Bank Accounts' },
          { id: 'statement', label: 'Bank Statement' },
          { id: 'cash', label: 'Cash-in-Hand (+/-)' },
          { id: 'cheques', label: 'Cheque Register' },
          { id: 'loans', label: 'Loan Accounts' },
        ].map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id as 'banks' | 'statement' | 'cash' | 'cheques' | 'loans')}
            className={`px-4 py-2 text-sm font-medium border-b-2 ${tab === t.id ? 'border-rose-600 text-rose-600' : 'border-transparent text-slate-500'}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'banks' && (
        <div className="space-y-4">
          <form onSubmit={addBank} className="bg-white rounded-xl border border-slate-200 p-5 grid grid-cols-1 md:grid-cols-6 gap-3 items-end">
            <input value={accName} onChange={(e) => setAccName(e.target.value)} required placeholder="Account Label (e.g. HDFC Current)" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <input value={bankName} onChange={(e) => setBankName(e.target.value)} required placeholder="Bank Name" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <input value={accNo} onChange={(e) => setAccNo(e.target.value)} placeholder="Account No" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <input value={ifsc} onChange={(e) => setIfsc(e.target.value.toUpperCase())} placeholder="IFSC" className="border border-slate-300 rounded-lg px-3 py-2 text-sm uppercase" />
            <input type="number" value={openBal} onChange={(e) => setOpenBal(e.target.value)} placeholder="Opening ₹" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <button type="submit" className="bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center justify-center gap-1"><Plus className="w-4 h-4" /> Add Bank</button>
          </form>
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr><th className="px-4 py-3">Account</th><th className="px-4 py-3">Bank</th><th className="px-4 py-3">Account No / IFSC</th><th className="px-4 py-3 text-right">Balance</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {banks.map((b) => (
                  <tr key={b.id}><td className="px-4 py-3 font-medium">{b.account_name}</td><td className="px-4 py-3">{b.bank_name}</td><td className="px-4 py-3 font-mono text-xs">{b.account_no} {b.ifsc && `(${b.ifsc})`}</td><td className="px-4 py-3 text-right font-bold">{formatINR(b.current_balance)}</td></tr>
                ))}
                {banks.length === 0 && <tr><td colSpan={4} className="px-4 py-6 text-center text-slate-400">No bank accounts added yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'cheques' && (
        <div className="space-y-4">
          <form onSubmit={addCheque} className="bg-white rounded-xl border border-slate-200 p-5 grid grid-cols-1 md:grid-cols-6 gap-3 items-end">
            <input value={chqNo} onChange={(e) => setChqNo(e.target.value)} required placeholder="Cheque No" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <select value={chqType} onChange={(e) => setChqType(e.target.value as 'received' | 'issued')} className="border border-slate-300 rounded-lg px-3 py-2 text-sm">
              <option value="received">Received</option>
              <option value="issued">Issued</option>
            </select>
            <input value={chqParty} onChange={(e) => setChqParty(e.target.value)} required placeholder="Party Name" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <input type="number" required value={chqAmt} onChange={(e) => setChqAmt(e.target.value)} placeholder="Amount ₹" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <input type="date" value={chqDue} onChange={(e) => setChqDue(e.target.value)} className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <button type="submit" className="bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center justify-center gap-1"><Plus className="w-4 h-4" /> Add Cheque</button>
          </form>
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr><th className="px-4 py-3">Cheque #</th><th className="px-4 py-3">Type</th><th className="px-4 py-3">Party</th><th className="px-4 py-3">Due Date</th><th className="px-4 py-3 text-right">Amount</th><th className="px-4 py-3">Status</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {cheques.map((c) => (
                  <tr key={c.id}>
                    <td className="px-4 py-3 font-mono">{c.cheque_no}</td>
                    <td className="px-4 py-3 capitalize">{c.cheque_type}</td>
                    <td className="px-4 py-3">{c.party_name}</td>
                    <td className="px-4 py-3 text-slate-500">{c.due_date}</td>
                    <td className="px-4 py-3 text-right font-semibold">{formatINR(c.amount)}</td>
                    <td className="px-4 py-3">
                      <select
                        value={c.status}
                        onChange={(e) => void api.updateChequeStatus(c.id, e.target.value).then(onRefresh)}
                        className="border border-slate-200 rounded px-2 py-1 text-xs"
                      >
                        <option value="pending">Pending</option>
                        <option value="cleared">Cleared</option>
                        <option value="bounced">Bounced</option>
                      </select>
                    </td>
                  </tr>
                ))}
                {cheques.length === 0 && <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-400">No cheques recorded.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'loans' && (
        <div className="space-y-4">
          <form onSubmit={addLoan} className="bg-white rounded-xl border border-slate-200 p-5 grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
            <input value={lender} onChange={(e) => setLender(e.target.value)} required placeholder="Lender / Bank Name" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <input type="number" required value={principal} onChange={(e) => setPrincipal(e.target.value)} placeholder="Principal ₹" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <input type="number" step="0.1" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="Interest %" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <input type="number" value={emi} onChange={(e) => setEmi(e.target.value)} placeholder="Monthly EMI ₹" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <button type="submit" className="bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center justify-center gap-1"><Plus className="w-4 h-4" /> Add Loan</button>
          </form>
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr><th className="px-4 py-3">Lender</th><th className="px-4 py-3 text-right">Principal</th><th className="px-4 py-3 text-right">Rate</th><th className="px-4 py-3 text-right">EMI</th><th className="px-4 py-3 text-right">Balance</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loans.map((l) => (
                  <tr key={l.id}><td className="px-4 py-3 font-medium">{l.lender_name}</td><td className="px-4 py-3 text-right">{formatINR(l.principal)}</td><td className="px-4 py-3 text-right">{l.interest_rate}%</td><td className="px-4 py-3 text-right">{formatINR(l.emi_amount)}</td><td className="px-4 py-3 text-right font-bold">{formatINR(l.balance)}</td></tr>
                ))}
                {loans.length === 0 && <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-400">No loan accounts added.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'statement' && (() => {
        const activeBank = banks.find((b) => b.id === selectedBankId) ?? banks[0];
        const stmtRows = [
          ...payments.filter((p) => p.mode === 'bank' || p.mode === 'upi').map((p) => ({
            date: p.payment_date,
            ref: p.payment_no,
            desc: `${p.party_name || 'Party'} (${p.mode.toUpperCase()})`,
            deposit: p.payment_type === 'in' ? p.amount : 0,
            withdrawal: p.payment_type === 'out' ? p.amount : 0,
          })),
          ...expenses.filter((e) => e.payment_mode === 'bank' || e.payment_mode === 'upi').map((e) => ({
            date: e.expense_date,
            ref: `EXP-${e.id}`,
            desc: `${e.category}${e.vendor_name ? ` - ${e.vendor_name}` : ''}`,
            deposit: 0,
            withdrawal: e.amount,
          })),
        ].sort((a, b) => a.date.localeCompare(b.date));
        let running = activeBank?.opening_balance ?? 0;
        const withBal = stmtRows.map((r) => {
          running += r.deposit - r.withdrawal;
          return { ...r, balance: running };
        });
        return (
          <div className="space-y-4">
            <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <label className="text-xs font-semibold text-slate-600">Bank Account:</label>
                <select
                  value={activeBank?.id ?? ''}
                  onChange={(e) => setSelectedBankId(Number(e.target.value))}
                  className="border border-slate-300 rounded-lg px-3 py-1.5 text-xs"
                >
                  {banks.map((b) => (
                    <option key={b.id} value={b.id}>{b.account_name} ({b.bank_name})</option>
                  ))}
                  {banks.length === 0 && <option value="">Default Bank Ledger</option>}
                </select>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span>Opening: <strong>{formatINR(activeBank?.opening_balance ?? 0)}</strong></span>
                <span>Closing: <strong className="text-blue-700">{formatINR(running)}</strong></span>
                <label className="cursor-pointer inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 text-white hover:bg-slate-800 font-semibold">
                  <Upload className="w-3.5 h-3.5" /> Import Bank PDF / CSV
                  <input
                    type="file"
                    accept=".pdf,.csv,.txt"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      const reader = new FileReader();
                      if (f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf') {
                        reader.onload = async () => {
                          const res = await api.parseBankPdf(String(reader.result || ''), f.name, company.id);
                          setParsedBankRows(res.entries);
                          setBankUploadMsg(`Parsed ${res.entries.length} entries from ${f.name}`);
                        };
                        reader.readAsDataURL(f);
                      } else {
                        reader.onload = async () => {
                          const res = await api.parseBankStatement(String(reader.result || ''), company.id);
                          setParsedBankRows(res.entries);
                          setBankUploadMsg(`Parsed ${res.entries.length} entries from ${f.name}`);
                        };
                        reader.readAsText(f);
                      }
                    }}
                  />
                </label>
                {parsedBankRows.length > 0 && (
                  <button
                    type="button"
                    onClick={async () => {
                      const res = await api.pushBankStatement(company.id, activeBank?.id ?? null, parsedBankRows);
                      setBankUploadMsg(`Pushed ${res.pushed} vouchers to books`);
                      setParsedBankRows([]);
                      await loadBankingExtras();
                      await onRefresh();
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold cursor-pointer"
                  >
                    Push {parsedBankRows.length} Vouchers
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const hdr = ['Date', 'Ref', 'Particulars', 'Deposit', 'Withdrawal', 'Balance'];
                    const csv = '\uFEFF' + [hdr.join(','), ...withBal.map((r) => [csvCell(r.date), csvCell(r.ref), csvCell(r.desc), r.deposit, r.withdrawal, r.balance].join(','))].join('\n');
                    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = 'vyparcraft-bank-statement.csv';
                    a.click();
                    URL.revokeObjectURL(url);
                  }}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 font-semibold"
                >
                  <Download className="w-3.5 h-3.5" /> Export CSV
                </button>
              </div>
            </div>
            {bankUploadMsg && (
              <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl px-4 py-2 text-xs font-medium flex items-center justify-between">
                <span>{bankUploadMsg}</span>
                {parsedBankRows.length > 0 && (
                  <button type="button" onClick={() => setParsedBankRows([])} className="text-emerald-700 underline cursor-pointer">
                    Clear Preview
                  </button>
                )}
              </div>
            )}
            {parsedBankRows.length > 0 && (
              <div className="bg-white rounded-xl border border-blue-200 overflow-hidden">
                <div className="px-4 py-2 bg-blue-50 text-xs font-semibold text-blue-800">
                  Imported Bank PDF/CSV Preview ({parsedBankRows.length} entries) — review &amp; click &ldquo;Push {parsedBankRows.length} Vouchers&rdquo;
                </div>
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-500 uppercase border-b">
                    <tr><th className="px-4 py-2">Date</th><th className="px-4 py-2">Description</th><th className="px-4 py-2">Category</th><th className="px-4 py-2 text-right">Debit</th><th className="px-4 py-2 text-right">Credit</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {parsedBankRows.map((ent) => (
                      <tr key={ent.row_no}>
                        <td className="px-4 py-2">{ent.date}</td>
                        <td className="px-4 py-2 font-medium">{ent.description}</td>
                        <td className="px-4 py-2">{ent.suggested_category}</td>
                        <td className="px-4 py-2 text-right text-rose-700">{ent.debit ? formatINR(ent.debit) : '—'}</td>
                        <td className="px-4 py-2 text-right text-emerald-700">{ent.credit ? formatINR(ent.credit) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                  <tr><th className="px-4 py-3">Date</th><th className="px-4 py-3">Ref</th><th className="px-4 py-3">Particulars</th><th className="px-4 py-3 text-right">Deposit</th><th className="px-4 py-3 text-right">Withdrawal</th><th className="px-4 py-3 text-right">Balance</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {withBal.map((r, i) => (
                    <tr key={i}>
                      <td className="px-4 py-2.5 text-slate-500">{r.date}</td>
                      <td className="px-4 py-2.5 font-mono text-xs">{r.ref}</td>
                      <td className="px-4 py-2.5">{r.desc}</td>
                      <td className="px-4 py-2.5 text-right text-emerald-700">{r.deposit ? formatINR(r.deposit) : '—'}</td>
                      <td className="px-4 py-2.5 text-right text-rose-700">{r.withdrawal ? formatINR(r.withdrawal) : '—'}</td>
                      <td className="px-4 py-2.5 text-right font-semibold">{formatINR(r.balance)}</td>
                    </tr>
                  ))}
                  {withBal.length === 0 && <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-400">No bank transactions recorded yet.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}

      {tab === 'cash' && (
        <div className="space-y-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await api.createCashAdjustment({ company_id: company.id, adj_type: adjType, amount: Number(adjAmt), notes: adjNotes });
              setAdjAmt('');
              setAdjNotes('');
              await loadBankingExtras();
              await onRefresh();
            }}
            className="bg-white rounded-xl border border-slate-200 p-5 grid grid-cols-1 md:grid-cols-4 gap-3 items-end"
          >
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Adjustment Type</label>
              <select value={adjType} onChange={(e) => setAdjType(e.target.value as 'add' | 'reduce')} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm">
                <option value="add">+ Add Cash</option>
                <option value="reduce">- Reduce Cash</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Amount (₹)</label>
              <input type="number" min="1" step="0.01" value={adjAmt} onChange={(e) => setAdjAmt(e.target.value)} required className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Description / Reason</label>
              <input value={adjNotes} onChange={(e) => setAdjNotes(e.target.value)} placeholder="e.g. Owner Cash Deposit / Withdrawal" className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            </div>
            <button type="submit" className="bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center justify-center gap-1">
              <Plus className="w-4 h-4" /> Adjust Cash
            </button>
          </form>
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr><th className="px-4 py-3">Date</th><th className="px-4 py-3">Type</th><th className="px-4 py-3">Notes</th><th className="px-4 py-3 text-right">Amount</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {cashAdjs.map((a) => (
                  <tr key={a.id}>
                    <td className="px-4 py-2.5 text-slate-500">{a.adj_date}</td>
                    <td className="px-4 py-2.5">
                      <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${a.adj_type === 'add' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
                        {a.adj_type === 'add' ? 'Add Cash' : 'Reduce Cash'}
                      </span>
                    </td>
                    <td className="px-4 py-2.5">{a.notes || '—'}</td>
                    <td className="px-4 py-2.5 text-right font-semibold">{formatINR(a.amount)}</td>
                  </tr>
                ))}
                {cashAdjs.length === 0 && <tr><td colSpan={4} className="px-4 py-6 text-center text-slate-400">No manual cash adjustments recorded.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
