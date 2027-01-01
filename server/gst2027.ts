// GST changes effective 1 January 2027.
//
// Sources (checked 1 Jan 2027):
// 1. Notification No. 04/2026-Central Tax (26 Oct 2026), amending
//    Notification No. 13/2020-Central Tax: e-invoicing (IRN) extends to
//    recipient self-invoices for (a) domestic RCM supplies received from an
//    unregistered person — supply type RCMDOM, and (b) import of services —
//    RCMIMP. Applies to registered persons whose aggregate turnover exceeds
//    Rs 5 crore in any preceding FY from 2017-18 onwards (same class already
//    under e-invoicing). Self-invoice itself is older law: CGST s.31(3)(f),
//    issued within 30 days of receipt (Rule 47A).
// 2. Notification No. 05/2026-Central Tax: FORM GST INV-01 schema 1.2 and
//    GSTR-7A Table 7 becomes invoice-wise, from 1 Jan 2027.
// 3. GSTN Advisory 687 (4 Nov 2026): e-way bill number 12 -> 14 digits and
//    consolidated e-way bill 10 -> 11 digits, proposed from 1 Jan 2027.
//    The advisory says "proposed", so validation accepts BOTH lengths —
//    old numbers stay valid and a delayed switch must not break entry.
// 4. IGST (Amendment) Act, 2026 (No. 27 of 2026, assent 31 Dec 2026), in
//    force 1 Jan 2027: s.2(6)(v) omitted, so services to one's own foreign
//    establishment can be export of services; s.13(3)(a) removed, so place
//    of supply for work on a recipient's goods follows the recipient.
//
// No Madhya Pradesh-specific GST change effective 1 Jan 2027 was found;
// the central changes above apply in MP as elsewhere (MP is state code 23,
// QRMP GSTR-3B Group 1 due date 22nd — unchanged).

import { EINVOICE_MANDATORY_TURNOVER, isValidGstin, normalizeStateCode, round2 } from './gstEngine.ts';
import type { Company, Invoice, InvoiceItem, Party } from '../src/types.ts';

export const GST_2027_EFFECTIVE = '2027-01-01';
export const EINVOICE_SCHEMA_2027 = '1.2';

export type RcmSupplyType = 'RCMDOM' | 'RCMIMP';

