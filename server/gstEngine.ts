import type { Company, Gstr1TransactionRow, GstrValidationIssue, Invoice, InvoiceItem, InvoiceItemInput, Party, RegistrationType } from '../src/types.ts';

/**
 * All current GST state/UT codes (28 states + 8 UTs). Codes 25 (old
 * Daman & Diu, merged into 26 in 2020) and 28 (old Andhra Pradesh,
 * replaced by 36 Telangana / 37 Andhra Pradesh) are defunct and omitted.
 */
export const INDIAN_STATES: Array<{ code: string; name: string }> = [
  { code: '01', name: 'Jammu & Kashmir' },
  { code: '02', name: 'Himachal Pradesh' },
  { code: '03', name: 'Punjab' },
  { code: '04', name: 'Chandigarh' },
  { code: '05', name: 'Uttarakhand' },
  { code: '06', name: 'Haryana' },
  { code: '07', name: 'Delhi' },
  { code: '08', name: 'Rajasthan' },
  { code: '09', name: 'Uttar Pradesh' },
  { code: '10', name: 'Bihar' },
  { code: '11', name: 'Sikkim' },
  { code: '12', name: 'Arunachal Pradesh' },
  { code: '13', name: 'Nagaland' },
  { code: '14', name: 'Manipur' },
  { code: '15', name: 'Mizoram' },
  { code: '16', name: 'Tripura' },
  { code: '17', name: 'Meghalaya' },
  { code: '18', name: 'Assam' },
  { code: '19', name: 'West Bengal' },
  { code: '20', name: 'Jharkhand' },
  { code: '21', name: 'Odisha' },
  { code: '22', name: 'Chhattisgarh' },
  { code: '23', name: 'Madhya Pradesh' },
  { code: '24', name: 'Gujarat' },
  { code: '26', name: 'Dadra & Nagar Haveli and Daman & Diu' },
  { code: '27', name: 'Maharashtra' },
  { code: '29', name: 'Karnataka' },
  { code: '30', name: 'Goa' },
  { code: '31', name: 'Lakshadweep' },
  { code: '32', name: 'Kerala' },
  { code: '33', name: 'Tamil Nadu' },
  { code: '34', name: 'Puducherry' },
  { code: '35', name: 'Andaman & Nicobar Islands' },
  { code: '36', name: 'Telangana' },
  { code: '37', name: 'Andhra Pradesh' },
  { code: '38', name: 'Ladakh' },
];

export const UTGST_STATE_CODES = new Set(['04', '26', '31', '35', '38']);

export function isUtgstSupply(companyStateCode: string, placeOfSupplyCode: string): boolean {
  return companyStateCode === placeOfSupplyCode && UTGST_STATE_CODES.has(companyStateCode);
}

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** State codes that may appear in a GSTIN: every state/UT plus 97 (Other Territory). */
export const GST_STATE_CODES: ReadonlySet<string> = new Set([
  ...INDIAN_STATES.map((s) => s.code),
  '97',
]);

/**
 * B2C(L) / CDNUR threshold: inter-state B2C invoices with invoice value
 * above ₹1 lakh are reported invoice-wise in GSTR-1 Table 5 (reduced from
 * ₹2.5 lakh). Applies to sales and to unregistered credit notes (CDNUR).
 */
export const B2CL_THRESHOLD = 100000;

/** Place-of-supply code for supplies to a foreign country (export). */
export const EXPORT_PLACE_OF_SUPPLY = '96';

/** Every code that may legally appear as place of supply: states/UTs + 96 + 97. */
export const PLACE_OF_SUPPLY_CODES: ReadonlySet<string> = new Set([
  ...GST_STATE_CODES,
  EXPORT_PLACE_OF_SUPPLY,
]);

export function normalizeStateCode(code: string): string {
  const c = String(code ?? '').trim();
  return /^\d{1,2}$/.test(c) ? c.padStart(2, '0') : c;
}

export function isValidPlaceOfSupplyCode(code: string): boolean {
  return PLACE_OF_SUPPLY_CODES.has(normalizeStateCode(code));
}

/**
 * E-invoicing is mandatory when aggregate annual turnover exceeds ₹5 crore
 * in any financial year from 2017-18 onwards. Below that it is voluntary,
 * so a lower turnover must never block JSON export by itself.
 */
export const EINVOICE_MANDATORY_TURNOVER = 50000000;

export function isEinvoiceMandatory(annualTurnover: number): boolean {
  return Number(annualTurnover || 0) > EINVOICE_MANDATORY_TURNOVER;
}

/**
 * Minimum HSN/SAC digits: 6 when annual turnover exceeds ₹5 crore,
 * otherwise 4 (Notification 78/2020-CT for invoices / GSTR-1 Table 12).
 */
export function minHsnDigits(annualTurnover: number): 4 | 6 {
  return Number(annualTurnover || 0) > EINVOICE_MANDATORY_TURNOVER ? 6 : 4;
}

/**
 * Composition eligibility ceiling on aggregate turnover (CGST s.10):
 * ₹1.5 crore for goods (1%/5% rates), ₹50 lakh for the services-only
 * scheme u/s 10(2A) (6% rate). Some special-category states have a lower
 * ₹75 lakh goods ceiling, which this check does not model.
 */
export const COMPOSITION_GOODS_LIMIT = 15000000;
export const COMPOSITION_SERVICES_LIMIT = 5000000;

export function compositionTurnoverLimit(compositionRate: number): number {
  return Number(compositionRate) === 6 ? COMPOSITION_SERVICES_LIMIT : COMPOSITION_GOODS_LIMIT;
}

/**
 * Last date a credit note may adjust output tax for a supply (CGST s.34(2)):
 * 30 November following the end of the financial year of the original
 * supply (or the annual-return furnishing date, if earlier — not modelled).
 * Returns '' when the original supply date is missing/unparseable.
 */
export function creditNoteAdjustmentDeadline(originalSupplyDate: string): string {
  const m = String(originalSupplyDate ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '';
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12) return '';
  // FY Apr–Mar: a supply in Apr 2026–Mar 2027 belongs to FY ending Mar 2027,
  // so the deadline is 30 Nov 2027.
  const fyEndYear = month >= 4 ? year + 1 : year;
  return `${fyEndYear}-11-30`;
}

