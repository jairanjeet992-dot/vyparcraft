import React, { useState } from 'react';
import { Factory, FileUp, Plus, ScanText, Trash2 } from 'lucide-react';
import { api, formatINR } from '../api';
import type { Company, Item, ItemBatch, ManufacturingOrder, OcrParsedBill, OcrParsedLine, Party, StockTransfer } from '../types';

interface InventoryAdvViewProps {
  company: Company;
  items: Item[];
  parties: Party[];
  batches: ItemBatch[];
  transfers: StockTransfer[];
  mfgOrders: ManufacturingOrder[];
  onRefresh: () => Promise<void>;
  onOcrCreated: () => void;
}

export function InventoryAdvView({
  company,
  items,
  parties,
  batches,
  transfers,
  mfgOrders,
  onRefresh,
  onOcrCreated,
}: InventoryAdvViewProps) {
  const [tab, setTab] = useState<'batches' | 'transfers' | 'mfg' | 'ocr'>('batches');

  const [bItemId, setBItemId] = useState(items[0]?.id ?? 0);
  const [batchNo, setBatchNo] = useState('');
  const [serialNo, setSerialNo] = useState('');
  const [expiry, setExpiry] = useState('');
  const [godown, setGodown] = useState('Main Godown');
  const [bQty, setBQty] = useState('10');

  const [tItemId, setTItemId] = useState(items[0]?.id ?? 0);
  const [fromG, setFromG] = useState('Main Godown');
  const [toG, setToG] = useState('Retail Store');
  const [tQty, setTQty] = useState('5');

  const [finId, setFinId] = useState(items[0]?.id ?? 0);
  const [rawId, setRawId] = useState(items[1]?.id ?? items[0]?.id ?? 0);
  const [finQty, setFinQty] = useState('1');
  const [rawQty, setRawQty] = useState('2');

  const [ocrText, setOcrText] = useState(
    'TAX INVOICE\nNandi Wholesale Traders\nGSTIN: 29AABCN5544K1Z7\nInvoice No: PUR-OCR-882\nDate: 14/12/2026\n1. Thermal POS Printer | 8443 | 2 | 4800 | 18% | 11328\nGrand Total: Rs. 11328.00',
  );
  const [ocrResult, setOcrResult] = useState<OcrParsedBill | null>(null);
  const [ocrPartyId, setOcrPartyId] = useState<number>(parties[0]?.id ?? 0);
  const [ocrLines, setOcrLines] = useState<OcrParsedLine[]>([]);
  const [ocrPreviewUrl, setOcrPreviewUrl] = useState<string>('');
  const [ocrPreviewKind, setOcrPreviewKind] = useState<'image' | 'pdf' | 'text' | ''>('');
  const [ocrFileName, setOcrFileName] = useState<string>('');
  const [ocrBusy, setOcrBusy] = useState(false);

  const addBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    await api.createBatch({ company_id: company.id, item_id: bItemId || items[0]?.id, batch_no: batchNo, serial_no: serialNo, expiry_date: expiry, godown, qty: Number(bQty) });
    setBatchNo(''); setSerialNo('');
    await onRefresh();
  };

  const addTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    await api.createStockTransfer({ company_id: company.id, item_id: tItemId || items[0]?.id, from_godown: fromG, to_godown: toG, qty: Number(tQty) });
    await onRefresh();
  };

  const addMfg = async (e: React.FormEvent) => {
    e.preventDefault();
    await api.createManufacturing({ company_id: company.id, finished_item_id: finId || items[0]?.id, finished_qty: Number(finQty), raw_item_id: rawId || items[0]?.id, raw_qty: Number(rawQty) });
    await onRefresh();
  };

  const applyOcrParsed = (res: OcrParsedBill) => {
    setOcrResult(res);
    if (res.raw_text) setOcrText(res.raw_text);
    setOcrLines(res.items.length ? res.items : []);
    const matched = parties.find((p) => res.supplier_gstin && p.gstin.toUpperCase() === res.supplier_gstin.toUpperCase())
      ?? parties.find((p) => p.type === 'supplier')
      ?? parties[0];
    if (matched) setOcrPartyId(matched.id);
  };

  const runOcr = async () => {
    setOcrBusy(true);
    try {
      const res = await api.parseOcrBill(ocrText);
      applyOcrParsed(res);
    } finally {
      setOcrBusy(false);
    }
  };

  const handleOcrFileUpload = async (file: File) => {
    setOcrBusy(true);
    setOcrFileName(file.name);
    if (ocrPreviewUrl) URL.revokeObjectURL(ocrPreviewUrl);
    const objUrl = URL.createObjectURL(file);
    setOcrPreviewUrl(objUrl);
    const lower = file.name.toLowerCase();
    if (file.type.includes('pdf') || lower.endsWith('.pdf')) setOcrPreviewKind('pdf');
    else if (file.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp)$/i.test(lower)) setOcrPreviewKind('image');
    else setOcrPreviewKind('text');

    try {
      const b64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('File read failed'));
        reader.readAsDataURL(file);
      });
      const res = await api.parseOcrFile(file.name, file.type, b64);
      applyOcrParsed(res);
    } finally {
      setOcrBusy(false);
    }
  };

  const saveOcrAsPurchase = async () => {
    if (!ocrResult) return;
    const party = parties.find((p) => p.id === ocrPartyId) ?? parties[0];
    if (!party) return;
    const linesToSave = ocrLines.length > 0
      ? ocrLines.map((l) => ({
          item_name: l.item_name || 'OCR Item',
          hsn_sac: l.hsn_sac || '8471',
          qty: Number(l.qty) || 1,
          rate: Number(l.rate) || 0,
          discount_pct: 0,
          gst_rate: Number(l.gst_rate) || 18,
          cess_rate: 0,
        }))
      : [{ item_name: 'OCR Imported Purchase Item', hsn_sac: '8471', qty: 1, rate: Math.round((ocrResult.grand_total / 1.18) * 100) / 100, discount_pct: 0, gst_rate: 18, cess_rate: 0 }];

    await api.createInvoice({
      company_id: company.id,
      invoice_no: ocrResult.invoice_no,
      doc_type: 'purchase',
      invoice_date: ocrResult.invoice_date,
      party_id: party.id,
      place_of_supply: party.state_code,
      status: 'posted',
      notes: `Created via OCR (${ocrResult.engine})`,
      items: linesToSave,
    });
    await onRefresh();
    onOcrCreated();
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">Advanced Inventory &amp; OCR Bill Scanner</h2>
        <p className="text-sm text-slate-500">Batch/Serial tracking, Godown Stock Transfers, Manufacturing/Job Work &amp; OCR Purchase Bills</p>
      </div>

      <div className="flex gap-2 border-b border-slate-200">
        {[
          { id: 'batches', label: 'Batch & Serial Nos' },
          { id: 'transfers', label: 'Stock Transfers' },
          { id: 'mfg', label: 'Manufacturing / Job Work' },
          { id: 'ocr', label: 'OCR Purchase Bill' },
        ].map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id as 'batches' | 'transfers' | 'mfg' | 'ocr')}
            className={`px-4 py-2 text-sm font-medium border-b-2 ${tab === t.id ? 'border-rose-600 text-rose-600' : 'border-transparent text-slate-500'}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'batches' && (
        <div className="space-y-4">
          <form onSubmit={addBatch} className="bg-white rounded-xl border border-slate-200 p-5 grid grid-cols-1 md:grid-cols-6 gap-3 items-end">
            <select value={bItemId} onChange={(e) => setBItemId(Number(e.target.value))} className="border border-slate-300 rounded-lg px-3 py-2 text-sm">
              {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
            </select>
            <input value={batchNo} onChange={(e) => setBatchNo(e.target.value)} required placeholder="Batch No" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <input value={serialNo} onChange={(e) => setSerialNo(e.target.value)} placeholder="Serial / IMEI" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <input type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <input value={godown} onChange={(e) => setGodown(e.target.value)} placeholder="Godown" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <div className="flex gap-2">
              <input type="number" value={bQty} onChange={(e) => setBQty(e.target.value)} className="w-20 border border-slate-300 rounded-lg px-2 py-2 text-sm" />
              <button type="submit" className="bg-rose-600 text-white px-3 py-2 rounded-lg text-sm font-medium shrink-0 inline-flex items-center gap-1"><Plus className="w-4 h-4" /> Add</button>
            </div>
          </form>
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b"><tr><th className="px-4 py-3">Item</th><th className="px-4 py-3">Batch</th><th className="px-4 py-3">Serial</th><th className="px-4 py-3">Expiry</th><th className="px-4 py-3">Godown</th><th className="px-4 py-3 text-right">Qty</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {batches.map((b) => (
                  <tr key={b.id}><td className="px-4 py-3 font-medium">{b.item_name}</td><td className="px-4 py-3 font-mono text-xs">{b.batch_no}</td><td className="px-4 py-3 font-mono text-xs">{b.serial_no || '—'}</td><td className="px-4 py-3">{b.expiry_date || '—'}</td><td className="px-4 py-3">{b.godown}</td><td className="px-4 py-3 text-right font-semibold">{b.qty}</td></tr>
                ))}
                {batches.length === 0 && <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-400">No batches recorded.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'transfers' && (
        <div className="space-y-4">
          <form onSubmit={addTransfer} className="bg-white rounded-xl border border-slate-200 p-5 grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
            <select value={tItemId} onChange={(e) => setTItemId(Number(e.target.value))} className="border border-slate-300 rounded-lg px-3 py-2 text-sm">
              {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
            </select>
            <input value={fromG} onChange={(e) => setFromG(e.target.value)} required placeholder="From Godown" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <input value={toG} onChange={(e) => setToG(e.target.value)} required placeholder="To Godown" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <input type="number" min="1" value={tQty} onChange={(e) => setTQty(e.target.value)} className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
            <button type="submit" className="bg-rose-600 text-white px-4 py-2 rounded-lg text-sm font-medium">Transfer Stock</button>
          </form>
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b"><tr><th className="px-4 py-3">Date</th><th className="px-4 py-3">Item</th><th className="px-4 py-3">From</th><th className="px-4 py-3">To</th><th className="px-4 py-3 text-right">Qty</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {transfers.map((t) => (
                  <tr key={t.id}><td className="px-4 py-3 text-slate-500">{t.transfer_date}</td><td className="px-4 py-3 font-medium">{t.item_name}</td><td className="px-4 py-3">{t.from_godown}</td><td className="px-4 py-3">{t.to_godown}</td><td className="px-4 py-3 text-right font-semibold">{t.qty}</td></tr>
                ))}
                {transfers.length === 0 && <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-400">No stock transfers yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'mfg' && (
        <div className="space-y-4">
          <form onSubmit={addMfg} className="bg-white rounded-xl border border-slate-200 p-5 grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
            <div><label className="block text-xs text-slate-500 mb-1">Finished Good</label><select value={finId} onChange={(e) => setFinId(Number(e.target.value))} className="w-full border border-slate-300 rounded-lg px-2 py-2 text-sm">{items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></div>
            <div><label className="block text-xs text-slate-500 mb-1">Produced Qty</label><input type="number" min="1" value={finQty} onChange={(e) => setFinQty(e.target.value)} className="w-full border border-slate-300 rounded-lg px-2 py-2 text-sm" /></div>
            <div><label className="block text-xs text-slate-500 mb-1">Raw Material</label><select value={rawId} onChange={(e) => setRawId(Number(e.target.value))} className="w-full border border-slate-300 rounded-lg px-2 py-2 text-sm">{items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></div>
            <div><label className="block text-xs text-slate-500 mb-1">Consumed Qty</label><input type="number" min="1" value={rawQty} onChange={(e) => setRawQty(e.target.value)} className="w-full border border-slate-300 rounded-lg px-2 py-2 text-sm" /></div>
            <button type="submit" className="bg-rose-600 text-white px-4 py-2 rounded-lg text-sm font-medium inline-flex items-center justify-center gap-1"><Factory className="w-4 h-4" /> Complete Job</button>
          </form>
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b"><tr><th className="px-4 py-3">Order #</th><th className="px-4 py-3">Date</th><th className="px-4 py-3">Finished Good</th><th className="px-4 py-3">Raw Material</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {mfgOrders.map((m) => (
                  <tr key={m.id}><td className="px-4 py-3 font-mono">{m.order_no}</td><td className="px-4 py-3">{m.order_date}</td><td className="px-4 py-3 text-emerald-700 font-medium">+{m.finished_qty} {m.finished_item_name}</td><td className="px-4 py-3 text-rose-700">-{m.raw_qty} {m.raw_item_name}</td></tr>
                ))}
                {mfgOrders.length === 0 && <tr><td colSpan={4} className="px-4 py-6 text-center text-slate-400">No manufacturing/job work orders yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'ocr' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-slate-800 flex items-center gap-2">
                <ScanText className="w-4 h-4 text-rose-600" /> Smart OCR Purchase Bill Scanner
              </h3>
              {ocrResult && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                  {ocrResult.engine} • {ocrResult.confidence}% confidence
                </span>
              )}
            </div>

            <label className="flex flex-col items-center justify-center border-2 border-dashed border-slate-300 hover:border-rose-400 rounded-xl p-5 cursor-pointer bg-slate-50 transition-colors">
              <FileUp className="w-6 h-6 text-rose-600 mb-1.5" />
              <span className="text-xs font-semibold text-slate-700">
                {ocrFileName ? `Selected: ${ocrFileName}` : 'Upload Purchase Bill (PDF, PNG, JPG, WEBP, TXT)'}
              </span>
              <span className="text-[11px] text-slate-400 mt-0.5">Extracts PDF streams &amp; Windows OCR offline</span>
              <input
                type="file"
                accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.csv"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleOcrFileUpload(f);
                }}
              />
            </label>

            {ocrPreviewUrl && ocrPreviewKind === 'image' && (
              <div className="border border-slate-200 rounded-lg overflow-hidden bg-slate-100 max-h-64 flex items-center justify-center">
                <img src={ocrPreviewUrl} alt="Uploaded purchase bill" className="max-h-64 object-contain" />
              </div>
            )}
            {ocrPreviewUrl && ocrPreviewKind === 'pdf' && (
              <iframe src={ocrPreviewUrl} title="PDF Bill Preview" className="w-full h-64 border border-slate-200 rounded-lg" />
            )}

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Bill Text (Editable / Paste Raw Text)</label>
              <textarea value={ocrText} onChange={(e) => setOcrText(e.target.value)} rows={6} className="w-full border border-slate-300 rounded-lg p-3 text-xs font-mono" />
            </div>
            <button onClick={() => void runOcr()} disabled={ocrBusy} className="bg-slate-900 hover:bg-slate-800 text-white px-4 py-2 rounded-lg text-sm font-medium">
              {ocrBusy ? 'Extracting...' : 'Extract Bill & Line Items'}
            </button>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-4">
            <h3 className="font-semibold text-slate-800">Extracted Purchase Bill Review</h3>
            {!ocrResult ? (
              <p className="text-sm text-slate-400 py-8 text-center">Upload a bill PDF/image or click Extract Bill &amp; Line Items to preview fields.</p>
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <label className="block text-slate-500 mb-1">Supplier Party</label>
                    <select value={ocrPartyId} onChange={(e) => setOcrPartyId(Number(e.target.value))} className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs">
                      {parties.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.gstin || 'Unreg'})</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-500 mb-1">Detected GSTIN</label>
                    <input value={ocrResult.supplier_gstin} onChange={(e) => setOcrResult({ ...ocrResult, supplier_gstin: e.target.value })} className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs font-mono" />
                  </div>
                  <div>
                    <label className="block text-slate-500 mb-1">Invoice No</label>
                    <input value={ocrResult.invoice_no} onChange={(e) => setOcrResult({ ...ocrResult, invoice_no: e.target.value })} className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs" />
                  </div>
                  <div>
                    <label className="block text-slate-500 mb-1">Invoice Date</label>
                    <input type="date" value={ocrResult.invoice_date} onChange={(e) => setOcrResult({ ...ocrResult, invoice_date: e.target.value })} className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs" />
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-700">Line Items ({ocrLines.length})</span>
                    <button
                      type="button"
                      onClick={() => setOcrLines([...ocrLines, { item_name: 'New Item', hsn_sac: '8471', qty: 1, rate: 0, gst_rate: 18, amount: 0 }])}
                      className="text-xs text-rose-600 font-medium hover:underline"
                    >
                      + Add Line
                    </button>
                  </div>
                  <div className="space-y-1.5 max-h-56 overflow-y-auto">
                    {ocrLines.map((l, idx) => (
                      <div key={idx} className="grid grid-cols-12 gap-1.5 items-center text-xs">
                        <input value={l.item_name} onChange={(e) => setOcrLines(ocrLines.map((x, i) => (i === idx ? { ...x, item_name: e.target.value } : x)))} className="col-span-4 border border-slate-300 rounded px-2 py-1" placeholder="Item" />
                        <input value={l.hsn_sac} onChange={(e) => setOcrLines(ocrLines.map((x, i) => (i === idx ? { ...x, hsn_sac: e.target.value } : x)))} className="col-span-2 border border-slate-300 rounded px-2 py-1 font-mono" placeholder="HSN" />
                        <input type="number" value={l.qty} onChange={(e) => setOcrLines(ocrLines.map((x, i) => (i === idx ? { ...x, qty: Number(e.target.value) } : x)))} className="col-span-2 border border-slate-300 rounded px-2 py-1 text-right" />
                        <input type="number" value={l.rate} onChange={(e) => setOcrLines(ocrLines.map((x, i) => (i === idx ? { ...x, rate: Number(e.target.value) } : x)))} className="col-span-2 border border-slate-300 rounded px-2 py-1 text-right" />
                        <input type="number" value={l.gst_rate} onChange={(e) => setOcrLines(ocrLines.map((x, i) => (i === idx ? { ...x, gst_rate: Number(e.target.value) } : x)))} className="col-span-1 border border-slate-300 rounded px-1 py-1 text-right" />
                        <button type="button" onClick={() => setOcrLines(ocrLines.filter((_, i) => i !== idx))} className="col-span-1 text-slate-400 hover:text-rose-600 flex justify-center">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 flex items-center justify-between text-xs">
                  <div>
                    <span className="text-slate-500">Detected Grand Total:</span>{' '}
                    <strong className="text-slate-900">{formatINR(ocrResult.grand_total)}</strong>
                  </div>
                  <button onClick={() => void saveOcrAsPurchase()} className="bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 rounded-lg text-xs font-semibold">
                    Save as Purchase Bill
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
