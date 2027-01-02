import type { Company, Invoice, InvoiceItem, Party } from '../src/types.ts';
import {
  B2CL_THRESHOLD,
  EXPORT_PLACE_OF_SUPPLY,
  getCompanyRegistrationType,
  isValidGstin,
  isValidPlaceOfSupplyCode,
  normalizeStateCode,
  round2,
} from './gstEngine.ts';

/**
 * GSTR-1 portal-upload JSON builder (the file uploaded on gst.gov.in under
 * Returns Dashboard -> GSTR-1 -> Prepare Offline -> Upload).
 *
 * GSTN does not publish a formal JSON schema for this upload. The shape
 * below follows the file the GST Returns Offline Tool (V3.2.4 on
 * gst.gov.in) writes, cross-checked against independent implementations
 * and documentation of that format:
 *   { gstin, fp (MMYYYY), version: "GST3.2.4", hash: "hash",
 *     b2b, b2cl, exp, b2cs, nil, cdnr, cdnur, at, txpd, hsn, doc_issue }
 * Dates are DD-MM-YYYY. b2b/b2cl/cdnr items nest rate details under
 * itms[].itm_det; exp/cdnur items are flat; b2cs rows are flat.
 * Table 12 (hsn) is split into hsn_b2b / hsn_b2c (Phase-III, from the
 * May 2025 return period) and hsn_sc is the first key of every row.
 * Empty conditional sections are omitted, as the offline tool does;
 * hsn and doc_issue are always present.
 *
 * gt / cur_gt (Table 3) are deliberately omitted: they were mandatory
 * only for FY 2017-18, and VyparCraft does not store preceding-FY
 * aggregate turnover, so any value written here would be invented.
 *
 * What this builder will NOT invent (it warns and leaves it out instead):
 * - Table 11 advances (at/txpd): needs place of supply + GST rate per
 *   advance. VyparCraft payments store only the amount, so the route
 *   passes the unstructured total and the builder warns that Table 11
 *   must be filled on the portal. Callers that do know pos/rt/ad_amt
 *   can pass structured advances and they are emitted.
 * - Export shipping-bill details (sbpcode/sbnum/sbdt): not stored.
 * - Outward reverse-charge flag (rchrg is always "N"), e-commerce
 *   operator GSTIN (etin; b2cs typ is always "OE"), deemed-export
 *   inv_typ "DE", and amendment tables (b2ba/cdnra/...): not modelled.
 * - Nil vs exempt vs non-GST split in Table 8: rate-0 lines go to
 *   nil_amt with a warning, because the data does not distinguish them.
 *
 * A real upload on the GST portal has not been tested; the figures and
 * structure are covered by server/gstr1Portal.test.ts.
 */

export interface Gstr1PortalLine extends InvoiceItem {
  /** Unit from the item master (items.unit), when the route could join it. */
  unit?: string;
}

export type Gstr1PortalDoc = Invoice & { party?: Party; items: Gstr1PortalLine[] };

export interface Gstr1PortalAdvance {
  pos: string;
  rt: number;
  /** Gross advance amount for this rate (portal derives the tax). */
  ad_amt: number;
  csamt?: number;
}

export interface Gstr1PortalOptions {
  advancesReceived?: Gstr1PortalAdvance[];
  advancesAdjusted?: Gstr1PortalAdvance[];
  /** Advance totals known only as amounts (no pos/rate) — warned, not emitted. */
  advanceReceivedUnstructuredTotal?: number;
  advanceAdjustedUnstructuredTotal?: number;
  /** Advance receipt vouchers issued in the period, for Table 13 (doc_num 6). */
  receiptVouchers?: Array<{ voucher_no: string; status?: string }>;
}

export interface Gstr1PortalResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  filename?: string;
  json?: Record<string, unknown>;
}

interface RateBucket {
  rt: number;
  txval: number;
  iamt: number;
  camt: number;
  samt: number;
  csamt: number;
}

