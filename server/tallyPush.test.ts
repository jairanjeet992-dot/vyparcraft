// Tally direct push tests — a local mock HTTP server stands in for
// TallyPrime's XML interface on port 9000. No real Tally needed.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  InMemoryTallyPushLogStore,
  buildListCompaniesXml,
  listCompanies,
  normalizeTallyUrl,
  parseTallyCompanies,
  parseTallyImportResponse,
  pushMasters,
  pushVouchers,
  pushXml,
  testConnection,
  voucherFingerprint,
} from './tallyPush.ts';
import { buildTallyVouchersXml, invoiceToTallyVoucher } from './tally.ts';

interface CapturedRequest {
  method: string;
  url: string;
  contentType: string;
  body: string;
}

async function withMockTally(
  handler: (req: CapturedRequest, res: ServerResponse) => void,
  run: (url: string, requests: CapturedRequest[]) => Promise<void>,
): Promise<void> {
  const requests: CapturedRequest[] = [];
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      const captured: CapturedRequest = {
        method: req.method || '',
        url: req.url || '',
        contentType: String(req.headers['content-type'] || ''),
        body: Buffer.concat(chunks).toString('utf8'),
      };
      requests.push(captured);
      handler(captured, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`, requests);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function replyXml(res: ServerResponse, body: string, status = 200): void {
  res.writeHead(status, { 'Content-Type': 'text/xml; charset=utf-8' });
  res.end(body);
}

const IMPORT_OK = `<?xml version="1.0" encoding="UTF-8"?>
<RESPONSE>
  <CREATED>3</CREATED><ALTERED>1</ALTERED><DELETED>0</DELETED>
  <LASTVCHID>42</LASTVCHID><LASTMID>7</LASTMID><COMBINED>0</COMBINED>
  <IGNORED>0</IGNORED><ERRORS>0</ERRORS><CANCELLED>0</CANCELLED><EXCEPTIONS>0</EXCEPTIONS>
</RESPONSE>`;

const COMPANIES_XML = `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE><HEADER><VERSION>1</VERSION><STATUS>1</STATUS></HEADER>
<BODY><DATA><COLLECTION>
  <COMPANY NAME="Sample Traders &amp; Co"><NAME TYPE="String">Sample Traders &amp; Co</NAME></COMPANY>
  <COMPANY><NAME.LIST><NAME>Second Firm</NAME></NAME.LIST></COMPANY>
  <COMPANY NAME="Sample Traders &amp; Co"><NAME TYPE="String">Sample Traders &amp; Co</NAME></COMPANY>
</COLLECTION></DATA></BODY></ENVELOPE>`;

const SALE_XML = buildTallyVouchersXml('Sample Traders', [
  invoiceToTallyVoucher({
    invoice_no: 'INV-1',
    doc_type: 'sale',
    invoice_date: '2026-12-05',
    party_name: 'Kaveri Retail',
    subtotal: 10000,
    cgst_total: 900,
    sgst_total: 900,
    igst_total: 0,
    cess_total: 0,
    grand_total: 11800,
    items: [{ item_name: 'Thermal Printer', qty: 2, rate: 5000, taxable_value: 10000 }],
  }),
]);

describe('normalizeTallyUrl', () => {
  it('defaults to http://localhost:9000 and accepts scheme-less LAN addresses', () => {
    assert.deepEqual(normalizeTallyUrl(), { ok: true, url: 'http://localhost:9000' });
    assert.deepEqual(normalizeTallyUrl(''), { ok: true, url: 'http://localhost:9000' });
    assert.deepEqual(normalizeTallyUrl('192.168.1.5:9000/'), { ok: true, url: 'http://192.168.1.5:9000' });
    assert.deepEqual(normalizeTallyUrl('http://tally-pc:9000'), { ok: true, url: 'http://tally-pc:9000' });
    assert.deepEqual(normalizeTallyUrl('https://10.0.0.9:9443'), { ok: true, url: 'https://10.0.0.9:9443' });
  });

  it('rejects non-http schemes, credentials, query strings and public hosts by default', () => {
    assert.equal(normalizeTallyUrl('ftp://localhost:9000').ok, false);
    assert.equal(normalizeTallyUrl('http://user:pass@localhost:9000').ok, false);
    assert.equal(normalizeTallyUrl('http://localhost:9000/?x=1').ok, false);
    assert.equal(normalizeTallyUrl('http://8.8.8.8:9000').ok, false);
    assert.equal(normalizeTallyUrl('http://example.com:9000').ok, false);
    assert.deepEqual(normalizeTallyUrl('http://example.com:9000', { allowPublicHosts: true }), {
      ok: true,
      url: 'http://example.com:9000',
    });
  });
});

describe('parseTallyImportResponse / parseTallyCompanies', () => {
  it('parses RESPONSE and IMPORTRESULT count shapes, null for non-import bodies', () => {
    const counts = parseTallyImportResponse(IMPORT_OK);
    assert.equal(counts?.created, 3);
    assert.equal(counts?.altered, 1);
    assert.equal(counts?.errors, 0);
    assert.equal(counts?.lastVchId, '42');

    const wrapped = parseTallyImportResponse(
      '<ENVELOPE><BODY><DATA><IMPORTRESULT><CREATED>1</CREATED><ALTERED>0</ALTERED>' +
        '<ERRORS>0</ERRORS><EXCEPTIONS>0</EXCEPTIONS></IMPORTRESULT></DATA></BODY></ENVELOPE>',
    );
    assert.equal(wrapped?.created, 1);
    assert.equal(parseTallyImportResponse('<html>hello</html>'), null);
  });

  it('parses company names (attribute, NAME.LIST, entities) without duplicates', () => {
    assert.deepEqual(parseTallyCompanies(COMPANIES_XML), ['Sample Traders & Co', 'Second Firm']);
    assert.deepEqual(parseTallyCompanies('<ENVELOPE><BODY><COMPANYNAME>Flat Co</COMPANYNAME></BODY></ENVELOPE>'), [
      'Flat Co',
    ]);
    assert.ok(buildListCompaniesXml().includes('<ID>List of Companies</ID>'));
  });
});

describe('pushXml against a mock Tally server', () => {
  it('POSTs the envelope and parses a success reply', async () => {
    await withMockTally(
      (_req, res) => replyXml(res, IMPORT_OK),
      async (url, requests) => {
        const result = await pushXml(url, SALE_XML);
        assert.equal(result.status, 'ok');
        assert.equal(result.ok, true);
        assert.equal(result.created, 3);
        assert.equal(result.altered, 1);
        assert.equal(result.errors, 0);
        assert.equal(result.httpStatus, 200);
        assert.equal(requests.length, 1);
        assert.equal(requests[0].method, 'POST');
        assert.match(requests[0].contentType, /text\/xml/);
        assert.ok(requests[0].body.includes('<VOUCHERNUMBER>INV-1</VOUCHERNUMBER>'));
        assert.ok(requests[0].body.includes('<SVCURRENTCOMPANY>Sample Traders</SVCURRENTCOMPANY>'));
      },
    );
  });

  it('reports LINEERROR replies as tally_error with the decoded message', async () => {
    const body =
      '<RESPONSE><CREATED>0</CREATED><ALTERED>0</ALTERED><ERRORS>1</ERRORS><EXCEPTIONS>0</EXCEPTIONS>' +
      '<LINEERROR>Ledger &apos;Kaveri &amp; Co&apos; does not exist</LINEERROR></RESPONSE>';
    await withMockTally(
      (_req, res) => replyXml(res, body),
      async (url) => {
        const result = await pushXml(url, SALE_XML);
        assert.equal(result.status, 'tally_error');
        assert.equal(result.ok, false);
        assert.equal(result.errors, 1);
        assert.deepEqual(result.lineErrors, ["Ledger 'Kaveri & Co' does not exist"]);
        assert.match(result.message, /does not exist/);
      },
    );
  });

  it('treats partial success (created + exceptions) as tally_error but keeps counts', async () => {
    const body =
      '<RESPONSE><CREATED>2</CREATED><ALTERED>0</ALTERED><ERRORS>0</ERRORS><EXCEPTIONS>1</EXCEPTIONS></RESPONSE>';
    await withMockTally(
      (_req, res) => replyXml(res, body),
      async (url) => {
        const result = await pushXml(url, SALE_XML);
        assert.equal(result.status, 'tally_error');
        assert.equal(result.created, 2);
        assert.equal(result.exceptions, 1);
      },
    );
  });

  it('reports a non-Tally 200 reply as tally_error, never as ok', async () => {
    await withMockTally(
      (_req, res) => replyXml(res, '<html><body>some other server</body></html>'),
      async (url) => {
        const result = await pushXml(url, SALE_XML);
        assert.equal(result.status, 'tally_error');
        assert.match(result.message, /not a Tally import result/);
      },
    );
  });

  it('reports HTTP 500 as http_error', async () => {
    await withMockTally(
      (_req, res) => replyXml(res, 'Internal Server Error', 500),
      async (url) => {
        const result = await pushXml(url, SALE_XML);
        assert.equal(result.status, 'http_error');
        assert.equal(result.httpStatus, 500);
      },
    );
  });

  it('reports a closed port (Tally off) as tally_off with ECONNREFUSED', async () => {
    // Bind a port, learn its number, then close it so nothing listens there.
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const { port } = probe.address() as AddressInfo;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    const result = await pushXml(`http://127.0.0.1:${port}`, SALE_XML, { timeoutMs: 2000 });
    assert.equal(result.status, 'tally_off');
    assert.equal(result.errorCode, 'ECONNREFUSED');
    assert.match(result.message, /Connection refused/);
  });

  it('times out as tally_off when Tally does not answer in time', async () => {
    await withMockTally(
      (_req, res) => {
        const timer = setTimeout(() => replyXml(res, IMPORT_OK), 1000);
        timer.unref();
      },
      async (url) => {
        const result = await pushXml(url, SALE_XML, { timeoutMs: 100 });
        assert.equal(result.status, 'tally_off');
        assert.match(result.message, /timeout/);
      },
    );
  });

  it('sends nothing for invalid XML or an invalid/public URL', async () => {
    await withMockTally(
      (_req, res) => replyXml(res, IMPORT_OK),
      async (url, requests) => {
        const badXml = await pushXml(url, 'not xml at all');
        assert.equal(badXml.status, 'invalid_xml');
        const badUrl = await pushXml('ftp://localhost:9000', SALE_XML);
        assert.equal(badUrl.status, 'invalid_url');
        const publicUrl = await pushXml('http://8.8.8.8:9000', SALE_XML);
        assert.equal(publicUrl.status, 'invalid_url');
        assert.equal(requests.length, 0);
      },
    );
  });

  it('pushVouchers / pushMasters reuse the tally.ts envelope builders', async () => {
    await withMockTally(
      (_req, res) => replyXml(res, IMPORT_OK),
      async (url, requests) => {
        const vch = await pushVouchers(url, 'Sample Traders', [
          invoiceToTallyVoucher({
            invoice_no: 'INV-9',
            doc_type: 'sale',
            invoice_date: '2026-12-06',
            party_name: 'Kaveri Retail',
            subtotal: 1000,
            cgst_total: 90,
            sgst_total: 90,
            igst_total: 0,
            cess_total: 0,
            grand_total: 1180,
          }),
        ]);
        assert.equal(vch.status, 'ok');
        assert.ok(requests[0].body.includes('<REPORTNAME>Vouchers</REPORTNAME>'));
        assert.ok(requests[0].body.includes('<VOUCHERNUMBER>INV-9</VOUCHERNUMBER>'));

        const masters = await pushMasters(
          url,
          'Sample Traders',
          [{ name: 'Kaveri Retail', type: 'customer', gstin: '29AABCK4321L1ZG', state_name: 'Karnataka' }],
          [{ name: 'Thermal Printer', hsn_sac: '8443', unit: 'PCS', gst_rate: 18 }],
        );
        assert.equal(masters.status, 'ok');
        assert.ok(requests[1].body.includes('<REPORTNAME>All Masters</REPORTNAME>'));
        assert.ok(requests[1].body.includes('<PARTYGSTIN>29AABCK4321L1ZG</PARTYGSTIN>'));
        assert.ok(requests[1].body.includes('<STOCKITEM NAME="Thermal Printer"'));
      },
    );
  });
});

