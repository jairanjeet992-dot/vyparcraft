import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, FileDown, FileSpreadsheet, FileText, Plus, Printer, QrCode, RotateCcw, Share2, Trash2, Truck, X } from 'lucide-react';
import { api, csvCell, formatINR } from '../api';
import { QrMatrixSvg } from './BarcodeQr';
import type { Company, DocType, Invoice, InvoiceItemInput, Item, Party } from '../types';

interface BillingViewProps {
  company: Company;
  parties: Party[];
  items: Item[];
  invoices: Invoice[];
  states: Array<{ code: string; name: string }>;
  searchQuery?: string;
  quickLaunch?: { docType: DocType; seq: number } | null;
  onRefresh: () => Promise<void>;
}

export function BillingView({ company, parties, items, invoices, states, searchQuery = '', quickLaunch, onRefresh }: BillingViewProps) {
  const [showForm, setShowForm] = useState(false);
  const [docTypeFilter, setDocTypeFilter] = useState<'all' | DocType>('all');
  const [posMode, setPosMode] = useState(false);
  const [posSearch, setPosSearch] = useState('');
  const [posCart, setPosCart] = useState<InvoiceItemInput[]>([]);
  const [printInvoice, setPrintInvoice] = useState<Invoice | null>(null);
  const [printFormat, setPrintFormat] = useState<'a4' | 'thermal80' | 'thermal58'>('a4');
  const [docType, setDocType] = useState<DocType>('sale');
  const [invoiceNo, setInvoiceNo] = useState(`INV-2627-${String(invoices.length + 1).padStart(3, '0')}`);

  useEffect(() => {
    if (quickLaunch) {
      setDocType(quickLaunch.docType);
      const prefix = quickLaunch.docType === 'purchase' ? 'PUR' : 'INV';
      setInvoiceNo(`${prefix}-2627-${String(invoices.length + 1).padStart(3, '0')}`);
      setShowForm(true);
    }
  }, [quickLaunch, invoices.length]);
  const [invoiceDate, setInvoiceDate] = useState(new Date().toISOString().slice(0, 10));
  const [partyId, setPartyId] = useState<number>(parties[0]?.id ?? 0);
  const [placeOfSupply, setPlaceOfSupply] = useState<string>(parties[0]?.state_code ?? company.state_code);
  const [status, setStatus] = useState<'posted' | 'paid'>('posted');
  const [priceWithTax, setPriceWithTax] = useState(false);
  const [notes, setNotes] = useState('');
  const [terms, setTerms] = useState('Goods once sold will not be taken back. Subject to local jurisdiction.');
  const [lines, setLines] = useState<InvoiceItemInput[]>([
    {
      item_id: items[0]?.id ?? null,
      item_name: items[0]?.name ?? 'Consulting Service',
      hsn_sac: items[0]?.hsn_sac ?? '9983',
      qty: 1,
      rate: items[0]?.sale_price ?? 1000,
      discount_pct: 0,
      gst_rate: items[0]?.gst_rate ?? 18,
      cess_rate: 0,
    },
  ]);
  interface SaleDraftTab {
    id: number;
    label: string;
    docType: DocType;
    invoiceNo: string;
    partyId: number;
    placeOfSupply: string;
    status: 'posted' | 'paid';
    priceWithTax: boolean;
    notes: string;
    terms: string;
    lines: InvoiceItemInput[];
  }
  const [draftTabs, setDraftTabs] = useState<SaleDraftTab[]>([
    {
      id: 1,
      label: 'Sale #1',
      docType: 'sale',
      invoiceNo: `INV-2627-${String(invoices.length + 1).padStart(3, '0')}`,
      partyId: parties[0]?.id ?? 0,
      placeOfSupply: parties[0]?.state_code ?? company.state_code,
      status: 'posted',
      priceWithTax: false,
      notes: '',
      terms: 'Goods once sold will not be taken back. Subject to local jurisdiction.',
      lines: [
        {
          item_id: items[0]?.id ?? null,
          item_name: items[0]?.name ?? 'Consulting Service',
          hsn_sac: items[0]?.hsn_sac ?? '9983',
          qty: 1,
          rate: items[0]?.sale_price ?? 1000,
          discount_pct: 0,
          gst_rate: items[0]?.gst_rate ?? 18,
          cess_rate: 0,
        },
      ],
    },
  ]);
  const [activeDraftIdx, setActiveDraftIdx] = useState(0);

  const snapshotCurrentDraft = (list: SaleDraftTab[], idx: number): SaleDraftTab[] =>
    list.map((d, i) =>
      i === idx
        ? { ...d, docType, invoiceNo, partyId, placeOfSupply, status, priceWithTax, notes, terms, lines }
        : d,
    );

  const applyDraft = (d: SaleDraftTab) => {
    setDocType(d.docType);
    setInvoiceNo(d.invoiceNo);
    setPartyId(d.partyId);
    setPlaceOfSupply(d.placeOfSupply);
    setStatus(d.status);
    setPriceWithTax(d.priceWithTax);
    setNotes(d.notes);
    setTerms(d.terms);
    setLines(d.lines);
  };

  const switchDraftTab = (nextIdx: number) => {
    if (nextIdx === activeDraftIdx) return;
    const saved = snapshotCurrentDraft(draftTabs, activeDraftIdx);
    setDraftTabs(saved);
    setActiveDraftIdx(nextIdx);
    applyDraft(saved[nextIdx]);
  };

  const addDraftTab = () => {
    const saved = snapshotCurrentDraft(draftTabs, activeDraftIdx);
    const nextNum = saved.length + 1;
    const newDraft: SaleDraftTab = {
      id: Date.now(),
      label: `Sale #${nextNum}`,
      docType: 'sale',
      invoiceNo: `INV-2627-${String(invoices.length + nextNum).padStart(3, '0')}`,
      partyId: parties[0]?.id ?? 0,
      placeOfSupply: parties[0]?.state_code ?? company.state_code,
      status: 'posted',
      priceWithTax: false,
      notes: '',
      terms: 'Goods once sold will not be taken back. Subject to local jurisdiction.',
      lines: [
        {
          item_id: items[0]?.id ?? null,
          item_name: items[0]?.name ?? 'Consulting Service',
          hsn_sac: items[0]?.hsn_sac ?? '9983',
          qty: 1,
          rate: items[0]?.sale_price ?? 1000,
          discount_pct: 0,
          gst_rate: items[0]?.gst_rate ?? 18,
          cess_rate: 0,
        },
      ],
    };
    const nextList = [...saved, newDraft];
    setDraftTabs(nextList);
    setActiveDraftIdx(nextList.length - 1);
    applyDraft(newDraft);
  };

  const closeDraftTab = (idx: number) => {
    if (draftTabs.length <= 1) return;
    const saved = snapshotCurrentDraft(draftTabs, activeDraftIdx).filter((_, i) => i !== idx);
    const nextIdx = Math.min(activeDraftIdx, saved.length - 1);
    setDraftTabs(saved);
    setActiveDraftIdx(nextIdx);
    applyDraft(saved[nextIdx]);
  };
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const isInterstate = company.state_code !== placeOfSupply;

  const liveTotals = useMemo(() => {
    let subtotal = 0;
    let cgst = 0;
    let sgst = 0;
    let igst = 0;
    for (const l of lines) {
      const rate = company.tax_regime === 'composition' && docType === 'sale' ? 0 : l.gst_rate;
      const baseRate = priceWithTax && rate > 0 ? l.rate / (1 + rate / 100) : l.rate;
      const taxable = Math.max(0, l.qty * baseRate * (1 - (l.discount_pct || 0) / 100));
      const tax = taxable * (rate / 100);
      subtotal += taxable;
      if (isInterstate) igst += tax;
      else {
        cgst += tax / 2;
        sgst += tax / 2;
      }
    }
    const grand = Math.round(subtotal + cgst + sgst + igst);
    return { subtotal, cgst, sgst, igst, grand };
  }, [lines, isInterstate, company.tax_regime, docType]);

  const handlePartyChange = (id: number) => {
    setPartyId(id);
    const p = parties.find((x) => x.id === id);
    if (p) setPlaceOfSupply(p.state_code);
  };

  const handleItemSelect = (idx: number, itemId: number) => {
    const it = items.find((x) => x.id === itemId);
    if (!it) return;
    setLines((prev) =>
      prev.map((line, i) =>
        i === idx
          ? {
              ...line,
              item_id: it.id,
              item_name: it.name,
              hsn_sac: it.hsn_sac,
              rate: docType === 'purchase' ? it.purchase_price : it.sale_price,
              gst_rate: it.gst_rate,
              cess_rate: it.cess_rate,
            }
          : line,
      ),
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const normalizedLines = lines.map((l) => {
        const effRate = company.tax_regime === 'composition' && docType === 'sale' ? 0 : l.gst_rate;
        const rate = priceWithTax && effRate > 0 ? Math.round((l.rate / (1 + effRate / 100)) * 100) / 100 : l.rate;
        return { ...l, rate };
      });
      const combinedNotes = [notes.trim(), terms.trim() ? `Terms: ${terms.trim()}` : ''].filter(Boolean).join('\n');
      await api.createInvoice({
        company_id: company.id,
        invoice_no: invoiceNo,
        doc_type: docType,
        invoice_date: invoiceDate,
        party_id: partyId || parties[0]?.id,
        place_of_supply: placeOfSupply,
        status,
        notes: combinedNotes,
        items: normalizedLines,
      });
      await onRefresh();
      setShowForm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save invoice');
    } finally {
      setSubmitting(false);
    }
  };

  const handleIrn = async (id: number) => {
    await api.generateIrn(id);
    await onRefresh();
  };

  const handleEway = async (id: number) => {
    await api.generateEwayBill(id);
    await onRefresh();
  };

  const handleConvertReturn = async (inv: Invoice) => {
    await api.convertInvoiceToReturn(inv.id);
    await onRefresh();
  };

  const handleMarkPaid = async (id: number) => {
    await api.updateInvoiceStatus(id, 'paid');
    await onRefresh();
  };

  const exportInvoicesCsv = () => {
    const header = ['Invoice No', 'Date', 'Type', 'Party', 'Party GSTIN', 'Taxable', 'CGST', 'SGST', 'IGST', 'Grand Total', 'Status', 'IRN', 'EWay Bill'];
    const rows = invoices.map((inv) => [
      csvCell(inv.invoice_no),
      csvCell(inv.invoice_date),
      csvCell(inv.doc_type),
      csvCell(inv.party_name || ''),
      csvCell(inv.party_gstin || ''),
      inv.subtotal,
      inv.cgst_total,
      inv.sgst_total,
      inv.igst_total,
      inv.grand_total,
      csvCell(inv.status),
      csvCell(inv.irn || ''),
      csvCell(inv.eway_bill_no || ''),
    ]);
    const csv = '\uFEFF' + [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vyparcraft-invoices-${company.gstin || company.id}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const shareWhatsApp = (inv: Invoice) => {
    const gst = inv.cgst_total + inv.sgst_total + inv.igst_total + inv.cess_total;
    const msg = `*${company.name}*%0AInvoice: ${inv.invoice_no} (${inv.invoice_date})%0AParty: ${inv.party_name}%0ATaxable: ${formatINR(inv.subtotal)}%0AGST: ${formatINR(gst)}%0ATotal: *${formatINR(inv.grand_total)}*%0AStatus: ${inv.status.toUpperCase()}`;
    window.open(`https://wa.me/?text=${msg}`, '_blank', 'noopener,noreferrer');
  };

  return (
    <div className="space-y-6">
      <div className="no-print flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">GST Billing &amp; Invoices</h2>
          <p className="text-sm text-slate-500">
            Create Sales, Purchases, Credit/Debit Notes with automatic CGST+SGST / IGST split &amp; E-Invoicing
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={exportInvoicesCsv}
            className="inline-flex items-center gap-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 px-3 py-2 rounded-lg text-sm font-medium"
          >
            <FileSpreadsheet className="w-4 h-4 text-emerald-600" /> Export Excel CSV
          </button>
          <button
            onClick={() => {
              setPosMode((v) => !v);
              setShowForm(false);
            }}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-sm font-medium border ${
              posMode ? 'bg-slate-900 text-white border-slate-900' : 'bg-white hover:bg-slate-50 text-slate-700 border-slate-300'
            }`}
          >
            <QrCode className="w-4 h-4" /> {posMode ? 'Exit POS' : 'Quick POS'}
          </button>
          <button
            onClick={() => {
              setInvoiceNo(`INV-2627-${String(invoices.length + 1).padStart(3, '0')}`);
              setPosMode(false);
              setShowForm(true);
            }}
            className="inline-flex items-center gap-2 bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 rounded-lg text-sm font-medium shadow-sm"
          >
            <Plus className="w-4 h-4" /> Create Document
          </button>
        </div>
      </div>

      {posMode && (
        <div className="no-print grid grid-cols-1 lg:grid-cols-3 gap-5 bg-white rounded-xl border border-slate-200 p-5 shadow-sm">
          <div className="lg:col-span-2 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <h3 className="font-semibold text-slate-800 text-sm">POS Item Catalog (Click to add)</h3>
              <input
                value={posSearch}
                onChange={(e) => setPosSearch(e.target.value)}
                placeholder="Search item / SKU / HSN..."
                className="border border-slate-300 rounded-lg px-3 py-1.5 text-xs w-56"
              />
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 max-h-80 overflow-y-auto">
              {items
                .filter(
                  (it) =>
                    !posSearch.trim() ||
                    it.name.toLowerCase().includes(posSearch.toLowerCase()) ||
                    it.sku.toLowerCase().includes(posSearch.toLowerCase()) ||
                    it.hsn_sac.includes(posSearch),
                )
                .map((it) => (
                  <button
                    key={it.id}
                    type="button"
                    onClick={() => {
                      setPosCart((prev) => {
                        const existing = prev.find((c) => c.item_id === it.id);
                        if (existing) {
                          return prev.map((c) => (c.item_id === it.id ? { ...c, qty: c.qty + 1 } : c));
                        }
                        return [
                          ...prev,
                          {
                            item_id: it.id,
                            item_name: it.name,
                            hsn_sac: it.hsn_sac,
                            qty: 1,
                            rate: it.sale_price,
                            discount_pct: 0,
                            gst_rate: it.gst_rate,
                            cess_rate: it.cess_rate,
                          },
                        ];
                      });
                    }}
                    className="text-left p-3 rounded-lg border border-slate-200 hover:border-rose-400 hover:bg-rose-50/40 transition-colors"
                  >
                    <div className="font-semibold text-xs text-slate-900 truncate">{it.name}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">HSN {it.hsn_sac} • Stock: {it.stock_qty}</div>
                    <div className="text-xs font-bold text-rose-600 mt-1">{formatINR(it.sale_price)} (+{it.gst_rate}%)</div>
                  </button>
                ))}
            </div>
          </div>

          <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 flex flex-col justify-between space-y-3">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h4 className="font-semibold text-sm text-slate-800">POS Cart ({posCart.length})</h4>
                {posCart.length > 0 && (
                  <button type="button" onClick={() => setPosCart([])} className="text-xs text-rose-600 hover:underline">
                    Clear
                  </button>
                )}
              </div>
              <select value={partyId} onChange={(e) => handlePartyChange(Number(e.target.value))} className="w-full border border-slate-300 bg-white rounded-lg px-2.5 py-1.5 text-xs">
                {parties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <div className="space-y-1.5 max-h-44 overflow-y-auto">
                {posCart.map((c, i) => (
                  <div key={i} className="flex items-center justify-between bg-white px-2.5 py-1.5 rounded border border-slate-200 text-xs">
                    <div className="truncate pr-2">
                      <div className="font-medium truncate">{c.item_name}</div>
                      <div className="text-[10px] text-slate-500">{c.qty} x {formatINR(c.rate)}</div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button type="button" onClick={() => setPosCart(posCart.map((x, idx) => (idx === i ? { ...x, qty: Math.max(1, x.qty - 1) } : x)))} className="px-1.5 py-0.5 bg-slate-100 rounded">-</button>
                      <button type="button" onClick={() => setPosCart(posCart.map((x, idx) => (idx === i ? { ...x, qty: x.qty + 1 } : x)))} className="px-1.5 py-0.5 bg-slate-100 rounded">+</button>
                      <button type="button" onClick={() => setPosCart(posCart.filter((_, idx) => idx !== i))} className="text-rose-500 ml-1">×</button>
                    </div>
                  </div>
                ))}
                {posCart.length === 0 && <p className="text-xs text-slate-400 text-center py-4">Click items on the left to build bill</p>}
              </div>
            </div>
            {(() => {
              const posTotal = Math.round(posCart.reduce((s, c) => s + c.qty * c.rate * (1 + c.gst_rate / 100), 0));
              return (
                <div className="border-t border-slate-200 pt-3 space-y-2">
                  <div className="flex justify-between text-sm font-bold">
                    <span>Grand Total</span>
                    <span className="text-rose-600">{formatINR(posTotal)}</span>
                  </div>
                  <button
                    type="button"
                    disabled={posCart.length === 0 || submitting}
                    onClick={async () => {
                      setSubmitting(true);
                      try {
                        const created = await api.createInvoice({
                          company_id: company.id,
                          invoice_no: `POS-2627-${String(invoices.length + 1).padStart(3, '0')}`,
                          doc_type: 'sale',
                          invoice_date: invoiceDate,
                          party_id: partyId || parties[0]?.id,
                          place_of_supply: placeOfSupply,
                          status: 'paid',
                          notes: 'Quick POS Receipt',
                          items: posCart,
                        });
                        setPosCart([]);
                        await onRefresh();
                        setPrintFormat('thermal80');
                        setPrintInvoice(created);
                      } finally {
                        setSubmitting(false);
                      }
                    }}
                    className="w-full bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white py-2 rounded-lg text-xs font-semibold"
                  >
                    Checkout &amp; Print 80mm Receipt
                  </button>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {showForm && (
        <form onSubmit={handleSubmit} className="no-print bg-white rounded-xl border border-slate-200 p-6 shadow-sm space-y-5">
          <div className="flex items-center gap-1.5 border-b border-slate-200 pb-2 overflow-x-auto">
            {draftTabs.map((d, idx) => (
              <div
                key={d.id}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-t-lg text-xs font-medium cursor-pointer border ${
                  idx === activeDraftIdx
                    ? 'bg-rose-50 border-rose-200 text-rose-700'
                    : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                }`}
                onClick={() => switchDraftTab(idx)}
              >
                <span>{d.label}</span>
                {draftTabs.length > 1 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      closeDraftTab(idx);
                    }}
                    className="text-slate-400 hover:text-rose-600"
                    aria-label="Close draft tab"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            ))}
            <button
              type="button"
              onClick={addDraftTab}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
              title="Open parallel Sale draft tab"
            >
              <Plus className="w-3.5 h-3.5" /> New Tab
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
            <div className="flex items-center gap-4">
              <h3 className="font-semibold text-lg text-slate-800">New GST Document</h3>
              <div className="inline-flex items-center gap-2 bg-slate-100 rounded-full px-3 py-1 text-xs">
                <span className={status === 'posted' ? 'font-bold text-blue-700' : 'text-slate-500'}>Credit</span>
                <button
                  type="button"
                  onClick={() => setStatus((s) => (s === 'posted' ? 'paid' : 'posted'))}
                  className={`w-9 h-5 rounded-full transition-colors p-0.5 flex items-center ${status === 'paid' ? 'bg-emerald-600 justify-end' : 'bg-blue-600 justify-start'}`}
                >
                  <span className="w-4 h-4 rounded-full bg-white shadow-xs" />
                </button>
                <span className={status === 'paid' ? 'font-bold text-emerald-700' : 'text-slate-500'}>Cash</span>
              </div>
              {(() => {
                const selParty = parties.find((p) => p.id === (partyId || parties[0]?.id));
                return selParty?.phone ? (
                  <span className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-full px-3 py-1">
                    Phone: <strong className="text-slate-800">{selParty.phone}</strong>
                  </span>
                ) : null;
              })()}
            </div>
            <button type="button" onClick={() => setShowForm(false)} className="text-slate-400 hover:text-slate-600">
              <X className="w-5 h-5" />
            </button>
          </div>

          {error && <div className="p-3 rounded-lg bg-rose-50 text-rose-700 text-sm">{error}</div>}

          <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Document Type</label>
              <select
                value={docType}
                onChange={(e) => setDocType(e.target.value as DocType)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
              >
                <option value="sale">Tax Invoice (Sale)</option>
                <option value="purchase">Purchase Bill</option>
                <option value="credit_note">Credit Note</option>
                <option value="debit_note">Debit Note</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Invoice No</label>
              <input
                value={invoiceNo}
                onChange={(e) => setInvoiceNo(e.target.value)}
                required
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Date</label>
              <input
                type="date"
                value={invoiceDate}
                onChange={(e) => setInvoiceDate(e.target.value)}
                required
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Party</label>
              <select
                value={partyId}
                onChange={(e) => handlePartyChange(Number(e.target.value))}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
              >
                {parties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.state_name})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Place of Supply ({isInterstate ? 'IGST' : 'CGST+SGST'})
              </label>
              <select
                value={placeOfSupply}
                onChange={(e) => setPlaceOfSupply(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
              >
                {states.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.code} - {s.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-semibold text-slate-700">Line Items</h4>
              <button
                type="button"
                onClick={() =>
                  setLines((prev) => [
                    ...prev,
                    {
                      item_id: items[0]?.id ?? null,
                      item_name: items[0]?.name ?? 'Item',
                      hsn_sac: items[0]?.hsn_sac ?? '9983',
                      qty: 1,
                      rate: items[0]?.sale_price ?? 0,
                      discount_pct: 0,
                      gst_rate: items[0]?.gst_rate ?? 18,
                      cess_rate: 0,
                    },
                  ])
                }
                className="text-xs font-medium text-rose-600 hover:underline flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" /> Add Row
              </button>
            </div>
            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs text-slate-500 uppercase">
                  <tr>
                    <th className="px-3 py-2 text-left">Item</th>
                    <th className="px-3 py-2 text-left">HSN/SAC</th>
                    <th className="px-3 py-2 text-right">Qty</th>
                    <th className="px-3 py-2 text-right">
                      <div className="inline-flex items-center gap-1">
                        <span>Price/Unit</span>
                        <select
                          value={priceWithTax ? 'with' : 'without'}
                          onChange={(e) => setPriceWithTax(e.target.value === 'with')}
                          className="border border-slate-200 rounded px-1 py-0.5 text-[10px] font-medium bg-white normal-case"
                        >
                          <option value="without">Without Tax</option>
                          <option value="with">With Tax</option>
                        </select>
                      </div>
                    </th>
                    <th className="px-3 py-2 text-right">Disc %</th>
                    <th className="px-3 py-2 text-right">GST %</th>
                    <th className="px-3 py-2 text-right">Amount</th>
                    <th className="px-2 py-2"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {lines.map((line, idx) => {
                    const amt = line.qty * line.rate * (1 - (line.discount_pct || 0) / 100);
                    return (
                      <tr key={idx}>
                        <td className="p-2">
                          <select
                            value={line.item_id ?? ''}
                            onChange={(e) => handleItemSelect(idx, Number(e.target.value))}
                            className="w-full border border-slate-200 rounded px-2 py-1 text-sm"
                          >
                            {items.map((it) => (
                              <option key={it.id} value={it.id}>
                                {it.name}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="p-2">
                          <input
                            value={line.hsn_sac}
                            onChange={(e) =>
                              setLines((p) => p.map((x, i) => (i === idx ? { ...x, hsn_sac: e.target.value } : x)))
                            }
                            className="w-20 border border-slate-200 rounded px-2 py-1 text-sm"
                          />
                        </td>
                        <td className="p-2">
                          <input
                            type="number"
                            min="1"
                            value={line.qty}
                            onChange={(e) =>
                              setLines((p) => p.map((x, i) => (i === idx ? { ...x, qty: Number(e.target.value) } : x)))
                            }
                            className="w-16 text-right border border-slate-200 rounded px-2 py-1 text-sm"
                          />
                        </td>
                        <td className="p-2">
                          <input
                            type="number"
                            min="0"
                            value={line.rate}
                            onChange={(e) =>
                              setLines((p) => p.map((x, i) => (i === idx ? { ...x, rate: Number(e.target.value) } : x)))
                            }
                            className="w-24 text-right border border-slate-200 rounded px-2 py-1 text-sm"
                          />
                        </td>
                        <td className="p-2">
                          <input
                            type="number"
                            min="0"
                            max="100"
                            value={line.discount_pct}
                            onChange={(e) =>
                              setLines((p) =>
                                p.map((x, i) => (i === idx ? { ...x, discount_pct: Number(e.target.value) } : x)),
                              )
                            }
                            className="w-16 text-right border border-slate-200 rounded px-2 py-1 text-sm"
                          />
                        </td>
                        <td className="p-2">
                          <select
                            value={line.gst_rate}
                            onChange={(e) =>
                              setLines((p) =>
                                p.map((x, i) => (i === idx ? { ...x, gst_rate: Number(e.target.value) } : x)),
                              )
                            }
                            className="w-20 border border-slate-200 rounded px-2 py-1 text-sm"
                          >
                            {[0, 5, 12, 18, 28].map((r) => (
                              <option key={r} value={r}>
                                {r}%
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="p-2 text-right font-medium">{formatINR(amt)}</td>
                        <td className="p-2 text-center">
                          {lines.length > 1 && (
                            <button
                              type="button"
                              onClick={() => setLines((p) => p.filter((_, i) => i !== idx))}
                              className="text-slate-400 hover:text-rose-600"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="flex flex-wrap items-end justify-between gap-4 pt-2 border-t border-slate-200">
            <div className="flex gap-4 items-center">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Payment Status</label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as 'posted' | 'paid')}
                  className="border border-slate-300 rounded-lg px-3 py-2 text-sm"
                >
                  <option value="posted">Unpaid / Credit</option>
                  <option value="paid">Paid</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Notes</label>
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional PO ref / delivery note"
                  className="border border-slate-300 rounded-lg px-3 py-2 text-sm w-56"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Terms &amp; Conditions</label>
                <input
                  value={terms}
                  onChange={(e) => setTerms(e.target.value)}
                  placeholder="Printed on invoice"
                  className="border border-slate-300 rounded-lg px-3 py-2 text-sm w-64"
                />
              </div>
            </div>

            <div className="text-right space-y-1 text-sm">
              <div className="text-slate-600">Taxable: {formatINR(liveTotals.subtotal)}</div>
              {isInterstate ? (
                <div className="text-slate-600">IGST: {formatINR(liveTotals.igst)}</div>
              ) : (
                <div className="text-slate-600">
                  CGST: {formatINR(liveTotals.cgst)} &bull; SGST: {formatINR(liveTotals.sgst)}
                </div>
              )}
              <div className="text-lg font-bold text-slate-900">Grand Total: {formatINR(liveTotals.grand)}</div>
              <button
                type="submit"
                disabled={submitting}
                className="mt-2 bg-rose-600 hover:bg-rose-700 text-white px-5 py-2 rounded-lg text-sm font-medium"
              >
                {submitting ? 'Saving...' : 'Save GST Document'}
              </button>
            </div>
          </div>
        </form>
      )}

      <div className="no-print flex flex-wrap gap-2">
        {(
          [
            ['all', `All (${invoices.length})`],
            ['sale', `Sale (${invoices.filter((i) => i.doc_type === 'sale').length})`],
            ['purchase', `Purchase (${invoices.filter((i) => i.doc_type === 'purchase').length})`],
            ['credit_note', `Credit Note (${invoices.filter((i) => i.doc_type === 'credit_note').length})`],
            ['debit_note', `Debit Note (${invoices.filter((i) => i.doc_type === 'debit_note').length})`],
          ] as const
        ).map(([val, label]) => (
          <button
            key={val}
            type="button"
            onClick={() => setDocTypeFilter(val)}
            className={`px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer ${
              docTypeFilter === val ? 'bg-slate-900 text-white' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="no-print bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-slate-500 text-xs uppercase border-b border-slate-200">
              <tr>
                <th className="px-4 py-3">Date &amp; No</th>
                <th className="px-4 py-3">Party</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3 text-right">Taxable</th>
                <th className="px-4 py-3 text-right">GST</th>
                <th className="px-4 py-3 text-right">Total</th>
                <th className="px-4 py-3">Compliance</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {invoices
                .filter((inv) => docTypeFilter === 'all' || inv.doc_type === docTypeFilter)
                .filter((inv) => {
                  const q = searchQuery.trim().toLowerCase();
                  if (!q) return true;
                  return (
                    inv.invoice_no.toLowerCase().includes(q) ||
                    (inv.party_name || '').toLowerCase().includes(q) ||
                    (inv.party_gstin || '').toLowerCase().includes(q)
                  );
                })
                .map((inv) => {
                const gst = inv.cgst_total + inv.sgst_total + inv.igst_total + inv.cess_total;
                return (
                  <tr key={inv.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">{inv.invoice_no}</div>
                      <div className="text-xs text-slate-500">{inv.invoice_date}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="text-slate-800">{inv.party_name}</div>
                      <div className="text-xs text-slate-400">{inv.party_gstin || 'Unregistered'}</div>
                    </td>
                    <td className="px-4 py-3 uppercase text-xs font-medium text-slate-600">
                      {inv.doc_type.replace('_', ' ')}
                    </td>
                    <td className="px-4 py-3 text-right">{formatINR(inv.subtotal)}</td>
                    <td className="px-4 py-3 text-right text-slate-600">{formatINR(gst)}</td>
                    <td className="px-4 py-3 text-right font-bold text-slate-900">{formatINR(inv.grand_total)}</td>
                    <td className="px-4 py-3 text-xs space-y-1">
                      {inv.irn ? (
                        <div className="text-emerald-700 font-medium">IRN: {inv.irn.slice(0, 12)}...</div>
                      ) : (
                        <span className="text-slate-400">No IRN</span>
                      )}
                      {inv.eway_bill_no && <div className="text-blue-700 font-medium">{inv.eway_bill_no}</div>}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {inv.status === 'posted' && (
                          <button
                            onClick={() => handleMarkPaid(inv.id)}
                            title="Mark Paid"
                            className="p-1.5 rounded hover:bg-emerald-50 text-emerald-600"
                          >
                            <CheckCircle2 className="w-4 h-4" />
                          </button>
                        )}
                        {!inv.irn && inv.doc_type === 'sale' && inv.party_gstin && (
                          <button
                            onClick={() => handleIrn(inv.id)}
                            title="Generate E-Invoice IRN"
                            className="p-1.5 rounded hover:bg-indigo-50 text-indigo-600"
                          >
                            <QrCode className="w-4 h-4" />
                          </button>
                        )}
                        {!inv.eway_bill_no && inv.grand_total >= 50000 && (
                          <button
                            onClick={() => handleEway(inv.id)}
                            title="Generate E-Way Bill"
                            className="p-1.5 rounded hover:bg-amber-50 text-amber-600"
                          >
                            <Truck className="w-4 h-4" />
                          </button>
                        )}
                        {(inv.doc_type === 'sale' || inv.doc_type === 'purchase') && inv.status !== 'cancelled' && (
                          <button
                            onClick={() => void handleConvertReturn(inv)}
                            title={inv.doc_type === 'sale' ? 'Create Credit Note (Sale Return)' : 'Create Debit Note (Purchase Return)'}
                            className="p-1.5 rounded hover:bg-rose-50 text-rose-600"
                          >
                            <RotateCcw className="w-4 h-4" />
                          </button>
                        )}
                        <button
                          onClick={() => shareWhatsApp(inv)}
                          title="Share on WhatsApp"
                          className="p-1.5 rounded hover:bg-emerald-50 text-emerald-600"
                        >
                          <Share2 className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => setPrintInvoice(inv)}
                          title="View / Print Tax Invoice"
                          className="p-1.5 rounded hover:bg-slate-100 text-slate-600"
                        >
                          <FileText className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {printInvoice && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-xl max-w-3xl w-full p-8 shadow-xl space-y-6 max-h-[90vh] overflow-y-auto">
            <div className="no-print flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
              <h3 className="font-semibold text-slate-800">Tax Invoice Preview</h3>
              <div className="flex items-center gap-2">
                <select
                  value={printFormat}
                  onChange={(e) => setPrintFormat(e.target.value as 'a4' | 'thermal80' | 'thermal58')}
                  className="border border-slate-300 rounded-lg px-2 py-1 text-xs"
                >
                  <option value="a4">A4 Tax Invoice</option>
                  <option value="thermal80">Thermal 3-Inch (80mm)</option>
                  <option value="thermal58">Thermal 2-Inch (58mm)</option>
                </select>
                {window.vyparcraftDesktop && (
                  <button
                    onClick={async () => {
                      const res = await window.vyparcraftDesktop?.savePdf(printInvoice.invoice_no);
                      if (res?.ok && res.filePath) {
                        await window.vyparcraftDesktop?.openPath(res.filePath);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 bg-rose-600 text-white px-3 py-1.5 rounded-lg text-xs font-medium"
                  >
                    <FileDown className="w-4 h-4" /> Save PDF
                  </button>
                )}
                <button
                  onClick={() => {
                    if (window.vyparcraftDesktop) void window.vyparcraftDesktop.printPage();
                    else window.print();
                  }}
                  className="inline-flex items-center gap-1.5 bg-slate-900 text-white px-3 py-1.5 rounded-lg text-xs font-medium"
                >
                  <Printer className="w-4 h-4" /> Print / Save PDF
                </button>
                <button onClick={() => setPrintInvoice(null)} className="text-slate-400 hover:text-slate-600">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {printFormat !== 'a4' ? (
              <div className={`mx-auto font-mono text-xs border border-dashed border-slate-300 p-4 space-y-2 ${printFormat === 'thermal58' ? 'w-56' : 'w-80'}`}>
                <div className="text-center border-b border-dashed pb-2">
                  <p className="font-bold text-sm">{company.name}</p>
                  <p className="text-[10px]">GSTIN: {company.gstin || 'UNREGISTERED'}</p>
                  <p className="text-[10px]">{printInvoice.invoice_no} | {printInvoice.invoice_date}</p>
                </div>
                <div className="text-[10px] border-b border-dashed pb-1">
                  <p>Party: {printInvoice.party_name}</p>
                </div>
                <div className="space-y-1 border-b border-dashed pb-2">
                  {printInvoice.items?.map((l) => (
                    <div key={l.id} className="flex justify-between">
                      <span className="truncate pr-2">{l.item_name} x{l.qty}</span>
                      <span>{formatINR(l.line_total)}</span>
                    </div>
                  ))}
                </div>
                <div className="space-y-0.5 text-[11px]">
                  <div className="flex justify-between"><span>Taxable</span><span>{formatINR(printInvoice.subtotal)}</span></div>
                  <div className="flex justify-between"><span>GST</span><span>{formatINR(printInvoice.cgst_total + printInvoice.sgst_total + printInvoice.igst_total)}</span></div>
                  <div className="flex justify-between font-bold text-sm border-t border-dashed pt-1"><span>TOTAL</span><span>{formatINR(printInvoice.grand_total)}</span></div>
                </div>
                <div className="pt-2 flex flex-col items-center">
                  <QrMatrixSvg value={printInvoice.irn || `upi://pay?am=${printInvoice.grand_total}&tn=${printInvoice.invoice_no}`} size={76} />
                  <span className="text-[9px] text-slate-500 mt-1">{printInvoice.irn ? 'E-Invoice QR' : 'Scan to Pay (UPI)'}</span>
                </div>
              </div>
            ) : (
            <>

            <div className="flex justify-between items-start border-b border-slate-200 pb-4">
              <div>
                <h2 className="text-xl font-bold text-slate-900">{company.name}</h2>
                <p className="text-xs text-slate-600">{company.address}</p>
                <p className="text-xs text-slate-700 font-medium mt-1">GSTIN: {company.gstin}</p>
              </div>
              <div className="text-right">
                <span className="text-xs uppercase font-bold px-2 py-1 bg-slate-100 rounded">
                  {printInvoice.doc_type === 'sale' ? 'TAX INVOICE' : printInvoice.doc_type.toUpperCase()}
                </span>
                <p className="font-bold text-slate-900 mt-2">{printInvoice.invoice_no}</p>
                <p className="text-xs text-slate-500">Date: {printInvoice.invoice_date}</p>
              </div>
            </div>

            <div className="text-sm">
              <p className="text-xs text-slate-500 uppercase">Billed To</p>
              <p className="font-semibold text-slate-900">{printInvoice.party_name}</p>
              <p className="text-xs text-slate-600">GSTIN: {printInvoice.party_gstin || 'Unregistered'}</p>
              {printInvoice.irn && <p className="text-xs text-emerald-700 mt-1 break-all">IRN: {printInvoice.irn}</p>}
            </div>

            <table className="w-full text-xs border border-slate-200">
              <thead className="bg-slate-50">
                <tr>
                  <th className="p-2 text-left border-b">Item</th>
                  <th className="p-2 text-left border-b">HSN</th>
                  <th className="p-2 text-right border-b">Qty</th>
                  <th className="p-2 text-right border-b">Rate</th>
                  <th className="p-2 text-right border-b">Taxable</th>
                  <th className="p-2 text-right border-b">GST</th>
                  <th className="p-2 text-right border-b">Total</th>
                </tr>
              </thead>
              <tbody>
                {printInvoice.items?.map((line) => (
                  <tr key={line.id} className="border-b border-slate-100">
                    <td className="p-2">{line.item_name}</td>
                    <td className="p-2">{line.hsn_sac}</td>
                    <td className="p-2 text-right">{line.qty}</td>
                    <td className="p-2 text-right">{formatINR(line.rate)}</td>
                    <td className="p-2 text-right">{formatINR(line.taxable_value)}</td>
                    <td className="p-2 text-right">
                      {formatINR(line.cgst + line.sgst + line.igst)} ({line.gst_rate}%)
                    </td>
                    <td className="p-2 text-right font-medium">{formatINR(line.line_total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="flex justify-between items-end text-sm">
              <div className="flex flex-col items-center">
                <QrMatrixSvg value={printInvoice.irn || `${company.gstin}|${printInvoice.invoice_no}|${printInvoice.grand_total}`} size={84} />
                <span className="text-[10px] text-slate-500 mt-1">{printInvoice.irn ? 'E-Invoice IRN QR' : 'Invoice QR'}</span>
              </div>
              <div className="w-64 space-y-1">
                <div className="flex justify-between">
                  <span className="text-slate-600">Taxable Value</span>
                  <span>{formatINR(printInvoice.subtotal)}</span>
                </div>
                {printInvoice.is_interstate ? (
                  <div className="flex justify-between">
                    <span className="text-slate-600">IGST</span>
                    <span>{formatINR(printInvoice.igst_total)}</span>
                  </div>
                ) : (
                  <>
                    <div className="flex justify-between">
                      <span className="text-slate-600">CGST</span>
                      <span>{formatINR(printInvoice.cgst_total)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600">SGST</span>
                      <span>{formatINR(printInvoice.sgst_total)}</span>
                    </div>
                  </>
                )}
                <div className="flex justify-between font-bold text-base border-t pt-1">
                  <span>Grand Total</span>
                  <span>{formatINR(printInvoice.grand_total)}</span>
                </div>
              </div>
            </div>
            {printInvoice.notes && (
              <div className="mt-4 pt-3 border-t border-slate-200 text-xs text-slate-600 whitespace-pre-line">
                {printInvoice.notes}
              </div>
            )}
            </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
