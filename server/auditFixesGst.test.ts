// Audit fixes: complete GST state list, GSTIN checksum/state/PAN validation,
// B2C(L) threshold at ₹1 lakh, and honest summary-JSON wording in UI/README.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  B2CL_THRESHOLD,
  INDIAN_STATES,
  buildGstReturnSummary,
  gstinCheckChar,
  gstinValidationIssues,
  isValidGstin,
} from './gstEngine.ts';
import type { Company, Invoice, InvoiceItem, Party } from '../src/types.ts';

describe('GST state list', () => {
  it('covers all 36 states/UTs with correct codes, no duplicates', () => {
    assert.equal(INDIAN_STATES.length, 36);
    const byName = new Map(INDIAN_STATES.map((s) => [s.name, s.code]));
    const expected: Record<string, string> = {
      Assam: '18',
      Jharkhand: '20',
      Chhattisgarh: '22',
      Sikkim: '11',
      'Arunachal Pradesh': '12',
      Nagaland: '13',
      Manipur: '14',
      Mizoram: '15',
      Tripura: '16',
      Meghalaya: '17',
      'West Bengal': '19',
      Odisha: '21',
      'Jammu & Kashmir': '01',
      Ladakh: '38',
      'Andhra Pradesh': '37',
      Telangana: '36',
    };
    for (const [name, code] of Object.entries(expected)) {
      assert.equal(byName.get(name), code, `${name} should be ${code}`);
    }
    assert.equal(new Set(INDIAN_STATES.map((s) => s.code)).size, 36);
    // Defunct codes stay out: 25 (old Daman & Diu), 28 (old Andhra Pradesh).
    assert.ok(!INDIAN_STATES.some((s) => s.code === '25' || s.code === '28'));
  });
});

describe('GSTIN validation (checksum + state code + PAN)', () => {
  it('accepts checksum-valid GSTINs, including North-East state codes', () => {
    assert.equal(isValidGstin('27AAPFU0939F1ZV'), true);
    assert.equal(isValidGstin('29AABCU9603R1ZJ'), true);
    const assam = `18AABCA1234F1Z${gstinCheckChar('18AABCA1234F1Z')}`;
    assert.equal(isValidGstin(assam), true, assam);
    assert.deepEqual(gstinValidationIssues('27AAPFU0939F1ZV'), []);
  });

  it('rejects a mistyped GSTIN whose checksum character is wrong', () => {
    assert.equal(isValidGstin('29AABCU9603R1ZM'), false);
    assert.match(gstinValidationIssues('29AABCU9603R1ZM').join(' '), /checksum/);
    // One digit changed in the PAN part also breaks the checksum.
    assert.equal(isValidGstin('29AABCU9604R1ZJ'), false);
  });

  it('rejects invalid state codes even with a matching checksum', () => {
    const badState = `99AABCU9603R1Z${gstinCheckChar('99AABCU9603R1Z')}`;
    assert.equal(isValidGstin(badState), false);
    assert.match(gstinValidationIssues(badState).join(' '), /state code/);
    const defunct = `28AABCU9603R1Z${gstinCheckChar('28AABCU9603R1Z')}`;
    assert.equal(isValidGstin(defunct), false);
  });

  it('rejects an invalid PAN holder type inside the GSTIN', () => {
    // PAN ABCDE1234F: 4th character D is not a PAN holder type.
    const badPan = `23ABCDE1234F1Z${gstinCheckChar('23ABCDE1234F1Z')}`;
    assert.equal(isValidGstin(badPan), false);
    assert.match(gstinValidationIssues(badPan).join(' '), /PAN/);
  });

  it('rejects malformed GSTINs', () => {
    for (const bad of ['', 'INVALID', '29AABCU9603R1Z', '29AABCU9603R1ZJJ', '29AABCU9603R0ZJ']) {
      assert.equal(isValidGstin(bad), false, bad);
    }
  });
});

describe('B2C(L) threshold is ₹1 lakh', () => {
  const company = {
    id: 1, name: 'Test', gstin: '29AABCA1234F1Z5', state_code: '29',
    state_name: 'Karnataka', tax_regime: 'regular', address: 'Bengaluru 560001',
  } as Company;
  const walkIn = { id: 2, name: 'Walk-in', gstin: '', gst_treatment: 'unregistered' } as Party;

  const doc = (over: Partial<Invoice>): Invoice & { party?: Party; items: InvoiceItem[] } =>
    ({
      id: 1, company_id: 1, invoice_no: 'INV-1', doc_type: 'sale', invoice_date: '2026-12-01',
      party_id: 2, place_of_supply: '27', is_interstate: 1, subtotal: 127119, cgst_total: 0,
      sgst_total: 0, igst_total: 22881, cess_total: 0, round_off: 0, grand_total: 150000,
      status: 'posted', irn: null, ack_no: null, eway_bill_no: null, notes: '', created_at: '',
      party: walkIn, items: [], ...over,
    }) as Invoice & { party?: Party; items: InvoiceItem[] };

  it('inter-state B2C sale of ₹1.5 lakh is B2C(L), ₹1 lakh exactly is B2C(S)', () => {
    assert.equal(B2CL_THRESHOLD, 100000);
    const large = buildGstReturnSummary('2026-12', company, [doc({})]);
    assert.equal(large.gstr1.b2cl_count, 1);
    assert.equal(large.gstr1.transactions[0].section, 'B2C(L)');

    const atLimit = buildGstReturnSummary('2026-12', company, [
      doc({ subtotal: 84746, igst_total: 15254, grand_total: 100000 }),
    ]);
    assert.equal(atLimit.gstr1.b2cl_count, 0);
    assert.equal(atLimit.gstr1.b2c_count, 1);
  });

  it('inter-state unregistered credit note above ₹1 lakh is CDNUR', () => {
    const ret = buildGstReturnSummary('2026-12', company, [
      doc({ id: 2, invoice_no: 'CN-1', doc_type: 'credit_note', orig_invoice_no: 'INV-0' }),
    ]);
    assert.equal(ret.gstr1.cdnur_count, 1);
    assert.equal(ret.gstr1.transactions[0].section, 'CDNUR');
  });
});

describe('portal JSON wording is honest (upload manual, gaps warned)', () => {
  it('GstReturnsView labels portal JSON and summary JSON distinctly, warnings shown', () => {
    const ui = readFileSync(new URL('../src/components/GstReturnsView.tsx', import.meta.url), 'utf8');
    assert.ok(ui.includes('GSTR-1 Portal JSON (upload ke liye)'));
    assert.ok(ui.includes('Summary JSON (record ke liye)'));
    assert.ok(ui.includes('portalWarnings'));
    assert.ok(!ui.includes('Ready for portal JSON filing'));
    assert.ok(!ui.includes('Export GST JSON'));
  });

  it('README states the limits plainly', () => {
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    assert.ok(!readme.includes('181'));
    assert.match(readme, /summary JSON/i);
    // Portal JSON exists now, but the untested-upload and Table 11 gaps
    // must stay stated plainly next to the claim.
    assert.match(readme, /portal-upload JSON/i);
    assert.match(readme, /actual upload on the live GST portal has \*\*not\*\*/);
    assert.match(readme, /Table 11/);
    assert.match(readme, /RCM purchase par \*\*self-invoice document\*\*/);
    assert.match(readme, /RCMDOM/);
    assert.match(readme, /14 digit/);
    assert.match(readme, /auto-send nahi hota/);
    assert.match(readme, /restore merge hai/);
    assert.match(readme, /Login \/ multi-user abhi nahi hai/);
    assert.match(readme, /generic column mapping/);
  });
});
