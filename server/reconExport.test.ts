import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { makeDoc, reconcile } from './gstRecon.ts';
import { buildXlsx, buildZip, crc32, excelSerial } from './xlsxWriter.ts';
import { readXlsxSheets } from './xlsxReader.ts';
import {
  buildAllVendorsZip,
  buildReconXlsx,
  buildVendorEmailTemplateXlsx,
  vendorEmailBody,
  vendorEmailSubject,
} from './reconExport.ts';
import {
  buildMimeMessage,
  isValidEmail,
  sendSmtpEmail,
  validateSmtpSettings,
  type SmtpSettings,
} from './smtp.ts';

const SUP = '29AABCN5544K1Z7';

function sampleResult() {
  const portal = [
    makeDoc({ source: 'portal', supplier_gstin: SUP, supplier_name: 'Acme Traders', invoice_no: 'INV/001', invoice_date: '2026-11-05', taxable_value: 10000, cgst: 900, sgst: 900 }),
    makeDoc({ source: 'portal', supplier_gstin: SUP, supplier_name: 'Acme Traders', invoice_no: 'INV-002', invoice_date: '2026-11-08', taxable_value: 5000, igst: 900 }),
  ];
  const books = [
    makeDoc({ source: 'books', supplier_gstin: SUP, supplier_name: 'Acme Traders', invoice_no: 'inv-1', invoice_date: '2026-11-05', taxable_value: 10000, cgst: 900, sgst: 900 }),
  ];
  return reconcile(portal, books, { period_from: '2026-11', period_to: '2026-11' });
}

const META = { company_name: 'Vinay Enterprises', company_gstin: '29ABCDE1234F1Z5', period_from: '2026-11', period_to: '2026-11', source_type: '2B' };

describe('xlsx writer', () => {
  it('round-trips through the reader with typed cells and multiple sheets', async () => {
    const xlsx = await buildXlsx([
      {
        name: 'Summary',
        headerRow: false,
        rows: [
          ['Metric', 'Value'],
          ['Matched', 42],
          ['Portal tax', { value: 12345.67, format: 'money' }],
          ['As of', { value: new Date(2026, 10, 5), format: 'date' }],
          ['Note', 'GST & <ITC> "check"'],
        ],
        columnWidths: [30, 18],
      },
      { name: 'Documents', rows: [['Invoice', 'Amount'], ['INV/001', 11800]] },
    ]);
    // ZIP signature
    assert.equal(xlsx[0], 0x50);
    assert.equal(xlsx[1], 0x4b);
    const sheets = await readXlsxSheets(xlsx);
    assert.deepEqual(sheets.map((s) => s.name), ['Summary', 'Documents']);
    assert.equal(sheets[0].rows[1][1], '42');
    assert.equal(sheets[0].rows[2][1], '12345.67');
    assert.equal(sheets[0].rows[3][1], String(excelSerial(new Date(2026, 10, 5))));
    assert.equal(sheets[0].rows[4][1], 'GST & <ITC> "check"');
    assert.equal(sheets[1].rows[1][0], 'INV/001');
    assert.equal(sheets[1].rows[1][1], '11800');
  });

  it('sanitises sheet names and builds plain zips', async () => {
    const zip = await buildZip([{ name: 'a.txt', data: 'hello' }]);
    assert.equal(zip[0], 0x50);
    assert.ok(crc32(new TextEncoder().encode('hello')) !== 0);
    const xlsx = await buildXlsx([{ name: 'Bad/Name:With*Chars?AndAVeryLongNameIndeed', rows: [['x']] }]);
    const sheets = await readXlsxSheets(xlsx);
    assert.ok(!/[\\/?*[\]:]/.test(sheets[0].name));
    assert.ok(sheets[0].name.length <= 31);
  });
});

describe('recon excel export', () => {
  it('full workbook has Summary, Documents and Vendor Summary', async () => {
    const xlsx = await buildReconXlsx('full', sampleResult(), META);
    const sheets = await readXlsxSheets(xlsx);
    assert.deepEqual(sheets.map((s) => s.name), ['Summary', 'Documents', 'Vendor Summary']);
    const docs = sheets[1].rows;
    assert.equal(docs[0][0], 'Status');
    assert.ok(docs.some((r) => r.includes('INV/001')));
    assert.ok(docs.some((r) => r[0] === 'Missing in PR'));
  });

  it('mismatches workbook excludes matched rows', async () => {
    const xlsx = await buildReconXlsx('mismatches', sampleResult(), META);
    const sheets = await readXlsxSheets(xlsx);
    const docs = sheets[1].rows.slice(1);
    assert.ok(docs.length >= 1);
    assert.ok(docs.every((r) => r[0] !== 'Matched'));
  });

  it('vendor workbook and all-vendors zip contain the vendor', async () => {
    const result = sampleResult();
    const xlsx = await buildReconXlsx('vendor', result, META, {}, SUP);
    const sheets = await readXlsxSheets(xlsx);
    assert.ok(sheets[0].rows.flat().includes(SUP));
    const zip = await buildAllVendorsZip(result, META);
    assert.equal(zip[0], 0x50);
    assert.ok(new TextDecoder().decode(zip).includes(`gst-recon-${SUP}.xlsx`));
  });

  it('manual overrides change exported status', async () => {
    const result = sampleResult();
    const missing = result.rows.find((r) => r.status === 'missing_in_books');
    assert.ok(missing);
    const xlsx = await buildReconXlsx('mismatches', result, META, { [missing.id]: 'matched' });
    const sheets = await readXlsxSheets(xlsx);
    assert.ok(!sheets[1].rows.slice(1).some((r) => r.includes('INV-002')));
  });

  it('builds a valid vendor email template Excel workbook', async () => {
    const xlsx = await buildVendorEmailTemplateXlsx([
      { supplier_gstin: SUP, supplier_name: 'Acme Traders', email: 'ap@acme.in' },
    ]);
    const sheets = await readXlsxSheets(xlsx);
    assert.equal(sheets[0].name, 'Vendor Emails');
    assert.deepEqual(sheets[0].rows[0], ['Supplier GSTIN', 'Supplier Name', 'Email']);
    assert.deepEqual(sheets[0].rows[1], [SUP, 'Acme Traders', 'ap@acme.in']);
  });
});

