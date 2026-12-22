import type { Invoice, Payment } from '../types';

export interface InvoiceNumberConfig {
  prefix: string;
  fyLabel: string;
  startSeq: number;
}

export const DEFAULT_INVOICE_NUMBER_CONFIG: InvoiceNumberConfig = {
  prefix: 'INV',
  fyLabel: '2627',
  startSeq: 1,
};

export function getInvoiceNumberConfig(companyId: number): InvoiceNumberConfig {
  try {
    const raw = localStorage.getItem(`vyparcraft_inv_num_${companyId}`);
    if (!raw) return DEFAULT_INVOICE_NUMBER_CONFIG;
    return { ...DEFAULT_INVOICE_NUMBER_CONFIG, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_INVOICE_NUMBER_CONFIG;
  }
}

export function saveInvoiceNumberConfig(companyId: number, cfg: InvoiceNumberConfig): void {
  try {
    localStorage.setItem(`vyparcraft_inv_num_${companyId}`, JSON.stringify(cfg));
  } catch {
    // ignore storage errors
  }
}

export function formatNextInvoiceNo(companyId: number, existingCount: number, prefixOverride?: string): string {
  const cfg = getInvoiceNumberConfig(companyId);
  const pfx = (prefixOverride || cfg.prefix || 'INV').trim().toUpperCase();
  const seq = Math.max(1, cfg.startSeq + existingCount);
  const fy = (cfg.fyLabel || '2627').trim();
  return fy ? `${pfx}-${fy}-${String(seq).padStart(3, '0')}` : `${pfx}-${String(seq).padStart(3, '0')}`;
}

export interface BusinessPreset {
  id: string;
  label: string;
  defaultHsn: string;
  defaultGst: number;
  enableGodown: boolean;
  enableEstimate: boolean;
}

export const BUSINESS_PRESETS: BusinessPreset[] = [
  { id: 'retail', label: 'Retail / Kirana', defaultHsn: '1905', defaultGst: 18, enableGodown: false, enableEstimate: false },
  { id: 'it', label: 'IT / Freelancer', defaultHsn: '998314', defaultGst: 18, enableGodown: false, enableEstimate: true },
  { id: 'wholesale', label: 'Wholesale / Trader', defaultHsn: '8471', defaultGst: 18, enableGodown: true, enableEstimate: true },
  { id: 'pharmacy', label: 'Pharmacy / Clinic', defaultHsn: '3004', defaultGst: 12, enableGodown: true, enableEstimate: false },
  { id: 'mfg', label: 'Manufacturing', defaultHsn: '7308', defaultGst: 18, enableGodown: true, enableEstimate: true },
  { id: 'restaurant', label: 'Restaurant / Cafe', defaultHsn: '9963', defaultGst: 5, enableGodown: false, enableEstimate: false },
];

/** Compute available advance / overpayment credit for a party (receipts minus billed sales). */
export function computePartyAdvanceCredit(partyId: number, invoices: Invoice[], payments: Payment[]): number {
  if (!partyId) return 0;
  const billed = invoices
    .filter((i) => i.party_id === partyId && i.doc_type === 'sale' && i.status !== 'cancelled')
    .reduce((s, i) => s + i.grand_total, 0);
  const received = payments
    .filter((p) => p.party_id === partyId && p.payment_type === 'in')
    .reduce((s, p) => s + p.amount, 0);
  const paidSales = invoices
    .filter((i) => i.party_id === partyId && i.doc_type === 'sale' && i.status === 'paid')
    .reduce((s, i) => s + i.grand_total, 0);
  const credit = received + paidSales - billed;
  return credit > 0 ? Math.round(credit * 100) / 100 : 0;
}

export interface PartyCustomFieldPref {
  enabled: boolean;
  label: string;
  showInPrint: boolean;
}

export interface VyaparPrefs {
  // TRANSACTION tab
  addTimeOnTxn: boolean;
  cashSaleByDefault: boolean;
  showBillingName: boolean;
  showCustomerPo: boolean;
  defaultPriceWithTax: boolean;
  displayPurchasePriceInDropdown: boolean;
  showFreeQty: boolean;
  showItemCountFooter: boolean;
  txnWiseTax: boolean;
  txnWiseDiscount: boolean;
  roundOffTo1: boolean;
  showEwayBillField: boolean;
  noPostSavePreview: boolean;
  showDueDateTerms: boolean;
  /** @deprecated Dead toggle removed from Settings UI; kept so old saved prefs still parse. */
  billingMode: 'full' | 'lite';
  docPrefixes: {
    sale: string;
    purchase: string;
    credit_note: string;
    debit_note: string;
  };
  // TAXES & GST tab
  enableGst: boolean;
  enableHsn: boolean;
  enableReverseCharge: boolean;
  enablePlaceOfSupply: boolean;
  enableTcs: boolean;
  enableTds: boolean;
  // ITEM tab
  qtyDecimals: number;
  showMrpCol: boolean;
  showBatchCol: boolean;
  showExpDateCol: boolean;
  showMfgDateCol: boolean;
  showSerialCol: boolean;
  showItemDescCol: boolean;
  itemWiseDiscount: boolean;
  itemWiseTax: boolean;
  // PARTY tab
  showShippingAddress: boolean;
  additionalPartyFields: PartyCustomFieldPref[];
  // ACCOUNTING tab
  enableAccountingModule: boolean;
  showGstr1Errors: boolean;
}

export const DEFAULT_VYAPAR_PREFS: VyaparPrefs = {
  addTimeOnTxn: false,
  cashSaleByDefault: false,
  showBillingName: false,
  showCustomerPo: false,
  defaultPriceWithTax: false,
  displayPurchasePriceInDropdown: true,
  showFreeQty: false,
  showItemCountFooter: true,
  txnWiseTax: false,
  txnWiseDiscount: false,
  roundOffTo1: true,
  showEwayBillField: true,
  noPostSavePreview: false,
  showDueDateTerms: true,
  billingMode: 'full',
  docPrefixes: {
    sale: 'INV',
    purchase: 'PUR',
    credit_note: 'CN',
    debit_note: 'DN',
  },
  enableGst: true,
  enableHsn: true,
  enableReverseCharge: false,
  enablePlaceOfSupply: true,
  enableTcs: false,
  enableTds: false,
  qtyDecimals: 0,
  showMrpCol: false,
  showBatchCol: false,
  showExpDateCol: false,
  showMfgDateCol: false,
  showSerialCol: false,
  showItemDescCol: false,
  itemWiseDiscount: true,
  itemWiseTax: true,
  showShippingAddress: false,
  additionalPartyFields: [
    { enabled: false, label: 'Vehicle No.', showInPrint: true },
    { enabled: false, label: 'Drug License', showInPrint: true },
    { enabled: false, label: 'Transporter', showInPrint: true },
    { enabled: false, label: 'Agent / Ref', showInPrint: false },
  ],
  enableAccountingModule: false,
  showGstr1Errors: true,
};

const VYAPAR_PREFS_KEY = 'vyparcraft_prefs_v1';

export function getVyaparPrefsKey(companyId?: number | null): string {
  return companyId ? `${VYAPAR_PREFS_KEY}_${companyId}` : VYAPAR_PREFS_KEY;
}

export function getCompanyPrefKey(baseKey: string, companyId?: number | null): string {
  return companyId ? `${baseKey}_${companyId}` : baseKey;
}

export function getCompanyBoolPref(baseKey: string, fallback: boolean, companyId?: number | null): boolean {
  try {
    const scoped = localStorage.getItem(getCompanyPrefKey(baseKey, companyId));
    if (scoped !== null) return scoped === 'true';
    if (companyId) {
      const legacy = localStorage.getItem(baseKey);
      if (legacy !== null) return legacy === 'true';
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export function setCompanyBoolPref(baseKey: string, value: boolean, companyId?: number | null): void {
  try {
    localStorage.setItem(getCompanyPrefKey(baseKey, companyId), String(value));
  } catch {
    // ignore storage errors
  }
}

export function getCompanyNumPref(baseKey: string, fallback: number, companyId?: number | null): number {
  try {
    const scoped = localStorage.getItem(getCompanyPrefKey(baseKey, companyId));
    if (scoped !== null && Number.isFinite(Number(scoped))) return Number(scoped);
    if (companyId) {
      const legacy = localStorage.getItem(baseKey);
      if (legacy !== null && Number.isFinite(Number(legacy))) return Number(legacy);
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export function setCompanyNumPref(baseKey: string, value: number, companyId?: number | null): void {
  try {
    localStorage.setItem(getCompanyPrefKey(baseKey, companyId), String(value));
  } catch {
    // ignore storage errors
  }
}

export function getVyaparPrefs(companyId?: number | null): VyaparPrefs {
  try {
    const scopedRaw = localStorage.getItem(getVyaparPrefsKey(companyId));
    // Legacy global prefs (pre per-company) are only a fallback for display
    // preferences. They must never force tax features (TDS/TCS/RCM) on for a
    // company that never enabled them.
    const fromLegacy = scopedRaw === null && Boolean(companyId);
    const raw = scopedRaw ?? (companyId ? localStorage.getItem(VYAPAR_PREFS_KEY) : null);
    if (!raw) return DEFAULT_VYAPAR_PREFS;
    const parsed = JSON.parse(raw) as Partial<VyaparPrefs>;
    if (fromLegacy) {
      parsed.enableTds = false;
      parsed.enableTcs = false;
      parsed.enableReverseCharge = false;
    }
    return {
      ...DEFAULT_VYAPAR_PREFS,
      ...parsed,
      docPrefixes: { ...DEFAULT_VYAPAR_PREFS.docPrefixes, ...(parsed.docPrefixes || {}) },
      additionalPartyFields: Array.isArray(parsed.additionalPartyFields)
        ? parsed.additionalPartyFields
        : DEFAULT_VYAPAR_PREFS.additionalPartyFields,
    };
  } catch {
    return DEFAULT_VYAPAR_PREFS;
  }
}

export function saveVyaparPrefs(prefs: VyaparPrefs, companyId?: number | null): void {
  try {
    localStorage.setItem(getVyaparPrefsKey(companyId), JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

export interface InvoiceLineExtra {
  desc?: string;
  mrp?: string;
  batch?: string;
  mfg?: string;
  exp?: string;
  serial?: string;
  freeQty?: number;
}

export interface InvoiceMeta {
  txn_time?: string;
  billing_name?: string;
  shipping_address?: string;
  po_no?: string;
  po_date?: string;
  due_date?: string;
  reverse_charge?: boolean;
  tcs_rate?: number;
  tcs_amount?: number;
  tds_rate?: number;
  tds_amount?: number;
  txn_discount_pct?: number;
  txn_tax_pct?: number;
  extra_party_fields?: Array<{ label: string; value: string; showInPrint: boolean }>;
  line_extras?: InvoiceLineExtra[];
}

export function parseInvoiceMeta(raw?: string | null): InvoiceMeta {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as InvoiceMeta;
  } catch {
    return {};
  }
}

export function buildSaleShareMessage(companyName: string, invoice: Invoice, formattedAmount: string): string {
  const template =
    (typeof window !== 'undefined' && localStorage.getItem('vyparcraft_msg_sale')) ||
    'Namaste {party}, thank you for shopping with {company}. Invoice {invoice_no} for {amount} is ready.';
  return template
    .replace(/\{party\}/g, invoice.party_name || 'Customer')
    .replace(/\{company\}/g, companyName)
    .replace(/\{invoice_no\}/g, invoice.invoice_no)
    .replace(/\{amount\}/g, formattedAmount);
}
