import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { billOcrCapability, ocrBillImage, parseBillText, parseIndianAmount } from './billOcr.ts';

// Minimal PNG magic bytes — enough for the format check; injected test
// engines never decode it. Real tesseract OCR is smoke-tested manually
// (it downloads language data), not in this unit suite.
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

const SAMPLE_BILL = [
  'TAX INVOICE',
  'Nandi Wholesale Traders',
  'GSTIN: 29AABCN5544K1Z7',
  'Invoice No: PUR-OCR-991',
  'Date: 14/12/2026',
  '1. Thermal Printer | 8443 | 2 | 4800 | 18% | 11328',
  '2. Paper Roll Box | 4802 | 10 | 310 | 12% | 3472',
  'Sub Total: 12,700.00',
  'CGST @ 9%: 1,050.00',
  'SGST @ 9%: 1,050.00',
  'Grand Total: Rs. 14,800.00',
].join('\n');

describe('parseBillText (pure extraction, no OCR needed)', () => {
  it('extracts party, GSTIN, invoice no, date, tax and total from a sample bill', () => {
    const f = parseBillText(SAMPLE_BILL);
    assert.equal(f.party_name, 'Nandi Wholesale Traders');
    assert.equal(f.party_gstin, '29AABCN5544K1Z7');
    assert.equal(f.invoice_no, 'PUR-OCR-991');
    assert.equal(f.invoice_date, '2026-12-14');
    assert.equal(f.taxable_value, 12700);
    assert.equal(f.cgst, 1050);
    assert.equal(f.sgst, 1050);
    assert.equal(f.igst, null);
    assert.equal(f.total_tax, 2100);
    assert.equal(f.gst_rate, 18); // CGST 9% + SGST 9%
    assert.equal(f.grand_total, 14800);
    assert.equal(f.items.length, 2);
    assert.equal(f.items[0].hsn_sac, '8443');
    assert.equal(f.confidence, 100);
  });

  it('reads Indian lakh/crore comma amounts and IGST rate', () => {
    const f = parseBillText([
      'Sharma Electronics',
      'GSTIN: 27AABCM1234K1Z8',
      'Bill No: SE/2026/45',
      'Invoice Date: 05-Jan-2026',
      'Taxable Value: 1,23,456.78',
      'IGST @ 18%: 22,222.22',
      'Grand Total: ₹1,45,679.00',
    ].join('\n'));
    assert.equal(f.invoice_no, 'SE/2026/45');
    assert.equal(f.invoice_date, '2026-01-05');
    assert.equal(f.taxable_value, 123456.78);
    assert.equal(f.igst, 22222.22);
    assert.equal(f.total_tax, 22222.22);
    assert.equal(f.gst_rate, 18);
    assert.equal(f.grand_total, 145679);
  });

  it('accepts a GSTIN printed with spaces', () => {
    const f = parseBillText('Acme Traders\nGSTIN: 29 AABCN 5544K 1Z7\nGrand Total: 1,180');
    assert.equal(f.party_gstin, '29AABCN5544K1Z7');
  });

  it('rejects a GSTIN with an invalid state code instead of accepting it', () => {
    const f = parseBillText('Acme Traders\nGSTIN: 00AABCN5544K1Z7\nGrand Total: 1,180');
    assert.equal(f.party_gstin, null);
    assert.ok(f.warnings.some((w) => w.includes('GSTIN')));
  });

  it('rejects a malformed GSTIN (no Z at position 14)', () => {
    const f = parseBillText('Acme Traders\nGSTIN: 29AABCN5544K1X7\nGrand Total: 1,180');
    assert.equal(f.party_gstin, null);
    assert.ok(f.warnings.some((w) => w.includes('GSTIN')));
  });

  it('returns nulls, never fake data, for garbage text', () => {
    const f = parseBillText('blurry photo ### ~~ lorem ipsum dolor sit amet');
    assert.equal(f.party_gstin, null);
    assert.equal(f.invoice_no, null); // not an invented "OCR-xxxx"
    assert.equal(f.invoice_date, null); // not today's date
    assert.equal(f.grand_total, null);
    assert.equal(f.taxable_value, null);
    assert.equal(f.cgst, null);
    assert.equal(f.gst_rate, null); // not an assumed 18%
    assert.deepEqual(f.items, []); // no synthetic item
    assert.ok(f.warnings.length > 0);
  });

  it('returns nulls for empty text', () => {
    const f = parseBillText('   ');
    assert.equal(f.party_name, null);
    assert.equal(f.grand_total, null);
    assert.equal(f.confidence, 0);
  });

  it('does not pass the sub-total off as the grand total', () => {
    const f = parseBillText('Acme Traders\nSub Total: 10,000.00\nCGST: 900\nSGST: 900');
    assert.equal(f.taxable_value, 10000);
    assert.equal(f.grand_total, null);
  });

  it('rejects an impossible calendar date', () => {
    const f = parseBillText('Acme Traders\nInvoice No: A-1\nDate: 31/02/2026\nGrand Total: 500');
    assert.equal(f.invoice_date, null);
    assert.ok(f.warnings.some((w) => w.includes('date')));
  });

  it('warns when taxable + tax does not match the stated total', () => {
    const f = parseBillText([
      'Acme Traders',
      'Taxable Value: 10,000',
      'IGST @ 18%: 1,800',
      'Grand Total: 15,000',
    ].join('\n'));
    assert.equal(f.grand_total, 15000); // stated total kept as read
    assert.ok(f.warnings.some((w) => w.includes('does not match') || w.includes('but bill total')));
  });
});

