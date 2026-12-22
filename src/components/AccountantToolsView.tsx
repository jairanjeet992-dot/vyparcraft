import { useEffect, useState } from 'react';
import { AlertTriangle, Camera, CheckCircle2, FileSpreadsheet, MessageCircle, QrCode, ScanLine, Upload } from 'lucide-react';
import { api, formatINR } from '../api';
import type {
  BillDocumentResult,
  BillOcrResult,
  ChecklistItem,
  DocCollectionRemindersResult,
  DocCollectionResult,
  DocCollectionStatus,
  ClientDashboardRow,
  Company,
  DueDateEvent,
  EinvoiceQrResult,
  GstrCheckIssue,
  NoticeRecord,
  RegisterBill,
  SettlementRow,
  SmartChecksResult,
  SmartWarning,
  TdsCredit,
  TdsMatchResult,
  TallyImportParseResult,
  TallyPushResult,
  TallyTestResult,
} from '../types';

// Accountant automation Phase 2-5 screens. Plain English labels, and every
// import is review-first: nothing reaches the books without an explicit
// "Post selected" click.

export function fileToBase64(file: File): Promise<string> {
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

export function MappingEditor({
  headers,
  sampleRows,
  mapping,
  fieldOptions,
  onChange,
}: {
  headers: string[];
  sampleRows: string[][];
  mapping: Record<string, string>;
  fieldOptions: Array<{ field: string; label: string }>;
  onChange: (m: Record<string, string>) => void;
}) {
  return (
    <div className="overflow-x-auto border border-slate-200 rounded-lg">
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left">
          <tr>
            <th className="px-3 py-2">Column in your file</th>
            <th className="px-3 py-2">Example value</th>
            <th className="px-3 py-2">This column is</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {headers.map((h, idx) => (
            <tr key={idx}>
              <td className="px-3 py-2 font-medium">{h || `Column ${idx + 1}`}</td>
              <td className="px-3 py-2 text-slate-500">{sampleRows[0]?.[idx] || '—'}</td>
              <td className="px-3 py-2">
                <select
                  className="border border-slate-300 rounded-md px-2 py-1.5 bg-white"
                  value={mapping[String(idx)] || 'ignore'}
                  onChange={(e) => onChange({ ...mapping, [String(idx)]: e.target.value })}
                >
                  {fieldOptions.map((f) => (
                    <option key={f.field} value={f.field}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const REGISTER_FIELD_OPTIONS = [
  { field: 'invoice_no', label: 'Invoice / Bill No' },
  { field: 'invoice_date', label: 'Invoice Date' },
  { field: 'doc_type', label: 'Sale or Purchase' },
  { field: 'party_name', label: 'Party Name' },
  { field: 'party_gstin', label: 'Party GSTIN' },
  { field: 'place_of_supply', label: 'Place of Supply (state code)' },
  { field: 'item_name', label: 'Item Name' },
  { field: 'hsn_sac', label: 'HSN / SAC' },
  { field: 'qty', label: 'Quantity' },
  { field: 'rate', label: 'Rate (per unit, before tax)' },
  { field: 'discount_pct', label: 'Discount %' },
  { field: 'gst_rate', label: 'GST Rate %' },
  { field: 'taxable_value', label: 'Taxable Value' },
  { field: 'cgst', label: 'CGST Amount' },
  { field: 'sgst', label: 'SGST Amount' },
  { field: 'igst', label: 'IGST Amount' },
  { field: 'total', label: 'Invoice Total (with tax)' },
  { field: 'ignore', label: 'Ignore this column' },
];

function BillImportTab({ company, onRefresh }: { company: Company; onRefresh: () => Promise<void> }) {
  const [docType, setDocType] = useState<'sale' | 'purchase'>('purchase');
  const [file, setFile] = useState<{ name: string; base64: string } | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [sampleRows, setSampleRows] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [needsMapping, setNeedsMapping] = useState(false);
  const [bills, setBills] = useState<RegisterBill[]>([]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const [docResult, setDocResult] = useState<BillDocumentResult | null>(null);
  const [ocrNote, setOcrNote] = useState('');
  const [qrText, setQrText] = useState('');
  const [qrResult, setQrResult] = useState<EinvoiceQrResult | null>(null);

  // Bill photo OCR (review-only; editable fields, nothing auto-posted)
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState('');
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const [ocrResult, setOcrResult] = useState<BillOcrResult | null>(null);
  const [ocrReview, setOcrReview] = useState<Record<string, string>>({});

  const runPhotoOcr = async () => {
    if (!photoFile) return;
    setPhotoBusy(true);
    setPhotoError('');
    try {
      const base64 = await fileToBase64(photoFile);
      const res = await api.ocrBillPhoto(company.id, photoFile.name, base64);
      setOcrResult(res);
      const f = res.fields;
      setOcrReview({
        party_name: f?.party_name || '',
        party_gstin: f?.party_gstin || '',
        invoice_no: f?.invoice_no || '',
        invoice_date: f?.invoice_date || '',
        taxable_value: f?.taxable_value != null ? String(f.taxable_value) : '',
        cgst: f?.cgst != null ? String(f.cgst) : '',
        sgst: f?.sgst != null ? String(f.sgst) : '',
        igst: f?.igst != null ? String(f.igst) : '',
        cess: f?.cess != null ? String(f.cess) : '',
        gst_rate: f?.gst_rate != null ? String(f.gst_rate) : '',
        grand_total: f?.grand_total != null ? String(f.grand_total) : '',
      });
    } catch (e) {
      setPhotoError((e as Error).message);
      setOcrResult(null);
    } finally {
      setPhotoBusy(false);
    }
  };

  useEffect(() => {
    api
      .getOcrStatus()
      .then((s) => setOcrNote(s.message))
      .catch(() => setOcrNote(''));
  }, []);

  const runParse = async (withMapping?: Record<string, string>) => {
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.parseBillRegister({
        company_id: company.id,
        doc_type: docType,
        file_name: file.name,
        data_base64: file.base64,
        mapping: withMapping,
        save_mapping: Boolean(withMapping),
        source_name: docType,
      });
      setHeaders(res.headers);
      setSampleRows(res.sample_rows);
      setMapping(res.mapping);
      setNeedsMapping(res.needs_mapping);
      setBills(res.bills);
      setMessage(
        res.needs_mapping
          ? res.warnings.join(' ')
          : `${res.summary?.bill_count ?? 0} bill(s) read, ${res.summary?.duplicate_count ?? 0} duplicate(s), total ${formatINR(res.summary?.total_value ?? 0)}. Review below, then post.`,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const postSelected = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await api.postBillRegister(company.id, bills);
      setMessage(`Posted ${res.posted} bill(s).${res.skipped.length ? ` Skipped: ${res.skipped.join('; ')}` : ''}`);
      setBills((prev) => prev.filter((b) => !b.selected));
      await onRefresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const onDocFile = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    setError('');
    try {
      const base64 = await fileToBase64(f);
      setDocResult(await api.parseBillDocument(f.name, base64));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <h3 className="font-semibold text-slate-900 flex items-center gap-2">
          <FileSpreadsheet className="w-5 h-5 text-rose-600" /> Sales / Purchase Register Import (Excel or CSV)
        </h3>
        <p className="text-sm text-slate-500">
          Upload a register sheet. Columns are matched automatically; a new format asks you once and is remembered. Duplicate bills,
          wrong GSTINs and GSTR-2B presence are checked before posting. Nothing is posted until you click Post.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            <span className="block text-slate-500 mb-1">Register type</span>
            <select
              className="border border-slate-300 rounded-md px-2 py-2 bg-white"
              value={docType}
              onChange={(e) => setDocType(e.target.value as 'sale' | 'purchase')}
            >
              <option value="purchase">Purchase register</option>
              <option value="sale">Sales register</option>
            </select>
          </label>
          <label className="text-sm">
            <span className="block text-slate-500 mb-1">Excel / CSV file</span>
            <input
              type="file"
              accept=".xlsx,.xls,.csv,.tsv,.txt"
              className="text-sm"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) setFile({ name: f.name, base64: await fileToBase64(f) });
              }}
            />
          </label>
          <button
            disabled={!file || busy}
            onClick={() => void runParse()}
            className="bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-semibold flex items-center gap-2"
          >
            <Upload className="w-4 h-4" /> Read file
          </button>
        </div>
        {needsMapping && (
          <div className="space-y-3">
            <p className="text-sm text-amber-700 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4" /> New format — please confirm each column. This will be remembered.
            </p>
            <MappingEditor headers={headers} sampleRows={sampleRows} mapping={mapping} fieldOptions={REGISTER_FIELD_OPTIONS} onChange={setMapping} />
            <button
              disabled={busy}
              onClick={() => void runParse(mapping)}
              className="bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-semibold"
            >
              Use this mapping and read bills
            </button>
          </div>
        )}
        {bills.length > 0 && (
          <div className="space-y-3">
            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-left">
                  <tr>
                    <th className="px-3 py-2">Post?</th>
                    <th className="px-3 py-2">Bill No / Date</th>
                    <th className="px-3 py-2">Party</th>
                    <th className="px-3 py-2 text-right">Taxable</th>
                    <th className="px-3 py-2 text-right">Tax</th>
                    <th className="px-3 py-2 text-right">Total</th>
                    <th className="px-3 py-2">Checks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {bills.map((b, i) => (
                    <tr key={i} className={b.duplicate ? 'bg-amber-50' : ''}>
                      <td className="px-3 py-2">
                        <input
                          type="checkbox"
                          checked={b.selected}
                          onChange={(e) =>
                            setBills((prev) => prev.map((x, j) => (j === i ? { ...x, selected: e.target.checked } : x)))
                          }
                        />
                      </td>
                      <td className="px-3 py-2">
                        {b.invoice_no || '(no number)'}
                        <div className="text-xs text-slate-500">
                          {b.invoice_date || 'date not read'} · {b.doc_type}
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        {b.party_name || '—'}
                        <div className="text-xs text-slate-500">{b.party_gstin}</div>
                      </td>
                      <td className="px-3 py-2 text-right">{formatINR(b.taxable_total)}</td>
                      <td className="px-3 py-2 text-right">{formatINR(b.cgst + b.sgst + b.igst)}</td>
                      <td className="px-3 py-2 text-right font-medium">{formatINR(b.grand_total)}</td>
                      <td className="px-3 py-2 text-xs space-y-1">
                        {b.duplicate && <div className="text-amber-700">Duplicate: {b.duplicate}</div>}
                        {b.two_b_hint === 'in_2b' && <div className="text-emerald-700">Seen in GSTR-2B</div>}
                        {b.two_b_hint === 'not_in_2b' && <div className="text-amber-700">Not in GSTR-2B yet</div>}
                        {b.warnings.map((w, k) => (
                          <div key={k} className="text-amber-700">
                            {w}
                          </div>
                        ))}
                        {!b.duplicate && b.warnings.length === 0 && <div className="text-emerald-700">Looks fine</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button
              disabled={busy || !bills.some((b) => b.selected)}
              onClick={() => void postSelected()}
              className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-semibold"
            >
              Post selected bills to books
            </button>
          </div>
        )}
      </section>

      <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <h3 className="font-semibold text-slate-900 flex items-center gap-2">
          <ScanLine className="w-5 h-5 text-rose-600" /> Single Bill PDF (text-based)
        </h3>
        <p className="text-sm text-slate-500">
          Text-based PDF bills are read directly. Bill ki photo ke liye neeche wala Photo OCR use karo. {ocrNote}
        </p>
        <input type="file" accept=".pdf,.txt" className="text-sm" onChange={(e) => void onDocFile(e.target.files?.[0])} />
        {docResult && (
          <div className={`rounded-lg border p-4 text-sm space-y-2 ${docResult.status === 'needs_ocr' ? 'border-amber-300 bg-amber-50' : 'border-emerald-300 bg-emerald-50'}`}>
            <p className="flex items-center gap-2 font-medium">
              {docResult.status === 'needs_ocr' ? <AlertTriangle className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
              {docResult.status === 'needs_ocr' ? 'Needs OCR — no data guessed' : 'Bill read — please review'}
            </p>
            <p>{docResult.message}</p>
            {docResult.bill && (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                <span>Supplier: {docResult.bill.supplier_name || '—'}</span>
                <span>GSTIN: {docResult.bill.supplier_gstin || '—'}</span>
                <span>Bill No: {docResult.bill.invoice_no}</span>
                <span>Date: {docResult.bill.invoice_date}</span>
                <span>Taxable: {formatINR(docResult.bill.subtotal)}</span>
                <span>CGST+SGST+IGST: {formatINR(docResult.bill.cgst + docResult.bill.sgst + docResult.bill.igst)}</span>
                <span>Total: {formatINR(docResult.bill.grand_total)}</span>
                <span>Confidence: {docResult.bill.confidence}%</span>
              </div>
            )}
          </div>
        )}
      </section>

      <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <h3 className="font-semibold text-slate-900 flex items-center gap-2">
          <Camera className="w-5 h-5 text-rose-600" /> Bill Photo OCR (photo se bill padho)
        </h3>
        <p className="text-sm text-slate-500">
          Bill ki saaf photo upload karo (PNG/JPG/WebP, max 10 MB). Jo fields photo se padhe jayenge wahi dikhenge — jo nahi
          padha gaya wo khaali rahega, kuch guess nahi hoga. Review karke fields theek kar sakte ho; ye screen books me kuch
          post nahi karti — final entry review ke baad khud karni hai. Pehli baar OCR data download hone me thoda samay lag
          sakta hai.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            <span className="block text-slate-500 mb-1">Bill photo</span>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp,image/bmp,image/gif,image/tiff"
              className="text-sm"
              onChange={(e) => {
                const f = e.target.files?.[0] || null;
                setPhotoFile(f);
                setOcrResult(null);
                setPhotoError('');
                if (photoPreview) URL.revokeObjectURL(photoPreview);
                setPhotoPreview(f ? URL.createObjectURL(f) : '');
              }}
            />
          </label>
          <button
            disabled={!photoFile || photoBusy}
            onClick={() => void runPhotoOcr()}
            className="bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-semibold flex items-center gap-2"
          >
            <ScanLine className="w-4 h-4" /> {photoBusy ? 'Photo padh raha hai…' : 'Photo se bill padho (OCR)'}
          </button>
        </div>
        {photoPreview && <img src={photoPreview} alt="Bill photo preview" className="max-h-64 rounded-lg border border-slate-200" />}
        {photoError && <p className="text-sm text-rose-600">{photoError}</p>}
        {ocrResult && (
          <div
            className={`rounded-lg border p-4 text-sm space-y-3 ${
              ocrResult.status === 'ok' ? 'border-emerald-300 bg-emerald-50' : 'border-amber-300 bg-amber-50'
            }`}
          >
            <p className="flex items-center gap-2 font-medium">
              {ocrResult.status === 'ok' ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
              {ocrResult.status === 'ok'
                ? `Bill padha gaya (${ocrResult.engine}) — har field check karke theek karo`
                : ocrResult.status === 'unreadable'
                  ? 'Photo saaf nahi padhi gayi (unreadable) — kuch guess nahi kiya gaya'
                  : 'Photo OCR is computer par nahi chal paya (needs_ocr) — koi data nahi banaya gaya'}
            </p>
            {ocrResult.message && <p>{ocrResult.message}</p>}
            {ocrResult.fields && (
              <>
                <p className="text-xs text-slate-600">
                  Fields mile: confidence {ocrResult.fields.confidence}%
                  {ocrResult.ocr_confidence != null ? ` · OCR confidence ${ocrResult.ocr_confidence}%` : ''} · khaali field matlab
                  photo se nahi padha gaya.
                </p>
                <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                  {(
                    [
                      ['party_name', 'Party name', 'text'],
                      ['party_gstin', 'Party GSTIN', 'text'],
                      ['invoice_no', 'Invoice / Bill No', 'text'],
                      ['invoice_date', 'Invoice date', 'date'],
                      ['taxable_value', 'Taxable value (₹)', 'number'],
                      ['cgst', 'CGST (₹)', 'number'],
                      ['sgst', 'SGST (₹)', 'number'],
                      ['igst', 'IGST (₹)', 'number'],
                      ['cess', 'Cess (₹)', 'number'],
                      ['gst_rate', 'GST rate %', 'number'],
                      ['grand_total', 'Grand total (₹)', 'number'],
                    ] as const
                  ).map(([key, label, type]) => (
                    <label key={key} className="text-xs">
                      <span className="block text-slate-500 mb-1">{label}</span>
                      <input
                        type={type}
                        className="w-full border border-slate-300 rounded-md px-2 py-1.5 bg-white text-sm"
                        value={ocrReview[key] || ''}
                        placeholder="Nahi padha gaya"
                        onChange={(e) => setOcrReview((prev) => ({ ...prev, [key]: e.target.value }))}
                      />
                    </label>
                  ))}
                  <div className="text-xs">
                    <span className="block text-slate-500 mb-1">Total tax (photo se)</span>
                    <div className="px-2 py-1.5 text-sm font-medium">
                      {ocrResult.fields.total_tax != null ? formatINR(ocrResult.fields.total_tax) : '—'}
                    </div>
                  </div>
                </div>
                {ocrResult.fields.items.length > 0 && (
                  <div className="overflow-x-auto border border-slate-200 rounded-lg bg-white">
                    <table className="w-full text-sm">
                      <thead className="bg-slate-50 text-left">
                        <tr>
                          <th className="px-3 py-2">Item (photo se)</th>
                          <th className="px-3 py-2">HSN</th>
                          <th className="px-3 py-2 text-right">Qty</th>
                          <th className="px-3 py-2 text-right">Rate</th>
                          <th className="px-3 py-2 text-right">GST %</th>
                          <th className="px-3 py-2 text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {ocrResult.fields.items.map((it, i) => (
                          <tr key={i}>
                            <td className="px-3 py-2">{it.item_name}</td>
                            <td className="px-3 py-2">{it.hsn_sac || '—'}</td>
                            <td className="px-3 py-2 text-right">{it.qty}</td>
                            <td className="px-3 py-2 text-right">{formatINR(it.rate)}</td>
                            <td className="px-3 py-2 text-right">{it.gst_rate}</td>
                            <td className="px-3 py-2 text-right">{formatINR(it.amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {ocrResult.fields.warnings.length > 0 && (
                  <ul className="list-disc pl-5 text-amber-800 space-y-0.5">
                    {ocrResult.fields.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                )}
              </>
            )}
            {ocrResult.raw_text && (
              <details>
                <summary className="cursor-pointer text-xs text-slate-600">Photo se padha gaya pura text dekho</summary>
                <pre className="mt-2 whitespace-pre-wrap text-xs bg-white border border-slate-200 rounded-lg p-3 max-h-64 overflow-auto">
                  {ocrResult.raw_text}
                </pre>
              </details>
            )}
          </div>
        )}
      </section>

      <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <h3 className="font-semibold text-slate-900 flex items-center gap-2">
          <QrCode className="w-5 h-5 text-rose-600" /> E-Invoice QR Code Text
        </h3>
        <p className="text-sm text-slate-500">
          Scan the QR on an e-invoice with any QR app and paste the long text here to read the invoice summary.
        </p>
        <textarea
          className="w-full border border-slate-300 rounded-lg p-3 text-sm font-mono"
          rows={3}
          placeholder="Paste QR code text here"
          value={qrText}
          onChange={(e) => setQrText(e.target.value)}
        />
        <button
          disabled={!qrText.trim() || busy}
          onClick={async () => {
            setError('');
            try {
              setQrResult(await api.parseEinvoiceQr(qrText));
            } catch (e) {
              setError((e as Error).message);
              setQrResult(null);
            }
          }}
          className="bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-semibold"
        >
          Read QR details
        </button>
        {qrResult && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm grid grid-cols-2 md:grid-cols-3 gap-2">
            <span>Seller GSTIN: {qrResult.seller_gstin || '—'}</span>
            <span>Buyer GSTIN: {qrResult.buyer_gstin || '—'}</span>
            <span>
              Document: {qrResult.doc_no} ({qrResult.doc_type})
            </span>
            <span>Date: {qrResult.doc_date}</span>
            <span>Total: {formatINR(qrResult.total_value)}</span>
            <span>Main HSN: {qrResult.main_hsn || '—'}</span>
            <span className="col-span-2 md:col-span-3 break-all">IRN: {qrResult.irn || '—'}</span>
            <span className="col-span-2 md:col-span-3 text-amber-700">{qrResult.note}</span>
          </div>
        )}
      </section>

      {message && <p className="text-sm text-emerald-700">{message}</p>}
      {error && <p className="text-sm text-rose-600">{error}</p>}
    </div>
  );
}

const SETTLEMENT_FIELD_OPTIONS = [
  { field: 'order_id', label: 'Order ID' },
  { field: 'order_date', label: 'Order / Shipment Date' },
  { field: 'item_name', label: 'Item / Product Name' },
  { field: 'hsn_sac', label: 'HSN / SAC' },
  { field: 'qty', label: 'Quantity' },
  { field: 'gross_amount', label: 'Gross / Item Price Total' },
  { field: 'discount', label: 'Discount Given' },
  { field: 'shipping_charged', label: 'Shipping Charged to Buyer' },
  { field: 'gst_rate', label: 'GST Rate %' },
  { field: 'taxable_value', label: 'Taxable Value' },
  { field: 'cgst', label: 'CGST Amount' },
  { field: 'sgst', label: 'SGST Amount' },
  { field: 'igst', label: 'IGST Amount' },
  { field: 'fees', label: 'Marketplace Fees / Commission' },
  { field: 'tcs', label: 'TCS Deducted' },
  { field: 'tds', label: 'TDS Deducted' },
  { field: 'net_payout', label: 'Net Payout / Settlement Amount' },
  { field: 'buyer_state', label: 'Buyer State (code or name)' },
  { field: 'buyer_gstin', label: 'Buyer GSTIN' },
  { field: 'ignore', label: 'Ignore this column' },
];

function TallyTab({ company, onRefresh }: { company: Company; onRefresh: () => Promise<void> }) {
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tally, setTally] = useState<TallyImportParseResult | null>(null);

  const [marketplace, setMarketplace] = useState('Amazon');
  const [settleFile, setSettleFile] = useState<{ name: string; base64: string } | null>(null);
  const [includeTax, setIncludeTax] = useState(true);
  const [headers, setHeaders] = useState<string[]>([]);
  const [sampleRows, setSampleRows] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [needsMapping, setNeedsMapping] = useState(false);
  const [rows, setRows] = useState<SettlementRow[]>([]);

  // TallyPrime direct push (HTTP XML on localhost:9000 by default)
  const [tallyUrl, setTallyUrl] = useState(() => localStorage.getItem('vyparcraft_tally_url') || 'http://localhost:9000');
  const [tallyTest, setTallyTest] = useState<TallyTestResult | null>(null);
  const [tallyCompany, setTallyCompany] = useState(company.name);
  const [pushFrom, setPushFrom] = useState('');
  const [pushTo, setPushTo] = useState('');
  const [pushBusy, setPushBusy] = useState(false);
  const [pushResult, setPushResult] = useState<TallyPushResult | null>(null);
  const [pushError, setPushError] = useState('');

  const saveTallyUrl = (value: string) => {
    setTallyUrl(value);
    localStorage.setItem('vyparcraft_tally_url', value);
  };

  const testTally = async () => {
    setPushBusy(true);
    setPushError('');
    setPushResult(null);
    try {
      const res = await api.testTallyConnection(tallyUrl);
      setTallyTest(res);
      if (res.companies.length > 0 && !res.companies.includes(tallyCompany)) {
        setTallyCompany(res.companies[0]);
      }
    } catch (e) {
      setPushError((e as Error).message);
      setTallyTest(null);
    } finally {
      setPushBusy(false);
    }
  };

  const pushToTally = async (kind: 'masters' | 'vouchers' | 'combined') => {
    setPushBusy(true);
    setPushError('');
    try {
      const res = await api.pushToTally({
        company_id: company.id,
        url: tallyUrl,
        tally_company: tallyCompany,
        kind,
        from: pushFrom || undefined,
        to: pushTo || undefined,
      });
      setPushResult(res);
    } catch (e) {
      setPushError((e as Error).message);
      setPushResult(null);
    } finally {
      setPushBusy(false);
    }
  };

  const tallyOffHint =
    'Tally band hai ya connect nahi ho raha. TallyPrime kholo, company open rakho, phir Gateway of Tally → F1 Help → Settings → Connectivity me "TallyPrime acts as Server" on karke port 9000 rakho. (Tally is not reachable — open TallyPrime, keep the company open, and enable its HTTP server on port 9000.)';

  const onTallyFile = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    setError('');
    try {
      const base64 = await fileToBase64(f);
      const res = await api.parseTallyImport(company.id, base64);
      setTally(res);
      setMessage(
        `Tally file read: ${res.summary.ledgers} ledger(s), ${res.summary.stock_items} stock item(s), ${res.summary.vouchers} voucher(s)` +
          `${res.summary.unsupported ? `, ${res.summary.unsupported} unsupported voucher(s) will be skipped` : ''}. Review and post below.`,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const postTally = async () => {
    if (!tally) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.postTallyImport(company.id, tally.ledgers, tally.stock_items, tally.vouchers);
      setMessage(
        `Posted from Tally: ${res.invoices_posted} invoice(s), ${res.payments_posted} payment(s), ${res.parties_created} new party(ies), ${res.items_created} new item(s).` +
          (res.skipped.length ? ` Skipped: ${res.skipped.join('; ')}` : ''),
      );
      setTally(null);
      await onRefresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const runSettlementParse = async (withMapping?: Record<string, string>) => {
    if (!settleFile) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.parseSettlement({
        company_id: company.id,
        marketplace,
        file_name: settleFile.name,
        data_base64: settleFile.base64,
        mapping: withMapping,
        save_mapping: Boolean(withMapping),
        amounts_include_tax: includeTax,
      });
      setHeaders(res.headers);
      setSampleRows(res.sample_rows);
      setMapping(res.mapping);
      setNeedsMapping(res.needs_mapping);
      setRows(res.rows);
      setMessage(
        res.needs_mapping
          ? res.warnings.join(' ')
          : `${res.summary?.row_count ?? 0} order(s) read. Sales ${formatINR(res.summary?.total_sales ?? 0)}, fees ${formatINR(res.summary?.total_fees ?? 0)}, TCS ${formatINR(res.summary?.total_tcs ?? 0)}. Review below, then post.`,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const postSettlement = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await api.postSettlement(company.id, marketplace, rows);
      setMessage(
        `Posted ${res.posted} sale(s) and ${res.fee_expenses} marketplace fee expense(s).` +
          (res.skipped.length ? ` Skipped: ${res.skipped.join('; ')}` : ''),
      );
      setRows((prev) => prev.filter((r) => !r.selected));
      await onRefresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
            <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <h3 className="font-semibold text-slate-900">TallyPrime Direct Push (bina file ke, seedha Tally me)</h3>
        <p className="text-sm text-slate-500">
          TallyPrime khula ho aur uska HTTP server on ho (default <span className="font-mono">http://localhost:9000</span>) to
          masters/vouchers seedha Tally me bhej sakte ho. Tally usi computer par hona chahiye jahan VyparCraft server chal raha
          hai (ya same local network par). Pehle Test Connection karo, phir Push.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            <span className="block text-slate-500 mb-1">Tally URL</span>
            <input
              className="border border-slate-300 rounded-md px-2 py-2 w-64 font-mono text-sm"
              value={tallyUrl}
              onChange={(e) => saveTallyUrl(e.target.value)}
              placeholder="http://localhost:9000"
            />
          </label>
          <button
            disabled={pushBusy || !tallyUrl.trim()}
            onClick={() => void testTally()}
            className="bg-slate-800 hover:bg-slate-900 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-semibold"
          >
            {pushBusy ? 'Check ho raha hai…' : 'Test Connection'}
          </button>
          <label className="text-sm">
            <span className="block text-slate-500 mb-1">Tally company (jo Tally me khuli hai)</span>
            {tallyTest && tallyTest.companies.length > 0 ? (
              <select
                className="border border-slate-300 rounded-md px-2 py-2 bg-white"
                value={tallyCompany}
                onChange={(e) => setTallyCompany(e.target.value)}
              >
                {tallyTest.companies.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            ) : (
              <input
                className="border border-slate-300 rounded-md px-2 py-2 w-64"
                value={tallyCompany}
                onChange={(e) => setTallyCompany(e.target.value)}
                placeholder="Tally me khuli company ka naam"
              />
            )}
          </label>
          <label className="text-sm">
            <span className="block text-slate-500 mb-1">Vouchers from</span>
            <input type="date" className="border border-slate-300 rounded-md px-2 py-2" value={pushFrom} onChange={(e) => setPushFrom(e.target.value)} />
          </label>
          <label className="text-sm">
            <span className="block text-slate-500 mb-1">Vouchers to</span>
            <input type="date" className="border border-slate-300 rounded-md px-2 py-2" value={pushTo} onChange={(e) => setPushTo(e.target.value)} />
          </label>
        </div>
        {tallyTest && (
          <div
            className={`rounded-lg border p-3 text-sm space-y-1 ${
              tallyTest.ok ? 'border-emerald-300 bg-emerald-50' : 'border-amber-300 bg-amber-50'
            }`}
          >
            <p className="font-medium flex items-center gap-2">
              {tallyTest.ok ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
              {tallyTest.ok
                ? `Tally connect ho gaya (${tallyTest.url})`
                : tallyTest.status === 'tally_off'
                  ? 'Tally se connect nahi hua'
                  : `Connection problem (${tallyTest.status})`}
            </p>
            <p>{tallyTest.message}</p>
            {tallyTest.status === 'tally_off' && <p>{tallyOffHint}</p>}
            {tallyTest.companies.length > 0 && <p>Khuli companies: {tallyTest.companies.join(', ')}</p>}
            {tallyTest.line_errors.map((err, i) => (
              <p key={i} className="text-rose-700">
                {err}
              </p>
            ))}
          </div>
        )}
        <div className="flex flex-wrap gap-3">
          <button
            disabled={pushBusy || !tallyCompany.trim()}
            onClick={() => void pushToTally('masters')}
            className="bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-semibold"
          >
            Push Masters (parties + items)
          </button>
          <button
            disabled={pushBusy || !tallyCompany.trim()}
            onClick={() => void pushToTally('vouchers')}
            className="bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-semibold"
          >
            Push Vouchers (bills + payments)
          </button>
          <button
            disabled={pushBusy || !tallyCompany.trim()}
            onClick={() => void pushToTally('combined')}
            className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-semibold"
          >
            Push Both (masters + vouchers)
          </button>
        </div>
        {pushError && <p className="text-sm text-rose-600">{pushError}</p>}
        {pushResult && (
          <div
            className={`rounded-lg border p-4 text-sm space-y-2 ${
              pushResult.ok ? 'border-emerald-300 bg-emerald-50' : 'border-amber-300 bg-amber-50'
            }`}
          >
            <p className="font-medium flex items-center gap-2">
              {pushResult.ok ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
              {pushResult.ok
                ? `Push ho gaya — "${pushResult.tally_company}" (${pushResult.kind})`
                : pushResult.status === 'tally_off'
                  ? 'Push nahi hua — Tally band hai'
                  : `Push problem (${pushResult.status})`}
            </p>
            <p>{pushResult.message}</p>
            {pushResult.status === 'tally_off' && <p>{tallyOffHint}</p>}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
              <span>Bheja: {pushResult.sent.parties} parties, {pushResult.sent.items} items</span>
              <span>Bheja: {pushResult.sent.invoices} bills, {pushResult.sent.payments} payments</span>
              <span>Tally created: {pushResult.counts.created}</span>
              <span>Tally altered: {pushResult.counts.altered}</span>
              <span>Ignored: {pushResult.counts.ignored}</span>
              <span>Errors: {pushResult.counts.errors}</span>
              <span>Exceptions: {pushResult.counts.exceptions}</span>
              {pushResult.counts.last_vch_id && <span>Last voucher ID: {pushResult.counts.last_vch_id}</span>}
            </div>
            {pushResult.line_errors.length > 0 && (
              <ul className="list-disc pl-5 text-rose-700 space-y-0.5">
                {pushResult.line_errors.map((err, i) => (
                  <li key={i}>{err}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

<section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <h3 className="font-semibold text-slate-900">Export to Tally (XML)</h3>
        <p className="text-sm text-slate-500">
          Download the XML and import it in Tally (Gateway of Tally → Import Data → Masters / Vouchers). Masters first, then vouchers.
        </p>
        <div className="flex flex-wrap gap-3">
          {(
            [
              ['masters', 'Download Masters (ledgers + stock items)'],
              ['vouchers', 'Download Vouchers (sales, purchase, receipts, payments)'],
              ['both', 'Download Both in One File'],
            ] as const
          ).map(([kind, label]) => (
            <a
              key={kind}
              href={api.tallyExportUrl(company.id, kind)}
              className="bg-slate-800 hover:bg-slate-900 text-white px-4 py-2 rounded-lg text-sm font-semibold"
            >
              {label}
            </a>
          ))}
        </div>
      </section>

      <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <h3 className="font-semibold text-slate-900">Import from Tally (XML)</h3>
        <p className="text-sm text-slate-500">
          In Tally, export Masters or Day Book as XML and upload it here. Sales, Purchase, Credit/Debit Notes, Receipts and Payments
          are imported after your review. Journal and Contra vouchers are shown but not imported.
        </p>
        <input type="file" accept=".xml,.txt" className="text-sm" onChange={(e) => void onTallyFile(e.target.files?.[0])} />
        {tally && (
          <div className="space-y-4">
            {tally.ledgers.length > 0 && (
              <div>
                <p className="text-sm font-medium mb-2">Ledgers (parties)</p>
                <div className="flex flex-wrap gap-2">
                  {tally.ledgers.map((l, i) => (
                    <label key={i} className="text-xs border border-slate-200 rounded-lg px-2 py-1.5 flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        disabled={l.kind === 'other'}
                        checked={l.selected}
                        onChange={(e) =>
                          setTally({ ...tally, ledgers: tally.ledgers.map((x, j) => (j === i ? { ...x, selected: e.target.checked } : x)) })
                        }
                      />
                      {l.name} <span className="text-slate-400">({l.kind === 'other' ? l.parent || 'other ledger — not a party' : l.kind})</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
            {tally.stock_items.length > 0 && (
              <div>
                <p className="text-sm font-medium mb-2">Stock items</p>
                <div className="flex flex-wrap gap-2">
                  {tally.stock_items.map((it, i) => (
                    <label key={i} className="text-xs border border-slate-200 rounded-lg px-2 py-1.5 flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={it.selected}
                        onChange={(e) =>
                          setTally({
                            ...tally,
                            stock_items: tally.stock_items.map((x, j) => (j === i ? { ...x, selected: e.target.checked } : x)),
                          })
                        }
                      />
                      {it.name} <span className="text-slate-400">HSN {it.hsn_sac || '—'} · GST {it.gst_rate}%</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
            {tally.vouchers.length > 0 && (
              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-left">
                    <tr>
                      <th className="px-3 py-2">Post?</th>
                      <th className="px-3 py-2">Voucher</th>
                      <th className="px-3 py-2">Party</th>
                      <th className="px-3 py-2 text-right">Taxable</th>
                      <th className="px-3 py-2 text-right">Tax</th>
                      <th className="px-3 py-2 text-right">Total</th>
                      <th className="px-3 py-2">Checks</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {tally.vouchers.map((v, i) => (
                      <tr key={i} className={v.kind === 'unsupported' ? 'bg-slate-50 text-slate-400' : v.duplicate ? 'bg-amber-50' : ''}>
                        <td className="px-3 py-2">
                          <input
                            type="checkbox"
                            disabled={v.kind === 'unsupported'}
                            checked={v.selected}
                            onChange={(e) =>
                              setTally({
                                ...tally,
                                vouchers: tally.vouchers.map((x, j) => (j === i ? { ...x, selected: e.target.checked } : x)),
                              })
                            }
                          />
                        </td>
                        <td className="px-3 py-2">
                          {v.voucher_type} {v.number}
                          <div className="text-xs text-slate-500">{v.date}</div>
                        </td>
                        <td className="px-3 py-2">{v.party_name}</td>
                        <td className="px-3 py-2 text-right">{formatINR(v.taxable)}</td>
                        <td className="px-3 py-2 text-right">{formatINR(v.cgst + v.sgst + v.igst)}</td>
                        <td className="px-3 py-2 text-right font-medium">{formatINR(v.total)}</td>
                        <td className="px-3 py-2 text-xs">
                          {v.duplicate && <div className="text-amber-700">{v.duplicate}</div>}
                          {v.warnings.map((w, k) => (
                            <div key={k} className="text-amber-700">
                              {w}
                            </div>
                          ))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <button
              disabled={busy}
              onClick={() => void postTally()}
              className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-semibold"
            >
              Post selected from Tally
            </button>
          </div>
        )}
      </section>

      <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <h3 className="font-semibold text-slate-900">E-Commerce Settlement Import (Amazon / Flipkart / Meesho)</h3>
        <p className="text-sm text-slate-500">
          Upload the settlement sheet. Each order becomes a sales invoice after review; marketplace fees are posted as expenses. TCS/TDS
          deducted is noted on the invoice.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            <span className="block text-slate-500 mb-1">Marketplace</span>
            <select
              className="border border-slate-300 rounded-md px-2 py-2 bg-white"
              value={marketplace}
              onChange={(e) => setMarketplace(e.target.value)}
            >
              <option>Amazon</option>
              <option>Flipkart</option>
              <option>Meesho</option>
              <option>Other Marketplace</option>
            </select>
          </label>
          <label className="text-sm">
            <span className="block text-slate-500 mb-1">Settlement Excel / CSV</span>
            <input
              type="file"
              accept=".xlsx,.xls,.csv,.tsv,.txt"
              className="text-sm"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) setSettleFile({ name: f.name, base64: await fileToBase64(f) });
              }}
            />
          </label>
          <label className="text-sm flex items-center gap-2 pb-2">
            <input type="checkbox" checked={includeTax} onChange={(e) => setIncludeTax(e.target.checked)} />
            Sheet amounts include GST
          </label>
          <button
            disabled={!settleFile || busy}
            onClick={() => void runSettlementParse()}
            className="bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-semibold"
          >
            Read sheet
          </button>
        </div>
        {needsMapping && (
          <div className="space-y-3">
            <p className="text-sm text-amber-700">New format — please confirm each column. This will be remembered for {marketplace}.</p>
            <MappingEditor headers={headers} sampleRows={sampleRows} mapping={mapping} fieldOptions={SETTLEMENT_FIELD_OPTIONS} onChange={setMapping} />
            <button
              disabled={busy}
              onClick={() => void runSettlementParse(mapping)}
              className="bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-semibold"
            >
              Use this mapping and read orders
            </button>
          </div>
        )}
        {rows.length > 0 && (
          <div className="space-y-3">
            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-left">
                  <tr>
                    <th className="px-3 py-2">Post?</th>
                    <th className="px-3 py-2">Order</th>
                    <th className="px-3 py-2 text-right">Sale Total</th>
                    <th className="px-3 py-2 text-right">Fees</th>
                    <th className="px-3 py-2 text-right">TCS/TDS</th>
                    <th className="px-3 py-2 text-right">Net Payout</th>
                    <th className="px-3 py-2">Checks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map((r, i) => (
                    <tr key={i} className={r.duplicate ? 'bg-amber-50' : ''}>
                      <td className="px-3 py-2">
                        <input
                          type="checkbox"
                          checked={r.selected}
                          onChange={(e) => setRows((prev) => prev.map((x, j) => (j === i ? { ...x, selected: e.target.checked } : x)))}
                        />
                      </td>
                      <td className="px-3 py-2">
                        {r.order_id}
                        <div className="text-xs text-slate-500">
                          {r.date} · {r.item_name}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right">{formatINR(r.total)}</td>
                      <td className="px-3 py-2 text-right">{formatINR(r.fees)}</td>
                      <td className="px-3 py-2 text-right">{formatINR(r.tcs + r.tds)}</td>
                      <td className="px-3 py-2 text-right">{r.net_payout === null ? '—' : formatINR(r.net_payout)}</td>
                      <td className="px-3 py-2 text-xs">
                        {r.duplicate && <div className="text-amber-700">{r.duplicate}</div>}
                        {r.warnings.map((w, k) => (
                          <div key={k} className="text-amber-700">
                            {w}
                          </div>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button
              disabled={busy || !rows.some((r) => r.selected)}
              onClick={() => void postSettlement()}
              className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-semibold"
            >
              Post selected orders as sales
            </button>
          </div>
        )}
      </section>

      {message && <p className="text-sm text-emerald-700">{message}</p>}
      {error && <p className="text-sm text-rose-600">{error}</p>}
    </div>
  );
}

function ClientWorkTab({
  company,
  period,
  onSwitchCompany,
}: {
  company: Company;
  period: string;
  onSwitchCompany: (id: number) => void;
}) {
  const [dashboard, setDashboard] = useState<ClientDashboardRow[]>([]);
  const [dueDates, setDueDates] = useState<DueDateEvent[]>([]);
  const [dueNote, setDueNote] = useState('');
  const [settings, setSettings] = useState<{ gst_filing_frequency: string; tds_enabled: boolean; advance_tax_applicable: boolean } | null>(null);
  const [checklist, setChecklist] = useState<ChecklistItem[]>([]);
  const [template, setTemplate] = useState('');
  const [validation, setValidation] = useState<{ issues: GstrCheckIssue[]; score: number; summary: { fail: number; warn: number; checked: number } } | null>(null);
  const [notices, setNotices] = useState<NoticeRecord[]>([]);
  const [noticeForm, setNoticeForm] = useState({ notice_type: 'GST', reference_no: '', section: '', period, due_date: '', amount: '', notes: '' });
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  // Document collection (WhatsApp one-click reminders; never auto-sent)
  const [docCollection, setDocCollection] = useState<DocCollectionResult | null>(null);
  const [docReminders, setDocReminders] = useState<DocCollectionRemindersResult | null>(null);
  const [docPhone, setDocPhone] = useState('');
  const [docDueDate, setDocDueDate] = useState('');
  const [docBusy, setDocBusy] = useState(false);
  const [docError, setDocError] = useState('');

  const loadDocCollection = async () => {
    try {
      const [collection, reminders] = await Promise.all([
        api.getDocCollection(company.id, period),
        api.getDocCollectionReminders(period),
      ]);
      setDocCollection(collection);
      setDocReminders(reminders);
      setDocPhone(collection.phone || company.phone || '');
      setDocDueDate(collection.due_date || '');
      setDocError('');
    } catch (e) {
      setDocError((e as Error).message);
    }
  };

  const saveDocSettings = async () => {
    setDocBusy(true);
    try {
      const collection = await api.saveDocCollection({
        company_id: company.id,
        period,
        due_date: docDueDate || null,
        phone: docPhone.trim(),
      });
      setDocCollection(collection);
      setDocReminders(await api.getDocCollectionReminders(period));
      setMessage('Document collection settings saved (due date / WhatsApp number).');
      setDocError('');
    } catch (e) {
      setDocError((e as Error).message);
    } finally {
      setDocBusy(false);
    }
  };

  const setDocStatus = async (docType: string, status: DocCollectionStatus) => {
    setDocBusy(true);
    try {
      const collection = await api.updateDocCollectionStatus({
        company_id: company.id,
        period,
        doc_type: docType,
        status,
      });
      setDocCollection(collection);
      setDocReminders(await api.getDocCollectionReminders(period));
      // Dashboard / legacy checklist are synced server-side; refresh them.
      const [dash, check] = await Promise.all([api.getClientDashboard(period), api.getChecklist(company.id, period)]);
      setDashboard(dash.rows);
      setChecklist(check.items);
      setDocError('');
    } catch (e) {
      setDocError((e as Error).message);
    } finally {
      setDocBusy(false);
    }
  };

  const load = async () => {
    try {
      const [dash, dues, check, tmpl, val, nts] = await Promise.all([
        api.getClientDashboard(period),
        api.getDueDates(company.id),
        api.getChecklist(company.id, period),
        api.getDocRequestTemplate(company.id, period),
        api.getGstrValidation(company.id, period),
        api.getNotices(company.id),
      ]);
      setDashboard(dash.rows);
      setDueDates(dues.due_dates);
      setDueNote(dues.note);
      setSettings(dues.settings);
      setChecklist(check.items);
      setTemplate(tmpl.text);
      setValidation(val);
      setNotices(nts);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  useEffect(() => {
    void load();
    void loadDocCollection();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [company.id, period]);

  const saveChecklist = async (items: ChecklistItem[]) => {
    setChecklist(items);
    try {
      const res = await api.updateChecklist(company.id, period, items);
      setChecklist(res.items);
      const tmpl = await api.getDocRequestTemplate(company.id, period);
      setTemplate(tmpl.text);
      const dash = await api.getClientDashboard(period);
      setDashboard(dash.rows);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const saveSettings = async (patch: Partial<{ gst_filing_frequency: string; tds_enabled: boolean; advance_tax_applicable: boolean }>) => {
    if (!settings) return;
    const next = { ...settings, ...patch };
    setSettings(next);
    try {
      await api.updateCaCompanySettings({ company_id: company.id, ...patch });
      const dues = await api.getDueDates(company.id);
      setDueDates(dues.due_dates);
      setMessage('Due-date settings saved for this company.');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="space-y-6">
      <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <h3 className="font-semibold text-slate-900">All Clients — Pending Work ({period})</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left">
              <tr>
                <th className="px-3 py-2">Client</th>
                <th className="px-3 py-2 text-right">Vouchers</th>
                <th className="px-3 py-2 text-right">Net GST</th>
                <th className="px-3 py-2">Next Due</th>
                <th className="px-3 py-2">Pending Work</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {dashboard.map((row) => (
                <tr key={row.company_id} className={row.company_id === company.id ? 'bg-rose-50/40' : ''}>
                  <td className="px-3 py-2">
                    <button onClick={() => onSwitchCompany(row.company_id)} className="font-semibold hover:text-rose-600 text-left">
                      {row.company_name}
                    </button>
                    <div className="text-xs text-slate-500">
                      {row.gstin || 'Unregistered'} · {row.registration_type}
                      {row.gst_filing_frequency === 'quarterly' ? ' · QRMP' : ''}
                    </div>
                  </td>
                  <td className="px-3 py-2 text-right">{row.voucher_count}</td>
                  <td className="px-3 py-2 text-right">{formatINR(row.net_gst_payable)}</td>
                  <td className="px-3 py-2 text-xs">
                    {row.overdue_dues.length > 0 && (
                      <div className="text-rose-600 font-medium">
                        Overdue: {row.overdue_dues.map((d) => `${d.label} (${d.due_date})`).join(', ')}
                      </div>
                    )}
                    {row.next_due ? (
                      <div>
                        {row.next_due.label} — {row.next_due.due_date} ({row.next_due.days_left} day(s))
                      </div>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="px-3 py-2 text-xs">
                    {row.pending_work.length ? row.pending_work.join(' · ') : <span className="text-emerald-700">All clear</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <h3 className="font-semibold text-slate-900">Due Dates — {company.name}</h3>
        {settings && (
          <div className="flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-2">
              GST filing
              <select
                className="border border-slate-300 rounded-md px-2 py-1.5 bg-white"
                value={settings.gst_filing_frequency}
                onChange={(e) => void saveSettings({ gst_filing_frequency: e.target.value })}
              >
                <option value="monthly">Monthly</option>
                <option value="quarterly">Quarterly (QRMP)</option>
              </select>
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={settings.tds_enabled} onChange={(e) => void saveSettings({ tds_enabled: e.target.checked })} />
              TDS applicable
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={settings.advance_tax_applicable}
                onChange={(e) => void saveSettings({ advance_tax_applicable: e.target.checked })}
              />
              Advance tax applicable
            </label>
          </div>
        )}
        <div className="grid md:grid-cols-2 gap-2">
          {dueDates.map((d, i) => (
            <div
              key={i}
              className={`border rounded-lg px-3 py-2 text-sm ${d.status === 'overdue' ? 'border-rose-300 bg-rose-50' : d.status === 'due_soon' ? 'border-amber-300 bg-amber-50' : 'border-slate-200'}`}
            >
              <div className="font-medium">
                {d.label} <span className="text-slate-500 font-normal">· {d.period_label}</span>
              </div>
              <div className="text-xs text-slate-600">
                Due {d.due_date} ({d.days_left < 0 ? `${-d.days_left} day(s) overdue` : `${d.days_left} day(s) left`}) — {d.detail}
              </div>
            </div>
          ))}
        </div>
        <p className="text-xs text-slate-500">{dueNote}</p>
      </section>

      <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <h3 className="font-semibold text-slate-900">Document Checklist — {period}</h3>
        <div className="space-y-2">
          {checklist.map((item, i) => (
            <div key={item.doc_key} className="flex flex-wrap items-center gap-3 text-sm">
              <span className="w-64">{item.label}</span>
              {(['received', 'pending', 'na'] as const).map((status) => (
                <button
                  key={status}
                  onClick={() => void saveChecklist(checklist.map((x, j) => (j === i ? { ...x, status } : x)))}
                  className={`px-3 py-1 rounded-full border text-xs font-medium ${
                    item.status === status
                      ? status === 'received'
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : status === 'pending'
                          ? 'bg-amber-500 text-white border-amber-500'
                          : 'bg-slate-500 text-white border-slate-500'
                      : 'border-slate-300 text-slate-600'
                  }`}
                >
                  {status === 'received' ? 'Received' : status === 'pending' ? 'Pending' : 'Not applicable'}
                </button>
              ))}
            </div>
          ))}
        </div>
        <div>
          <p className="text-sm font-medium mb-1">WhatsApp message for pending documents (copy and send yourself — nothing is sent automatically)</p>
          <textarea className="w-full border border-slate-300 rounded-lg p-3 text-sm" rows={7} value={template} onChange={(e) => setTemplate(e.target.value)} />
          <button
            onClick={() => {
              void navigator.clipboard?.writeText(template);
              setMessage('Message copied. Paste it in WhatsApp to send.');
            }}
            className="mt-2 bg-slate-800 hover:bg-slate-900 text-white px-4 py-2 rounded-lg text-sm font-semibold"
          >
            Copy message
          </button>
        </div>
      </section>

            <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <h3 className="font-semibold text-slate-900 flex items-center gap-2">
          <MessageCircle className="w-5 h-5 text-emerald-600" /> Document Collection — WhatsApp Reminders ({period})
        </h3>
        <p className="text-sm text-slate-500">
          Har client ke documents ki checklist, due date se 7/3/1/0 din pehle reminder, aur ek-click WhatsApp button — message
          ready milega, Send aapko khud dabana hai.
        </p>
        {docError && <p className="text-sm text-rose-600">{docError}</p>}
        {docCollection && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-end gap-3 text-sm">
              <label>
                <span className="block text-slate-500 mb-1">Client WhatsApp number</span>
                <input
                  className="border border-slate-300 rounded-md px-2 py-2 w-52"
                  value={docPhone}
                  onChange={(e) => setDocPhone(e.target.value)}
                  placeholder="98765 43210"
                />
              </label>
              <label>
                <span className="block text-slate-500 mb-1">Documents due date</span>
                <input
                  type="date"
                  className="border border-slate-300 rounded-md px-2 py-2"
                  value={docDueDate}
                  onChange={(e) => setDocDueDate(e.target.value)}
                />
              </label>
              <button
                disabled={docBusy}
                onClick={() => void saveDocSettings()}
                className="bg-slate-800 hover:bg-slate-900 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-semibold"
              >
                Save number / due date
              </button>
              <span className="text-slate-600 pb-2">
                {company.name}: {docCollection.summary.received}/{docCollection.summary.applicable} documents mile (
                {docCollection.summary.completion_pct}%)
                {docCollection.summary.is_complete ? ' — sab aa gaya' : ` — ${docCollection.summary.pending} baaki`}
              </span>
            </div>
            <div className="space-y-2">
              {docCollection.items.map((item) => (
                <div key={item.doc_type} className="flex flex-wrap items-center gap-3 text-sm">
                  <span className="w-64">
                    {item.label}
                    {item.status === 'received' && item.received_date && (
                      <span className="block text-xs text-emerald-700">Mila: {item.received_date}</span>
                    )}
                  </span>
                  {(
                    [
                      ['received', 'Received'],
                      ['pending', 'Pending'],
                      ['not_applicable', 'Not applicable'],
                    ] as Array<[DocCollectionStatus, string]>
                  ).map(([status, label]) => (
                    <button
                      key={status}
                      disabled={docBusy}
                      onClick={() => void setDocStatus(item.doc_type, status)}
                      className={`px-3 py-1 rounded-full border text-xs font-medium disabled:opacity-50 ${
                        item.status === status
                          ? status === 'received'
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : status === 'pending'
                              ? 'bg-amber-500 text-white border-amber-500'
                              : 'bg-slate-500 text-white border-slate-500'
                          : 'border-slate-300 text-slate-600'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              {docCollection.whatsapp.link ? (
                <a
                  href={docCollection.whatsapp.link}
                  target="_blank"
                  rel="noreferrer"
                  className="bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 rounded-lg text-sm font-semibold flex items-center gap-2"
                >
                  <MessageCircle className="w-4 h-4" /> {company.name} ko WhatsApp par bhejo
                </a>
              ) : (
                <span className="text-sm text-amber-700">
                  WhatsApp button ke liye sahi mobile number chahiye
                  {docCollection.whatsapp.phone_error ? `: ${docCollection.whatsapp.phone_error}` : ''} Number upar daal kar
                  Save karo.
                </span>
              )}
              <details className="text-sm">
                <summary className="cursor-pointer text-slate-600">Message preview</summary>
                <pre className="mt-2 whitespace-pre-wrap border border-slate-200 rounded-lg p-3 bg-slate-50 max-w-xl">
                  {docCollection.whatsapp.message}
                </pre>
              </details>
            </div>
          </div>
        )}

        {docReminders && (
          <div className="space-y-4">
            <div>
              <p className="text-sm font-medium mb-2">
                Aaj ke reminders ({docReminders.today}) — {docReminders.reminders.length} client(s)
              </p>
              {docReminders.reminders.length === 0 ? (
                <p className="text-sm text-emerald-700">Aaj koi reminder nahi hai. (Due date se 7/3/1/0 din pehle aur overdue par dikhega.)</p>
              ) : (
                <div className="space-y-2">
                  {docReminders.reminders.map((r) => (
                    <div
                      key={`${r.client_id}-${r.period}`}
                      className={`border rounded-lg px-3 py-2 text-sm flex flex-wrap items-center gap-3 ${
                        r.is_overdue ? 'border-rose-300 bg-rose-50' : 'border-amber-300 bg-amber-50'
                      }`}
                    >
                      <div className="min-w-56">
                        <span className="font-medium">{r.client_name}</span>
                        <span className="text-slate-500"> · {r.period}</span>
                        <div className="text-xs text-slate-600">
                          Due {r.due_date} ({r.is_overdue ? `${-r.days_left} din overdue` : `${r.days_left} din baaki`}) — baaki:{' '}
                          {r.pending_labels.join(', ')}
                        </div>
                      </div>
                      {r.whatsapp_link ? (
                        <a
                          href={r.whatsapp_link}
                          target="_blank"
                          rel="noreferrer"
                          className="bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
                        >
                          <MessageCircle className="w-3.5 h-3.5" /> WhatsApp reminder
                        </a>
                      ) : (
                        <span className="text-xs text-amber-700">Number galat/missing{r.phone_error ? `: ${r.phone_error}` : ''}</span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div>
              <p className="text-sm font-medium mb-2">Sab clients — {docReminders.period_label} documents</p>
              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-left">
                    <tr>
                      <th className="px-3 py-2">Client</th>
                      <th className="px-3 py-2">Documents</th>
                      <th className="px-3 py-2">Baaki</th>
                      <th className="px-3 py-2">WhatsApp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {docReminders.clients.map((c) => (
                      <tr key={c.client_id} className={Number(c.client_id) === company.id ? 'bg-rose-50/40' : ''}>
                        <td className="px-3 py-2">
                          <button onClick={() => onSwitchCompany(Number(c.client_id))} className="font-semibold hover:text-rose-600 text-left">
                            {c.client_name}
                          </button>
                          <div className="text-xs text-slate-500">{c.phone || 'number nahi hai'}</div>
                        </td>
                        <td className="px-3 py-2">
                          {c.received}/{c.applicable} mile ({c.completion_pct}%)
                          {c.due_date && <div className="text-xs text-slate-500">Due {c.due_date}</div>}
                        </td>
                        <td className="px-3 py-2 text-xs">{c.pending_labels.length ? c.pending_labels.join(', ') : 'Sab aa gaya'}</td>
                        <td className="px-3 py-2">
                          {c.whatsapp_link ? (
                            <a
                              href={c.whatsapp_link}
                              target="_blank"
                              rel="noreferrer"
                              className="bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5"
                            >
                              <MessageCircle className="w-3.5 h-3.5" /> WhatsApp
                            </a>
                          ) : (
                            <span className="text-xs text-amber-700" title={c.phone_error || ''}>
                              Number theek karo
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <p className="text-xs text-slate-500 border border-slate-200 bg-slate-50 rounded-lg p-3">{docReminders.auto_send_note}</p>
          </div>
        )}
      </section>

<section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <h3 className="font-semibold text-slate-900">
          GSTR-1 / 3B Validation — {period}
          {validation && (
            <span className="text-sm font-normal text-slate-500">
              {' '}
              · Score {validation.score}/100 · {validation.summary.checked} invoice(s) checked · {validation.summary.fail} must-fix ·{' '}
              {validation.summary.warn} warning(s)
            </span>
          )}
        </h3>
        {validation && validation.issues.length === 0 && <p className="text-sm text-emerald-700">No issues found. Ready to prepare the return.</p>}
        <div className="space-y-1.5">
          {validation?.issues.map((issue, i) => (
            <p key={i} className={`text-sm ${issue.severity === 'fail' ? 'text-rose-700' : 'text-amber-700'}`}>
              [{issue.severity === 'fail' ? 'Must fix' : 'Warning'}] {issue.invoice_no}: {issue.detail}
            </p>
          ))}
        </div>
      </section>

      <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <h3 className="font-semibold text-slate-900">Notice Tracker — {company.name}</h3>
        <div className="grid md:grid-cols-4 gap-3 text-sm">
          <label>
            <span className="block text-slate-500 mb-1">Notice type</span>
            <select
              className="w-full border border-slate-300 rounded-md px-2 py-2 bg-white"
              value={noticeForm.notice_type}
              onChange={(e) => setNoticeForm({ ...noticeForm, notice_type: e.target.value })}
            >
              <option>GST</option>
              <option>Income Tax</option>
              <option>TDS</option>
              <option>Other</option>
            </select>
          </label>
          <label>
            <span className="block text-slate-500 mb-1">Reference / DIN No</span>
            <input className="w-full border border-slate-300 rounded-md px-2 py-2" value={noticeForm.reference_no} onChange={(e) => setNoticeForm({ ...noticeForm, reference_no: e.target.value })} />
          </label>
          <label>
            <span className="block text-slate-500 mb-1">Section</span>
            <input className="w-full border border-slate-300 rounded-md px-2 py-2" placeholder="e.g. 73 / ASMT-10" value={noticeForm.section} onChange={(e) => setNoticeForm({ ...noticeForm, section: e.target.value })} />
          </label>
          <label>
            <span className="block text-slate-500 mb-1">Reply due date</span>
            <input type="date" className="w-full border border-slate-300 rounded-md px-2 py-2" value={noticeForm.due_date} onChange={(e) => setNoticeForm({ ...noticeForm, due_date: e.target.value })} />
          </label>
          <label>
            <span className="block text-slate-500 mb-1">Period</span>
            <input className="w-full border border-slate-300 rounded-md px-2 py-2" value={noticeForm.period} onChange={(e) => setNoticeForm({ ...noticeForm, period: e.target.value })} />
          </label>
          <label>
            <span className="block text-slate-500 mb-1">Demand amount (₹)</span>
            <input className="w-full border border-slate-300 rounded-md px-2 py-2" inputMode="numeric" value={noticeForm.amount} onChange={(e) => setNoticeForm({ ...noticeForm, amount: e.target.value })} />
          </label>
          <label className="md:col-span-2">
            <span className="block text-slate-500 mb-1">Notes</span>
            <input className="w-full border border-slate-300 rounded-md px-2 py-2" value={noticeForm.notes} onChange={(e) => setNoticeForm({ ...noticeForm, notes: e.target.value })} />
          </label>
        </div>
        <button
          onClick={async () => {
            try {
              await api.createNotice({
                company_id: company.id,
                notice_type: noticeForm.notice_type,
                reference_no: noticeForm.reference_no,
                section: noticeForm.section,
                period: noticeForm.period,
                due_date: noticeForm.due_date,
                amount: Number(noticeForm.amount || 0),
                notes: noticeForm.notes,
                status: 'open',
              });
              setNoticeForm({ notice_type: 'GST', reference_no: '', section: '', period, due_date: '', amount: '', notes: '' });
              setMessage('Notice added to tracker.');
              await load();
            } catch (e) {
              setError((e as Error).message);
            }
          }}
          className="bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 rounded-lg text-sm font-semibold"
        >
          Add notice
        </button>
        {notices.length > 0 && (
          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left">
                <tr>
                  <th className="px-3 py-2">Notice</th>
                  <th className="px-3 py-2">Period</th>
                  <th className="px-3 py-2">Due Date</th>
                  <th className="px-3 py-2 text-right">Amount</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {notices.map((n) => (
                  <tr key={n.id} className={n.overdue ? 'bg-rose-50' : ''}>
                    <td className="px-3 py-2">
                      {n.notice_type} {n.reference_no} {n.section && <span className="text-slate-500">· Sec {n.section}</span>}
                      {n.notes && <div className="text-xs text-slate-500">{n.notes}</div>}
                    </td>
                    <td className="px-3 py-2">{n.period}</td>
                    <td className="px-3 py-2">
                      {n.due_date || '—'} {n.overdue && <span className="text-rose-600 font-medium">overdue</span>}
                    </td>
                    <td className="px-3 py-2 text-right">{n.amount ? formatINR(n.amount) : '—'}</td>
                    <td className="px-3 py-2">
                      <select
                        className="border border-slate-300 rounded-md px-2 py-1 bg-white"
                        value={n.status}
                        onChange={async (e) => {
                          await api.updateNotice(n.id, { company_id: company.id, status: e.target.value as NoticeRecord['status'] });
                          await load();
                        }}
                      >
                        <option value="open">Open</option>
                        <option value="replied">Replied</option>
                        <option value="hearing">Hearing</option>
                        <option value="closed">Closed</option>
                      </select>
                    </td>
                    <td className="px-3 py-2">
                      <button
                        className="text-rose-600 text-xs hover:underline"
                        onClick={async () => {
                          await api.deleteNotice(n.id, company.id);
                          await load();
                        }}
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {message && <p className="text-sm text-emerald-700">{message}</p>}
      {error && <p className="text-sm text-rose-600">{error}</p>}
    </div>
  );
}

const TDS_FIELD_OPTIONS = [
  { field: 'deductor_name', label: 'Deductor Name' },
  { field: 'deductor_tan', label: 'Deductor TAN' },
  { field: 'section', label: 'TDS Section (194C, 194J…)' },
  { field: 'credit_date', label: 'Date of Payment / Credit' },
  { field: 'amount_paid', label: 'Amount Paid / Credited' },
  { field: 'tds_amount', label: 'TDS Deducted' },
  { field: 'ignore', label: 'Ignore this column' },
];

function SmartChecksTab({ company, period }: { company: Company; period: string }) {
  const [checks, setChecks] = useState<SmartChecksResult | null>(null);
  const [fy, setFy] = useState('2026-27');
  const [source, setSource] = useState<'26as' | 'ais'>('26as');
  const [file, setFile] = useState<{ name: string; base64: string } | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [sampleRows, setSampleRows] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [needsMapping, setNeedsMapping] = useState(false);
  const [credits, setCredits] = useState<TdsCredit[]>([]);
  const [match, setMatch] = useState<TdsMatchResult | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const loadChecks = async () => {
    try {
      const [sc, tm] = await Promise.all([api.getSmartChecks(company.id, period), api.getTdsMatch(company.id, fy)]);
      setChecks(sc);
      setMatch(tm);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  useEffect(() => {
    void loadChecks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [company.id, period, fy]);

  const runParse = async (withMapping?: Record<string, string>) => {
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.parseTdsSheet({
        company_id: company.id,
        file_name: file.name,
        data_base64: file.base64,
        mapping: withMapping,
        save_mapping: Boolean(withMapping),
      });
      setHeaders(res.headers);
      setSampleRows(res.sample_rows);
      setMapping(res.mapping);
      setNeedsMapping(res.needs_mapping);
      setCredits(res.credits);
      setMessage(
        res.needs_mapping
          ? res.warnings.join(' ')
          : `${res.summary?.credit_count ?? 0} TDS credit(s) read, total TDS ${formatINR(res.summary?.total_tds ?? 0)}. Review and save below.`,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const warningList = (title: string, list: SmartWarning[]) => (
    <div>
      <p className="text-sm font-medium mb-1">{title}</p>
      {list.length === 0 ? (
        <p className="text-sm text-emerald-700">None found.</p>
      ) : (
        <div className="space-y-1.5">
          {list.map((w, i) => (
            <p key={i} className={`text-sm ${w.severity === 'warn' ? 'text-amber-800' : 'text-slate-600'}`}>
              <span className="font-medium">{w.title}:</span> {w.detail}
            </p>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-6">
      <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <h3 className="font-semibold text-slate-900">Month-End Checklist — {period}</h3>
        <div className="space-y-2">
          {checks?.month_end.map((item) => (
            <div key={item.key} className="flex items-start gap-3 text-sm">
              <span
                className={`mt-0.5 px-2 py-0.5 rounded-full text-xs font-medium ${
                  item.status === 'done' ? 'bg-emerald-100 text-emerald-800' : item.status === 'warn' ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600'
                }`}
              >
                {item.status === 'done' ? 'Done' : item.status === 'warn' ? 'Check' : 'Pending'}
              </span>
              <span>
                <span className="font-medium">{item.label}</span>
                <span className="block text-slate-500 text-xs">{item.detail}</span>
              </span>
            </div>
          ))}
        </div>
      </section>

      <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <h3 className="font-semibold text-slate-900">26AS / AIS TDS Credits vs Books</h3>
        <p className="text-sm text-slate-500">
          Download Form 26AS or AIS from the income-tax portal, save as Excel/CSV, and upload here. Credits are matched with sale
          invoices in books so missing income is caught before filing.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            <span className="block text-slate-500 mb-1">Financial year</span>
            <input className="border border-slate-300 rounded-md px-2 py-2 w-28" value={fy} onChange={(e) => setFy(e.target.value)} />
          </label>
          <label className="text-sm">
            <span className="block text-slate-500 mb-1">Source</span>
            <select className="border border-slate-300 rounded-md px-2 py-2 bg-white" value={source} onChange={(e) => setSource(e.target.value as '26as' | 'ais')}>
              <option value="26as">Form 26AS</option>
              <option value="ais">AIS</option>
            </select>
          </label>
          <label className="text-sm">
            <span className="block text-slate-500 mb-1">Excel / CSV file</span>
            <input
              type="file"
              accept=".xlsx,.xls,.csv,.tsv,.txt"
              className="text-sm"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) setFile({ name: f.name, base64: await fileToBase64(f) });
              }}
            />
          </label>
          <button
            disabled={!file || busy}
            onClick={() => void runParse()}
            className="bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-semibold"
          >
            Read file
          </button>
        </div>
        {needsMapping && (
          <div className="space-y-3">
            <p className="text-sm text-amber-700">New format — please confirm each column. This will be remembered.</p>
            <MappingEditor headers={headers} sampleRows={sampleRows} mapping={mapping} fieldOptions={TDS_FIELD_OPTIONS} onChange={setMapping} />
            <button
              disabled={busy}
              onClick={() => void runParse(mapping)}
              className="bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-semibold"
            >
              Use this mapping and read credits
            </button>
          </div>
        )}
        {credits.length > 0 && (
          <div className="space-y-3">
            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-left">
                  <tr>
                    <th className="px-3 py-2">Save?</th>
                    <th className="px-3 py-2">Deductor</th>
                    <th className="px-3 py-2">Section / Date</th>
                    <th className="px-3 py-2 text-right">Amount Paid</th>
                    <th className="px-3 py-2 text-right">TDS</th>
                    <th className="px-3 py-2">Checks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {credits.map((c, i) => (
                    <tr key={i} className={c.duplicate ? 'bg-amber-50' : ''}>
                      <td className="px-3 py-2">
                        <input
                          type="checkbox"
                          checked={c.selected}
                          onChange={(e) => setCredits((prev) => prev.map((x, j) => (j === i ? { ...x, selected: e.target.checked } : x)))}
                        />
                      </td>
                      <td className="px-3 py-2">
                        {c.deductor_name || '—'}
                        <div className="text-xs text-slate-500">{c.deductor_tan}</div>
                      </td>
                      <td className="px-3 py-2">
                        {c.section || '—'}
                        <div className="text-xs text-slate-500">{c.credit_date}</div>
                      </td>
                      <td className="px-3 py-2 text-right">{formatINR(c.amount_paid)}</td>
                      <td className="px-3 py-2 text-right font-medium">{formatINR(c.tds_amount)}</td>
                      <td className="px-3 py-2 text-xs">
                        {c.duplicate && <div className="text-amber-700">{c.duplicate}</div>}
                        {c.warnings.map((w, k) => (
                          <div key={k} className="text-amber-700">
                            {w}
                          </div>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button
              disabled={busy || !credits.some((c) => c.selected)}
              onClick={async () => {
                setBusy(true);
                try {
                  const res = await api.postTdsCredits(company.id, fy, source, credits);
                  setMessage(`Saved ${res.saved} TDS credit(s)${res.skipped ? `, ${res.skipped} duplicate(s) skipped` : ''}.`);
                  setCredits([]);
                  await loadChecks();
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
              className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-semibold"
            >
              Save selected credits
            </button>
          </div>
        )}
        {match && match.summary.total_credits > 0 && (
          <div className="space-y-2">
            <p className="text-sm">
              Saved credits for FY {fy}: {match.summary.total_credits} · Total TDS {formatINR(match.summary.total_tds)} · Matched{' '}
              {match.summary.matched} · Possible {match.summary.possible} · Unmatched {match.summary.unmatched} (TDS{' '}
              {formatINR(match.summary.unmatched_tds)})
            </p>
            <div className="space-y-1.5">
              {match.rows.map((r, i) => (
                <p key={i} className={`text-sm ${r.status === 'matched' ? 'text-emerald-700' : r.status === 'possible' ? 'text-amber-700' : 'text-rose-700'}`}>
                  [{r.status}] {r.credit.deductor_name} · {r.credit.section} · Paid {formatINR(r.credit.amount_paid)} · TDS{' '}
                  {formatINR(r.credit.tds_amount)} — {r.detail}
                </p>
              ))}
            </div>
          </div>
        )}
      </section>

      <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-5">
        <h3 className="font-semibold text-slate-900">Cash &amp; Cheque Warnings</h3>
        {checks && warningList('Large cash transactions', checks.cash_warnings)}
        {checks && warningList('Cash withdrawals (194N watch)', checks.withdrawal_warnings)}
        {checks && warningList('Cheque / ECS returns from bank statements', checks.cheque_bounces)}
        <p className="text-xs text-slate-500">{checks?.note}</p>
      </section>

      {message && <p className="text-sm text-emerald-700">{message}</p>}
      {error && <p className="text-sm text-rose-600">{error}</p>}
    </div>
  );
}

export function AccountantToolsView({
  company,
  period,
  onSwitchCompany,
  onRefresh,
}: {
  company: Company;
  period: string;
  onSwitchCompany: (id: number) => void;
  onRefresh: () => Promise<void>;
}) {
  const [tab, setTab] = useState<'bill_import' | 'tally' | 'client_work' | 'smart_checks'>('bill_import');
  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">Accountant Tools</h2>
        <p className="text-sm text-slate-500">
          Bill import, Tally connection, client work tracking and smart checks for {company.name}. Every import is reviewed by you
          before anything is posted.
        </p>
      </div>
      <div className="flex flex-wrap gap-2 border-b border-slate-200">
        {[
          { id: 'bill_import', label: 'Bill Import' },
          { id: 'tally', label: 'Tally & E-Commerce' },
          { id: 'client_work', label: 'Client Work & Due Dates' },
          { id: 'smart_checks', label: 'Smart Checks' },
        ].map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id as 'bill_import' | 'tally' | 'client_work' | 'smart_checks')}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 ${tab === t.id ? 'border-rose-600 text-rose-600' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'bill_import' && <BillImportTab company={company} onRefresh={onRefresh} />}
      {tab === 'tally' && <TallyTab company={company} onRefresh={onRefresh} />}
      {tab === 'client_work' && <ClientWorkTab company={company} period={period} onSwitchCompany={onSwitchCompany} />}
      {tab === 'smart_checks' && <SmartChecksTab company={company} period={period} />}
    </div>
  );
}
