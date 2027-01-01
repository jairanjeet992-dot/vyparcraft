import { getCompanyRegistrationType, getEwayThreshold, isEinvoiceEnabled, isEwayEnabled, isValidGstin, round2 } from './gstEngine.ts';
import type { BankStatementEntry, Company, GstScrutinyCheck, Invoice, InvoiceItem, Party } from '../src/types.ts';

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function normalizeBankDate(raw: string): string {
  const mIso = raw.match(/^(\d{4})[-/](\d{2})[-/](\d{2})$/);
  if (mIso) return `${mIso[1]}-${mIso[2]}-${mIso[3]}`;
  const mDmy = raw.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  if (mDmy) return `${mDmy[3]}-${mDmy[2]}-${mDmy[1]}`;
  return new Date().toISOString().slice(0, 10);
}

/** Convert extracted bank statement PDF text lines into normalized Date,Description,Debit,Credit CSV. */
export function extractBankCsvFromRawText(rawText: string): string {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const csvRows: string[] = ['Date,Description,Debit,Credit'];

  for (const line of lines) {
    const dateMatch = line.match(/\b(\d{4}[-/]\d{2}[-/]\d{2}|\d{2}[-/]\d{2}[-/]\d{4})\b/);
    if (!dateMatch) continue;
    const date = normalizeBankDate(dateMatch[1]);
    const rest = line.replace(dateMatch[0], '').trim();
    const numMatches = [...rest.matchAll(/(?:₹|Rs\.?\s*)?([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(Dr|Cr)?/gi)]
      .map((m) => ({
        val: Number(m[1].replace(/,/g, '')),
        tag: (m[2] || '').toUpperCase(),
        raw: m[0],
        idx: m.index ?? 0,
      }))
      .filter((n) => Number.isFinite(n.val) && n.val > 0);
    if (numMatches.length === 0) continue;

    // Strip trailing balance if 3+ numbers appear on a line (Debit, Credit, Balance) or (Amount, Balance)
    const firstNumIdx = numMatches[0].idx;
    const desc = rest
      .slice(0, firstNumIdx)
      .replace(/["|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || 'Bank Statement Entry';

    let debit = 0;
    let credit = 0;
    const tagged = numMatches.find((n) => n.tag === 'DR' || n.tag === 'CR');
    if (tagged) {
      if (tagged.tag === 'CR') credit = tagged.val;
      else debit = tagged.val;
    } else if (numMatches.length >= 3) {
      // Common 3-column bank statement: Debit, Credit, Balance
      debit = numMatches[0].val;
      credit = numMatches[1].val;
    } else {
      const amt = numMatches[0].val;
      if (/\b(cr|credit|deposit|receipt|neft\s*in|imps\s*in|upi\s*rec|interest)\b/i.test(rest)) {
        credit = amt;
      } else {
        debit = amt;
      }
    }
    if (debit === 0 && credit === 0) continue;
    csvRows.push(`${date},"${desc.replace(/"/g, '""')}",${debit},${credit}`);
  }
  return csvRows.join('\n');
}

export function categorizeBankStatementCsv(csvText: string): BankStatementEntry[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];

  const firstLower = lines[0].toLowerCase();
  const startIdx = firstLower.includes('date') || firstLower.includes('description') || firstLower.includes('narration') ? 1 : 0;

  const entries: BankStatementEntry[] = [];
  for (let i = startIdx; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    if (cols.length < 3) continue;
    const date = cols[0] || new Date().toISOString().slice(0, 10);
    const description = cols[1] || 'Bank Transaction';
    const debit = round2(Math.abs(Number((cols[2] || '0').replace(/[^0-9.-]/g, '')) || 0));
    const credit = round2(Math.abs(Number((cols[3] || '0').replace(/[^0-9.-]/g, '')) || 0));
    if (debit === 0 && credit === 0) continue;

    const desc = description.toLowerCase();
    let suggested = 'Other Expense';
    let targetType: 'expense' | 'payment_in' | 'payment_out' = 'expense';

    if (credit > 0) {
      targetType = 'payment_in';
      if (desc.includes('upi') || desc.includes('neft') || desc.includes('imps') || desc.includes('rtgs')) {
        suggested = 'Customer Receipt';
      } else if (desc.includes('interest')) {
        suggested = 'Bank Interest Income';
      } else {
        suggested = 'Customer Receipt';
      }
    } else {
      if (desc.includes('rent') || desc.includes('lease')) suggested = 'Office Rent';
      else if (desc.includes('salary') || desc.includes('payroll') || desc.includes('wages')) suggested = 'Staff Salary';
      else if (desc.includes('airtel') || desc.includes('jio') || desc.includes('bescom') || desc.includes('electric') || desc.includes('internet'))
        suggested = 'Electricity & Internet';
      else if (desc.includes('gst') || desc.includes('challan') || desc.includes('tax') || desc.includes('tds'))
        suggested = 'GST / Statutory Tax';
      else if (desc.includes('charge') || desc.includes('fee') || desc.includes('sms')) suggested = 'Bank Charges';
      else if (desc.includes('courier') || desc.includes('freight') || desc.includes('transport')) suggested = 'Courier & Freight';
      else if (desc.includes('vendor') || desc.includes('supplier') || desc.includes('traders') || desc.includes('payout')) {
        suggested = 'Vendor Payout';
        targetType = 'payment_out';
      }
    }

    entries.push({
      row_no: entries.length + 1,
      date,
      description,
      debit,
      credit,
      suggested_category: suggested,
      target_type: targetType,
    });
  }
  return entries;
}

export interface ParsedBulkInvoiceRow {
  invoice_no: string;
  invoice_date: string;
  doc_type: 'sale' | 'purchase';
  party_name: string;
  party_gstin: string;
  place_of_supply: string;
  item_name: string;
  hsn_sac: string;
  qty: number;
  rate: number;
  gst_rate: number;
  warnings: string[];
}

export function parseBulkInvoiceCsv(csvText: string, defaultPos: string): ParsedBulkInvoiceRow[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];
  const startIdx = lines[0].toLowerCase().includes('invoice') ? 1 : 0;

  const rows: ParsedBulkInvoiceRow[] = [];
  for (let i = startIdx; i < lines.length; i++) {
    const c = splitCsvLine(lines[i]);
    if (c.length < 9) continue;
    const gstin = (c[4] || '').toUpperCase();
    const pos = c[5] || (gstin.length >= 2 ? gstin.slice(0, 2) : defaultPos);
    const docRaw = (c[2] || 'sale').toLowerCase();
    const hsn = (c[7] || '').trim();
    rows.push({
      invoice_no: c[0] || `BULK-${i}`,
      invoice_date: c[1] || new Date().toISOString().slice(0, 10),
      doc_type: docRaw === 'purchase' ? 'purchase' : 'sale',
      party_name: c[3] || 'Cash Party',
      party_gstin: gstin,
      place_of_supply: pos,
      item_name: c[6] || 'Goods / Service',
      hsn_sac: hsn,
      qty: Number(c[8]) || 1,
      rate: Number(c[9]) || 0,
      gst_rate: Number(c[10] ?? 18),
      warnings: hsn ? [] : ['HSN/SAC is missing in the sheet — left blank (not guessed). Please fill the correct HSN before posting.'],
    });
  }
  return rows;
}

export function runGstScrutiny(
  company: Company,
  invoices: Array<Invoice & { party?: Party; items: InvoiceItem[] }>,
): { score: number; checks: GstScrutinyCheck[] } {
  const checks: GstScrutinyCheck[] = [];
  const active = invoices.filter((i) => i.status !== 'cancelled' && i.status !== 'draft');
  const regType = getCompanyRegistrationType(company);
  const ewayEnabled = isEwayEnabled(company);
  const ewayThreshold = getEwayThreshold(company);
  const einvoiceOn = isEinvoiceEnabled(company);

  // 1. Company GSTIN check (not required for unregistered businesses)
  if (regType === 'regular' || regType === 'sez') {
    if (!company.gstin || !isValidGstin(company.gstin)) {
      checks.push({ code: 'COMP_GSTIN', title: 'Company GSTIN Format', severity: 'fail', detail: 'Active company GSTIN is missing or invalid for Regular/SEZ scheme.' });
    } else {
      checks.push({ code: 'COMP_GSTIN', title: 'Company GSTIN Format', severity: 'pass', detail: `Valid GSTIN ${company.gstin}` });
    }
  } else if (regType === 'unregistered') {
    checks.push({ code: 'COMP_GSTIN', title: 'Unregistered Business Status', severity: 'pass', detail: 'GSTIN and GST returns are not required for Unregistered businesses.' });
  }

  // 2. Registered party GSTIN check
  let badPartyGstins = 0;
  for (const inv of active) {
    if (inv.party?.gst_treatment === 'registered' && !isValidGstin(inv.party.gstin)) {
      badPartyGstins++;
      checks.push({ code: 'PARTY_GSTIN', title: 'Invalid Registered Party GSTIN', severity: 'fail', detail: `${inv.party.name} has invalid GSTIN "${inv.party.gstin || 'empty'}"`, ref: inv.invoice_no });
    }
  }
  if (badPartyGstins === 0) {
    checks.push({ code: 'PARTY_GSTIN', title: 'Party GSTIN Validation', severity: 'pass', detail: 'All registered party GSTINs match 15-character checksum format.' });
  }

  // 3. Place of Supply vs IGST / CGST+SGST consistency
  let posMismatches = 0;
  for (const inv of active) {
    const interstate = company.state_code !== inv.place_of_supply;
    const hasCgstSgst = inv.cgst_total + inv.sgst_total > 0;
    const hasIgst = inv.igst_total > 0;
    if ((interstate && hasCgstSgst) || (!interstate && hasIgst)) {
      posMismatches++;
      checks.push({ code: 'POS_TAX', title: 'Place of Supply vs Tax Type Mismatch', severity: 'fail', detail: `${inv.invoice_no}: ${interstate ? 'Interstate' : 'Intrastate'} supply has wrong CGST/SGST vs IGST split.`, ref: inv.invoice_no });
    }
  }
  if (posMismatches === 0) {
    checks.push({ code: 'POS_TAX', title: 'Place of Supply vs Tax Split', severity: 'pass', detail: 'All active invoices correctly split Intra-state CGST+SGST and Inter-state IGST.' });
  }

  // 4. HSN/SAC completeness
  let missingHsn = 0;
  for (const inv of active) {
    for (const line of inv.items) {
      if (!line.hsn_sac || line.hsn_sac.trim().length < 4) {
        missingHsn++;
        checks.push({ code: 'HSN_LEN', title: 'Missing or Short HSN/SAC (<4 digits)', severity: 'warn', detail: `${inv.invoice_no} item "${line.item_name}" has HSN "${line.hsn_sac || 'empty'}"`, ref: inv.invoice_no });
      }
    }
  }
  if (missingHsn === 0) {
    checks.push({ code: 'HSN_LEN', title: 'HSN / SAC Compliance', severity: 'pass', detail: 'All invoice line items include 4+ digit HSN/SAC codes.' });
  }

  // 5. E-Way Bill check (only when eway_enabled is ON, using company.eway_threshold)
  if (ewayEnabled) {
    let missingEwb = 0;
    for (const inv of active) {
      if (inv.doc_type === 'sale' && inv.grand_total >= ewayThreshold && !inv.eway_bill_no) {
        missingEwb++;
        checks.push({
          code: 'EWB_REQ',
          title: `E-Way Bill Missing (>= ₹${ewayThreshold.toLocaleString('en-IN')})`,
          severity: 'warn',
          detail: `${inv.invoice_no} total is ₹${inv.grand_total} without an E-Way Bill.`,
          ref: inv.invoice_no,
        });
      }
    }
    if (missingEwb === 0) {
      checks.push({
        code: 'EWB_REQ',
        title: 'E-Way Bill Threshold Check',
        severity: 'pass',
        detail: `No high-value sales (>= ₹${ewayThreshold.toLocaleString('en-IN')}) are missing E-Way Bills.`,
      });
    }
  }

  // 6. B2B E-Invoice IRN advisory — ONLY when einvoice_enabled is ON and regime allows e-invoicing
  if (einvoiceOn && regType !== 'composition' && regType !== 'unregistered') {
    let missingIrn = 0;
    for (const inv of active) {
      if (
        (inv.doc_type === 'sale' || inv.doc_type === 'credit_note' || inv.doc_type === 'debit_note') &&
        inv.party?.gstin &&
        isValidGstin(inv.party.gstin) &&
        !inv.irn
      ) {
        missingIrn++;
      }
    }
    checks.push({
      code: 'B2B_IRN',
      title: 'B2B E-Invoice IRN Coverage',
      severity: missingIrn > 0 ? 'warn' : 'pass',
      detail: missingIrn > 0
        ? `${missingIrn} B2B document(s) do not have an IRN saved yet (export JSON to IRP portal and enter IRN manually).`
        : 'All B2B outward documents have an IRN saved.',
    });
  }

  // 7. Ineligible ITC warning on Purchases (not applicable for composition / unregistered)
  if (regType === 'regular' || regType === 'sez') {
    const ineligibleItc = active.filter((i) => i.doc_type === 'purchase' && !(i.party?.gstin && isValidGstin(i.party.gstin)) && (i.cgst_total + i.sgst_total + i.igst_total > 0));
    checks.push({
      code: 'ITC_ELIG',
      title: 'Purchase ITC Eligibility (Rule 36)',
      severity: ineligibleItc.length > 0 ? 'warn' : 'pass',
      detail: ineligibleItc.length > 0 ? `${ineligibleItc.length} purchase bill(s) charge GST from unregistered/invalid-GSTIN suppliers (ITC blocked).` : 'All GST-charged purchase bills have valid supplier GSTINs.',
    });
  }

  const fails = checks.filter((c) => c.severity === 'fail').length;
  const warns = checks.filter((c) => c.severity === 'warn').length;
  const score = Math.max(0, Math.min(100, 100 - fails * 20 - warns * 8));
  return { score, checks };
}

export function answerTaxQuestion(
  question: string,
  company: Company,
  scrutiny: { score: number; checks: GstScrutinyCheck[] },
  netGstPayable: number,
  receivableTotal: number,
): string {
  const q = question.toLowerCase();
  const ewayThreshold = getEwayThreshold(company);
  const ewayOn = isEwayEnabled(company);
  const einvoiceOn = isEinvoiceEnabled(company);

  if (q.includes('payable') || q.includes('3b') || q.includes('liability')) {
    return `For **${company.name}** (${company.gstin || 'Unregistered'}), net GSTR-3B GST payable in cash for the active period is **₹${netGstPayable.toFixed(2)}** (after eligible ITC offset). Due date for monthly GSTR-3B is the **20th** of the following month.`;
  }
  if (q.includes('eway') || q.includes('e-way')) {
    if (!ewayOn) {
      return `E-Way Bill reminders are currently **disabled** in Compliance settings for **${company.name}**.`;
    }
    const ewbWarns = scrutiny.checks.filter((c) => c.code === 'EWB_REQ' && c.severity !== 'pass');
    return ewbWarns.length
      ? `Found **${ewbWarns.length}** invoice(s) >= ₹${ewayThreshold.toLocaleString('en-IN')} missing an E-Way Bill:\n${ewbWarns.map((w) => `- ${w.detail}`).join('\n')}`
      : `All active invoices >= ₹${ewayThreshold.toLocaleString('en-IN')} already have an E-Way Bill saved (or none cross the threshold).`;
  }
  if (q.includes('einvoice') || q.includes('e-invoice') || q.includes('irn')) {
    if (!einvoiceOn) {
      return `E-Invoicing is **disabled** for **${company.name}** in Compliance settings. No IRN warnings apply.`;
    }
    const irnCheck = scrutiny.checks.find((c) => c.code === 'B2B_IRN');
    return irnCheck ? irnCheck.detail : `E-Invoicing is enabled for **${company.name}**, and no pending B2B IRNs were flagged.`;
  }
  if (q.includes('scrutiny') || q.includes('error') || q.includes('health') || q.includes('audit') || q.includes('itc')) {
    const issues = scrutiny.checks.filter((c) => c.severity !== 'pass');
    return `Pre-Filing Health Score for **${company.name}**: **${scrutiny.score}/100**.\n${
      issues.length
        ? issues.map((i) => `- [${i.severity.toUpperCase()}] ${i.title}: ${i.detail}`).join('\n')
        : 'All automated GST checks passed!'
    }`;
  }
  if (q.includes('receivable') || q.includes('due') || q.includes('pending')) {
    return `Total unpaid customer receivables for **${company.name}** currently stand at **₹${receivableTotal.toFixed(2)}**. Check **Financial Reports → Sale Aging** for 0-30 / 31-60 / 61-90+ day buckets.`;
  }
  if (q.includes('194c') || q.includes('194j') || q.includes('tds') || q.includes('tcs')) {
    return `**Key TDS/TCS Rules:**\n- **Section 194C (Contractors):** 1% (Individual/HUF) or 2% (Company) above ₹30,000 single / ₹1,00,000 aggregate.\n- **Section 194J (Professional/Technical Fees):** 10% (2% for technical services) above ₹30,000.\n- **Section 206C(1H) / 194Q:** 0.1% on sale/purchase of goods exceeding ₹50 Lakh turnover/threshold.`;
  }
  if (q.includes('due date') || q.includes('gstr-1') || q.includes('calendar')) {
    return `**Standard Monthly GST Due Dates:**\n- **GSTR-1 (Outward Supplies):** 11th of next month (QRMP: 13th after quarter).\n- **GSTR-2B Auto-Drafted ITC:** Generated on 14th of next month.\n- **GSTR-3B (Tax Payment & Summary):** 20th of next month.`;
  }

  return `**${company.name} Live Snapshot:**\n- Compliance Health Score: **${scrutiny.score}/100**\n- Net GST Payable (GSTR-3B): **₹${netGstPayable.toFixed(2)}**\n- Open Receivables: **₹${receivableTotal.toFixed(2)}**\n\nAsk me about *"GST payable"*, *"missing E-Way bills"*, *"scrutiny / ITC errors"*, *"TDS 194C/194J"*, or *"GSTR-1 due dates"*.`;
}