export function isCreditNoteWithinTimeLimit(creditNoteDate: string, originalSupplyDate: string): boolean {
  const deadline = creditNoteAdjustmentDeadline(originalSupplyDate);
  const cn = String(creditNoteDate ?? '').slice(0, 10);
  if (!deadline || !/^\d{4}-\d{2}-\d{2}$/.test(cn)) return true; // cannot judge
  return cn <= deadline;
}

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
// 4th PAN character encodes the holder type: P=person, C=company, H=HUF,
// F=firm/LLP, A=AOP, T=trust, B=BOI, L=local authority, J=artificial
// juridical person, G=government.
const PAN_HOLDER_TYPES = new Set(['P', 'C', 'H', 'F', 'A', 'T', 'B', 'L', 'J', 'G']);

/** Expected 15th (check) character of a GSTIN, mod-36 algorithm. */
export function gstinCheckChar(first14: string): string {
  let sum = 0;
  let factor = 1;
  for (const ch of first14.toUpperCase()) {
    const product = GSTIN_CHARS.indexOf(ch) * factor;
    sum += Math.floor(product / 36) + (product % 36);
    factor = factor === 1 ? 2 : 1;
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36];
}

/**
 * Why a GSTIN is invalid, in plain words (empty array = valid). Checks, in
 * order: 15-char structure, state code, PAN structure + holder type inside
 * it, and the mod-36 checksum character. A format-only check accepts
 * mistyped GSTINs that the GST portal rejects; the checksum catches them.
 */
export function gstinValidationIssues(gstin: string): string[] {
  const g = String(gstin ?? '').trim().toUpperCase();
  if (!g) return ['GSTIN is empty'];
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) {
    return ['GSTIN must be 15 characters: 2-digit state code + 10-character PAN + entity code + Z + check character'];
  }
  const issues: string[] = [];
  if (!GST_STATE_CODES.has(g.slice(0, 2))) {
    issues.push(`GSTIN state code "${g.slice(0, 2)}" is not a valid GST state/UT code`);
  }
  const pan = g.slice(2, 12);
  if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan) || !PAN_HOLDER_TYPES.has(pan[3])) {
    issues.push(`PAN part "${pan}" of the GSTIN is not a valid PAN (4th character must be a PAN holder type: P/C/H/F/A/T/B/L/J/G)`);
  }
  if (gstinCheckChar(g.slice(0, 14)) !== g[14]) {
    issues.push('GSTIN checksum (last character) does not match — a character is mistyped');
  }
  return issues;
}

export function isValidGstin(gstin: string): boolean {
  return gstinValidationIssues(gstin).length === 0;
}

/** IRN from the IRP portal is a 64-character SHA-256 hex hash. */
export function isValidIrn(irn: string): boolean {
  return /^[0-9a-fA-F]{64}$/.test((irn || '').trim());
}

export interface ComputedLine {
  item_id: number | null;
  item_name: string;
  hsn_sac: string;
  qty: number;
  rate: number;
  discount_pct: number;
  taxable_value: number;
  gst_rate: number;
  cess_rate: number;
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
  line_total: number;
}

export interface ComputedInvoiceTotals {
  is_interstate: boolean;
  is_utgst: boolean;
  lines: ComputedLine[];
  subtotal: number;
  cgst_total: number;
  sgst_total: number;
  igst_total: number;
  cess_total: number;
  round_off: number;
  grand_total: number;
}

/**
 * Computes GST line items and invoice totals using Indian GST rules:
 * - Intra-state (company.state_code === placeOfSupplyCode): 50% CGST + 50% SGST
 * - Inter-state (company.state_code !== placeOfSupplyCode): 100% IGST
 * - Composition tax regime on outward supplies: 0% GST charged on customer invoice
 */
export function computeInvoiceTax(
  companyStateCode: string,
  placeOfSupplyCode: string,
  taxRegime: RegistrationType,
  docType: 'sale' | 'purchase' | 'credit_note' | 'debit_note',
  items: InvoiceItemInput[],
  options?: {
    cessEnabled?: boolean;
    /**
     * Supply to an SEZ unit/developer or export: deemed inter-state
     * (IGST Act s.7) even when the SEZ is in the supplier's own state.
     */
    deemedInterstate?: boolean;
    /**
     * Zero-rated supply made without payment of tax under LUT
     * (export / SEZ without payment): no GST charged on the invoice.
     */
    zeroRatedWithoutPayment?: boolean;
  },
): ComputedInvoiceTotals {
  const companyState = normalizeStateCode(companyStateCode);
  const placeOfSupply = normalizeStateCode(placeOfSupplyCode);
  const isInterstate =
    options?.deemedInterstate === true ||
    placeOfSupply === EXPORT_PLACE_OF_SUPPLY ||
    companyState !== placeOfSupply;
  const isUtgst = !isInterstate && isUtgstSupply(companyState, placeOfSupply);
  // Outward documents (sale / credit note / debit note) never charge GST for
  // composition or unregistered companies. Purchases keep the supplier's GST
  // as recorded on their bill.
  const chargeZeroGst =
    ((taxRegime === 'composition' || taxRegime === 'unregistered') && docType !== 'purchase') ||
    (options?.zeroRatedWithoutPayment === true && docType !== 'purchase');
  const cessEnabled = options?.cessEnabled !== false;

  let subtotal = 0;
  let cgstTotal = 0;
  let sgstTotal = 0;
  let igstTotal = 0;
  let cessTotal = 0;

  const lines: ComputedLine[] = items.map((item) => {
    const gross = item.qty * item.rate;
    const discountAmt = gross * ((item.discount_pct || 0) / 100);
    const taxable = round2(gross - discountAmt);
    const effectiveRate = chargeZeroGst ? 0 : item.gst_rate;
    const effectiveCess = chargeZeroGst || !cessEnabled ? 0 : (item.cess_rate || 0);

    const totalGst = round2(taxable * (effectiveRate / 100));
    const cgst = isInterstate ? 0 : round2(totalGst / 2);
    const sgst = isInterstate ? 0 : round2(totalGst - cgst);
    const igst = isInterstate ? totalGst : 0;
    const cess = round2(taxable * (effectiveCess / 100));
    const lineTotal = round2(taxable + cgst + sgst + igst + cess);

    subtotal = round2(subtotal + taxable);
    cgstTotal = round2(cgstTotal + cgst);
    sgstTotal = round2(sgstTotal + sgst);
    igstTotal = round2(igstTotal + igst);
    cessTotal = round2(cessTotal + cess);

    return {
      item_id: item.item_id ?? null,
      item_name: item.item_name,
      hsn_sac: item.hsn_sac,
      qty: item.qty,
      rate: item.rate,
      discount_pct: item.discount_pct || 0,
      taxable_value: taxable,
      gst_rate: effectiveRate,
      cess_rate: effectiveCess,
      cgst,
      sgst,
      igst,
      cess,
      line_total: lineTotal,
    };
  });

  const exactTotal = round2(subtotal + cgstTotal + sgstTotal + igstTotal + cessTotal);
  const roundedGrand = Math.round(exactTotal);
  const roundOff = round2(roundedGrand - exactTotal);

  return {
    is_interstate: isInterstate,
    is_utgst: isUtgst,
    lines,
    subtotal,
    cgst_total: cgstTotal,
    sgst_total: sgstTotal,
    igst_total: igstTotal,
    cess_total: cessTotal,
    round_off: roundOff,
    grand_total: roundedGrand,
  };
}

