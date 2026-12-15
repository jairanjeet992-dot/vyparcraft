import crypto from 'node:crypto';
import type { Company, Gstr1TransactionRow, GstrValidationIssue, Invoice, InvoiceItem, InvoiceItemInput, Party } from '../src/types.ts';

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
  taxRegime: 'regular' | 'composition',
  docType: 'sale' | 'purchase' | 'credit_note' | 'debit_note',
  items: InvoiceItemInput[],
): ComputedInvoiceTotals {
  const isInterstate = companyStateCode !== placeOfSupplyCode;
  const isUtgst = isUtgstSupply(companyStateCode, placeOfSupplyCode);
  const chargeZeroGst = taxRegime === 'composition' && (docType === 'sale' || docType === 'credit_note');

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
    const effectiveCess = chargeZeroGst ? 0 : (item.cess_rate || 0);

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

export function generateDeterministicIrn(gstin: string, invoiceNo: string, fy: string): { irn: string; ackNo: string } {
  const irn = crypto
    .createHash('sha256')
    .update(`${gstin}|${invoiceNo}|${fy}`)
    .digest('hex');
  const ackNo = String(BigInt('0x' + irn.slice(0, 12)) % 900000000000n + 100000000000n);
  return { irn, ackNo };
}

export function generateEwayBillNo(invoiceId: number): string {
  return `EWB${String(181000000000 + invoiceId * 7919)}`;
}

export function buildGstReturnSummary(
  period: string,
  company: Company,
  invoices: Array<Invoice & { party?: Party; items: InvoiceItem[] }>,
) {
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

  if (company.tax_regime === 'regular' && (!company.gstin || !isValidGstin(company.gstin))) {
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

  return {
    period,
    company,
    gstr1: {
      b2b_count: b2bCount,
      b2b_taxable: b2bTaxable,
      b2b_tax: b2bTax,
      b2cl_count: b2clCount,
      b2cl_taxable: b2clTaxable,
      b2cl_tax: b2clTax,
      b2c_count: b2cCount,
      b2c_taxable: b2cTaxable,
      b2c_tax: b2cTax,
      cdnr_count: cdnrCount,
      cdnr_taxable: cdnrTaxable,
      cdnr_tax: cdnrTax,
      cdnur_count: cdnurCount,
      cdnur_taxable: cdnurTaxable,
      cdnur_tax: cdnurTax,
      export_count: exportCount,
      export_taxable: exportTaxable,
      export_tax: exportTax,
      nil_count: nilCount,
      nil_taxable: nilTaxable,
      advance_received: 0,
      advance_adjusted: 0,
      transactions,
      errors: {
        business: businessErrors,
        item: itemErrors,
        party: partyErrors,
        invoice: invoiceErrors,
        total: businessErrors.length + itemErrors.length + partyErrors.length + invoiceErrors.length,
      },
      hsn_summary: Array.from(hsnMap.values()),
    },
    gstr3b: {
      outward_taxable: outwardTaxable,
      outward_cgst: outwardCgst,
      outward_sgst: outwardSgst,
      outward_igst: outwardIgst,
      outward_cess: outwardCess,
      itc_cgst: itcCgst,
      itc_sgst: itcSgst,
      itc_igst: itcIgst,
      itc_cess: itcCess,
      net_cgst_payable: netCgst,
      net_sgst_payable: netSgst,
      net_igst_payable: netIgst,
      net_cess_payable: netCess,
      total_net_payable: round2(netCgst + netSgst + netIgst + netCess),
    },
    gstr2b_itc: gstr2bItc,
  };
}
