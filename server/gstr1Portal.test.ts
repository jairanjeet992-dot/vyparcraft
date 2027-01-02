import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { buildGstr1PortalJson, type Gstr1PortalDoc, type Gstr1PortalLine } from './gstr1Portal.ts';
import type { Company, Party } from '../src/types.ts';

// ---------------------------------------------------------------------------
// GSTR-1 portal-upload JSON: one hand-worked month (December 2026) for a
// regular company in Madhya Pradesh (23), closed before the 11 January
// due date. Every expected figure below is computed by hand in comments;
// do not "fix" an expectation to match wrong output.
//
// Sales (taxable / tax / value):
//   INV-001 B2B intra (23)   20,000 / 2,300 / 22,300  (10,000 @18% + 10,000 @5%)
//   INV-002 B2B inter (27)   10,000 / 1,800 / 11,800  (@18% IGST)
//   INV-003 B2C-Large (27)  1,20,000 / 21,600 / 1,41,600 (@18%, value > ₹1 lakh)
//   INV-004 B2C-Small intra   5,000 / 250 / 5,250     (@5%)
//   INV-005 B2C-Small inter  10,000 / 1,800 / 11,800  (@18%, value <= ₹1 lakh)
//   INV-006 Export WOPAY     50,000 / 0 / 50,000      (SAC 9983, LUT)
//   INV-007 Export WPAY    1,00,000 / 18,000 / 1,18,000 (@18% IGST)
//   INV-008 SEZ WOPAY        20,000 / 0 / 20,000      (b2b inv_typ SEWOP)
//   INV-009 Nil B2C intra     1,000 / 0 / 1,000       (Table 8 INTRAB2C)
//   INV-010 Nil B2B inter     2,000 / 0 / 2,000       (Table 8 INTRB2B)
//   INV-011 cancelled sale (Table 13 only)
//   Gross sales taxable 3,38,000, tax 45,750
// Notes:
//   CN-001  B2B intra credit   1,000 / 180   (CDNR, against INV-001)
//   DN-001  B2B inter debit    2,000 / 360   (CDNR, against INV-002)
//   CN-002  B2CL credit       10,000 / 1,800 (CDNUR B2CL, against INV-003;
//                                             note itself is <= ₹1 lakh)
//   CN-003  B2CS intra credit  1,000 / 50    (netted in B2CS @5%)
//   CN-004  Export credit     10,000 / 1,800 (CDNUR EXPWP, against INV-007)
//   Net outward taxable = 3,38,000 - 1,000 + 2,000 - 10,000 - 1,000 - 10,000
//                       = 3,18,000
//   Net tax = 45,750 - 180 + 360 - 1,800 - 50 - 1,800 = 42,280
// Advance (structured, rate/POS known): received 11,800 @18% POS 23,
// adjusted 5,900 @18% POS 27. Receipt vouchers RV-001, RV-002.
// ---------------------------------------------------------------------------

const company = {
  id: 1, name: 'Sharma Traders', gstin: '23AAKCS1234F1ZQ', state_code: '23',
  state_name: 'Madhya Pradesh', tax_regime: 'regular', registration_type: 'regular',
  address: 'Indore 452001', fy_start: '2026-04-01',
} as Company;

const party = (p: Partial<Party>): Party => ({
  id: 1, company_id: 1, name: 'Party', type: 'customer', gstin: '',
  gst_treatment: 'unregistered', state_code: '23', state_name: 'Madhya Pradesh',
  phone: '', email: '', address: '', opening_balance: 0, created_at: '', ...p,
} as Party);

const b2bIntra = party({ id: 11, name: 'Indore Retail', gstin: '23AAECR5678P1ZO', gst_treatment: 'registered', state_code: '23' });
const b2bInter = party({ id: 12, name: 'Mumbai Distributors', gstin: '27AAKCS1234F1ZI', gst_treatment: 'registered', state_code: '27', state_name: 'Maharashtra' });
const sezParty = party({ id: 13, name: 'SEZ Unit', gstin: '23AAJCS9999Q1Z0', gst_treatment: 'sez', state_code: '23' });
const walkIn = party({ id: 14, name: 'Walk-in', state_code: '23' });
const mhWalkIn = party({ id: 15, name: 'MH Walk-in', state_code: '27', state_name: 'Maharashtra' });
const exportParty = party({ id: 16, name: 'Foreign Buyer', state_code: '96', state_name: 'Other Country' });

let lineId = 0;
const line = (l: Partial<Gstr1PortalLine>): Gstr1PortalLine => ({
  id: ++lineId, invoice_id: 0, item_id: 1, item_name: 'Item', hsn_sac: '8471',
  qty: 1, rate: 0, discount_pct: 0, taxable_value: 0, gst_rate: 18, cess_rate: 0,
  cgst: 0, sgst: 0, igst: 0, cess: 0, line_total: 0, unit: 'PCS', ...l,
} as Gstr1PortalLine);

