import type { Company, Gstr1TransactionRow, GstrValidationIssue, Invoice, InvoiceItem, InvoiceItemInput, Party, RegistrationType } from '../src/types.ts';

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
  { code: '19', name: 'West Bengal' },
  { code: '21', name: 'Odisha' },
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

export function isValidGstin(gstin: string): boolean {
  if (!gstin) return false;
  return /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(gstin.trim().toUpperCase());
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
  options?: { cessEnabled?: boolean },
): ComputedInvoiceTotals {
  const isInterstate = companyStateCode !== placeOfSupplyCode;
  const isUtgst = isUtgstSupply(companyStateCode, placeOfSupplyCode);
  // Outward documents (sale / credit note / debit note) never charge GST for
  // composition or unregistered companies. Purchases keep the supplier's GST
  // as recorded on their bill.
  const chargeZeroGst =
    (taxRegime === 'composition' || taxRegime === 'unregistered') && docType !== 'purchase';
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
 * Generates official Indian IRP E-Invoice JSON schema v1.1 (without GSP).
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
  const minHsnDigits = turnover > 50000000 ? 6 : 4;
  for (const line of items) {
    const hsn = (line.hsn_sac || '').replace(/\D/g, '');
    if (!hsn) {
      errors.push(`Item "${line.item_name}" is missing HSN/SAC code.`);
    } else if (hsn.length < minHsnDigits) {
      errors.push(
        turnover > 50000000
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

  const regType = getCompanyRegistrationType(company);
  const docTyp = invoice.doc_type === 'credit_note' ? 'CRN' : invoice.doc_type === 'debit_note' ? 'DBN' : 'INV';
  const supTyp = party?.gst_treatment === 'sez' || regType === 'sez' ? 'SEZWP' : 'B2B';
  const sellerState = (company.state_code || sellerGstin.slice(0, 2)).padStart(2, '0');
  const buyerState = (invoice.place_of_supply || party?.state_code || buyerGstin.slice(0, 2)).padStart(2, '0');

  const json: Record<string, unknown> = {
    Version: '1.1',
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
      Pos: buyerState,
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
) {
  const regType = getCompanyRegistrationType(company);
  const active = invoices.filter((inv) => inv.status !== 'cancelled' && inv.status !== 'draft');
  const sales = active.filter((inv) => inv.doc_type === 'sale');
  const creditNotes = active.filter((inv) => inv.doc_type === 'credit_note');
  const purchases = active.filter((inv) => inv.doc_type === 'purchase');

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

    if (inv.party?.gst_treatment === 'sez') {
      section = 'Export';
      exportCount++;
      exportTaxable = round2(exportTaxable + inv.subtotal);
      exportTax = round2(exportTax + tax);
    } else if (hasValidGstin) {
      section = 'B2B';
      b2bCount++;
      b2bTaxable = round2(b2bTaxable + inv.subtotal);
      b2bTax = round2(b2bTax + tax);
    } else if (tax === 0 && inv.subtotal > 0 && company.tax_regime === 'regular') {
      section = 'Nil';
      nilCount++;
      nilTaxable = round2(nilTaxable + inv.subtotal);
    } else if (inv.is_interstate === 1 && inv.grand_total > 250000) {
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
  for (const cn of creditNotes) {
    const tax = round2(cn.cgst_total + cn.sgst_total + cn.igst_total + cn.cess_total);
    const hasValidGstin = Boolean(cn.party?.gstin && isValidGstin(cn.party.gstin));
    let section: Gstr1TransactionRow['section'] = 'B2C(S)';

    if (hasValidGstin) {
      section = 'CDNR';
      cdnrCount++;
      cdnrTaxable = round2(cdnrTaxable + cn.subtotal);
      cdnrTax = round2(cdnrTax + tax);
    } else if (cn.is_interstate === 1 && cn.grand_total > 250000) {
      section = 'CDNUR';
      cdnurCount++;
      cdnurTaxable = round2(cdnurTaxable + cn.subtotal);
      cdnurTax = round2(cdnurTax + tax);
    } else {
      // Unregistered small credit notes net against B2C (S) Table 7 in GSTR-1
      section = 'B2C(S)';
      b2cTaxable = round2(b2cTaxable - cn.subtotal);
      b2cTax = round2(b2cTax - tax);
    }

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
      taxable_value: section === 'B2C(S)' ? -cn.subtotal : cn.subtotal,
      cgst: section === 'B2C(S)' ? -cn.cgst_total : cn.cgst_total,
      sgst: section === 'B2C(S)' ? -cn.sgst_total : cn.sgst_total,
      igst: section === 'B2C(S)' ? -cn.igst_total : cn.igst_total,
      cess: section === 'B2C(S)' ? -cn.cess_total : cn.cess_total,
      total_tax: section === 'B2C(S)' ? -tax : tax,
      grand_total: section === 'B2C(S)' ? -cn.grand_total : cn.grand_total,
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

  const seenItemErr = new Set<string>();
  const seenPartyErr = new Set<number>();
  for (const inv of [...sales, ...creditNotes]) {
    for (const ln of inv.items) {
      const hsn = (ln.hsn_sac || '').trim();
      const upper = hsn.toUpperCase();
      if (!hsn || upper === 'NA' || upper === 'UNSPECIFIED' || upper === '9999' || hsn.length < 4) {
        const key = `${ln.item_name}__${hsn}`;
        if (!seenItemErr.has(key)) {
          seenItemErr.add(key);
          itemErrors.push({
            category: 'item',
            doc_no: inv.invoice_no,
            entity_name: ln.item_name,
            message: `Invalid/Missing HSN/SAC "${hsn || 'Empty'}" (min 4 digits required for Table 12)`,
            fix_hint: `Assign 4/6/8-digit HSN code on Item "${ln.item_name}"`,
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
    if (!inv.place_of_supply) {
      invoiceErrors.push({
        category: 'invoice',
        doc_no: inv.invoice_no,
        entity_name: partyName,
        message: 'Place of Supply state code is missing',
        fix_hint: 'Set State of Supply on invoice',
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

  const outwardTaxable = round2(
    sales.reduce((s, i) => s + i.subtotal, 0) - creditNotes.reduce((s, i) => s + i.subtotal, 0),
  );
  const outwardCgst = round2(
    sales.reduce((s, i) => s + i.cgst_total, 0) - creditNotes.reduce((s, i) => s + i.cgst_total, 0),
  );
  const outwardSgst = round2(
    sales.reduce((s, i) => s + i.sgst_total, 0) - creditNotes.reduce((s, i) => s + i.sgst_total, 0),
  );
  const outwardIgst = round2(
    sales.reduce((s, i) => s + i.igst_total, 0) - creditNotes.reduce((s, i) => s + i.igst_total, 0),
  );
  const outwardCess = round2(
    sales.reduce((s, i) => s + i.cess_total, 0) - creditNotes.reduce((s, i) => s + i.cess_total, 0),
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
  const itcCgst = round2(eligiblePurchases.reduce((s, p) => s + p.cgst, 0));
  const itcSgst = round2(eligiblePurchases.reduce((s, p) => s + p.sgst, 0));
  const itcIgst = round2(eligiblePurchases.reduce((s, p) => s + p.igst, 0));
  const itcCess = round2(eligiblePurchases.reduce((s, p) => s + p.cess, 0));

  const netCgst = Math.max(0, round2(outwardCgst - itcCgst));
  const netSgst = Math.max(0, round2(outwardSgst - itcSgst));
  const netIgst = Math.max(0, round2(outwardIgst - itcIgst));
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
      advance_received: 0,
      advance_adjusted: 0,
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