export function getCompanyRegistrationType(company: Pick<Company, 'tax_regime' | 'registration_type'>): RegistrationType {
  const reg = company.registration_type;
  if (reg === 'regular' || reg === 'composition' || reg === 'unregistered' || reg === 'sez') {
    return reg;
  }
  return company.tax_regime === 'composition' ? 'composition' : 'regular';
}

export function isEinvoiceEnabled(company: Pick<Company, 'einvoice_enabled'>): boolean {
  return Boolean(company.einvoice_enabled);
}

export function isEwayEnabled(company: Pick<Company, 'eway_enabled'>): boolean {
  return company.eway_enabled !== 0 && company.eway_enabled !== false;
}

export function getEwayThreshold(company: Pick<Company, 'eway_threshold'>): number {
  const t = Number(company.eway_threshold);
  return Number.isFinite(t) && t > 0 ? t : 50000;
}

export function canGenerateEInvoice(
  company: Pick<Company, 'gstin' | 'tax_regime' | 'registration_type' | 'einvoice_enabled'>,
  invoice: Pick<Invoice, 'doc_type' | 'status'>,
  party?: Pick<Party, 'gstin' | 'gst_treatment' | 'name'> | null,
): { ok: boolean; status: number; error?: string } {
  if (!isEinvoiceEnabled(company)) {
    return { ok: false, status: 403, error: 'E-Invoicing is disabled in Company Compliance settings.' };
  }
  const regType = getCompanyRegistrationType(company);
  if (regType === 'composition') {
    return { ok: false, status: 400, error: 'E-Invoice is not applicable for Composition scheme taxpayers.' };
  }
  if (regType === 'unregistered') {
    return { ok: false, status: 400, error: 'E-Invoice is not applicable for Unregistered businesses.' };
  }
  if (invoice.status === 'cancelled') {
    return { ok: false, status: 400, error: 'Cannot generate E-Invoice for a cancelled document.' };
  }
  if (invoice.doc_type === 'purchase') {
    return { ok: false, status: 400, error: 'E-Invoice applies only to outward Sales, Credit Notes, and Debit Notes.' };
  }
  const buyerGstin = (party?.gstin || '').trim().toUpperCase();
  if (!buyerGstin) {
    return { ok: false, status: 400, error: 'E-Invoice is only for B2B transactions. Buyer GSTIN is required (B2C is blocked).' };
  }
  if (!isValidGstin(buyerGstin)) {
    return { ok: false, status: 400, error: `Buyer GSTIN "${buyerGstin}" is invalid. Expected 15-character GSTIN format.` };
  }
  return { ok: true, status: 200 };
}