let docId = 0;
const doc = (d: Partial<Gstr1PortalDoc>): Gstr1PortalDoc => ({
  id: ++docId, company_id: 1, invoice_no: 'INV-000', doc_type: 'sale',
  invoice_date: '2026-12-02', party_id: 14, place_of_supply: '23', is_interstate: 0,
  subtotal: 0, cgst_total: 0, sgst_total: 0, igst_total: 0, cess_total: 0,
  round_off: 0, grand_total: 0, status: 'posted', irn: null, ack_no: null,
  eway_bill_no: null, notes: '', created_at: '', items: [], ...d,
} as Gstr1PortalDoc);

function decemberDocs(): Gstr1PortalDoc[] {
  lineId = 0;
  docId = 0;
  return [
    doc({
      invoice_no: 'INV-001', invoice_date: '2026-12-02', party_id: 11, party: b2bIntra, place_of_supply: '23',
      subtotal: 20000, cgst_total: 1150, sgst_total: 1150, grand_total: 22300,
      items: [
        line({ item_name: 'Scanner', hsn_sac: '8471', qty: 10, rate: 1000, taxable_value: 10000, gst_rate: 18, cgst: 900, sgst: 900, line_total: 11800 }),
        line({ item_name: 'T-Shirt', hsn_sac: '6109', qty: 20, rate: 500, taxable_value: 10000, gst_rate: 5, cgst: 250, sgst: 250, line_total: 10500 }),
      ],
    }),
    doc({
      invoice_no: 'INV-002', invoice_date: '2026-12-03', party_id: 12, party: b2bInter, place_of_supply: '27', is_interstate: 1,
      subtotal: 10000, igst_total: 1800, grand_total: 11800,
      items: [line({ item_name: 'Scanner', hsn_sac: '8471', qty: 5, rate: 2000, taxable_value: 10000, gst_rate: 18, igst: 1800, line_total: 11800 })],
    }),
    doc({
      invoice_no: 'INV-003', invoice_date: '2026-12-04', party_id: 15, party: mhWalkIn, place_of_supply: '27', is_interstate: 1,
      subtotal: 120000, igst_total: 21600, grand_total: 141600,
      items: [line({ item_name: 'Phone', hsn_sac: '8517', qty: 2, rate: 60000, taxable_value: 120000, gst_rate: 18, igst: 21600, line_total: 141600 })],
    }),
    doc({
      invoice_no: 'INV-004', invoice_date: '2026-12-05', party_id: 14, party: walkIn, place_of_supply: '23',
      subtotal: 5000, cgst_total: 125, sgst_total: 125, grand_total: 5250,
      items: [line({ item_name: 'T-Shirt', hsn_sac: '6109', qty: 10, rate: 500, taxable_value: 5000, gst_rate: 5, cgst: 125, sgst: 125, line_total: 5250 })],
    }),
    doc({
      invoice_no: 'INV-005', invoice_date: '2026-12-06', party_id: 15, party: mhWalkIn, place_of_supply: '27', is_interstate: 1,
      subtotal: 10000, igst_total: 1800, grand_total: 11800,
      items: [line({ item_name: 'Scanner', hsn_sac: '8471', qty: 5, rate: 2000, taxable_value: 10000, gst_rate: 18, igst: 1800, line_total: 11800 })],
    }),
    doc({
      invoice_no: 'INV-006', invoice_date: '2026-12-07', party_id: 16, party: exportParty, place_of_supply: '96', is_interstate: 1,
      subtotal: 50000, grand_total: 50000,
      items: [line({ item_name: 'Consulting', hsn_sac: '9983', qty: 1, rate: 50000, taxable_value: 50000, gst_rate: 0, line_total: 50000, unit: '' })],
    }),
    doc({
      invoice_no: 'INV-007', invoice_date: '2026-12-08', party_id: 16, party: exportParty, place_of_supply: '96', is_interstate: 1,
      subtotal: 100000, igst_total: 18000, grand_total: 118000,
      items: [line({ item_name: 'T-Shirt', hsn_sac: '6109', qty: 100, rate: 1000, taxable_value: 100000, gst_rate: 18, igst: 18000, line_total: 118000 })],
    }),
    doc({
      invoice_no: 'INV-008', invoice_date: '2026-12-09', party_id: 13, party: sezParty, place_of_supply: '23', is_interstate: 1,
      subtotal: 20000, grand_total: 20000,
      items: [line({ item_name: 'Scanner', hsn_sac: '8471', qty: 1, rate: 20000, taxable_value: 20000, gst_rate: 0, line_total: 20000 })],
    }),
    doc({
      invoice_no: 'INV-009', invoice_date: '2026-12-10', party_id: 14, party: walkIn, place_of_supply: '23',
      subtotal: 1000, grand_total: 1000,
      items: [line({ item_name: 'Milk', hsn_sac: '0401', qty: 10, rate: 100, taxable_value: 1000, gst_rate: 0, line_total: 1000, unit: 'LTR' })],
    }),
    doc({
      invoice_no: 'INV-010', invoice_date: '2026-12-11', party_id: 12, party: b2bInter, place_of_supply: '27', is_interstate: 1,
      subtotal: 2000, grand_total: 2000,
      items: [line({ item_name: 'Milk', hsn_sac: '0401', qty: 20, rate: 100, taxable_value: 2000, gst_rate: 0, line_total: 2000, unit: 'LTR' })],
    }),
    doc({
      invoice_no: 'INV-011', invoice_date: '2026-12-12', party_id: 14, party: walkIn, place_of_supply: '23',
      subtotal: 3000, cgst_total: 270, sgst_total: 270, grand_total: 3540, status: 'cancelled',
      items: [line({ item_name: 'Scanner', hsn_sac: '8471', qty: 3, rate: 1000, taxable_value: 3000, gst_rate: 18, cgst: 270, sgst: 270, line_total: 3540 })],
    }),
    doc({
      invoice_no: 'CN-001', doc_type: 'credit_note', invoice_date: '2026-12-15', party_id: 11, party: b2bIntra,
      place_of_supply: '23', orig_invoice_no: 'INV-001', orig_invoice_date: '2026-12-02',
      subtotal: 1000, cgst_total: 90, sgst_total: 90, grand_total: 1180,
      items: [line({ item_name: 'Scanner', hsn_sac: '8471', qty: 1, rate: 1000, taxable_value: 1000, gst_rate: 18, cgst: 90, sgst: 90, line_total: 1180 })],
    }),
    doc({
      invoice_no: 'DN-001', doc_type: 'debit_note', invoice_date: '2026-12-16', party_id: 12, party: b2bInter,
      place_of_supply: '27', is_interstate: 1, orig_invoice_no: 'INV-002', orig_invoice_date: '2026-12-03',
      subtotal: 2000, igst_total: 360, grand_total: 2360,
      items: [line({ item_name: 'Scanner', hsn_sac: '8471', qty: 1, rate: 2000, taxable_value: 2000, gst_rate: 18, igst: 360, line_total: 2360 })],
    }),
    doc({
      invoice_no: 'CN-002', doc_type: 'credit_note', invoice_date: '2026-12-17', party_id: 15, party: mhWalkIn,
      place_of_supply: '27', is_interstate: 1, orig_invoice_no: 'INV-003', orig_invoice_date: '2026-12-04',
      subtotal: 10000, igst_total: 1800, grand_total: 11800,
      items: [line({ item_name: 'Phone', hsn_sac: '8517', qty: 1, rate: 10000, taxable_value: 10000, gst_rate: 18, igst: 1800, line_total: 11800 })],
    }),
    doc({
      invoice_no: 'CN-003', doc_type: 'credit_note', invoice_date: '2026-12-18', party_id: 14, party: walkIn,
      place_of_supply: '23', orig_invoice_no: 'INV-004', orig_invoice_date: '2026-12-05',
      subtotal: 1000, cgst_total: 25, sgst_total: 25, grand_total: 1050,
      items: [line({ item_name: 'T-Shirt', hsn_sac: '6109', qty: 2, rate: 500, taxable_value: 1000, gst_rate: 5, cgst: 25, sgst: 25, line_total: 1050 })],
    }),
    doc({
      invoice_no: 'CN-004', doc_type: 'credit_note', invoice_date: '2026-12-19', party_id: 16, party: exportParty,
      place_of_supply: '96', is_interstate: 1, orig_invoice_no: 'INV-007', orig_invoice_date: '2026-12-08',
      subtotal: 10000, igst_total: 1800, grand_total: 11800,
      items: [line({ item_name: 'T-Shirt', hsn_sac: '6109', qty: 10, rate: 1000, taxable_value: 10000, gst_rate: 18, igst: 1800, line_total: 11800 })],
    }),
  ];
}

