import React, { useState } from 'react';
import { ArrowRightCircle, Plus, Printer } from 'lucide-react';
import { api, formatINR } from '../api';
import type { Company, Estimate, Item, Party } from '../types';

interface EstimatesViewProps {
  company: Company;
  parties: Party[];
  items: Item[];
  estimates: Estimate[];
  onRefresh: () => Promise<void>;
  onConverted: () => void;
}

export function EstimatesView({
  company,
  parties,
  items,
  estimates,
  onRefresh,
  onConverted,
}: EstimatesViewProps) {
  const [quoteNo, setQuoteNo] = useState(`EST-2627-${String(estimates.length + 1).padStart(3, '0')}`);
  const [docKind, setDocKind] = useState<'estimate' | 'proforma' | 'sale_order' | 'purchase_order' | 'delivery_challan'>('estimate');
  const [filterKind, setFilterKind] = useState<'all' | 'estimate' | 'proforma' | 'sale_order' | 'purchase_order' | 'delivery_challan'>('all');
  const [partyId, setPartyId] = useState<number>(parties[0]?.id ?? 0);
  const [itemId, setItemId] = useState<number>(items[0]?.id ?? 0);
  const [qty, setQty] = useState(1);

  const kindPrefix = (k: typeof docKind) =>
    k === 'proforma' ? 'PRO' : k === 'sale_order' ? 'SO' : k === 'purchase_order' ? 'PO' : k === 'delivery_challan' ? 'DC' : 'EST';

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const party = parties.find((p) => p.id === partyId) ?? parties[0];
    const item = items.find((i) => i.id === itemId) ?? items[0];
    if (!party || !item) return;

    await api.createEstimate({
      company_id: company.id,
      quote_no: quoteNo,
      doc_kind: docKind,
      quote_date: new Date().toISOString().slice(0, 10),
      valid_until: '',
      party_id: party.id,
      place_of_supply: party.state_code,
      notes: '',
      items: [
        {
          item_id: item.id,
          item_name: item.name,
          hsn_sac: item.hsn_sac,
          qty,
          rate: docKind === 'purchase_order' ? item.purchase_price : item.sale_price,
          discount_pct: 0,
          gst_rate: item.gst_rate,
          cess_rate: item.cess_rate,
        },
      ],
    });
    setQuoteNo(`${kindPrefix(docKind)}-2627-${String(estimates.length + 2).padStart(3, '0')}`);
    await onRefresh();
  };

  const handleConvert = async (id: number) => {
    await api.convertEstimate(id);
    await onRefresh();
    onConverted();
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">Estimates, Orders &amp; Delivery Challans</h2>
        <p className="text-sm text-slate-500">Create quotations, proforma, sale/purchase orders &amp; delivery challans and convert them into GST Invoices in one click</p>
      </div>

      <form onSubmit={handleCreate} className="bg-white rounded-xl border border-slate-200 p-5 grid grid-cols-1 md:grid-cols-6 gap-3 items-end">
        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">Type</label>
          <select
            value={docKind}
            onChange={(e) => {
              const nextKind = e.target.value as 'estimate' | 'proforma' | 'sale_order' | 'purchase_order' | 'delivery_challan';
              setDocKind(nextKind);
              setQuoteNo(`${kindPrefix(nextKind)}-2627-${String(estimates.length + 1).padStart(3, '0')}`);
            }}
            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
          >
            <option value="estimate">Estimate / Quote</option>
            <option value="proforma">Proforma Invoice</option>
            <option value="sale_order">Sale Order</option>
            <option value="purchase_order">Purchase Order</option>
            <option value="delivery_challan">Delivery Challan</option>
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">Quote No</label>
          <input value={quoteNo} onChange={(e) => setQuoteNo(e.target.value)} required className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">{docKind === 'purchase_order' ? 'Supplier' : 'Customer'}</label>
          <select value={partyId} onChange={(e) => setPartyId(Number(e.target.value))} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm">
            {parties.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">Item</label>
          <select value={itemId} onChange={(e) => setItemId(Number(e.target.value))} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm">
            {items.map((it) => (
              <option key={it.id} value={it.id}>{it.name} ({formatINR(it.sale_price)})</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">Qty</label>
          <input type="number" min="1" value={qty} onChange={(e) => setQty(Number(e.target.value))} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
        </div>
        <button type="submit" className="bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center justify-center gap-1">
          <Plus className="w-4 h-4" /> Create
        </button>
      </form>

      <div className="flex flex-wrap gap-2">
        {[
          { id: 'all', label: `All (${estimates.length})` },
          { id: 'estimate', label: 'Estimates / Quotes' },
          { id: 'proforma', label: 'Proforma Invoice' },
          { id: 'sale_order', label: 'Sale Orders' },
          { id: 'purchase_order', label: 'Purchase Orders' },
          { id: 'delivery_challan', label: 'Delivery Challans' },
        ].map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setFilterKind(f.id as typeof filterKind)}
            className={`px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer ${
              filterKind === f.id ? 'bg-slate-900 text-white' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <table className="w-full text-sm text-left">
          <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b">
            <tr>
              <th className="px-4 py-3">Quote No</th>
              <th className="px-4 py-3">Kind</th>
              <th className="px-4 py-3">Customer</th>
              <th className="px-4 py-3 text-right">Taxable</th>
              <th className="px-4 py-3 text-right">Total</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {estimates
              .filter((est) => filterKind === 'all' || est.doc_kind === filterKind)
              .map((est) => (
              <tr key={est.id}>
                <td className="px-4 py-3 font-medium">{est.quote_no}</td>
                <td className="px-4 py-3 uppercase text-xs text-slate-500">{est.doc_kind.replace(/_/g, ' ')}</td>
                <td className="px-4 py-3">{est.party_name}</td>
                <td className="px-4 py-3 text-right">{formatINR(est.subtotal)}</td>
                <td className="px-4 py-3 text-right font-semibold">{formatINR(est.grand_total)}</td>
                <td className="px-4 py-3">
                  <span className={`px-2 py-0.5 rounded-full text-xs font-medium capitalize ${est.status === 'converted' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                    {est.status}
                  </span>
                </td>
                <td className="px-4 py-3 text-right space-x-2">
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="inline-flex items-center gap-1 text-xs font-medium border border-slate-200 text-slate-700 px-2.5 py-1.5 rounded-lg hover:bg-slate-50 cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" /> Print
                  </button>
                  {est.status === 'open' && (
                    <button
                      onClick={() => void handleConvert(est.id)}
                      className="inline-flex items-center gap-1 text-xs font-medium bg-slate-900 text-white px-3 py-1.5 rounded-lg hover:bg-slate-800 cursor-pointer"
                    >
                      Convert to Invoice <ArrowRightCircle className="w-3.5 h-3.5" />
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {estimates.length === 0 && (
              <tr><td colSpan={7} className="px-4 py-6 text-center text-slate-400">No estimates or proforma invoices yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
