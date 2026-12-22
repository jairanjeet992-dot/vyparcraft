import React, { useEffect, useMemo, useState } from 'react';
import { Ban, CheckCircle2, FileSpreadsheet, FileText, Lock, Plus, Printer, QrCode, RotateCcw, ScanLine, Share2, ShoppingCart, Trash2, Truck, X } from 'lucide-react';
import { api, csvCell, formatINR } from '../api';
import { EInvoiceModal } from './EInvoiceModal';
import { InvoicePreviewModal } from './InvoicePreviewModal';
import { isUtgstState, suggestGstRate } from '../utils/hsnRates';
import { getPrintSettings } from '../utils/printSettings';
import {
  buildSaleShareMessage,
  computePartyAdvanceCredit,
  formatNextInvoiceNo,
  getCompanyBoolPref,
  getVyaparPrefs,
  type InvoiceLineExtra,
  type InvoiceMeta,
} from '../utils/appPrefs';
import type { Company, DocType, Invoice, InvoiceItemInput, Item, Party, Payment } from '../types';

interface BillingViewProps {
  company: Company;
  parties: Party[];
  items: Item[];
  invoices: Invoice[];
  payments?: Payment[];
  states: Array<{ code: string; name: string }>;
  searchQuery?: string;
  quickLaunch?: { docType: DocType; seq: number; openForm?: boolean; pos?: boolean } | null;
  onOpenOcr?: () => void;
  onRefresh: () => Promise<void>;
}