function isoDate(value: string | null | undefined): string {
  const s = String(value ?? '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

export function addDays(iso: string, days: number): string {
  const d = isoDate(iso);
  if (!d) return '';
  const dt = new Date(`${d}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

/** Rule 47A: self-invoice within 30 days of receiving goods/services. */
export function selfInvoiceDeadline(supplyReceivedDate: string): string {
  return addDays(supplyReceivedDate, 30);
}

export interface RcmClassification {
  /** null = not a notified RCM self-invoice category. */
  supply_type: RcmSupplyType | null;
  self_invoice_required: boolean;
  /** IRN mandatory only from 1 Jan 2027 and only for the >Rs 5cr class. */
  irn_required: boolean;
  deadline: string;
  warnings: string[];
}

/**
 * Classify an inward (purchase) document for RCM self-invoice / IRN.
 * Only two categories need an IRN from 1 Jan 2027: RCMDOM (unregistered
 * domestic supplier) and RCMIMP (import of services). RCM from a registered
 * supplier keeps the supplier's invoice — no self-invoice, no IRN.
 */
export function classifyRcmSelfInvoice(input: {
  doc_type: string;
  invoice_date: string;
  supply_received_date?: string;
  self_invoice_date?: string;
  reverse_charge: boolean;
  import_of_services?: boolean;
  supplier_gstin?: string;
  supplier_gst_treatment?: string;
  annual_turnover: number;
  irn?: string | null;
}): RcmClassification {
  const warnings: string[] = [];
  const received = isoDate(input.supply_received_date) || isoDate(input.invoice_date);
  const deadline = selfInvoiceDeadline(received);
  const selfDate = isoDate(input.self_invoice_date) || isoDate(input.invoice_date);

  if (input.doc_type !== 'purchase' || !input.reverse_charge) {
    return { supply_type: null, self_invoice_required: false, irn_required: false, deadline, warnings };
  }

  const supplierRegistered =
    Boolean(input.supplier_gstin && isValidGstin(input.supplier_gstin)) ||
    input.supplier_gst_treatment === 'registered' ||
    input.supplier_gst_treatment === 'sez';

  let supplyType: RcmSupplyType | null = null;
  if (input.import_of_services) supplyType = 'RCMIMP';
  else if (!supplierRegistered) supplyType = 'RCMDOM';

  if (!supplyType) {
    warnings.push(
      'RCM purchase from a registered supplier: supplier invoice hi chalega, self-invoice/IRN (RCMDOM/RCMIMP) laagu nahi hai.',
    );
    return { supply_type: null, self_invoice_required: false, irn_required: false, deadline, warnings };
  }

  const overThreshold = Number(input.annual_turnover || 0) > EINVOICE_MANDATORY_TURNOVER;
  const irnRequired = overThreshold && selfDate >= GST_2027_EFFECTIVE;

  if (deadline && selfDate > deadline) {
    warnings.push(
      `Self-invoice Rule 47A ki 30-din deadline (${deadline}) ke baad hai — supply milne ke 30 din ke andar banana tha.`,
    );
  }
  if (irnRequired && !input.irn) {
    warnings.push(
      `1 Jan 2027 se ${supplyType} self-invoice par IRN mandatory hai (turnover Rs 5 crore se zyada, Notification 04/2026-Central Tax) — IRP se IRN lekar yahan save karo.`,
    );
  } else if (!overThreshold && selfDate >= GST_2027_EFFECTIVE) {
    warnings.push(
      'Turnover Rs 5 crore se zyada nahi hai, isliye RCM self-invoice par IRN mandatory nahi hai — self-invoice phir bhi banao.',
    );
  }
  return { supply_type: supplyType, self_invoice_required: true, irn_required: irnRequired, deadline, warnings };
}

function extractPin(address: string): number {
  const m = (address || '').match(/\b([1-9][0-9]{5})\b/);
  return m ? Number(m[1]) : 0;
}

/**
 * IRP JSON (schema 1.2) for an RCM self-invoice. Seller = the unregistered /
 * foreign supplier, Buyer = this company (the recipient who must report it).
 * Unregistered domestic supplier has no GSTIN: schema convention "URP".
 */
export function buildRcmSelfInvoiceJson(
  company: Company,
  invoice: Invoice & { rcm_supply_type?: string; self_invoice_no?: string; self_invoice_date?: string },
  party: Party | null | undefined,
  items: InvoiceItem[],
  supplyType: RcmSupplyType,
): { ok: boolean; errors: string[]; json?: Record<string, unknown> } {
  const errors: string[] = [];
  const buyerGstin = (company.gstin || '').trim().toUpperCase();
  if (!isValidGstin(buyerGstin)) errors.push(`Company GSTIN "${buyerGstin || 'empty'}" missing/invalid hai.`);
  if (!items.length) errors.push('Self-invoice me line items nahi hain.');
  const buyerPin = extractPin(company.address || '');
  if (!buyerPin) errors.push('Company address me 6-digit PIN code chahiye (Settings → Company).');
  if (errors.length) return { ok: false, errors };

  const sellerGstin = party?.gstin && isValidGstin(party.gstin) ? party.gstin.toUpperCase() : 'URP';
  const fmt = (iso: string) => {
    const m = isoDate(iso).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
  };
  const json: Record<string, unknown> = {
    Version: EINVOICE_SCHEMA_2027,
    TranDtls: { TaxSch: 'GST', SupTyp: supplyType, RegRev: 'Y', IgstOnIntra: 'N' },
    DocDtls: {
      Typ: 'INV',
      No: invoice.self_invoice_no || invoice.invoice_no,
      Dt: fmt(invoice.self_invoice_date || invoice.invoice_date),
    },
    SellerDtls: {
      Gstin: sellerGstin,
      LglNm: party?.name || 'Unregistered Supplier',
      TrdNm: party?.name || 'Unregistered Supplier',
      Addr1: (party?.address || party?.name || 'India').slice(0, 100),
      Loc: (party?.state_name || company.state_name || 'India').slice(0, 50),
      Pin: extractPin(party?.address || '') || buyerPin,
      Stcd: sellerGstin === 'URP' ? normalizeStateCode(party?.state_code || company.state_code) : sellerGstin.slice(0, 2),
    },
    BuyerDtls: {
      Gstin: buyerGstin,
      LglNm: company.name,
      TrdNm: company.name,
      Pos: normalizeStateCode(invoice.place_of_supply || company.state_code),
      Addr1: (company.address || company.name).slice(0, 100),
      Loc: (company.state_name || 'India').slice(0, 50),
      Pin: buyerPin,
      Stcd: buyerGstin.slice(0, 2),
    },
    ItemList: items.map((line, idx) => ({
      SlNo: String(idx + 1),
      PrdDesc: line.item_name,
      IsServc: (line.hsn_sac || '').startsWith('99') ? 'Y' : 'N',
      HsnCd: (line.hsn_sac || '').replace(/\D/g, ''),
      Qty: round2(Number(line.qty || 0)),
      Unit: 'NOS',
      UnitPrice: round2(Number(line.rate || 0)),
      TotAmt: round2(Number(line.qty || 0) * Number(line.rate || 0)),
      Discount: 0,
      AssAmt: round2(Number(line.taxable_value || 0)),
      GstRt: round2(Number(line.gst_rate || 0)),
      IgstAmt: round2(Number(line.igst || 0)),
      CgstAmt: round2(Number(line.cgst || 0)),
      SgstAmt: round2(Number(line.sgst || 0)),
      CesRt: round2(Number(line.cess_rate || 0)),
      CesAmt: round2(Number(line.cess || 0)),
      TotItemVal: round2(Number(line.line_total || 0)),
    })),
    ValDtls: {
      AssVal: round2(Number(invoice.subtotal || 0)),
      CgstVal: round2(Number(invoice.cgst_total || 0)),
      SgstVal: round2(Number(invoice.sgst_total || 0)),
      IgstVal: round2(Number(invoice.igst_total || 0)),
      CesVal: round2(Number(invoice.cess_total || 0)),
      Discount: 0,
      OthChrg: round2(Number(invoice.additional_charges || 0)),
      RndOffAmt: round2(Number(invoice.round_off || 0)),
      TotInvVal: round2(Number(invoice.grand_total || 0)),
    },
  };
  return { ok: true, errors: [], json };
}

/** E-way bill: 12 digit (purana) ya 14 digit (1 Jan 2027 se proposed). */
export function validateEwayBillNo(raw: string): { ok: boolean; normalized: string; error?: string } {
  const normalized = String(raw ?? '').replace(/[\s-]/g, '');
  if (/^\d{12}$/.test(normalized) || /^\d{14}$/.test(normalized)) return { ok: true, normalized };
  return {
    ok: false,
    normalized,
    error: 'E-Way Bill number 12 digit (purana) ya 14 digit (1 Jan 2027 se naya) hona chahiye.',
  };
}

/** Consolidated e-way bill: 10 digit (purana) ya 11 digit (naya). */
export function validateConsolidatedEwayBillNo(raw: string): { ok: boolean; normalized: string; error?: string } {
  const normalized = String(raw ?? '').replace(/[\s-]/g, '');
  if (/^\d{10}$/.test(normalized) || /^\d{11}$/.test(normalized)) return { ok: true, normalized };
  return {
    ok: false,
    normalized,
    error: 'Consolidated E-Way Bill number 10 digit (purana) ya 11 digit (1 Jan 2027 se naya) hona chahiye.',
  };
}

export interface ExportOfServicesResult {
  is_export: boolean;
  reasons: string[];
}

/**
 * IGST s.2(6) export of services. From 1 Jan 2027 the "not merely
 * establishments of a distinct person" condition (clause (v)) is omitted,
 * so a service to one's own foreign branch/office can be an export.
 */
export function classifyExportOfServices(input: {
  supply_date: string;
  supplier_in_india: boolean;
  recipient_outside_india: boolean;
  place_of_supply_outside_india: boolean;
  payment_in_forex_or_permitted_inr: boolean;
  same_establishment?: boolean;
}): ExportOfServicesResult {
  const reasons: string[] = [];
  if (!input.supplier_in_india) reasons.push('Supplier India me nahi hai');
  if (!input.recipient_outside_india) reasons.push('Recipient India ke bahar nahi hai');
  if (!input.place_of_supply_outside_india) reasons.push('Place of supply India ke bahar nahi hai');
  if (!input.payment_in_forex_or_permitted_inr) reasons.push('Payment convertible forex / RBI-permitted INR me nahi mila');
  if (input.same_establishment && isoDate(input.supply_date) < GST_2027_EFFECTIVE) {
    reasons.push('31 Dec 2026 tak apni videshi office ko service export nahi mani jati thi (purana s.2(6)(v))');
  }
  return { is_export: reasons.length === 0, reasons };
}

/**
 * Place of supply for services on goods made available by the recipient
 * (repair/testing etc.): before 1 Jan 2027 where performed (old s.13(3)(a));
 * from 1 Jan 2027 the recipient's location (general rule s.13(2)).
 */
export function placeOfSupplyServicesOnGoods(input: {
  supply_date: string;
  performed_in_india: boolean;
  recipient_outside_india: boolean;
}): 'india' | 'outside_india' {
  if (isoDate(input.supply_date) >= GST_2027_EFFECTIVE) {
    return input.recipient_outside_india ? 'outside_india' : 'india';
  }
  return input.performed_in_india ? 'india' : 'outside_india';
}

export interface Gstr7aRowInput {
  invoice_no: string;
  invoice_date: string;
  invoice_value: number;
  amount_paid: number;
  igst_deducted?: number;
  cgst_deducted?: number;
  sgst_deducted?: number;
}

/**
 * GSTR-7A Table 7 (Notification 05/2026-CT, from 1 Jan 2027): invoice-wise
 * TDS detail — invoice no/date/value, amount paid liable to TDS, and tax
 * deducted split IGST/CGST/SGST. Portal generates the certificate from
 * GSTR-7; this builds the same table for working/reconciliation.
 */
export function buildGstr7aTable7(rows: Gstr7aRowInput[]) {
  const table = rows.map((r) => ({
    invoice_no: String(r.invoice_no || '').trim(),
    invoice_date: isoDate(r.invoice_date),
    invoice_value: round2(Number(r.invoice_value || 0)),
    amount_paid: round2(Number(r.amount_paid || 0)),
    igst_deducted: round2(Number(r.igst_deducted || 0)),
    cgst_deducted: round2(Number(r.cgst_deducted || 0)),
    sgst_deducted: round2(Number(r.sgst_deducted || 0)),
  }));
  const errors: string[] = [];
  table.forEach((r, i) => {
    if (!r.invoice_no || !r.invoice_date) errors.push(`Row ${i + 1}: invoice number/date missing hai (GSTR-7A ab invoice-wise hai).`);
    if (r.amount_paid < 0 || r.igst_deducted < 0 || r.cgst_deducted < 0 || r.sgst_deducted < 0) {
      errors.push(`Row ${i + 1}: amount negative nahi ho sakta.`);
    }
  });
  const totals = {
    invoice_value: round2(table.reduce((s, r) => s + r.invoice_value, 0)),
    amount_paid: round2(table.reduce((s, r) => s + r.amount_paid, 0)),
    igst_deducted: round2(table.reduce((s, r) => s + r.igst_deducted, 0)),
    cgst_deducted: round2(table.reduce((s, r) => s + r.cgst_deducted, 0)),
    sgst_deducted: round2(table.reduce((s, r) => s + r.sgst_deducted, 0)),
  };
  return { table, totals, errors };
}
