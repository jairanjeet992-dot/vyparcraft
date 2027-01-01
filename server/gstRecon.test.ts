import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectColumns,
  detectDocType,
  makeDoc,
  monthsBetween,
  normalizeInvoiceNo,
  parseAmount,
  parseDate,
  parseDelimited,
  parsePortalJson,
  parseReconFileText,
  pendingPortalDocs,
  reconcile,
  type ReconDoc,
} from './gstRecon.ts';
import { readXlsxSheets } from './xlsxReader.ts';

const SUP = '29AABCN5544K1Z4';
const SUP_OTHER_STATE = '27AABCN5544K1Z8'; // same PAN AABCN5544K

function portal(partial: Partial<ReconDoc>): ReconDoc {
  return makeDoc({ source: 'portal', supplier_gstin: SUP, supplier_name: 'Acme', ...partial });
}
function books(partial: Partial<ReconDoc>): ReconDoc {
  return makeDoc({ source: 'books', supplier_gstin: SUP, supplier_name: 'Acme', ...partial });
}

describe('normalisation', () => {
  it('cleans invoice numbers', () => {
    assert.equal(normalizeInvoiceNo('INV/2026-27/00123'), 'INV202627123');
    assert.equal(normalizeInvoiceNo(' inv 00123 '), 'INV123');
    assert.equal(normalizeInvoiceNo('00045'), '45');
    assert.equal(normalizeInvoiceNo('A-01/B-002'), 'A1B2');
  });

  it('parses amounts and dates tolerantly', () => {
    assert.equal(parseAmount('₹1,23,456.50'), 123456.5);
    assert.equal(parseAmount('(2,000)'), -2000);
    assert.equal(parseDate('05-04-2026'), '2026-04-05');
    assert.equal(parseDate('2026-04-05'), '2026-04-05');
    assert.equal(parseDate('5 Apr 2026'), '2026-04-05');
    assert.equal(parseDate('05/04/26'), '2026-04-05');
    assert.equal(parseDate(46117), '2026-04-05'); // Excel serial
    assert.equal(monthsBetween('2026-01', '2026-04'), 3);
  });

  it('detects credit/debit notes from any wording', () => {
    assert.equal(detectDocType('Credit Note'), 'credit_note');
    assert.equal(detectDocType('CN'), 'credit_note');
    assert.equal(detectDocType('Purchase Return'), 'credit_note');
    assert.equal(detectDocType('Debit Note'), 'debit_note');
    assert.equal(detectDocType('Tax Invoice'), 'invoice');
  });
});

