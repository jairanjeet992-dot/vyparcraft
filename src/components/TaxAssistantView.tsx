import React, { useState } from 'react';
import { Bot, Send, Sparkles } from 'lucide-react';
import { api } from '../api';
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
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: 'assistant',
      text: `Hello! I am the offline-first **VyparCraft Tax Assistant** for **${company.name}** (${period}). Ask me about your live GST payable, scrutiny alerts, E-Way bills, ITC, or Indian TDS/GST rules.`,
    },
  ]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);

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
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <Sparkles className="w-6 h-6 text-rose-600" /> Smart Tax &amp; GST Assistant
          </h2>
          <p className="text-sm text-slate-500">Live inspection of {company.name}&apos;s books + statutory GST/TDS guide (works 100% offline)</p>
        </div>
      </div>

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
                className={`max-w-[80%] rounded-xl px-4 py-3 text-sm whitespace-pre-line ${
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
    </div>
  );
}
