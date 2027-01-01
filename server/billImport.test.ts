import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyTwoBHints,
  classifyDocumentText,
  detectRegisterMapping,
  markRegisterDuplicates,
  ocrCapability,
  parseEinvoiceQrText,
  rowsToRegisterBills,
} from './billImport.ts';

const REGISTER = [
  ['Invoice No', 'Invoice Date', 'Party Name', 'GSTIN', 'Item', 'HSN', 'Qty', 'Rate', 'GST %', 'Taxable Value', 'CGST', 'SGST', 'IGST', 'Total'],
  ['PUR-101', '05/12/2026', 'Nandi Wholesale Traders', '29AABCN5544K1Z4', 'Thermal Printer', '8443', '2', '4800', '18', '9600', '864', '864', '0', '11328'],
  ['PUR-101', '05/12/2026', 'Nandi Wholesale Traders', '29AABCN5544K1Z4', 'Paper Roll', '4802', '10', '310', '12', '3100', '186', '186', '0', '3472'],
  ['PUR-102', '06/12/2026', 'Mehta Retail Mart', '27AABCM1234K1ZM', 'POS Terminal', '8471', '1', '6500', '18', '6500', '0', '0', '1170', '7670'],
  ['PUR-103', '07/12/2026', 'Bad Gstin Co', '29SHORT', 'Widget', '', '1', '1000', '', '', '', '', '', ''],
];

describe('bill register import (Phase 2)', () => {
  it('auto-detects register columns and groups multi-line bills', () => {
    const det = detectRegisterMapping(REGISTER);
    assert.equal(det.confident, true);
    assert.equal(det.headerIndex, 0);
    const bills = rowsToRegisterBills(REGISTER, det.headerIndex, det.mapping, {
      defaultDocType: 'purchase',
      companyStateCode: '29',
    });
    assert.equal(bills.length, 3);
    const pur101 = bills[0];
    assert.equal(pur101.lines.length, 2);
    assert.equal(pur101.invoice_date, '2026-12-05');
    assert.equal(pur101.taxable_total, 12700);
    assert.equal(pur101.cgst, 1050);
    assert.equal(pur101.grand_total, 14800);
    assert.equal(pur101.two_b_hint, 'na');
    // Interstate supplier -> IGST kept as in file, no warning about split.
    assert.equal(bills[1].igst, 1170);
    assert.equal(bills[1].place_of_supply, '27');
    assert.ok(!bills[1].warnings.some((w) => w.includes('IGST')));
  });

  it('warns on bad GSTIN, missing HSN and missing GST rate without guessing', () => {
    const det = detectRegisterMapping(REGISTER);
    const bills = rowsToRegisterBills(REGISTER, det.headerIndex, det.mapping, {
      defaultDocType: 'purchase',
      companyStateCode: '29',
    });
    const bad = bills[2];
    assert.ok(bad.warnings.some((w) => w.includes('GSTIN')));
    assert.ok(bad.warnings.some((w) => w.includes('HSN')));
    // No invented 18% / HSN 8471: rate stays 0, HSN stays blank, and the
    // bill is held unselected until the user fills the real values.
    assert.ok(bad.warnings.some((w) => w.includes('GST rate not in file')));
    assert.equal(bad.lines[0].gst_rate, 0);
    assert.equal(bad.lines[0].hsn_sac, '');
    assert.equal(bad.selected, false);
    assert.equal(bad.taxable_total, 1000);
    assert.equal(bad.grand_total, 1000);
  });

  it('asks for mapping when the format is unknown', () => {
    const rows = [
      ['Col A', 'Col B', 'Col C'],
      ['x', 'y', 'z'],
    ];
    const det = detectRegisterMapping(rows);
    assert.equal(det.confident, false);
    assert.ok(det.missing.length > 0);
  });

  it('flags duplicates already in books and possible duplicates', () => {
    const det = detectRegisterMapping(REGISTER);
    const bills = rowsToRegisterBills(REGISTER, det.headerIndex, det.mapping, {
      defaultDocType: 'purchase',
      companyStateCode: '29',
    });
    markRegisterDuplicates(bills, [
      {
        invoice_no: 'PUR/101',
        doc_type: 'purchase',
        party_name: 'Nandi Wholesale Traders',
        party_gstin: '29AABCN5544K1Z4',
        invoice_date: '2026-12-05',
        grand_total: 14800,
      },
      {
        invoice_no: 'PUR-999',
        doc_type: 'purchase',
        party_name: 'Mehta Retail Mart',
        party_gstin: '27AABCM1234K1ZM',
        invoice_date: '2026-12-06',
        grand_total: 7670,
      },
    ]);
    assert.ok(bills[0].duplicate?.includes('Already in books'));
    assert.equal(bills[0].selected, false);
    assert.equal(bills[1].duplicate, null);
    assert.ok(bills[1].warnings.some((w) => w.includes('Possible duplicate')));
  });

  it('adds GSTR-2B hints for purchase bills', () => {
    const det = detectRegisterMapping(REGISTER);
    const bills = rowsToRegisterBills(REGISTER, det.headerIndex, det.mapping, {
      defaultDocType: 'purchase',
      companyStateCode: '29',
    });
    applyTwoBHints(bills, [{ supplier_gstin: '29AABCN5544K1Z4', invoice_no: 'PUR-101', total_value: 14800 }]);
    assert.equal(bills[0].two_b_hint, 'in_2b');
    assert.equal(bills[1].two_b_hint, 'not_in_2b');
    assert.ok(bills[1].warnings.some((w) => w.includes('GSTR-2B')));
  });

  it('parses e-invoice QR JWT text and plain JSON, rejects junk', () => {
    const payload = {
      SellerGstin: '29AABCN5544K1Z4',
      BuyerGstin: '29AABCA0000A1ZT',
      DocNo: 'INV-77',
      DocTyp: 'INV',
      DocDt: '05/12/2026',
      TotInvVal: 14800,
      ItemCnt: 2,
      MainHsnCode: '8443',
      Irn: 'a'.repeat(64),
      IrnDt: '2026-12-05 10:00:00',
    };
    const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const jwt = `${b64url({ alg: 'RS256' })}.${b64url({ data: JSON.stringify(payload) })}.fakesignature`;
    const parsed = parseEinvoiceQrText(jwt);
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.data.doc_no, 'INV-77');
      assert.equal(parsed.data.doc_date, '2026-12-05');
      assert.equal(parsed.data.total_value, 14800);
      assert.equal(parsed.data.signature_verified, false);
    }
    const plain = parseEinvoiceQrText(JSON.stringify(payload));
    assert.equal(plain.ok, true);
    assert.equal(parseEinvoiceQrText('hello world').ok, false);
    assert.equal(parseEinvoiceQrText('').ok, false);
  });

  it('is honest about OCR availability and scanned documents', () => {
    assert.equal(ocrCapability('win32').photo_ocr_available, true);
    assert.equal(ocrCapability('linux').photo_ocr_available, false);
    assert.ok(ocrCapability('linux').message.includes('not available'));
    assert.equal(classifyDocumentText(''), 'needs_ocr');
    assert.equal(classifyDocumentText('x'), 'needs_ocr');
    assert.equal(
      classifyDocumentText('TAX INVOICE Nandi Traders GSTIN 29AABCN5544K1Z4 Invoice No PUR-1 Grand Total 14800'),
      'bill_text',
    );
  });
});