describe('listCompanies / testConnection against a mock Tally server', () => {
  it('lists open companies and sends the List of Companies request', async () => {
    await withMockTally(
      (_req, res) => replyXml(res, COMPANIES_XML),
      async (url, requests) => {
        const result = await listCompanies(url);
        assert.equal(result.status, 'ok');
        assert.deepEqual(result.companies, ['Sample Traders & Co', 'Second Firm']);
        assert.ok(requests[0].body.includes('<ID>List of Companies</ID>'));
        assert.ok(requests[0].body.includes('<TYPE>Company</TYPE>'));
      },
    );
  });

  it('testConnection is ok with zero companies when Tally answers but none is open', async () => {
    await withMockTally(
      (_req, res) =>
        replyXml(res, '<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA><COLLECTION/></DATA></BODY></ENVELOPE>'),
      async (url) => {
        const result = await testConnection(url);
        assert.equal(result.status, 'ok');
        assert.deepEqual(result.companies, []);
        assert.match(result.message, /no company is open/);
      },
    );
  });

  it('testConnection distinguishes tally_off and non-Tally replies', async () => {
    await withMockTally(
      (_req, res) => replyXml(res, '<html>router admin page</html>'),
      async (url) => {
        const notTally = await testConnection(url);
        assert.equal(notTally.status, 'tally_error');
      },
    );

    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const { port } = probe.address() as AddressInfo;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    const off = await testConnection(`http://127.0.0.1:${port}`, { timeoutMs: 2000 });
    assert.equal(off.status, 'tally_off');
    assert.equal(off.errorCode, 'ECONNREFUSED');
  });
});