describe('parseIndianAmount', () => {
  it('parses Indian comma formats', () => {
    assert.equal(parseIndianAmount('1,23,456.78'), 123456.78);
    assert.equal(parseIndianAmount('Rs. 14,800/-'), 14800);
    assert.equal(parseIndianAmount('₹1,00,000'), 100000);
    assert.equal(parseIndianAmount('12,34,56,789.50'), 123456789.5);
    assert.equal(parseIndianAmount('5900'), 5900);
  });

  it('returns null for non-amounts', () => {
    assert.equal(parseIndianAmount('abc'), null);
    assert.equal(parseIndianAmount(''), null);
    assert.equal(parseIndianAmount(null), null);
    assert.equal(parseIndianAmount(undefined), null);
  });
});

describe('ocrBillImage (engine abstraction)', () => {
  it('returns honest needs_ocr when no engine is available', async () => {
    const result = await ocrBillImage(PNG_BYTES, { engine: null });
    assert.equal(result.status, 'needs_ocr');
    assert.equal(result.fields, null);
    assert.equal(result.raw_text, '');
    if (result.status === 'needs_ocr') assert.ok(result.message.length > 0);
  });

  it('returns needs_ocr for empty and non-image uploads', async () => {
    assert.equal((await ocrBillImage(Buffer.alloc(0))).status, 'needs_ocr');
    assert.equal((await ocrBillImage(Buffer.from('not an image at all'))).status, 'needs_ocr');
  });

  it('returns needs_ocr when the engine throws, with no fake fields', async () => {
    const result = await ocrBillImage(PNG_BYTES, {
      engine: { name: 'broken-test-engine', recognize: async () => { throw new Error('boom'); } },
    });
    assert.equal(result.status, 'needs_ocr');
    assert.equal(result.fields, null);
  });

  it('extracts fields when an engine returns real bill text', async () => {
    const result = await ocrBillImage(PNG_BYTES, {
      engine: { name: 'test-engine', recognize: async () => ({ text: SAMPLE_BILL, confidence: 91.5 }) },
    });
    assert.equal(result.status, 'ok');
    if (result.status === 'ok') {
      assert.equal(result.engine, 'test-engine');
      assert.equal(result.ocr_confidence, 91.5);
      assert.equal(result.fields.party_gstin, '29AABCN5544K1Z7');
      assert.equal(result.fields.grand_total, 14800);
    }
  });

  it('reports unreadable (not invented data) when OCR text is garbage', async () => {
    const result = await ocrBillImage(PNG_BYTES, {
      engine: { name: 'test-engine', recognize: async () => '### ~~ blurry ~~ ###' },
    });
    assert.equal(result.status, 'unreadable');
    if (result.status === 'unreadable') {
      assert.equal(result.fields.invoice_no, null);
      assert.equal(result.fields.grand_total, null);
      assert.ok(result.message.includes('manually'));
    }
  });

  it('respects VYPARCRAFT_OCR_ENGINE=off', async () => {
    const previous = process.env.VYPARCRAFT_OCR_ENGINE;
    process.env.VYPARCRAFT_OCR_ENGINE = 'off';
    try {
      const result = await ocrBillImage(PNG_BYTES);
      assert.equal(result.status, 'needs_ocr');
      const capability = await billOcrCapability('linux');
      assert.equal(capability.photo_ocr_available, false);
    } finally {
      if (previous === undefined) delete process.env.VYPARCRAFT_OCR_ENGINE;
      else process.env.VYPARCRAFT_OCR_ENGINE = previous;
    }
  });
});