export function BillingView({ company, parties, items, invoices, payments = [], states, searchQuery = '', quickLaunch, onOpenOcr, onRefresh }: BillingViewProps) {
  const [showForm, setShowForm] = useState(false);
  const [docTypeFilter, setDocTypeFilter] = useState<'all' | DocType>('all');
  const [dateFilterMode, setDateFilterMode] = useState<'this_month' | 'all' | 'custom'>('all');
  const [dateFrom, setDateFrom] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
  });
  const [dateTo, setDateTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [vPrefs, setVPrefs] = useState(() => getVyaparPrefs(company.id));
  // Master toggles from Settings: party-fields master gates the extra party
  // fields (default: on only if a field was already enabled, so existing
  // setups keep working); batch master gates batch/expiry/mfg/serial columns.
  const partyFieldsMasterOn = getCompanyBoolPref(
    'vyparcraft_party_fields',
    vPrefs.additionalPartyFields.some((f) => f.enabled),
    company.id,
  );
  const batchMasterOn = getCompanyBoolPref('vyparcraft_item_batch', true, company.id);
  const showBatchCol = batchMasterOn && vPrefs.showBatchCol;
  const showMfgDateCol = batchMasterOn && vPrefs.showMfgDateCol;
  const showExpDateCol = batchMasterOn && vPrefs.showExpDateCol;
  const showSerialCol = batchMasterOn && vPrefs.showSerialCol;
  const [complianceInvoice, setComplianceInvoice] = useState<{ invoice: Invoice; tab: 'json' | 'irn' | 'eway' } | null>(null);
  const [posMode, setPosMode] = useState(false);
  const [posSearch, setPosSearch] = useState('');
  const [posCart, setPosCart] = useState<InvoiceItemInput[]>([]);
  const [printInvoice, setPrintInvoice] = useState<Invoice | null>(null);
  const [printFormat, setPrintFormat] = useState<'a4' | 'thermal80' | 'thermal58'>(() => {
    const dp = getPrintSettings().defaultPrinter;
    return dp === 'thermal80' || dp === 'thermal58' ? dp : 'a4';
  });
  const [docType, setDocType] = useState<DocType>('sale');
  const [invoiceNo, setInvoiceNo] = useState(() =>
    formatNextInvoiceNo(company.id, invoices.length, getVyaparPrefs(company.id).docPrefixes.sale),
  );
  const [paymentType, setPaymentType] = useState<'Cash' | 'UPI' | 'Bank' | 'Cheque'>('Cash');
  const [roundOffEnabled, setRoundOffEnabled] = useState(() => getVyaparPrefs(company.id).roundOffTo1);
  const [itcByRow, setItcByRow] = useState<Record<number, string>>({});

  useEffect(() => {
    const latest = getVyaparPrefs(company.id);
    setVPrefs(latest);
    if (!quickLaunch) {
      setStatus(latest.cashSaleByDefault ? 'paid' : 'posted');
      setPriceWithTax(latest.defaultPriceWithTax);
      setRoundOffEnabled(latest.roundOffTo1);
      return;
    }
    if (quickLaunch.pos) {
      setPosMode(true);
      setShowForm(false);
      return;
    }
    setPosMode(false);
    setDocType(quickLaunch.docType);
    setDocTypeFilter(quickLaunch.docType);
    const prefix = latest.docPrefixes[quickLaunch.docType] || (quickLaunch.docType === 'sale' ? 'INV' : quickLaunch.docType.toUpperCase());
    setInvoiceNo(formatNextInvoiceNo(company.id, invoices.length, prefix === 'INV' ? undefined : prefix));
    setStatus(latest.cashSaleByDefault ? 'paid' : 'posted');
    setPriceWithTax(latest.defaultPriceWithTax);
    setRoundOffEnabled(latest.roundOffTo1);
    const tabPrefix =
      quickLaunch.docType === 'purchase'
        ? 'Purchase'
        : quickLaunch.docType === 'credit_note'
          ? 'Credit Note'
          : quickLaunch.docType === 'debit_note'
            ? 'Debit Note'
            : 'Sale';
    setDraftTabs((prev) =>
      prev.map((t, idx) => (idx === activeDraftIdx ? { ...t, label: `${tabPrefix} #${idx + 1}`, docType: quickLaunch.docType } : t)),
    );
    setShowForm(quickLaunch.openForm !== false);
  }, [quickLaunch, invoices.length, company.id]);
  const [invoiceDate, setInvoiceDate] = useState(new Date().toISOString().slice(0, 10));
  const [invoiceTime, setInvoiceTime] = useState(() => new Date().toTimeString().slice(0, 5));
  const [partyId, setPartyId] = useState<number>(parties[0]?.id ?? 0);
  const [placeOfSupply, setPlaceOfSupply] = useState<string>(parties[0]?.state_code ?? company.state_code);
  const [status, setStatus] = useState<'posted' | 'paid'>(() => (getVyaparPrefs(company.id).cashSaleByDefault ? 'paid' : 'posted'));
  const [priceWithTax, setPriceWithTax] = useState<boolean>(() => getVyaparPrefs(company.id).defaultPriceWithTax);
  const [origInvoiceNo, setOrigInvoiceNo] = useState('');
  const [origInvoiceDate, setOrigInvoiceDate] = useState('');
  const [billingName, setBillingName] = useState('');
  const [shippingAddress, setShippingAddress] = useState('');
  const [poNo, setPoNo] = useState('');
  const [poDate, setPoDate] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [ewayBillNoInput, setEwayBillNoInput] = useState('');
  const [reverseCharge, setReverseCharge] = useState(false);
  const [txnDiscountPct, setTxnDiscountPct] = useState(0);
  const [txnTaxRate, setTxnTaxRate] = useState<number | ''>('');
  const [tcsRate, setTcsRate] = useState(0);
  const [tdsRate, setTdsRate] = useState(0);
  const [extraPartyVals, setExtraPartyVals] = useState<Record<number, string>>({});
  const [lineExtras, setLineExtras] = useState<InvoiceLineExtra[]>([{}]);
  const [notes, setNotes] = useState('');
  const [additionalCharges, setAdditionalCharges] = useState('0');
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
    let totalQty = 0;
    let freeQtyTotal = 0;
    const txDiscFactor = vPrefs.txnWiseDiscount && txnDiscountPct > 0 ? Math.max(0, 1 - txnDiscountPct / 100) : 1;
    const chargeZeroTax =
      !vPrefs.enableGst ||
      ((company.registration_type === 'composition' ||
        company.registration_type === 'unregistered' ||
        company.tax_regime === 'composition') &&
        (docType === 'sale' || docType === 'credit_note'));
    lines.forEach((l, idx) => {
      totalQty += Number(l.qty) || 0;
      freeQtyTotal += Number(lineExtras[idx]?.freeQty) || 0;
      const effGstRate = chargeZeroTax
        ? 0
        : vPrefs.txnWiseTax && txnTaxRate !== ''
          ? Number(txnTaxRate)
          : l.gst_rate;
      const baseRate = priceWithTax && effGstRate > 0 ? l.rate / (1 + effGstRate / 100) : l.rate;
      const lineDisc = vPrefs.itemWiseDiscount ? (l.discount_pct || 0) : 0;
      const taxable = Math.max(0, l.qty * baseRate * (1 - lineDisc / 100) * txDiscFactor);
      const tax = taxable * (effGstRate / 100);
      subtotal += taxable;
      if (isInterstate) igst += tax;
      else {
        cgst += tax / 2;
        sgst += tax / 2;
      }
    });
    const add = Math.max(0, Number(additionalCharges) || 0);
    const exactGrand = subtotal + cgst + sgst + igst + add;
    const grand = roundOffEnabled ? Math.round(exactGrand) : Math.round(exactGrand * 100) / 100;
    const roundOff = Math.round((grand - exactGrand) * 100) / 100;
    const tcsOn = Boolean(company.tcs_enabled) || vPrefs.enableTcs;
    const tdsOn = Boolean(company.tds_enabled) || vPrefs.enableTds;
    const tcsAmount = tcsOn && tcsRate > 0 ? Math.round(grand * (tcsRate / 100) * 100) / 100 : 0;
    const tdsAmount = tdsOn && tdsRate > 0 ? Math.round(subtotal * (tdsRate / 100) * 100) / 100 : 0;
    return { subtotal, cgst, sgst, igst, add, grand, roundOff, totalQty, freeQtyTotal, tcsAmount, tdsAmount };
  }, [lines, lineExtras, isInterstate, company.tax_regime, company.registration_type, company.tcs_enabled, company.tds_enabled, docType, priceWithTax, additionalCharges, roundOffEnabled, vPrefs, txnDiscountPct, txnTaxRate, tcsRate, tdsRate]);

  const filteredInvoices = useMemo(() => {
    const now = new Date();
    const monthPrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const q = searchQuery.trim().toLowerCase();
    return invoices
      .filter((inv) => docTypeFilter === 'all' || inv.doc_type === docTypeFilter)
      .filter((inv) => {
        if (dateFilterMode === 'this_month') return inv.invoice_date.startsWith(monthPrefix);
        if (dateFilterMode === 'custom') return inv.invoice_date >= dateFrom && inv.invoice_date <= dateTo;
        return true;
      })
      .filter((inv) => {
        if (!q) return true;
        return (
          inv.invoice_no.toLowerCase().includes(q) ||
          (inv.party_name || '').toLowerCase().includes(q) ||
          (inv.party_gstin || '').toLowerCase().includes(q)
        );
      });
  }, [invoices, docTypeFilter, dateFilterMode, dateFrom, dateTo, searchQuery]);

  const kpiStats = useMemo(() => {
    const active = filteredInvoices.filter((i) => i.status !== 'cancelled');
    const total = active.reduce((s, i) => s + i.grand_total, 0);
    const paid = active.filter((i) => i.status === 'paid').reduce((s, i) => s + i.grand_total, 0);
    const unpaid = Math.max(0, total - paid);
    return { total, paid, unpaid };
  }, [filteredInvoices]);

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
    if (docType === 'sale' && company.stop_negative_stock !== 0) {
      for (const l of lines) {
        if (!l.item_id) continue;
        const catalogItem = items.find((it) => it.id === l.item_id);
        if (catalogItem && l.qty > catalogItem.stock_qty) {
          setError(
            `Insufficient stock for "${catalogItem.name}" (Available: ${catalogItem.stock_qty}, Requested: ${l.qty}). Disable "Stop Sale on Negative Stock" in Settings → Compliance to override.`,
          );
          return;
        }
      }
    }
    setSubmitting(true);
    try {
      const txDiscFactor = vPrefs.txnWiseDiscount && txnDiscountPct > 0 ? Math.max(0, 1 - txnDiscountPct / 100) : 1;
      const chargeZeroTax =
        !vPrefs.enableGst ||
        ((company.registration_type === 'composition' ||
          company.registration_type === 'unregistered' ||
          company.tax_regime === 'composition') &&
          (docType === 'sale' || docType === 'credit_note'));
      const normalizedLines = lines.map((l) => {
        const effRate = chargeZeroTax
          ? 0
          : vPrefs.txnWiseTax && txnTaxRate !== ''
            ? Number(txnTaxRate)
            : l.gst_rate;
        const baseRate = priceWithTax && effRate > 0 ? l.rate / (1 + effRate / 100) : l.rate;
        const rate = Math.round(baseRate * txDiscFactor * 100) / 100;
        const discount_pct = vPrefs.itemWiseDiscount ? l.discount_pct : 0;
        return { ...l, rate, discount_pct, gst_rate: effRate };
      });
      const combinedNotes = [notes.trim(), vPrefs.showDueDateTerms && terms.trim() ? `Terms: ${terms.trim()}` : '']
        .filter(Boolean)
        .join('\n');
      const rcmOn = Boolean(company.reverse_charge_enabled) || vPrefs.enableReverseCharge;
      const meta: InvoiceMeta = {
        ...(vPrefs.addTimeOnTxn && invoiceTime ? { txn_time: invoiceTime } : {}),
        ...(vPrefs.showBillingName && billingName.trim() ? { billing_name: billingName.trim() } : {}),
        ...(vPrefs.showShippingAddress && shippingAddress.trim() ? { shipping_address: shippingAddress.trim() } : {}),
        ...(vPrefs.showCustomerPo && poNo.trim() ? { po_no: poNo.trim(), po_date: poDate } : {}),
        ...(vPrefs.showDueDateTerms && dueDate ? { due_date: dueDate } : {}),
        ...(rcmOn && reverseCharge ? { reverse_charge: true } : {}),
        ...(liveTotals.tcsAmount > 0 ? { tcs_rate: tcsRate, tcs_amount: liveTotals.tcsAmount } : {}),
        ...(liveTotals.tdsAmount > 0 ? { tds_rate: tdsRate, tds_amount: liveTotals.tdsAmount } : {}),
        ...(vPrefs.txnWiseDiscount && txnDiscountPct > 0 ? { txn_discount_pct: txnDiscountPct } : {}),
        ...(vPrefs.txnWiseTax && txnTaxRate !== '' ? { txn_tax_pct: Number(txnTaxRate) } : {}),
        extra_party_fields: (partyFieldsMasterOn ? vPrefs.additionalPartyFields : [])
          .map((f, idx) => ({ label: f.label, value: (extraPartyVals[idx] || '').trim(), showInPrint: f.showInPrint }))
          .filter((f) => f.value),
        line_extras: lineExtras,
      };
      const created = await api.createInvoice({
        company_id: company.id,
        invoice_no: invoiceNo,
        doc_type: docType,
        invoice_date: invoiceDate,
        party_id: partyId || parties[0]?.id,
        place_of_supply: placeOfSupply,
        status,
        notes: combinedNotes,
        additional_charges: Math.max(0, Number(additionalCharges) || 0),
        orig_invoice_no: docType === 'credit_note' || docType === 'debit_note' ? origInvoiceNo.trim() : '',
        orig_invoice_date: docType === 'credit_note' || docType === 'debit_note' ? origInvoiceDate : '',
        eway_bill_no: vPrefs.showEwayBillField && ewayBillNoInput.trim() ? ewayBillNoInput.trim() : undefined,
        meta_json: JSON.stringify(meta),
        round_off_enabled: roundOffEnabled,
        items: normalizedLines,
      });
      await onRefresh();
      setShowForm(false);
      const latestPrefs = getVyaparPrefs(company.id);
      setVPrefs(latestPrefs);
      if (!latestPrefs.noPostSavePreview) {
        const dp = getPrintSettings().defaultPrinter;
        setPrintFormat(dp === 'thermal80' || dp === 'thermal58' ? dp : 'a4');
        setPrintInvoice(created);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save invoice');
    } finally {
      setSubmitting(false);
    }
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
    const body = buildSaleShareMessage(company.name, inv, formatINR(inv.grand_total));
    const msg = encodeURIComponent(`${body}\nDate: ${inv.invoice_date} | Status: ${inv.status.toUpperCase()}`);
    window.open(`https://wa.me/?text=${msg}`, '_blank', 'noopener,noreferrer');
  };

  const viewTitle =
    docTypeFilter === 'sale'
      ? 'Sale Invoices'
      : docTypeFilter === 'purchase'
        ? 'Purchase Bills'
        : docTypeFilter === 'credit_note'
          ? 'Sale Return / Credit Note'
          : docTypeFilter === 'debit_note'
            ? 'Purchase Return / Debit Note'
            : 'All Transactions';

  return (
    <div className="space-y-5">
      <div className="no-print flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <h2 className="text-2xl font-bold text-slate-900">{viewTitle}</h2>
          <select
            value={docTypeFilter}
            onChange={(e) => setDocTypeFilter(e.target.value as 'all' | DocType)}
            className="text-xs font-medium text-slate-600 bg-white border border-slate-200 rounded-lg px-2.5 py-1.5"
            aria-label="Filter transaction type"
          >
            <option value="all">All ({invoices.length})</option>
            <option value="sale">Sale ({invoices.filter((i) => i.doc_type === 'sale').length})</option>
            <option value="purchase">Purchase ({invoices.filter((i) => i.doc_type === 'purchase').length})</option>
            <option value="credit_note">Credit Note ({invoices.filter((i) => i.doc_type === 'credit_note').length})</option>
            <option value="debit_note">Debit Note ({invoices.filter((i) => i.doc_type === 'debit_note').length})</option>
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {docTypeFilter === 'purchase' && onOpenOcr && (
            <button
              type="button"
              onClick={onOpenOcr}
              className="inline-flex items-center gap-2 bg-white hover:bg-rose-50 text-rose-600 border border-rose-200 px-3.5 py-2 rounded-full text-sm font-semibold cursor-pointer"
            >
              <ScanLine className="w-4 h-4" /> Upload Purchase Bills
            </button>
          )}
          <button
            type="button"
            onClick={exportInvoicesCsv}
            className="inline-flex items-center gap-1.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer"
            title="Excel Report"
          >
            <FileSpreadsheet className="w-4 h-4 text-emerald-600" /> Excel Report
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer"
            title="Print"
          >
            <Printer className="w-4 h-4 text-slate-600" /> Print
          </button>
          <button
            type="button"
            onClick={() => {
              setPosMode((v) => !v);
              setShowForm(false);
            }}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium border cursor-pointer ${
              posMode ? 'bg-slate-900 text-white border-slate-900' : 'bg-white hover:bg-slate-50 text-slate-700 border-slate-200'
            }`}
          >
            <QrCode className="w-4 h-4" /> {posMode ? 'Exit POS' : 'VyparCraft POS'}
          </button>
          <button
            type="button"
            onClick={() => {
              const latest = getVyaparPrefs(company.id);
              setVPrefs(latest);
              const targetDoc: DocType = docTypeFilter === 'all' ? 'sale' : docTypeFilter;
              setDocType(targetDoc);
              const prefix = latest.docPrefixes[targetDoc] || undefined;
              setInvoiceNo(formatNextInvoiceNo(company.id, invoices.length, prefix === 'INV' ? undefined : prefix));
              setStatus(latest.cashSaleByDefault ? 'paid' : 'posted');
              setPriceWithTax(latest.defaultPriceWithTax);
              setRoundOffEnabled(latest.roundOffTo1);
              setOrigInvoiceNo('');
              setOrigInvoiceDate('');
              setPosMode(false);
              setShowForm(true);
            }}
            className={`inline-flex items-center gap-2 text-white px-4 py-2 rounded-full text-sm font-semibold shadow-sm cursor-pointer ${
              docTypeFilter === 'purchase' ? 'bg-blue-600 hover:bg-blue-700' : 'bg-rose-600 hover:bg-rose-700'
            }`}
          >
            <Plus className="w-4 h-4" /> {docTypeFilter === 'purchase' ? 'Add Purchase' : docTypeFilter === 'credit_note' ? 'Add Credit Note' : docTypeFilter === 'debit_note' ? 'Add Debit Note' : 'Add Sale'}
          </button>
        </div>
      </div>

      {/* VyaparApp Filter Strip */}
      <div className="no-print bg-white rounded-xl border border-slate-200 px-4 py-3 flex flex-wrap items-center gap-3 text-xs">
        <span className="font-semibold text-slate-500">Filter by :</span>
        <select
          value={dateFilterMode}
          onChange={(e) => setDateFilterMode(e.target.value as 'this_month' | 'all' | 'custom')}
          className="bg-slate-50 border border-slate-200 rounded-full px-3 py-1.5 font-medium text-slate-700"
        >
          <option value="all">All Dates</option>
          <option value="this_month">This Month</option>
          <option value="custom">Between Dates</option>
        </select>
        {dateFilterMode === 'custom' && (
          <div className="inline-flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-full px-3 py-1">
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="bg-transparent text-slate-700 outline-none"
            />
            <span className="text-slate-400">To</span>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="bg-transparent text-slate-700 outline-none"
            />
          </div>
        )}
        <span className="bg-slate-50 border border-slate-200 rounded-full px-3 py-1.5 font-medium text-slate-700">
          {company.name}
        </span>
        <span className="bg-slate-50 border border-slate-200 rounded-full px-3 py-1.5 font-medium text-slate-500">
          All Users
        </span>
      </div>

      {/* VyaparApp KPI Summary Bar */}
      {!showForm && !posMode && (
        <div className="no-print bg-white rounded-xl border border-slate-200 p-4">
          {docTypeFilter === 'purchase' ? (
            <div className="flex flex-wrap items-center gap-3">
              <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-2.5 min-w-35">
                <div className="text-xs font-medium text-emerald-700">Paid</div>
                <div className="text-lg font-bold text-slate-900">{formatINR(kpiStats.paid)}</div>
              </div>
              <span className="text-lg font-bold text-slate-400">+</span>
              <div className="bg-blue-50 border border-blue-200 rounded-xl px-4 py-2.5 min-w-35">
                <div className="text-xs font-medium text-blue-700">Unpaid</div>
                <div className="text-lg font-bold text-slate-900">{formatINR(kpiStats.unpaid)}</div>
              </div>
              <span className="text-lg font-bold text-slate-400">=</span>
              <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-2.5 min-w-35">
                <div className="text-xs font-medium text-amber-700">Total</div>
                <div className="text-lg font-bold text-slate-900">{formatINR(kpiStats.total)}</div>
              </div>
            </div>
          ) : (
            <div className="inline-block bg-slate-50/70 border border-slate-200 rounded-xl px-4 py-3 min-w-65">
              <div className="text-xs font-medium text-slate-500">
                {docTypeFilter === 'sale' ? 'Total Sales Amount' : 'Total Amount'}
              </div>
              <div className="text-2xl font-bold text-slate-900 mt-0.5">{formatINR(kpiStats.total)}</div>
              <div className="text-xs text-slate-500 mt-1.5 flex items-center gap-3">
                <span>Received: <strong className="text-emerald-700">{formatINR(kpiStats.paid)}</strong></span>
                <span className="text-slate-300">|</span>
                <span>Balance: <strong className="text-rose-600">{formatINR(kpiStats.unpaid)}</strong></span>
              </div>
            </div>
          )}
        </div>
      )}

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
              <h3 className="font-semibold text-lg text-slate-800">
                {docType === 'purchase'
                  ? 'Add Purchase'
                  : docType === 'credit_note'
                    ? 'Add Credit Note'
                    : docType === 'debit_note'
                      ? 'Add Debit Note'
                      : 'Sale'}
              </h3>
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
                const advCredit = selParty ? computePartyAdvanceCredit(selParty.id, invoices, payments) : 0;
                return (
                  <div className="flex flex-wrap items-center gap-2">
                    {selParty?.phone && (
                      <span className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-full px-3 py-1">
                        Phone: <strong className="text-slate-800">{selParty.phone}</strong>
                      </span>
                    )}
                    {advCredit > 0 && (
                      <span className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-full px-3 py-1">
                        Advance Credit: <strong>{formatINR(advCredit)}</strong>
                      </span>
                    )}
                  </div>
                );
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
                onChange={(e) => {
                  const nextDoc = e.target.value as DocType;
                  setDocType(nextDoc);
                  const prefix = vPrefs.docPrefixes[nextDoc] || undefined;
                  setInvoiceNo(formatNextInvoiceNo(company.id, invoices.length, prefix === 'INV' ? undefined : prefix));
                }}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
              >
                <option value="sale">Tax Invoice (Sale)</option>
                <option value="purchase">Purchase Bill</option>
                <option value="credit_note">Credit Note</option>
                <option value="debit_note">Debit Note</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {docType === 'purchase' || docType === 'debit_note' ? 'Bill / Return Number' : 'Invoice / Return Number'}
              </label>
              <input
                value={invoiceNo}
                onChange={(e) => setInvoiceNo(e.target.value)}
                required
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {docType === 'purchase' ? 'Bill Date' : 'Invoice Date'}
              </label>
              <div className="flex gap-1.5">
                <input
                  type="date"
                  value={invoiceDate}
                  onChange={(e) => setInvoiceDate(e.target.value)}
                  required
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                />
                {vPrefs.addTimeOnTxn && (
                  <input
                    type="time"
                    value={invoiceTime}
                    onChange={(e) => setInvoiceTime(e.target.value)}
                    className="w-24 border border-slate-300 rounded-lg px-2 py-2 text-xs"
                    aria-label="Transaction Time"
                  />
                )}
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Party *</label>
              <select
                value={partyId}
                onChange={(e) => handlePartyChange(Number(e.target.value))}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
              >
                {parties.map((p) => {
                  const pNet = invoices
                    .filter((inv) => inv.party_id === p.id && inv.status === 'posted')
                    .reduce((s, inv) => s + (inv.doc_type === 'sale' || inv.doc_type === 'debit_note' ? inv.grand_total : -inv.grand_total), 0);
                  return (
                    <option key={p.id} value={p.id}>
                      {p.name} {p.phone ? `• ${p.phone}` : ''} ({pNet >= 0 ? `Rec: ₹${Math.abs(pNet)}` : `Pay: ₹${Math.abs(pNet)}`})
                    </option>
                  );
                })}
              </select>
            </div>
            {vPrefs.enablePlaceOfSupply && (
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  State of supply ({isInterstate ? 'IGST' : isUtgstState(company.state_code) ? 'CGST+UTGST' : 'CGST+SGST'})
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
            )}
          </div>

          {/* Credit Note / Debit Note Original Invoice/Bill Reference Strip (VyaparApp 1:1) */}
          {(docType === 'credit_note' || docType === 'debit_note') && (
            <div className="bg-amber-50/70 border border-amber-200 rounded-lg p-3 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div>
                <label className="block font-semibold text-amber-900 mb-1">
                  Quick Pick Original {docType === 'credit_note' ? 'Sale Invoice' : 'Purchase Bill'}
                </label>
                <select
                  value=""
                  onChange={(e) => {
                    const src = invoices.find((x) => x.id === Number(e.target.value));
                    if (!src) return;
                    setOrigInvoiceNo(src.invoice_no);
                    setOrigInvoiceDate(src.invoice_date);
                    setPartyId(src.party_id);
                    setPlaceOfSupply(src.place_of_supply);
                    if (src.items && src.items.length > 0) {
                      setLines(
                        src.items.map((ln) => ({
                          item_id: ln.item_id ?? null,
                          item_name: ln.item_name,
                          hsn_sac: ln.hsn_sac,
                          qty: ln.qty,
                          rate: ln.rate,
                          discount_pct: ln.discount_pct || 0,
                          gst_rate: ln.gst_rate,
                          cess_rate: ln.cess || 0,
                        })),
                      );
                      setLineExtras(src.items.map(() => ({})));
                    }
                  }}
                  className="w-full border border-amber-300 bg-white rounded-lg px-2.5 py-1.5"
                >
                  <option value="">-- Select Original {docType === 'credit_note' ? 'Invoice' : 'Bill'} (Optional) --</option>
                  {invoices
                    .filter((x) => x.doc_type === (docType === 'credit_note' ? 'sale' : 'purchase') && x.status !== 'cancelled')
                    .map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.invoice_no} ({x.invoice_date}) — {x.party_name} — {formatINR(x.grand_total)}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-amber-900 mb-1">
                  Return Ref {docType === 'credit_note' ? 'Invoice No.' : 'Bill No.'} (For GSTR-1 CDNR 9A)
                </label>
                <input
                  value={origInvoiceNo}
                  onChange={(e) => setOrigInvoiceNo(e.target.value)}
                  placeholder={docType === 'credit_note' ? 'e.g. INV-2627-001' : 'e.g. PUR-2627-001'}
                  className="w-full border border-amber-300 bg-white rounded-lg px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="block font-semibold text-amber-900 mb-1">
                  Original {docType === 'credit_note' ? 'Invoice' : 'Bill'} Date
                </label>
                <input
                  type="date"
                  value={origInvoiceDate}
                  onChange={(e) => setOrigInvoiceDate(e.target.value)}
                  className="w-full border border-amber-300 bg-white rounded-lg px-2.5 py-1.5"
                />
              </div>
            </div>
          )}

          {/* Live Settings-Wired Optional Header / Party / Taxes Fields */}
          {(vPrefs.showBillingName ||
            vPrefs.showShippingAddress ||
            vPrefs.showCustomerPo ||
            vPrefs.showEwayBillField ||
            vPrefs.showDueDateTerms ||
            vPrefs.enableReverseCharge ||
            (partyFieldsMasterOn && vPrefs.additionalPartyFields.some((f) => f.enabled))) && (
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              {vPrefs.showBillingName && (
                <div>
                  <label className="block font-medium text-slate-600 mb-1">Billing Name (Print)</label>
                  <input
                    value={billingName}
                    onChange={(e) => setBillingName(e.target.value)}
                    placeholder="Display name on invoice"
                    className="w-full border border-slate-300 bg-white rounded px-2.5 py-1.5"
                  />
                </div>
              )}
              {vPrefs.showShippingAddress && (
                <div>
                  <label className="block font-medium text-slate-600 mb-1">Shipping Address</label>
                  <input
                    value={shippingAddress}
                    onChange={(e) => setShippingAddress(e.target.value)}
                    placeholder="Delivery / Ship To address"
                    className="w-full border border-slate-300 bg-white rounded px-2.5 py-1.5"
                  />
                </div>
              )}
              {vPrefs.showCustomerPo && (
                <>
                  <div>
                    <label className="block font-medium text-slate-600 mb-1">Customer P.O. No.</label>
                    <input
                      value={poNo}
                      onChange={(e) => setPoNo(e.target.value)}
                      placeholder="PO-123"
                      className="w-full border border-slate-300 bg-white rounded px-2.5 py-1.5"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-600 mb-1">P.O. Date</label>
                    <input
                      type="date"
                      value={poDate}
                      onChange={(e) => setPoDate(e.target.value)}
                      className="w-full border border-slate-300 bg-white rounded px-2.5 py-1.5"
                    />
                  </div>
                </>
              )}
              {vPrefs.showEwayBillField && (
                <div>
                  <label className="block font-medium text-slate-600 mb-1">E-Way Bill No.</label>
                  <input
                    value={ewayBillNoInput}
                    onChange={(e) => setEwayBillNoInput(e.target.value)}
                    placeholder="Optional 12-digit EWB"
                    className="w-full border border-slate-300 bg-white rounded px-2.5 py-1.5"
                  />
                </div>
              )}
              {vPrefs.showDueDateTerms && (
                <div>
                  <label className="block font-medium text-slate-600 mb-1">Payment Due Date</label>
                  <input
                    type="date"
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                    className="w-full border border-slate-300 bg-white rounded px-2.5 py-1.5"
                  />
                </div>
              )}
              {partyFieldsMasterOn && vPrefs.additionalPartyFields.map((fld, idx) =>
                fld.enabled ? (
                  <div key={idx}>
                    <label className="block font-medium text-slate-600 mb-1">{fld.label}</label>
                    <input
                      value={extraPartyVals[idx] || ''}
                      onChange={(e) => setExtraPartyVals((p) => ({ ...p, [idx]: e.target.value }))}
                      className="w-full border border-slate-300 bg-white rounded px-2.5 py-1.5"
                    />
                  </div>
                ) : null,
              )}
              {(Boolean(company.reverse_charge_enabled) || vPrefs.enableReverseCharge) && (
                <label className="flex items-center gap-2 font-semibold text-amber-800 cursor-pointer self-end pb-1.5">
                  <input
                    type="checkbox"
                    checked={reverseCharge}
                    onChange={(e) => setReverseCharge(e.target.checked)}
                    className="accent-amber-600"
                  />
                  Reverse Charge (RCM — note only)
                </label>
              )}
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-semibold text-slate-700">Line Items</h4>
              <button
                type="button"
                onClick={() => {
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
                  ]);
                  setLineExtras((prev) => [...prev, {}]);
                }}
                className="text-xs font-medium text-rose-600 hover:underline flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" /> Add Row
              </button>
            </div>
            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs text-slate-500 uppercase">
                  <tr>
                    <th className="px-2 py-2 text-center w-8">#</th>
                    <th className="px-3 py-2 text-left">Item</th>
                    {vPrefs.enableGst && vPrefs.enableHsn && <th className="px-3 py-2 text-left">HSN/SAC</th>}
                    {vPrefs.showItemDescCol && <th className="px-3 py-2 text-left">Description</th>}
                    {showBatchCol && <th className="px-2 py-2 text-left">Batch No.</th>}
                    {showMfgDateCol && <th className="px-2 py-2 text-left">Mfg Date</th>}
                    {showExpDateCol && <th className="px-2 py-2 text-left">Exp Date</th>}
                    {showSerialCol && <th className="px-2 py-2 text-left">Serial/IMEI</th>}
                    {vPrefs.showMrpCol && <th className="px-2 py-2 text-right">MRP</th>}
                    <th className="px-3 py-2 text-right">Qty</th>
                    {vPrefs.showFreeQty && <th className="px-2 py-2 text-right">Free Qty</th>}
                    <th className="px-2 py-2 text-center">Unit</th>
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
                    {vPrefs.itemWiseDiscount && <th className="px-3 py-2 text-right">Disc %</th>}
                    {vPrefs.enableGst && vPrefs.itemWiseTax && <th className="px-3 py-2 text-right">GST %</th>}
                    <th className="px-3 py-2 text-right">Amount</th>
                    <th className="px-2 py-2"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {lines.map((line, idx) => {
                    const lineDisc = vPrefs.itemWiseDiscount ? (line.discount_pct || 0) : 0;
                    const effGst = !vPrefs.enableGst
                      ? 0
                      : vPrefs.txnWiseTax && txnTaxRate !== ''
                        ? Number(txnTaxRate)
                        : line.gst_rate;
                    const amt = line.qty * line.rate * (1 - lineDisc / 100);
                    const ex = lineExtras[idx] || {};
                    const setExtra = (patch: Partial<InvoiceLineExtra>) =>
                      setLineExtras((prev) => prev.map((row, i) => (i === idx ? { ...row, ...patch } : row)));
                    return (
                      <tr key={idx}>
                        <td className="p-2 text-center text-xs text-slate-400 font-medium">{idx + 1}</td>
                        <td className="p-2">
                          <select
                            value={line.item_id ?? ''}
                            onChange={(e) => handleItemSelect(idx, Number(e.target.value))}
                            className="w-full border border-slate-200 rounded px-2 py-1 text-sm"
                          >
                            {items.map((it) => (
                              <option key={it.id} value={it.id}>
                                {it.name} — Sale: ₹{it.sale_price}
                                {vPrefs.displayPurchasePriceInDropdown ? ` | Pur: ₹${it.purchase_price}` : ''} | Stock: {it.stock_qty}
                              </option>
                            ))}
                          </select>
                        </td>
                        {vPrefs.enableGst && vPrefs.enableHsn && (
                          <td className="p-2">
                            <input
                              value={line.hsn_sac}
                              onChange={(e) => {
                                const v = e.target.value;
                                const hit = suggestGstRate(v);
                                setLines((p) =>
                                  p.map((x, i) =>
                                    i === idx ? { ...x, hsn_sac: v, ...(hit ? { gst_rate: hit.rate } : {}) } : x,
                                  ),
                                );
                              }}
                              title={suggestGstRate(line.hsn_sac)?.label || 'Enter HSN or SAC code'}
                              className="w-20 border border-slate-200 rounded px-2 py-1 text-sm"
                            />
                          </td>
                        )}
                        {vPrefs.showItemDescCol && (
                          <td className="p-2">
                            <input
                              value={ex.desc || ''}
                              onChange={(e) => setExtra({ desc: e.target.value })}
                              placeholder="Item desc"
                              className="w-28 border border-slate-200 rounded px-2 py-1 text-xs"
                            />
                          </td>
                        )}
                        {showBatchCol && (
                          <td className="p-2">
                            <input value={ex.batch || ''} onChange={(e) => setExtra({ batch: e.target.value })} placeholder="Batch" className="w-20 border border-slate-200 rounded px-2 py-1 text-xs" />
                          </td>
                        )}
                        {showMfgDateCol && (
                          <td className="p-2">
                            <input type="date" value={ex.mfg || ''} onChange={(e) => setExtra({ mfg: e.target.value })} className="border border-slate-200 rounded px-1.5 py-1 text-xs" />
                          </td>
                        )}
                        {showExpDateCol && (
                          <td className="p-2">
                            <input type="date" value={ex.exp || ''} onChange={(e) => setExtra({ exp: e.target.value })} className="border border-slate-200 rounded px-1.5 py-1 text-xs" />
                          </td>
                        )}
                        {showSerialCol && (
                          <td className="p-2">
                            <input value={ex.serial || ''} onChange={(e) => setExtra({ serial: e.target.value })} placeholder="IMEI/SN" className="w-24 border border-slate-200 rounded px-2 py-1 text-xs" />
                          </td>
                        )}
                        {vPrefs.showMrpCol && (
                          <td className="p-2">
                            <input value={ex.mrp || ''} onChange={(e) => setExtra({ mrp: e.target.value })} placeholder="MRP" className="w-20 text-right border border-slate-200 rounded px-2 py-1 text-xs" />
                          </td>
                        )}
                        <td className="p-2">
                          <input
                            type="number"
                            min={vPrefs.qtyDecimals > 0 ? Math.pow(10, -vPrefs.qtyDecimals) : 1}
                            step={vPrefs.qtyDecimals > 0 ? Math.pow(10, -vPrefs.qtyDecimals) : 1}
                            value={line.qty}
                            onChange={(e) =>
                              setLines((p) => p.map((x, i) => (i === idx ? { ...x, qty: Number(e.target.value) } : x)))
                            }
                            className="w-16 text-right border border-slate-200 rounded px-2 py-1 text-sm"
                          />
                        </td>
                        {vPrefs.showFreeQty && (
                          <td className="p-2">
                            <input
                              type="number"
                              min="0"
                              value={ex.freeQty ?? 0}
                              onChange={(e) => setExtra({ freeQty: Math.max(0, Number(e.target.value)) })}
                              className="w-14 text-right border border-slate-200 rounded px-2 py-1 text-xs"
                            />
                          </td>
                        )}
                        <td className="p-2 text-center text-xs font-medium text-slate-500">
                          {items.find((it) => it.id === line.item_id)?.unit || 'PCS'}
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
                        {vPrefs.itemWiseDiscount && (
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
                        )}
                        {vPrefs.enableGst && vPrefs.itemWiseTax && (
                          <td className="p-2">
                            <div className="space-y-1">
                              <div className="flex items-center gap-1.5">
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
                                <span className="text-[11px] text-slate-500 whitespace-nowrap">
                                  {formatINR(
                                    Math.max(
                                      0,
                                      line.qty *
                                        (priceWithTax && effGst > 0 ? line.rate / (1 + effGst / 100) : line.rate) *
                                        (1 - lineDisc / 100),
                                    ) *
                                      (effGst / 100),
                                  )}
                                </span>
                              </div>
                              {docType === 'purchase' && (
                                <select
                                  value={itcByRow[idx] ?? 'Eligible for ITC - Input'}
                                  onChange={(e) => setItcByRow((prev) => ({ ...prev, [idx]: e.target.value }))}
                                  className="w-full border border-slate-200 rounded px-1.5 py-0.5 text-[11px] text-slate-600 bg-slate-50"
                                  aria-label="ITC eligibility"
                                >
                                  <option value="Eligible for ITC - Input">Eligible for ITC - Input</option>
                                  <option value="Eligible for ITC - Capital Goods">Eligible for ITC - Capital Goods</option>
                                  <option value="Ineligible - Blocked Sec 17(5)">Ineligible - Blocked Sec 17(5)</option>
                                </select>
                              )}
                            </div>
                          </td>
                        )}
                        <td className="p-2 text-right font-medium">{formatINR(amt)}</td>
                        <td className="p-2 text-center">
                          {lines.length > 1 && (
                            <button
                              type="button"
                              onClick={() => {
                                setLines((p) => p.filter((_, i) => i !== idx));
                                setLineExtras((p) => p.filter((_, i) => i !== idx));
                              }}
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
                {vPrefs.showItemCountFooter && (
                  <tfoot className="bg-slate-50 border-t border-slate-200 text-xs font-semibold text-slate-700">
                    <tr>
                      <td className="px-2 py-2"></td>
                      <td className="px-3 py-2">
                        TOTAL ({lines.length} items{vPrefs.showFreeQty && liveTotals.freeQtyTotal > 0 ? ` + ${liveTotals.freeQtyTotal} free` : ''})
                      </td>
                      {vPrefs.enableGst && vPrefs.enableHsn && <td className="px-3 py-2"></td>}
                      {vPrefs.showItemDescCol && <td className="px-3 py-2"></td>}
                      {showBatchCol && <td className="px-2 py-2"></td>}
                      {showMfgDateCol && <td className="px-2 py-2"></td>}
                      {showExpDateCol && <td className="px-2 py-2"></td>}
                      {showSerialCol && <td className="px-2 py-2"></td>}
                      {vPrefs.showMrpCol && <td className="px-2 py-2"></td>}
                      <td className="px-3 py-2 text-right">{liveTotals.totalQty}</td>
                      {vPrefs.showFreeQty && <td className="px-2 py-2 text-right">{liveTotals.freeQtyTotal}</td>}
                      <td className="px-2 py-2"></td>
                      <td className="px-3 py-2"></td>
                      {vPrefs.itemWiseDiscount && <td className="px-3 py-2"></td>}
                      {vPrefs.enableGst && vPrefs.itemWiseTax && (
                        <td className="px-3 py-2 text-right">
                          {formatINR(liveTotals.cgst + liveTotals.sgst + liveTotals.igst)}
                        </td>
                      )}
                      <td className="px-3 py-2 text-right">{formatINR(liveTotals.grand)}</td>
                      <td className="px-2 py-2"></td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>

          <div className="flex flex-wrap items-end justify-between gap-4 pt-2 border-t border-slate-200">
            <div className="flex flex-wrap gap-3 items-end">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Payment Type</label>
                <select
                  value={paymentType}
                  onChange={(e) => setPaymentType(e.target.value as 'Cash' | 'UPI' | 'Bank' | 'Cheque')}
                  className="border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                >
                  <option value="Cash">Cash</option>
                  <option value="UPI">UPI</option>
                  <option value="Bank">Bank Transfer</option>
                  <option value="Cheque">Cheque</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Description / Notes</label>
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional PO ref / delivery note"
                  className="border border-slate-300 rounded-lg px-3 py-2 text-sm w-52"
                />
              </div>
              {vPrefs.showDueDateTerms && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Terms &amp; Conditions</label>
                  <input
                    value={terms}
                    onChange={(e) => setTerms(e.target.value)}
                    placeholder="Printed on invoice"
                    className="border border-slate-300 rounded-lg px-3 py-2 text-sm w-56"
                  />
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Additional Charges (₹)</label>
                <input
                  type="number"
                  min="0"
                  value={additionalCharges}
                  onChange={(e) => setAdditionalCharges(e.target.value)}
                  placeholder="Shipping / Packing"
                  className="border border-slate-300 rounded-lg px-3 py-2 text-sm w-28"
                />
              </div>
              {vPrefs.txnWiseDiscount && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Txn Discount (%)</label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={txnDiscountPct}
                    onChange={(e) => setTxnDiscountPct(Math.min(100, Math.max(0, Number(e.target.value))))}
                    className="border border-slate-300 rounded-lg px-3 py-2 text-sm w-24"
                  />
                </div>
              )}
              {vPrefs.enableGst && vPrefs.txnWiseTax && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Txn Tax Slab</label>
                  <select
                    value={txnTaxRate}
                    onChange={(e) => setTxnTaxRate(e.target.value === '' ? '' : Number(e.target.value))}
                    className="border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                  >
                    <option value="">Row-wise</option>
                    {[0, 5, 12, 18, 28].map((r) => (
                      <option key={r} value={r}>GST {r}%</option>
                    ))}
                  </select>
                </div>
              )}
              {(Boolean(company.tcs_enabled) || vPrefs.enableTcs) && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">TCS Rate <span className="text-[10px] text-amber-700">(note only)</span></label>
                  <select
                    value={tcsRate}
                    onChange={(e) => setTcsRate(Number(e.target.value))}
                    className="border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                  >
                    <option value={0}>None (0%)</option>
                    <option value={0.1}>0.1% Sec 206C(1H)</option>
                    <option value={1}>1% Scrap/Luxury</option>
                  </select>
                </div>
              )}
              {(Boolean(company.tds_enabled) || vPrefs.enableTds) && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">TDS Rate <span className="text-[10px] text-amber-700">(note only)</span></label>
                  <select
                    value={tdsRate}
                    onChange={(e) => setTdsRate(Number(e.target.value))}
                    className="border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                  >
                    <option value={0}>None (0%)</option>
                    <option value={1}>1% Sec 194C</option>
                    <option value={2}>2% Sec 194J</option>
                    <option value={10}>10% Sec 194J</option>
                  </select>
                </div>
              )}
              {docType === 'purchase' && onOpenOcr && (
                <button
                  type="button"
                  onClick={onOpenOcr}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 text-xs font-semibold cursor-pointer"
                >
                  <ScanLine className="w-3.5 h-3.5" /> Upload Bill
                </button>
              )}
            </div>

            <div className="text-right space-y-1.5 text-sm">
              <div className="text-slate-600">Taxable: {formatINR(liveTotals.subtotal)}</div>
              {vPrefs.enableGst && (
                isInterstate ? (
                  <div className="text-slate-600">IGST: {formatINR(liveTotals.igst)}</div>
                ) : (
                  <div className="text-slate-600">
                    CGST: {formatINR(liveTotals.cgst)} &bull; {isUtgstState(company.state_code) ? 'UTGST' : 'SGST'}: {formatINR(liveTotals.sgst)}
                  </div>
                )
              )}
              {liveTotals.tcsAmount > 0 && (
                <div className="text-slate-600 text-xs">TCS ({tcsRate}% — note only): {formatINR(liveTotals.tcsAmount)}</div>
              )}
              {liveTotals.tdsAmount > 0 && (
                <div className="text-amber-700 text-xs">TDS ({tdsRate}% — note only): - {formatINR(liveTotals.tdsAmount)}</div>
              )}
              <div className="flex items-center justify-end gap-2 text-xs text-slate-600">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={roundOffEnabled}
                    onChange={(e) => setRoundOffEnabled(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Round Off
                </label>
                <span className="font-mono">{liveTotals.roundOff >= 0 ? `+${liveTotals.roundOff}` : liveTotals.roundOff}</span>
              </div>
              <div className="text-lg font-bold text-slate-900">
                Total: {formatINR(liveTotals.grand + liveTotals.tcsAmount)}
              </div>
              <div className="flex items-center justify-end gap-3 text-xs text-slate-600">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={status === 'paid'}
                    onChange={(e) => setStatus(e.target.checked ? 'paid' : 'posted')}
                    className="rounded border-slate-300"
                  />
                  Mark as fully paid
                </label>
                <span className="font-semibold text-emerald-700">
                  Paid: {formatINR(status === 'paid' ? liveTotals.grand : 0)}
                </span>
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="mt-2 bg-rose-600 hover:bg-rose-700 text-white px-6 py-2 rounded-lg text-sm font-semibold cursor-pointer"
              >
                {submitting ? 'Saving...' : 'Save'}
              </button>
            </div>
          </div>
        </form>
      )}

      <div className="no-print bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">Transactions</h3>
          <span className="text-xs text-slate-400">{filteredInvoices.length} records</span>
        </div>
        {docTypeFilter === 'purchase' && filteredInvoices.length === 0 ? (
          <div className="py-14 px-6 text-center space-y-3">
            <div className="w-16 h-16 rounded-full bg-blue-50 text-blue-600 mx-auto flex items-center justify-center">
              <ShoppingCart className="w-8 h-8" />
            </div>
            <p className="text-sm text-slate-600 max-w-md mx-auto">
              Make Purchase invoices &amp; Print or share with your customers directly via WhatsApp or Email.
            </p>
            <button
              type="button"
              onClick={() => {
                const latest = getVyaparPrefs(company.id);
                setVPrefs(latest);
                setDocType('purchase');
                setInvoiceNo(formatNextInvoiceNo(company.id, invoices.length, latest.docPrefixes.purchase || 'PUR'));
                setShowForm(true);
              }}
              className="inline-flex items-center gap-2 bg-amber-500 hover:bg-amber-600 text-white font-semibold text-sm px-5 py-2.5 rounded-lg shadow-xs cursor-pointer"
            >
              Add Your First Purchase Invoice
            </button>
          </div>
        ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-slate-500 text-xs uppercase border-b border-slate-200">
              <tr>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Invoice No.</th>
                <th className="px-4 py-3">Party Name</th>
                <th className="px-4 py-3">Transaction</th>
                <th className="px-4 py-3">Payment Type</th>
                <th className="px-4 py-3 text-right">Amount</th>
                <th className="px-4 py-3 text-right">Balance Due</th>
                <th className="px-4 py-3">Compliance</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredInvoices.map((inv) => {
                const balanceDue = inv.status === 'paid' || inv.status === 'cancelled' ? 0 : inv.grand_total;
                const einvoiceOn =
                  Boolean(company.einvoice_enabled) &&
                  company.registration_type !== 'composition' &&
                  company.registration_type !== 'unregistered';
                const isB2bDoc =
                  (inv.doc_type === 'sale' || inv.doc_type === 'credit_note' || inv.doc_type === 'debit_note') &&
                  Boolean(inv.party_gstin) &&
                  inv.status !== 'cancelled';
                const ewayOn = company.eway_enabled !== 0 && company.eway_enabled !== false;
                const ewayThreshold = Number(company.eway_threshold) > 0 ? Number(company.eway_threshold) : 50000;
                const needsEway = ewayOn && !inv.eway_bill_no && inv.doc_type === 'sale' && inv.grand_total >= ewayThreshold && inv.status !== 'cancelled';
                const irnLocked = Boolean(inv.irn);
                return (
                  <tr key={inv.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 text-xs text-slate-600">{inv.invoice_date}</td>
                    <td className="px-4 py-3 font-semibold text-slate-900">
                      <div className="flex items-center gap-1.5">
                        <span>{inv.invoice_no}</span>
                        {irnLocked && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200" title="Locked after IRN saved">
                            <Lock className="w-2.5 h-2.5" /> Locked
                          </span>
                        )}
                      </div>
                      {inv.orig_invoice_no && (
                        <div className="text-[11px] font-normal text-amber-700">Ref: {inv.orig_invoice_no}</div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="text-slate-800 font-medium">{inv.party_name}</div>
                      <div className="text-xs text-slate-400">{inv.party_gstin || 'Unregistered'}</div>
                    </td>
                    <td className="px-4 py-3 uppercase text-xs font-medium text-slate-600">
                      {inv.doc_type.replace('_', ' ')}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      {inv.status === 'paid' ? 'Cash' : inv.status === 'cancelled' ? 'Cancelled' : 'Credit'}
                    </td>
                    <td className="px-4 py-3 text-right font-bold text-slate-900">{formatINR(inv.grand_total)}</td>
                    <td className="px-4 py-3 text-right font-medium text-slate-700">{formatINR(balanceDue)}</td>
                    <td className="px-4 py-3 text-xs space-y-1">
                      {inv.irn ? (
                        <div className="text-emerald-700 font-medium">IRN: {inv.irn.slice(0, 12)}...</div>
                      ) : einvoiceOn && isB2bDoc ? (
                        <span className="text-amber-700 font-medium">IRN pending</span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                      {inv.eway_bill_no ? (
                        <div className="text-blue-700 font-medium">EWB: {inv.eway_bill_no}</div>
                      ) : needsEway ? (
                        <div className="text-amber-700 text-[11px]">E-Way due (&ge; {formatINR(ewayThreshold)})</div>
                      ) : null}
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
                        {einvoiceOn && isB2bDoc && (
                          <button
                            onClick={() => setComplianceInvoice({ invoice: inv, tab: inv.irn ? 'irn' : 'json' })}
                            title={inv.irn ? 'View Saved IRN' : 'E-Invoice JSON Export / Manual IRN'}
                            className="p-1.5 rounded hover:bg-indigo-50 text-indigo-600"
                          >
                            <QrCode className="w-4 h-4" />
                          </button>
                        )}
                        {ewayOn && inv.status !== 'cancelled' && (inv.eway_bill_no || needsEway) && (
                          <button
                            onClick={() => setComplianceInvoice({ invoice: inv, tab: 'eway' })}
                            title="Manual E-Way Bill Entry"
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
                        {inv.status !== 'cancelled' && !irnLocked && (
                          <button
                            onClick={async () => {
                              await api.cancelInvoice(inv.id);
                              await onRefresh();
                            }}
                            title="Cancel Invoice (Preserve GST Sequence)"
                            className="p-1.5 rounded hover:bg-rose-50 text-slate-400 hover:text-rose-600 cursor-pointer"
                          >
                            <Ban className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        )}
      </div>

      {printInvoice && (
        <InvoicePreviewModal
          company={company}
          invoice={printInvoice}
          initialFormat={printFormat}
          onClose={() => {
            setPrintInvoice(null);
            setVPrefs(getVyaparPrefs(company.id));
          }}
        />
      )}

      {complianceInvoice && (
        <EInvoiceModal
          company={company}
          invoice={complianceInvoice.invoice}
          initialTab={complianceInvoice.tab}
          onClose={() => setComplianceInvoice(null)}
          onUpdated={async () => {
            await onRefresh();
            setComplianceInvoice(null);
          }}
        />
      )}
    </div>
  );
}