describe('voucher duplicate protection', () => {
  const makeVoucher = (no: string, total = 1180) =>
    invoiceToTallyVoucher({
      invoice_no: no,
      doc_type: 'sale',
      invoice_date: '2026-12-06',
      party_name: 'Kaveri Retail',
      subtotal: total / 1.18,
      cgst_total: total - total / 1.18 > 0 ? (total - total / 1.18) / 2 : 0,
      sgst_total: total - total / 1.18 > 0 ? (total - total / 1.18) / 2 : 0,
      igst_total: 0,
      cess_total: 0,
      grand_total: total,
    });

  it('fingerprint is stable for identical content and changes with amount', () => {
    const a = makeVoucher('INV-F1');
    const b = makeVoucher('INV-F1');
    assert.equal(voucherFingerprint('Sample Traders', a), voucherFingerprint('Sample Traders', b));
    assert.notEqual(
      voucherFingerprint('Sample Traders', a),
      voucherFingerprint('Sample Traders', makeVoucher('INV-F1', 2360)),
    );
    assert.notEqual(
      voucherFingerprint('Sample Traders', a),
      voucherFingerprint('Other Traders', a),
    );
  });

  it('same voucher pushed again is skipped as duplicate, nothing re-sent', async () => {
    const pushLog = new InMemoryTallyPushLogStore();
    await withMockTally(
      (_req, res) => replyXml(res, IMPORT_OK),
      async (url, requests) => {
        const first = await pushVouchers(url, 'Sample Traders', [makeVoucher('INV-D1')], { pushLog });
        assert.equal(first.ok, true);
        assert.equal(first.voucherOutcomes[0].status, 'pushed');
        assert.equal(requests.length, 1);
        assert.equal(pushLog.entries().length, 1);
        assert.equal(pushLog.entries()[0].remoteId, '42');

        const retry = await pushVouchers(url, 'Sample Traders', [makeVoucher('INV-D1')], { pushLog });
        assert.equal(retry.ok, true);
        assert.equal(requests.length, 1, 'retry must not send the voucher again');
        assert.equal(retry.skippedDuplicates.length, 1);
        assert.equal(retry.skippedDuplicates[0].voucherNumber, 'INV-D1');
        assert.match(retry.skippedDuplicates[0].reason, /already pushed/);
        assert.match(retry.message, /duplicate\(s\) skipped/);

        // Force re-push is the explicit escape hatch.
        const forced = await pushVouchers(url, 'Sample Traders', [makeVoucher('INV-D1')], {
          pushLog,
          forceRepush: true,
        });
        assert.equal(forced.voucherOutcomes[0].status, 'pushed');
        assert.equal(requests.length, 2);
      },
    );
  });

  it('duplicate inside one batch is sent only once', async () => {
    const pushLog = new InMemoryTallyPushLogStore();
    await withMockTally(
      (_req, res) => replyXml(res, IMPORT_OK),
      async (url, requests) => {
        const v = makeVoucher('INV-D2');
        const result = await pushVouchers(url, 'Sample Traders', [v, v], { pushLog });
        assert.equal(requests.length, 1);
        assert.deepEqual(result.voucherOutcomes.map((o) => o.status), ['pushed', 'skipped_duplicate']);
      },
    );
  });

  it('one voucher fails, one succeeds: failed list names the voucher and why; retry only re-sends the failed one', async () => {
    const pushLog = new InMemoryTallyPushLogStore();
    const failBody =
      '<RESPONSE><CREATED>0</CREATED><ALTERED>0</ALTERED><ERRORS>1</ERRORS><EXCEPTIONS>0</EXCEPTIONS>' +
      '<LINEERROR>Ledger does not exist</LINEERROR></RESPONSE>';
    await withMockTally(
      (req, res) => replyXml(res, req.body.includes('INV-BAD') ? failBody : IMPORT_OK),
      async (url, requests) => {
        const result = await pushVouchers(
          url,
          'Sample Traders',
          [makeVoucher('INV-GOOD'), makeVoucher('INV-BAD')],
          { pushLog },
        );
        assert.equal(result.ok, false);
        assert.equal(requests.length, 2);
        assert.equal(result.failedVouchers.length, 1);
        assert.equal(result.failedVouchers[0].voucherNumber, 'INV-BAD');
        assert.match(result.failedVouchers[0].reason, /Ledger does not exist/);
        assert.equal(result.voucherOutcomes.find((o) => o.voucherNumber === 'INV-GOOD')?.status, 'pushed');

        const retry = await pushVouchers(
          url,
          'Sample Traders',
          [makeVoucher('INV-GOOD'), makeVoucher('INV-BAD')],
          { pushLog },
        );
        assert.equal(requests.length, 3, 'only the failed voucher is re-sent');
        assert.ok(requests[2].body.includes('INV-BAD'));
        assert.equal(retry.skippedDuplicates[0].voucherNumber, 'INV-GOOD');
        assert.equal(retry.failedVouchers[0].voucherNumber, 'INV-BAD');
      },
    );
  });

  it('timeout marks the voucher uncertain; retry warns and does not re-send', async () => {
    const pushLog = new InMemoryTallyPushLogStore();
    let calls = 0;
    await withMockTally(
      (_req, res) => {
        calls++;
        if (calls === 1) {
          const timer = setTimeout(() => replyXml(res, IMPORT_OK), 1000);
          timer.unref();
        } else {
          replyXml(res, IMPORT_OK);
        }
      },
      async (url, requests) => {
        const first = await pushVouchers(url, 'Sample Traders', [makeVoucher('INV-T1')], {
          pushLog,
          timeoutMs: 100,
        });
        assert.equal(first.ok, false);
        assert.equal(first.voucherOutcomes[0].status, 'uncertain');
        assert.equal(first.failedVouchers[0].voucherNumber, 'INV-T1');
        assert.equal(pushLog.entries()[0].status, 'uncertain');

        const retry = await pushVouchers(url, 'Sample Traders', [makeVoucher('INV-T1')], { pushLog });
        assert.equal(requests.length, 1, 'uncertain voucher must not be re-sent automatically');
        assert.equal(retry.voucherOutcomes[0].status, 'skipped_uncertain');
        assert.match(retry.voucherOutcomes[0].reason, /may already exist in Tally/);

        const forced = await pushVouchers(url, 'Sample Traders', [makeVoucher('INV-T1')], {
          pushLog,
          forceRepush: true,
        });
        assert.equal(forced.voucherOutcomes[0].status, 'pushed');
        assert.equal(requests.length, 2);
      },
    );
  });
});
