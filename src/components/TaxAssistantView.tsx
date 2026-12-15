import React, { useEffect, useMemo, useState } from 'react';
import { Bot, Calculator, Download, Send, Sparkles } from 'lucide-react';
import { api, formatINR } from '../api';
import { computeItrComparison } from '../utils/itr';
import type { Company } from '../types';

interface TaxAssistantViewProps {
  company: Company;
  period: string;
}

interface ChatMessage {
  role: 'user' | 'assistant';
  text: string;
}

const QUICK_PROMPTS = [
  'What is my net GSTR-3B payable?',
  'Check GST scrutiny & ITC errors',
  'Show missing E-Way bills',
  'What are open receivables?',
  'Explain Section 194C / 194J TDS',
  'GSTR-1 & GSTR-3B due dates',
];

export function TaxAssistantView({ company, period }: TaxAssistantViewProps) {
  const [subTab, setSubTab] = useState<'chat' | 'itr4'>('chat');
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: 'assistant',
      text: `Hello! I am the offline-first **VyparCraft Tax Assistant** for **${company.name}** (${period}). Ask me about your live GST payable, scrutiny alerts, E-Way bills, ITC, or Indian TDS/GST rules.`,
    },
  ]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);

  // ITR-4 Sugam / 44AD / 44ADA state
  const [scheme, setScheme] = useState<'44AD' | '44ADA' | 'regular'>('44AD');
  const [digitalTurnover, setDigitalTurnover] = useState('0');
  const [cashTurnover, setCashTurnover] = useState('0');
  const [otherIncome, setOtherIncome] = useState('0');
  const [regularProfit, setRegularProfit] = useState('0');
  const [deductions, setDeductions] = useState('150000');
  const [age, setAge] = useState('35');
  const [tdsPaid, setTdsPaid] = useState('0');
  const [advanceTax, setAdvanceTax] = useState('0');

  useEffect(() => {
    let cancelled = false;
    void Promise.all([api.getFinancialReports(company.id), api.getPayments(company.id), api.getOtherIncomes(company.id)]).then(([fin, pays, incs]) => {
      if (cancelled) return;
      const totalSales = fin.pnl.sales_revenue || 0;
      const cashReceipts = pays.filter((p) => p.payment_type === 'in' && p.mode === 'cash').reduce((s, p) => s + p.amount, 0);
      const cashPart = Math.min(totalSales, cashReceipts);
      const digitalPart = Math.max(0, totalSales - cashPart);
      const tcsSum = (fin.tcs_report || []).reduce((s, r) => s + r.tax_amount, 0);
      const otherIncSum = incs.reduce((s, x) => s + x.amount, 0);
      setDigitalTurnover(String(Math.round(digitalPart)));
      setCashTurnover(String(Math.round(cashPart)));
      setOtherIncome(String(Math.round(otherIncSum)));
      setRegularProfit(String(Math.max(0, Math.round(fin.pnl.net_profit || 0))));
      setTdsPaid(String(Math.round(tcsSum)));
    });
    return () => {
      cancelled = true;
    };
  }, [company.id]);

  const itrResult = useMemo(
    () =>
      computeItrComparison({
        scheme,
        digitalTurnover: Number(digitalTurnover) || 0,
        cashTurnover: Number(cashTurnover) || 0,
        otherIncome: Number(otherIncome) || 0,
        regularNetProfit: Number(regularProfit) || 0,
        deductions80C_80D: Number(deductions) || 0,
        age: Number(age) || 35,
        tdsTcsPaid: Number(tdsPaid) || 0,
        advanceTaxPaid: Number(advanceTax) || 0,
      }),
    [scheme, digitalTurnover, cashTurnover, otherIncome, regularProfit, deductions, age, tdsPaid, advanceTax],
  );

  const exportItrJson = () => {
    const payload = {
      form: 'ITR-4 (Sugam) Summary',
      assessment_year: '2026-27',
      company: { name: company.name, gstin: company.gstin, state_code: company.state_code },
      scheme,
      turnover: { digital: Number(digitalTurnover) || 0, cash: Number(cashTurnover) || 0, total: itrResult.totalTurnover },
      presumptive_profit: itrResult.presumptiveProfit,
      other_income: Number(otherIncome) || 0,
      comparison: itrResult,
      generated_at: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vyparcraft-itr4-${company.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const sendQuestion = async (q: string) => {
    const trimmed = q.trim();
    if (!trimmed || busy) return;
    setMessages((prev) => [...prev, { role: 'user', text: trimmed }]);
    setInput('');
    setBusy(true);
    try {
      const res = await api.askTaxAssistant(company.id, period, trimmed);
      setMessages((prev) => [...prev, { role: 'assistant', text: res.answer }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5 max-w-4xl">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <Sparkles className="w-6 h-6 text-rose-600" /> Smart Tax &amp; GST Assistant
          </h2>
          <p className="text-sm text-slate-500">Live inspection of {company.name}&apos;s books + statutory GST/TDS &amp; ITR-4 planner (works 100% offline)</p>
        </div>
        <div className="inline-flex bg-slate-100 rounded-lg p-1 text-xs font-medium">
          <button
            type="button"
            onClick={() => setSubTab('chat')}
            className={`px-3 py-1.5 rounded-md cursor-pointer ${subTab === 'chat' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
          >
            <Bot className="w-3.5 h-3.5 inline mr-1" /> Tax Assistant
          </button>
          <button
            type="button"
            onClick={() => setSubTab('itr4')}
            className={`px-3 py-1.5 rounded-md cursor-pointer ${subTab === 'itr4' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
          >
            <Calculator className="w-3.5 h-3.5 inline mr-1" /> Income Tax (ITR-4)
          </button>
        </div>
      </div>

      {subTab === 'chat' ? (
        <>
          <div className="flex flex-wrap gap-2">
        {QUICK_PROMPTS.map((p) => (
          <button
            key={p}
            onClick={() => void sendQuestion(p)}
            className="text-xs bg-white hover:bg-rose-50 text-slate-700 hover:text-rose-700 border border-slate-200 px-3 py-1.5 rounded-full font-medium transition-colors"
          >
            {p}
          </button>
        ))}
      </div>

      <div className="bg-white rounded-xl border border-slate-200 shadow-xs flex flex-col h-110">
        <div className="flex-1 p-5 overflow-y-auto space-y-4">
          {messages.map((m, idx) => (
            <div key={idx} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-4/5 rounded-xl px-4 py-3 text-sm whitespace-pre-line ${
                  m.role === 'user' ? 'bg-rose-600 text-white' : 'bg-slate-100 text-slate-800'
                }`}
              >
                {m.role === 'assistant' && (
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase text-slate-500 mb-1">
                    <Bot className="w-3.5 h-3.5 text-rose-600" /> Tax Assistant
                  </div>
                )}
                {m.text}
              </div>
            </div>
          ))}
        </div>

        <form
          onSubmit={(e: React.FormEvent) => {
            e.preventDefault();
            void sendQuestion(input);
          }}
          className="p-3 border-t border-slate-200 flex gap-2"
        >
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about GSTR-3B payable, scrutiny errors, missing E-Way bills, TDS 194C/194J..."
            className="flex-1 border border-slate-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-rose-500"
          />
          <button
            type="submit"
            disabled={busy}
            className="bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center gap-1.5"
          >
            <Send className="w-4 h-4" /> Ask
          </button>
        </form>
      </div>
        </>
      ) : (
        <div className="space-y-5">
          <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-bold text-slate-900">ITR-4 (Sugam) &amp; Old vs New Regime Tax Planner</h3>
                <p className="text-xs text-slate-500">Pre-filled from live VyparCraft turnover &amp; P&amp;L. Includes Budget 2025 ₹12L Sec 87A rebate, 4% Cess, and 234B/234C interest.</p>
              </div>
              <button
                type="button"
                onClick={exportItrJson}
                className="inline-flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 text-white px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" /> Export ITR-4 JSON
              </button>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
              <div>
                <label className="block font-medium text-slate-600 mb-1">Tax Scheme</label>
                <select value={scheme} onChange={(e) => setScheme(e.target.value as '44AD' | '44ADA' | 'regular')} className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5">
                  <option value="44AD">Sec 44AD (Business 6%/8%)</option>
                  <option value="44ADA">Sec 44ADA (Profession 50%)</option>
                  <option value="regular">Regular Books (Net Profit)</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">Digital / Bank Turnover (₹)</label>
                <input type="number" value={digitalTurnover} onChange={(e) => setDigitalTurnover(e.target.value)} className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5" />
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">Cash Turnover (₹)</label>
                <input type="number" value={cashTurnover} onChange={(e) => setCashTurnover(e.target.value)} className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5" />
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">{scheme === 'regular' ? 'Book Net Profit (₹)' : 'Other Income (₹)'}</label>
                <input
                  type="number"
                  value={scheme === 'regular' ? regularProfit : otherIncome}
                  onChange={(e) => (scheme === 'regular' ? setRegularProfit(e.target.value) : setOtherIncome(e.target.value))}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">80C / 80D Deductions (Old)</label>
                <input type="number" value={deductions} onChange={(e) => setDeductions(e.target.value)} className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5" />
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">Taxpayer Age</label>
                <input type="number" value={age} onChange={(e) => setAge(e.target.value)} className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5" />
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">TDS / TCS Paid (₹)</label>
                <input type="number" value={tdsPaid} onChange={(e) => setTdsPaid(e.target.value)} className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5" />
              </div>
              <div>
                <label className="block font-medium text-slate-600 mb-1">Advance Tax Paid (₹)</label>
                <input type="number" value={advanceTax} onChange={(e) => setAdvanceTax(e.target.value)} className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5" />
              </div>
            </div>
          </div>

          <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 text-xs text-emerald-900 flex flex-wrap items-center justify-between gap-2">
            <span>
              Presumptive / Taxable Business Profit: <strong>{formatINR(itrResult.presumptiveProfit)}</strong> on Turnover <strong>{formatINR(itrResult.totalTurnover)}</strong>
            </span>
            <span>
              Recommended: <strong className="uppercase">{itrResult.recommended} Regime</strong> (Saves {formatINR(itrResult.savings)})
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
            {([
              ['New Regime (115BAC)', itrResult.newRegime, itrResult.recommended === 'new'],
              ['Old Regime', itrResult.oldRegime, itrResult.recommended === 'old'],
            ] as const).map(([title, r, isBest]) => (
              <div key={title} className={`bg-white rounded-xl border p-5 space-y-2 ${isBest ? 'border-emerald-500 ring-1 ring-emerald-200' : 'border-slate-200'}`}>
                <div className="flex items-center justify-between">
                  <h4 className="font-bold text-slate-900">{title}</h4>
                  {isBest && <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold uppercase">Better</span>}
                </div>
                <div className="flex justify-between text-xs"><span className="text-slate-500">Taxable Income</span><span>{formatINR(r.taxableIncome)}</span></div>
                <div className="flex justify-between text-xs"><span className="text-slate-500">Slab Tax</span><span>{formatINR(r.slabTax)}</span></div>
                <div className="flex justify-between text-xs"><span className="text-slate-500">Sec 87A Rebate</span><span className="text-emerald-700">- {formatINR(r.rebate87A)}</span></div>
                <div className="flex justify-between text-xs"><span className="text-slate-500">4% Health &amp; Edu Cess</span><span>{formatINR(r.cess4Pct)}</span></div>
                <div className="flex justify-between text-xs"><span className="text-slate-500">234B / 234C Interest</span><span>{formatINR(r.interest234B + r.interest234C)}</span></div>
                <div className="flex justify-between font-bold border-t pt-2"><span>Net Tax Payable</span><span>{formatINR(r.netPayable)}</span></div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
