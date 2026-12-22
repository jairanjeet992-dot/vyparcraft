import { useState } from 'react';
import { FileDown, Mail, Printer, Share2, X } from 'lucide-react';
import { formatINR } from '../api';
import { QrMatrixSvg } from './BarcodeQr';
import { isUtgstState } from '../utils/hsnRates';
import { buildSaleShareMessage, getCompanyBoolPref, getVyaparPrefs, parseInvoiceMeta, saveVyaparPrefs } from '../utils/appPrefs';
import {
  getPrintSettings,
  PRINT_PRESETS,
  savePrintSettings,
  type PrintDesignPreset,
  type PrintLayoutStyle,
  type PrintSettings,
} from '../utils/printSettings';
import type { Company, Invoice } from '../types';

interface InvoicePreviewModalProps {
  company: Company;
  invoice: Invoice;
  initialFormat: 'a4' | 'thermal80' | 'thermal58';
  onClose: () => void;
}

export function InvoicePreviewModal({ company, invoice, initialFormat, onClose }: InvoicePreviewModalProps) {
  const [printFormat, setPrintFormat] = useState<'a4' | 'thermal80' | 'thermal58'>(initialFormat);
  const [printCopy, setPrintCopy] = useState<'Original for Recipient' | 'Duplicate for Transporter' | 'Triplicate for Supplier'>(
    'Original for Recipient',
  );
  const [printCfg, setPrintCfg] = useState<PrintSettings>(() => getPrintSettings());
  const [noPreviewAgain, setNoPreviewAgain] = useState<boolean>(() => getVyaparPrefs(company.id).noPostSavePreview);
  const showGstinPref = getCompanyBoolPref('vyparcraft_show_gstin', true, company.id);
  const regType = company.registration_type || (company.tax_regime === 'composition' ? 'composition' : 'regular');

  const meta = parseInvoiceMeta(invoice.meta_json);
  const lineExtras = meta.line_extras || [];
  const hasDesc = lineExtras.some((e) => e.desc);
  const hasMrp = lineExtras.some((e) => e.mrp);
  const hasBatch = lineExtras.some((e) => e.batch || e.exp || e.mfg || e.serial);
  const hasFree = lineExtras.some((e) => (e.freeQty || 0) > 0);

  const updatePrintCfg = (patch: Partial<PrintSettings>) => {
    const next = { ...printCfg, ...patch };
    setPrintCfg(next);
    savePrintSettings(next);
  };

  const triggerPrint = (fmt: 'a4' | 'thermal80' | 'thermal58') => {
    setPrintFormat(fmt);
    setTimeout(() => {
      if (window.vyparcraftDesktop) void window.vyparcraftDesktop.printPage();
      else window.print();
    }, 60);
  };

  const buildShareBody = () => buildSaleShareMessage(company.name, invoice, formatINR(invoice.grand_total));

  const handleWhatsAppShare = () => {
    const text = encodeURIComponent(`${buildShareBody()}\nDate: ${invoice.invoice_date}`);
    window.open(`https://wa.me/?text=${text}`, '_blank', 'noopener,noreferrer');
  };

  const handleEmailShare = () => {
    const subject = encodeURIComponent(`${company.name} — Invoice ${invoice.invoice_no}`);
    const body = encodeURIComponent(`${buildShareBody()}\nDate: ${invoice.invoice_date}\nGrand Total: ${formatINR(invoice.grand_total)}`);
    window.open(`mailto:?subject=${subject}&body=${body}`, '_self');
  };

  const toggleNoPreview = (checked: boolean) => {
    setNoPreviewAgain(checked);
    const cur = getVyaparPrefs(company.id);
    saveVyaparPrefs({ ...cur, noPostSavePreview: checked }, company.id);
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-xl max-w-4xl w-full p-6 shadow-xl space-y-4 max-h-[92vh] overflow-y-auto">
        {/* Top Control Bar */}
        <div className="no-print flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-bold text-slate-900 text-sm mr-2">Invoice Print &amp; Share Preview</h3>
            <select
              value={printCfg.layoutStyle}
              onChange={(e) => updatePrintCfg({ layoutStyle: e.target.value as PrintLayoutStyle })}
              className="border border-slate-300 rounded-lg px-2 py-1 text-xs bg-white"
              title="Invoice Theme Layout"
            >
              <option value="classic">GST Theme (Classic)</option>
              <option value="tally">Tally Theme</option>
              <option value="landscape">Landscape Theme</option>
            </select>
            <select
              value={printCfg.preset}
              onChange={(e) => {
                const key = e.target.value as PrintDesignPreset;
                updatePrintCfg({ preset: key, accentColor: PRINT_PRESETS[key].accentColor });
              }}
              className="border border-slate-300 rounded-lg px-2 py-1 text-xs bg-white"
              title="Color Theme"
            >
              {(Object.entries(PRINT_PRESETS) as Array<[PrintDesignPreset, { label: string }]>).map(([k, v]) => (
                <option key={k} value={k}>{v.label}</option>
              ))}
            </select>
            <select
              value={printFormat}
              onChange={(e) => setPrintFormat(e.target.value as 'a4' | 'thermal80' | 'thermal58')}
              className="border border-slate-300 rounded-lg px-2 py-1 text-xs bg-white"
            >
              <option value="a4">A4 Tax Invoice</option>
              <option value="thermal80">Thermal 3-Inch (80mm)</option>
              <option value="thermal58">Thermal 2-Inch (58mm)</option>
            </select>
            {printFormat === 'a4' && (
              <select
                value={printCopy}
                onChange={(e) => setPrintCopy(e.target.value as typeof printCopy)}
                className="border border-slate-300 rounded-lg px-2 py-1 text-xs bg-white"
              >
                <option value="Original for Recipient">Original for Recipient</option>
                <option value="Duplicate for Transporter">Duplicate for Transporter</option>
                <option value="Triplicate for Supplier">Triplicate for Supplier</option>
              </select>
            )}
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-700 cursor-pointer" aria-label="Close Preview">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* VyaparApp Action Strip: Share / Download PDF / Print Thermal / Print Normal */}
        <div className="no-print flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleWhatsAppShare}
              className="inline-flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 rounded-lg font-medium cursor-pointer"
            >
              <Share2 className="w-3.5 h-3.5" /> WhatsApp
            </button>
            <button
              type="button"
              onClick={handleEmailShare}
              className="inline-flex items-center gap-1.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 px-3 py-1.5 rounded-lg font-medium cursor-pointer"
            >
              <Mail className="w-3.5 h-3.5 text-blue-600" /> Email
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={async () => {
                if (window.vyparcraftDesktop) {
                  const res = await window.vyparcraftDesktop.savePdf(invoice.invoice_no);
                  if (res?.ok && res.filePath) await window.vyparcraftDesktop.openPath(res.filePath);
                } else {
                  window.print();
                }
              }}
              className="inline-flex items-center gap-1.5 bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 px-3 py-1.5 rounded-lg font-semibold cursor-pointer"
            >
              <FileDown className="w-3.5 h-3.5 text-rose-600" /> Download PDF
            </button>
            <button
              type="button"
              onClick={() => triggerPrint('thermal80')}
              className="inline-flex items-center gap-1.5 bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 px-3 py-1.5 rounded-lg font-semibold cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5 text-slate-600" /> Print Invoice (Thermal)
            </button>
            <button
              type="button"
              onClick={() => triggerPrint('a4')}
              className="inline-flex items-center gap-1.5 bg-rose-600 hover:bg-rose-700 text-white px-3.5 py-1.5 rounded-lg font-semibold cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" /> Print Invoice (Normal)
            </button>
          </div>
        </div>

        {/* Printable Document */}
        {printFormat !== 'a4' ? (
          <div className={`mx-auto font-mono text-xs border border-dashed border-slate-300 p-4 space-y-2 ${printFormat === 'thermal58' ? 'w-56' : 'w-80'}`}>
            <div className="text-center border-b border-dashed pb-2">
              <p className="font-bold text-sm">{company.name}</p>
              {printCfg.showGstinOnSale && showGstinPref && (
                <p className="text-[10px]">GSTIN: {company.gstin || 'UNREGISTERED'}</p>
              )}
              {printCfg.showPhone && company.phone && <p className="text-[10px]">Ph: {company.phone}</p>}
              <p className="text-[10px]">{invoice.invoice_no} | {invoice.invoice_date} {meta.txn_time || ''}</p>
            </div>
            <div className="text-[10px] border-b border-dashed pb-1 space-y-0.5">
              <p>Party: {meta.billing_name || invoice.party_name}</p>
              {invoice.orig_invoice_no && <p>Orig Ref: {invoice.orig_invoice_no} ({invoice.orig_invoice_date})</p>}
              {invoice.irn && <p className="break-all">IRN: {invoice.irn.slice(0, 24)}...</p>}
              {invoice.ack_no && <p>Ack: {invoice.ack_no} {invoice.ack_date ? `(${invoice.ack_date})` : ''}</p>}
              {invoice.eway_bill_no && <p>EWB: {invoice.eway_bill_no}</p>}
            </div>
            <div className="space-y-1 border-b border-dashed pb-2">
              {invoice.items?.map((l, idx) => (
                <div key={l.id} className="flex justify-between">
                  <span className="truncate pr-2">
                    {l.item_name} x{l.qty}
                    {lineExtras[idx]?.freeQty ? ` (+${lineExtras[idx].freeQty} Free)` : ''}
                  </span>
                  <span>{formatINR(l.line_total)}</span>
                </div>
              ))}
            </div>
            <div className="space-y-0.5 text-[11px]">
              <div className="flex justify-between"><span>Taxable</span><span>{formatINR(invoice.subtotal)}</span></div>
              <div className="flex justify-between"><span>GST</span><span>{formatINR(invoice.cgst_total + invoice.sgst_total + invoice.igst_total)}</span></div>
              {(meta.tcs_amount || 0) > 0 && (
                <div className="flex justify-between"><span>TCS (memo, not added)</span><span>{formatINR(meta.tcs_amount || 0)}</span></div>
              )}
              <div className="flex justify-between font-bold text-sm border-t border-dashed pt-1">
                <span>TOTAL</span><span>{formatINR(invoice.grand_total)}</span>
              </div>
            </div>
            {(printCfg.showUpiQr || invoice.signed_qr || invoice.irn) && (
              <div className="pt-2 flex flex-col items-center">
                <QrMatrixSvg value={invoice.signed_qr || invoice.irn || `upi://pay?am=${invoice.grand_total}&tn=${invoice.invoice_no}`} size={76} />
                <span className="text-[9px] text-slate-500 mt-1">
                  {invoice.signed_qr ? 'Signed E-Invoice QR' : invoice.irn ? 'IRN QR (signed QR not saved)' : 'Scan to Pay (UPI)'}
                </span>
              </div>
            )}
          </div>
        ) : (
          <div
            className={`relative space-y-5 ${printCfg.layoutStyle === 'tally' ? 'border-2 border-slate-800' : ''}`}
            style={{ padding: `${printCfg.marginMm}px` }}
          >
            {(invoice.status === 'cancelled' || printCfg.watermark) && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-15 -rotate-12 text-5xl font-black uppercase text-rose-700">
                {invoice.status === 'cancelled' ? 'CANCELLED' : printCfg.watermark}
              </div>
            )}
            <div className="flex justify-between items-start border-b-2 pb-4" style={{ borderColor: printCfg.accentColor }}>
              <div>
                <h2 className="text-xl font-bold text-slate-900">{company.name}</h2>
                {printCfg.showAddress && company.address && <p className="text-xs text-slate-600">{company.address}</p>}
                <div className="flex flex-wrap gap-3 text-xs text-slate-600 mt-0.5">
                  {printCfg.showPhone && company.phone && <span>Ph: {company.phone}</span>}
                  {printCfg.showEmail && company.email && <span>Email: {company.email}</span>}
                </div>
                {printCfg.showGstinOnSale && showGstinPref && regType !== 'unregistered' && (
                  <p className="text-xs text-slate-700 font-medium mt-1">GSTIN: {company.gstin || 'Unregistered'}</p>
                )}
              </div>
              <div className="text-right">
                <span className="text-xs uppercase font-bold px-2.5 py-1 text-white rounded" style={{ backgroundColor: printCfg.accentColor }}>
                  {invoice.doc_type === 'sale'
                    ? regType === 'composition'
                      ? 'BILL OF SUPPLY'
                      : regType === 'unregistered'
                        ? 'INVOICE'
                        : 'TAX INVOICE'
                    : invoice.doc_type === 'credit_note'
                      ? 'CREDIT NOTE (SALE RETURN)'
                      : invoice.doc_type === 'debit_note'
                        ? 'DEBIT NOTE (PURCHASE RETURN)'
                        : 'PURCHASE BILL'}
                </span>
                <p className="text-[10px] font-semibold uppercase text-slate-500 mt-1">({printCopy})</p>
                <p className="font-bold text-slate-900 mt-1">{invoice.invoice_no}</p>
                <p className="text-xs text-slate-500">
                  Date: {invoice.invoice_date} {meta.txn_time ? `• ${meta.txn_time}` : ''}
                </p>
                {meta.due_date && <p className="text-xs text-slate-500">Due Date: {meta.due_date}</p>}
                {invoice.orig_invoice_no && (
                  <p className="text-xs text-rose-700 font-semibold mt-0.5">
                    Orig Ref: {invoice.orig_invoice_no} {invoice.orig_invoice_date ? `(${invoice.orig_invoice_date})` : ''}
                  </p>
                )}
                {meta.reverse_charge && (
                  <p className="text-[10px] font-bold text-amber-700 uppercase mt-0.5">Tax Payable on Reverse Charge: YES (note only)</p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
              <div>
                <p className="text-xs text-slate-500 uppercase">Bill To</p>
                <p className="font-semibold text-slate-900">{meta.billing_name || invoice.party_name}</p>
                {meta.billing_name && meta.billing_name !== invoice.party_name && (
                  <p className="text-xs text-slate-500">Account: {invoice.party_name}</p>
                )}
                <p className="text-xs text-slate-600">GSTIN: {invoice.party_gstin || 'Unregistered'}</p>
                {invoice.irn && (
                  <div className="mt-1.5 text-[11px] text-emerald-800 space-y-0.5">
                    <p className="break-all"><strong>IRN:</strong> {invoice.irn}</p>
                    {(invoice.ack_no || invoice.ack_date) && (
                      <p><strong>Ack:</strong> {invoice.ack_no || '—'} {invoice.ack_date ? `• ${invoice.ack_date}` : ''}</p>
                    )}
                  </div>
                )}
              </div>
              <div className="text-xs space-y-0.5 text-slate-600">
                {meta.shipping_address && (
                  <div>
                    <p className="uppercase text-slate-500 font-semibold">Ship To</p>
                    <p className="text-slate-800">{meta.shipping_address}</p>
                  </div>
                )}
                {meta.po_no && <p>Customer PO No.: <strong className="text-slate-800">{meta.po_no}</strong> {meta.po_date ? `(${meta.po_date})` : ''}</p>}
                {invoice.eway_bill_no && (
                  <p>
                    E-Way Bill: <strong className="text-slate-800">{invoice.eway_bill_no}</strong>
                    {invoice.eway_valid_until ? ` (Valid till: ${invoice.eway_valid_until.replace('T', ' ')})` : ''}
                  </p>
                )}
                {meta.extra_party_fields?.filter((f) => f.showInPrint && f.value).map((f, i) => (
                  <p key={i}>{f.label}: <strong className="text-slate-800">{f.value}</strong></p>
                ))}
                {(invoice.signed_qr || invoice.irn) && (
                  <div className="pt-2 flex flex-col items-start">
                    <QrMatrixSvg value={invoice.signed_qr || invoice.irn || ''} size={76} />
                    <span className="text-[9px] text-slate-500 mt-0.5">
                      {invoice.signed_qr ? 'Signed E-Invoice QR' : 'IRN QR (signed QR not saved)'}
                    </span>
                  </div>
                )}
              </div>
            </div>

            <table className="w-full text-xs border border-slate-200">
              <thead className="bg-slate-50">
                <tr>
                  <th className="p-2 text-left border-b">Item</th>
                  {printCfg.showHsn && <th className="p-2 text-left border-b">HSN</th>}
                  {hasBatch && <th className="p-2 text-left border-b">Batch / Exp / Serial</th>}
                  {hasMrp && <th className="p-2 text-right border-b">MRP</th>}
                  <th className="p-2 text-right border-b">Qty{hasFree ? ' (+Free)' : ''}</th>
                  <th className="p-2 text-right border-b">Rate</th>
                  <th className="p-2 text-right border-b">Taxable</th>
                  <th className="p-2 text-right border-b">GST</th>
                  <th className="p-2 text-right border-b">Total</th>
                </tr>
              </thead>
              <tbody>
                {invoice.items?.map((line, idx) => {
                  const ex = lineExtras[idx] || {};
                  return (
                    <tr key={line.id} className="border-b border-slate-100">
                      <td className="p-2">
                        <div className="font-medium text-slate-900">{line.item_name}</div>
                        {hasDesc && ex.desc && <div className="text-[10px] text-slate-500">{ex.desc}</div>}
                      </td>
                      {printCfg.showHsn && <td className="p-2">{line.hsn_sac}</td>}
                      {hasBatch && (
                        <td className="p-2 text-[10px] text-slate-600">
                          {[ex.batch && `B:${ex.batch}`, ex.mfg && `M:${ex.mfg}`, ex.exp && `E:${ex.exp}`, ex.serial && `S:${ex.serial}`]
                            .filter(Boolean)
                            .join(' | ') || '-'}
                        </td>
                      )}
                      {hasMrp && <td className="p-2 text-right">{ex.mrp ? `₹${ex.mrp}` : '-'}</td>}
                      <td className="p-2 text-right">
                        {line.qty}
                        {hasFree && (ex.freeQty || 0) > 0 ? <span className="text-emerald-700"> (+{ex.freeQty})</span> : null}
                      </td>
                      <td className="p-2 text-right">{formatINR(line.rate)}</td>
                      <td className="p-2 text-right">{formatINR(line.taxable_value)}</td>
                      <td className="p-2 text-right">
                        {formatINR(line.cgst + line.sgst + line.igst)} ({line.gst_rate}%)
                      </td>
                      <td className="p-2 text-right font-medium">{formatINR(line.line_total)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            <div className="flex justify-between items-end text-sm gap-4">
              <div className="flex items-end gap-4">
                {printCfg.showUpiQr && (
                  <div className="flex flex-col items-center">
                    <QrMatrixSvg value={invoice.signed_qr || invoice.irn || `${company.gstin}|${invoice.invoice_no}|${invoice.grand_total}`} size={84} />
                    <span className="text-[10px] text-slate-500 mt-1">
                      {invoice.signed_qr ? 'Signed E-Invoice QR' : invoice.irn ? 'IRN QR (signed QR not saved)' : 'Invoice QR'}
                    </span>
                  </div>
                )}
                {printCfg.feedbackQrUrl && (
                  <div className="flex flex-col items-center">
                    <QrMatrixSvg value={printCfg.feedbackQrUrl} size={64} />
                    <span className="text-[10px] text-slate-500 mt-1">Review / Feedback</span>
                  </div>
                )}
              </div>
              <div className="w-64 space-y-1 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-600">Taxable Value</span>
                  <span>{formatINR(invoice.subtotal)}</span>
                </div>
                {invoice.is_interstate ? (
                  <div className="flex justify-between">
                    <span className="text-slate-600">IGST</span>
                    <span>{formatINR(invoice.igst_total)}</span>
                  </div>
                ) : (
                  <>
                    <div className="flex justify-between">
                      <span className="text-slate-600">CGST</span>
                      <span>{formatINR(invoice.cgst_total)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600">{isUtgstState(company.state_code) ? 'UTGST' : 'SGST'}</span>
                      <span>{formatINR(invoice.sgst_total)}</span>
                    </div>
                  </>
                )}
                {(invoice.additional_charges ?? 0) > 0 && (
                  <div className="flex justify-between">
                    <span className="text-slate-600">Additional Charges</span>
                    <span>{formatINR(invoice.additional_charges ?? 0)}</span>
                  </div>
                )}
                {(meta.tcs_amount ?? 0) > 0 && (
                  <div className="flex justify-between text-slate-700">
                    <span>TCS ({meta.tcs_rate}% Memo, not added)</span>
                    <span>{formatINR(meta.tcs_amount ?? 0)}</span>
                  </div>
                )}
                {(meta.tds_amount ?? 0) > 0 && (
                  <div className="flex justify-between text-amber-700">
                    <span>TDS ({meta.tds_rate}% Memo)</span>
                    <span>- {formatINR(meta.tds_amount ?? 0)}</span>
                  </div>
                )}
                <div className="flex justify-between font-bold text-base border-t pt-1">
                  <span>Grand Total</span>
                  <span>{formatINR(invoice.grand_total)}</span>
                </div>
              </div>
            </div>
            {printCfg.showBankDetails && (
              <div className="flex justify-between items-end pt-3 border-t border-slate-200 text-xs">
                <div className="text-slate-600 whitespace-pre-line">{invoice.notes || 'Thank you for your business.'}</div>
                <div className="text-right shrink-0">
                  {printCfg.signatureDataUrl && <img src={printCfg.signatureDataUrl} alt="Authorized Signatory" className="h-12 ml-auto object-contain mb-1" />}
                  <p className="font-semibold text-slate-700">For {company.name}</p>
                  <p className="text-[10px] text-slate-500">Authorized Signatory</p>
                </div>
              </div>
            )}
          </div>
        )}

        {/* VyaparApp Post-Save Footer: Do not show preview again + Save & Close */}
        <div className="no-print flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-200 text-xs">
          <label className="inline-flex items-center gap-2 text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={noPreviewAgain}
              onChange={(e) => toggleNoPreview(e.target.checked)}
              className="accent-blue-600"
            />
            Do not show invoice preview again
          </label>
          <button
            type="button"
            onClick={onClose}
            className="bg-slate-900 hover:bg-slate-800 text-white px-5 py-2 rounded-lg font-semibold cursor-pointer"
          >
            Save &amp; Close
          </button>
        </div>
      </div>
    </div>
  );
}