describe('import layer', () => {
  it('parses quoted CSV and auto-detects columns', () => {
    const csv = [
      'GSTIN of Supplier,Trade/Legal Name,Invoice Number,Invoice Date,Taxable Value,Central Tax,State/UT Tax,Integrated Tax,Invoice Value',
      `${SUP},"Acme, Ltd",INV/001,05-04-2026,10000,900,900,0,11800`,
    ].join('\n');
    const parsed = parseReconFileText('2b.csv', csv, 'portal');
    assert.equal(parsed.docs.length, 1);
    assert.equal(parsed.docs[0].supplier_name, 'Acme, Ltd');
    assert.equal(parsed.docs[0].total_tax, 1800);
    assert.equal(parsed.docs[0].invoice_date, '2026-04-05');
  });

  it('detects columns by synonyms', () => {
    const m = detectColumns(['Vendor GSTIN', 'Bill No', 'Bill Date', 'Taxable Amount', 'IGST']);
    assert.equal(m.supplier_gstin, 0);
    assert.equal(m.invoice_no, 1);
    assert.equal(m.igst, 4);
  });

  it('parses portal GSTR-2B JSON structure', () => {
    const data = {
      data: {
        gstin: '29AAAPL1234C1ZA',
        docdata: {
          b2b: [
            {
              ctin: SUP,
              trdnm: 'Acme',
              inv: [{ inum: 'INV-1', idt: '05-04-2026', val: 11800, txval: 10000, camt: 900, samt: 900 }],
            },
          ],
          cdnr: [
            {
              ctin: SUP,
              trdnm: 'Acme',
              nt: [{ nt_num: 'CN-1', nt_dt: '10-04-2026', ntty: 'C', val: 1180, txval: 1000, camt: 90, samt: 90 }],
            },
          ],
        },
      },
    };
    const docs = parsePortalJson(data, '2b.json');
    assert.equal(docs.length, 2);
    assert.equal(docs[0].recipient_gstin, '29AAAPL1234C1ZA');
    assert.equal(docs[1].doc_type, 'credit_note');
    assert.equal(docs[1].invoice_no, 'CN-1');
  });

  it('reads a minimal xlsx workbook', async () => {
    // Build a tiny stored (uncompressed) zip in-memory.
    const files: Record<string, string> = {
      'xl/sharedStrings.xml':
        '<?xml version="1.0"?><sst><si><t>Invoice No</t></si><si><t>INV-9</t></si></sst>',
      'xl/workbook.xml':
        '<?xml version="1.0"?><workbook xmlns:r="x"><sheets><sheet name="B2B" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels':
        '<?xml version="1.0"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/worksheets/sheet1.xml':
        '<?xml version="1.0"?><worksheet><sheetData>' +
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>100</v></c></row>' +
        '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>200</v></c></row>' +
        '</sheetData></worksheet>',
    };
    const chunks: Buffer[] = [];
    const central: Buffer[] = [];
    let offset = 0;
    for (const [name, content] of Object.entries(files)) {
      const nameBuf = Buffer.from(name);
      const dataBuf = Buffer.from(content);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(0, 8); // stored
      local.writeUInt32LE(dataBuf.length, 18);
      local.writeUInt32LE(dataBuf.length, 22);
      local.writeUInt16LE(nameBuf.length, 26);
      chunks.push(local, nameBuf, dataBuf);
      const cen = Buffer.alloc(46);
      cen.writeUInt32LE(0x02014b50, 0);
      cen.writeUInt16LE(0, 10);
      cen.writeUInt32LE(dataBuf.length, 20);
      cen.writeUInt32LE(dataBuf.length, 24);
      cen.writeUInt16LE(nameBuf.length, 28);
      cen.writeUInt32LE(offset, 42);
      central.push(cen, nameBuf);
      offset += 30 + nameBuf.length + dataBuf.length;
    }
    const centralBuf = Buffer.concat(central);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(Object.keys(files).length, 8);
    eocd.writeUInt16LE(Object.keys(files).length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    const zip = Buffer.concat([...chunks, centralBuf, eocd]);

    const sheets = await readXlsxSheets(new Uint8Array(zip));
    assert.equal(sheets.length, 1);
    assert.equal(sheets[0].name, 'B2B');
    assert.deepEqual(sheets[0].rows, [
      ['Invoice No', '100'],
      ['INV-9', '200'],
    ]);
  });

  it('parses TSV', () => {
    const rows = parseDelimited('a\tb\n1\t2');
    assert.deepEqual(rows, [['a', 'b'], ['1', '2']]);
  });
});

describe('matching tiers', () => {
  it('exact match with cleaned invoice numbers', () => {
    const res = reconcile(
      [portal({ invoice_no: 'INV/001', invoice_date: '2026-04-05', taxable_value: 10000, igst: 1800 })],
      [books({ invoice_no: 'inv-1', invoice_date: '2026-04-05', taxable_value: 10000, igst: 1800 })],
    );
    assert.equal(res.summary.matched, 1);
    assert.equal(res.rows[0].ims.action, 'accept');
  });

  it('amount mismatch and PAN-level match', () => {
    const res = reconcile(
      [portal({ invoice_no: 'INV-2', taxable_value: 10000, igst: 1800 })],
      [books({ supplier_gstin: SUP_OTHER_STATE, invoice_no: 'INV-2', taxable_value: 9000, igst: 1620 })],
    );
    assert.equal(res.rows[0].status, 'amount_mismatch');
    assert.equal(res.rows[0].match_type, 'pan');
    assert.equal(res.rows[0].ims.action, 'pending');
  });

  it('close-match suggestion for typo invoice numbers', () => {
    const res = reconcile(
      [portal({ invoice_no: 'INV-1234', invoice_date: '2026-04-05', taxable_value: 5000, igst: 900 })],
      [books({ invoice_no: 'INV-1235', invoice_date: '2026-04-05', taxable_value: 5000, igst: 900 })],
    );
    assert.equal(res.rows[0].status, 'suggested');
    assert.ok(res.rows[0].match_score >= 50);
  });

  it('missing both ways and duplicates', () => {
    const res = reconcile(
      [
        portal({ invoice_no: 'P-1', taxable_value: 100, igst: 18 }),
        portal({ invoice_no: 'P-1', taxable_value: 100, igst: 18 }),
        portal({ invoice_no: 'P-2', taxable_value: 100, igst: 18 }),
      ],
      [books({ invoice_no: 'B-9', taxable_value: 777, igst: 140 })],
    );
    assert.equal(res.summary.duplicate, 1);
    assert.equal(res.summary.missing_in_books, 2);
    assert.equal(res.summary.missing_in_portal, 1);
    const dup = res.rows.find((r) => r.status === 'duplicate');
    assert.equal(dup?.ims.action, 'reject');
  });

  it('smart checks: wrong recipient GSTIN -> IMS reject', () => {
    const res = reconcile(
      [portal({ invoice_no: 'W-1', recipient_gstin: '27AAAPL1234C1ZE', taxable_value: 100, igst: 18 })],
      [],
      { company_gstin: '29AAAPL1234C1ZA' },
    );
    assert.equal(res.rows[0].ims.action, 'reject');
    assert.ok(res.rows[0].checks.some((c) => c.includes('not your GSTIN')));
  });

  it('carry-forward pending docs get age badges and can resolve', () => {
    const pending = portal({ invoice_no: 'OLD-1', invoice_date: '2026-01-10', taxable_value: 1000, igst: 180 });
    const first = reconcile([pending], [], { current_period: '2026-01' });
    assert.equal(pendingPortalDocs(first).length, 1);

    const second = reconcile([], [], { carry_forward: pendingPortalDocs(first), current_period: '2026-04' });
    assert.equal(second.rows[0].age_months, 3);
    assert.equal(second.rows[0].status, 'missing_in_books');

    const resolved = reconcile(
      [],
      [books({ invoice_no: 'OLD-1', taxable_value: 1000, igst: 180 })],
      { carry_forward: pendingPortalDocs(first), current_period: '2026-04' },
    );
    assert.equal(resolved.summary.matched, 1);
  });

  it('vendor summary aggregates issues', () => {
    const res = reconcile(
      [portal({ invoice_no: 'V-1', taxable_value: 100, igst: 18 })],
      [books({ invoice_no: 'V-1', taxable_value: 100, igst: 18 })],
    );
    assert.equal(res.vendors.length, 1);
    assert.equal(res.vendors[0].matched, 1);
    assert.equal(res.summary.at_risk_tax, 0);
  });

  it('classifies minor_diff, tax_head_mismatch, and date_mismatch', async () => {
    const { readXlsTextSheets } = await import('./xlsxReader.ts');
    const { cleanInvoiceNoForMatch, detectPeriods } = await import('./gstRecon.ts');

    // Minor diff within ₹10 tolerance
    const rMinor = reconcile(
      [portal({ invoice_no: 'M-1', invoice_date: '2026-12-05', taxable_value: 1000, cgst: 90, sgst: 90 })],
      [books({ invoice_no: 'M-1', invoice_date: '2026-12-05', taxable_value: 1004, cgst: 90, sgst: 90 })],
      { ignore_amount_diff: true, tolerance: 10 },
    );
    assert.equal(rMinor.rows[0].status, 'minor_diff');
    assert.equal(rMinor.summary.match_pct, 100);
    assert.equal(rMinor.summary.at_risk_tax, 0);

    // Tax-head mismatch (IGST vs CGST+SGST)
    const rHead = reconcile(
      [portal({ invoice_no: 'H-1', invoice_date: '2026-12-05', taxable_value: 1000, igst: 180 })],
      [books({ invoice_no: 'H-1', invoice_date: '2026-12-05', taxable_value: 1000, cgst: 90, sgst: 90 })],
      { ignore_amount_diff: true, tolerance: 10 },
    );
    assert.equal(rHead.rows[0].status, 'tax_head_mismatch');
    assert.equal(rHead.rows[0].tax_head_diff, true);

    // Date mismatch beyond tolerance
    const rDate = reconcile(
      [portal({ invoice_no: 'D-1', invoice_date: '2026-12-01', taxable_value: 1000, igst: 180 })],
      [books({ invoice_no: 'D-1', invoice_date: '2026-12-10', taxable_value: 1000, igst: 180 })],
      { ignore_date_diff: true, date_tolerance_days: 2 },
    );
    assert.equal(rDate.rows[0].status, 'date_mismatch');
    assert.equal(rDate.rows[0].date_diff_days, -9);

    // FY suffix stripping toggle
    assert.equal(
      cleanInvoiceNoForMatch('INV/2026-27/001', { clean: true, stripFy: true }),
      cleanInvoiceNoForMatch('inv-1', { clean: true, stripFy: true }),
    );
    const rFy = reconcile(
      [portal({ invoice_no: 'INV/2026-27/001', taxable_value: 500, igst: 90 })],
      [books({ invoice_no: 'inv-1', taxable_value: 500, igst: 90 })],
      { strip_fy_suffix: true },
    );
    assert.equal(rFy.rows[0].status, 'matched');

    // Invalid calendar date rejected
    assert.equal(parseDate('2026-02-31'), '');

    // Period detection helper
    assert.deepEqual(
      detectPeriods([portal({ invoice_date: '2026-11-10' }), portal({ invoice_date: '2026-12-05' })]),
      ['2026-11', '2026-12'],
    );

    // Tally Purchase Register header synonyms
    const tallyMap = detectColumns(['Supplier Invoice Date', 'Particulars', 'Vch Type', 'Supplier Invoice No.', 'GSTIN/UIN', 'Gross Total']);
    assert.equal(tallyMap.invoice_date, 0);
    assert.equal(tallyMap.supplier_name, 1);
    assert.equal(tallyMap.doc_type, 2);
    assert.equal(tallyMap.invoice_no, 3);
    assert.equal(tallyMap.supplier_gstin, 4);
    assert.equal(tallyMap.total_value, 5);

    // SpreadsheetML .xls parsing
    const xlsXml = `<?xml version="1.0"?><Workbook><Worksheet ss:Name="PR"><Table><Row><Cell><Data>Invoice No</Data></Cell><Cell><Data>Amount</Data></Cell></Row><Row><Cell><Data>T-10</Data></Cell><Cell><Data>500</Data></Cell></Row></Table></Worksheet></Workbook>`;
    const xlsSheets = readXlsTextSheets(xlsXml);
    assert.equal(xlsSheets[0].name, 'PR');
    assert.deepEqual(xlsSheets[0].rows[1], ['T-10', '500']);
  });

  it('supports 2A vs 2B, 3-way 2A vs 2B vs PR, toggles, and vendor risk sorting', () => {
    const d1 = makeDoc({ source: 'gstr2a', supplier_gstin: SUP, supplier_name: 'Low Risk', invoice_no: 'A-1', taxable_value: 1000, igst: 180 });
    const d2 = makeDoc({ source: 'gstr2a', supplier_gstin: SUP_OTHER_STATE, supplier_name: 'High Risk', invoice_no: 'A-2', taxable_value: 50000, igst: 9000 });
    const b1 = makeDoc({ source: 'gstr2b', supplier_gstin: SUP, supplier_name: 'Low Risk', invoice_no: 'A-1', taxable_value: 1000, igst: 180 });

    const r2a2b = reconcile([], [], { mode: '2A_vs_2B', gstr2a_docs: [d1, d2], gstr2b_docs: [b1] });
    assert.equal(r2a2b.summary.matched, 1);
    assert.equal(r2a2b.summary.only_in_one_source, 1);
    assert.equal(r2a2b.vendors[0].supplier_name, 'High Risk');

    // 3-way check
    const pr1 = books({ supplier_gstin: SUP, supplier_name: 'Low Risk', invoice_no: 'A-1', taxable_value: 1000, igst: 180 });
    const r3 = reconcile([], [pr1], { mode: '2A_vs_2B_vs_PR', gstr2a_docs: [d1, d2], gstr2b_docs: [b1] });
    assert.equal(r3.summary.matched, 1);
    assert.equal(r3.summary.only_in_one_source, 1);
    assert.ok(r3.rows.find((r) => r.status === 'matched')?.gstr2a);
    assert.ok(r3.rows.find((r) => r.status === 'matched')?.gstr2b);

    // Disable PAN match and suggestions
    const rNoPan = reconcile(
      [portal({ invoice_no: 'P-1', taxable_value: 1000, igst: 180 })],
      [books({ supplier_gstin: SUP_OTHER_STATE, invoice_no: 'P-1', taxable_value: 1000, igst: 180 })],
      { pan_level_match: false, suggest_matches: false },
    );
    assert.equal(rNoPan.summary.matched, 0);
    assert.equal(rNoPan.summary.missing_in_books, 1);
    assert.equal(rNoPan.summary.missing_in_portal, 1);
  });

  it('tracks carry-forward resolved vs still pending counts', () => {
    const cf1 = portal({ invoice_no: 'CF-1', invoice_date: '2026-09-10', taxable_value: 1000, igst: 180 });
    const cf2 = portal({ invoice_no: 'CF-2', invoice_date: '2026-09-12', taxable_value: 2000, igst: 360 });
    const res = reconcile([], [books({ invoice_no: 'CF-1', taxable_value: 1000, igst: 180 })], {
      carry_forward: [cf1, cf2],
      current_period: '2026-12',
    });
    assert.equal(res.summary.cf_total, 2);
    assert.equal(res.summary.cf_resolved, 1);
    assert.equal(res.summary.cf_pending, 1);
    assert.equal(res.rows.find((r) => r.portal?.invoice_no === 'CF-2')?.age_months, 3);
  });

  it('stores portal JSON credit notes as negative and keeps debit notes positive', () => {
    const data = {
      data: {
        gstin: '29AAAPL1234C1ZA',
        docdata: {
          cdnr: [
            {
              ctin: SUP,
              trdnm: 'Acme',
              nt: [
                { nt_num: 'CN-10', nt_dt: '10-12-2026', ntty: 'C', val: 1180, txval: 1000, camt: 90, samt: 90 },
                { nt_num: 'DN-10', nt_dt: '11-12-2026', ntty: 'D', val: 590, txval: 500, iamt: 90 },
              ],
            },
          ],
        },
      },
    };
    const docs = parsePortalJson(data, '2b.json');
    const cn = docs.find((d) => d.invoice_no === 'CN-10');
    const dn = docs.find((d) => d.invoice_no === 'DN-10');
    assert.ok(cn && dn);
    assert.equal(cn.taxable_value, -1000);
    assert.equal(cn.cgst, -90);
    assert.equal(cn.sgst, -90);
    assert.equal(cn.total_tax, -180);
    assert.equal(cn.total_value, -1180);
    assert.equal(dn.taxable_value, 500);
    assert.equal(dn.igst, 90);
    assert.equal(dn.total_tax, 90);
    assert.equal(dn.total_value, 590);

    // Matches negative credit note in books cleanly
    const res = reconcile([cn], [books({ doc_type: 'credit_note', invoice_no: 'CN-10', invoice_date: '2026-12-10', taxable_value: -1000, cgst: -90, sgst: -90, total_value: -1180 })]);
    assert.equal(res.summary.matched, 1);
    assert.equal(res.summary.portal_tax, -180);

    // Plain array JSON also negates credit notes and keeps debit notes positive
    const arrDocs = parsePortalJson([
      { doc_type: 'credit_note', supplier_gstin: SUP, invoice_no: 'CN-11', taxable_value: 200, igst: 36, total_value: 236 },
      { doc_type: 'debit_note', supplier_gstin: SUP, invoice_no: 'DN-11', taxable_value: 200, igst: 36, total_value: 236 },
    ], 'arr.json');
    assert.equal(arrDocs[0].taxable_value, -200);
    assert.equal(arrDocs[0].total_tax, -36);
    assert.equal(arrDocs[1].taxable_value, 200);
    assert.equal(arrDocs[1].total_tax, 36);
  });

  it('flags date_mismatch by default when ignore_date_diff is off and respects day limit when on', () => {
    const p = portal({ invoice_no: 'DM-1', invoice_date: '2026-12-01', taxable_value: 1000, igst: 180 });
    const b = books({ invoice_no: 'DM-1', invoice_date: '2026-12-04', taxable_value: 1000, igst: 180 });

    const rOff = reconcile([p], [b]); // default ignore_date_diff = false
    assert.equal(rOff.rows[0].status, 'date_mismatch');
    assert.equal(rOff.rows[0].date_diff_days, -3);

    const rWithin = reconcile([p], [b], { ignore_date_diff: true, date_tolerance_days: 5 });
    assert.equal(rWithin.rows[0].status, 'minor_diff');

    const rOutside = reconcile([p], [b], { ignore_date_diff: true, date_tolerance_days: 2 });
    assert.equal(rOutside.rows[0].status, 'date_mismatch');
  });

  it('adds only tax difference (not full portal tax) to ITC at risk for amount_mismatch', () => {
    const p = portal({ invoice_no: 'AM-1', invoice_date: '2026-12-05', taxable_value: 10000, igst: 1800 });
    const b = books({ invoice_no: 'AM-1', invoice_date: '2026-12-05', taxable_value: 9000, igst: 1620 });
    const res = reconcile([p], [b]);
    assert.equal(res.rows[0].status, 'amount_mismatch');
    assert.equal(res.rows[0].tax_diff, 180);
    assert.equal(res.summary.at_risk_tax, 180);
    assert.equal(res.vendors[0].at_risk_tax, 180);

    // Works when books tax is higher than portal tax too (absolute diff)
    const resNeg = reconcile([b], [p]);
    assert.equal(resNeg.rows[0].status, 'amount_mismatch');
    assert.equal(resNeg.rows[0].tax_diff, -180);
    assert.equal(resNeg.summary.at_risk_tax, 180);
    assert.equal(resNeg.vendors[0].at_risk_tax, 180);
  });

  it('negates credit notes in portal Excel/CSV without changing books rows', () => {
    const csv = [
      'Supplier GSTIN,Supplier Name,Document Type,Invoice No,Invoice Date,Taxable Value,CGST,SGST,IGST,Invoice Value',
      `${SUP},Acme,Credit Note,CN-20,10-12-2026,1000,90,90,0,1180`,
      `${SUP},Acme,Credit Note,CN-21,10-12-2026,-500,-45,-45,0,-590`,
      `${SUP},Acme,Debit Note,DN-20,11-12-2026,300,0,0,54,354`,
    ].join('\n');

    // Portal (2A/2B) CSV import negates credit notes (no double-negative) and keeps debit notes positive
    const portalParsed = parseReconFileText('2b.csv', csv, 'gstr2b');
    assert.equal(portalParsed.docs[0].taxable_value, -1000);
    assert.equal(portalParsed.docs[0].cgst, -90);
    assert.equal(portalParsed.docs[0].sgst, -90);
    assert.equal(portalParsed.docs[0].total_tax, -180);
    assert.equal(portalParsed.docs[0].total_value, -1180);

    assert.equal(portalParsed.docs[1].taxable_value, -500);
    assert.equal(portalParsed.docs[1].total_tax, -90);
    assert.equal(portalParsed.docs[1].total_value, -590);

    assert.equal(portalParsed.docs[2].taxable_value, 300);
    assert.equal(portalParsed.docs[2].igst, 54);
    assert.equal(portalParsed.docs[2].total_value, 354);

    // Books / Purchase Register side must stay unchanged
    const booksParsed = parseReconFileText('pr.csv', csv, 'books');
    assert.equal(booksParsed.docs[0].taxable_value, 1000);
    assert.equal(booksParsed.docs[0].total_tax, 180);
    assert.equal(booksParsed.docs[1].taxable_value, -500);
    assert.equal(booksParsed.docs[1].total_tax, -90);
    assert.equal(booksParsed.docs[2].taxable_value, 300);
  });

  it('parses IMS actions from JSON and CSV, suggests actions, and counts accept/reject/pending', () => {
    const imsJson = {
      data: {
        gstin: '29AAAPL1234C1ZA',
        docdata: {
          ims: [
            {
              ctin: SUP,
              trdnm: 'Acme',
              inv: [
                { inum: 'IMS-1', idt: '05-12-2026', txval: 1000, iamt: 180, val: 1180, ims_action: 'Accepted' },
                { inum: 'IMS-2', idt: '06-12-2026', txval: 2000, iamt: 360, val: 2360, action: 'A' },
                { inum: 'IMS-3', idt: '07-12-2026', txval: 1500, iamt: 270, val: 1770, ims_status: 'Kept Pending' },
                { inum: 'IMS-3', idt: '07-12-2026', txval: 1500, iamt: 270, val: 1770, status: 'R' },
              ],
            },
          ],
        },
      },
    };
    const jsonDocs = parsePortalJson(imsJson, 'ims.json');
    assert.equal(jsonDocs[0].ims_action_in_file, 'accept');
    assert.equal(jsonDocs[1].ims_action_in_file, 'accept');
    assert.equal(jsonDocs[2].ims_action_in_file, 'pending');
    assert.equal(jsonDocs[3].ims_action_in_file, 'reject');

    // Also parse IMS action from CSV
    const imsCsv = [
      'Supplier GSTIN,Supplier Name,Invoice No,Invoice Date,Taxable Value,IGST,IMS Status',
      `${SUP},Acme,IMS-CSV-1,08-12-2026,1000,180,Pending`,
    ].join('\n');
    const csvParsed = parseReconFileText('ims.csv', imsCsv, 'portal');
    assert.equal(csvParsed.docs[0].ims_action_in_file, 'pending');

    const bookDocs = [
      books({ invoice_no: 'IMS-1', invoice_date: '2026-12-05', taxable_value: 1000, igst: 180 }),
      books({ invoice_no: 'IMS-2', invoice_date: '2026-12-06', taxable_value: 1800, igst: 324 }),
    ];
    const res = reconcile(jsonDocs, bookDocs, { mode: 'IMS_vs_PR', company_gstin: '29AAAPL1234C1ZA' });
    const r1 = res.rows.find((r) => r.portal?.invoice_no === 'IMS-1');
    const r2 = res.rows.find((r) => r.portal?.invoice_no === 'IMS-2');
    const r3 = res.rows.find((r) => r.portal?.invoice_no === 'IMS-3' && r.status === 'missing_in_books');
    const rDup = res.rows.find((r) => r.status === 'duplicate');

    assert.equal(r1?.ims.action, 'accept');
    assert.equal(r1?.portal?.ims_action_in_file, 'accept');
    assert.equal(r2?.ims.action, 'pending');
    assert.match(r2?.ims.reason ?? '', /reject or keep pending/i);
    assert.equal(r3?.ims.action, 'pending');
    assert.match(r3?.ims.reason ?? '', /keep pending or reject/i);
    assert.equal(rDup?.ims.action, 'reject');

    assert.equal(res.summary.ims_accept, 1);
    assert.equal(res.summary.ims_reject, 1);
    assert.equal(res.summary.ims_pending, 2);
  });
});

describe('ITC time limits (s.16(4) and 180-day rule 37)', () => {
  it('itcClaimDeadline is 30 Nov following the invoice FY', async () => {
    const { itcClaimDeadline, itc180DayReversal } = await import('./gstRecon.ts');
    assert.equal(itcClaimDeadline('2026-12-05'), '2027-11-30');
    assert.equal(itcClaimDeadline('2027-03-31'), '2027-11-30');
    assert.equal(itcClaimDeadline('2027-04-01'), '2028-11-30');
    assert.equal(itcClaimDeadline(''), '');
    // 180 days from 2026-12-05 is 2027-06-03; unpaid after that = reversal.
    const due = itc180DayReversal('2026-12-05', '2027-06-04', false);
    assert.equal(due.reversal_due_date, '2027-06-03');
    assert.equal(due.days_outstanding, 181);
    assert.equal(due.reversal_required, true);
    assert.equal(itc180DayReversal('2026-12-05', '2027-06-03', false).reversal_required, false);
    assert.equal(itc180DayReversal('2026-12-05', '2027-12-01', true).reversal_required, false);
  });

  it('reconcile warns when s.16(4) ITC deadline has passed for the period', () => {
    const old = portal({ invoice_no: 'OLD-1', invoice_date: '2025-06-10', taxable_value: 10000, igst: 1800 });
    const late = reconcile([old], [], { period_to: '2026-12' });
    assert.ok(late.rows[0].checks.some((c) => /16\(4\)/.test(c)), late.rows[0].checks.join('; '));
    const inTime = reconcile([old], [], { period_to: '2026-11' });
    assert.ok(!inTime.rows[0].checks.some((c) => /16\(4\)/.test(c)));
  });
});
