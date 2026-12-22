import { useState } from 'react';
import { CheckCircle2, Download, FileJson, Lock, Truck, Upload, X } from 'lucide-react';
import { api } from '../api';
import type { Company, Invoice } from '../types';

interface EInvoiceModalProps {
  company: Company;
  invoice: Invoice;
  initialTab?: 'json' | 'irn' | 'eway';
  onClose: () => void;
  onUpdated: () => Promise<void> | void;
}

export function EInvoiceModal({
  company,
  invoice,
  initialTab,
  onClose,
  onUpdated,
}: EInvoiceModalProps) {
  const einvoiceOn = Boolean(company.einvoice_enabled)
    && company.registration_type !== 'composition'
    && company.registration_type !== 'unregistered';
  const ewayOn = company.eway_enabled !== 0 && company.eway_enabled !== false;

  const defaultTab: 'json' | 'irn' | 'eway' =
    initialTab === 'eway' && ewayOn
      ? 'eway'
      : initialTab === 'irn' && einvoiceOn
      ? 'irn'
      : einvoiceOn
      ? 'json'
      : 'eway';

  const [tab, setTab] = useState<'json' | 'irn' | 'eway'>(defaultTab);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [success, setSuccess] = useState('');
  const [exportedJson, setExportedJson] = useState<{ filename: string; data: Record<string, unknown> } | null>(null);

  const [irn, setIrn] = useState(invoice.irn || '');
  const [ackNo, setAckNo] = useState(invoice.ack_no || '');
  const [ackDate, setAckDate] = useState(invoice.ack_date || new Date().toISOString().slice(0, 10));
  const [signedQr, setSignedQr] = useState(invoice.signed_qr || '');

  const [ewayNo, setEwayNo] = useState(invoice.eway_bill_no || '');
  const [ewayValidUntil, setEwayValidUntil] = useState(invoice.eway_valid_until || '');

  const irnLocked = Boolean(invoice.irn);

  const handleGenerateJson = async () => {
    setBusy(true);
    setError('');
    setValidationErrors([]);
    setSuccess('');
    try {
      const res = await fetch(`/api/invoices/${invoice.id}/einvoice-json`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body.error || 'E-Invoice validation failed.');
        if (Array.isArray(body.errors)) setValidationErrors(body.errors);
        return;
      }
      setExportedJson({ filename: body.filename, data: body.einvoice_json });
      setSuccess('Validation passed! IRP JSON v1.1 is ready to download and upload on the E-Invoice portal.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadJson = () => {
    if (!exportedJson) return;
    const blob = new Blob([JSON.stringify(exportedJson.data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = exportedJson.filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleQrFileUpload = async (file?: File) => {
    if (!file) return;
    const text = await file.text();
    setSignedQr(text.trim());
  };

  const handleSaveManualIrn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^[0-9a-fA-F]{64}$/.test(irn.trim())) {
      setError('IRN must be the 64-character hash from the IRP portal. Please paste the full IRN.');
      return;
    }
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      await api.saveManualIrn(invoice.id, {
        irn: irn.trim(),
        ack_no: ackNo.trim(),
        ack_date: ackDate.trim(),
        signed_qr: signedQr.trim(),
      });
      setSuccess('IRN saved! This invoice is now locked and cannot be edited.');
      await onUpdated();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveManualEway = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      await api.saveManualEwayBill(invoice.id, {
        eway_bill_no: ewayNo.trim(),
        eway_valid_until: ewayValidUntil.trim(),
      });
      setSuccess('E-Way Bill details saved and will appear on print.');
      await onUpdated();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
      <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-2xl max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Compliance — {invoice.invoice_no}
            </h3>
            <p className="text-xs text-slate-500">
              No fake numbers generated — export IRP JSON or enter portal details manually.
            </p>
          </div>
          <button onClick={onClose} className="p-1 rounded hover:bg-slate-100 text-slate-500">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex gap-1 px-5 pt-3 border-b border-slate-100">
          {einvoiceOn && (
            <>
              <button
                type="button"
                onClick={() => { setTab('json'); setError(''); setSuccess(''); }}
                className={`px-3 py-2 text-xs font-semibold rounded-t-lg border-b-2 flex items-center gap-1.5 ${
                  tab === 'json' ? 'border-indigo-600 text-indigo-700 bg-indigo-50/50' : 'border-transparent text-slate-500 hover:text-slate-700'
                }`}
              >
                <FileJson className="w-3.5 h-3.5" /> E-Invoice JSON
              </button>
              <button
                type="button"
                onClick={() => { setTab('irn'); setError(''); setSuccess(''); }}
                className={`px-3 py-2 text-xs font-semibold rounded-t-lg border-b-2 flex items-center gap-1.5 ${
                  tab === 'irn' ? 'border-indigo-600 text-indigo-700 bg-indigo-50/50' : 'border-transparent text-slate-500 hover:text-slate-700'
                }`}
              >
                <Lock className="w-3.5 h-3.5" /> Manual IRN
              </button>
            </>
          )}
          {ewayOn && (
            <button
              type="button"
              onClick={() => { setTab('eway'); setError(''); setSuccess(''); }}
              className={`px-3 py-2 text-xs font-semibold rounded-t-lg border-b-2 flex items-center gap-1.5 ${
                tab === 'eway' ? 'border-emerald-600 text-emerald-700 bg-emerald-50/50' : 'border-transparent text-slate-500 hover:text-slate-700'
              }`}
            >
              <Truck className="w-3.5 h-3.5" /> Manual E-Way Bill
            </button>
          )}
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {error && (
            <div className="bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-lg p-3 space-y-1">
              <div className="font-semibold">{error}</div>
              {validationErrors.length > 1 && (
                <ul className="list-disc pl-4 space-y-0.5">
                  {validationErrors.map((msg, i) => (
                    <li key={i}>{msg}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {success && (
            <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs rounded-lg p-3 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{success}</span>
            </div>
          )}

          {tab === 'json' && einvoiceOn && (
            <div className="space-y-3">
              <p className="text-xs text-slate-600">
                Generates official Indian IRP JSON v1.1 (<code>TranDtls</code>, <code>DocDtls</code>, <code>SellerDtls</code>, <code>BuyerDtls</code>, <code>ItemList</code> with HSN, <code>ValDtls</code>). Validates GSTINs, HSN digits ({Number(company.annual_turnover || 0) > 50000000 ? '6+ digits required since turnover > ₹5 Cr' : '4+ digits required'}), and totals first.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleGenerateJson}
                  disabled={busy}
                  className="px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold disabled:opacity-50"
                >
                  {busy ? 'Validating...' : 'Validate & Generate IRP JSON'}
                </button>
                {exportedJson && (
                  <button
                    type="button"
                    onClick={handleDownloadJson}
                    className="px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" /> Download {exportedJson.filename}
                  </button>
                )}
              </div>
              {exportedJson && (
                <pre className="bg-slate-950 text-emerald-200 text-[10px] rounded-lg p-3 max-h-64 overflow-auto">
                  {JSON.stringify(exportedJson.data, null, 2)}
                </pre>
              )}
            </div>
          )}

          {tab === 'irn' && einvoiceOn && (
            <form onSubmit={handleSaveManualIrn} className="space-y-3">
              {irnLocked && (
                <div className="bg-amber-50 border border-amber-200 text-amber-800 text-xs rounded-lg p-2.5 flex items-center gap-2">
                  <Lock className="w-3.5 h-3.5 shrink-0" />
                  IRN is already saved. This invoice is locked and cannot be edited or cancelled.
                </div>
              )}
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">IRN (64-char hash from IRP portal)</label>
                <input
                  value={irn}
                  onChange={(e) => setIrn(e.target.value)}
                  disabled={irnLocked}
                  required
                  placeholder="Paste IRN from einvoice1.gst.gov.in"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono disabled:bg-slate-100"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Ack No.</label>
                  <input
                    value={ackNo}
                    onChange={(e) => setAckNo(e.target.value)}
                    disabled={irnLocked}
                    required
                    placeholder="e.g. 112410099123456"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono disabled:bg-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Ack Date</label>
                  <input
                    type="date"
                    value={ackDate}
                    onChange={(e) => setAckDate(e.target.value)}
                    disabled={irnLocked}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs disabled:bg-slate-100"
                  />
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-semibold text-slate-600">Signed QR Text / JWT (optional)</label>
                  {!irnLocked && (
                    <label className="text-[11px] text-indigo-600 hover:underline cursor-pointer flex items-center gap-1">
                      <Upload className="w-3 h-3" /> Upload file
                      <input
                        type="file"
                        accept=".txt,.json"
                        className="hidden"
                        onChange={(e) => void handleQrFileUpload(e.target.files?.[0])}
                      />
                    </label>
                  )}
                </div>
                <textarea
                  value={signedQr}
                  onChange={(e) => setSignedQr(e.target.value)}
                  disabled={irnLocked}
                  rows={3}
                  placeholder="Paste signed QR string from portal JSON response"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono disabled:bg-slate-100"
                />
              </div>
              {!irnLocked && (
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold disabled:opacity-50"
                >
                  {busy ? 'Saving...' : 'Save IRN & Lock Invoice'}
                </button>
              )}
            </form>
          )}

          {tab === 'eway' && ewayOn && (
            <form onSubmit={handleSaveManualEway} className="space-y-3">
              <p className="text-xs text-slate-600">
                Enter the E-Way Bill number generated on the official E-Way Bill portal. It will print on the invoice.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">E-Way Bill No.</label>
                  <input
                    value={ewayNo}
                    onChange={(e) => setEwayNo(e.target.value)}
                    required
                    placeholder="12-digit EWB No."
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Valid Until (optional)</label>
                  <input
                    type="datetime-local"
                    value={ewayValidUntil}
                    onChange={(e) => setEwayValidUntil(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold disabled:opacity-50"
              >
                {busy ? 'Saving...' : 'Save E-Way Bill'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