function formatDateDdmmyyyy(isoDate: string): string {
  const m = (isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  return isoDate || '';
}

function extractPin(address: string): number {
  const m = (address || '').match(/\b([1-9][0-9]{5})\b/);
  return m ? Number(m[1]) : 0;
}

/**
 * Generates official Indian IRP E-Invoice JSON (schema v1.1, v1.2 from 1 Jan 2027) (without GSP).
 * Validates GSTINs, HSN length (6+ digits when annual_turnover > ₹5 Cr), and totals consistency.
 */
export function buildEInvoiceJson(
  company: Company,
  invoice: Invoice,
  party: Party | null | undefined,
  items: InvoiceItem[],
): { ok: boolean; errors: string[]; json?: Record<string, unknown> } {
  const eligibility = canGenerateEInvoice(company, invoice, party);
  if (!eligibility.ok) {
    return { ok: false, errors: [eligibility.error || 'Invoice is not eligible for E-Invoice.'] };
  }

  const errors: string[] = [];
  const sellerGstin = (company.gstin || '').trim().toUpperCase();
  const buyerGstin = (party?.gstin || '').trim().toUpperCase();
  if (!isValidGstin(sellerGstin)) {
    errors.push(`Seller GSTIN "${sellerGstin || 'empty'}" is missing or invalid.`);
  }
  if (!isValidGstin(buyerGstin)) {
    errors.push(`Buyer GSTIN "${buyerGstin || 'empty'}" is missing or invalid.`);
  }
  if (!items.length) {
    errors.push('Invoice has no line items.');
  }

  // PIN is mandatory in the IRP schema for both seller and buyer — never
  // export JSON the portal will reject.
  const sellerPin = extractPin(company.address || '');
  const buyerPin = extractPin(party?.address || '');
  if (!sellerPin) {
    errors.push('Seller PIN code is missing. Add the 6-digit PIN code in your company address (Settings → Company) before exporting E-Invoice JSON.');
  }
  if (!buyerPin) {
    errors.push(`Buyer PIN code is missing. Add the 6-digit PIN code in ${party?.name || 'the buyer'}'s address before exporting E-Invoice JSON.`);
  }

  const turnover = Number(company.annual_turnover || 0);
  const minDigits = minHsnDigits(turnover);
  for (const line of items) {
    const hsn = (line.hsn_sac || '').replace(/\D/g, '');
    if (!hsn) {
      errors.push(`Item "${line.item_name}" is missing HSN/SAC code.`);
    } else if (hsn.length < minDigits) {
      errors.push(
        minDigits === 6
          ? `Item "${line.item_name}" HSN "${line.hsn_sac}" must be at least 6 digits because annual turnover exceeds ₹5 Cr.`
          : `Item "${line.item_name}" HSN "${line.hsn_sac}" must be at least 4 digits.`,
      );
    }
  }

  const sumTaxable = round2(items.reduce((s, l) => s + Number(l.taxable_value || 0), 0));
  const sumCgst = round2(items.reduce((s, l) => s + Number(l.cgst || 0), 0));
  const sumSgst = round2(items.reduce((s, l) => s + Number(l.sgst || 0), 0));
  const sumIgst = round2(items.reduce((s, l) => s + Number(l.igst || 0), 0));
  const sumCess = round2(items.reduce((s, l) => s + Number(l.cess || 0), 0));
  const otherCharges = round2(Number(invoice.additional_charges || 0));
  const computedGrand = round2(sumTaxable + sumCgst + sumSgst + sumIgst + sumCess + otherCharges + Number(invoice.round_off || 0));

  if (Math.abs(sumTaxable - Number(invoice.subtotal || 0)) > 0.05) {
    errors.push(`Line taxable sum (₹${sumTaxable.toFixed(2)}) does not match invoice subtotal (₹${Number(invoice.subtotal || 0).toFixed(2)}).`);
  }
  if (Math.abs(sumCgst - Number(invoice.cgst_total || 0)) > 0.05) {
    errors.push(`Line CGST sum (₹${sumCgst.toFixed(2)}) does not match invoice CGST total (₹${Number(invoice.cgst_total || 0).toFixed(2)}).`);
  }
  if (Math.abs(sumSgst - Number(invoice.sgst_total || 0)) > 0.05) {
    errors.push(`Line SGST sum (₹${sumSgst.toFixed(2)}) does not match invoice SGST total (₹${Number(invoice.sgst_total || 0).toFixed(2)}).`);
  }
  if (Math.abs(sumIgst - Number(invoice.igst_total || 0)) > 0.05) {
    errors.push(`Line IGST sum (₹${sumIgst.toFixed(2)}) does not match invoice IGST total (₹${Number(invoice.igst_total || 0).toFixed(2)}).`);
  }
  if (Math.abs(computedGrand - Number(invoice.grand_total || 0)) > 0.05) {
    errors.push(`Computed total (₹${computedGrand.toFixed(2)}) does not match invoice grand total (₹${Number(invoice.grand_total || 0).toFixed(2)}).`);
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const docTyp = invoice.doc_type === 'credit_note' ? 'CRN' : invoice.doc_type === 'debit_note' ? 'DBN' : 'INV';
  // SEZ supply type depends on the BUYER being an SEZ unit/developer and on
  // whether tax was paid (WP) or the supply was under LUT (WOP). The seller
  // being an SEZ unit does not make its DTA sale an SEZ supply.
  const taxPaid = round2(sumCgst + sumSgst + sumIgst) > 0;
  const supTyp = party?.gst_treatment === 'sez' ? (taxPaid ? 'SEZWP' : 'SEZWOP') : 'B2B';
  // Stcd is the GSTIN state of each party; Pos is the place of supply and
  // may differ (bill-to/ship-to). The IRP rejects a mismatched Stcd.
  const sellerState = sellerGstin.slice(0, 2);
  const buyerState = buyerGstin.slice(0, 2);
  const placeOfSupply = normalizeStateCode(invoice.place_of_supply || party?.state_code || buyerState);

  const json: Record<string, unknown> = {
    Version: String(invoice.invoice_date || '') >= '2027-01-01' ? '1.2' : '1.1', // INV-01 schema 1.2 from 1 Jan 2027 (Notif. 05/2026-CT)
    TranDtls: {
      TaxSch: 'GST',
      SupTyp: supTyp,
      RegRev: 'N',
      IgstOnIntra: 'N',
    },
    DocDtls: {
      Typ: docTyp,
      No: invoice.invoice_no,
      Dt: formatDateDdmmyyyy(invoice.invoice_date),
    },
    SellerDtls: {
      Gstin: sellerGstin,
      LglNm: company.name,
      TrdNm: company.name,
      Addr1: (company.address || company.name).slice(0, 100),
      Loc: (company.state_name || 'India').slice(0, 50),
      Pin: sellerPin,
      Stcd: sellerState,
      Ph: company.phone || undefined,
      Em: company.email || undefined,
    },
    BuyerDtls: {
      Gstin: buyerGstin,
      LglNm: party?.name || invoice.party_name || buyerGstin,
      TrdNm: party?.name || invoice.party_name || buyerGstin,
      Pos: placeOfSupply,
      Addr1: (party?.address || party?.name || 'India').slice(0, 100),
      Loc: (party?.state_name || company.state_name || 'India').slice(0, 50),
      Pin: buyerPin,
      Stcd: buyerState,
      Ph: party?.phone || undefined,
      Em: party?.email || undefined,
    },
    ItemList: items.map((line, idx) => {
      const totAmt = round2(Number(line.qty || 0) * Number(line.rate || 0));
      const discount = round2(totAmt - Number(line.taxable_value || 0));
      return {
        SlNo: String(idx + 1),
        PrdDesc: line.item_name,
        IsServc: (line.hsn_sac || '').startsWith('99') ? 'Y' : 'N',
        HsnCd: (line.hsn_sac || '').replace(/\D/g, ''),
        Qty: round2(Number(line.qty || 0)),
        Unit: 'NOS',
        UnitPrice: round2(Number(line.rate || 0)),
        TotAmt: totAmt,
        Discount: discount > 0 ? discount : 0,
        AssAmt: round2(Number(line.taxable_value || 0)),
        GstRt: round2(Number(line.gst_rate || 0)),
        IgstAmt: round2(Number(line.igst || 0)),
        CgstAmt: round2(Number(line.cgst || 0)),
        SgstAmt: round2(Number(line.sgst || 0)),
        CesRt: round2(Number(line.cess_rate || 0)),
        CesAmt: round2(Number(line.cess || 0)),
        TotItemVal: round2(Number(line.line_total || 0)),
      };
    }),
    ValDtls: {
      AssVal: sumTaxable,
      CgstVal: sumCgst,
      SgstVal: sumSgst,
      IgstVal: sumIgst,
      CesVal: sumCess,
      Discount: 0,
      OthChrg: otherCharges,
      RndOffAmt: round2(Number(invoice.round_off || 0)),
      TotInvVal: round2(Number(invoice.grand_total || 0)),
    },
  };

  return { ok: true, errors: [], json };
}

export function buildGstReturnSummary(
  period: string,
  company: Company,
  invoices: Array<Invoice & { party?: Party; items: InvoiceItem[] }>,
  extras?: {
    expenseItc?: { cgst: number; sgst: number; igst: number; cess?: number };
    advanceReceived?: number;
    advanceAdjusted?: number;
  },
) {
  const regType = getCompanyRegistrationType(company);
  const active = invoices.filter((inv) => inv.status !== 'cancelled' && inv.status !== 'draft');
  const sales = active.filter((inv) => inv.doc_type === 'sale');
  // Direction matters: a CN/DN to a CUSTOMER adjusts outward supply; a
  // CN/DN to a SUPPLIER (purchase return / supplier credit) reverses ITC.
  // Party type missing (unit fixtures) defaults to customer/outward.
  const isSupplierDoc = (inv: Invoice & { party?: Party }) => inv.party?.type === 'supplier';
  const creditNotes = active.filter((inv) => inv.doc_type === 'credit_note' && !isSupplierDoc(inv));
  const debitNotes = active.filter((inv) => inv.doc_type === 'debit_note' && !isSupplierDoc(inv));
  const inwardNotes = active.filter(
    (inv) => (inv.doc_type === 'credit_note' || inv.doc_type === 'debit_note') && isSupplierDoc(inv),
  );
  const purchases = active.filter((inv) => inv.doc_type === 'purchase');

  const companyState = normalizeStateCode(company.state_code || '');
  // Inter-state is recomputed from place of supply, never trusted from the
  // stored flag (a stale flag would misclassify B2C(L)/CDNUR). The flag is
  // only a fallback when place of supply was never recorded.
  const isInterstateDoc = (inv: Invoice): boolean => {
    const pos = normalizeStateCode(inv.place_of_supply || '');
    if (pos && companyState) return pos !== companyState;
    return inv.is_interstate === 1;
  };
  const isExportDoc = (inv: Invoice & { party?: Party }): boolean =>
    normalizeStateCode(inv.place_of_supply || '') === EXPORT_PLACE_OF_SUPPLY ||
    (inv.party?.gst_treatment as string | undefined) === 'export';

  let b2bCount = 0;
  let b2bTaxable = 0;
  let b2bTax = 0;
  let b2clCount = 0;
  let b2clTaxable = 0;
  let b2clTax = 0;
  let b2cCount = 0;
  let b2cTaxable = 0;
  let b2cTax = 0;
  let exportCount = 0;
  let exportTaxable = 0;
  let exportTax = 0;
  let nilCount = 0;
  let nilTaxable = 0;

  const transactions: Gstr1TransactionRow[] = [];

  for (const inv of sales) {
    const tax = round2(inv.cgst_total + inv.sgst_total + inv.igst_total + inv.cess_total);
    const hasValidGstin = Boolean(inv.party?.gstin && isValidGstin(inv.party.gstin));
    let section: Gstr1TransactionRow['section'] = 'B2C(S)';

    if (inv.party?.gst_treatment === 'sez' || isExportDoc(inv)) {
      // Zero-rated: export (place of supply 96) and SEZ supplies. GSTR-1
      // keeps them in separate Table 6 sub-tables; this summary has one
      // Export bucket for both.
      section = 'Export';
      exportCount++;
      exportTaxable = round2(exportTaxable + inv.subtotal);
      exportTax = round2(exportTax + tax);
    } else if (hasValidGstin) {
      section = 'B2B';
      b2bCount++;
      b2bTaxable = round2(b2bTaxable + inv.subtotal);
      b2bTax = round2(b2bTax + tax);
    } else if (tax === 0 && inv.subtotal > 0 && (regType === 'regular' || regType === 'sez')) {
      section = 'Nil';
      nilCount++;
      nilTaxable = round2(nilTaxable + inv.subtotal);
    } else if (isInterstateDoc(inv) && inv.grand_total > B2CL_THRESHOLD) {
      section = 'B2C(L)';
      b2clCount++;
      b2clTaxable = round2(b2clTaxable + inv.subtotal);
      b2clTax = round2(b2clTax + tax);
    } else {
      section = 'B2C(S)';
      b2cCount++;
      b2cTaxable = round2(b2cTaxable + inv.subtotal);
      b2cTax = round2(b2cTax + tax);
    }

    transactions.push({
      id: inv.id,
      section,
      doc_type: inv.doc_type,
      invoice_no: inv.invoice_no,
      invoice_date: inv.invoice_date,
      party_name: inv.party?.name || inv.party_name || 'Walk-in',
      party_gstin: inv.party?.gstin || 'Unregistered',
      place_of_supply: inv.place_of_supply,
      taxable_value: inv.subtotal,
      cgst: inv.cgst_total,
      sgst: inv.sgst_total,
      igst: inv.igst_total,
      cess: inv.cess_total,
      total_tax: tax,
      grand_total: inv.grand_total,
    });
  }

  let cdnrCount = 0;
  let cdnrTaxable = 0;
  let cdnrTax = 0;
  let cdnurCount = 0;
  let cdnurTaxable = 0;
  let cdnurTax = 0;
  // Credit notes reduce and debit notes increase outward supply; both are
  // reported in GSTR-1 Table 9B (CDNR/CDNUR), or netted in B2C(S) Table 7
  // when unregistered and not CDNUR. Debit notes were previously dropped
  // from the summary altogether.
  for (const cn of [...creditNotes, ...debitNotes]) {
    const sign = cn.doc_type === 'debit_note' ? 1 : -1;
    const tax = round2(cn.cgst_total + cn.sgst_total + cn.igst_total + cn.cess_total);
    const hasValidGstin = Boolean(cn.party?.gstin && isValidGstin(cn.party.gstin));
    let section: Gstr1TransactionRow['section'] = 'B2C(S)';

    if (hasValidGstin) {
      section = 'CDNR';
      cdnrCount++;
      cdnrTaxable = round2(cdnrTaxable + sign * cn.subtotal);
      cdnrTax = round2(cdnrTax + sign * tax);
    } else if (isInterstateDoc(cn) && cn.grand_total > B2CL_THRESHOLD) {
      section = 'CDNUR';
      cdnurCount++;
      cdnurTaxable = round2(cdnurTaxable + sign * cn.subtotal);
      cdnurTax = round2(cdnurTax + sign * tax);
    } else {
      section = 'B2C(S)';
      b2cTaxable = round2(b2cTaxable + sign * cn.subtotal);
      b2cTax = round2(b2cTax + sign * tax);
    }

    const rowSign = section === 'B2C(S)' ? sign : 1;
    transactions.push({
      id: cn.id,
      section,
      doc_type: cn.doc_type,
      invoice_no: cn.invoice_no,
      invoice_date: cn.invoice_date,
      party_name: cn.party?.name || cn.party_name || 'Walk-in',
      party_gstin: cn.party?.gstin || 'Unregistered',
      place_of_supply: cn.place_of_supply,
      orig_invoice_no: cn.orig_invoice_no || '',
      orig_invoice_date: cn.orig_invoice_date || '',
      taxable_value: rowSign * cn.subtotal,
      cgst: rowSign * cn.cgst_total,
      sgst: rowSign * cn.sgst_total,
      igst: rowSign * cn.igst_total,
      cess: rowSign * cn.cess_total,
      total_tax: rowSign * tax,
      grand_total: rowSign * cn.grand_total,
    });
  }

  // VyaparApp-style GSTR-1 Pre-Filing Errors Breakdown
  const businessErrors: GstrValidationIssue[] = [];
  const itemErrors: GstrValidationIssue[] = [];
  const partyErrors: GstrValidationIssue[] = [];
  const invoiceErrors: GstrValidationIssue[] = [];

  if ((regType === 'regular' || regType === 'sez') && (!company.gstin || !isValidGstin(company.gstin))) {
    businessErrors.push({
      category: 'business',
      doc_no: 'PROFILE',
      entity_name: company.name,
      message: company.gstin ? `Invalid Business GSTIN (${company.gstin})` : 'Business GSTIN is missing',
      fix_hint: 'Update valid 15-character GSTIN in Settings → TAXES & GST / Company',
    });
  }
  if (!company.state_code) {
    businessErrors.push({
      category: 'business',
      doc_no: 'PROFILE',
      entity_name: company.name,
      message: 'Home State Code is missing',
      fix_hint: 'Select Home State in Company Settings',
    });
  }
  if (!company.address?.trim()) {
    businessErrors.push({
      category: 'business',
      doc_no: 'PROFILE',
      entity_name: company.name,
      message: 'Registered Business Address is blank',
      fix_hint: 'Add business address in Settings for compliant Tax Invoice & GSTR headers',
    });
  }
  if (
    (regType === 'regular' || regType === 'sez') &&
    isEinvoiceMandatory(Number(company.annual_turnover || 0)) &&
    !isEinvoiceEnabled(company)
  ) {
    businessErrors.push({
      category: 'business',
      doc_no: 'PROFILE',
      entity_name: company.name,
      message: 'Annual turnover exceeds ₹5 crore — e-invoicing is mandatory but switched OFF',
      fix_hint: 'Enable E-Invoice in Company Compliance settings; B2B invoices without IRN are not valid tax invoices',
    });
  }
  if (regType === 'composition') {
    const limit = compositionTurnoverLimit(Number(company.composition_rate));
    const turnover = Number(company.annual_turnover || 0);
    if (turnover > limit) {
      businessErrors.push({
        category: 'business',
        doc_no: 'PROFILE',
        entity_name: company.name,
        message: `Annual turnover ₹${turnover.toLocaleString('en-IN')} exceeds the composition limit of ₹${limit.toLocaleString('en-IN')}`,
        fix_hint: 'Composition eligibility is lost from the day the limit is crossed — switch to regular scheme (Form GST CMP-04)',
      });
    }
  }

  const seenItemErr = new Set<string>();
  const seenPartyErr = new Set<number>();
  const hsnMinDigits = minHsnDigits(Number(company.annual_turnover || 0));
  for (const inv of [...sales, ...creditNotes, ...debitNotes]) {
    for (const ln of inv.items) {
      const hsn = (ln.hsn_sac || '').trim();
      const upper = hsn.toUpperCase();
      const hsnDigits = hsn.replace(/\D/g, '');
      if (!hsn || upper === 'NA' || upper === 'UNSPECIFIED' || upper === '9999' || hsnDigits.length < hsnMinDigits) {
        const key = `${ln.item_name}__${hsn}`;
        if (!seenItemErr.has(key)) {
          seenItemErr.add(key);
          itemErrors.push({
            category: 'item',
            doc_no: inv.invoice_no,
            entity_name: ln.item_name,
            message: `Invalid/Missing HSN/SAC "${hsn || 'Empty'}" (min ${hsnMinDigits} digits required${hsnMinDigits === 6 ? ' as annual turnover exceeds ₹5 Cr' : ''} for Table 12)`,
            fix_hint: `Assign ${hsnMinDigits === 6 ? '6/8' : '4/6/8'}-digit HSN code on Item "${ln.item_name}"`,
          });
        }
      }
    }

    const partyName = inv.party?.name || inv.party_name || `Party #${inv.party_id}`;
    if (!seenPartyErr.has(inv.party_id)) {
      const isRegOrSez = inv.party?.gst_treatment === 'registered' || inv.party?.gst_treatment === 'sez';
      if (isRegOrSez && (!inv.party?.gstin || !isValidGstin(inv.party.gstin))) {
        seenPartyErr.add(inv.party_id);
        partyErrors.push({
          category: 'party',
          doc_no: inv.invoice_no,
          entity_name: partyName,
          message: inv.party?.gstin ? `Invalid Party GSTIN (${inv.party.gstin})` : 'GSTIN missing for Registered/SEZ party',
          fix_hint: `Update GSTIN or switch GST Treatment to Unregistered for ${partyName}`,
        });
      }
    }

    if (inv.doc_type === 'credit_note' && !inv.orig_invoice_no) {
      invoiceErrors.push({
        category: 'invoice',
        doc_no: inv.invoice_no,
        entity_name: partyName,
        message: 'Credit Note missing Original Invoice Reference No.',
        fix_hint: 'Link original Sale Invoice No. & Date for GSTR-1 CDNR (9A)',
      });
    }
    if (
      inv.doc_type === 'credit_note' &&
      inv.orig_invoice_date &&
      !isCreditNoteWithinTimeLimit(inv.invoice_date, inv.orig_invoice_date)
    ) {
      invoiceErrors.push({
        category: 'invoice',
        doc_no: inv.invoice_no,
        entity_name: partyName,
        message: `Credit Note dated ${inv.invoice_date} is after the s.34(2) deadline ${creditNoteAdjustmentDeadline(inv.orig_invoice_date)} (30 Nov following the FY of the original supply) — output tax cannot be reduced`,
        fix_hint: 'Do not adjust tax for this credit note in GSTR-1/3B; treat it as a commercial/financial credit note only',
      });
    }
    if (!inv.place_of_supply) {
      invoiceErrors.push({
        category: 'invoice',
        doc_no: inv.invoice_no,
        entity_name: partyName,
        message: 'Place of Supply state code is missing',
        fix_hint: 'Set State of Supply on invoice',
      });
    } else if (!isValidPlaceOfSupplyCode(inv.place_of_supply)) {
      invoiceErrors.push({
        category: 'invoice',
        doc_no: inv.invoice_no,
        entity_name: partyName,
        message: `Place of Supply code "${inv.place_of_supply}" is not a valid GST state/UT code (96 = export, 97 = other territory)`,
        fix_hint: 'Correct the State of Supply on the invoice — the tax head (CGST/SGST vs IGST) depends on it',
      });
    }
    if (regType === 'composition' && inv.doc_type === 'sale' && isInterstateDoc(inv)) {
      invoiceErrors.push({
        category: 'invoice',
        doc_no: inv.invoice_no,
        entity_name: partyName,
        message: 'Composition dealer cannot make inter-state outward supply',
        fix_hint: 'This sale breaks composition eligibility (CGST s.10) — regular registration is required for inter-state sales',
      });
    }
    if (
      (inv.party?.gst_treatment === 'sez' || isExportDoc(inv)) &&
      round2(inv.cgst_total + inv.sgst_total) > 0
    ) {
      invoiceErrors.push({
        category: 'invoice',
        doc_no: inv.invoice_no,
        entity_name: partyName,
        message: 'SEZ/export supply is deemed inter-state — IGST (or LUT without tax) applies, not CGST/SGST',
        fix_hint: 'Recompute this invoice with IGST or as zero-rated under LUT',
      });
    }
  }
  for (const draftInv of invoices.filter((i) => i.status === 'draft')) {
    invoiceErrors.push({
      category: 'invoice',
      doc_no: draftInv.invoice_no,
      entity_name: draftInv.party?.name || draftInv.party_name || '',
      message: 'Invoice is still in Draft status (excluded from GSTR-1)',
      fix_hint: 'Post or cancel draft invoice before filing',
    });
  }

  const hsnMap = new Map<string, {
    hsn_sac: string;
    qty: number;
    taxable_value: number;
    cgst: number;
    sgst: number;
    igst: number;
    cess: number;
    total_tax: number;
  }>();

  const accumulateHsn = (invList: Array<Invoice & { items: InvoiceItem[] }>, sign: 1 | -1) => {
    for (const inv of invList) {
      for (const line of inv.items) {
        const key = line.hsn_sac || '9999';
        const existing = hsnMap.get(key) || {
          hsn_sac: key,
          qty: 0,
          taxable_value: 0,
          cgst: 0,
          sgst: 0,
          igst: 0,
          cess: 0,
          total_tax: 0,
        };
        existing.qty = round2(existing.qty + sign * line.qty);
        existing.taxable_value = round2(existing.taxable_value + sign * line.taxable_value);
        existing.cgst = round2(existing.cgst + sign * line.cgst);
        existing.sgst = round2(existing.sgst + sign * line.sgst);
        existing.igst = round2(existing.igst + sign * line.igst);
        existing.cess = round2(existing.cess + sign * line.cess);
        existing.total_tax = round2(existing.cgst + existing.sgst + existing.igst + existing.cess);
        hsnMap.set(key, existing);
      }
    }
  };
  accumulateHsn(sales, 1);
  accumulateHsn(creditNotes, -1);
  accumulateHsn(debitNotes, 1);

  const outwardTaxable = round2(
    sales.reduce((s, i) => s + i.subtotal, 0) - creditNotes.reduce((s, i) => s + i.subtotal, 0) + debitNotes.reduce((s, i) => s + i.subtotal, 0),
  );
  const outwardCgst = round2(
    sales.reduce((s, i) => s + i.cgst_total, 0) - creditNotes.reduce((s, i) => s + i.cgst_total, 0) + debitNotes.reduce((s, i) => s + i.cgst_total, 0),
  );
  const outwardSgst = round2(
    sales.reduce((s, i) => s + i.sgst_total, 0) - creditNotes.reduce((s, i) => s + i.sgst_total, 0) + debitNotes.reduce((s, i) => s + i.sgst_total, 0),
  );
  const outwardIgst = round2(
    sales.reduce((s, i) => s + i.igst_total, 0) - creditNotes.reduce((s, i) => s + i.igst_total, 0) + debitNotes.reduce((s, i) => s + i.igst_total, 0),
  );
  const outwardCess = round2(
    sales.reduce((s, i) => s + i.cess_total, 0) - creditNotes.reduce((s, i) => s + i.cess_total, 0) + debitNotes.reduce((s, i) => s + i.cess_total, 0),
  );

  const gstr2bItc = purchases.map((p) => {
    const eligible = Boolean(p.party?.gstin && isValidGstin(p.party.gstin));
    return {
      invoice_id: p.id,
      invoice_no: p.invoice_no,
      invoice_date: p.invoice_date,
      supplier_name: p.party?.name || p.party_name || 'Unknown Supplier',
      supplier_gstin: p.party?.gstin || 'Unregistered',
      taxable_value: p.subtotal,
      cgst: p.cgst_total,
      sgst: p.sgst_total,
      igst: p.igst_total,
      cess: p.cess_total,
      itc_eligible: eligible,
    };
  });

  const eligiblePurchases = gstr2bItc.filter((p) => p.itc_eligible);
  const expItc = extras?.expenseItc ?? { cgst: 0, sgst: 0, igst: 0, cess: 0 };
  const itcCgst = round2(eligiblePurchases.reduce((s, p) => s + p.cgst, 0) - inwardNotes.reduce((s, i) => s + i.cgst_total, 0) + Number(expItc.cgst || 0));
  const itcSgst = round2(eligiblePurchases.reduce((s, p) => s + p.sgst, 0) - inwardNotes.reduce((s, i) => s + i.sgst_total, 0) + Number(expItc.sgst || 0));
  const itcIgst = round2(eligiblePurchases.reduce((s, p) => s + p.igst, 0) - inwardNotes.reduce((s, i) => s + i.igst_total, 0) + Number(expItc.igst || 0));
  const itcCess = round2(eligiblePurchases.reduce((s, p) => s + p.cess, 0) - inwardNotes.reduce((s, i) => s + i.cess_total, 0) + Number(expItc.cess || 0));

  // Cross-head set-off (CGST s.49 / Rule 88A): IGST credit pays IGST, then
  // CGST, then SGST; CGST credit pays CGST then IGST (never SGST); SGST
  // credit pays SGST then IGST (never CGST). Cess credit pays cess only.
  const liability = { igst: Math.max(0, outwardIgst), cgst: Math.max(0, outwardCgst), sgst: Math.max(0, outwardSgst) };
  const credit = { igst: Math.max(0, itcIgst), cgst: Math.max(0, itcCgst), sgst: Math.max(0, itcSgst) };
  const useCredit = (head: keyof typeof credit, against: Array<keyof typeof liability>) => {
    for (const l of against) {
      const used = Math.min(credit[head], liability[l]);
      credit[head] = round2(credit[head] - used);
      liability[l] = round2(liability[l] - used);
    }
  };
  useCredit('igst', ['igst', 'cgst', 'sgst']);
  useCredit('cgst', ['cgst', 'igst']);
  useCredit('sgst', ['sgst', 'igst']);
  const netCgst = liability.cgst;
  const netSgst = liability.sgst;
  const netIgst = liability.igst;
  const netCess = Math.max(0, round2(outwardCess - itcCess));

  const isUnregistered = regType === 'unregistered';
  const rawCompRate = Number(company.composition_rate);
  const compRate: 1 | 5 | 6 = rawCompRate === 5 || rawCompRate === 6 ? rawCompRate : 1;
  const compositionTurnover = Math.max(0, outwardTaxable);
  const compositionTax = regType === 'composition' ? round2((compositionTurnover * compRate) / 100) : 0;

  return {
    period,
    company,
    registration_type: regType,
    applicable: !isUnregistered,
    composition: regType === 'composition'
      ? {
          rate: compRate,
          taxable_turnover: compositionTurnover,
          tax_payable: compositionTax,
        }
      : undefined,
    gstr1: {
      b2b_count: isUnregistered ? 0 : b2bCount,
      b2b_taxable: isUnregistered ? 0 : b2bTaxable,
      b2b_tax: isUnregistered ? 0 : b2bTax,
      b2cl_count: isUnregistered ? 0 : b2clCount,
      b2cl_taxable: isUnregistered ? 0 : b2clTaxable,
      b2cl_tax: isUnregistered ? 0 : b2clTax,
      b2c_count: isUnregistered ? 0 : b2cCount,
      b2c_taxable: isUnregistered ? 0 : b2cTaxable,
      b2c_tax: isUnregistered ? 0 : b2cTax,
      cdnr_count: isUnregistered ? 0 : cdnrCount,
      cdnr_taxable: isUnregistered ? 0 : cdnrTaxable,
      cdnr_tax: isUnregistered ? 0 : cdnrTax,
      cdnur_count: isUnregistered ? 0 : cdnurCount,
      cdnur_taxable: isUnregistered ? 0 : cdnurTaxable,
      cdnur_tax: isUnregistered ? 0 : cdnurTax,
      export_count: isUnregistered ? 0 : exportCount,
      export_taxable: isUnregistered ? 0 : exportTaxable,
      export_tax: isUnregistered ? 0 : exportTax,
      nil_count: isUnregistered ? 0 : nilCount,
      nil_taxable: isUnregistered ? 0 : nilTaxable,
      advance_received: round2(Number(extras?.advanceReceived || 0)),
      advance_adjusted: round2(Number(extras?.advanceAdjusted || 0)),
      transactions: isUnregistered ? [] : transactions,
      errors: {
        business: isUnregistered ? [] : businessErrors,
        item: isUnregistered ? [] : itemErrors,
        party: isUnregistered ? [] : partyErrors,
        invoice: isUnregistered ? [] : invoiceErrors,
        total: isUnregistered ? 0 : businessErrors.length + itemErrors.length + partyErrors.length + invoiceErrors.length,
      },
      hsn_summary: isUnregistered ? [] : Array.from(hsnMap.values()),
    },
    gstr3b: {
      outward_taxable: isUnregistered ? 0 : outwardTaxable,
      outward_cgst: isUnregistered ? 0 : outwardCgst,
      outward_sgst: isUnregistered ? 0 : outwardSgst,
      outward_igst: isUnregistered ? 0 : outwardIgst,
      outward_cess: isUnregistered ? 0 : outwardCess,
      itc_cgst: isUnregistered || regType === 'composition' ? 0 : itcCgst,
      itc_sgst: isUnregistered || regType === 'composition' ? 0 : itcSgst,
      itc_igst: isUnregistered || regType === 'composition' ? 0 : itcIgst,
      itc_cess: isUnregistered || regType === 'composition' ? 0 : itcCess,
      net_cgst_payable: isUnregistered || regType === 'composition' ? 0 : netCgst,
      net_sgst_payable: isUnregistered || regType === 'composition' ? 0 : netSgst,
      net_igst_payable: isUnregistered || regType === 'composition' ? 0 : netIgst,
      net_cess_payable: isUnregistered || regType === 'composition' ? 0 : netCess,
      total_net_payable: isUnregistered ? 0 : regType === 'composition' ? compositionTax : round2(netCgst + netSgst + netIgst + netCess),
    },
    gstr2b_itc: isUnregistered ? [] : gstr2bItc,
  };
}