describe('GSTR-1 portal JSON builder — December 2026 accountant month', () => {
  const result = buildGstr1PortalJson('2026-12', company, decemberDocs(), {
    advancesReceived: [{ pos: '23', rt: 18, ad_amt: 11800 }],
    advancesAdjusted: [{ pos: '27', rt: 18, ad_amt: 5900 }],
    receiptVouchers: [{ voucher_no: 'RV-001' }, { voucher_no: 'RV-002' }],
  });
  const json = result.json as any;

  it('builds with header gstin/fp/version/hash and no invented gt/cur_gt', () => {
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.equal(json.gstin, '23AAKCS1234F1ZQ');
    assert.equal(json.fp, '122026');
    assert.equal(json.version, 'GST3.2.4');
    assert.equal(json.hash, 'hash');
    assert.equal('gt' in json, false);
    assert.equal('cur_gt' in json, false);
    assert.equal(result.filename, 'GSTR1_23AAKCS1234F1ZQ_122026.json');
  });

  it('b2b: intra + inter grouped by ctin, rate-wise itm_det, SEZ as SEWOP', () => {
    assert.equal(json.b2b.length, 3);
    const intra = json.b2b.find((g: any) => g.ctin === '23AAECR5678P1ZO');
    assert.equal(intra.inv.length, 1);
    assert.deepEqual(
      { inum: intra.inv[0].inum, idt: intra.inv[0].idt, val: intra.inv[0].val, pos: intra.inv[0].pos, rchrg: intra.inv[0].rchrg, inv_typ: intra.inv[0].inv_typ },
      { inum: 'INV-001', idt: '02-12-2026', val: 22300, pos: '23', rchrg: 'N', inv_typ: 'R' },
    );
    assert.deepEqual(intra.inv[0].itms, [
      { num: 1, itm_det: { rt: 5, txval: 10000, iamt: 0, camt: 250, samt: 250, csamt: 0 } },
      { num: 2, itm_det: { rt: 18, txval: 10000, iamt: 0, camt: 900, samt: 900, csamt: 0 } },
    ]);
    const inter = json.b2b.find((g: any) => g.ctin === '27AAKCS1234F1ZI');
    // INV-010 is nil-rated: Table 8 only, not a b2b invoice.
    assert.deepEqual(inter.inv.map((i: any) => i.inum), ['INV-002']);
    assert.deepEqual(inter.inv[0].itms, [
      { num: 1, itm_det: { rt: 18, txval: 10000, iamt: 1800, camt: 0, samt: 0, csamt: 0 } },
    ]);
    const sez = json.b2b.find((g: any) => g.ctin === '23AAJCS9999Q1Z0');
    assert.equal(sez.inv[0].inv_typ, 'SEWOP');
    assert.equal(sez.inv[0].val, 20000);
  });

  it('b2cl: only the >₹1 lakh inter-state B2C invoice, grouped by pos', () => {
    assert.equal(json.b2cl.length, 1);
    assert.equal(json.b2cl[0].pos, '27');
    assert.equal(json.b2cl[0].inv[0].inum, 'INV-003');
    assert.equal(json.b2cl[0].inv[0].val, 141600);
    assert.deepEqual(json.b2cl[0].inv[0].itms, [
      { num: 1, itm_det: { rt: 18, txval: 120000, iamt: 21600, csamt: 0 } },
    ]);
  });

  it('b2cs: consolidated by pos/rate, B2CS credit note netted', () => {
    assert.deepEqual(json.b2cs, [
      { sply_ty: 'INTRA', pos: '23', typ: 'OE', txval: 4000, rt: 5, iamt: 0, camt: 100, samt: 100, csamt: 0 },
      { sply_ty: 'INTER', pos: '27', typ: 'OE', txval: 10000, rt: 18, iamt: 1800, camt: 0, samt: 0, csamt: 0 },
    ]);
  });

  it('exp: WPAY and WOPAY with flat itms, shipping-bill warning raised', () => {
    const wpay = json.exp.find((g: any) => g.exp_typ === 'WPAY');
    const wopay = json.exp.find((g: any) => g.exp_typ === 'WOPAY');
    assert.deepEqual(wpay.inv[0].itms, [{ txval: 100000, rt: 18, iamt: 18000, csamt: 0 }]);
    assert.deepEqual(wopay.inv[0].itms, [{ txval: 50000, rt: 0, iamt: 0, csamt: 0 }]);
    assert.equal('sbnum' in wpay.inv[0], false);
    assert.ok(result.warnings.some((w) => w.includes('shipping bill')), JSON.stringify(result.warnings));
  });

  it('nil: Table 8 split by supply type, with nil/exempt warning', () => {
    assert.deepEqual(json.nil.inv, [
      { sply_ty: 'INTRAB2C', nil_amt: 1000, expt_amt: 0, ngsup_amt: 0 },
      { sply_ty: 'INTRB2B', nil_amt: 2000, expt_amt: 0, ngsup_amt: 0 },
    ]);
    assert.ok(result.warnings.some((w) => w.includes('Table 8')));
  });

  it('cdnr: credit and debit notes to registered parties', () => {
    assert.equal(json.cdnr.length, 2);
    const intra = json.cdnr.find((g: any) => g.ctin === '23AAECR5678P1ZO');
    assert.equal(intra.nt[0].ntty, 'C');
    assert.equal(intra.nt[0].nt_num, 'CN-001');
    assert.equal(intra.nt[0].nt_dt, '15-12-2026');
    assert.equal(intra.nt[0].val, 1180);
    assert.deepEqual(intra.nt[0].itms, [
      { num: 1, itm_det: { rt: 18, txval: 1000, iamt: 0, camt: 90, samt: 90, csamt: 0 } },
    ]);
    const inter = json.cdnr.find((g: any) => g.ctin === '27AAKCS1234F1ZI');
    assert.equal(inter.nt[0].ntty, 'D');
    assert.equal(inter.nt[0].nt_num, 'DN-001');
    assert.equal(inter.nt[0].itms[0].itm_det.iamt, 360);
  });

  it('cdnur: B2CL note follows its original invoice; export note is EXPWP', () => {
    assert.equal(json.cdnur.length, 2);
    const b2cl = json.cdnur.find((n: any) => n.typ === 'B2CL');
    assert.equal(b2cl.nt_num, 'CN-002');
    assert.equal(b2cl.pos, '27');
    assert.deepEqual(b2cl.itms, [{ txval: 10000, rt: 18, iamt: 1800, csamt: 0 }]);
    const exp = json.cdnur.find((n: any) => n.typ === 'EXPWP');
    assert.equal(exp.nt_num, 'CN-004');
    assert.equal('pos' in exp, false);
  });

  it('at/txpd: structured advances grouped by pos and rate', () => {
    assert.deepEqual(json.at, [{ pos: '23', itms: [{ rt: 18, ad_amt: 11800, csamt: 0 }] }]);
    assert.deepEqual(json.txpd, [{ pos: '27', itms: [{ rt: 18, ad_amt: 5900, csamt: 0 }] }]);
  });

  it('hsn: B2B/B2C split, net of notes, hsn_sc first key, SAC qty 0 uqc NA', () => {
    const b2b8471 = json.hsn.hsn_b2b.find((r: any) => r.hsn_sc === '8471' && r.rt === 18);
    // qty 10 + 5 - 1 (CN) + 1 (DN) = 15; txval 10000+10000-1000+2000 = 21000
    assert.deepEqual(
      { qty: b2b8471.qty, txval: b2b8471.txval, camt: b2b8471.camt, samt: b2b8471.samt, iamt: b2b8471.iamt, uqc: b2b8471.uqc },
      { qty: 15, txval: 21000, camt: 810, samt: 810, iamt: 2160, uqc: 'PCS-PIECES' },
    );
    assert.equal(Object.keys(b2b8471)[0], 'hsn_sc');
    const sac = json.hsn.hsn_b2c.find((r: any) => r.hsn_sc === '9983');
    assert.equal(sac.uqc, 'NA');
    assert.equal(sac.qty, 0);
    assert.equal(sac.txval, 50000);
    const b2c6109at5 = json.hsn.hsn_b2c.find((r: any) => r.hsn_sc === '6109' && r.rt === 5);
    assert.equal(b2c6109at5.qty, 8); // 10 sold - 2 returned
    assert.equal(b2c6109at5.txval, 4000);
    const b2c8517 = json.hsn.hsn_b2c.find((r: any) => r.hsn_sc === '8517');
    assert.equal(b2c8517.txval, 110000); // 120000 - 10000 credit note
    assert.equal(b2c8517.iamt, 19800);
    // Cancelled INV-011 must not appear in HSN.
    const b2c8471 = json.hsn.hsn_b2c.find((r: any) => r.hsn_sc === '8471');
    assert.equal(b2c8471.txval, 10000);
  });

  it('doc_issue: series ranges, cancelled counted, receipt vouchers included', () => {
    const byNum = new Map(json.doc_issue.doc_det.map((d: any) => [d.doc_num, d.docs]));
    assert.deepEqual(byNum.get(1), [
      { num: 1, from: 'INV-001', to: 'INV-011', totnum: 11, cancel: 1, net_issue: 10 },
    ]);
    assert.deepEqual(byNum.get(4), [
      { num: 1, from: 'DN-001', to: 'DN-001', totnum: 1, cancel: 0, net_issue: 1 },
    ]);
    assert.deepEqual(byNum.get(5), [
      { num: 1, from: 'CN-001', to: 'CN-004', totnum: 4, cancel: 0, net_issue: 4 },
    ]);
    assert.deepEqual(byNum.get(6), [
      { num: 1, from: 'RV-001', to: 'RV-002', totnum: 2, cancel: 0, net_issue: 2 },
    ]);
  });

  it('reconciles to hand totals: net taxable 3,18,000 and net tax 42,280', () => {
    const sumItms = (groups: any[], key: string) =>
      (groups ?? []).reduce((s, g) => s + g[key].reduce((t: number, inv: any) =>
        t + inv.itms.reduce((u: number, it: any) => u + (it.itm_det?.txval ?? it.txval), 0), 0), 0);
    const sumItmTax = (groups: any[], key: string) =>
      (groups ?? []).reduce((s, g) => s + g[key].reduce((t: number, inv: any) =>
        t + inv.itms.reduce((u: number, it: any) => {
          const d = it.itm_det ?? it;
          return u + (d.iamt ?? 0) + (d.camt ?? 0) + (d.samt ?? 0) + (d.csamt ?? 0);
        }, 0), 0), 0);
    const cdnrCredit = json.cdnr.reduce((s: number, g: any) =>
      s + g.nt.filter((n: any) => n.ntty === 'C').reduce((t: number, n: any) =>
        t + n.itms.reduce((u: number, it: any) => u + it.itm_det.txval, 0), 0), 0);
    const cdnrDebit = json.cdnr.reduce((s: number, g: any) =>
      s + g.nt.filter((n: any) => n.ntty === 'D').reduce((t: number, n: any) =>
        t + n.itms.reduce((u: number, it: any) => u + it.itm_det.txval, 0), 0), 0);
    const cdnurTx = json.cdnur.reduce((s: number, n: any) =>
      s + n.itms.reduce((t: number, it: any) => t + it.txval, 0), 0);
    const nilTx = json.nil.inv.reduce((s: number, r: any) => s + r.nil_amt, 0);
    const b2csTx = json.b2cs.reduce((s: number, r: any) => s + r.txval, 0);
    const netTaxable =
      sumItms(json.b2b, 'inv') + sumItms(json.b2cl, 'inv') + sumItms(json.exp, 'inv') +
      b2csTx + nilTx - cdnrCredit + cdnrDebit - cdnurTx;
    assert.equal(netTaxable, 318000);

    const cdnrCreditTax = json.cdnr.reduce((s: number, g: any) =>
      s + g.nt.filter((n: any) => n.ntty === 'C').reduce((t: number, n: any) =>
        t + n.itms.reduce((u: number, it: any) => u + it.itm_det.iamt + it.itm_det.camt + it.itm_det.samt + it.itm_det.csamt, 0), 0), 0);
    const cdnrDebitTax = json.cdnr.reduce((s: number, g: any) =>
      s + g.nt.filter((n: any) => n.ntty === 'D').reduce((t: number, n: any) =>
        t + n.itms.reduce((u: number, it: any) => u + it.itm_det.iamt + it.itm_det.camt + it.itm_det.samt + it.itm_det.csamt, 0), 0), 0);
    const cdnurTax = json.cdnur.reduce((s: number, n: any) =>
      s + n.itms.reduce((t: number, it: any) => t + it.iamt + it.csamt, 0), 0);
    const b2csTax = json.b2cs.reduce((s: number, r: any) => s + r.iamt + r.camt + r.samt + r.csamt, 0);
    const netTax =
      sumItmTax(json.b2b, 'inv') + sumItmTax(json.b2cl, 'inv') + sumItmTax(json.exp, 'inv') +
      b2csTax - cdnrCreditTax + cdnrDebitTax - cdnurTax;
    assert.equal(netTax, 42280);
  });
});