/** UQC values as written by the offline tool ("CODE-DESCRIPTION"). */
const UQC_BY_UNIT: Record<string, string> = {
  PCS: 'PCS-PIECES', PC: 'PCS-PIECES', PIECE: 'PCS-PIECES', PIECES: 'PCS-PIECES',
  NOS: 'NOS-NUMBERS', NO: 'NOS-NUMBERS', NUMBER: 'NOS-NUMBERS', NUMBERS: 'NOS-NUMBERS',
  KGS: 'KGS-KILOGRAMS', KG: 'KGS-KILOGRAMS', KILO: 'KGS-KILOGRAMS', KILOGRAM: 'KGS-KILOGRAMS', KILOGRAMS: 'KGS-KILOGRAMS',
  LTR: 'LTR-LITRES', L: 'LTR-LITRES', LT: 'LTR-LITRES', LITRE: 'LTR-LITRES', LITRES: 'LTR-LITRES', LITER: 'LTR-LITRES', LITERS: 'LTR-LITRES',
  MTR: 'MTR-METERS', M: 'MTR-METERS', METRE: 'MTR-METERS', METRES: 'MTR-METERS', METER: 'MTR-METERS', METERS: 'MTR-METERS',
  BOX: 'BOX-BOX', BAG: 'BAG-BAGS', BAGS: 'BAG-BAGS', SET: 'SET-SETS', SETS: 'SET-SETS',
  PRS: 'PRS-PAIRS', PAIR: 'PRS-PAIRS', PAIRS: 'PRS-PAIRS',
  PAC: 'PAC-PACKS', PACK: 'PAC-PACKS', PACKS: 'PAC-PACKS',
  CTN: 'CTN-CARTONS', CARTON: 'CTN-CARTONS', CARTONS: 'CTN-CARTONS',
  BTL: 'BTL-BOTTLES', BOTTLE: 'BTL-BOTTLES', BOTTLES: 'BTL-BOTTLES',
  CAN: 'CAN-CANS', CANS: 'CAN-CANS', ROL: 'ROL-ROLLS', ROLL: 'ROL-ROLLS', ROLLS: 'ROL-ROLLS',
  UNT: 'UNT-UNITS', UNIT: 'UNT-UNITS', UNITS: 'UNT-UNITS',
  QTL: 'QTL-QUINTAL', QUINTAL: 'QTL-QUINTAL', TON: 'TON-TONNES', TONNE: 'TON-TONNES', TONNES: 'TON-TONNES',
  OTH: 'OTH-OTHERS', OTHER: 'OTH-OTHERS', OTHERS: 'OTH-OTHERS',
};
const KNOWN_UQC_CODES = new Set(Object.values(UQC_BY_UNIT).map((v) => v.split('-')[0]));

function uqcForUnit(unit: string | undefined): { uqc: string; known: boolean } {
  const raw = String(unit ?? '').trim().toUpperCase();
  if (!raw) return { uqc: 'OTH-OTHERS', known: false };
  if (UQC_BY_UNIT[raw]) return { uqc: UQC_BY_UNIT[raw], known: true };
  // Already in offline-tool form, e.g. "NOS-NUMBERS".
  if (/^[A-Z]{3}-.+/.test(raw) && KNOWN_UQC_CODES.has(raw.split('-')[0])) {
    return { uqc: raw, known: true };
  }
  return { uqc: 'OTH-OTHERS', known: false };
}

