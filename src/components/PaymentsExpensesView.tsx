import React, { useCallback, useEffect, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, BellRing, Gift, MessageSquare, Plus, Printer, Trash2, Wallet, X } from 'lucide-react';
import { api, formatINR } from '../api';
import { computePartyAdvanceCredit, getCompanyBoolPref } from '../utils/appPrefs';
import type {
  Company,
  Expense,
  FixedAsset,
  Invoice,
  LoyaltyPartySummary,
  LoyaltyTxn,
  OtherIncome,
  Party,
  Payment,
  PaymentMode,
  PaymentType,
  ServiceReminder,
} from '../types';

interface PaymentsExpensesViewProps {
  company: Company;
  parties: Party[];
  invoices: Invoice[];
  payments: Payment[];
  expenses: Expense[];
  quickLaunch?: { mode: 'payment_in' | 'payment_out' | 'expenses' | 'reminders'; seq: number; openForm?: boolean } | null;
  onRefresh: () => Promise<void>;
}

export function PaymentsExpensesView({
  company,
  parties,
  invoices,
  payments,
  expenses,
  quickLaunch,
  onRefresh,
}: PaymentsExpensesViewProps) {
  const [tab, setTab] = useState<'payments' | 'expenses' | 'income' | 'assets' | 'reminders' | 'loyalty'>('payments');
  const [printPayment, setPrintPayment] = useState<Payment | null>(null);
  const [otherIncomes, setOtherIncomes] = useState<OtherIncome[]>([]);
  const [fixedAssets, setFixedAssets] = useState<FixedAsset[]>([]);
  const [reminders, setReminders] = useState<ServiceReminder[]>([]);
  const [loyaltySummary, setLoyaltySummary] = useState<LoyaltyPartySummary[]>([]);
  const [loyaltyTxns, setLoyaltyTxns] = useState<LoyaltyTxn[]>([]);
  const [remPartyId, setRemPartyId] = useState<number>(parties[0]?.id ?? 0);
  const [remServiceName, setRemServiceName] = useState('');
  const [remDueDate, setRemDueDate] = useState(() => {
    const days = Math.max(1, Number(localStorage.getItem('vyparcraft_srv_days') || 7));
    return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
  });
  const [remNotes, setRemNotes] = useState('');
  const [loyPartyId, setLoyPartyId] = useState<number>(parties[0]?.id ?? 0);
  const [loyKind, setLoyKind] = useState<'earn' | 'redeem'>('earn');
  const [loyPoints, setLoyPoints] = useState('');
  const [loyNotes, setLoyNotes] = useState('');
  const [incCat, setIncCat] = useState('Interest Received');
  const [incAmount, setIncAmount] = useState('');
  const [incMode, setIncMode] = useState<PaymentMode>('bank');
  const [assetName, setAssetName] = useState('');
  const [assetCat, setAssetCat] = useState('Machinery');
  const [assetCost, setAssetCost] = useState('');
  const [assetDep, setAssetDep] = useState('15');

  const loadExtras = useCallback(async () => {
    const [incs, assets, rems, loy] = await Promise.all([
      api.getOtherIncomes(company.id),
      api.getFixedAssets(company.id),
      api.getServiceReminders(company.id),
      api.getLoyalty(company.id),
    ]);
    setOtherIncomes(incs);
    setFixedAssets(assets);
    setReminders(rems);
    setLoyaltySummary(loy.summary);
    setLoyaltyTxns(loy.txns);
  }, [company.id]);

  useEffect(() => {
    void loadExtras();
  }, [loadExtras]);

  useEffect(() => {
    if (!quickLaunch) return;
    if (quickLaunch.mode === 'payment_in') {
      setTab('payments');
      setPayType('in');
    } else if (quickLaunch.mode === 'payment_out') {
      setTab('payments');
      setPayType('out');
    } else if (quickLaunch.mode === 'expenses') {
      setTab('expenses');
    } else if (quickLaunch.mode === 'reminders') {
      setTab('reminders');
    }
  }, [quickLaunch]);
  const [payType, setPayType] = useState<PaymentType>('in');
  const [partyId, setPartyId] = useState<number>(parties[0]?.id ?? 0);
  const [invoiceId, setInvoiceId] = useState<string>('');
  const [mode, setMode] = useState<PaymentMode>('upi');
  const [amount, setAmount] = useState('');
  const [refNo, setRefNo] = useState('');

  const [expCategory, setExpCategory] = useState('Office Rent');
  const [expVendor, setExpVendor] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [expGst, setExpGst] = useState('0');
  const [expMode, setExpMode] = useState<PaymentMode>('bank');

  const handleAddPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    await api.createPayment({
      company_id: company.id,
      payment_type: payType,
      party_id: partyId || parties[0]?.id,
      invoice_id: invoiceId ? Number(invoiceId) : null,
      mode,
      amount: Number(amount),
      reference_no: refNo,
    });
    setAmount('');
    setRefNo('');
    setInvoiceId('');
    await onRefresh();
  };

  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    await api.createExpense({
      company_id: company.id,
      category: expCategory,
      vendor_name: expVendor,
      amount: Number(expAmount),
      gst_amount: Number(expGst || 0),
      payment_mode: expMode,
    });
    setExpVendor('');
    setExpAmount('');
    await onRefresh();
  };

  const totalIn = payments.filter((p) => p.payment_type === 'in').reduce((s, p) => s + p.amount, 0);
  const totalOut = payments.filter((p) => p.payment_type === 'out').reduce((s, p) => s + p.amount, 0);
  const totalExp = expenses.reduce((s, x) => s + x.amount, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Payments &amp; Expenses</h2>
          <p className="text-sm text-slate-500">Record Payment-In/Out receipts, settle invoices, and track expenses</p>
        </div>
        <div className="flex gap-3 text-xs">
          <div className="bg-white border border-slate-200 rounded-lg px-3 py-2">
            <span className="text-slate-500">Received:</span>{' '}
            <span className="font-bold text-emerald-700">{formatINR(totalIn)}</span>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg px-3 py-2">
            <span className="text-slate-500">Paid Out:</span>{' '}
            <span className="font-bold text-blue-700">{formatINR(totalOut)}</span>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg px-3 py-2">
            <span className="text-slate-500">Expenses:</span>{' '}
            <span className="font-bold text-rose-700">{formatINR(totalExp)}</span>
          </div>
        </div>
      </div>

      <div className="flex gap-2 border-b border-slate-200">
        <button
          onClick={() => setTab('payments')}
          className={`px-4 py-2 text-sm font-medium border-b-2 ${tab === 'payments' ? 'border-rose-600 text-rose-600' : 'border-transparent text-slate-500'}`}
        >
          Payment-In / Payment-Out
        </button>
        <button
          onClick={() => setTab('expenses')}
          className={`px-4 py-2 text-sm font-medium border-b-2 ${tab === 'expenses' ? 'border-rose-600 text-rose-600' : 'border-transparent text-slate-500'}`}
        >
          Business Expenses
        </button>
        <button
          onClick={() => setTab('income')}
          className={`px-4 py-2 text-sm font-medium border-b-2 ${tab === 'income' ? 'border-rose-600 text-rose-600' : 'border-transparent text-slate-500'}`}
        >
          Other Income
        </button>
        <button
          onClick={() => setTab('assets')}
          className={`px-4 py-2 text-sm font-medium border-b-2 ${tab === 'assets' ? 'border-rose-600 text-rose-600' : 'border-transparent text-slate-500'}`}
        >
          Fixed Assets (FA)
        </button>
        <button
          onClick={() => setTab('reminders')}
          className={`px-4 py-2 text-sm font-medium border-b-2 ${tab === 'reminders' ? 'border-rose-600 text-rose-600' : 'border-transparent text-slate-500'}`}
        >
          Service Reminders ({reminders.filter((r) => r.status === 'pending').length})
        </button>
        {getCompanyBoolPref('vyparcraft_party_loyalty', true, company.id) && (
          <button
            onClick={() => setTab('loyalty')}
            className={`px-4 py-2 text-sm font-medium border-b-2 ${tab === 'loyalty' ? 'border-rose-600 text-rose-600' : 'border-transparent text-slate-500'}`}
          >
            Loyalty Points
          </button>
        )}
      </div>

      {tab === 'payments' ? (
        <div className="space-y-6">
          <form onSubmit={handleAddPayment} className="bg-white rounded-xl border border-slate-200 p-5 grid grid-cols-1 md:grid-cols-6 gap-3 items-end">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Type</label>
              <select value={payType} onChange={(e) => setPayType(e.target.value as PaymentType)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm">
                <option value="in">Payment-In (Receipt)</option>
                <option value="out">Payment-Out (Payout)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Party</label>
              <select value={partyId} onChange={(e) => setPartyId(Number(e.target.value))} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm">
                {parties.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
              {(() => {
                const adv = computePartyAdvanceCredit(partyId || parties[0]?.id || 0, invoices, payments);
                return adv > 0 ? <p className="text-[10px] text-emerald-700 font-semibold mt-0.5">Advance Credit: {formatINR(adv)}</p> : null;
              })()}
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Link Invoice (Opt.)</label>
              <select value={invoiceId} onChange={(e) => setInvoiceId(e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm">
                <option value="">On Account</option>
                {invoices.filter((i) => i.status === 'posted').map((i) => (
                  <option key={i.id} value={i.id}>{i.invoice_no} ({formatINR(i.grand_total)})</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Mode</label>
              <select value={mode} onChange={(e) => setMode(e.target.value as PaymentMode)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm">
                <option value="upi">UPI</option>
                <option value="bank">Bank / NEFT</option>
                <option value="cash">Cash</option>
                <option value="cheque">Cheque</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Amount ₹</label>
              <input type="number" min="1" required value={amount} onChange={(e) => setAmount(e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            </div>
            <button type="submit" className="bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center justify-center gap-1">
              <Plus className="w-4 h-4" /> Record
            </button>
          </form>

          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr>
                  <th className="px-4 py-3">Date &amp; Ref</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3">Party</th>
                  <th className="px-4 py-3">Mode</th>
                  <th className="px-4 py-3 text-right">Amount</th>
                  <th className="px-4 py-3 text-right">Receipt</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {payments.map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-3">
                      <div className="font-medium">{p.payment_no}</div>
                      <div className="text-xs text-slate-400">{p.payment_date}</div>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full ${p.payment_type === 'in' ? 'bg-emerald-50 text-emerald-700' : 'bg-blue-50 text-blue-700'}`}>
                        {p.payment_type === 'in' ? <ArrowDownLeft className="w-3 h-3" /> : <ArrowUpRight className="w-3 h-3" />}
                        {p.payment_type === 'in' ? 'Received' : 'Paid'}
                      </span>
                    </td>
                    <td className="px-4 py-3">{p.party_name}</td>
                    <td className="px-4 py-3 uppercase text-xs text-slate-500">{p.mode}</td>
                    <td className="px-4 py-3 text-right font-semibold">{formatINR(p.amount)}</td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => setPrintPayment(p)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
                      >
                        <Printer className="w-3.5 h-3.5" /> Receipt
                      </button>
                    </td>
                  </tr>
                ))}
                {payments.length === 0 && (
                  <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-400">No payments recorded yet.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : tab === 'expenses' ? (
        <div className="space-y-6">
          <form onSubmit={handleAddExpense} className="bg-white rounded-xl border border-slate-200 p-5 grid grid-cols-1 md:grid-cols-6 gap-3 items-end">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Category</label>
              <select value={expCategory} onChange={(e) => setExpCategory(e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm">
                <option>Office Rent</option>
                <option>Electricity &amp; Internet</option>
                <option>Staff Salary</option>
                <option>Courier &amp; Freight</option>
                <option>Software &amp; SaaS</option>
              </select>
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-600 mb-1">Vendor / Description</label>
              <input value={expVendor} onChange={(e) => setExpVendor(e.target.value)} placeholder="e.g. Airtel Fiber" className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Amount ₹</label>
              <input type="number" min="1" required value={expAmount} onChange={(e) => setExpAmount(e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">GST ₹</label>
              <input type="number" min="0" value={expGst} onChange={(e) => setExpGst(e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            </div>
            <div className="flex gap-2">
              <select value={expMode} onChange={(e) => setExpMode(e.target.value as PaymentMode)} className="w-full border border-slate-300 rounded-lg px-2 py-2 text-sm">
                <option value="bank">Bank</option>
                <option value="cash">Cash</option>
                <option value="upi">UPI</option>
              </select>
              <button type="submit" className="bg-rose-600 hover:bg-rose-700 text-white px-3 py-2 rounded-lg text-sm font-medium shrink-0 inline-flex items-center gap-1">
                <Wallet className="w-4 h-4" /> Add
              </button>
            </div>
          </form>

          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Category</th>
                  <th className="px-4 py-3">Vendor</th>
                  <th className="px-4 py-3">Mode</th>
                  <th className="px-4 py-3 text-right">Amount</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {expenses.map((ex) => (
                  <tr key={ex.id}>
                    <td className="px-4 py-3 text-slate-500">{ex.expense_date}</td>
                    <td className="px-4 py-3 font-medium">{ex.category}</td>
                    <td className="px-4 py-3">{ex.vendor_name || '—'}</td>
                    <td className="px-4 py-3 uppercase text-xs text-slate-500">{ex.payment_mode}</td>
                    <td className="px-4 py-3 text-right font-semibold">{formatINR(ex.amount)}</td>
                    <td className="px-4 py-3 text-right">
                      <button onClick={() => void api.deleteExpense(ex.id).then(onRefresh)} className="text-slate-400 hover:text-rose-600">
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                ))}
                {expenses.length === 0 && (
                  <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-400">No expenses recorded yet.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : tab === 'income' ? (
        <div className="space-y-6">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await api.createOtherIncome({ company_id: company.id, category: incCat, amount: Number(incAmount), payment_mode: incMode });
              setIncAmount('');
              await loadExtras();
            }}
            className="bg-white rounded-xl border border-slate-200 p-5 grid grid-cols-1 md:grid-cols-4 gap-3 items-end"
          >
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Income Category</label>
              <input value={incCat} onChange={(e) => setIncCat(e.target.value)} required className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Mode</label>
              <select value={incMode} onChange={(e) => setIncMode(e.target.value as PaymentMode)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm">
                <option value="bank">Bank / NEFT</option>
                <option value="upi">UPI</option>
                <option value="cash">Cash</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Amount (₹)</label>
              <input type="number" min="1" step="0.01" value={incAmount} onChange={(e) => setIncAmount(e.target.value)} required className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            </div>
            <button type="submit" className="bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center justify-center gap-1">
              <Plus className="w-4 h-4" /> Add Other Income
            </button>
          </form>
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr><th className="px-4 py-3">Date</th><th className="px-4 py-3">Category</th><th className="px-4 py-3">Mode</th><th className="px-4 py-3 text-right">Amount</th><th className="px-4 py-3 text-right">Action</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {otherIncomes.map((inc) => (
                  <tr key={inc.id}>
                    <td className="px-4 py-3 text-slate-500">{inc.income_date}</td>
                    <td className="px-4 py-3 font-medium">{inc.category}</td>
                    <td className="px-4 py-3 uppercase text-xs text-slate-500">{inc.payment_mode}</td>
                    <td className="px-4 py-3 text-right font-semibold text-emerald-700">{formatINR(inc.amount)}</td>
                    <td className="px-4 py-3 text-right">
                      <button onClick={() => void api.deleteOtherIncome(inc.id).then(loadExtras)} className="text-slate-400 hover:text-rose-600"><Trash2 className="w-4 h-4" /></button>
                    </td>
                  </tr>
                ))}
                {otherIncomes.length === 0 && <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-400">No other income recorded yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      ) : tab === 'assets' ? (
        <div className="space-y-6">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await api.createFixedAsset({ company_id: company.id, asset_name: assetName, category: assetCat, purchase_cost: Number(assetCost), depreciation_pct: Number(assetDep) });
              setAssetCost('');
              await loadExtras();
            }}
            className="bg-white rounded-xl border border-slate-200 p-5 grid grid-cols-1 md:grid-cols-5 gap-3 items-end"
          >
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Asset Name</label>
              <input value={assetName} onChange={(e) => setAssetName(e.target.value)} required placeholder="e.g. Thermal Printer / CNC" className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Category</label>
              <select value={assetCat} onChange={(e) => setAssetCat(e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm">
                <option value="Machinery">Machinery</option>
                <option value="Computers & IT">Computers &amp; IT</option>
                <option value="Furniture">Furniture</option>
                <option value="Vehicle">Vehicle</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Purchase Cost (₹)</label>
              <input type="number" min="1" value={assetCost} onChange={(e) => setAssetCost(e.target.value)} required className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Dep. % / yr</label>
              <input type="number" min="0" max="100" value={assetDep} onChange={(e) => setAssetDep(e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            </div>
            <button type="submit" className="bg-slate-900 hover:bg-slate-800 text-white px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center justify-center gap-1">
              <Plus className="w-4 h-4" /> Add Fixed Asset
            </button>
          </form>
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr><th className="px-4 py-3">Date</th><th className="px-4 py-3">Asset Name</th><th className="px-4 py-3">Category</th><th className="px-4 py-3 text-right">Purchase Cost</th><th className="px-4 py-3 text-right">Dep. %</th><th className="px-4 py-3 text-right">Action</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {fixedAssets.map((fa) => (
                  <tr key={fa.id}>
                    <td className="px-4 py-3 text-slate-500">{fa.purchase_date}</td>
                    <td className="px-4 py-3 font-medium">{fa.asset_name}</td>
                    <td className="px-4 py-3 text-slate-600">{fa.category}</td>
                    <td className="px-4 py-3 text-right font-semibold">{formatINR(fa.purchase_cost)}</td>
                    <td className="px-4 py-3 text-right">{fa.depreciation_pct}%</td>
                    <td className="px-4 py-3 text-right">
                      <button onClick={() => void api.deleteFixedAsset(fa.id).then(loadExtras)} className="text-slate-400 hover:text-rose-600"><Trash2 className="w-4 h-4" /></button>
                    </td>
                  </tr>
                ))}
                {fixedAssets.length === 0 && <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-400">No fixed assets registered yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      ) : tab === 'reminders' ? (
        <div className="space-y-6">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await api.createServiceReminder({
                company_id: company.id,
                party_id: remPartyId || parties[0]?.id,
                item_name: remServiceName,
                due_date: remDueDate,
                notes: remNotes,
              });
              setRemServiceName('');
              setRemNotes('');
              await loadExtras();
            }}
            className="bg-white rounded-xl border border-slate-200 p-5 grid grid-cols-1 md:grid-cols-5 gap-3 items-end"
          >
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Party</label>
              <select value={remPartyId || parties[0]?.id || ''} onChange={(e) => setRemPartyId(Number(e.target.value))} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm">
                {parties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Service / AMC / Renewal</label>
              <input value={remServiceName} onChange={(e) => setRemServiceName(e.target.value)} required placeholder="e.g. Annual AC Service" className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Due Date</label>
              <input type="date" value={remDueDate} onChange={(e) => setRemDueDate(e.target.value)} required className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Notes</label>
              <input value={remNotes} onChange={(e) => setRemNotes(e.target.value)} placeholder="Optional details" className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            </div>
            <button type="submit" className="bg-slate-900 hover:bg-slate-800 text-white px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center justify-center gap-1 cursor-pointer">
              <BellRing className="w-4 h-4" /> Add Reminder
            </button>
          </form>
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr><th className="px-4 py-3">Due Date</th><th className="px-4 py-3">Party</th><th className="px-4 py-3">Service</th><th className="px-4 py-3">Status</th><th className="px-4 py-3 text-right">Actions</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {reminders.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-3 text-slate-600">{r.due_date}</td>
                    <td className="px-4 py-3 font-medium">{r.party_name || 'Party'}</td>
                    <td className="px-4 py-3">{r.item_name}{r.notes ? <span className="block text-xs text-slate-400">{r.notes}</span> : null}</td>
                    <td className="px-4 py-3">
                      <select
                        value={r.status}
                        onChange={(e) => void api.updateServiceReminderStatus(r.id, e.target.value as 'pending' | 'sent' | 'completed').then(loadExtras)}
                        className="border border-slate-200 rounded px-2 py-1 text-xs"
                      >
                        <option value="pending">Pending</option>
                        <option value="sent">Sent</option>
                        <option value="completed">Completed</option>
                      </select>
                    </td>
                    <td className="px-4 py-3 text-right space-x-2">
                      <button
                        onClick={() => {
                          const phone = (r.party_phone || '').replace(/\D/g, '');
                          const tpl = localStorage.getItem('vyparcraft_srv_msg') || 'Hi {party}, reminder for {service} due on {due_date}.';
                          const msg = tpl
                            .replace(/\{party\}/g, r.party_name || 'Customer')
                            .replace(/\{service\}/g, r.item_name)
                            .replace(/\{due_date\}/g, r.due_date);
                          window.open(`https://wa.me/${phone.length === 10 ? `91${phone}` : phone}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener,noreferrer');
                          void api.updateServiceReminderStatus(r.id, 'sent').then(loadExtras);
                        }}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-50 text-emerald-700 text-xs font-medium cursor-pointer"
                      >
                        <MessageSquare className="w-3.5 h-3.5" /> WhatsApp
                      </button>
                      <button onClick={() => void api.deleteServiceReminder(r.id).then(loadExtras)} className="text-slate-400 hover:text-rose-600 cursor-pointer"><Trash2 className="w-4 h-4 inline" /></button>
                    </td>
                  </tr>
                ))}
                {reminders.length === 0 && <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-400">No service reminders scheduled yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const pts = Math.abs(Number(loyPoints));
              await api.createLoyaltyTxn({
                company_id: company.id,
                party_id: loyPartyId || parties[0]?.id,
                points_delta: loyKind === 'earn' ? pts : -pts,
                reason: loyNotes || (loyKind === 'earn' ? 'Manual Earn' : 'Manual Redeem'),
              });
              setLoyPoints('');
              setLoyNotes('');
              await loadExtras();
            }}
            className="bg-white rounded-xl border border-slate-200 p-5 grid grid-cols-1 md:grid-cols-5 gap-3 items-end"
          >
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Customer / Party</label>
              <select value={loyPartyId || parties[0]?.id || ''} onChange={(e) => setLoyPartyId(Number(e.target.value))} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm">
                {parties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Action</label>
              <select value={loyKind} onChange={(e) => setLoyKind(e.target.value as 'earn' | 'redeem')} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm">
                <option value="earn">Earn Points (+)</option>
                <option value="redeem">Redeem Points (-)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Points</label>
              <input type="number" min="1" required value={loyPoints} onChange={(e) => setLoyPoints(e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Notes</label>
              <input value={loyNotes} onChange={(e) => setLoyNotes(e.target.value)} placeholder="e.g. Bill #INV-101" className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            </div>
            <button type="submit" className="bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center justify-center gap-1 cursor-pointer">
              <Gift className="w-4 h-4" /> Record Points
            </button>
          </form>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-100 font-semibold text-sm text-slate-800">Customer Points Balance</div>
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                  <tr><th className="px-4 py-3">Party</th><th className="px-4 py-3 text-right">Balance Pts</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loyaltySummary.map((s) => (
                    <tr key={s.party_id}><td className="px-4 py-3 font-medium">{s.party_name}</td><td className="px-4 py-3 text-right font-bold text-emerald-700">{s.points_balance} pts</td></tr>
                  ))}
                  {loyaltySummary.length === 0 && <tr><td colSpan={2} className="px-4 py-6 text-center text-slate-400">No loyalty balances yet.</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-100 font-semibold text-sm text-slate-800">Points Ledger</div>
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                  <tr><th className="px-4 py-3">Date</th><th className="px-4 py-3">Party</th><th className="px-4 py-3">Type</th><th className="px-4 py-3 text-right">Pts</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loyaltyTxns.map((t) => (
                    <tr key={t.id}>
                      <td className="px-4 py-3 text-slate-500">{t.created_at.slice(0, 10)}</td>
                      <td className="px-4 py-3 font-medium">{t.party_name || 'Party'}</td>
                      <td className="px-4 py-3 uppercase text-xs font-semibold">{t.points_delta >= 0 ? 'earn' : 'redeem'}</td>
                      <td className={`px-4 py-3 text-right font-bold ${t.points_delta >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>{t.points_delta >= 0 ? `+${t.points_delta}` : t.points_delta}</td>
                    </tr>
                  ))}
                  {loyaltyTxns.length === 0 && <tr><td colSpan={4} className="px-4 py-6 text-center text-slate-400">No loyalty transactions yet.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {printPayment && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-xl max-w-md w-full p-6 shadow-xl space-y-4">
            <div className="no-print flex items-center justify-between border-b pb-2">
              <h3 className="font-semibold text-sm text-slate-800">Payment Receipt Voucher</h3>
              <button type="button" onClick={() => setPrintPayment(null)} className="text-slate-400 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="border border-slate-200 rounded-lg p-5 space-y-3 text-sm">
              <div className="flex justify-between items-start border-b pb-3">
                <div>
                  <p className="font-bold text-slate-900">{company.name}</p>
                  <p className="text-xs text-slate-500">GSTIN: {company.gstin || 'Unregistered'}</p>
                </div>
                <span className="px-2 py-0.5 rounded bg-slate-900 text-white text-[10px] font-bold uppercase">
                  {printPayment.payment_type === 'in' ? 'Receipt Voucher' : 'Payment Voucher'}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div><span className="text-slate-500">Voucher No:</span> <strong>{printPayment.payment_no}</strong></div>
                <div className="text-right"><span className="text-slate-500">Date:</span> <strong>{printPayment.payment_date}</strong></div>
                <div><span className="text-slate-500">Party:</span> <strong>{printPayment.party_name}</strong></div>
                <div className="text-right"><span className="text-slate-500">Mode:</span> <strong className="uppercase">{printPayment.mode}</strong></div>
              </div>
              <div className="bg-slate-50 rounded-lg p-3 flex justify-between items-center border border-slate-200">
                <span className="text-xs font-semibold text-slate-600">Amount {printPayment.payment_type === 'in' ? 'Received' : 'Paid'}</span>
                <span className="text-lg font-bold text-slate-900">{formatINR(printPayment.amount)}</span>
              </div>
              {printPayment.reference_no && <p className="text-xs text-slate-500">Ref: {printPayment.reference_no}</p>}
            </div>
            <button
              type="button"
              onClick={() => window.print()}
              className="no-print w-full bg-slate-900 hover:bg-slate-800 text-white py-2 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-4 h-4" /> Print Receipt
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
