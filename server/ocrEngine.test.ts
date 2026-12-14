import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { extractTextFromPdfBuffer, parsePurchaseBillText } from './ocrEngine.ts';

describe('OCR Purchase Bill Engine', () => {
  it('parses multi-line GST bill with HSN, CGST/SGST, and DD/MM/YYYY date', () => {
    const sample = [
      'TAX INVOICE',
      'Nandi Wholesale Traders',
      'GSTIN: 29AABCN5544K1Z7',
      'Invoice No: PUR-OCR-991',
      'Date: 14/12/2026',
      '1. Thermal Printer | 8443 | 2 | 4800 | 18% | 11328',
      '2. Paper Roll Box | 4802 | 10 | 310 | 12% | 3472',
      'Sub Total: 12700.00',
      'CGST: 1050.00',
      'SGST: 1050.00',
      'Grand Total: Rs. 14,800.00',
    ].join('\n');

    const parsed = parsePurchaseBillText(sample);
    assert.equal(parsed.supplier_gstin, '29AABCN5544K1Z7');
    assert.equal(parsed.supplier_name, 'Nandi Wholesale Traders');
    assert.equal(parsed.invoice_no, 'PUR-OCR-991');
    assert.equal(parsed.invoice_date, '2026-12-14');
    assert.equal(parsed.grand_total, 14800);
    assert.equal(parsed.items.length, 2);
    assert.equal(parsed.items[0].hsn_sac, '8443');
    assert.equal(parsed.confidence, 100);
  });

  it('extracts text from FlateDecode PDF streams', () => {
    const pdfStream = 'BT\n/F1 12 Tf\n(TAX INVOICE) Tj\n(GSTIN: 27AABCM1234K1Z8) Tj\n(Invoice No: PDF-108) Tj\n(Grand Total: 5900.00) Tj\nET';
    const compressed = zlib.deflateSync(Buffer.from(pdfStream, 'latin1'));
    const header = Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`, 'latin1');
    const footer = Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1');
    const pdfBuf = Buffer.concat([header, compressed, footer]);

    const text = extractTextFromPdfBuffer(pdfBuf);
    const parsed = parsePurchaseBillText(text, 'pdf-stream');
    assert.equal(parsed.supplier_gstin, '27AABCM1234K1Z8');
    assert.equal(parsed.invoice_no, 'PDF-108');
    assert.equal(parsed.grand_total, 5900);
  });
});
