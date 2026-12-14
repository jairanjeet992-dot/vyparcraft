import crypto from 'node:crypto';
import type { Company, Invoice, InvoiceItem, InvoiceItemInput, Party } from '../src/types.ts';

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
  { code: '27', name: 'Maharashtra' },
  { code: '29', name: 'Karnataka' },
  { code: '30', name: 'Goa' },
  { code: '32', name: 'Kerala' },
  { code: '33', name: 'Tamil Nadu' },
  { code: '36', name: 'Telangana' },
  { code: '37', name: 'Andhra Pradesh' },
];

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
  let b2cCount = 0;
  let b2cTaxable = 0;
  let b2cTax = 0;

  for (const inv of sales) {
    const tax = round2(inv.cgst_total + inv.sgst_total + inv.igst_total + inv.cess_total);
    if (inv.party?.gstin && isValidGstin(inv.party.gstin)) {
      b2bCount++;
      b2bTaxable = round2(b2bTaxable + inv.subtotal);
      b2bTax = round2(b2bTax + tax);
    } else {
      b2cCount++;
      b2cTaxable = round2(b2cTaxable + inv.subtotal);
      b2cTax = round2(b2cTax + tax);
    }
  }

  let cdnrCount = 0;
  let cdnrTaxable = 0;
  let cdnrTax = 0;
  for (const cn of creditNotes) {
    if (cn.party?.gstin && isValidGstin(cn.party.gstin)) {
      cdnrCount++;
      cdnrTaxable = round2(cdnrTaxable + cn.subtotal);
      cdnrTax = round2(cdnrTax + cn.cgst_total + cn.sgst_total + cn.igst_total + cn.cess_total);
    }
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
      b2c_count: b2cCount,
      b2c_taxable: b2cTaxable,
      b2c_tax: b2cTax,
      cdnr_count: cdnrCount,
      cdnr_taxable: cdnrTaxable,
      cdnr_tax: cdnrTax,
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