describe('GSTR-1 portal JSON builder — guards and honest omissions', () => {
  it('refuses composition, unregistered, bad GSTIN and bad period', () => {
    const comp = buildGstr1PortalJson('2026-12', { ...company, registration_type: 'composition', tax_regime: 'composition' } as Company, []);
    assert.equal(comp.ok, false);
    assert.ok(comp.errors[0].includes('Composition'));
    const unreg = buildGstr1PortalJson('2026-12', { ...company, registration_type: 'unregistered', gstin: '' } as Company, []);
    assert.equal(unreg.ok, false);
    const badGstin = buildGstr1PortalJson('2026-12', { ...company, gstin: '23AAKCS1234F1Z9' } as Company, []);
    assert.equal(badGstin.ok, false);
    const badPeriod = buildGstr1PortalJson('Dec-2026', company, []);
    assert.equal(badPeriod.ok, false);
  });

  it('empty month still carries hsn and doc_issue, omits conditional sections', () => {
    const res = buildGstr1PortalJson('2026-12', company, []);
    assert.equal(res.ok, true);
    const json = res.json as any;
    assert.deepEqual(json.hsn, { hsn_b2b: [], hsn_b2c: [] });
    assert.deepEqual(json.doc_issue, { doc_det: [] });
    assert.equal('b2b' in json, false);
    assert.equal('b2cs' in json, false);
  });

  it('unstructured advance total warns and emits no at/txpd (no invented rate)', () => {
    const res = buildGstr1PortalJson('2026-12', company, [], {
      advanceReceivedUnstructuredTotal: 50000,
      advanceAdjustedUnstructuredTotal: 20000,
    });
    const json = res.json as any;
    assert.equal('at' in json, false);
    assert.equal('txpd' in json, false);
    assert.ok(res.warnings.some((w) => w.includes('Table 11A')));
    assert.ok(res.warnings.some((w) => w.includes('Table 11B')));
  });

  it('invoice value exactly ₹1 lakh inter-state B2C stays in B2CS, not B2CL', () => {
    // 92,592.59 @8% = 7,407.41 IGST, value exactly 1,00,000 (not above).
    const res = buildGstr1PortalJson('2026-12', company, [
      doc({
        invoice_no: 'INV-100', party_id: 15, party: mhWalkIn, place_of_supply: '27', is_interstate: 1,
        subtotal: 92592.59, igst_total: 7407.41, grand_total: 100000,
        items: [line({ taxable_value: 92592.59, gst_rate: 8, igst: 7407.41, line_total: 100000 })],
      }),
    ]);
    const json = res.json as any;
    assert.equal('b2cl' in json, false);
    assert.equal(json.b2cs[0].txval, 92592.59);
    assert.equal(json.b2cs[0].sply_ty, 'INTER');
  });

  it('large unregistered credit note without original reference goes to CDNUR', () => {
    const res = buildGstr1PortalJson('2026-12', company, [
      doc({
        invoice_no: 'CN-100', doc_type: 'credit_note', party_id: 15, party: mhWalkIn,
        place_of_supply: '27', is_interstate: 1,
        subtotal: 120000, igst_total: 21600, grand_total: 141600,
        items: [line({ hsn_sac: '8517', qty: 2, taxable_value: 120000, gst_rate: 18, igst: 21600, line_total: 141600 })],
      }),
    ]);
    const json = res.json as any;
    assert.equal(json.cdnur[0].typ, 'B2CL');
    assert.equal(json.cdnur[0].pos, '27');
  });

  it('SEZ supply with IGST paid is inv_typ SEWP', () => {
    const res = buildGstr1PortalJson('2026-12', company, [
      doc({
        invoice_no: 'INV-200', party_id: 13, party: sezParty, place_of_supply: '23', is_interstate: 1,
        subtotal: 10000, igst_total: 1800, grand_total: 11800,
        items: [line({ taxable_value: 10000, gst_rate: 18, igst: 1800, line_total: 11800 })],
      }),
    ]);
    const json = res.json as any;
    assert.equal(json.b2b[0].inv[0].inv_typ, 'SEWP');
  });

  it('drafts and supplier notes stay out of tax tables; long invoice no warns, not truncated', () => {
    const supplier = party({ id: 21, name: 'Supplier', type: 'supplier', gstin: '23AAECR5678P1ZO', gst_treatment: 'registered' });
    const res = buildGstr1PortalJson('2026-12', company, [
      doc({
        invoice_no: 'INV-2026-DECEMBER-0001', party_id: 14, party: walkIn, place_of_supply: '23',
        subtotal: 1000, cgst_total: 90, sgst_total: 90, grand_total: 1180,
        items: [line({ taxable_value: 1000, gst_rate: 18, cgst: 90, sgst: 90, line_total: 1180 })],
      }),
      doc({
        invoice_no: 'INV-DRAFT', party_id: 14, party: walkIn, place_of_supply: '23', status: 'draft',
        subtotal: 5000, cgst_total: 450, sgst_total: 450, grand_total: 5900,
        items: [line({ taxable_value: 5000, gst_rate: 18, cgst: 450, sgst: 450, line_total: 5900 })],
      }),
      doc({
        invoice_no: 'CN-SUP-1', doc_type: 'credit_note', party_id: 21, party: supplier, place_of_supply: '23',
        subtotal: 2000, cgst_total: 180, sgst_total: 180, grand_total: 2360,
        items: [line({ taxable_value: 2000, gst_rate: 18, cgst: 180, sgst: 180, line_total: 2360 })],
      }),
    ]);
    const json = res.json as any;
    assert.equal(json.b2cs.length, 1);
    assert.equal(json.b2cs[0].txval, 1000); // draft 5,000 excluded
    assert.equal('cdnr' in json, false); // supplier note is inward, not CDNR
    assert.ok(res.warnings.some((w) => w.includes('INV-2026-DECEMBER-0001') && w.includes('16')));
    assert.ok(res.warnings.some((w) => w.includes('draft')));
    const docNums = json.doc_issue.doc_det.map((d: any) => d.doc_num);
    assert.deepEqual(docNums, [1, 5]); // draft excluded from Table 13 too
  });

  it('missing HSN and unknown unit warn instead of inventing values', () => {
    const res = buildGstr1PortalJson('2026-12', company, [
      doc({
        invoice_no: 'INV-300', party_id: 14, party: walkIn, place_of_supply: '23',
        subtotal: 2000, cgst_total: 180, sgst_total: 180, grand_total: 2360,
        items: [
          line({ item_name: 'No HSN Item', hsn_sac: '', taxable_value: 1000, gst_rate: 18, cgst: 90, sgst: 90, line_total: 1180 }),
          line({ item_name: 'Odd Unit Item', hsn_sac: '8471', taxable_value: 1000, gst_rate: 18, cgst: 90, sgst: 90, line_total: 1180, unit: 'CRATE' }),
        ],
      }),
    ]);
    const json = res.json as any;
    assert.equal(json.hsn.hsn_b2c.length, 1);
    assert.equal(json.hsn.hsn_b2c[0].uqc, 'OTH-OTHERS');
    assert.ok(res.warnings.some((w) => w.includes('HSN/SAC khali')));
    assert.ok(res.warnings.some((w) => w.includes('OTH-OTHERS')));
    // Tax tables still carry the full invoice; only Table 12 lost the line.
    assert.equal(json.b2cs[0].txval, 2000);
  });
});

