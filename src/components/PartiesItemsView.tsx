import React, { useEffect, useState } from 'react';
import { Barcode, Bell, BookOpen, Plus, Printer, Search, Trash2, X } from 'lucide-react';
import { api, formatINR } from '../api';
import { BarcodeSvg } from './BarcodeQr';
import { suggestGstRate } from '../utils/hsnRates';
import { getCompanyNumPref } from '../utils/appPrefs';
import type { Company, GstTreatment, Item, Party, PartyLedgerEntry, PartyType } from '../types';

interface PartiesViewProps {
  company: Company;
  parties: Party[];
  states: Array<{ code: string; name: string }>;
  searchQuery?: string;
  quickAddSeq?: number;
  onRefresh: () => Promise<void>;
}

export function PartiesView({ company, parties, states, searchQuery = '', quickAddSeq = 0, onRefresh }: PartiesViewProps) {
  const [showAdd, setShowAdd] = useState(false);

  useEffect(() => {
    if (quickAddSeq > 0) setShowAdd(true);
  }, [quickAddSeq]);
  const [showBulkWa, setShowBulkWa] = useState(false);
  const [waSelected, setWaSelected] = useState<number[]>([]);
  const [waTemplate, setWaTemplate] = useState(
    () => localStorage.getItem('vyparcraft_msg_rem') || 'Namaste {party}, gentle payment reminder from {company}. Please share payment confirmation at your convenience.',
  );
  const [waCopied, setWaCopied] = useState(false);
  const [localQ, setLocalQ] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(parties[0]?.id ?? null);
  const [name, setName] = useState('');
  const [type, setType] = useState<PartyType>('customer');
  const [gstin, setGstin] = useState('');
  const [gstTreatment, setGstTreatment] = useState<GstTreatment>('registered');
  const [stateCode, setStateCode] = useState(company.state_code);
  const [phone, setPhone] = useState('');
  const [error, setError] = useState('');
  const [ledgerData, setLedgerData] = useState<{ party: Party; ledger: PartyLedgerEntry[]; closing_balance: number } | null>(null);

  const q = (localQ || searchQuery).trim().toLowerCase();
  const filtered = parties.filter((p) => !q || p.name.toLowerCase().includes(q) || p.gstin.toLowerCase().includes(q));
  const selectedParty = filtered.find((p) => p.id === selectedId) ?? filtered[0] ?? null;

  useEffect(() => {
    if (!selectedParty) {
      setLedgerData(null);
      return;
    }
    let cancelled = false;
    void api.getPartyLedger(selectedParty.id).then((d) => {
      if (!cancelled) setLedgerData(d);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedParty?.id]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const st = states.find((s) => s.code === stateCode);
      const created = await api.createParty({
        company_id: company.id,
        name,
        type,
        gstin,
        gst_treatment: gstTreatment,
        state_code: stateCode,
        state_name: st?.name ?? '',
        phone,
      });
      setName('');
      setGstin('');
      setPhone('');
      setShowAdd(false);
      await onRefresh();
      setSelectedId(created.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error adding party');
    }
  };

  const handleDelete = async (id: number) => {
    setError('');
    try {
      await api.deleteParty(id);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cannot delete party');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-bold text-slate-900">Parties</h2>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setWaSelected(filtered.map((p) => p.id));
              setShowBulkWa(true);
            }}
            className="inline-flex items-center gap-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 px-3.5 py-1.5 rounded-full text-xs font-semibold"
          >
            <Bell className="w-3.5 h-3.5" /> WhatsApp Connect
          </button>
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex items-center gap-1.5 bg-rose-600 hover:bg-rose-700 text-white px-4 py-1.5 rounded-full text-xs font-semibold shadow-xs"
          >
            <Plus className="w-3.5 h-3.5" /> Add Party
          </button>
        </div>
      </div>

      {showBulkWa && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-xl max-w-xl w-full p-6 shadow-xl space-y-4 max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b pb-3">
              <div>
                <h3 className="font-bold text-slate-900">WhatsApp Connect — Bulk Payment Reminders</h3>
                <p className="text-xs text-slate-500">Select parties, customize template, and copy or send via WhatsApp</p>
              </div>
              <button type="button" onClick={() => setShowBulkWa(false)} className="text-slate-400 hover:text-slate-600"><X className="w-5 h-5" /></button>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Message Template ({'{party}'}, {'{company}'})</label>
              <textarea
                rows={2}
                value={waTemplate}
                onChange={(e) => setWaTemplate(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div className="border border-slate-200 rounded-lg max-h-56 overflow-y-auto divide-y divide-slate-100">
              {filtered.map((p) => {
                const checked = waSelected.includes(p.id);
                const msg = waTemplate.replace(/\{party\}/g, p.name).replace(/\{company\}/g, company.name);
                const ph = p.phone.replace(/\D/g, '');
                return (
                  <div key={p.id} className="px-3 py-2 flex items-center justify-between text-xs gap-2">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setWaSelected((prev) =>
                            e.target.checked ? [...prev, p.id] : prev.filter((id) => id !== p.id),
                          )
                        }
                      />
                      <span className="font-medium text-slate-900">{p.name}</span>
                      <span className="text-slate-400">{p.phone || 'No phone'}</span>
                    </label>
                    <a
                      href={`https://wa.me/${ph.length === 10 ? `91${ph}` : ph}?text=${encodeURIComponent(msg)}`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-emerald-700 font-semibold hover:underline shrink-0"
                    >
                      Send WA →
                    </a>
                  </div>
                );
              })}
            </div>
            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                onClick={() => {
                  const bundle = filtered
                    .filter((p) => waSelected.includes(p.id))
                    .map((p) => `${p.name}: ${waTemplate.replace(/\{party\}/g, p.name).replace(/\{company\}/g, company.name)}`)
                    .join('\n\n');
                  void navigator.clipboard?.writeText(bundle);
                  setWaCopied(true);
                  setTimeout(() => setWaCopied(false), 2000);
                }}
                className="bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 rounded-lg text-xs font-semibold"
              >
                {waCopied ? 'Copied All Reminders!' : `Copy ${waSelected.length} Reminders`}
              </button>
              <button type="button" onClick={() => setShowBulkWa(false)} className="text-xs text-slate-500 hover:text-slate-800">Close</button>
            </div>
          </div>
        </div>
      )}

      {error && <div className="p-3 rounded-lg bg-rose-50 text-rose-700 text-sm">{error}</div>}

      {showAdd && (
        <form onSubmit={handleAdd} className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs grid grid-cols-1 md:grid-cols-6 gap-3 items-end">
          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-slate-600 mb-1">Party Name</label>
            <input value={name} onChange={(e) => setName(e.target.value)} required placeholder="e.g. Bharat Traders" className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Type</label>
            <select value={type} onChange={(e) => setType(e.target.value as PartyType)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm">
              <option value="customer">Customer</option>
              <option value="supplier">Supplier</option>
              <option value="both">Both</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">GSTIN</label>
            <input value={gstin} onChange={(e) => setGstin(e.target.value.toUpperCase())} placeholder="29AABCU9603R1ZM" className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm uppercase" />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">State</label>
            <select value={stateCode} onChange={(e) => setStateCode(e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm">
              {states.map((s) => (
                <option key={s.code} value={s.code}>{s.code} - {s.name}</option>
              ))}
            </select>
          </div>
          <div className="flex gap-2">
            <select value={gstTreatment} onChange={(e) => setGstTreatment(e.target.value as GstTreatment)} className="w-full border border-slate-300 rounded-lg px-2 py-2 text-sm">
              <option value="registered">Registered</option>
              <option value="unregistered">Unregistered</option>
              <option value="composition">Composition</option>
              <option value="sez">SEZ</option>
            </select>
            <button type="submit" className="bg-rose-600 hover:bg-rose-700 text-white px-3 py-2 rounded-lg text-sm font-medium shrink-0 inline-flex items-center gap-1">
              <Plus className="w-4 h-4" /> Save
            </button>
          </div>
        </form>
      )}

      {/* VyaparApp Master-Detail Split-Pane */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 min-h-[68vh]">
        {/* Left Party List */}
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden flex flex-col">
          <div className="p-3 border-b border-slate-200">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={localQ}
                onChange={(e) => setLocalQ(e.target.value)}
                placeholder="Search Party Name"
                className="w-full pl-8 pr-3 py-1.5 border border-slate-200 rounded-full text-xs bg-slate-50 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 px-4 py-2 bg-slate-50 text-[11px] font-semibold uppercase text-slate-500 border-b border-slate-200">
            <span>Party Name</span>
            <span className="text-right">Type</span>
          </div>
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
            {filtered.map((p) => {
              const active = selectedParty?.id === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSelectedId(p.id)}
                  className={`w-full px-4 py-3 flex items-center justify-between text-left text-xs transition-colors ${
                    active ? 'bg-blue-50/80 text-slate-900 font-semibold' : 'hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <span className="truncate">{p.name}</span>
                  <span className="capitalize text-[11px] text-slate-500">{p.type}</span>
                </button>
              );
            })}
            {filtered.length === 0 && (
              <div className="p-6 text-center text-xs text-slate-400">No parties found.</div>
            )}
          </div>
        </div>

        {/* Right Selected Party Detail & Transactions */}
        <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 overflow-hidden flex flex-col">
          {selectedParty ? (
            <>
              <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-slate-50/50">
                <div>
                  <h3 className="font-bold text-base text-slate-900">{selectedParty.name}</h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    GSTIN: <span className="font-mono">{selectedParty.gstin || 'Unregistered'}</span> • {selectedParty.state_code} - {selectedParty.state_name} • {selectedParty.gst_treatment}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {ledgerData && (
                    <span className="px-3 py-1 rounded-full bg-emerald-50 text-emerald-700 text-xs font-bold">
                      Balance: {formatINR(ledgerData.closing_balance)}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      const msg = `Namaste ${selectedParty.name}, gentle payment reminder from ${company.name}. Please share your payment confirmation at your convenience.`;
                      void navigator.clipboard?.writeText(msg);
                      const ph = selectedParty.phone.replace(/\D/g, '');
                      if (ph) window.open(`https://wa.me/${ph.length === 10 ? `91${ph}` : ph}?text=${encodeURIComponent(msg)}`, '_blank');
                    }}
                    title="Send / Copy Payment Reminder"
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 text-xs font-semibold"
                  >
                    <Bell className="w-3.5 h-3.5" /> Remind
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(selectedParty.id)}
                    title="Delete Party"
                    className="p-1.5 rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="px-4 py-2.5 border-b border-slate-100 flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                  <BookOpen className="w-3.5 h-3.5 text-blue-600" /> Transactions &amp; Ledger
                </span>
              </div>

              <div className="flex-1 overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-500 uppercase border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-2.5">Date</th>
                      <th className="px-4 py-2.5">Ref</th>
                      <th className="px-4 py-2.5">Particulars</th>
                      <th className="px-4 py-2.5 text-right">Debit</th>
                      <th className="px-4 py-2.5 text-right">Credit</th>
                      <th className="px-4 py-2.5 text-right">Balance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {ledgerData?.ledger.map((row, i) => (
                      <tr key={i} className="hover:bg-slate-50">
                        <td className="px-4 py-2.5 text-slate-500">{row.date}</td>
                        <td className="px-4 py-2.5 font-mono">{row.ref}</td>
                        <td className="px-4 py-2.5">{row.notes}</td>
                        <td className="px-4 py-2.5 text-right">{row.debit ? formatINR(row.debit) : '—'}</td>
                        <td className="px-4 py-2.5 text-right">{row.credit ? formatINR(row.credit) : '—'}</td>
                        <td className="px-4 py-2.5 text-right font-semibold">{formatINR(row.balance)}</td>
                      </tr>
                    ))}
                    {(!ledgerData || ledgerData.ledger.length === 0) && (
                      <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-400">No transactions for this party yet.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center text-xs text-slate-400">
              Select a party on the left or click + Add Party.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

interface ItemsViewProps {
  company: Company;
  items: Item[];
  searchQuery?: string;
  quickAddSeq?: number;
  onRefresh: () => Promise<void>;
}

export function ItemsView({ company, items, searchQuery = '', quickAddSeq = 0, onRefresh }: ItemsViewProps) {
  const [itemTab, setItemTab] = useState<'PRODUCTS' | 'SERVICES' | 'CATEGORY' | 'BULK_EDIT'>('PRODUCTS');
  const [bulkDrafts, setBulkDrafts] = useState<Record<number, { sale_price: number; purchase_price: number; gst_rate: number; min_stock: number }>>({});
  const [bulkSavedMsg, setBulkSavedMsg] = useState('');
  const [showAdd, setShowAdd] = useState(false);

  useEffect(() => {
    if (quickAddSeq > 0) setShowAdd(true);
  }, [quickAddSeq]);
  const [localQ, setLocalQ] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(items[0]?.id ?? null);
  const [name, setName] = useState('');
  const [hsnSac, setHsnSac] = useState(() => localStorage.getItem('vyparcraft_default_hsn') || '8471');
  const [salePrice, setSalePrice] = useState('1000');
  const [purchasePrice, setPurchasePrice] = useState('750');
  const [gstRate, setGstRate] = useState('18');
  const [stockQty, setStockQty] = useState('10');
  const [barcodeItem, setBarcodeItem] = useState<Item | null>(null);

  const q = (localQ || searchQuery).trim().toLowerCase();
  const tabFiltered = items.filter((it) => {
    if (itemTab === 'SERVICES') return it.hsn_sac.startsWith('99');
    if (itemTab === 'PRODUCTS') return !it.hsn_sac.startsWith('99');
    return true;
  });
  const filtered = tabFiltered.filter((it) => !q || it.name.toLowerCase().includes(q) || it.hsn_sac.toLowerCase().includes(q));
  const selectedItem = filtered.find((it) => it.id === selectedId) ?? filtered[0] ?? null;

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const created = await api.createItem({
      company_id: company.id,
      name,
      hsn_sac: hsnSac,
      sale_price: Number(salePrice),
      purchase_price: Number(purchasePrice),
      gst_rate: Number(gstRate),
      stock_qty: Number(stockQty),
      min_stock: Math.max(0, getCompanyNumPref('vyparcraft_item_low_stock', 5, company.id)),
    });
    setName('');
    setShowAdd(false);
    await onRefresh();
    setSelectedId(created.id);
  };

  return (
    <div className="space-y-4">
      {/* VyaparApp PRODUCTS | SERVICES | CATEGORY top tab bar */}
      <div className="bg-white rounded-xl border border-slate-200 px-4 flex flex-wrap items-center justify-between">
        <div className="flex gap-6">
          {(['PRODUCTS', 'SERVICES', 'CATEGORY', 'BULK_EDIT'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => {
                setItemTab(t);
                if (t === 'BULK_EDIT') {
                  const next: Record<number, { sale_price: number; purchase_price: number; gst_rate: number; min_stock: number }> = {};
                  for (const it of items) {
                    next[it.id] = { sale_price: it.sale_price, purchase_price: it.purchase_price, gst_rate: it.gst_rate, min_stock: it.min_stock };
                  }
                  setBulkDrafts(next);
                  setBulkSavedMsg('');
                }
              }}
              className={`py-3 text-xs font-bold tracking-wider border-b-2 transition-colors ${
                itemTab === t ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              {t.replace('_', ' ')}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setShowAdd((v) => !v)}
          className="my-2 inline-flex items-center gap-1.5 bg-amber-500 hover:bg-amber-600 text-white px-4 py-1.5 rounded-lg text-xs font-semibold shadow-xs"
        >
          <Plus className="w-3.5 h-3.5" /> Add Item
        </button>
      </div>

      {showAdd && (
        <form onSubmit={handleAdd} className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs grid grid-cols-1 md:grid-cols-7 gap-3 items-end">
          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-slate-600 mb-1">Item / Service Name</label>
            <input value={name} onChange={(e) => setName(e.target.value)} required placeholder="e.g. Receipt Paper" className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">HSN / SAC</label>
            <input
              value={hsnSac}
              onChange={(e) => {
                const v = e.target.value;
                setHsnSac(v);
                const hit = suggestGstRate(v);
                if (hit) setGstRate(String(hit.rate));
              }}
              required
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
            />
            {(() => {
              const hit = suggestGstRate(hsnSac);
              return hit ? (
                <p className="text-[10px] text-emerald-700 mt-0.5 truncate" title={hit.label}>
                  Auto {hit.rate}% • {hit.label}
                </p>
              ) : null;
            })()}
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Sale ₹</label>
            <input type="number" value={salePrice} onChange={(e) => setSalePrice(e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Purchase ₹</label>
            <input type="number" value={purchasePrice} onChange={(e) => setPurchasePrice(e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">GST %</label>
            <select value={gstRate} onChange={(e) => setGstRate(e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm">
              {[0, 5, 12, 18, 28].map((r) => (
                <option key={r} value={r}>{r}%</option>
              ))}
            </select>
          </div>
          <div className="flex gap-2">
            <div className="w-full">
              <label className="block text-xs font-medium text-slate-600 mb-1">Stock</label>
              <input type="number" value={stockQty} onChange={(e) => setStockQty(e.target.value)} className="w-full border border-slate-300 rounded-lg px-2 py-2 text-sm" />
            </div>
            <button type="submit" className="bg-rose-600 hover:bg-rose-700 text-white px-3 py-2 rounded-lg text-sm font-medium shrink-0 self-end inline-flex items-center gap-1">
              <Plus className="w-4 h-4" /> Save
            </button>
          </div>
        </form>
      )}

      {itemTab === 'BULK_EDIT' ? (
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Bulk Item Price, GST &amp; Min-Stock Editor</h3>
              <p className="text-xs text-slate-500">Edit multiple items in one grid and save all changes together</p>
            </div>
            <div className="flex items-center gap-3">
              {bulkSavedMsg && <span className="text-xs font-semibold text-emerald-700">{bulkSavedMsg}</span>}
              <button
                type="button"
                onClick={async () => {
                  const updates = items.map((it) => ({
                    id: it.id,
                    ...(bulkDrafts[it.id] ?? { sale_price: it.sale_price, purchase_price: it.purchase_price, gst_rate: it.gst_rate, min_stock: it.min_stock }),
                  }));
                  const res = await api.bulkUpdateItems(company.id, updates);
                  setBulkSavedMsg(`Updated ${res.updated} items`);
                  await onRefresh();
                }}
                className="bg-rose-600 hover:bg-rose-700 text-white px-4 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
              >
                Save All Changes
              </button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
                <tr><th className="px-4 py-3">Item</th><th className="px-4 py-3">HSN/SAC</th><th className="px-4 py-3 text-right">Sale ₹</th><th className="px-4 py-3 text-right">Purchase ₹</th><th className="px-4 py-3 text-right">GST %</th><th className="px-4 py-3 text-right">Min Stock</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((it) => {
                  const d = bulkDrafts[it.id] ?? { sale_price: it.sale_price, purchase_price: it.purchase_price, gst_rate: it.gst_rate, min_stock: it.min_stock };
                  return (
                    <tr key={it.id}>
                      <td className="px-4 py-2 font-medium text-slate-800">{it.name}</td>
                      <td className="px-4 py-2 font-mono text-xs text-slate-500">{it.hsn_sac}</td>
                      <td className="px-4 py-2 text-right">
                        <input type="number" value={d.sale_price} onChange={(e) => setBulkDrafts((p) => ({ ...p, [it.id]: { ...d, sale_price: Number(e.target.value) } }))} className="w-24 text-right border border-slate-200 rounded px-2 py-1 text-xs" />
                      </td>
                      <td className="px-4 py-2 text-right">
                        <input type="number" value={d.purchase_price} onChange={(e) => setBulkDrafts((p) => ({ ...p, [it.id]: { ...d, purchase_price: Number(e.target.value) } }))} className="w-24 text-right border border-slate-200 rounded px-2 py-1 text-xs" />
                      </td>
                      <td className="px-4 py-2 text-right">
                        <select value={d.gst_rate} onChange={(e) => setBulkDrafts((p) => ({ ...p, [it.id]: { ...d, gst_rate: Number(e.target.value) } }))} className="border border-slate-200 rounded px-2 py-1 text-xs">
                          {[0, 5, 12, 18, 28].map((r) => <option key={r} value={r}>{r}%</option>)}
                        </select>
                      </td>
                      <td className="px-4 py-2 text-right">
                        <input type="number" value={d.min_stock} onChange={(e) => setBulkDrafts((p) => ({ ...p, [it.id]: { ...d, min_stock: Number(e.target.value) } }))} className="w-20 text-right border border-slate-200 rounded px-2 py-1 text-xs" />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
      /* VyaparApp Master-Detail Split-Pane */
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 min-h-[65vh]">
        {/* Left Item List */}
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden flex flex-col">
          <div className="p-3 border-b border-slate-200">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={localQ}
                onChange={(e) => setLocalQ(e.target.value)}
                placeholder="Search Item or HSN/SAC..."
                className="w-full pl-8 pr-3 py-1.5 border border-slate-200 rounded-full text-xs bg-slate-50 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 px-4 py-2 bg-slate-50 text-[11px] font-semibold uppercase text-slate-500 border-b border-slate-200">
            <span>Item</span>
            <span className="text-right">Quantity</span>
          </div>
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
            {filtered.map((it) => {
              const active = selectedItem?.id === it.id;
              return (
                <button
                  key={it.id}
                  type="button"
                  onClick={() => setSelectedId(it.id)}
                  className={`w-full px-4 py-3 flex items-center justify-between text-left text-xs transition-colors ${
                    active ? 'bg-blue-50/80 text-slate-900 font-semibold' : 'hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <span className="truncate">{it.name}</span>
                  <span className={`font-semibold ${it.stock_qty <= it.min_stock ? 'text-rose-600' : 'text-emerald-600'}`}>
                    {it.stock_qty}
                  </span>
                </button>
              );
            })}
            {filtered.length === 0 && (
              <div className="p-6 text-center text-xs text-slate-400">
                No {itemTab.toLowerCase()} found.
              </div>
            )}
          </div>
        </div>

        {/* Right Item Detail Card */}
        <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 p-5 space-y-5">
          {selectedItem ? (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
                <div>
                  <h3 className="text-base font-bold uppercase text-slate-900">{selectedItem.name}</h3>
                  <p className="text-xs text-slate-500 mt-1">
                    SKU: <span className="font-mono">{selectedItem.sku}</span> • HSN/SAC: <span className="font-mono font-semibold">{selectedItem.hsn_sac}</span> • GST: {selectedItem.gst_rate}%
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setBarcodeItem(selectedItem)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700"
                  >
                    <Barcode className="w-3.5 h-3.5" /> Barcode Label
                  </button>
                  <div className="inline-flex items-center rounded-lg bg-blue-600 text-white text-xs font-semibold overflow-hidden">
                    <button
                      type="button"
                      onClick={() => void api.adjustStock(selectedItem.id, -1).then(onRefresh)}
                      className="px-2.5 py-1.5 hover:bg-blue-700"
                    >
                      -
                    </button>
                    <span className="px-2.5 py-1.5 border-x border-blue-500">ADJUST ITEM</span>
                    <button
                      type="button"
                      onClick={() => void api.adjustStock(selectedItem.id, 1).then(onRefresh)}
                      className="px-2.5 py-1.5 hover:bg-blue-700"
                    >
                      +
                    </button>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-100">
                  <span className="text-slate-500 uppercase">Sale Price</span>
                  <p className="text-base font-bold text-emerald-600 mt-1">{formatINR(selectedItem.sale_price)}</p>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-100">
                  <span className="text-slate-500 uppercase">Purchase Price</span>
                  <p className="text-base font-bold text-slate-800 mt-1">{formatINR(selectedItem.purchase_price)}</p>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-100">
                  <span className="text-slate-500 uppercase">Stock Quantity</span>
                  <p className={`text-base font-bold mt-1 ${selectedItem.stock_qty <= selectedItem.min_stock ? 'text-rose-600' : 'text-emerald-600'}`}>
                    {selectedItem.stock_qty} {selectedItem.unit}
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-100">
                  <span className="text-slate-500 uppercase">Stock Value</span>
                  <p className="text-base font-bold text-slate-900 mt-1">
                    {formatINR(selectedItem.stock_qty * selectedItem.purchase_price)}
                  </p>
                </div>
              </div>

              {itemTab === 'CATEGORY' && (
                <div className="pt-2 border-t border-slate-100 space-y-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">GST Slab &amp; Category Summary</h4>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                    {[0, 5, 12, 18, 28]
                      .map((slab) => {
                        const group = items.filter((x) => Number(x.gst_rate) === slab);
                        if (group.length === 0) return null;
                        const val = group.reduce((s, x) => s + x.stock_qty * x.purchase_price, 0);
                        return (
                          <div key={slab} className="p-3 rounded-lg bg-blue-50/50 border border-blue-100">
                            <p className="font-bold text-slate-800">{slab}% GST Category</p>
                            <p className="text-slate-500 mt-0.5">{group.length} items • {formatINR(val)}</p>
                          </div>
                        );
                      })}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="h-full flex items-center justify-center text-xs text-slate-400">
              Select an item on the left or click + Add Item.
            </div>
          )}
        </div>
      </div>
      )}

      {barcodeItem && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-xl max-w-sm w-full p-6 shadow-xl space-y-4 text-center">
            <div className="no-print flex items-center justify-between border-b pb-2">
              <h3 className="font-semibold text-sm">Barcode Label</h3>
              <button onClick={() => setBarcodeItem(null)} className="text-slate-400 hover:text-slate-600"><X className="w-4 h-4" /></button>
            </div>
            <div className="space-y-1">
              <p className="font-bold text-slate-900 text-sm">{barcodeItem.name}</p>
              <p className="text-xs text-slate-500">MRP: {formatINR(barcodeItem.sale_price)} (Incl. {barcodeItem.gst_rate}% GST)</p>
              <div className="pt-2 flex justify-center">
                <BarcodeSvg code={barcodeItem.sku} />
              </div>
            </div>
            <button
              onClick={() => window.print()}
              className="no-print w-full bg-slate-900 hover:bg-slate-800 text-white py-2 rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1.5"
            >
              <Printer className="w-4 h-4" /> Print Label
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