function ddmmyyyy(isoDate: string): string {
  const m = String(isoDate ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : String(isoDate ?? '');
}

function rateBuckets(lines: Gstr1PortalLine[]): RateBucket[] {
  const byRate = new Map<number, RateBucket>();
  for (const ln of lines) {
    const rt = round2(Number(ln.gst_rate || 0));
    const b = byRate.get(rt) ?? { rt, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 };
    b.txval = round2(b.txval + Number(ln.taxable_value || 0));
    b.iamt = round2(b.iamt + Number(ln.igst || 0));
    b.camt = round2(b.camt + Number(ln.cgst || 0));
    b.samt = round2(b.samt + Number(ln.sgst || 0));
    b.csamt = round2(b.csamt + Number(ln.cess || 0));
    byRate.set(rt, b);
  }
  return [...byRate.values()].sort((a, b) => a.rt - b.rt);
}

/** itms[] with itm_det, as b2b / b2cl / cdnr carry them. */
function nestedItms(buckets: RateBucket[], interStateOnly: boolean) {
  return buckets.map((b, i) => ({
    num: i + 1,
    itm_det: interStateOnly
      ? { rt: b.rt, txval: b.txval, iamt: b.iamt, csamt: b.csamt }
      : { rt: b.rt, txval: b.txval, iamt: b.iamt, camt: b.camt, samt: b.samt, csamt: b.csamt },
  }));
}

/** Flat itms[], as exp / cdnur carry them. */
function flatItms(buckets: RateBucket[]) {
  return buckets.map((b) => ({ txval: b.txval, rt: b.rt, iamt: b.iamt, csamt: b.csamt }));
}

type SaleBucket = 'b2b' | 'b2cl' | 'b2cs' | 'exp';

export function buildGstr1PortalJson(
  period: string,
  company: Company,
  docs: Gstr1PortalDoc[],
  options?: Gstr1PortalOptions,
): Gstr1PortalResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const periodMatch = String(period ?? '').match(/^(\d{4})-(0[1-9]|1[0-2])$/);
  if (!periodMatch) {
    errors.push(`Period "${period}" galat hai — YYYY-MM format chahiye (jaise 2026-12).`);
  }
  const regType = getCompanyRegistrationType(company);
  if (regType === 'composition') {
    errors.push('Composition dealer GSTR-1 nahi bharta — CMP-08 / GSTR-4 lagta hai. Portal JSON nahi banaya.');
  } else if (regType === 'unregistered') {
    errors.push('Company unregistered hai — GSTR-1 applicable nahi hai. Portal JSON nahi banaya.');
  }
  const gstin = String(company.gstin ?? '').trim().toUpperCase();
  if (!isValidGstin(gstin)) {
    errors.push(`Company GSTIN "${gstin || 'khali'}" valid nahi hai — Settings me sahi 15-character GSTIN dalo, tabhi portal JSON banega.`);
  }
  if (errors.length > 0) return { ok: false, errors, warnings };

  const fp = `${periodMatch![2]}${periodMatch![1]}`;
  const companyState = normalizeStateCode(company.state_code || gstin.slice(0, 2));

  const outward = docs.filter((d) => d.doc_type === 'sale' || d.doc_type === 'credit_note' || d.doc_type === 'debit_note');
  const drafts = outward.filter((d) => d.status === 'draft');
  if (drafts.length > 0) {
    warnings.push(`${drafts.length} draft document (${drafts.map((d) => d.invoice_no).join(', ')}) JSON me nahi gaye — pehle post ya cancel karo.`);
  }
  const issued = outward.filter((d) => d.status !== 'draft');
  const active = issued.filter((d) => d.status !== 'cancelled');
  const isSupplierNote = (d: Gstr1PortalDoc) => d.doc_type !== 'sale' && d.party?.type === 'supplier';
  const sales = active.filter((d) => d.doc_type === 'sale');
  const notes = active.filter((d) => d.doc_type !== 'sale' && !isSupplierNote(d));

  const partyGstin = (d: Gstr1PortalDoc): string => {
    const g = String(d.party?.gstin ?? '').trim().toUpperCase();
    return isValidGstin(g) ? g : '';
  };
  const isSez = (d: Gstr1PortalDoc) => d.party?.gst_treatment === 'sez';
  const isExport = (d: Gstr1PortalDoc) =>
    normalizeStateCode(d.place_of_supply || '') === EXPORT_PLACE_OF_SUPPLY ||
    (d.party?.gst_treatment as string | undefined) === 'export';
  const posOf = (d: Gstr1PortalDoc): string => {
    const pos = normalizeStateCode(d.place_of_supply || '');
    if (pos && isValidPlaceOfSupplyCode(pos)) return pos;
    if (isExport(d)) return EXPORT_PLACE_OF_SUPPLY;
    const partyState = normalizeStateCode(d.party?.state_code || '');
    warnings.push(`${d.invoice_no}: place of supply "${d.place_of_supply || 'khali'}" valid nahi hai — party/company state (${partyState || companyState}) use kiya hai, portal par check kar lena.`);
    return partyState && isValidPlaceOfSupplyCode(partyState) ? partyState : companyState;
  };
  const checkDocNo = (d: Gstr1PortalDoc) => {
    const no = String(d.invoice_no ?? '');
    if (no.length > 16 || !/^[A-Za-z0-9][A-Za-z0-9/-]*$/.test(no)) {
      warnings.push(`${no}: document number portal rule (max 16 character, sirf letter/digit/-//) par khara nahi utarta — portal reject kar sakta hai. Number badla nahi gaya hai.`);
    }
    if (!/^\d{4}-\d{2}-\d{2}/.test(String(d.invoice_date ?? ''))) {
      warnings.push(`${no}: date "${d.invoice_date}" YYYY-MM-DD format me nahi hai — portal reject kar sakta hai.`);
    }
  };

  // ---- Table 8 (nil) accumulation, line level ---------------------------
  const nilBySplyTy = new Map<string, number>();
  let nilLinesSeen = false;
  const addNilLines = (d: Gstr1PortalDoc, lines: Gstr1PortalLine[], sign: 1 | -1) => {
    if (lines.length === 0) return;
    nilLinesSeen = true;
    const pos = posOf(d);
    const inter = pos !== companyState;
    const registered = Boolean(partyGstin(d));
    const splyTy = `${inter ? 'INTR' : 'INTRA'}${registered ? 'B2B' : 'B2C'}`;
    const amt = lines.reduce((s, ln) => s + Number(ln.taxable_value || 0), 0);
    nilBySplyTy.set(splyTy, round2((nilBySplyTy.get(splyTy) ?? 0) + sign * amt));
  };
  /** Split a document's lines into taxable (rt > 0) and nil-rated (rt = 0). */
  const splitLines = (d: Gstr1PortalDoc, keepNilInSection: boolean) => {
    const items = d.items ?? [];
    if (keepNilInSection) return { taxable: items, nil: [] as Gstr1PortalLine[] };
    return {
      taxable: items.filter((ln) => Number(ln.gst_rate || 0) > 0),
      nil: items.filter((ln) => Number(ln.gst_rate || 0) <= 0),
    };
  };

  // ---- Sales: b2b / b2cl / b2cs / exp -----------------------------------
  const b2bByCtin = new Map<string, Array<Record<string, unknown>>>();
  const b2clByPos = new Map<string, Array<Record<string, unknown>>>();
  const expByTyp = new Map<string, Array<Record<string, unknown>>>();
  interface B2csRow { sply_ty: string; pos: string; typ: string; txval: number; rt: number; iamt: number; camt: number; samt: number; csamt: number }
  const b2csByKey = new Map<string, B2csRow>();
  const addB2cs = (pos: string, buckets: RateBucket[], sign: 1 | -1) => {
    for (const b of buckets) {
      const splyTy = pos === companyState ? 'INTRA' : 'INTER';
      const key = `${splyTy}|${pos}|${b.rt}`;
      const row = b2csByKey.get(key) ?? {
        sply_ty: splyTy, pos, typ: 'OE', txval: 0, rt: b.rt, iamt: 0, camt: 0, samt: 0, csamt: 0,
      };
      row.txval = round2(row.txval + sign * b.txval);
      row.iamt = round2(row.iamt + sign * b.iamt);
      row.camt = round2(row.camt + sign * b.camt);
      row.samt = round2(row.samt + sign * b.samt);
      row.csamt = round2(row.csamt + sign * b.csamt);
      b2csByKey.set(key, row);
    }
  };

  const saleBucketByNo = new Map<string, { bucket: SaleBucket; doc: Gstr1PortalDoc }>();
  let exportDocs = 0;

  for (const inv of sales) {
    checkDocNo(inv);
    const pos = posOf(inv);
    const ctin = partyGstin(inv);
    if (!inv.items || inv.items.length === 0) {
      warnings.push(`${inv.invoice_no}: koi line item nahi hai — ye invoice tax tables me nahi gaya (Table 13 me hai). Items dal kar dobara banao.`);
      continue;
    }
    if (isSez(inv) && !ctin) {
      warnings.push(`${inv.invoice_no}: SEZ party ka valid GSTIN nahi hai — ye invoice JSON ke tax tables me nahi gaya. Party GSTIN theek karke dobara banao.`);
      continue;
    }
    if (inv.party?.gst_treatment === 'registered' && !ctin && !isExport(inv)) {
      warnings.push(`${inv.invoice_no}: party registered hai lekin GSTIN valid nahi hai — sale B2C me gayi hai, buyer ko ITC nahi milega.`);
    }

    if (isExport(inv) && !isSez(inv)) {
      // Table 6A exports. SEZ supplies are b2b with inv_typ SEWP/SEWOP (6B).
      exportDocs++;
      const buckets = rateBuckets(inv.items);
      const taxPaid = round2(inv.igst_total) > 0;
      const expTyp = taxPaid ? 'WPAY' : 'WOPAY';
      const list = expByTyp.get(expTyp) ?? [];
      list.push({
        inum: inv.invoice_no,
        idt: ddmmyyyy(inv.invoice_date),
        val: round2(inv.grand_total),
        itms: flatItms(buckets),
      });
      expByTyp.set(expTyp, list);
      saleBucketByNo.set(inv.invoice_no, { bucket: 'exp', doc: inv });
    } else if (ctin) {
      const { taxable, nil } = splitLines(inv, isSez(inv));
      addNilLines(inv, nil, 1);
      if (taxable.length > 0) {
        const invTyp = isSez(inv) ? (round2(inv.igst_total) > 0 ? 'SEWP' : 'SEWOP') : 'R';
        const list = b2bByCtin.get(ctin) ?? [];
        list.push({
          inum: inv.invoice_no,
          idt: ddmmyyyy(inv.invoice_date),
          val: round2(inv.grand_total),
          pos,
          rchrg: 'N',
          inv_typ: invTyp,
          itms: nestedItms(rateBuckets(taxable), false),
        });
        b2bByCtin.set(ctin, list);
      }
      saleBucketByNo.set(inv.invoice_no, { bucket: 'b2b', doc: inv });
    } else if (pos !== companyState && round2(inv.grand_total) > B2CL_THRESHOLD) {
      const { taxable, nil } = splitLines(inv, false);
      addNilLines(inv, nil, 1);
      if (taxable.length > 0) {
        const list = b2clByPos.get(pos) ?? [];
        list.push({
          inum: inv.invoice_no,
          idt: ddmmyyyy(inv.invoice_date),
          val: round2(inv.grand_total),
          itms: nestedItms(rateBuckets(taxable), true),
        });
        b2clByPos.set(pos, list);
      }
      saleBucketByNo.set(inv.invoice_no, { bucket: 'b2cl', doc: inv });
    } else {
      const { taxable, nil } = splitLines(inv, false);
      addNilLines(inv, nil, 1);
      addB2cs(pos, rateBuckets(taxable), 1);
      saleBucketByNo.set(inv.invoice_no, { bucket: 'b2cs', doc: inv });
    }
  }
  if (exportDocs > 0) {
    warnings.push(`${exportDocs} export invoice me shipping bill number/date/port (sbnum/sbdt/sbpcode) nahi hai — VyparCraft ye store nahi karta. Portal par upload ke baad Table 6 me ye details bharni hongi, warna error aa sakta hai.`);
  }

  // ---- Credit / debit notes: cdnr / cdnur / netted in b2cs ---------------
  const cdnrByCtin = new Map<string, Array<Record<string, unknown>>>();
  const cdnur: Array<Record<string, unknown>> = [];

  for (const note of notes) {
    checkDocNo(note);
    const pos = posOf(note);
    const sign: 1 | -1 = note.doc_type === 'debit_note' ? 1 : -1;
    const ntty = note.doc_type === 'debit_note' ? 'D' : 'C';
    if (!note.items || note.items.length === 0) {
      warnings.push(`${note.invoice_no}: koi line item nahi hai — ye note tax tables me nahi gaya (Table 13 me hai).`);
      continue;
    }
    // A note follows its original invoice's table when that invoice is in
    // the data (e.g. a small credit note against a B2C-Large invoice is
    // CDNUR, not netted in B2CS). Otherwise the note's own value decides,
    // matching the summary report.
    const orig = note.orig_invoice_no ? saleBucketByNo.get(note.orig_invoice_no) : undefined;
    const ctin = partyGstin(note) || (orig ? partyGstin(orig.doc) : '');

    if (isSez(note) && !ctin) {
      warnings.push(`${note.invoice_no}: SEZ party ka valid GSTIN nahi hai — ye note JSON ke tax tables me nahi gaya.`);
      continue;
    }

    if (ctin) {
      const { taxable, nil } = splitLines(note, isSez(note));
      addNilLines(note, nil, sign);
      if (taxable.length > 0) {
        const invTyp = isSez(note) ? (round2(note.igst_total) > 0 ? 'SEWP' : 'SEWOP') : 'R';
        const list = cdnrByCtin.get(ctin) ?? [];
        list.push({
          ntty,
          nt_num: note.invoice_no,
          nt_dt: ddmmyyyy(note.invoice_date),
          val: round2(note.grand_total),
          pos,
          rchrg: 'N',
          inv_typ: invTyp,
          itms: nestedItms(rateBuckets(taxable), false),
        });
        cdnrByCtin.set(ctin, list);
      }
    } else if (isExport(note) || orig?.bucket === 'exp') {
      const taxPaid = orig ? round2(orig.doc.igst_total) > 0 : round2(note.igst_total) > 0;
      cdnur.push({
        typ: taxPaid ? 'EXPWP' : 'EXPWOP',
        ntty,
        nt_num: note.invoice_no,
        nt_dt: ddmmyyyy(note.invoice_date),
        val: round2(note.grand_total),
        itms: flatItms(rateBuckets(note.items)),
      });
    } else if (orig?.bucket === 'b2cl' || (pos !== companyState && round2(note.grand_total) > B2CL_THRESHOLD)) {
      const { taxable, nil } = splitLines(note, false);
      addNilLines(note, nil, sign);
      if (taxable.length > 0) {
        cdnur.push({
          typ: 'B2CL',
          ntty,
          nt_num: note.invoice_no,
          nt_dt: ddmmyyyy(note.invoice_date),
          val: round2(note.grand_total),
          pos,
          itms: flatItms(rateBuckets(taxable)),
        });
      }
    } else {
      const { taxable, nil } = splitLines(note, false);
      addNilLines(note, nil, sign);
      addB2cs(pos, rateBuckets(taxable), sign);
    }
  }

  if (nilLinesSeen) {
    warnings.push('Rate-0 (nil/exempt) lines Table 8 me nil_amt me gayi hain — VyparCraft nil-rated, exempt aur non-GST me farak store nahi karta. Agar supply exempt/non-GST hai to portal par Table 8 theek kar lena.');
  }
  const negativeB2cs = [...b2csByKey.values()].filter((r) => r.txval < 0);
  if (negativeB2cs.length > 0) {
    warnings.push(`B2CS ki ${negativeB2cs.length} row credit notes ki wajah se negative hai (POS ${negativeB2cs.map((r) => r.pos).join(', ')}) — portal negative B2CS reject kar sakta hai; aisi surat me CA se pooch kar Table 7 portal par adjust karna.`);
  }

  // ---- Table 11 advances --------------------------------------------------
  const advanceSection = (list: Gstr1PortalAdvance[] | undefined) => {
    const byPos = new Map<string, Map<number, { rt: number; ad_amt: number; csamt: number }>>();
    for (const adv of list ?? []) {
      const pos = normalizeStateCode(adv.pos || '');
      if (!isValidPlaceOfSupplyCode(pos) || !(Number(adv.rt) >= 0) || !(Number(adv.ad_amt) > 0)) {
        warnings.push(`Advance entry (POS "${adv.pos}", rate ${adv.rt}, amount ${adv.ad_amt}) valid nahi hai — Table 11 me nahi gayi.`);
        continue;
      }
      const byRate = byPos.get(pos) ?? new Map();
      const row = byRate.get(Number(adv.rt)) ?? { rt: Number(adv.rt), ad_amt: 0, csamt: 0 };
      row.ad_amt = round2(row.ad_amt + Number(adv.ad_amt));
      row.csamt = round2(row.csamt + Number(adv.csamt || 0));
      byRate.set(Number(adv.rt), row);
      byPos.set(pos, byRate);
    }
    return [...byPos.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([pos, byRate]) => ({
      pos,
      itms: [...byRate.values()].sort((a, b) => a.rt - b.rt),
    }));
  };
  const at = advanceSection(options?.advancesReceived);
  const txpd = advanceSection(options?.advancesAdjusted);
  const unstructuredReceived = round2(Number(options?.advanceReceivedUnstructuredTotal || 0));
  const unstructuredAdjusted = round2(Number(options?.advanceAdjustedUnstructuredTotal || 0));
  if (at.length === 0 && unstructuredReceived > 0) {
    warnings.push(`Is period me ₹${unstructuredReceived.toLocaleString('en-IN')} advance received hai, lekin uska GST rate aur place of supply VyparCraft me store nahi hota — isliye Table 11A (at) JSON me nahi gaya. Agar advance par tax lagta hai (khaas taur par services), to portal par Table 11 manually bharna hoga.`);
  }
  if (txpd.length === 0 && unstructuredAdjusted > 0) {
    warnings.push(`Is period me ₹${unstructuredAdjusted.toLocaleString('en-IN')} advance adjust hua hai, lekin rate/place-of-supply data na hone se Table 11B (txpd) JSON me nahi gaya — portal par manually bharna hoga.`);
  }

  // ---- Table 12 HSN summary (B2B / B2C split) ------------------------------
  interface HsnRow {
    hsn_sc: string; desc: string; uqc: string; qty: number; rt: number;
    txval: number; iamt: number; camt: number; samt: number; csamt: number;
  }
  const hsnBuckets: Record<'hsn_b2b' | 'hsn_b2c', Map<string, HsnRow>> = {
    hsn_b2b: new Map(),
    hsn_b2c: new Map(),
  };
  const unknownUnitItems = new Set<string>();
  const missingHsnItems = new Set<string>();

  const accumulateHsn = (d: Gstr1PortalDoc, sign: 1 | -1) => {
    const bucket = partyGstin(d) ? hsnBuckets.hsn_b2b : hsnBuckets.hsn_b2c;
    for (const ln of d.items ?? []) {
      const hsn = String(ln.hsn_sac ?? '').replace(/\D/g, '');
      if (!hsn) {
        missingHsnItems.add(`${ln.item_name} (${d.invoice_no})`);
        continue;
      }
      const isSac = hsn.startsWith('99');
      const { uqc, known } = isSac ? { uqc: 'NA', known: true } : uqcForUnit(ln.unit);
      if (!known) unknownUnitItems.add(ln.item_name);
      const rt = round2(Number(ln.gst_rate || 0));
      const key = `${hsn}|${uqc}|${rt}`;
      const row = bucket.get(key) ?? {
        hsn_sc: hsn, desc: String(ln.item_name ?? '').slice(0, 100), uqc,
        qty: 0, rt, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0,
      };
      // Services (SAC 99) report qty 0 with uqc NA in Table 12.
      if (!isSac) row.qty = round2(row.qty + sign * Number(ln.qty || 0));
      row.txval = round2(row.txval + sign * Number(ln.taxable_value || 0));
      row.iamt = round2(row.iamt + sign * Number(ln.igst || 0));
      row.camt = round2(row.camt + sign * Number(ln.cgst || 0));
      row.samt = round2(row.samt + sign * Number(ln.sgst || 0));
      row.csamt = round2(row.csamt + sign * Number(ln.cess || 0));
      bucket.set(key, row);
    }
  };
  for (const inv of sales) accumulateHsn(inv, 1);
  for (const note of notes) accumulateHsn(note, note.doc_type === 'debit_note' ? 1 : -1);

  if (missingHsnItems.size > 0) {
    warnings.push(`HSN/SAC khali hai: ${[...missingHsnItems].join(', ')} — ye lines Table 12 me nahi gayi. Item par HSN dal kar dobara banao.`);
  }
  if (unknownUnitItems.size > 0) {
    warnings.push(`In items ka unit GST UQC me map nahi hua, Table 12 me OTH-OTHERS gaya hai: ${[...unknownUnitItems].join(', ')}. Sahi unit (PCS/KGS/LTR/MTR...) item master me dalne se theek hoga.`);
  }

  const hsnRows = (map: Map<string, HsnRow>) =>
    [...map.values()]
      .sort((a, b) => a.hsn_sc.localeCompare(b.hsn_sc) || a.rt - b.rt)
      .map((row, i) => {
        if (row.qty < 0) {
          warnings.push(`HSN ${row.hsn_sc} ki net quantity negative (${row.qty}) hai — portal negative quantity nahi leta, isliye qty 0 bheji hai. Taxable value as-is hai.`);
          row = { ...row, qty: 0 };
        }
        if (row.txval < 0) {
          warnings.push(`HSN ${row.hsn_sc} ka net taxable value negative (₹${row.txval}) hai kyunki credit note sale se zyada hai — portal par check kar lena.`);
        }
        // hsn_sc must be the first key of every Table 12 row.
        return {
          hsn_sc: row.hsn_sc,
          num: i + 1,
          desc: row.desc,
          uqc: row.uqc,
          qty: row.qty,
          rt: row.rt,
          txval: row.txval,
          iamt: row.iamt,
          camt: row.camt,
          samt: row.samt,
          csamt: row.csamt,
        };
      });

  // ---- Table 13 documents issued -------------------------------------------
  // doc_num: 1 invoices for outward supply, 4 debit note, 5 credit note,
  // 6 receipt voucher. One docs row per numbering series.
  const docGroups = new Map<string, { doc_num: number; docs: Array<{ no: string; cancelled: boolean }> }>();
  const addDoc = (docNum: number, no: string, cancelled: boolean) => {
    const prefix = String(no).replace(/\d+$/, '');
    const key = `${docNum}|${prefix}`;
    const group = docGroups.get(key) ?? { doc_num: docNum, docs: [] };
    group.docs.push({ no: String(no), cancelled });
    docGroups.set(key, group);
  };
  for (const d of issued) {
    const docNum = d.doc_type === 'sale' ? 1 : d.doc_type === 'debit_note' ? 4 : 5;
    addDoc(docNum, d.invoice_no, d.status === 'cancelled');
  }
  for (const rv of options?.receiptVouchers ?? []) {
    addDoc(6, rv.voucher_no, rv.status === 'cancelled');
  }

  const docDetByNum = new Map<number, Array<Record<string, unknown>>>();
  const trailingNum = (no: string): number | null => {
    const m = String(no).match(/(\d+)$/);
    return m ? Number(m[1]) : null;
  };
  for (const group of [...docGroups.values()].sort((a, b) => a.doc_num - b.doc_num)) {
    const sorted = [...group.docs].sort((a, b) => {
      const na = trailingNum(a.no);
      const nb = trailingNum(b.no);
      if (na !== null && nb !== null && na !== nb) return na - nb;
      return a.no.localeCompare(b.no);
    });
    const cancelled = sorted.filter((d) => d.cancelled).length;
    const firstNum = trailingNum(sorted[0].no);
    const lastNum = trailingNum(sorted[sorted.length - 1].no);
    if (firstNum !== null && lastNum !== null && lastNum - firstNum + 1 > sorted.length) {
      warnings.push(`Document series ${sorted[0].no} se ${sorted[sorted.length - 1].no} me number gap hai (${sorted.length} document system me hain, range ${lastNum - firstNum + 1} ki hai) — Table 13 me total system wale documents ka hai, portal par series check kar lena.`);
    }
    const list = docDetByNum.get(group.doc_num) ?? [];
    list.push({
      num: list.length + 1,
      from: sorted[0].no,
      to: sorted[sorted.length - 1].no,
      totnum: sorted.length,
      cancel: cancelled,
      net_issue: sorted.length - cancelled,
    });
    docDetByNum.set(group.doc_num, list);
  }

  // ---- Assemble -------------------------------------------------------------
  const json: Record<string, unknown> = {
    gstin,
    fp,
    version: 'GST3.2.4',
    hash: 'hash',
  };
  if (b2bByCtin.size > 0) {
    json.b2b = [...b2bByCtin.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([ctin, inv]) => ({ ctin, inv }));
  }
  if (b2clByPos.size > 0) {
    json.b2cl = [...b2clByPos.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([pos, inv]) => ({ pos, inv }));
  }
  if (expByTyp.size > 0) {
    json.exp = [...expByTyp.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([exp_typ, inv]) => ({ exp_typ, inv }));
  }
  if (b2csByKey.size > 0) {
    // Key order as the offline tool writes b2cs rows.
    json.b2cs = [...b2csByKey.values()]
      .sort((a, b) => a.pos.localeCompare(b.pos) || a.rt - b.rt)
      .map((r) => ({
        sply_ty: r.sply_ty, pos: r.pos, typ: r.typ, txval: r.txval, rt: r.rt,
        iamt: r.iamt, camt: r.camt, samt: r.samt, csamt: r.csamt,
      }));
  }
  const nilRows = [...nilBySplyTy.entries()]
    .filter(([, amt]) => amt !== 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([sply_ty, amt]) => ({ sply_ty, nil_amt: amt, expt_amt: 0, ngsup_amt: 0 }));
  if (nilRows.length > 0) json.nil = { inv: nilRows };
  if (cdnrByCtin.size > 0) {
    json.cdnr = [...cdnrByCtin.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([ctin, nt]) => ({ ctin, nt }));
  }
  if (cdnur.length > 0) json.cdnur = cdnur;
  if (at.length > 0) json.at = at;
  if (txpd.length > 0) json.txpd = txpd;
  json.hsn = {
    hsn_b2b: hsnRows(hsnBuckets.hsn_b2b),
    hsn_b2c: hsnRows(hsnBuckets.hsn_b2c),
  };
  json.doc_issue = {
    doc_det: [...docDetByNum.entries()]
      .sort(([a], [b]) => a - b)
      .map(([doc_num, docs]) => ({ doc_num, docs })),
  };

  return {
    ok: true,
    errors: [],
    warnings,
    filename: `GSTR1_${gstin}_${fp}.json`,
    json,
  };
}