describe('vendor email content', () => {
  it('subject and body mention vendor, period and issues', () => {
    const result = sampleResult();
    assert.match(vendorEmailSubject(SUP, META), new RegExp(SUP));
    const body = vendorEmailBody(result, SUP, META);
    assert.match(body, /Acme Traders/);
    assert.match(body, /INV-002/);
    assert.match(body, /Input Tax Credit/);
  });
});

describe('smtp settings + mime', () => {
  const settings: SmtpSettings = {
    host: 'smtp.gmail.com', port: 587, security: 'starttls',
    username: 'me@gmail.com', password: 'app-password',
    from_name: 'Vinay Enterprises', from_email: 'me@gmail.com',
  };

  it('validates settings and emails', () => {
    assert.deepEqual(validateSmtpSettings(settings), []);
    assert.ok(validateSmtpSettings({ ...settings, host: '' }).length > 0);
    assert.ok(validateSmtpSettings({ ...settings, port: 99999 }).length > 0);
    assert.ok(validateSmtpSettings({ ...settings, from_email: 'nope' }).length > 0);
    assert.ok(isValidEmail('vendor@example.com'));
    assert.ok(!isValidEmail('vendor@'));
  });

  it('builds multipart MIME with base64 attachment', () => {
    const mime = buildMimeMessage(settings, {
      to: 'vendor@example.com',
      subject: 'GST reconciliation differences — 29AABCN5544K1Z7',
      text: 'Dear Acme,\nPlease check.',
      attachments: [{ filename: 'gst-recon.xlsx', content: new Uint8Array([0x50, 0x4b, 3, 4]), content_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }],
    }, 'testseed');
    assert.match(mime, /From: Vinay Enterprises <me@gmail\.com>/);
    assert.match(mime, /To: vendor@example\.com/);
    assert.match(mime, /Subject: =\?UTF-8\?B\?/); // em dash forces encoded-word
    assert.match(mime, /multipart\/mixed; boundary="vyparcraft_testseed_/);
    assert.match(mime, /Content-Disposition: attachment; filename="gst-recon\.xlsx"/);
    assert.match(mime, /UEsDBA==/); // base64 of PK\x03\x04
  });

  it('sends through a fake SMTP server with AUTH LOGIN', async () => {
    const received: string[] = [];
    let dataMode = false;
    const server = net.createServer((socket) => {
      socket.setEncoding('utf8');
      socket.write('220 fake ESMTP\r\n');
      let buf = '';
      socket.on('data', (chunk: string) => {
        buf += chunk;
        for (;;) {
          const idx = buf.indexOf('\r\n');
          if (idx < 0) break;
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          received.push(line);
          if (dataMode) {
            if (line === '.') {
              dataMode = false;
              socket.write('250 OK queued\r\n');
            }
            continue;
          }
          if (line.startsWith('EHLO')) socket.write('250-fake\r\n250 AUTH LOGIN PLAIN\r\n');
          else if (line === 'AUTH LOGIN') socket.write('334 VXNlcm5hbWU6\r\n');
          else if (line === Buffer.from('me@gmail.com').toString('base64')) socket.write('334 UGFzc3dvcmQ6\r\n');
          else if (line === Buffer.from('app-password').toString('base64')) socket.write('235 Authentication successful\r\n');
          else if (line.startsWith('MAIL FROM')) socket.write('250 OK\r\n');
          else if (line.startsWith('RCPT TO')) socket.write('250 OK\r\n');
          else if (line === 'DATA') {
            dataMode = true;
            socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
          } else if (line === 'QUIT') {
            socket.write('221 Bye\r\n');
            socket.end();
          } else socket.write('250 OK\r\n');
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as net.AddressInfo).port;
    try {
      await sendSmtpEmail(
        { ...settings, host: '127.0.0.1', port, security: 'none' },
        {
          to: 'vendor@example.com',
          subject: 'GST recon',
          text: 'Hello vendor',
          attachments: [{ filename: 'report.xlsx', content: new Uint8Array([1, 2, 3]) }],
        },
      );
    } finally {
      server.close();
    }
    const transcript = received.join('\n');
    assert.match(transcript, /AUTH LOGIN/);
    assert.match(transcript, /MAIL FROM:<me@gmail\.com>/);
    assert.match(transcript, /RCPT TO:<vendor@example\.com>/);
    assert.match(transcript, /filename="report\.xlsx"/);
  });

  it('rejects invalid recipient before connecting', async () => {
    await assert.rejects(
      () => sendSmtpEmail(settings, { to: 'not-an-email', subject: 'x', text: 'y' }),
      /Invalid recipient/,
    );
  });
});