// ---------------------------------------------------------------------------
// Route test: real HTTP server on a throwaway DB, entries posted through
// the same APIs the UI uses, then the portal JSON downloaded.
// ---------------------------------------------------------------------------

const tmpDb = path.join(os.tmpdir(), `vyparcraft-gstr1-portal-${Date.now()}.db`);
process.env.VYPARCRAFT_DB_PATH = tmpDb;

describe('GET /api/gst-returns/gstr1-portal-json', () => {
  let server: Server;
  let baseUrl = '';

  const api = async (p: string, method = 'GET', body?: unknown) => {
    const res = await fetch(baseUrl + p, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: (await res.json().catch(() => ({}))) as any };
  };

  before(async () => {
    const { startServer } = await import('./index.ts');
    server = startServer(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.unlinkSync(tmpDb + suffix); } catch { /* already gone */ }
    }
  });

  it('downloads portal JSON for entries posted through the API, advance warned', async () => {
    const comp = await api('/api/companies', 'POST', {
      name: 'Sharma Traders', gstin: '23AAKCS1234F1ZQ', state_code: '23',
      state_name: 'Madhya Pradesh', fy_start: '2026-04-01', address: 'Indore 452001',
    });
    assert.equal(comp.status, 201, JSON.stringify(comp.data));
    const companyId = comp.data.id;

    const buyer = await api('/api/parties', 'POST', {
      company_id: companyId, name: 'Indore Retail', type: 'customer',
      gstin: '23AAECR5678P1ZO', gst_treatment: 'registered', state_code: '23',
    });
    assert.equal(buyer.status, 201, JSON.stringify(buyer.data));

    const item = await api('/api/items', 'POST', {
      company_id: companyId, name: 'Scanner', hsn_sac: '8471', unit: 'PCS',
      sale_price: 1000, purchase_price: 700, gst_rate: 18, stock_qty: 50,
    });
    assert.equal(item.status, 201, JSON.stringify(item.data));

    const inv = await api('/api/invoices', 'POST', {
      company_id: companyId, invoice_no: 'INV-001', doc_type: 'sale',
      invoice_date: '2026-12-02', party_id: buyer.data.id, place_of_supply: '23',
      items: [{
        item_id: item.data.id, item_name: 'Scanner', hsn_sac: '8471',
        qty: 10, rate: 1000, discount_pct: 0, gst_rate: 18, cess_rate: 0,
      }],
    });
    assert.equal(inv.status, 201, JSON.stringify(inv.data));

    const advance = await api('/api/payments', 'POST', {
      company_id: companyId, payment_no: 'RV-001', payment_type: 'in',
      payment_date: '2026-12-20', party_id: buyer.data.id, mode: 'bank',
      amount: 11800, is_advance: 1,
    });
    assert.equal(advance.status, 201, JSON.stringify(advance.data));

    const res = await api(`/api/gst-returns/gstr1-portal-json?companyId=${companyId}&period=2026-12`);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.ok, true);
    assert.equal(res.data.filename, 'GSTR1_23AAKCS1234F1ZQ_122026.json');
    const json = res.data.json;
    assert.equal(json.gstin, '23AAKCS1234F1ZQ');
    assert.equal(json.fp, '122026');
    assert.equal(json.b2b[0].ctin, '23AAECR5678P1ZO');
    assert.equal(json.b2b[0].inv[0].val, 11800);
    assert.deepEqual(json.b2b[0].inv[0].itms, [
      { num: 1, itm_det: { rt: 18, txval: 10000, iamt: 0, camt: 900, samt: 900, csamt: 0 } },
    ]);
    // Unit joined from the item master into Table 12.
    assert.equal(json.hsn.hsn_b2b[0].hsn_sc, '8471');
    assert.equal(json.hsn.hsn_b2b[0].uqc, 'PCS-PIECES');
    assert.equal(json.hsn.hsn_b2b[0].qty, 10);
    // Advance amount is known but rate/POS are not: warned, not emitted.
    assert.equal('at' in json, false);
    assert.ok(res.data.warnings.some((w: string) => w.includes('Table 11A')), JSON.stringify(res.data.warnings));
    // Receipt voucher appears in Table 13.
    const docNums = json.doc_issue.doc_det.map((d: any) => d.doc_num);
    assert.deepEqual(docNums, [1, 6]);
  });

  it('rejects a bad period with 400 and keeps the summary endpoint working', async () => {
    const companies = await api('/api/companies');
    const companyId = companies.data[0].id;
    const bad = await api(`/api/gst-returns/gstr1-portal-json?companyId=${companyId}&period=Dec-2026`);
    assert.equal(bad.status, 400);
    const summary = await api(`/api/gst-returns?companyId=${companyId}&period=2026-12`);
    assert.equal(summary.status, 200);
    assert.equal(summary.data.gstr1.b2b_taxable, 10000);
  });
});
