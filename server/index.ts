import express from 'express';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { db, logAudit, seedDemoData } from './db.ts';
import {
  INDIAN_STATES,
  buildEInvoiceJson,
  buildGstReturnSummary,
  canGenerateEInvoice,
  computeInvoiceTax,
  getCompanyRegistrationType,
  isEinvoiceEnabled,
  isEwayEnabled,
  isValidIrn,
} from './gstEngine.ts';
import { buildGstr1PortalJson, type Gstr1PortalDoc } from './gstr1Portal.ts';
import {
  buildGstr7aTable7,
  buildRcmSelfInvoiceJson,
  classifyExportOfServices,
  classifyRcmSelfInvoice,
  validateConsolidatedEwayBillNo,
  validateEwayBillNo,
  type RcmSupplyType,
} from './gst2027.ts';
import {
  answerTaxQuestion,
  categorizeBankStatementCsv,
  extractBankCsvFromRawText,
  parseBulkInvoiceCsv,
  runGstScrutiny,
} from './caAutomation.ts';
import {
  extractTextFromImageBuffer,
  extractTextFromPdfBuffer,
  parsePurchaseBillText,
} from './ocrEngine.ts';
import { makeDoc, normalizeInvoiceNo, reconcile, type ReconDoc, type ReconMode, type ReconResult } from './gstRecon.ts';
import {
  buildAllVendorsZip,
  buildReconXlsx,
  buildVendorEmailTemplateXlsx,
  vendorEmailBody,
  vendorEmailSubject,
  type ManualOverrides,
  type ReconExportMeta,
} from './reconExport.ts';
import {
  SMTP_PRESETS,
  isValidEmail,
  sendSmtpEmail,
  validateSmtpSettings,
  type SmtpSettings,
} from './smtp.ts';
import { createHash } from 'node:crypto';
import {
  bankKeyOf,
  buildReviewRows,
  detectHeaderAndMapping,
  headerSignature,
  parseStatementTextLines,
  patternKeyFor,
  splitDelimitedText,
  summarizeImport,
  tabularRowsToTxns,
  type ExistingBookEntry,
  type ExtractResult,
} from './bankImport.ts';
import { readXlsxSheets } from './xlsxReader.ts';
import {
  applyTwoBHints,
  classifyDocumentText,
  detectRegisterMapping,
  markRegisterDuplicates,
  ocrCapability,
  parseEinvoiceQrText,
  rowsToRegisterBills,
  type RegisterBill,
  type RegisterMapping,
  type TwoBLite,
} from './billImport.ts';
import {
  buildTallyCombinedXml,
  buildTallyMastersXml,
  buildTallyVouchersXml,
  invoiceToTallyVoucher,
  parseTallyXml,
  paymentToTallyVoucher,
  type ParsedTallyLedger,
  type ParsedTallyStockItem,
  type TallyImportDraft,
} from './tally.ts';
import {
  detectSettlementMapping,
  rowsToSettlement,
  type SettlementMapping,
  type SettlementRow,
} from './ecommerce.ts';
import {
  defaultChecklist,
  dueDatesForCompany,
  periodLabel,
  validateGstr,
  whatsappDocRequestTemplate,
} from './caPractice.ts';
import {
  pushCombined,
  pushMasters,
  pushVouchers,
  testConnection,
  type TallyPushLogEntry,
  type TallyPushLogStore,
} from './tallyPush.ts';
import { billOcrCapability, ocrBillImage } from './billOcr.ts';
import {
  WHATSAPP_AUTO_SEND_NOTE,
  WHATSAPP_DELIVERY_MODE,
  assertPeriod,
  buildWhatsAppLink,
  buildWhatsAppMessage,
  createChecklist,
  documentLabel,
  groupIntoChecklists,
  isValidIsoDate,
  normalizeDocumentType,
  pendingItems,
  remindersForToday,
  setItemStatus,
  summarizeByClient,
  summarizeChecklist,
  type DocChecklistItem,
  type DocumentStatus,
} from './docCollection.ts';
import {
  cashWarnings,
  cashWithdrawalWarnings,
  chequeBounces,
  detectTdsMapping,
  matchTdsCredits,
  monthEndChecklist,
  rowsToTdsCredits,
  tdsDedupeKey,
  type BankRowLite,
  type TdsCredit,
  type TdsMapping,
} from './smartChecks.ts';
import type {
  BankColumnMapping,
  BankImportRow,
  BankStatementEntry,
  Company,
  Invoice,
  InvoiceItem,
  InvoiceItemInput,
  Party,
} from '../src/types.ts';

// No auto-seed: fresh database = no company, app shows first-run create-company screen.

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '30mb' }));

function assertBooksUnlocked(companyId: number, txDate: string): string | null {
  const company = db.prepare('SELECT books_locked_until FROM companies WHERE id = ?').get(companyId) as { books_locked_until?: string } | undefined;
  if (!company) return 'Company not found';
  if (company.books_locked_until && txDate <= company.books_locked_until) {
    return `Books are locked until ${company.books_locked_until}`;
  }
  return null;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Which payment direction settles a document: money comes IN against a sale /
 * debit note (receivable) and goes OUT against a purchase / credit note
 * (payable / refund owed). A payment in the wrong direction never settles it.
 */
function paymentDirectionForDoc(docType: string): 'in' | 'out' {
  return docType === 'purchase' || docType === 'credit_note' ? 'out' : 'in';
}

/** Total already settled against an invoice, counting only the correct direction. */
function settledAgainstInvoice(invoiceId: number, docType: string): number {
  const row = db
    .prepare('SELECT COALESCE(SUM(amount), 0) AS total FROM payments WHERE invoice_id = ? AND payment_type = ?')
    .get(invoiceId, paymentDirectionForDoc(docType)) as { total: number };
  return round2(Number(row.total || 0));
}

/** Actual outstanding on an invoice: grand_total - correct-direction payments. */
function invoiceOutstanding(invoice: { id: number; doc_type: string; grand_total: number; invoice_no?: string; party_id?: number; company_id?: number }): number {
  let due = invoice.grand_total - settledAgainstInvoice(invoice.id, invoice.doc_type);
  // Linked CN/DN adjust the original: sale CN reduces, sale DN increases;
  // purchase DN/CN (supplier) reduce what we owe.
  if (invoice.invoice_no && invoice.party_id && (invoice.doc_type === 'sale' || invoice.doc_type === 'purchase')) {
    const notes = db.prepare(
      `SELECT doc_type, grand_total FROM invoices WHERE company_id = ? AND party_id = ? AND orig_invoice_no = ?
       AND doc_type IN ('credit_note','debit_note') AND status NOT IN ('cancelled','draft')`,
    ).all(invoice.company_id ?? 0, invoice.party_id, invoice.invoice_no) as Array<{doc_type:string;grand_total:number}>;
    for (const n of notes) {
      if (invoice.doc_type === 'sale') due += n.doc_type === 'debit_note' ? n.grand_total : -n.grand_total;
      else due -= n.grand_total;
    }
  }
  return Math.max(0, round2(due));
}

function isValidDateStr(d: unknown): d is string {
  if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const dt = new Date(d + 'T00:00:00Z');
  return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === d;
}
function fyKey(date: string): string {
  const y = Number(date.slice(0, 4)); const m = Number(date.slice(5, 7));
  return String(m >= 4 ? y : y - 1);
}
function partyTypeOf(partyId: number): string {
  const r = db.prepare('SELECT type FROM parties WHERE id = ?').get(partyId) as { type: string } | undefined;
  return r?.type || 'customer';
}
/** Stock delta sign: sale/DN out, purchase/CN(customer return) in; supplier CN/DN out. */
function stockSign(docType: string, partyType: string): number {
  if (docType === 'sale' || docType === 'debit_note') return -1;
  if (docType === 'credit_note') return partyType === 'supplier' ? -1 : 1;
  return 1;
}
/** Auto-allocate unlinked advance payments of this party against a new invoice. */
function allocateAdvances(invoice: { id: number; company_id: number; party_id: number; doc_type: string; grand_total: number; invoice_no: string }) {
  const dir = paymentDirectionForDoc(invoice.doc_type);
  let due = invoiceOutstanding(invoice);
  if (due <= 0.01) return;
  const advances = db.prepare(
    `SELECT id, amount, payment_no FROM payments WHERE company_id = ? AND party_id = ? AND payment_type = ?
     AND invoice_id IS NULL ORDER BY payment_date ASC, id ASC`,
  ).all(invoice.company_id, invoice.party_id, dir) as Array<{id:number;amount:number;payment_no:string}>;
  for (const adv of advances) {
    if (due <= 0.01) break;
    if (adv.amount <= due + 0.01) {
      db.prepare('UPDATE payments SET invoice_id = ?, is_advance = 1 WHERE id = ?').run(invoice.id, adv.id);
      due = round2(due - adv.amount);
    } else {
      // Split: linked portion settles this invoice, remainder stays advance.
      db.prepare('UPDATE payments SET amount = ? WHERE id = ?').run(round2(adv.amount - due), adv.id);
      db.prepare(
        `INSERT INTO payments (company_id, payment_no, payment_type, payment_date, party_id, invoice_id, mode, amount, reference_no, notes, is_advance)
         SELECT company_id, payment_no || '-ADJ', payment_type, payment_date, party_id, ?, mode, ?, reference_no, notes, 1 FROM payments WHERE id = ?`,
      ).run(invoice.id, due, adv.id);
      due = 0;
    }
  }
  if (invoiceOutstanding(invoice) <= 0.01) {
    db.prepare("UPDATE invoices SET status = 'paid' WHERE id = ? AND status = 'posted'").run(invoice.id);
  }
}
function refreshInvoicePaidStatus(invoiceId: number) {
  const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId) as unknown as Invoice | undefined;
  if (!inv || inv.status === 'cancelled' || inv.status === 'draft') return;
  const due = invoiceOutstanding(inv);
  if (due <= 0.01 && inv.status === 'posted') db.prepare("UPDATE invoices SET status='paid' WHERE id=?").run(invoiceId);
  if (due > 0.01 && inv.status === 'paid') db.prepare("UPDATE invoices SET status='posted' WHERE id=?").run(invoiceId);
}
/** Derived cash & bank balances from books (single source of truth). */
function cashBankBalances(companyId: number): { cash: number; bank: number } {
  const sum = (sql: string) => Number((db.prepare(sql).get(companyId) as { t: number }).t || 0);
  const openingBank = sum('SELECT COALESCE(SUM(opening_balance),0) t FROM bank_accounts WHERE company_id = ?');
  const payBankIn = sum("SELECT COALESCE(SUM(amount),0) t FROM payments WHERE company_id=? AND payment_type='in' AND mode != 'cash'");
  const payBankOut = sum("SELECT COALESCE(SUM(amount),0) t FROM payments WHERE company_id=? AND payment_type='out' AND mode != 'cash'");
  const payCashIn = sum("SELECT COALESCE(SUM(amount),0) t FROM payments WHERE company_id=? AND payment_type='in' AND mode = 'cash'");
  const payCashOut = sum("SELECT COALESCE(SUM(amount),0) t FROM payments WHERE company_id=? AND payment_type='out' AND mode = 'cash'");
  const expBank = sum("SELECT COALESCE(SUM(amount+gst_amount),0) t FROM expenses WHERE company_id=? AND payment_mode != 'cash'");
  const expCash = sum("SELECT COALESCE(SUM(amount+gst_amount),0) t FROM expenses WHERE company_id=? AND payment_mode = 'cash'");
  const incBank = sum("SELECT COALESCE(SUM(amount),0) t FROM other_incomes WHERE company_id=? AND payment_mode != 'cash'");
  const incCash = sum("SELECT COALESCE(SUM(amount),0) t FROM other_incomes WHERE company_id=? AND payment_mode = 'cash'");
  const loanIn = sum('SELECT COALESCE(SUM(principal),0) t FROM loans WHERE company_id=?');
  const adjAdd = sum("SELECT COALESCE(SUM(amount),0) t FROM cash_adjustments WHERE company_id=? AND adj_type='add'");
  const adjReduce = sum("SELECT COALESCE(SUM(amount),0) t FROM cash_adjustments WHERE company_id=? AND adj_type='reduce'");
  const contraDep = sum(`SELECT COALESCE(SUM(amount),0) t FROM cash_adjustments WHERE company_id=? AND
    (adj_type='contra_deposit' OR (adj_type='reduce' AND (lower(notes) LIKE '%deposit%' OR lower(notes) LIKE '%contra%')))`);
  const contraWd = sum("SELECT COALESCE(SUM(amount),0) t FROM cash_adjustments WHERE company_id=? AND adj_type='contra_withdraw'");
  const contraTableDep = sum("SELECT COALESCE(SUM(amount),0) t FROM contra_entries WHERE company_id=? AND from_account='cash' AND to_account='bank'");
  const contraTableWd = sum("SELECT COALESCE(SUM(amount),0) t FROM contra_entries WHERE company_id=? AND from_account='bank' AND to_account='cash'");
  // Journal cash/bank lines
  let jCash = 0, jBank = 0;
  const journals = db.prepare('SELECT lines_json FROM journal_entries WHERE company_id=?').all(companyId) as Array<{lines_json:string}>;
  for (const j of journals) {
    try {
      for (const l of JSON.parse(j.lines_json) as Array<{account:string;debit:number;credit:number}>) {
        const a = String(l.account).toLowerCase();
        if (a.includes('cash')) jCash += Number(l.debit||0) - Number(l.credit||0);
        else if (a.includes('bank')) jBank += Number(l.debit||0) - Number(l.credit||0);
      }
    } catch { /* ignore */ }
  }
  const bank = round2(openingBank + payBankIn - payBankOut - expBank + incBank + loanIn + contraDep - contraWd + contraTableDep - contraTableWd + jBank);
  const cash = round2(payCashIn - payCashOut - expCash + incCash + adjAdd - adjReduce - contraWd * 0 + contraWd + 0 - (contraTableDep) + contraTableWd + jCash - sum("SELECT COALESCE(SUM(amount),0) t FROM cash_adjustments WHERE company_id=? AND adj_type='contra_deposit'"));
  return { cash, bank };
}

/**
 * Negative-stock guard for paths that reduce stock (sale / debit note).
 * Aggregates qty per item so duplicate lines cannot slip past the check.
 * Returns an error message, or null when stock is sufficient / guard is off.
 */
function negativeStockError(
  company: Pick<Company, 'id' | 'stop_negative_stock'>,
  lines: Array<{ item_id?: number | null; item_name?: string; qty: number }>,
): string | null {
  if (company.stop_negative_stock === 0 || company.stop_negative_stock === false) return null;
  const qtyByItem = new Map<number, { name: string; reqQty: number }>();
  for (const l of lines) {
    if (!l.item_id) continue;
    const cur = qtyByItem.get(l.item_id) || { name: l.item_name || `Item #${l.item_id}`, reqQty: 0 };
    cur.reqQty += l.qty;
    qtyByItem.set(l.item_id, cur);
  }
  for (const [itemId, info] of qtyByItem.entries()) {
    const dbItem = db.prepare('SELECT name, stock_qty FROM items WHERE id = ? AND company_id = ?').get(itemId, company.id) as
      | { name: string; stock_qty: number }
      | undefined;
    if (dbItem && dbItem.stock_qty - info.reqQty < 0) {
      return `Insufficient stock for "${dbItem.name}". Available: ${dbItem.stock_qty}, Requested: ${info.reqQty}.`;
    }
  }
  return null;
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, app: 'VyparCraft', engine: 'node:sqlite' });
});

app.get('/api/states', (_req, res) => {
  res.json(INDIAN_STATES);
});

// Companies
app.get('/api/companies', (_req, res) => {
  const rows = db.prepare('SELECT * FROM companies ORDER BY id ASC').all();
  res.json(rows);
});

// Explicit opt-in only (Settings button). Never called on startup/first run.
app.post('/api/demo-data', (_req, res) => {
  const id = seedDemoData();
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(id);
  res.status(201).json(company);
});

function normalizeComplianceInput(body: Record<string, unknown>, existing?: Company) {
  const rawReg = body.registration_type ?? existing?.registration_type ?? (body.tax_regime === 'composition' ? 'composition' : existing?.tax_regime === 'composition' ? 'composition' : 'regular');
  const registration_type = ['regular', 'composition', 'unregistered', 'sez'].includes(String(rawReg))
    ? (String(rawReg) as 'regular' | 'composition' | 'unregistered' | 'sez')
    : null;
  if (!registration_type) {
    return { error: 'Invalid registration_type. Must be regular, composition, unregistered, or sez.' };
  }

  const rawEinvoiceMode = body.einvoice_mode ?? existing?.einvoice_mode ?? 'json_export';
  if (rawEinvoiceMode === 'gsp') {
    return { error: 'GSP E-Invoice mode is coming soon and cannot be enabled yet. Choose json_export or manual.' };
  }
  const einvoice_mode = rawEinvoiceMode === 'manual' ? 'manual' : 'json_export';

  const rawCompRate = body.composition_rate !== undefined ? Number(body.composition_rate) : (existing?.composition_rate ?? 1);
  if (![1, 5, 6].includes(rawCompRate)) {
    return { error: 'Invalid composition_rate. Must be 1, 5, or 6.' };
  }

  const annual_turnover = Math.max(0, Number(body.annual_turnover ?? existing?.annual_turnover ?? 0) || 0);
  const eway_threshold = Math.max(0, Number(body.eway_threshold ?? existing?.eway_threshold ?? 50000) || 50000);
  const toBoolInt = (val: unknown, fallback: number | boolean | undefined, defaultVal: number) => {
    if (val === undefined) return fallback === undefined ? defaultVal : (fallback ? 1 : 0);
    return val ? 1 : 0;
  };

  const einvoice_enabled = registration_type === 'composition' || registration_type === 'unregistered'
    ? 0
    : toBoolInt(body.einvoice_enabled, existing?.einvoice_enabled, 0);
  const tax_regime = registration_type === 'composition' ? 'composition' : 'regular';

  return {
    registration_type,
    tax_regime,
    annual_turnover,
    einvoice_enabled,
    einvoice_mode,
    eway_enabled: toBoolInt(body.eway_enabled, existing?.eway_enabled, 1),
    eway_threshold,
    composition_rate: rawCompRate as 1 | 5 | 6,
    tds_enabled: toBoolInt(body.tds_enabled, existing?.tds_enabled, 0),
    tcs_enabled: toBoolInt(body.tcs_enabled, existing?.tcs_enabled, 0),
    reverse_charge_enabled: toBoolInt(body.reverse_charge_enabled, existing?.reverse_charge_enabled, 0),
    cess_enabled: toBoolInt(body.cess_enabled, existing?.cess_enabled, 1),
    stop_negative_stock: toBoolInt(body.stop_negative_stock, existing?.stop_negative_stock, 1),
    audit_logging_enabled: 1, // MCA audit-trail rule: feature cannot be disabled
  };
}

app.post('/api/companies', (req, res) => {
  const { name, gstin, state_code, state_name, fy_start, address, phone, email } = req.body;
  if (!name || !state_code) {
    res.status(400).json({ error: 'Company name and state_code are required' });
    return;
  }
  const comp = normalizeComplianceInput(req.body);
  if ('error' in comp) {
    res.status(400).json({ error: comp.error });
    return;
  }
  const cleanGstin = comp.registration_type === 'unregistered' ? '' : String(gstin || '').trim().toUpperCase();
  if (cleanGstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(cleanGstin)) {
    res.status(400).json({ error: 'GSTIN format galat hai. 15 character ka sahi GSTIN dalo, ya khaali chhodo.' });
    return;
  }
  const stateObj = INDIAN_STATES.find((s) => s.code === state_code);
  const result = db
    .prepare(
      `INSERT INTO companies (
        name, gstin, state_code, state_name, tax_regime, fy_start, address, phone, email,
        registration_type, annual_turnover, einvoice_enabled, einvoice_mode, eway_enabled, eway_threshold,
        composition_rate, tds_enabled, tcs_enabled, reverse_charge_enabled, cess_enabled,
        stop_negative_stock, audit_logging_enabled
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      name,
      cleanGstin,
      state_code,
      state_name || stateObj?.name || 'Karnataka',
      comp.tax_regime,
      fy_start || '2026-04-01',
      address || '',
      phone || '',
      email || '',
      comp.registration_type,
      comp.annual_turnover,
      comp.einvoice_enabled,
      comp.einvoice_mode,
      comp.eway_enabled,
      comp.eway_threshold,
      comp.composition_rate,
      comp.tds_enabled,
      comp.tcs_enabled,
      comp.reverse_charge_enabled,
      comp.cess_enabled,
      comp.stop_negative_stock,
      comp.audit_logging_enabled,
    );
  const id = Number(result.lastInsertRowid);
  logAudit(id, 'CREATE', 'company', id, `Created company ${name} (${cleanGstin || 'Unregistered'}, ${comp.registration_type})`);
  const created = db.prepare('SELECT * FROM companies WHERE id = ?').get(id);
  res.status(201).json(created);
});

app.put('/api/companies/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM companies WHERE id = ?').get(id) as unknown as Company | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }
  const { name, gstin, state_code, state_name, fy_start, books_locked_until, address, phone, email } = req.body;
  const comp = normalizeComplianceInput(req.body, existing);
  if ('error' in comp) {
    res.status(400).json({ error: comp.error });
    return;
  }
  const nextStateCode = state_code ?? existing.state_code;
  const stateObj = INDIAN_STATES.find((s) => s.code === nextStateCode);
  const cleanGstin = comp.registration_type === 'unregistered'
    ? ''
    : String(gstin !== undefined ? gstin : existing.gstin || '').trim().toUpperCase();
  const nextName = name ?? existing.name;

  db.prepare(
    `UPDATE companies
     SET name = ?, gstin = ?, state_code = ?, state_name = ?, tax_regime = ?, fy_start = ?, books_locked_until = ?,
         address = ?, phone = ?, email = ?, registration_type = ?, annual_turnover = ?, einvoice_enabled = ?,
         einvoice_mode = ?, eway_enabled = ?, eway_threshold = ?, composition_rate = ?, tds_enabled = ?,
         tcs_enabled = ?, reverse_charge_enabled = ?, cess_enabled = ?, stop_negative_stock = ?, audit_logging_enabled = ?
     WHERE id = ?`,
  ).run(
    nextName,
    cleanGstin,
    nextStateCode,
    state_name ?? stateObj?.name ?? existing.state_name ?? 'Karnataka',
    comp.tax_regime,
    fy_start ?? existing.fy_start ?? '2026-04-01',
    books_locked_until !== undefined ? (books_locked_until || '') : (existing.books_locked_until || ''),
    address !== undefined ? (address || '') : (existing.address || ''),
    phone !== undefined ? (phone || '') : (existing.phone || ''),
    email !== undefined ? (email || '') : (existing.email || ''),
    comp.registration_type,
    comp.annual_turnover,
    comp.einvoice_enabled,
    comp.einvoice_mode,
    comp.eway_enabled,
    comp.eway_threshold,
    comp.composition_rate,
    comp.tds_enabled,
    comp.tcs_enabled,
    comp.reverse_charge_enabled,
    comp.cess_enabled,
    comp.stop_negative_stock,
    comp.audit_logging_enabled,
    id,
  );
  const changes: string[] = [];
  const track = (label: string, oldV: unknown, newV: unknown) => {
    if (String(oldV ?? '') !== String(newV ?? '')) changes.push(`${label}: ${oldV || '(blank)'} -> ${newV || '(blank)'}`);
  };
  track('books_locked_until', existing.books_locked_until, books_locked_until !== undefined ? books_locked_until : existing.books_locked_until);
  track('name', existing.name, nextName);
  track('gstin', existing.gstin, cleanGstin);
  track('fy_start', existing.fy_start, fy_start ?? existing.fy_start);
  track('registration_type', existing.registration_type, comp.registration_type);
  logAudit(id, 'UPDATE', 'company', id, `Updated company settings for ${nextName}${changes.length ? ' (' + changes.join('; ') + ')' : ''}`);
  res.json(db.prepare('SELECT * FROM companies WHERE id = ?').get(id));
});

// Parties
app.get('/api/parties', (req, res) => {
  const companyId = Number(req.query.companyId);
  const rows = db.prepare('SELECT * FROM parties WHERE company_id = ? ORDER BY id DESC').all(companyId);
  res.json(rows);
});

app.post('/api/parties', (req, res) => {
  const { company_id, name, type, gstin, gst_treatment, state_code, state_name, phone, email, address, opening_balance } = req.body;
  if (!company_id || !name || !state_code) {
    res.status(400).json({ error: 'company_id, name, and state_code are required' });
    return;
  }
  const stateObj = INDIAN_STATES.find((s) => s.code === state_code);
  const result = db
    .prepare(
      `INSERT INTO parties (company_id, name, type, gstin, gst_treatment, state_code, state_name, phone, email, address, opening_balance)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      company_id,
      name,
      type || 'customer',
      (gstin || '').toUpperCase(),
      gst_treatment || (gstin ? 'registered' : 'unregistered'),
      state_code,
      state_name || stateObj?.name || 'Karnataka',
      phone || '',
      email || '',
      address || '',
      Number(opening_balance || 0),
    );
  const id = Number(result.lastInsertRowid);
  logAudit(company_id, 'CREATE', 'party', id, `Added ${type || 'customer'} ${name}`);
  res.status(201).json(db.prepare('SELECT * FROM parties WHERE id = ?').get(id));
});

app.delete('/api/parties/:id', (req, res) => {
  const id = Number(req.params.id);
  const party = db.prepare('SELECT * FROM parties WHERE id = ?').get(id) as Party | undefined;
  if (!party) {
    res.status(404).json({ error: 'Party not found' });
    return;
  }
  const used = db.prepare('SELECT (SELECT COUNT(*) FROM invoices WHERE party_id = ?) + (SELECT COUNT(*) FROM payments WHERE party_id = ?) as cnt').get(id, id) as { cnt: number };
  if (used.cnt > 0) {
    res.status(409).json({ error: 'Cannot delete party with existing invoices or payments' });
    return;
  }
  db.prepare('DELETE FROM parties WHERE id = ?').run(id);
  logAudit(party.company_id, 'DELETE', 'party', id, `Deleted party ${party.name}`);
  res.json({ ok: true });
});

// Items
app.get('/api/items', (req, res) => {
  const companyId = Number(req.query.companyId);
  const rows = db.prepare('SELECT * FROM items WHERE company_id = ? ORDER BY id DESC').all(companyId);
  res.json(rows);
});

app.post('/api/items', (req, res) => {
  const { company_id, name, sku, hsn_sac, unit, sale_price, purchase_price, gst_rate, cess_rate, stock_qty, min_stock } = req.body;
  if (!company_id || !name || !hsn_sac) {
    res.status(400).json({ error: 'company_id, name, and hsn_sac are required' });
    return;
  }
  const result = db
    .prepare(
      `INSERT INTO items (company_id, name, sku, hsn_sac, unit, sale_price, purchase_price, gst_rate, cess_rate, stock_qty, min_stock, opening_stock_qty)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      company_id,
      name,
      sku || '',
      hsn_sac,
      unit || 'PCS',
      Number(sale_price || 0),
      Number(purchase_price || 0),
      Number(gst_rate ?? 18),
      Number(cess_rate || 0),
      Number(stock_qty || 0),
      Number(min_stock || 5),
      Number(stock_qty || 0),
    );
  const id = Number(result.lastInsertRowid);
  logAudit(company_id, 'CREATE', 'item', id, `Added item ${name} (HSN/SAC ${hsn_sac}, GST ${gst_rate ?? 18}%)`);
  res.status(201).json(db.prepare('SELECT * FROM items WHERE id = ?').get(id));
});

app.post('/api/items/:id/adjust-stock', (req, res) => {
  const id = Number(req.params.id);
  const delta = Number(req.body.delta || 0);
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(id) as unknown as { id: number; company_id: number; name: string } | undefined;
  if (!item) {
    res.status(404).json({ error: 'Item not found' });
    return;
  }
  db.prepare('UPDATE items SET stock_qty = MAX(0, stock_qty + ?) WHERE id = ?').run(delta, id);
  if (delta < 0) {
    // Keep batch quantities in agreement: deduct FEFO (expired first).
    let remaining = -delta;
    const batches = db.prepare(
      `SELECT id, qty FROM item_batches WHERE company_id = ? AND item_id = ? AND qty > 0
       ORDER BY CASE WHEN godown LIKE 'Main%' THEN 0 ELSE 1 END, CASE WHEN expiry_date = '' THEN 1 ELSE 0 END, expiry_date ASC, id ASC`,
    ).all(item.company_id, id) as Array<{id:number;qty:number}>;
    for (const b of batches) {
      if (remaining <= 0) break;
      const take = Math.min(b.qty, remaining);
      db.prepare('UPDATE item_batches SET qty = qty - ? WHERE id = ?').run(take, b.id);
      remaining = Math.round((remaining - take) * 1000) / 1000;
    }
  }
  logAudit(item.company_id, 'STOCK_ADJUST', 'item', id, `Adjusted stock for ${item.name} by ${delta >= 0 ? '+' : ''}${delta}`);
  res.json(db.prepare('SELECT * FROM items WHERE id = ?').get(id));
});

// Invoices
app.get('/api/invoices', (req, res) => {
  const companyId = Number(req.query.companyId);
  const invoices = db
    .prepare(
      `SELECT i.*, p.name as party_name, p.gstin as party_gstin
       FROM invoices i
       JOIN parties p ON p.id = i.party_id
       WHERE i.company_id = ?
       ORDER BY i.invoice_date DESC, i.id DESC`,
    )
    .all(companyId) as unknown as Invoice[];

  const getLines = db.prepare('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC');
  for (const inv of invoices) {
    inv.items = getLines.all(inv.id) as unknown as InvoiceItem[];
  }
  res.json(invoices);
});

app.post('/api/invoices', (req, res) => {
  const {
    company_id,
    invoice_no,
    doc_type,
    invoice_date,
    party_id,
    place_of_supply,
    status,
    notes,
    orig_invoice_no,
    orig_invoice_date,
    eway_bill_no,
    meta_json,
    round_off_enabled,
    items,
  } = req.body as {
    company_id: number;
    invoice_no: string;
    doc_type: 'sale' | 'purchase' | 'credit_note' | 'debit_note';
    invoice_date: string;
    party_id: number;
    place_of_supply: string;
    status?: 'draft' | 'posted' | 'paid';
    notes?: string;
    orig_invoice_no?: string;
    orig_invoice_date?: string;
    eway_bill_no?: string;
    meta_json?: string;
    round_off_enabled?: boolean;
    items: InvoiceItemInput[];
  };

  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(company_id) as unknown as Company | undefined;
  if (!company) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }
  if (company.books_locked_until && invoice_date <= company.books_locked_until) {
    res.status(403).json({ error: `Books are locked until ${company.books_locked_until}` });
    return;
  }
  if (!['sale', 'purchase', 'credit_note', 'debit_note'].includes(doc_type)) {
    res.status(400).json({ error: 'Invalid document type' });
    return;
  }
  if (!isValidDateStr(invoice_date)) {
    res.status(400).json({ error: `Invalid invoice date "${invoice_date}" — use a real YYYY-MM-DD date` });
    return;
  }
  if (invoice_date > new Date().toISOString().slice(0, 10)) {
    res.status(400).json({ error: 'Invoice date cannot be in the future' });
    return;
  }
  if (company.fy_start && invoice_date < company.fy_start) {
    res.status(400).json({ error: `Invoice date ${invoice_date} is before the financial year start ${company.fy_start}` });
    return;
  }
  const party = db.prepare('SELECT id, type, gst_treatment, gstin FROM parties WHERE id = ? AND company_id = ?').get(party_id, company_id) as { id: number; type: string; gst_treatment: string; gstin: string } | undefined;
  if (!party) {
    res.status(400).json({ error: 'Party does not belong to this company' });
    return;
  }
  const cleanInvoiceNo = String(invoice_no || '').trim();
  if (!cleanInvoiceNo) {
    res.status(400).json({ error: 'Invoice number is required' });
    return;
  }
  // GST Rule 46: serial is unique per FY per document series. A purchase
  // bill number is the SUPPLIER's series, so it is unique per supplier.
  const dupRows = db.prepare(
    'SELECT invoice_no, invoice_date, doc_type, party_id FROM invoices WHERE company_id = ? AND lower(trim(invoice_no)) = lower(?)',
  ).all(company_id, cleanInvoiceNo) as Array<{invoice_no:string;invoice_date:string;doc_type:string;party_id:number}>;
  const dup = dupRows.find((r) =>
    fyKey(r.invoice_date) === fyKey(invoice_date) &&
    r.doc_type === doc_type &&
    (doc_type !== 'purchase' || r.party_id === party_id));
  if (dup) {
    res.status(409).json({ error: `Invoice number ${cleanInvoiceNo} already exists in this financial year` });
    return;
  }
  if (!items || items.length === 0) {
    res.status(400).json({ error: 'At least one line item is required' });
    return;
  }
  for (const l of items) {
    if (!(l.qty > 0) || l.rate < 0 || (l.discount_pct || 0) < 0 || (l.discount_pct || 0) > 100) {
      res.status(400).json({ error: `Invalid quantity, rate, or discount on item ${l.item_name}` });
      return;
    }
  }

  // E-way bill number: 12 digit (purana) ya 14 digit (1 Jan 2027 se, GSTN Advisory 687)
  let cleanEwayBillNo: string | null = null;
  if (eway_bill_no) {
    const v = validateEwayBillNo(String(eway_bill_no));
    if (!v.ok) { res.status(400).json({ error: v.error }); return; }
    cleanEwayBillNo = v.normalized;
  }
  let cleanConsolidatedEwb: string | null = null;
  if ((req.body as any).consolidated_eway_bill_no) {
    const v = validateConsolidatedEwayBillNo(String((req.body as any).consolidated_eway_bill_no));
    if (!v.ok) { res.status(400).json({ error: v.error }); return; }
    cleanConsolidatedEwb = v.normalized;
  }
  // RCM self-invoice (1 Jan 2027: RCMDOM/RCMIMP par IRN, turnover > Rs 5cr)
  const metaObj: any = (() => { try { return JSON.parse(meta_json || '{}'); } catch { return {}; } })();
  const rcm = classifyRcmSelfInvoice({
    doc_type, invoice_date,
    supply_received_date: metaObj.supply_received_date || invoice_date,
    self_invoice_date: metaObj.self_invoice_date || invoice_date,
    reverse_charge: metaObj.reverse_charge === true,
    import_of_services: metaObj.import_of_services === true,
    supplier_gstin: party.gstin, supplier_gst_treatment: party.gst_treatment,
    annual_turnover: Number(company.annual_turnover || 0),
  });
  const complianceWarnings: string[] = [...rcm.warnings];
  if (metaObj.export_of_services) {
    const ex = classifyExportOfServices({
      supply_date: invoice_date,
      supplier_in_india: true,
      recipient_outside_india: metaObj.recipient_outside_india !== false,
      place_of_supply_outside_india: place_of_supply === '96' || metaObj.place_of_supply_outside_india === true,
      payment_in_forex_or_permitted_inr: metaObj.payment_in_forex !== false,
      same_establishment: metaObj.same_establishment === true,
    });
    if (!ex.is_export) complianceWarnings.push(`Export of services nahi mana jayega: ${ex.reasons.join('; ')}`);
  }

  // Backend negative stock enforcement when stop_negative_stock is ON (default ON)
  if ((status || 'posted') !== 'draft' && stockSign(doc_type, party.type) < 0 && company.stop_negative_stock !== 0) {
    const qtyByItem = new Map<number, { name: string; reqQty: number }>();
    for (const l of items) {
      if (l.item_id) {
        const cur = qtyByItem.get(l.item_id) || { name: l.item_name, reqQty: 0 };
        cur.reqQty += l.qty;
        qtyByItem.set(l.item_id, cur);
      }
    }
    for (const [itemId, info] of qtyByItem.entries()) {
      const dbItem = db.prepare('SELECT id, name, stock_qty FROM items WHERE id = ? AND company_id = ?').get(itemId, company_id) as { id: number; name: string; stock_qty: number } | undefined;
      if (dbItem) {
        // Expired batch stock is not sellable.
        const expired = db.prepare(
          `SELECT COALESCE(SUM(qty),0) t FROM item_batches WHERE company_id = ? AND item_id = ? AND qty > 0
           AND expiry_date != '' AND expiry_date < ?`,
        ).get(company_id, itemId, invoice_date) as { t: number };
        const sellable = Math.max(0, dbItem.stock_qty - Math.min(dbItem.stock_qty, Number(expired.t || 0)));
        if (sellable - info.reqQty < 0) {
          res.status(400).json({
            error: `Insufficient stock for "${dbItem.name}". Available: ${sellable}${expired.t ? ` (${expired.t} expired, not sellable)` : ''}, Requested: ${info.reqQty}.`,
          });
          return;
        }
      }
    }
  }

  const regType = getCompanyRegistrationType(company);
  const calc = computeInvoiceTax(
    company.state_code,
    place_of_supply || company.state_code,
    regType,
    doc_type,
    items,
    {
      cessEnabled: company.cess_enabled !== 0 && company.cess_enabled !== false,
      deemedInterstate: party.gst_treatment === 'sez' || (party.gst_treatment as string) === 'export',
      zeroRatedWithoutPayment: (() => { try { return JSON.parse(meta_json || '{}').lut === true; } catch { return false; } })(),
    },
  );

  const addCharges = Math.max(0, Number(req.body.additional_charges || 0));
  const rawTotal = calc.subtotal + calc.cgst_total + calc.sgst_total + calc.igst_total + calc.cess_total + addCharges;
  const doRound = round_off_enabled !== false;
  const finalGrandTotal = doRound ? Math.round(rawTotal) : Math.round(rawTotal * 100) / 100;
  const finalRoundOff = Math.round((finalGrandTotal - rawTotal) * 100) / 100;

  const invRes = db
    .prepare(
      `INSERT INTO invoices (company_id, invoice_no, doc_type, invoice_date, party_id, place_of_supply, is_interstate, subtotal, cgst_total, sgst_total, igst_total, cess_total, round_off, additional_charges, grand_total, status, eway_bill_no, orig_invoice_no, orig_invoice_date, meta_json, notes, rcm_supply_type, self_invoice_no, self_invoice_date, supply_received_date, consolidated_eway_bill_no)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      company_id,
      cleanInvoiceNo,
      doc_type,
      invoice_date,
      party_id,
      place_of_supply || company.state_code,
      calc.is_interstate ? 1 : 0,
      calc.subtotal,
      calc.cgst_total,
      calc.sgst_total,
      calc.igst_total,
      calc.cess_total,
      finalRoundOff,
      addCharges,
      finalGrandTotal,
      status || 'posted',
      cleanEwayBillNo,
      orig_invoice_no || '',
      orig_invoice_date || '',
      meta_json || '{}',
      notes || '',
      rcm.supply_type || '',
      rcm.self_invoice_required ? (metaObj.self_invoice_no || `SI-${cleanInvoiceNo}`) : '',
      rcm.self_invoice_required ? (metaObj.self_invoice_date || invoice_date) : '',
      rcm.self_invoice_required ? (metaObj.supply_received_date || invoice_date) : '',
      cleanConsolidatedEwb,
    );
  const invId = Number(invRes.lastInsertRowid);

  const insLine = db.prepare(
    `INSERT INTO invoice_items (invoice_id, item_id, item_name, hsn_sac, qty, rate, discount_pct, taxable_value, gst_rate, cgst, sgst, igst, cess, line_total)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const updateStock = db.prepare('UPDATE items SET stock_qty = stock_qty + ? WHERE id = ?');

  for (const line of calc.lines) {
    insLine.run(
      invId,
      line.item_id,
      line.item_name,
      line.hsn_sac,
      line.qty,
      line.rate,
      line.discount_pct,
      line.taxable_value,
      line.gst_rate,
      line.cgst,
      line.sgst,
      line.igst,
      line.cess,
      line.line_total,
    );
    if (line.item_id && status !== 'draft') {
      const delta = stockSign(doc_type, party.type) * line.qty;
      updateStock.run(delta, line.item_id);
    }
  }

  if (status !== 'draft' && (doc_type === 'sale' || doc_type === 'purchase')) {
    allocateAdvances({ id: invId, company_id, party_id, doc_type, grand_total: finalGrandTotal, invoice_no: cleanInvoiceNo });
  }
  if ((doc_type === 'credit_note' || doc_type === 'debit_note') && orig_invoice_no) {
    const orig = db.prepare('SELECT id FROM invoices WHERE company_id = ? AND party_id = ? AND invoice_no = ?').get(company_id, party_id, orig_invoice_no) as {id:number}|undefined;
    if (orig) refreshInvoicePaidStatus(orig.id);
  }
  logAudit(company_id, 'CREATE', 'invoice', invId, `Created ${doc_type} ${cleanInvoiceNo} for ₹${calc.grand_total}`);
  const created = db
    .prepare(
      `SELECT i.*, p.name as party_name, p.gstin as party_gstin
       FROM invoices i JOIN parties p ON p.id = i.party_id WHERE i.id = ?`,
    )
    .get(invId) as unknown as Invoice;
  created.items = db.prepare('SELECT * FROM invoice_items WHERE invoice_id = ?').all(invId) as unknown as InvoiceItem[];
  (created as any).compliance_warnings = complianceWarnings;
  res.status(201).json(created);
});

app.patch('/api/invoices/:id/status', (req, res) => {
  const id = Number(req.params.id);
  const { status } = req.body as { status: string };
  if (!['draft', 'posted', 'paid', 'cancelled'].includes(status)) {
    res.status(400).json({ error: 'Invalid invoice status' });
    return;
  }
  const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(id) as unknown as Invoice | undefined;
  if (!inv) {
    res.status(404).json({ error: 'Invoice not found' });
    return;
  }
  const lockErr = assertBooksUnlocked(inv.company_id, inv.invoice_date);
  if (lockErr) {
    res.status(403).json({ error: lockErr });
    return;
  }
  if (inv.irn && status !== 'paid' && status !== inv.status) {
    res.status(409).json({ error: 'Invoice is locked after IRN is saved and cannot be changed to draft or cancelled. Issue a Credit Note instead.' });
    return;
  }

  if (status === 'cancelled' && settledAgainstInvoice(id, inv.doc_type) > 0.01) {
    res.status(409).json({ error: 'Invoice has payments recorded — reverse the payment first, then cancel. Or issue a Credit Note.' });
    return;
  }
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(inv.company_id) as unknown as Company | undefined;
  const wasActive = inv.status !== 'draft' && inv.status !== 'cancelled';
  const willBeActive = status !== 'draft' && status !== 'cancelled';
  if (wasActive !== willBeActive) {
    const lines = db.prepare('SELECT item_id, item_name, qty FROM invoice_items WHERE invoice_id = ?').all(id) as Array<{ item_id: number | null; item_name: string; qty: number }>;
    const sign = stockSign(inv.doc_type, partyTypeOf(inv.party_id));
    const multiplier = willBeActive ? sign : -sign;
    if (multiplier < 0 && company) {
      const stockErr = negativeStockError(company, lines);
      if (stockErr) {
        res.status(400).json({ error: stockErr });
        return;
      }
    }
    const upd = db.prepare('UPDATE items SET stock_qty = MAX(0, stock_qty + ?) WHERE id = ?');
    for (const l of lines) {
      if (l.item_id) upd.run(multiplier * l.qty, l.item_id);
    }
  }

  db.prepare('UPDATE invoices SET status = ? WHERE id = ?').run(status, id);
  logAudit(inv.company_id, 'STATUS', 'invoice', id, `Marked ${inv.invoice_no} as ${status}`);
  res.json(db.prepare('SELECT * FROM invoices WHERE id = ?').get(id));
});

// E-Invoice JSON export (official IRP schema v1.1 — no GSP, no fake IRN)
app.get('/api/invoices/:id/einvoice-json', (req, res) => {
  const id = Number(req.params.id);
  const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(id) as unknown as Invoice | undefined;
  if (!inv) {
    res.status(404).json({ error: 'Invoice not found' });
    return;
  }
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(inv.company_id) as unknown as Company;
  const party = db.prepare('SELECT * FROM parties WHERE id = ?').get(inv.party_id) as unknown as Party | undefined;
  const items = db.prepare('SELECT * FROM invoice_items WHERE invoice_id = ?').all(id) as unknown as InvoiceItem[];

  const eligibility = canGenerateEInvoice(company, inv, party);
  if (!eligibility.ok) {
    res.status(eligibility.status).json({ error: eligibility.error, errors: [eligibility.error] });
    return;
  }
  const built = buildEInvoiceJson(company, inv, party, items);
  if (!built.ok || !built.json) {
    res.status(400).json({ error: built.errors[0] || 'E-Invoice validation failed', errors: built.errors });
    return;
  }
  const safeNo = inv.invoice_no.replace(/[^a-zA-Z0-9_-]+/g, '_');
  if (req.query.download === '1') {
    res.setHeader('Content-Disposition', `attachment; filename="einvoice-${safeNo}.json"`);
  }
  res.json({ filename: `einvoice-${safeNo}.json`, einvoice_json: built.json });
});

// Manual IRN entry (locks invoice once saved)
app.post('/api/invoices/:id/einvoice-manual', (req, res) => {
  const id = Number(req.params.id);
  const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(id) as unknown as Invoice | undefined;
  if (!inv) {
    res.status(404).json({ error: 'Invoice not found' });
    return;
  }
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(inv.company_id) as unknown as Company;
  const party = db.prepare('SELECT * FROM parties WHERE id = ?').get(inv.party_id) as unknown as Party | undefined;

  if (!isEinvoiceEnabled(company)) {
    res.status(403).json({ error: 'E-Invoicing is disabled in Company Compliance settings.' });
    return;
  }
  const isRcmSelfInvoice = Boolean((inv as any).rcm_supply_type);
  if (!isRcmSelfInvoice) {
    const eligibility = canGenerateEInvoice(company, inv, party);
    if (!eligibility.ok) {
      res.status(eligibility.status).json({ error: eligibility.error });
      return;
    }
  }
  if (inv.irn) {
    res.status(409).json({ error: 'IRN is already saved for this invoice and cannot be overwritten. Invoice is locked.' });
    return;
  }
  const { irn, ack_no, ack_date, signed_qr } = req.body as {
    irn?: string;
    ack_no?: string;
    ack_date?: string;
    signed_qr?: string;
  };
  const cleanIrn = String(irn || '').trim();
  const cleanAckNo = String(ack_no || '').trim();
  const cleanAckDate = String(ack_date || '').trim();
  const cleanQr = String(signed_qr || '').trim();
  if (!isValidIrn(cleanIrn)) {
    res.status(400).json({ error: 'IRN must be the 64-character hash from the IRP portal. Please paste the full IRN.' });
    return;
  }
  const dupIrn = db
    .prepare('SELECT id, invoice_no FROM invoices WHERE LOWER(irn) = LOWER(?) AND id != ?')
    .get(cleanIrn, id) as { id: number; invoice_no: string } | undefined;
  if (dupIrn) {
    res.status(409).json({ error: `This IRN is already saved on invoice ${dupIrn.invoice_no}. One IRN belongs to only one invoice.` });
    return;
  }
  if (!cleanAckNo) {
    res.status(400).json({ error: 'Acknowledgement No (Ack No) is required.' });
    return;
  }
  db.prepare('UPDATE invoices SET irn = ?, ack_no = ?, ack_date = ?, signed_qr = ? WHERE id = ?').run(
    cleanIrn,
    cleanAckNo,
    cleanAckDate || new Date().toISOString().slice(0, 10),
    cleanQr,
    id,
  );
  logAudit(inv.company_id, 'EINVOICE', 'invoice', id, `Saved manual IRN for ${inv.invoice_no} (Ack ${cleanAckNo})`);
  res.json(db.prepare('SELECT * FROM invoices WHERE id = ?').get(id));
});

// Manual E-Way Bill entry (no fake EWB generation)
app.post('/api/invoices/:id/ewaybill-manual', (req, res) => {
  const id = Number(req.params.id);
  const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(id) as unknown as Invoice | undefined;
  if (!inv) {
    res.status(404).json({ error: 'Invoice not found' });
    return;
  }
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(inv.company_id) as unknown as Company;
  if (!isEwayEnabled(company)) {
    res.status(403).json({ error: 'E-Way Bill is disabled in Company Compliance settings.' });
    return;
  }
  const { eway_bill_no, eway_valid_until } = req.body as {
    eway_bill_no?: string;
    eway_valid_until?: string;
  };
  const ewbCheck = validateEwayBillNo(String(eway_bill_no || ''));
  if (!ewbCheck.ok) {
    res.status(400).json({ error: ewbCheck.error });
    return;
  }
  const cleanEwb = ewbCheck.normalized;
  const cleanValid = String(eway_valid_until || '').trim();
  let cleanConsolidated: string | null = (inv as any).consolidated_eway_bill_no || null;
  if ((req.body as any).consolidated_eway_bill_no) {
    const cv = validateConsolidatedEwayBillNo(String((req.body as any).consolidated_eway_bill_no));
    if (!cv.ok) { res.status(400).json({ error: cv.error }); return; }
    cleanConsolidated = cv.normalized;
  }
  db.prepare('UPDATE invoices SET eway_bill_no = ?, eway_valid_until = ?, consolidated_eway_bill_no = ? WHERE id = ?').run(cleanEwb, cleanValid, cleanConsolidated, id);
  logAudit(inv.company_id, 'EWAYBILL', 'invoice', id, `Saved manual E-Way Bill ${cleanEwb} for ${inv.invoice_no}`);
  res.json(db.prepare('SELECT * FROM invoices WHERE id = ?').get(id));
});


// RCM self-invoice document (CGST s.31(3)(f) + Rule 47A; IRN from 1 Jan 2027
// for RCMDOM/RCMIMP when turnover > Rs 5cr — Notification 04/2026-CT)
app.post('/api/invoices/:id/rcm-self-invoice', (req, res) => {
  const id = Number(req.params.id);
  const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(id) as unknown as Invoice | undefined;
  if (!inv) { res.status(404).json({ error: 'Invoice not found' }); return; }
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(inv.company_id) as unknown as Company;
  const party = db.prepare('SELECT * FROM parties WHERE id = ?').get(inv.party_id) as unknown as Party | undefined;
  const body = req.body as any;
  const metaObj: any = (() => { try { return JSON.parse((inv as any).meta_json || '{}'); } catch { return {}; } })();
  const rcm = classifyRcmSelfInvoice({
    doc_type: inv.doc_type, invoice_date: inv.invoice_date,
    supply_received_date: body.supply_received_date || metaObj.supply_received_date || inv.invoice_date,
    self_invoice_date: body.self_invoice_date || inv.invoice_date,
    reverse_charge: body.reverse_charge !== false,
    import_of_services: body.import_of_services === true || metaObj.import_of_services === true,
    supplier_gstin: party?.gstin, supplier_gst_treatment: party?.gst_treatment,
    annual_turnover: Number(company.annual_turnover || 0), irn: inv.irn,
  });
  if (!rcm.self_invoice_required || !rcm.supply_type) {
    res.status(400).json({ error: rcm.warnings[0] || 'Ye document RCM self-invoice category (RCMDOM/RCMIMP) me nahi aata.', warnings: rcm.warnings });
    return;
  }
  const selfNo = String(body.self_invoice_no || (inv as any).self_invoice_no || `SI-${inv.invoice_no}`).trim();
  const selfDate = String(body.self_invoice_date || inv.invoice_date).slice(0, 10);
  const received = String(body.supply_received_date || metaObj.supply_received_date || inv.invoice_date).slice(0, 10);
  db.prepare('UPDATE invoices SET rcm_supply_type = ?, self_invoice_no = ?, self_invoice_date = ?, supply_received_date = ? WHERE id = ?')
    .run(rcm.supply_type, selfNo, selfDate, received, id);
  logAudit(inv.company_id, 'RCM_SELF_INVOICE', 'invoice', id, `Self-invoice ${selfNo} (${rcm.supply_type}) for ${inv.invoice_no}`);
  const updated = db.prepare('SELECT * FROM invoices WHERE id = ?').get(id) as any;
  res.json({ ...updated, supply_type: rcm.supply_type, irn_required: rcm.irn_required, self_invoice_deadline: rcm.deadline, compliance_warnings: rcm.warnings });
});

app.get('/api/invoices/:id/rcm-einvoice-json', (req, res) => {
  const id = Number(req.params.id);
  const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(id) as unknown as Invoice | undefined;
  if (!inv) { res.status(404).json({ error: 'Invoice not found' }); return; }
  const supplyType = (inv as any).rcm_supply_type as RcmSupplyType | '';
  if (supplyType !== 'RCMDOM' && supplyType !== 'RCMIMP') {
    res.status(400).json({ error: 'Pehle RCM self-invoice banao (POST /rcm-self-invoice) — ye document RCMDOM/RCMIMP nahi hai.' });
    return;
  }
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(inv.company_id) as unknown as Company;
  const party = db.prepare('SELECT * FROM parties WHERE id = ?').get(inv.party_id) as unknown as Party | undefined;
  const items = db.prepare('SELECT * FROM invoice_items WHERE invoice_id = ?').all(id) as unknown as InvoiceItem[];
  const built = buildRcmSelfInvoiceJson(company, inv as any, party, items, supplyType);
  if (!built.ok || !built.json) { res.status(400).json({ error: built.errors[0], errors: built.errors }); return; }
  res.json({ filename: `rcm-einvoice-${supplyType}-${(inv as any).self_invoice_no || inv.invoice_no}.json`, einvoice_json: built.json });
});

// GSTR-7A Table 7 invoice-wise working (Notification 05/2026-CT, 1 Jan 2027)
app.post('/api/gstr7a/table7', (req, res) => {
  const rows = Array.isArray((req.body as any)?.rows) ? (req.body as any).rows : [];
  const result = buildGstr7aTable7(rows);
  if (result.errors.length) { res.status(400).json({ ...result, error: result.errors[0] }); return; }
  res.json(result);
});

app.post('/api/invoices/:id/convert-return', (req, res) => {
  const id = Number(req.params.id);
  const orig = db.prepare('SELECT * FROM invoices WHERE id = ?').get(id) as Invoice | undefined;
  if (!orig) {
    res.status(404).json({ error: 'Invoice not found' });
    return;
  }
  if (orig.doc_type !== 'sale' && orig.doc_type !== 'purchase') {
    res.status(400).json({ error: 'Only Sale or Purchase invoices can be converted to a Return.' });
    return;
  }
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(orig.company_id) as Company | undefined;
  const today = isValidDateStr(req.body?.invoice_date) ? req.body.invoice_date
    : isValidDateStr(req.body?.date) ? req.body.date
    : new Date().toISOString().slice(0, 10);
  if (company?.books_locked_until && today <= company.books_locked_until) {
    res.status(403).json({ error: `Books are locked until ${company.books_locked_until}` });
    return;
  }
  const returnType = orig.doc_type === 'sale' ? 'credit_note' : 'debit_note';
  const prefix = returnType === 'credit_note' ? 'CN' : 'DN';
  const countRow = db
    .prepare('SELECT COUNT(*) as c FROM invoices WHERE company_id = ? AND doc_type = ?')
    .get(orig.company_id, returnType) as { c: number };
  const retNo = `${prefix}-${String(countRow.c + 1).padStart(4, '0')}`;
  const origLines = db.prepare('SELECT * FROM invoice_items WHERE invoice_id = ?').all(id) as unknown as InvoiceItem[];
  // Purchase return (debit note) reduces stock — same negative-stock guard.
  if (returnType === 'debit_note' && company) {
    const stockErr = negativeStockError(company, origLines);
    if (stockErr) {
      res.status(400).json({ error: stockErr });
      return;
    }
  }

  let newId = 0;
  db.exec('BEGIN');
  try {
    const info = db
      .prepare(
        `INSERT INTO invoices (company_id, invoice_no, doc_type, invoice_date, party_id, place_of_supply, is_interstate, subtotal, cgst_total, sgst_total, igst_total, cess_total, round_off, grand_total, status, orig_invoice_no, orig_invoice_date, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?, ?, ?)`,
      )
      .run(
        orig.company_id,
        retNo,
        returnType,
        today,
        orig.party_id,
        orig.place_of_supply,
        orig.is_interstate,
        orig.subtotal,
        orig.cgst_total,
        orig.sgst_total,
        orig.igst_total,
        orig.cess_total,
        orig.round_off,
        orig.grand_total,
        orig.invoice_no,
        orig.invoice_date,
        `Return against ${orig.invoice_no}`,
      );
    newId = Number(info.lastInsertRowid);
    const insLine = db.prepare(
      `INSERT INTO invoice_items (invoice_id, item_id, item_name, hsn_sac, qty, rate, discount_pct, taxable_value, gst_rate, cgst, sgst, igst, cess, line_total)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const adjStock = db.prepare('UPDATE items SET stock_qty = stock_qty + ? WHERE id = ? AND company_id = ?');
    for (const ln of origLines) {
      insLine.run(
        newId,
        ln.item_id ?? null,
        ln.item_name,
        ln.hsn_sac,
        ln.qty,
        ln.rate,
        ln.discount_pct,
        ln.taxable_value,
        ln.gst_rate,
        ln.cgst,
        ln.sgst,
        ln.igst,
        ln.cess,
        ln.line_total,
      );
      if (ln.item_id) {
        const delta = returnType === 'credit_note' ? ln.qty : -ln.qty;
        adjStock.run(delta, ln.item_id, orig.company_id);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  refreshInvoicePaidStatus(id);
  logAudit(orig.company_id, 'CONVERT_RETURN', 'invoice', newId, `Created ${returnType} ${retNo} from ${orig.invoice_no}`);
  res.status(201).json(db.prepare('SELECT * FROM invoices WHERE id = ?').get(newId));
});

// GST Returns
app.get('/api/gst-returns', (req, res) => {
  const companyId = Number(req.query.companyId);
  const period = String(req.query.period || '2026-12');
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as Company | undefined;
  if (!company) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }

  const invoices = db
    .prepare("SELECT * FROM invoices WHERE company_id = ? AND invoice_date LIKE ? AND status != 'cancelled'")
    .all(companyId, `${period}%`) as unknown as Array<Invoice & { party?: Party; items: InvoiceItem[] }>;

  const getParty = db.prepare('SELECT * FROM parties WHERE id = ?');
  const getLines = db.prepare('SELECT * FROM invoice_items WHERE invoice_id = ?');

  for (const inv of invoices) {
    inv.party = getParty.get(inv.party_id) as unknown as Party;
    inv.items = getLines.all(inv.id) as unknown as InvoiceItem[];
  }

  const allFyInvoices = db
    .prepare("SELECT * FROM invoices WHERE company_id = ? AND status != 'cancelled'")
    .all(companyId) as unknown as Array<Invoice & { party?: Party; items: InvoiceItem[] }>;
  for (const inv of allFyInvoices) {
    inv.party = getParty.get(inv.party_id) as unknown as Party;
    inv.items = getLines.all(inv.id) as unknown as InvoiceItem[];
  }
  const expenseItcFor = (periodPrefix: string | null) => {
    const rows = db.prepare(
      `SELECT COALESCE(SUM(gst_amount),0) t FROM expenses WHERE company_id = ? ${periodPrefix ? 'AND expense_date LIKE ?' : ''}`,
    ).get(...(periodPrefix ? [companyId, `${periodPrefix}%`] : [companyId])) as { t: number };
    const half = round2(Number(rows.t || 0) / 2);
    return { cgst: half, sgst: round2(Number(rows.t || 0) - half), igst: 0, cess: 0 };
  };
  const advReceived = Number((db.prepare(
    "SELECT COALESCE(SUM(amount),0) t FROM payments WHERE company_id = ? AND is_advance = 1 AND payment_type = 'in' AND payment_date LIKE ?",
  ).get(companyId, `${period}%`) as { t: number }).t || 0);
  const advAdjusted = Number((db.prepare(
    `SELECT COALESCE(SUM(p.amount),0) t FROM payments p JOIN invoices i ON i.id = p.invoice_id
     WHERE p.company_id = ? AND p.is_advance = 1 AND p.payment_type = 'in' AND i.invoice_date LIKE ?`,
  ).get(companyId, `${period}%`) as { t: number }).t || 0);
  const fySummary = buildGstReturnSummary(period, company, allFyInvoices, { expenseItc: expenseItcFor(null) });
  const gstr9 = {
    fy_label: company.fy_start ? `FY ${company.fy_start.slice(0, 4)}-${String(Number(company.fy_start.slice(0, 4)) + 1).slice(-2)}` : 'FY 2026-27',
    outward_taxable: fySummary.gstr3b.outward_taxable,
    outward_tax: Math.round((fySummary.gstr3b.outward_cgst + fySummary.gstr3b.outward_sgst + fySummary.gstr3b.outward_igst + fySummary.gstr3b.outward_cess) * 100) / 100,
    inward_itc: Math.round((fySummary.gstr3b.itc_cgst + fySummary.gstr3b.itc_sgst + fySummary.gstr3b.itc_igst + fySummary.gstr3b.itc_cess) * 100) / 100,
    net_payable: fySummary.gstr3b.total_net_payable,
    invoice_count: allFyInvoices.filter((i) => i.doc_type === 'sale').length,
    credit_note_count: allFyInvoices.filter((i) => i.doc_type === 'credit_note').length,
  };

  const itc180Warnings = (db.prepare(
    `SELECT i.invoice_no, i.invoice_date, i.grand_total, p.name AS party_name,
       COALESCE((SELECT SUM(amount) FROM payments WHERE invoice_id = i.id AND payment_type = 'out'), 0) AS paid
     FROM invoices i JOIN parties p ON p.id = i.party_id
     WHERE i.company_id = ? AND i.doc_type = 'purchase' AND i.status NOT IN ('cancelled','draft')
       AND date(i.invoice_date, '+180 days') < date('now')`,
  ).all(companyId) as Array<{invoice_no:string;invoice_date:string;grand_total:number;party_name:string;paid:number}>)
    .filter((r) => r.paid < r.grand_total - 0.01)
    .map((r) => ({
      invoice_no: r.invoice_no, invoice_date: r.invoice_date, party_name: r.party_name,
      unpaid: round2(r.grand_total - r.paid),
      message: `ITC reversal risk (Rule 37): supplier not paid within 180 days of ${r.invoice_date} — reverse ITC with interest, re-claim on payment`,
    }));
  res.json({
    ...buildGstReturnSummary(period, company, invoices, {
      expenseItc: expenseItcFor(period), advanceReceived: advReceived, advanceAdjusted: advAdjusted,
    }),
    gstr9, itc_180_day_warnings: itc180Warnings,
  });
});

// GSTR-1 portal-upload JSON (gst.gov.in -> Prepare Offline -> Upload).
// Separate from the summary above: this returns the GSTN offline-tool
// shaped file plus warnings for anything the data cannot fill honestly
// (Table 11 advance rate/POS, export shipping-bill details, ...).
app.get('/api/gst-returns/gstr1-portal-json', (req, res) => {
  const companyId = Number(req.query.companyId);
  const period = String(req.query.period || '');
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as Company | undefined;
  if (!company) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }

  // All statuses: cancelled documents still count in Table 13, drafts are
  // reported as a warning by the builder.
  const docs = db
    .prepare('SELECT * FROM invoices WHERE company_id = ? AND invoice_date LIKE ?')
    .all(companyId, `${period}%`) as unknown as Gstr1PortalDoc[];
  const getParty = db.prepare('SELECT * FROM parties WHERE id = ?');
  const getLines = db.prepare(
    `SELECT ii.*, i.unit AS unit FROM invoice_items ii
     LEFT JOIN items i ON i.id = ii.item_id WHERE ii.invoice_id = ?`,
  );
  for (const doc of docs) {
    doc.party = getParty.get(doc.party_id) as unknown as Party;
    doc.items = getLines.all(doc.id) as unknown as Gstr1PortalDoc['items'];
  }

  const advReceived = Number((db.prepare(
    "SELECT COALESCE(SUM(amount),0) t FROM payments WHERE company_id = ? AND is_advance = 1 AND payment_type = 'in' AND payment_date LIKE ?",
  ).get(companyId, `${period}%`) as { t: number }).t || 0);
  const advAdjusted = Number((db.prepare(
    `SELECT COALESCE(SUM(p.amount),0) t FROM payments p JOIN invoices i ON i.id = p.invoice_id
     WHERE p.company_id = ? AND p.is_advance = 1 AND p.payment_type = 'in' AND i.invoice_date LIKE ?`,
  ).get(companyId, `${period}%`) as { t: number }).t || 0);
  const receiptVouchers = (db.prepare(
    "SELECT payment_no FROM payments WHERE company_id = ? AND is_advance = 1 AND payment_type = 'in' AND payment_date LIKE ? ORDER BY payment_no",
  ).all(companyId, `${period}%`) as Array<{ payment_no: string }>)
    .map((r) => ({ voucher_no: r.payment_no }));

  const result = buildGstr1PortalJson(period, company, docs, {
    advanceReceivedUnstructuredTotal: advReceived,
    advanceAdjustedUnstructuredTotal: advAdjusted,
    receiptVouchers,
  });
  if (!result.ok) {
    res.status(400).json({ error: result.errors[0], errors: result.errors, warnings: result.warnings });
    return;
  }
  logAudit(companyId, 'GSTR1_PORTAL_JSON', 'gst_return', null,
    `GSTR-1 portal JSON banaya period ${period} (${result.filename}), ${result.warnings.length} warning ke saath`);
  res.json(result);
});

// Audit Trails
app.get('/api/audit-trails', (req, res) => {
  const companyId = Number(req.query.companyId);
  const rows = db
    .prepare('SELECT * FROM audit_trails WHERE company_id = ? ORDER BY id DESC LIMIT ?')
    .all(companyId, Math.min(1000, Math.max(1, Number(req.query.limit) || 100)));
  res.json(rows);
});

// Party Ledger
app.get('/api/parties/:id/ledger', (req, res) => {
  const partyId = Number(req.params.id);
  const party = db.prepare('SELECT * FROM parties WHERE id = ?').get(partyId) as unknown as Party | undefined;
  if (!party) {
    res.status(404).json({ error: 'Party not found' });
    return;
  }
  const invs = db
    .prepare("SELECT invoice_no, doc_type, invoice_date, grand_total, notes FROM invoices WHERE party_id = ? AND status NOT IN ('cancelled', 'draft')")
    .all(partyId) as Array<{ invoice_no: string; doc_type: string; invoice_date: string; grand_total: number; notes: string }>;
  const pays = db
    .prepare('SELECT payment_no, payment_type, payment_date, amount, mode, notes FROM payments WHERE party_id = ?')
    .all(partyId) as Array<{ payment_no: string; payment_type: string; payment_date: string; amount: number; mode: string; notes: string }>;

  const events: Array<{ date: string; ref: string; type: 'opening' | 'invoice' | 'payment'; debit: number; credit: number; notes: string }> = [
    {
      date: (db.prepare('SELECT fy_start FROM companies WHERE id = ?').get(party.company_id) as { fy_start?: string } | undefined)?.fy_start || party.created_at.slice(0, 10),
      ref: 'OPENING',
      type: 'opening',
      debit: party.opening_balance > 0 ? party.opening_balance : 0,
      credit: party.opening_balance < 0 ? Math.abs(party.opening_balance) : 0,
      notes: 'Opening Balance',
    },
  ];
  for (const inv of invs) {
    // DN always debits the party (customer owes more / supplier owed less);
    // CN credits a customer, debits a supplier (payable reduced).
    const isDebit = inv.doc_type === 'sale' || inv.doc_type === 'debit_note' ||
      (inv.doc_type === 'credit_note' && party.type === 'supplier');
    events.push({
      date: inv.invoice_date,
      ref: inv.invoice_no,
      type: 'invoice',
      debit: isDebit ? inv.grand_total : 0,
      credit: isDebit ? 0 : inv.grand_total,
      notes: `${inv.doc_type.toUpperCase()} ${inv.notes || ''}`.trim(),
    });
  }
  for (const pay of pays) {
    events.push({
      date: pay.payment_date,
      ref: pay.payment_no,
      type: 'payment',
      debit: pay.payment_type === 'out' ? pay.amount : 0,
      credit: pay.payment_type === 'in' ? pay.amount : 0,
      notes: `Payment ${pay.payment_type.toUpperCase()} (${pay.mode}) ${pay.notes || ''}`.trim(),
    });
  }
  events.sort((a, b) => (a.type === 'opening' ? -1 : b.type === 'opening' ? 1 : a.date.localeCompare(b.date)));
  let bal = 0;
  const ledger = events.map((e) => {
    bal = Math.round((bal + e.debit - e.credit) * 100) / 100;
    return { ...e, balance: bal };
  });
  res.json({ party, ledger, closing_balance: bal });
});

// Payments
app.get('/api/payments', (req, res) => {
  const companyId = Number(req.query.companyId);
  const rows = db
    .prepare(
      `SELECT pay.*, p.name as party_name
       FROM payments pay JOIN parties p ON p.id = pay.party_id
       WHERE pay.company_id = ? ORDER BY pay.payment_date DESC, pay.id DESC`,
    )
    .all(companyId);
  res.json(rows);
});

app.post('/api/payments', (req, res) => {
  const { company_id, payment_no, payment_type, payment_date, party_id, invoice_id, mode, amount, reference_no, notes } = req.body;
  const companyId = Number(company_id);
  const partyId = Number(party_id);
  const amt = round2(Number(amount));
  if (!companyId || !partyId || !Number.isFinite(amt) || amt <= 0) {
    res.status(400).json({ error: 'company_id, party_id, and a positive amount are required' });
    return;
  }
  if (payment_type && payment_type !== 'in' && payment_type !== 'out') {
    res.status(400).json({ error: "payment_type must be 'in' or 'out'" });
    return;
  }
  const pDate = payment_date || new Date().toISOString().slice(0, 10);
  if (!isValidDateStr(pDate)) {
    res.status(400).json({ error: `Invalid payment date "${pDate}"` });
    return;
  }
  const lockErr = assertBooksUnlocked(companyId, pDate);
  if (lockErr) {
    res.status(lockErr === 'Company not found' ? 404 : 403).json({ error: lockErr });
    return;
  }
  // The party must belong to this company; a payment cannot be booked
  // against another company's party.
  const party = db.prepare('SELECT id FROM parties WHERE id = ? AND company_id = ?').get(partyId, companyId);
  if (!party) {
    res.status(400).json({ error: 'Party does not belong to this company' });
    return;
  }

  // When linked to an invoice, the invoice must be this company's, this
  // party's, active (not draft/cancelled), settled in the correct direction,
  // and the amount must not exceed what is still outstanding on it.
  let invoice:
    | { id: number; company_id: number; party_id: number; doc_type: string; grand_total: number; status: string; invoice_no: string }
    | undefined;
  let direction: 'in' | 'out' = payment_type || 'in';
  if (invoice_id) {
    invoice = db
      .prepare('SELECT id, company_id, party_id, doc_type, grand_total, status, invoice_no FROM invoices WHERE id = ?')
      .get(Number(invoice_id)) as typeof invoice;
    if (!invoice) {
      res.status(404).json({ error: 'Invoice not found' });
      return;
    }
    if (invoice.company_id !== companyId) {
      res.status(400).json({ error: 'Invoice belongs to another company' });
      return;
    }
    if (invoice.party_id !== partyId) {
      res.status(400).json({ error: 'Invoice belongs to another party' });
      return;
    }
    if (invoice.status === 'draft' || invoice.status === 'cancelled') {
      res.status(400).json({ error: `Cannot record a payment against a ${invoice.status} invoice` });
      return;
    }
    const expected = paymentDirectionForDoc(invoice.doc_type);
    if (payment_type && payment_type !== expected) {
      res.status(400).json({
        error: `A ${invoice.doc_type} invoice is settled by a payment-${expected}, not payment-${payment_type}`,
      });
      return;
    }
    direction = expected;
    // Payment cap is against the gross document (a credit note is settled
    // separately); net outstanding for ageing/status includes linked notes.
    const outstanding = Math.max(0, round2(invoice.grand_total - settledAgainstInvoice(invoice.id, invoice.doc_type)));
    if (amt > outstanding + 0.01) {
      res.status(400).json({
        error: `Overpayment rejected: only ₹${outstanding} is outstanding on ${invoice.invoice_no}, payment of ₹${amt} exceeds it`,
        code: 'overpayment',
        outstanding,
      });
      return;
    }
  }

  // Duplicate guards: same voucher number in the company, or the same bank
  // reference + amount + party + date (the classic double-entry of one UTR).
  const explicitNo = typeof payment_no === 'string' && payment_no.trim() ? payment_no.trim() : '';
  if (explicitNo) {
    const dupNo = db.prepare('SELECT id FROM payments WHERE company_id = ? AND payment_no = ?').get(companyId, explicitNo);
    if (dupNo) {
      res.status(409).json({ error: `Payment number ${explicitNo} already exists in this company`, code: 'duplicate_payment' });
      return;
    }
  }
  const refNo = typeof reference_no === 'string' ? reference_no.trim() : '';
  if (refNo) {
    const dupRef = db
      .prepare(
        `SELECT id FROM payments
         WHERE company_id = ? AND reference_no = ? AND party_id = ? AND payment_date = ? AND ABS(amount - ?) < 0.005`,
      )
      .get(companyId, refNo, partyId, pDate, amt);
    if (dupRef) {
      res.status(409).json({
        error: `Duplicate payment rejected: reference ${refNo} for ₹${amt} to this party on ${pDate} is already recorded`,
        code: 'duplicate_payment',
      });
      return;
    }
  }

  let paymentNo = explicitNo;
  if (!paymentNo) {
    // Auto voucher number that cannot collide with the duplicate guard above.
    for (let attempt = 0; attempt < 20 && !paymentNo; attempt++) {
      const candidate = `PAY-${Date.now().toString().slice(-6)}${attempt ? `-${attempt}` : ''}`;
      if (!db.prepare('SELECT id FROM payments WHERE company_id = ? AND payment_no = ?').get(companyId, candidate)) {
        paymentNo = candidate;
      }
    }
    if (!paymentNo) paymentNo = `PAY-${Date.now()}`;
  }

  let id = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    const resIns = db
      .prepare(
        `INSERT INTO payments (company_id, payment_no, payment_type, payment_date, party_id, invoice_id, mode, amount, reference_no, notes, is_advance)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(companyId, paymentNo, direction, pDate, partyId, invoice ? invoice.id : null, mode || 'upi', amt, refNo, notes || '', invoice ? 0 : 1);
    id = Number(resIns.lastInsertRowid);
    if (invoice) {
      // Paid ONLY when correct-direction payments cover the full grand total
      // (1 paisa tolerance). A partial payment leaves the invoice 'posted'
      // with the balance still outstanding.
      if (invoiceOutstanding(invoice) <= 0.01) {
        db.prepare("UPDATE invoices SET status = 'paid' WHERE id = ?").run(invoice.id);
      } else if (invoice.status === 'paid') {
        // Legacy rows marked paid by a partial payment go back to posted.
        db.prepare("UPDATE invoices SET status = 'posted' WHERE id = ?").run(invoice.id);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  logAudit(companyId, 'PAYMENT', 'payment', id, `Recorded Payment-${direction.toUpperCase()} ₹${amt} via ${mode || 'upi'}`);
  res.status(201).json(db.prepare('SELECT * FROM payments WHERE id = ?').get(id));
});

// ---------------------------------------------------------------------------
// Full company backup / restore (JSON)
// Backup: every table that belongs to the company (discovered from the
// schema, so new company tables are included automatically) plus child rows
// (invoice_items / estimate_items) and the company row, with version + date.
// The SMTP password is never written into a backup file.
// Restore: one transaction; rows already present are skipped (restoring the
// same file twice creates no duplicates), deleted rows come back, and an
// invalid file is rejected before anything is written. Existing rows are
// never overwritten — restore is a merge, not a rollback of edits.
// ---------------------------------------------------------------------------
const BACKUP_VERSION = 1;
const BACKUP_CHILD_TABLES: Record<string, string> = {
  invoice_items:
    'SELECT ii.* FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id WHERE i.company_id = ?',
  estimate_items:
    'SELECT ei.* FROM estimate_items ei JOIN estimates e ON e.id = ei.estimate_id WHERE e.company_id = ?',
};
const BACKUP_TABLE_ORDER = [
  'parties', 'items', 'bank_accounts', 'invoices', 'invoice_items', 'estimates', 'estimate_items',
  'payments', 'expenses', 'users', 'cheques', 'loans', 'item_batches', 'stock_transfers',
  'manufacturing_orders', 'fixed_assets', 'other_incomes', 'cash_adjustments', 'ledger_rules',
  'service_reminders', 'loyalty_txns', 'recurring_invoices', 'gst_recon_sessions',
  'client_compliance', 'email_settings', 'vendor_emails', 'bank_import_mappings',
  'bank_import_sessions', 'import_column_mappings', 'doc_checklists', 'doc_collection_items',
  'notices', 'tds_credits', 'bank_learned_ledgers', 'audit_trails',
];
// Foreign-key columns and the table their ids refer to (for id remapping when
// a backup is restored into a different company).
const BACKUP_FK_TABLES: Record<string, string> = {
  party_id: 'parties',
  item_id: 'items',
  invoice_id: 'invoices',
  estimate_id: 'estimates',
  bank_account_id: 'bank_accounts',
  finished_item_id: 'items',
  raw_item_id: 'items',
  converted_invoice_id: 'invoices',
};
// Voucher numbers that must stay unique per company even across a restore.
const BACKUP_NATURAL_KEYS: Record<string, string[]> = {
  invoices: ['company_id', 'invoice_no'],
  payments: ['company_id', 'payment_no'],
  estimates: ['company_id', 'quote_no'],
};

function allTableNames(): string[] {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>
  ).map((r) => r.name);
}

function tableColumns(table: string): Array<{ name: string; notnull: number; pk: number }> {
  return db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string; notnull: number; pk: number }>;
}

/** Company-owned tables in restore-safe (parent before child) order. */
function companyBackupTables(): string[] {
  const owned = allTableNames().filter(
    (t) =>
      t !== 'companies' &&
      (t in BACKUP_CHILD_TABLES || tableColumns(t).some((c) => c.name === 'company_id')),
  );
  const ordered = BACKUP_TABLE_ORDER.filter((t) => owned.includes(t));
  for (const t of owned) if (!ordered.includes(t)) ordered.push(t);
  return ordered;
}

app.get('/api/backup', (req, res) => {
  const companyId = Number(req.query.companyId);
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as Record<string, unknown> | undefined;
  if (!company) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }
  const tables: Record<string, Array<Record<string, unknown>>> = {};
  const counts: Record<string, number> = {};
  for (const table of companyBackupTables()) {
    const rows = (
      table in BACKUP_CHILD_TABLES
        ? db.prepare(BACKUP_CHILD_TABLES[table]).all(companyId)
        : db.prepare(`SELECT * FROM ${table} WHERE company_id = ?`).all(companyId)
    ) as Array<Record<string, unknown>>;
    if (table === 'email_settings') {
      // Never export the stored SMTP password into a backup file.
      for (const row of rows) delete row.password;
    }
    tables[table] = rows;
    counts[table] = rows.length;
  }
  logAudit(companyId, 'BACKUP', 'company', companyId, 'Full JSON backup downloaded');
  res.json({
    app: 'VyparCraft',
    version: BACKUP_VERSION,
    exported_at: new Date().toISOString(),
    company,
    tables,
    counts,
  });
});

app.post('/api/backup/restore', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const backup = (body.backup ?? body) as Record<string, unknown>;
  const invalid = (message: string) => res.status(400).json({ error: `Invalid backup file: ${message}` });

  if (!backup || typeof backup !== 'object' || Array.isArray(backup)) return invalid('expected a VyparCraft backup JSON object');
  if (backup.app !== 'VyparCraft') return invalid('missing VyparCraft app marker');
  if (backup.version !== BACKUP_VERSION) return invalid(`unsupported backup version ${String(backup.version)}`);
  if (typeof backup.exported_at !== 'string' || !backup.exported_at) return invalid('missing exported_at date');
  const backupCompany = backup.company as Record<string, unknown> | undefined;
  if (!backupCompany || typeof backupCompany !== 'object' || !Number(backupCompany.id) || !backupCompany.name) {
    return invalid('missing company record');
  }
  const backupTables = backup.tables as Record<string, unknown> | undefined;
  if (!backupTables || typeof backupTables !== 'object' || Array.isArray(backupTables)) {
    return invalid('missing tables object');
  }
  const knownTables = companyBackupTables();
  for (const [table, rows] of Object.entries(backupTables)) {
    if (!knownTables.includes(table)) return invalid(`unknown table "${table}"`);
    if (!Array.isArray(rows) || rows.some((r) => !r || typeof r !== 'object' || Array.isArray(r))) {
      return invalid(`table "${table}" must be an array of row objects`);
    }
    for (const row of rows as Array<Record<string, unknown>>) {
      if ('company_id' in row && Number(row.company_id) !== Number(backupCompany.id)) {
        return invalid(`table "${table}" contains a row of another company`);
      }
      for (const value of Object.values(row)) {
        if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) {
          return invalid(`table "${table}" contains a non-scalar value`);
        }
        if (typeof value === 'number' && !Number.isFinite(value)) return invalid(`table "${table}" contains a non-finite number`);
      }
    }
  }

  const backupCompanyId = Number(backupCompany.id);
  const requestedTarget = body.company_id ? Number(body.company_id) : backupCompanyId;
  const targetExists = db.prepare('SELECT id FROM companies WHERE id = ?').get(requestedTarget);
  if (!targetExists && requestedTarget !== backupCompanyId) {
    res.status(404).json({ error: 'Target company not found' });
    return;
  }
  // Same-company restore preserves original ids (deleted rows return with the
  // same id, present rows are skipped). Restoring into a different company
  // inserts fresh ids and remaps every foreign key.
  const preserveIds = requestedTarget === backupCompanyId;
  const restored: Record<string, number> = {};
  const skipped: Record<string, number> = {};
  const idMaps = new Map<string, Map<number, number>>();

  try {
    db.exec('BEGIN IMMEDIATE');
    db.exec('PRAGMA defer_foreign_keys = ON');
    if (!targetExists) {
      const cols = tableColumns('companies').map((c) => c.name).filter((c) => c in backupCompany);
      db.prepare(
        `INSERT INTO companies (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
      ).run(...cols.map((c) => backupCompany[c] as string | number | null));
    }

    for (const table of knownTables) {
      const rows = (backupTables[table] ?? []) as Array<Record<string, unknown>>;
      restored[table] = 0;
      skipped[table] = 0;
      const colInfo = tableColumns(table);
      const colNames = colInfo.map((c) => c.name);
      const notNull = new Map(colInfo.map((c) => [c.name, c.notnull === 1]));
      const idMap = new Map<number, number>();
      idMaps.set(table, idMap);
      const hasId = colNames.includes('id');

      for (const rawRow of rows) {
        const row: Record<string, string | number | null> = {};
        for (const col of colNames) {
          if (!(col in rawRow)) continue;
          const value = rawRow[col];
          row[col] = typeof value === 'boolean' ? (value ? 1 : 0) : (value as string | number | null);
        }
        if ('company_id' in row) row.company_id = requestedTarget;
        if (table === 'email_settings') row.password = '';
        if (!preserveIds) {
          for (const [col, refTable] of Object.entries(BACKUP_FK_TABLES)) {
            if (!(col in row) || row[col] === null) continue;
            const mapped = idMaps.get(refTable)?.get(Number(row[col]));
            if (mapped !== undefined) row[col] = mapped;
            else if (notNull.get(col)) throw new Error(`backup row in ${table} references a missing ${refTable} record`);
            else row[col] = null;
          }
        }

        const oldId = hasId && row.id !== null && row.id !== undefined ? Number(row.id) : null;
        let existingId: number | null = null;
        if (preserveIds && oldId !== null && hasId) {
          const found = db.prepare(`SELECT id FROM ${table} WHERE id = ?`).get(oldId) as { id: number } | undefined;
          if (found) existingId = found.id;
        }
        if (existingId === null && BACKUP_NATURAL_KEYS[table]) {
          const keyCols = BACKUP_NATURAL_KEYS[table];
          const found = db
            .prepare(`SELECT id FROM ${table} WHERE ${keyCols.map((c) => `${c} IS ?`).join(' AND ')}`)
            .get(...keyCols.map((c) => row[c] ?? null)) as { id: number } | undefined;
          if (found) existingId = found.id;
        }
        if (existingId === null && !preserveIds) {
          // Cross-company restore: an identical row already restored from this
          // file (same values, new id) counts as present, not a duplicate.
          const matchCols = colNames.filter((c) => c !== 'id' && c !== 'created_at' && c !== 'updated_at' && c in row);
          if (matchCols.length > 0) {
            const found = db
              .prepare(`SELECT ${hasId ? 'id' : 'rowid AS id'} FROM ${table} WHERE ${matchCols.map((c) => `${c} IS ?`).join(' AND ')}`)
              .get(...matchCols.map((c) => row[c])) as { id: number } | undefined;
            if (found) existingId = found.id;
          }
        }
        if (existingId !== null) {
          if (oldId !== null) idMap.set(oldId, existingId);
          skipped[table] += 1;
          continue;
        }

        const insertCols = colNames.filter((c) => c in row && (preserveIds || c !== 'id'));
        const result = db
          .prepare(`INSERT INTO ${table} (${insertCols.join(', ')}) VALUES (${insertCols.map(() => '?').join(', ')})`)
          .run(...insertCols.map((c) => row[c]));
        if (oldId !== null) idMap.set(oldId, preserveIds ? oldId : Number(result.lastInsertRowid));
        restored[table] += 1;
      }
    }

    const fkViolations = db.prepare('PRAGMA foreign_key_check').all() as unknown[];
    if (fkViolations.length > 0) throw new Error('backup contains references to missing records');
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* transaction already closed */
    }
    return invalid(err instanceof Error ? err.message : 'restore failed, nothing was changed');
  }

  const totalRestored = Object.values(restored).reduce((s, n) => s + n, 0);
  const totalSkipped = Object.values(skipped).reduce((s, n) => s + n, 0);
  logAudit(requestedTarget, 'RESTORE', 'company', requestedTarget, `Backup restored: ${totalRestored} row(s) restored, ${totalSkipped} already present`);
  res.json({ ok: true, company_id: requestedTarget, restored, skipped, total_restored: totalRestored, total_skipped: totalSkipped });
});

// Expenses
app.get('/api/expenses', (req, res) => {
  const companyId = Number(req.query.companyId);
  const rows = db.prepare('SELECT * FROM expenses WHERE company_id = ? ORDER BY expense_date DESC, id DESC').all(companyId);
  res.json(rows);
});

app.post('/api/expenses', (req, res) => {
  const { company_id, expense_date, category, vendor_name, amount, gst_amount, payment_mode, notes } = req.body;
  if (!company_id || !category || !(Number(amount) > 0)) {
    res.status(400).json({ error: 'company_id, category, and positive amount are required' });
    return;
  }
  const eDate = expense_date || new Date().toISOString().slice(0, 10);
  if (!isValidDateStr(eDate)) {
    res.status(400).json({ error: `Invalid expense date "${eDate}"` });
    return;
  }
  const lockErr = assertBooksUnlocked(Number(company_id), eDate);
  if (lockErr) {
    res.status(403).json({ error: lockErr });
    return;
  }
  const resIns = db
    .prepare(
      `INSERT INTO expenses (company_id, expense_date, category, vendor_name, amount, gst_amount, payment_mode, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      company_id,
      expense_date || new Date().toISOString().slice(0, 10),
      category,
      vendor_name || '',
      Number(amount),
      Number(gst_amount || 0),
      payment_mode || 'cash',
      notes || '',
    );
  const id = Number(resIns.lastInsertRowid);
  logAudit(company_id, 'EXPENSE', 'expense', id, `Recorded expense ${category}: ₹${amount}`);
  res.status(201).json(db.prepare('SELECT * FROM expenses WHERE id = ?').get(id));
});

app.delete('/api/expenses/:id', (req, res) => {
  const id = Number(req.params.id);
  const exp = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id) as unknown as { company_id: number; category: string; amount: number; expense_date: string } | undefined;
  if (!exp) {
    res.status(404).json({ error: 'Expense not found' });
    return;
  }
  const lockErr = assertBooksUnlocked(exp.company_id, exp.expense_date);
  if (lockErr) { res.status(403).json({ error: lockErr }); return; }
  db.prepare('DELETE FROM expenses WHERE id = ?').run(id);
  logAudit(exp.company_id, 'DELETE', 'expense', id, `Deleted expense ${exp.category} (₹${exp.amount})`);
  res.json({ ok: true });
});

// Estimates / Proforma
app.get('/api/estimates', (req, res) => {
  const companyId = Number(req.query.companyId);
  const rows = db
    .prepare(
      `SELECT e.*, p.name as party_name
       FROM estimates e JOIN parties p ON p.id = e.party_id
       WHERE e.company_id = ? ORDER BY e.quote_date DESC, e.id DESC`,
    )
    .all(companyId) as Array<Record<string, unknown>>;
  const getItems = db.prepare('SELECT * FROM estimate_items WHERE estimate_id = ?');
  for (const r of rows) {
    r.items = getItems.all(Number(r.id));
  }
  res.json(rows);
});

app.post('/api/estimates', (req, res) => {
  const { company_id, quote_no, doc_kind, quote_date, valid_until, party_id, place_of_supply, notes, items } = req.body as {
    company_id: number;
    quote_no: string;
    doc_kind: string;
    quote_date: string;
    valid_until: string;
    party_id: number;
    place_of_supply: string;
    notes: string;
    items: InvoiceItemInput[];
  };
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(company_id) as unknown as Company | undefined;
  if (!company || !items?.length) {
    res.status(400).json({ error: 'Valid company and at least one item required' });
    return;
  }
  const calc = computeInvoiceTax(company.state_code, place_of_supply || company.state_code, getCompanyRegistrationType(company), 'sale', items, { cessEnabled: company.cess_enabled !== 0 && company.cess_enabled !== false });
  const taxTotal = calc.cgst_total + calc.sgst_total + calc.igst_total + calc.cess_total;
  const estRes = db
    .prepare(
      `INSERT INTO estimates (company_id, quote_no, doc_kind, quote_date, valid_until, party_id, place_of_supply, subtotal, tax_total, grand_total, status, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
    )
    .run(company_id, quote_no, doc_kind || 'estimate', quote_date, valid_until || '', party_id, place_of_supply || company.state_code, calc.subtotal, taxTotal, calc.grand_total, notes || '');
  const estId = Number(estRes.lastInsertRowid);
  const insItem = db.prepare(
    'INSERT INTO estimate_items (estimate_id, item_id, item_name, hsn_sac, qty, rate, discount_pct, gst_rate, cess_rate) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  for (const l of items) {
    insItem.run(estId, l.item_id ?? null, l.item_name, l.hsn_sac, l.qty, l.rate, l.discount_pct || 0, l.gst_rate, l.cess_rate || 0);
  }
  if (doc_kind === 'delivery_challan') {
    // Goods leave on dispatch: stock out now, invoice (GST/receivable) later.
    const stockErr = negativeStockError(company, items);
    if (stockErr) {
      db.prepare('DELETE FROM estimates WHERE id = ?').run(estId);
      res.status(400).json({ error: stockErr });
      return;
    }
    const upd = db.prepare('UPDATE items SET stock_qty = MAX(0, stock_qty - ?) WHERE id = ?');
    for (const l of items) if (l.item_id) upd.run(l.qty, l.item_id);
    db.prepare('UPDATE estimates SET stock_moved = 1 WHERE id = ?').run(estId);
  }
  logAudit(company_id, 'CREATE', 'estimate', estId, `Created ${doc_kind || 'estimate'} ${quote_no} for ₹${calc.grand_total}`);
  res.status(201).json(db.prepare('SELECT * FROM estimates WHERE id = ?').get(estId));
});

app.post('/api/estimates/:id/convert', (req, res) => {
  const estId = Number(req.params.id);
  const est = db.prepare('SELECT * FROM estimates WHERE id = ?').get(estId) as Record<string, unknown> | undefined;
  if (!est || est.status === 'converted') {
    res.status(400).json({ error: 'Estimate not found or already converted' });
    return;
  }
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(Number(est.company_id)) as unknown as Company;
  const today = isValidDateStr(req.body?.invoice_date) ? req.body.invoice_date
    : isValidDateStr(req.body?.convert_date) ? req.body.convert_date
    : isValidDateStr(req.body?.date) ? req.body.date
    : new Date().toISOString().slice(0, 10);
  const lockErr = assertBooksUnlocked(company.id, today);
  if (lockErr) {
    res.status(403).json({ error: lockErr });
    return;
  }
  const items = db.prepare('SELECT * FROM estimate_items WHERE estimate_id = ?').all(estId) as unknown as InvoiceItemInput[];
  const targetDocType = String(est.doc_kind) === 'purchase_order' ? 'purchase' : 'sale';
  if (targetDocType === 'sale' && !est.stock_moved) {
    const stockErr = negativeStockError(company, items);
    if (stockErr) {
      res.status(400).json({ error: stockErr });
      return;
    }
  }
  const calc = computeInvoiceTax(company.state_code, String(est.place_of_supply), getCompanyRegistrationType(company), targetDocType, items, {
    cessEnabled: company.cess_enabled !== 0 && company.cess_enabled !== false,
  });
  const invPrefix = targetDocType === 'purchase' ? 'PINV' : 'INV';
  const invNo = `${invPrefix}-${String(est.quote_no).replace(/^(EST|PRO|SO|PO|DC)-/, '')}-${estId}`;
  const invRes = db
    .prepare(
      `INSERT INTO invoices (company_id, invoice_no, doc_type, invoice_date, party_id, place_of_supply, is_interstate, subtotal, cgst_total, sgst_total, igst_total, cess_total, round_off, grand_total, status, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?)`,
    )
    .run(
      company.id,
      invNo,
      targetDocType,
      today,
      Number(est.party_id),
      String(est.place_of_supply),
      calc.is_interstate ? 1 : 0,
      calc.subtotal,
      calc.cgst_total,
      calc.sgst_total,
      calc.igst_total,
      calc.cess_total,
      calc.round_off,
      calc.grand_total,
      `Converted from ${String(est.quote_no)}`,
    );
  const invId = Number(invRes.lastInsertRowid);
  const insLine = db.prepare(
    `INSERT INTO invoice_items (invoice_id, item_id, item_name, hsn_sac, qty, rate, discount_pct, taxable_value, gst_rate, cgst, sgst, igst, cess, line_total)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const updStock = db.prepare(
    targetDocType === 'purchase'
      ? 'UPDATE items SET stock_qty = stock_qty + ? WHERE id = ?'
      : 'UPDATE items SET stock_qty = MAX(0, stock_qty - ?) WHERE id = ?',
  );
  for (const l of calc.lines) {
    insLine.run(invId, l.item_id, l.item_name, l.hsn_sac, l.qty, l.rate, l.discount_pct, l.taxable_value, l.gst_rate, l.cgst, l.sgst, l.igst, l.cess, l.line_total);
    if (l.item_id && !est.stock_moved) updStock.run(l.qty, l.item_id);
  }
  db.prepare("UPDATE estimates SET status = 'converted', converted_invoice_id = ? WHERE id = ?").run(invId, estId);
  allocateAdvances({ id: invId, company_id: company.id, party_id: Number(est.party_id), doc_type: targetDocType, grand_total: calc.grand_total, invoice_no: invNo });
  logAudit(company.id, 'CONVERT', 'estimate', estId, `Converted ${String(est.quote_no)} to Tax Invoice ${invNo}`);
  res.json({ invoice_id: invId, invoice_no: invNo });
});

// GSTR-2B Reconciliation
app.post('/api/gstr2b/reconcile', (req, res) => {
  const { company_id, period, portal_bills } = req.body as {
    company_id: number;
    period: string;
    portal_bills: Array<{ invoice_no: string; supplier_gstin: string; taxable_value: number; tax: number }>;
  };

  const bookPurchases = db
    .prepare(
      `SELECT i.invoice_no, p.gstin as supplier_gstin, i.subtotal,
              (i.cgst_total + i.sgst_total + i.igst_total + i.cess_total) as total_tax
       FROM invoices i JOIN parties p ON p.id = i.party_id
       WHERE i.company_id = ? AND i.doc_type = 'purchase' AND i.invoice_date LIKE ? AND i.status != 'cancelled'`,
    )
    .all(company_id, `${period}%`) as Array<{
    invoice_no: string;
    supplier_gstin: string;
    subtotal: number;
    total_tax: number;
  }>;

  const bookMap = new Map(bookPurchases.map((b) => [`${(b.supplier_gstin || '').toUpperCase()}|${b.invoice_no.trim()}`, b]));
  const seenKeys = new Set<string>();
  const rows: Array<{
    invoice_no: string;
    supplier_gstin: string;
    portal_taxable: number;
    portal_tax: number;
    book_taxable: number;
    book_tax: number;
    status: 'matched' | 'mismatch' | 'missing_in_books' | 'missing_in_2b';
  }> = [];

  for (const pb of portal_bills || []) {
    const key = `${(pb.supplier_gstin || '').toUpperCase()}|${pb.invoice_no.trim()}`;
    seenKeys.add(key);
    const bk = bookMap.get(key);
    if (!bk) {
      rows.push({
        invoice_no: pb.invoice_no,
        supplier_gstin: pb.supplier_gstin,
        portal_taxable: pb.taxable_value,
        portal_tax: pb.tax,
        book_taxable: 0,
        book_tax: 0,
        status: 'missing_in_books',
      });
    } else {
      const diff = Math.abs(bk.subtotal - pb.taxable_value) + Math.abs(bk.total_tax - pb.tax);
      rows.push({
        invoice_no: pb.invoice_no,
        supplier_gstin: pb.supplier_gstin,
        portal_taxable: pb.taxable_value,
        portal_tax: pb.tax,
        book_taxable: bk.subtotal,
        book_tax: bk.total_tax,
        status: diff <= 1 ? 'matched' : 'mismatch',
      });
    }
  }

  for (const [key, bk] of bookMap.entries()) {
    if (!seenKeys.has(key)) {
      rows.push({
        invoice_no: bk.invoice_no,
        supplier_gstin: bk.supplier_gstin || 'UNREGISTERED',
        portal_taxable: 0,
        portal_tax: 0,
        book_taxable: bk.subtotal,
        book_tax: bk.total_tax,
        status: 'missing_in_2b',
      });
    }
  }

  const summary = {
    matched: rows.filter((r) => r.status === 'matched').length,
    mismatch: rows.filter((r) => r.status === 'mismatch').length,
    missing_in_books: rows.filter((r) => r.status === 'missing_in_books').length,
    missing_in_2b: rows.filter((r) => r.status === 'missing_in_2b').length,
  };

  res.json({ rows, summary });
});

// Advanced GST Reconciliation (2A / 2B / IMS vs purchase register)
app.post('/api/gst-recon/run', (req, res) => {
  const {
    company_id,
    company_gstin,
    mode,
    period_from,
    period_to,
    portal_docs,
    book_docs,
    gstr2a_docs,
    gstr2b_docs,
    use_vyparcraft_books,
    carry_forward,
    carry_forward_from,
    tolerance,
    ignore_amount_diff,
    ignore_date_diff,
    date_tolerance_days,
    clean_invoice_no,
    strip_fy_suffix,
    pan_level_match,
    suggest_matches,
  } = req.body as {
    company_id: number;
    company_gstin?: string;
    mode?: ReconMode;
    period_from?: string;
    period_to?: string;
    portal_docs?: ReconDoc[];
    book_docs?: ReconDoc[];
    gstr2a_docs?: ReconDoc[];
    gstr2b_docs?: ReconDoc[];
    use_vyparcraft_books?: boolean;
    carry_forward?: ReconDoc[];
    carry_forward_from?: string;
    tolerance?: number;
    ignore_amount_diff?: boolean;
    ignore_date_diff?: boolean;
    date_tolerance_days?: number;
    clean_invoice_no?: boolean;
    strip_fy_suffix?: boolean;
    pan_level_match?: boolean;
    suggest_matches?: boolean;
  };
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(company_id) as unknown as Company | undefined;
  if (!company) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }

  const effectiveMode: ReconMode = mode ?? '2B_vs_PR';
  const effectiveGstin = (company_gstin !== undefined ? company_gstin : company.gstin || '').trim().toUpperCase();
  const toIsoBound = (val: string | undefined, end: boolean) => {
    if (!val) return end ? '9999-12-31' : '0000-01-01';
    return /^\d{4}-\d{2}-\d{2}$/.test(val) ? val : end ? `${val}-31` : `${val}-01`;
  };

  let books: ReconDoc[] = (book_docs || []).map((d) => makeDoc({ ...d, source: 'books' }));
  if (use_vyparcraft_books && effectiveMode !== '2A_vs_2B') {
    const from = toIsoBound(period_from, false);
    const to = toIsoBound(period_to, true);
    const purchases = db
      .prepare(
        `SELECT i.*, p.name as party_name, p.gstin as party_gstin
         FROM invoices i JOIN parties p ON p.id = i.party_id
         WHERE i.company_id = ? AND i.doc_type IN ('purchase', 'debit_note')
           AND i.invoice_date BETWEEN ? AND ? AND i.status NOT IN ('cancelled', 'draft')
         ORDER BY i.invoice_date ASC`,
      )
      .all(company_id, from, to) as Array<Record<string, unknown>>;
    books = [
      ...books,
      ...purchases.map((p) =>
        makeDoc({
          id: `vyparcraft-${p.id}`,
          source: 'books',
          source_file: 'VyparCraft purchases',
          doc_type: p.doc_type === 'debit_note' ? 'debit_note' : 'invoice',
          supplier_name: String(p.party_name || ''),
          supplier_gstin: String(p.party_gstin || ''),
          recipient_gstin: effectiveGstin,
          invoice_no: String(p.invoice_no || ''),
          invoice_date: String(p.invoice_date || ''),
          taxable_value: Number(p.subtotal || 0),
          cgst: Number(p.cgst_total || 0),
          sgst: Number(p.sgst_total || 0),
          igst: Number(p.igst_total || 0),
          cess: Number(p.cess_total || 0),
          total_value: Number(p.grand_total || 0),
        }),
      ),
    ];
  }

  const portal = (portal_docs || []).map((d) => makeDoc({ ...d, source: d.source || 'portal' }));
  const docs2a = gstr2a_docs ? gstr2a_docs.map((d) => makeDoc({ ...d, source: 'gstr2a' })) : undefined;
  const docs2b = gstr2b_docs ? gstr2b_docs.map((d) => makeDoc({ ...d, source: 'gstr2b' })) : undefined;

  const result = reconcile(portal, books, {
    mode: effectiveMode,
    company_gstin: effectiveGstin,
    period_from,
    period_to,
    tolerance,
    ignore_amount_diff,
    ignore_date_diff,
    date_tolerance_days,
    clean_invoice_no,
    strip_fy_suffix,
    pan_level_match,
    suggest_matches,
    carry_forward: (carry_forward || []).map((d) => makeDoc({ ...d, source: 'portal', is_carry_forward: true })),
    carry_forward_from,
    current_period: (period_to || '').slice(0, 7),
    gstr2a_docs: docs2a,
    gstr2b_docs: docs2b,
  });
  res.json(result);
});

// Saved recon sessions (save & continue + carry-forward source)
app.get('/api/gst-recon/sessions', (req, res) => {
  const companyId = Number(req.query.companyId);
  const rows = db
    .prepare(
      `SELECT id, company_id, name, period_from, period_to, created_at, updated_at
       FROM gst_recon_sessions WHERE company_id = ? ORDER BY updated_at DESC, id DESC`,
    )
    .all(companyId);
  res.json(rows);
});

app.get('/api/gst-recon/sessions/:id', (req, res) => {
  const id = Number(req.params.id);
  const companyId = req.query.companyId ? Number(req.query.companyId) : null;
  const row = (companyId
    ? db.prepare('SELECT * FROM gst_recon_sessions WHERE id = ? AND company_id = ?').get(id, companyId)
    : db.prepare('SELECT * FROM gst_recon_sessions WHERE id = ?').get(id)) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ error: 'Session not found' });
    return;
  }
  let payload: unknown = {};
  try {
    payload = JSON.parse(String(row.payload_json || '{}'));
  } catch {
    payload = {};
  }
  res.json({ ...row, payload });
});

app.post('/api/gst-recon/sessions', (req, res) => {
  const { id, company_id, name, period_from, period_to, payload } = req.body as {
    id?: number;
    company_id: number;
    name: string;
    period_from?: string;
    period_to?: string;
    payload: unknown;
  };
  if (!company_id || !name) {
    res.status(400).json({ error: 'company_id and name are required' });
    return;
  }
  const payloadJson = JSON.stringify(payload ?? {});
  if (id) {
    db.prepare(
      `UPDATE gst_recon_sessions
       SET name = ?, period_from = ?, period_to = ?, payload_json = ?, updated_at = datetime('now')
       WHERE id = ? AND company_id = ?`,
    ).run(name, period_from || '', period_to || '', payloadJson, id, company_id);
    res.json({ id });
    return;
  }
  const result = db
    .prepare(
      `INSERT INTO gst_recon_sessions (company_id, name, period_from, period_to, payload_json)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(company_id, name, period_from || '', period_to || '', payloadJson);
  logAudit(company_id, 'CREATE', 'gst_recon_session', Number(result.lastInsertRowid), `Saved GST recon session "${name}"`);
  res.json({ id: Number(result.lastInsertRowid) });
});

app.delete('/api/gst-recon/sessions/:id', (req, res) => {
  const id = Number(req.params.id);
  const companyId = req.query.companyId ? Number(req.query.companyId) : null;
  if (companyId) {
    db.prepare('DELETE FROM gst_recon_sessions WHERE id = ? AND company_id = ?').run(id, companyId);
  } else {
    db.prepare('DELETE FROM gst_recon_sessions WHERE id = ?').run(id);
  }
  res.json({ ok: true });
});

// --- GST recon Excel export (native .xlsx, zero-dependency writer) ---
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const safeFilePart = (s: string | undefined) => String(s || '').replace(/[^a-zA-Z0-9._-]+/g, '_');

app.post('/api/gst-recon/export.xlsx', async (req, res) => {
  const { company_id, company_name, company_gstin, kind, vendor_gstin, result, manual, period_from, period_to, source_type } = req.body as {
    company_id: number;
    company_name?: string;
    company_gstin?: string;
    kind: 'full' | 'mismatches' | 'vendor' | 'all_vendors';
    vendor_gstin?: string;
    result: ReconResult;
    manual?: ManualOverrides;
    period_from?: string;
    period_to?: string;
    source_type?: string;
  };
  if (!result || !Array.isArray(result.rows)) {
    res.status(400).json({ error: 'A reconciliation result is required' });
    return;
  }
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(company_id) as unknown as Company | undefined;
  const meta: ReconExportMeta = {
    company_name: company_name || company?.name || '',
    company_gstin: company_gstin ?? company?.gstin ?? '',
    period_from,
    period_to,
    source_type,
  };
  const safeFrom = safeFilePart(period_from);
  const safeTo = safeFilePart(period_to);
  try {
    if (kind === 'all_vendors') {
      const zip = await buildAllVendorsZip(result, meta, manual || {});
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="gst-recon-vendors-${safeFrom}-${safeTo}.zip"`);
      res.send(Buffer.from(zip));
      return;
    }
    if (kind === 'vendor' && !vendor_gstin) {
      res.status(400).json({ error: 'vendor_gstin is required for a vendor report' });
      return;
    }
    const xlsx = await buildReconXlsx(kind, result, meta, manual || {}, vendor_gstin || '');
    const safeKind = safeFilePart(kind);
    const safeGstin = safeFilePart(vendor_gstin);
    const filename =
      kind === 'vendor'
        ? `gst-recon-${safeGstin}.xlsx`
        : `gst-recon-${safeKind}-${safeFrom}-${safeTo}.xlsx`;
    res.setHeader('Content-Type', XLSX_MIME);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(Buffer.from(xlsx));
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : 'Excel export failed' });
  }
});

// Vendor email Excel template download & bulk import
app.post('/api/gst-recon/vendor-emails/template.xlsx', async (req, res) => {
  const { vendors } = req.body as {
    vendors?: Array<{ supplier_gstin: string; supplier_name: string; email?: string }>;
  };
  try {
    const xlsx = await buildVendorEmailTemplateXlsx(Array.isArray(vendors) ? vendors : []);
    res.setHeader('Content-Type', XLSX_MIME);
    res.setHeader('Content-Disposition', 'attachment; filename="vendor-emails-template.xlsx"');
    res.send(Buffer.from(xlsx));
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : 'Template export failed' });
  }
});

app.post('/api/gst-recon/vendor-emails/import', (req, res) => {
  const { company_id, entries } = req.body as {
    company_id: number;
    entries: Array<{ supplier_gstin: string; email: string }>;
  };
  if (!company_id || !Array.isArray(entries)) {
    res.status(400).json({ error: 'company_id and entries array are required' });
    return;
  }
  const stmt = db.prepare(
    `INSERT INTO vendor_emails (company_id, supplier_gstin, email, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(company_id, supplier_gstin) DO UPDATE SET email = excluded.email, updated_at = datetime('now')`,
  );
  let imported = 0;
  let skipped = 0;
  db.exec('BEGIN');
  try {
    for (const entry of entries) {
      const gstin = String(entry.supplier_gstin || '').trim().toUpperCase();
      const email = String(entry.email || '').trim();
      if (!gstin || !isValidEmail(email)) {
        skipped++;
        continue;
      }
      stmt.run(company_id, gstin, email);
      imported++;
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: e instanceof Error ? e.message : 'Import failed' });
    return;
  }
  const all = db
    .prepare('SELECT supplier_gstin, email FROM vendor_emails WHERE company_id = ?')
    .all(company_id) as Array<{ supplier_gstin: string; email: string }>;
  logAudit(company_id, 'IMPORT', 'vendor_emails', company_id, `Imported ${imported} vendor emails (${skipped} skipped)`);
  res.json({
    ok: true,
    imported,
    skipped,
    vendor_emails: Object.fromEntries(all.map((v) => [v.supplier_gstin, v.email])),
  });
});

// --- Vendor email: SMTP settings, test mail, direct send with Excel attached ---
function loadSmtpSettings(companyId: number): SmtpSettings | null {
  const row = db.prepare('SELECT * FROM email_settings WHERE company_id = ?').get(companyId) as
    | Record<string, unknown>
    | undefined;
  if (!row) return null;
  return {
    host: String(row.host || ''),
    port: Number(row.port || 587),
    security: (String(row.security || 'starttls') as SmtpSettings['security']),
    username: String(row.username || ''),
    password: String(row.password || ''),
    from_name: String(row.from_name || ''),
    from_email: String(row.from_email || ''),
  };
}

app.get('/api/gst-recon/email-settings', (req, res) => {
  const companyId = Number(req.query.companyId);
  const settings = loadSmtpSettings(companyId);
  const vendorEmails = db
    .prepare('SELECT supplier_gstin, email FROM vendor_emails WHERE company_id = ?')
    .all(companyId) as Array<{ supplier_gstin: string; email: string }>;
  res.json({
    presets: SMTP_PRESETS,
    // Password is never returned to the client.
    settings: settings ? { ...settings, password: '', has_password: Boolean(settings.password) } : null,
    vendor_emails: Object.fromEntries(vendorEmails.map((v) => [v.supplier_gstin, v.email])),
  });
});

app.put('/api/gst-recon/email-settings', (req, res) => {
  const { company_id, host, port, security, username, password, from_name, from_email } = req.body as {
    company_id: number;
  } & Partial<SmtpSettings>;
  if (!company_id) {
    res.status(400).json({ error: 'company_id is required' });
    return;
  }
  const existing = loadSmtpSettings(company_id);
  const next: SmtpSettings = {
    host: (host ?? existing?.host ?? '').trim(),
    port: Number(port ?? existing?.port ?? 587),
    security: security ?? existing?.security ?? 'starttls',
    username: (username ?? existing?.username ?? '').trim(),
    // Empty password in the form means "keep the saved one".
    password: password ? password : existing?.password || '',
    from_name: (from_name ?? existing?.from_name ?? '').trim(),
    from_email: (from_email ?? existing?.from_email ?? '').trim(),
  };
  const errors = validateSmtpSettings(next);
  if (errors.length) {
    res.status(400).json({ error: errors.join('; ') });
    return;
  }
  db.prepare(
    `INSERT INTO email_settings (company_id, host, port, security, username, password, from_name, from_email, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(company_id) DO UPDATE SET host = excluded.host, port = excluded.port,
       security = excluded.security, username = excluded.username, password = excluded.password,
       from_name = excluded.from_name, from_email = excluded.from_email, updated_at = datetime('now')`,
  ).run(company_id, next.host, next.port, next.security, next.username, next.password, next.from_name, next.from_email);
  logAudit(company_id, 'UPDATE', 'email_settings', company_id, 'Updated SMTP settings for vendor emails');
  res.json({ ok: true, has_password: Boolean(next.password) });
});

app.post('/api/gst-recon/email-test', async (req, res) => {
  const { company_id, to } = req.body as { company_id: number; to?: string };
  const settings = loadSmtpSettings(company_id);
  if (!settings) {
    res.status(400).json({ error: 'Save SMTP settings first' });
    return;
  }
  const recipient = (to || settings.from_email || '').trim();
  if (!isValidEmail(recipient)) {
    res.status(400).json({ error: 'A valid test recipient email is required' });
    return;
  }
  try {
    await sendSmtpEmail(settings, {
      to: recipient,
      subject: 'VyparCraft test email — GST reconciliation vendor reports',
      text: 'This is a test email from VyparCraft. Your SMTP settings are working; vendor reconciliation reports can now be sent directly.',
    });
    res.json({ ok: true, to: recipient });
  } catch (e) {
    res.status(502).json({ error: e instanceof Error ? e.message : 'Test email failed' });
  }
});

const VENDOR_EMAIL_BATCH_SIZE = 10;
const VENDOR_EMAIL_MIN_DELAY_MS = 3000;
const VENDOR_EMAIL_MAX_DELAY_MS = 10000;

export function sanitizeAttachmentGstin(gstin: string): string {
  return String(gstin || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'vendor';
}

export function randomEmailDelayMs(
  minMs = VENDOR_EMAIL_MIN_DELAY_MS,
  maxMs = VENDOR_EMAIL_MAX_DELAY_MS,
): number {
  return minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function sendVendorEmailsInBatches<T>(
  items: T[],
  sendOne: (item: T) => Promise<{ ok: boolean; attempted: boolean }>,
  opts: {
    batchSize?: number;
    minDelayMs?: number;
    maxDelayMs?: number;
    delayFn?: (ms: number) => Promise<void>;
    shouldWait?: (item: T) => boolean;
  } = {},
): Promise<{ batches: number }> {
  const batchSize = Math.max(1, opts.batchSize ?? VENDOR_EMAIL_BATCH_SIZE);
  const minDelayMs = opts.minDelayMs ?? VENDOR_EMAIL_MIN_DELAY_MS;
  const maxDelayMs = opts.maxDelayMs ?? VENDOR_EMAIL_MAX_DELAY_MS;
  const wait = opts.delayFn ?? sleep;

  let batches = 0;
  let attemptedAny = false;
  for (let i = 0; i < items.length; i += batchSize) {
    batches++;
    const batch = items.slice(i, i + batchSize);
    for (const item of batch) {
      if (attemptedAny && (!opts.shouldWait || opts.shouldWait(item))) {
        await wait(randomEmailDelayMs(minDelayMs, maxDelayMs));
      }
      const res = await sendOne(item);
      if (res.attempted) attemptedAny = true;
    }
  }
  return { batches };
}

app.post('/api/gst-recon/send-vendor-emails', async (req, res) => {
  const { company_id, result, manual, period_from, period_to, source_type, vendors, batch_size } = req.body as {
    company_id: number;
    result: ReconResult;
    manual?: ManualOverrides;
    period_from?: string;
    period_to?: string;
    source_type?: string;
    vendors: Array<{ supplier_gstin: string; email: string }>;
    batch_size?: number;
  };
  if (!result || !Array.isArray(result.rows) || !Array.isArray(vendors) || vendors.length === 0) {
    res.status(400).json({ error: 'A reconciliation result and at least one vendor are required' });
    return;
  }
  const settings = loadSmtpSettings(company_id);
  if (!settings) {
    res.status(400).json({ error: 'Save SMTP settings first' });
    return;
  }
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(company_id) as unknown as Company | undefined;
  const meta: ReconExportMeta = {
    company_name: company?.name || '',
    company_gstin: company?.gstin || '',
    period_from,
    period_to,
    source_type,
  };

  const outcomes: Array<{ supplier_gstin: string; email: string; ok: boolean; error?: string }> = [];
  const safeBatchSize =
    typeof batch_size === 'number' && Number.isInteger(batch_size) && batch_size >= 1 && batch_size <= 50
      ? batch_size
      : VENDOR_EMAIL_BATCH_SIZE;

  const { batches } = await sendVendorEmailsInBatches(
    vendors,
    async (vendor) => {
      const gstin = (vendor.supplier_gstin || '').trim();
      const email = (vendor.email || '').trim();
      if (!isValidEmail(email)) {
        outcomes.push({ supplier_gstin: gstin, email, ok: false, error: 'Invalid or missing email address' });
        return { ok: false, attempted: false };
      }
      // Remember the address for next time, even if this send fails.
      db.prepare(
        `INSERT INTO vendor_emails (company_id, supplier_gstin, email, updated_at)
         VALUES (?, ?, ?, datetime('now'))
         ON CONFLICT(company_id, supplier_gstin) DO UPDATE SET email = excluded.email, updated_at = datetime('now')`,
      ).run(company_id, gstin, email);
      const safeGstin = sanitizeAttachmentGstin(gstin);
      try {
        const xlsx = await buildReconXlsx('vendor', result, meta, manual || {}, gstin);
        await sendSmtpEmail(settings, {
          to: email,
          subject: vendorEmailSubject(gstin, meta),
          text: vendorEmailBody(result, gstin, meta, manual || {}),
          attachments: [{ filename: `gst-recon-${safeGstin}.xlsx`, content: xlsx, content_type: XLSX_MIME }],
        });
        outcomes.push({ supplier_gstin: gstin, email, ok: true });
        return { ok: true, attempted: true };
      } catch (e) {
        outcomes.push({
          supplier_gstin: gstin,
          email,
          ok: false,
          error: e instanceof Error ? e.message : 'Send failed',
        });
        return { ok: false, attempted: true };
      }
    },
    { batchSize: safeBatchSize, shouldWait: (v) => isValidEmail((v.email || '').trim()) },
  );

  const sent = outcomes.filter((o) => o.ok).length;
  logAudit(
    company_id,
    'CREATE',
    'vendor_emails',
    company_id,
    `Sent ${sent}/${outcomes.length} vendor recon emails in ${batches} batch(es)`,
  );
  res.json({ ok: sent > 0, sent, failed: outcomes.length - sent, batches, outcomes });
});

// Tally XML Export
app.get('/api/export/tally-xml', (req, res) => {
  const companyId = Number(req.query.companyId);
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as unknown as Company | undefined;
  const invoices = db
    .prepare(
      `SELECT i.*, p.name as party_name FROM invoices i JOIN parties p ON p.id = i.party_id WHERE i.company_id = ? ORDER BY i.invoice_date ASC`,
    )
    .all(companyId) as unknown as Invoice[];

  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const vouchers = invoices
    .map(
      (inv) => `    <TALLYMESSAGE xmlns:UDF="TallyUDF">
      <VOUCHER VCHTYPE="${inv.doc_type === 'purchase' ? 'Purchase' : 'Sales'}" ACTION="Create">
        <DATE>${inv.invoice_date.replace(/-/g, '')}</DATE>
        <VOUCHERNUMBER>${esc(inv.invoice_no)}</VOUCHERNUMBER>
        <PARTYLEDGERNAME>${esc(inv.party_name || '')}</PARTYLEDGERNAME>
        <AMOUNT>${inv.grand_total}</AMOUNT>
      </VOUCHER>
    </TALLYMESSAGE>`,
    )
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
  <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>${esc(company?.name || 'VyparCraft')}</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC>
      <REQUESTDATA>
${vouchers}
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;
  res.setHeader('Content-Type', 'application/xml');
  res.setHeader('Content-Disposition', `attachment; filename="tally-vouchers-${companyId}.xml"`);
  res.send(xml);
});

// Users & Roles
app.get('/api/users', (req, res) => {
  const companyId = Number(req.query.companyId);
  res.json(db.prepare('SELECT * FROM users WHERE company_id = ? ORDER BY id ASC').all(companyId));
});

app.post('/api/users', (req, res) => {
  const { company_id, name, email, role } = req.body;
  if (!company_id || !name || !email) {
    res.status(400).json({ error: 'company_id, name, and email required' });
    return;
  }
  const r = db.prepare('INSERT INTO users (company_id, name, email, role) VALUES (?, ?, ?, ?)').run(company_id, name, email, role || 'biller');
  const id = Number(r.lastInsertRowid);
  logAudit(company_id, 'USER_ADD', 'user', id, `Added staff user ${name} (${role || 'biller'})`);
  res.status(201).json(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
});

app.delete('/api/users/:id', (req, res) => {
  const id = Number(req.params.id);
  const usr = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as { company_id: number; name: string } | undefined;
  if (!usr) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  logAudit(usr.company_id, 'USER_DEL', 'user', id, `Removed staff user ${usr.name}`);
  res.json({ ok: true });
});

// Phase A: Financial & Tax Reports
app.get('/api/reports/financial', (req, res) => {
  const companyId = Number(req.query.companyId);
  const fromDate = isValidDateStr(req.query.from) ? String(req.query.from) : null;
  const toDate = isValidDateStr(req.query.to) ? String(req.query.to) : null;
  const asOf = isValidDateStr(req.query.asOf) ? String(req.query.asOf)
    : isValidDateStr(req.query.today) ? String(req.query.today) : null;
  const allInvoices = db
    .prepare(
      `SELECT i.*, p.name as party_name, p.type as party_type FROM invoices i JOIN parties p ON p.id = i.party_id WHERE i.company_id = ? AND i.status != 'cancelled' AND i.status != 'draft'`,
    )
    .all(companyId) as unknown as Array<Invoice & { party_type: string }>;
  // P&L honours from/to; balance sheet is cumulative up to `to` (or all).
  const invoices = allInvoices.filter((i) => (!fromDate || i.invoice_date >= fromDate) && (!toDate || i.invoice_date <= toDate));
  const bsInvoices = allInvoices.filter((i) => !toDate || i.invoice_date <= toDate);
  const items = db.prepare('SELECT * FROM items WHERE company_id = ?').all(companyId) as unknown as Array<{
    id: number; name: string; sku: string; hsn_sac: string; stock_qty: number; min_stock: number; purchase_price: number; sale_price: number;
  }>;
  const itemPriceMap = new Map(items.map((it) => [it.id, it.purchase_price]));
  const allPayments = db
    .prepare(
      `SELECT pay.*, p.name as party_name, p.type as party_type FROM payments pay JOIN parties p ON p.id = pay.party_id WHERE pay.company_id = ?`,
    )
    .all(companyId) as unknown as Array<{ payment_no: string; payment_type: string; payment_date: string; party_name: string; party_type: string; party_id: number; amount: number; invoice_id: number | null; mode: string }>;
  const payments = allPayments.filter((x) => (!fromDate || x.payment_date >= fromDate) && (!toDate || x.payment_date <= toDate));
  const allExpenses = db.prepare('SELECT * FROM expenses WHERE company_id = ?').all(companyId) as unknown as Array<{
    expense_date: string; category: string; vendor_name: string; amount: number; gst_amount: number; payment_mode: string;
  }>;
  const expenses = allExpenses.filter((x) => (!fromDate || x.expense_date >= fromDate) && (!toDate || x.expense_date <= toDate));
  const loans = db.prepare('SELECT balance, principal FROM loans WHERE company_id = ?').all(companyId) as Array<{ balance: number; principal: number }>;
  const otherIncomes = (db.prepare('SELECT * FROM other_incomes WHERE company_id = ?').all(companyId) as Array<{income_date:string;amount:number;payment_mode:string;category:string}>)
    .filter((x) => (!fromDate || x.income_date >= fromDate) && (!toDate || x.income_date <= toDate));
  const journals = (db.prepare('SELECT * FROM journal_entries WHERE company_id = ?').all(companyId) as Array<{journal_date:string;lines_json:string;narration:string}>)
    .filter((x) => (!fromDate || x.journal_date >= fromDate) && (!toDate || x.journal_date <= toDate));
  const journalLines: Array<{account:string;debit:number;credit:number}> = [];
  for (const j of journals) { try { journalLines.push(...JSON.parse(j.lines_json)); } catch { /* ignore */ } }
  const partiesAll = db.prepare('SELECT id, type, opening_balance FROM parties WHERE company_id = ?').all(companyId) as Array<{id:number;type:string;opening_balance:number}>;

  const sales = invoices.filter((i) => i.doc_type === 'sale');
  const creditNotes = invoices.filter((i) => i.doc_type === 'credit_note' && i.party_type !== 'supplier');
  const purchases = invoices.filter((i) => i.doc_type === 'purchase');
  const debitNotes = invoices.filter((i) => i.doc_type === 'debit_note' && i.party_type !== 'supplier');
  const inwardNotes = invoices.filter((i) => (i.doc_type === 'credit_note' || i.doc_type === 'debit_note') && i.party_type === 'supplier');
  const docValue = (i: Invoice) => i.subtotal + Number(i.additional_charges || 0) + Number(i.round_off || 0);
  const salesRev = round2(sales.reduce((s, i) => s + docValue(i), 0) - creditNotes.reduce((s, i) => s + docValue(i), 0) + debitNotes.reduce((s, i) => s + docValue(i), 0));
  const purchaseCost = round2(purchases.reduce((s, i) => s + docValue(i), 0) - inwardNotes.reduce((s, i) => s + docValue(i), 0));
  const journalExpense = round2(journalLines
    .filter((l) => /salary|wages|rent|expense|depreciation|interest paid|charges/i.test(l.account) && !/payable|accrued|provision/i.test(l.account))
    .reduce((s, l) => s + Number(l.debit || 0) - Number(l.credit || 0), 0));
  const opExp = round2(expenses.reduce((s, e) => s + e.amount, 0) + journalExpense);
  const otherIncomeTotal = round2(otherIncomes.reduce((s, x) => s + x.amount, 0) +
    journalLines.filter((l) => /income/i.test(l.account)).reduce((s, l) => s + Number(l.credit || 0) - Number(l.debit || 0), 0));
  const openingStockValue = round2(items.reduce((s, it) => s + Number((it as unknown as {opening_stock_qty?:number}).opening_stock_qty || 0) * it.purchase_price, 0));
  const closingStock = round2(items.reduce((s, it) => s + it.stock_qty * it.purchase_price, 0));
  const cogs = round2(openingStockValue + purchaseCost - closingStock);
  const grossProfit = round2(salesRev - cogs);
  const netProfit = round2(grossProfit - opExp + otherIncomeTotal);

  const cashIn = payments.filter((p) => p.payment_type === 'in').reduce((s, p) => s + p.amount, 0);
  const cashOut = payments.filter((p) => p.payment_type === 'out').reduce((s, p) => s + p.amount, 0);
  const derived = cashBankBalances(companyId);
  const cashAndBank = round2(derived.cash + derived.bank);
  const settledByInvoice = new Map<string, number>();
  for (const p of allPayments) {
    if (!p.invoice_id) continue;
    const key = `${p.invoice_id}:${p.payment_type}`;
    settledByInvoice.set(key, round2((settledByInvoice.get(key) || 0) + p.amount));
  }
  const outstandingOf = (i: Invoice & { party_type?: string }): number =>
    Math.max(0, round2(i.grand_total - (settledByInvoice.get(`${i.id}:${paymentDirectionForDoc(i.doc_type)}`) || 0)));
  // Party ledger balances (Dr positive) incl. opening balances & advances.
  const partyBalance = new Map<number, number>();
  for (const pt of partiesAll) partyBalance.set(pt.id, Number(pt.opening_balance || 0));
  for (const i of bsInvoices) {
    const sign = i.doc_type === 'sale' ? 1
      : i.doc_type === 'purchase' ? -1
      : i.doc_type === 'debit_note' ? (i.party_type === 'supplier' ? 1 : 1)
      : (i.party_type === 'supplier' ? 1 : -1); // CN: supplier CN debits payable, customer CN credits receivable
    // Supplier DN (purchase return) debits the supplier (reduces payable): +.
    partyBalance.set(i.party_id, round2((partyBalance.get(i.party_id) || 0) + sign * i.grand_total));
  }
  for (const p of allPayments.filter((x) => !toDate || x.payment_date <= toDate)) {
    partyBalance.set(p.party_id, round2((partyBalance.get(p.party_id) || 0) + (p.payment_type === 'out' ? p.amount : -p.amount)));
  }
  let receivables = 0, payables = 0, customerAdvances = 0;
  for (const pt of partiesAll) {
    const bal = partyBalance.get(pt.id) || 0;
    if (pt.type === 'supplier') { if (bal < 0) payables += -bal; else receivables += bal; }
    else { if (bal > 0) receivables += bal; else customerAdvances += -bal; }
  }
  receivables = round2(receivables); payables = round2(payables); customerAdvances = round2(customerAdvances);
  const taxOf = (i: Invoice) => i.cgst_total + i.sgst_total + i.igst_total + i.cess_total;
  const bsSales = bsInvoices.filter((i) => i.doc_type === 'sale');
  const bsCn = bsInvoices.filter((i) => i.doc_type === 'credit_note' && i.party_type !== 'supplier');
  const bsDn = bsInvoices.filter((i) => i.doc_type === 'debit_note' && i.party_type !== 'supplier');
  const bsPur = bsInvoices.filter((i) => i.doc_type === 'purchase');
  const bsInward = bsInvoices.filter((i) => (i.doc_type === 'credit_note' || i.doc_type === 'debit_note') && i.party_type === 'supplier');
  const outTax = bsSales.reduce((s, i) => s + taxOf(i), 0) - bsCn.reduce((s, i) => s + taxOf(i), 0) + bsDn.reduce((s, i) => s + taxOf(i), 0);
  const expenseItcTotal = allExpenses.filter((x) => !toDate || x.expense_date <= toDate).reduce((s, e) => s + Number(e.gst_amount || 0), 0);
  const inTax = bsPur.reduce((s, i) => s + taxOf(i), 0) - bsInward.reduce((s, i) => s + taxOf(i), 0) + expenseItcTotal;
  const netGstPayable = Math.max(0, round2(outTax - inTax));
  const itcCarryForward = Math.max(0, round2(inTax - outTax));
  const loanTotal = loans.reduce((s, l) => s + l.balance, 0);
  // Opening capital = counterpart of opening balances only (bank, opening
  // cash, opening stock, party opening Dr-Cr). Not back-solved from BS.
  const openingBank = Number((db.prepare('SELECT COALESCE(SUM(opening_balance),0) t FROM bank_accounts WHERE company_id=?').get(companyId) as {t:number}).t || 0);
  const openingCash = Number((db.prepare(
    "SELECT COALESCE(SUM(amount),0) t FROM cash_adjustments WHERE company_id=? AND adj_type='add' AND lower(notes) LIKE '%opening%'",
  ).get(companyId) as {t:number}).t || 0);
  const capitalIntroduced = Number((db.prepare(
    "SELECT COALESCE(SUM(amount),0) t FROM cash_adjustments WHERE company_id=? AND adj_type='add' AND lower(notes) NOT LIKE '%opening%'",
  ).get(companyId) as {t:number}).t || 0);
  const drawings = Number((db.prepare(
    `SELECT COALESCE(SUM(amount),0) t FROM cash_adjustments WHERE company_id=? AND adj_type='reduce'
     AND lower(notes) NOT LIKE '%deposit%' AND lower(notes) NOT LIKE '%contra%'`,
  ).get(companyId) as {t:number}).t || 0);
  const partyOpeningNet = round2(partiesAll.reduce((s, pt) => s + Number(pt.opening_balance || 0), 0));
  const journalCapital = round2(journalLines.filter((l) => /capital/i.test(l.account))
    .reduce((s, l) => s + Number(l.credit || 0) - Number(l.debit || 0), 0));
  const openingCapital = round2(openingBank + openingCash + openingStockValue + partyOpeningNet + capitalIntroduced - drawings + journalCapital);
  const journalPayable = round2(journalLines
    .filter((l) => /payable|accrued|provision/i.test(l.account))
    .reduce((s, l) => s + Number(l.credit || 0) - Number(l.debit || 0), 0));

  const dayBook = [
    ...invoices.map((i) => ({
      date: i.invoice_date,
      ref: i.invoice_no,
      kind: i.doc_type.toUpperCase(),
      party: i.party_name || '',
      debit: i.doc_type === 'sale' || (i.doc_type === 'debit_note' && i.party_type !== 'supplier') ? i.grand_total : 0,
      credit: i.doc_type === 'purchase' || i.doc_type === 'credit_note' || (i.doc_type === 'debit_note' && i.party_type === 'supplier') ? i.grand_total : 0,
    })),
    ...payments.map((p) => ({
      date: p.payment_date,
      ref: p.payment_no,
      kind: `PAY-${p.payment_type.toUpperCase()}`,
      party: p.party_name,
      debit: p.payment_type === 'in' ? p.amount : 0,
      credit: p.payment_type === 'out' ? p.amount : 0,
    })),
    ...expenses.map((e) => ({
      date: e.expense_date,
      ref: e.category,
      kind: 'EXPENSE',
      party: e.vendor_name || e.category,
      debit: 0,
      credit: round2(e.amount + Number(e.gst_amount || 0)),
    })),
  ].sort((a, b) => b.date.localeCompare(a.date));

  const nowMs = asOf ? new Date(asOf + 'T00:00:00Z').getTime() : Date.now();
  const saleAging = bsSales
    .map((s) => ({ invoice: s, outstanding: outstandingOf(s) }))
    .filter(({ outstanding }) => outstanding > 0.01)
    .map(({ invoice: s, outstanding }) => {
      const daysOld = Math.max(0, Math.floor((nowMs - new Date(s.invoice_date).getTime()) / 86400000));
      const bucket = daysOld <= 30 ? '0-30 Days' : daysOld <= 60 ? '31-60 Days' : daysOld <= 90 ? '61-90 Days' : '90+ Days';
      return { invoice_no: s.invoice_no, party_name: s.party_name || '', invoice_date: s.invoice_date, days_old: daysOld, bucket, amount: outstanding };
    });

  const getInvLines = db.prepare('SELECT item_id, item_name, hsn_sac, qty, rate, discount_pct, taxable_value FROM invoice_items WHERE invoice_id = ?');
  const partyPnlMap = new Map<string, { party_name: string; sales: number; cost: number; invoice_count: number }>();
  const itemPnlMap = new Map<string, { item_name: string; hsn_sac: string; qty_sold: number; revenue: number; cost: number }>();
  const discountSummary: Array<{ invoice_no: string; date: string; party_name: string; discount_amount: number }> = [];

  const billWisePnl = sales.map((s) => {
    const lines = getInvLines.all(s.id) as Array<{
      item_id: number | null; item_name: string; hsn_sac: string; qty: number; rate: number; discount_pct: number; taxable_value: number;
    }>;
    let realCost = 0;
    let invDisc = 0;
    for (const l of lines) {
      const lineCost = l.item_id ? (itemPriceMap.get(l.item_id) ?? 0) * l.qty : 0;
      realCost += lineCost;
      invDisc += l.qty * l.rate * ((l.discount_pct || 0) / 100);
      const itemKey = `${l.item_name}__${l.hsn_sac}`;
      const prevItem = itemPnlMap.get(itemKey) ?? { item_name: l.item_name, hsn_sac: l.hsn_sac, qty_sold: 0, revenue: 0, cost: 0 };
      prevItem.qty_sold += l.qty;
      prevItem.revenue += l.taxable_value;
      prevItem.cost += lineCost;
      itemPnlMap.set(itemKey, prevItem);
    }
    realCost = Math.round(realCost * 100) / 100;
    if (invDisc > 0.01) {
      discountSummary.push({
        invoice_no: s.invoice_no,
        date: s.invoice_date,
        party_name: s.party_name || '',
        discount_amount: Math.round(invDisc * 100) / 100,
      });
    }
    const pName = s.party_name || 'Walk-in';
    const prevParty = partyPnlMap.get(pName) ?? { party_name: pName, sales: 0, cost: 0, invoice_count: 0 };
    prevParty.sales += s.subtotal;
    prevParty.cost += realCost;
    prevParty.invoice_count += 1;
    partyPnlMap.set(pName, prevParty);
    return { invoice_no: s.invoice_no, party_name: s.party_name || '', sale_value: s.subtotal, est_cost: realCost, margin: Math.round((s.subtotal - realCost) * 100) / 100 };
  });

  const partyWisePnl = [...partyPnlMap.values()]
    .map((p) => ({
      ...p,
      sales: Math.round(p.sales * 100) / 100,
      cost: Math.round(p.cost * 100) / 100,
      profit: Math.round((p.sales - p.cost) * 100) / 100,
    }))
    .sort((a, b) => b.sales - a.sales);

  const itemWisePnl = [...itemPnlMap.values()]
    .map((it) => {
      const profit = Math.round((it.revenue - it.cost) * 100) / 100;
      const revenue = Math.round(it.revenue * 100) / 100;
      const cost = Math.round(it.cost * 100) / 100;
      return {
        item_name: it.item_name,
        hsn_sac: it.hsn_sac,
        qty_sold: it.qty_sold,
        revenue,
        cost,
        profit,
        margin_pct: revenue > 0 ? Math.round((profit / revenue) * 1000) / 10 : 0,
      };
    })
    .sort((a, b) => b.revenue - a.revenue);

  const expCatMap = new Map<string, { category: string; count: number; gst_amount: number; total_amount: number }>();
  for (const e of expenses) {
    const prev = expCatMap.get(e.category) ?? { category: e.category, count: 0, gst_amount: 0, total_amount: 0 };
    prev.count += 1;
    prev.gst_amount += Number(e.gst_amount || 0);
    prev.total_amount += e.amount;
    expCatMap.set(e.category, prev);
  }
  const expenseCategories = [...expCatMap.values()].sort((a, b) => b.total_amount - a.total_amount);

  const stockSummary = items.map((it) => ({
    item_name: it.name,
    sku: it.sku,
    hsn_sac: it.hsn_sac,
    stock_qty: it.stock_qty,
    min_stock: it.min_stock,
    purchase_price: it.purchase_price,
    sale_price: it.sale_price,
    stock_value: Math.round(it.stock_qty * it.purchase_price * 100) / 100,
    low_stock: it.stock_qty <= it.min_stock,
  }));

  const monthMap = new Map<string, { month: string; sales: number; purchases: number; expenses: number }>();
  const ensureMonth = (m: string) => {
    const cur = monthMap.get(m) ?? { month: m, sales: 0, purchases: 0, expenses: 0 };
    monthMap.set(m, cur);
    return cur;
  };
  for (const s of sales) ensureMonth(s.invoice_date.slice(0, 7)).sales += s.grand_total;
  for (const p of purchases) ensureMonth(p.invoice_date.slice(0, 7)).purchases += p.grand_total;
  for (const e of expenses) ensureMonth(e.expense_date.slice(0, 7)).expenses += e.amount;
  const monthlySeries = [...monthMap.values()]
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((m) => ({
      month: m.month,
      sales: Math.round(m.sales * 100) / 100,
      purchases: Math.round(m.purchases * 100) / 100,
      expenses: Math.round(m.expenses * 100) / 100,
    }));

  const tdsTcs = invoices
    .filter((i) => i.subtotal >= 30000)
    .map((i) => {
      const isSale = i.doc_type === 'sale';
      const ratePct = isSale ? 0.1 : 1.0;
      return {
        invoice_no: i.invoice_no,
        party_name: i.party_name || '',
        section: isSale ? '206C(1H) TCS' : '194C/194J TDS',
        base_amount: i.subtotal,
        rate_pct: ratePct,
        tax_amount: Math.round(i.subtotal * (ratePct / 100) * 100) / 100,
      };
    });

  const scheduleH1 = db
    .prepare(
      `SELECT i.invoice_no, i.invoice_date as date, p.name as party_name, ii.item_name, ii.hsn_sac, ii.qty
       FROM invoice_items ii
       JOIN invoices i ON i.id = ii.invoice_id
       JOIN parties p ON p.id = i.party_id
       WHERE i.company_id = ? AND i.doc_type = 'sale' AND i.status NOT IN ('cancelled', 'draft') AND (ii.hsn_sac LIKE '3004%' OR ii.hsn_sac LIKE '30%')`,
    )
    .all(companyId);

  const saleLineRows = db
    .prepare(
      `SELECT i.doc_type, ii.hsn_sac, ii.qty, ii.taxable_value, ii.gst_rate, ii.cgst, ii.sgst, ii.igst, ii.cess, ii.line_total
       FROM invoice_items ii
       JOIN invoices i ON i.id = ii.invoice_id
       WHERE i.company_id = ? AND i.doc_type IN ('sale', 'credit_note') AND i.status != 'cancelled' AND i.status != 'draft'`,
    )
    .all(companyId) as Array<{
      doc_type: 'sale' | 'credit_note';
      hsn_sac: string;
      qty: number;
      taxable_value: number;
      gst_rate: number;
      cgst: number;
      sgst: number;
      igst: number;
      cess: number;
      line_total: number;
    }>;

  const hsnReportMap = new Map<string, { hsn_sac: string; qty: number; taxable_value: number; cgst: number; sgst: number; igst: number; total_tax: number; total_value: number }>();
  const taxRateMap = new Map<number, { gst_rate: number; taxable_value: number; cgst: number; sgst: number; igst: number; total_tax: number }>();
  for (const ln of saleLineRows) {
    const sign = ln.doc_type === 'credit_note' ? -1 : 1;
    const hsn = ln.hsn_sac || 'UNSPECIFIED';
    const hPrev = hsnReportMap.get(hsn) ?? { hsn_sac: hsn, qty: 0, taxable_value: 0, cgst: 0, sgst: 0, igst: 0, total_tax: 0, total_value: 0 };
    const lineTax = ln.cgst + ln.sgst + ln.igst + ln.cess;
    hPrev.qty = Math.round((hPrev.qty + sign * ln.qty) * 100) / 100;
    hPrev.taxable_value = Math.round((hPrev.taxable_value + sign * ln.taxable_value) * 100) / 100;
    hPrev.cgst = Math.round((hPrev.cgst + sign * ln.cgst) * 100) / 100;
    hPrev.sgst = Math.round((hPrev.sgst + sign * ln.sgst) * 100) / 100;
    hPrev.igst = Math.round((hPrev.igst + sign * ln.igst) * 100) / 100;
    hPrev.total_tax = Math.round((hPrev.total_tax + sign * lineTax) * 100) / 100;
    hPrev.total_value = Math.round((hPrev.total_value + sign * ln.line_total) * 100) / 100;
    hsnReportMap.set(hsn, hPrev);

    const rate = Number(ln.gst_rate || 0);
    const rPrev = taxRateMap.get(rate) ?? { gst_rate: rate, taxable_value: 0, cgst: 0, sgst: 0, igst: 0, total_tax: 0 };
    rPrev.taxable_value = Math.round((rPrev.taxable_value + sign * ln.taxable_value) * 100) / 100;
    rPrev.cgst = Math.round((rPrev.cgst + sign * ln.cgst) * 100) / 100;
    rPrev.sgst = Math.round((rPrev.sgst + sign * ln.sgst) * 100) / 100;
    rPrev.igst = Math.round((rPrev.igst + sign * ln.igst) * 100) / 100;
    rPrev.total_tax = Math.round((rPrev.total_tax + sign * lineTax) * 100) / 100;
    taxRateMap.set(rate, rPrev);
  }
  const hsnSummary = [...hsnReportMap.values()].sort((a, b) => b.total_value - a.total_value);
  const taxRateSummary = [...taxRateMap.values()].sort((a, b) => a.gst_rate - b.gst_rate);

  const partyRows = db.prepare('SELECT id, gstin FROM parties WHERE company_id = ?').all(companyId) as Array<{ id: number; gstin: string }>;
  const partyGstinMap = new Map<number, string>();
  for (const p of partyRows) partyGstinMap.set(p.id, p.gstin || '');

  const tdsReport = purchases
    .filter((p) => p.subtotal >= 30000 || /consult|legal|audit|tech|rent|commission|freight/i.test(p.notes || ''))
    .map((p) => {
      const notes = p.notes || '';
      const section = /rent/i.test(notes)
        ? '194I Rent'
        : /commission|broker/i.test(notes)
          ? '194H Commission'
          : /consult|legal|audit|tech|service|fee/i.test(notes)
            ? '194J Professional'
            : '194C Contractor';
      const ratePct = section.startsWith('194I') || section.startsWith('194J') ? 10 : section.startsWith('194H') ? 5 : 1;
      return {
        invoice_no: p.invoice_no,
        date: p.invoice_date,
        party_name: p.party_name || '',
        gstin: partyGstinMap.get(p.party_id) || '',
        section,
        base_amount: p.subtotal,
        rate_pct: ratePct,
        tax_amount: Math.round(p.subtotal * (ratePct / 100) * 100) / 100,
      };
    });

  const tcsReport = sales
    .filter((s) => s.subtotal >= 30000)
    .map((s) => ({
      invoice_no: s.invoice_no,
      date: s.invoice_date,
      party_name: s.party_name || '',
      gstin: partyGstinMap.get(s.party_id) || '',
      section: '206C(1H) TCS on Sale',
      base_amount: s.subtotal,
      rate_pct: 0.1,
      tax_amount: Math.round(s.subtotal * 0.001 * 100) / 100,
    }));

  // Trial balance from real account balances. Opening capital is the
  // counterpart of opening balances (bank/cash/stock/party), never a plug
  // back-solved from the balance sheet; any gap shows as `difference`.
  const trialRows = [
    { account: 'Sales Account', debit: 0, credit: Math.max(0, salesRev) },
    { account: 'Purchase Account', debit: Math.max(0, purchaseCost), credit: 0 },
    { account: 'Opening Stock', debit: openingStockValue, credit: 0 },
    { account: 'Indirect Expenses', debit: opExp, credit: 0 },
    { account: 'Other Income', debit: 0, credit: otherIncomeTotal },
    { account: 'Sundry Debtors (Receivables)', debit: receivables, credit: 0 },
    { account: 'Sundry Creditors (Payables)', debit: 0, credit: payables },
    { account: 'Customer Advances', debit: 0, credit: customerAdvances },
    { account: 'Cash & Bank Balances', debit: Math.max(0, cashAndBank), credit: cashAndBank < 0 ? Math.abs(cashAndBank) : 0 },
    { account: 'ITC Carry Forward', debit: itcCarryForward, credit: 0 },
    { account: 'Loan Accounts', debit: 0, credit: loanTotal },
    { account: 'GST Output / Net Payable', debit: 0, credit: netGstPayable },
    { account: 'Journal Payables', debit: 0, credit: Math.max(0, journalPayable) },
    { account: 'Opening Capital', debit: openingCapital < 0 ? Math.abs(openingCapital) : 0, credit: Math.max(0, openingCapital) },
  ].filter((r) => r.debit !== 0 || r.credit !== 0);
  const tbDebits = round2(trialRows.reduce((s, r) => s + r.debit, 0));
  const tbCredits = round2(trialRows.reduce((s, r) => s + r.credit, 0));
  const tbDifference = round2(tbDebits - tbCredits);

  const assetsTotal = round2(cashAndBank + receivables + closingStock + itcCarryForward);
  const liabilitiesTotal = round2(payables + customerAdvances + netGstPayable + loanTotal + Math.max(0, journalPayable) + netProfit + openingCapital);
  const bsDifference = round2(assetsTotal - liabilitiesTotal);

  res.json({
    pnl: { sales_revenue: salesRev, purchase_cost: purchaseCost, opening_stock: openingStockValue, closing_stock: closingStock, cogs, gross_profit: grossProfit, operating_expenses: opExp, other_income: otherIncomeTotal, net_profit: netProfit },
    balance_sheet: {
      assets: { cash_and_bank: cashAndBank, cash: derived.cash, bank: derived.bank, receivables, closing_stock: closingStock, itc_carry_forward: itcCarryForward, total: assetsTotal },
      liabilities: { payables, customer_advances: customerAdvances, net_gst_payable: netGstPayable, loans: loanTotal, journal_payables: Math.max(0, journalPayable), retained_earnings: netProfit, opening_capital: openingCapital, total: liabilitiesTotal },
      difference: bsDifference,
      balanced: Math.abs(bsDifference) <= 0.01,
    },
    trial_balance: trialRows,
    trial_balance_summary: {
      total_debit: tbDebits,
      total_credit: tbCredits,
      difference: tbDifference,
      balanced: Math.abs(tbDifference) <= 0.01,
    },
    day_book: dayBook,
    cash_flow: { operating_in: cashIn, operating_out: cashOut, expenses_out: opExp, net_cash_flow: cashIn - cashOut - opExp },
    sale_aging: saleAging,
    bill_wise_pnl: billWisePnl,
    tds_tcs: tdsTcs,
    schedule_h1: scheduleH1,
    party_wise_pnl: partyWisePnl,
    item_wise_pnl: itemWisePnl,
    expense_categories: expenseCategories,
    stock_summary: stockSummary,
    discount_summary: discountSummary,
    monthly_series: monthlySeries,
    hsn_summary: hsnSummary,
    tax_rate_summary: taxRateSummary,
    tds_report: tdsReport,
    tcs_report: tcsReport,
  });
});

// Phase B: Banking, Cheques & Loans
app.get('/api/bank-accounts', (req, res) => {
  const companyId = Number(req.query.companyId);
  const rows = db.prepare('SELECT * FROM bank_accounts WHERE company_id = ? ORDER BY id ASC').all(companyId) as Array<Record<string, unknown>>;
  const derived = cashBankBalances(companyId).bank;
  // Payments/expenses are not tagged per bank account, so the derived book
  // balance sits on the first account; others show their opening balance.
  rows.forEach((r, i) => { r.current_balance = i === 0 ? derived : Number(r.opening_balance || 0); });
  res.json(rows.reverse());
});

app.post('/api/bank-accounts', (req, res) => {
  const { company_id, account_name, bank_name, account_no, ifsc, opening_balance } = req.body;
  const bal = Number(opening_balance || 0);
  const r = db
    .prepare('INSERT INTO bank_accounts (company_id, account_name, bank_name, account_no, ifsc, opening_balance, current_balance) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(company_id, account_name, bank_name, account_no || '', ifsc || '', bal, bal);
  logAudit(company_id, 'CREATE', 'bank_account', Number(r.lastInsertRowid), `Added bank account ${account_name} (${bank_name})`);
  res.status(201).json(db.prepare('SELECT * FROM bank_accounts WHERE id = ?').get(Number(r.lastInsertRowid)));
});

app.get('/api/cheques', (req, res) => {
  res.json(db.prepare('SELECT * FROM cheques WHERE company_id = ? ORDER BY id DESC').all(Number(req.query.companyId)));
});

app.post('/api/cheques', (req, res) => {
  const { company_id, cheque_no, cheque_type, party_name, bank_name, amount, due_date, party_id, invoice_id, payment_id } = req.body;
  const r = db
    .prepare("INSERT INTO cheques (company_id, cheque_no, cheque_type, party_name, bank_name, amount, due_date, status, party_id, invoice_id, payment_id) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)")
    .run(company_id, cheque_no, cheque_type || 'received', party_name, bank_name || '', Number(amount), due_date, party_id ?? null, invoice_id ?? null, payment_id ?? null);
  logAudit(company_id, 'CREATE', 'cheque', Number(r.lastInsertRowid), `Recorded cheque #${cheque_no} (₹${amount})`);
  res.status(201).json(db.prepare('SELECT * FROM cheques WHERE id = ?').get(Number(r.lastInsertRowid)));
});

app.patch('/api/cheques/:id/status', (req, res) => {
  const id = Number(req.params.id);
  const status = String(req.body.status || '');
  if (!['pending', 'cleared', 'bounced'].includes(status)) {
    res.status(400).json({ error: 'Invalid cheque status' });
    return;
  }
  const chq = db.prepare('SELECT * FROM cheques WHERE id = ?').get(id) as unknown as { company_id: number; cheque_no: string; status: string; payment_id: number | null; invoice_id: number | null; amount: number } | undefined;
  if (!chq) {
    res.status(404).json({ error: 'Cheque not found' });
    return;
  }
  db.prepare('UPDATE cheques SET status = ? WHERE id = ?').run(status, id);
  if (status === 'bounced' && chq.status !== 'bounced' && chq.payment_id) {
    // Bounce reverses the receipt/payment it settled: party owes again.
    db.prepare('UPDATE cheques SET payment_id = NULL WHERE id = ?').run(id);
    db.prepare('DELETE FROM payments WHERE id = ?').run(chq.payment_id);
    if (chq.invoice_id) refreshInvoicePaidStatus(chq.invoice_id);
    logAudit(chq.company_id, 'CHEQUE_BOUNCE', 'cheque', id, `Cheque #${chq.cheque_no} bounced — linked payment ₹${chq.amount} reversed`);
  }
  logAudit(chq.company_id, 'CHEQUE_STATUS', 'cheque', id, `Updated cheque #${chq.cheque_no} to ${status}`);
  res.json(db.prepare('SELECT * FROM cheques WHERE id = ?').get(id));
});

app.get('/api/loans', (req, res) => {
  res.json(db.prepare('SELECT * FROM loans WHERE company_id = ? ORDER BY id DESC').all(Number(req.query.companyId)));
});

app.post('/api/loans', (req, res) => {
  const { company_id, lender_name, account_no, principal, interest_rate, emi_amount } = req.body;
  const p = Number(principal);
  const r = db
    .prepare('INSERT INTO loans (company_id, lender_name, account_no, principal, interest_rate, balance, emi_amount) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(company_id, lender_name, account_no || '', p, Number(interest_rate || 10), p, Number(emi_amount || 0));
  logAudit(company_id, 'CREATE', 'loan', Number(r.lastInsertRowid), `Added loan from ${lender_name} (₹${p})`);
  res.status(201).json(db.prepare('SELECT * FROM loans WHERE id = ?').get(Number(r.lastInsertRowid)));
});

// Phase C: Advanced Inventory (Batches, Stock Transfers, Manufacturing/Job Work)
app.get('/api/batches', (req, res) => {
  res.json(
    db
      .prepare('SELECT b.*, i.name as item_name FROM item_batches b JOIN items i ON i.id = b.item_id WHERE b.company_id = ? ORDER BY b.id DESC')
      .all(Number(req.query.companyId)),
  );
});

app.post('/api/batches', (req, res) => {
  const { company_id, item_id, batch_no, serial_no, expiry_date, godown, qty } = req.body;
  const r = db
    .prepare('INSERT INTO item_batches (company_id, item_id, batch_no, serial_no, expiry_date, godown, qty) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(company_id, item_id, batch_no, serial_no || '', expiry_date || '', godown || 'Main Godown', Number(qty || 0));
  res.status(201).json(db.prepare('SELECT * FROM item_batches WHERE id = ?').get(Number(r.lastInsertRowid)));
});

app.get('/api/stock-transfers', (req, res) => {
  res.json(
    db
      .prepare('SELECT t.*, i.name as item_name FROM stock_transfers t JOIN items i ON i.id = t.item_id WHERE t.company_id = ? ORDER BY t.id DESC')
      .all(Number(req.query.companyId)),
  );
});

app.post('/api/stock-transfers', (req, res) => {
  const { company_id, item_id, from_godown, to_godown, qty, notes } = req.body;
  const companyId = Number(company_id);
  const itemId = Number(item_id);
  const transferQty = Number(qty);
  const fromGodown = String(from_godown || '').trim();
  const toGodown = String(to_godown || '').trim();
  if (!companyId || !itemId || !fromGodown || !toGodown || !(transferQty > 0)) {
    res.status(400).json({ error: 'company_id, item_id, from_godown, to_godown and a positive qty are required' });
    return;
  }
  if (fromGodown === toGodown) {
    res.status(400).json({ error: 'Source and destination godown are the same — nothing to transfer' });
    return;
  }
  const item = db.prepare('SELECT id, name, stock_qty FROM items WHERE id = ? AND company_id = ?').get(itemId, companyId) as
    | { id: number; name: string; stock_qty: number }
    | undefined;
  if (!item) {
    res.status(404).json({ error: 'Item not found for this company' });
    return;
  }
  // Real batch movement: deduct from item_batches in the source godown
  // (earliest expiry first) and add the same batches to the destination.
  // Total items.stock_qty does not change — stock only moves godown.
  type BatchRow = { id: number; batch_no: string; serial_no: string; expiry_date: string; qty: number };
  const sourceBatches = db
    .prepare(
      `SELECT id, batch_no, serial_no, expiry_date, qty FROM item_batches
       WHERE company_id = ? AND item_id = ? AND godown = ? AND qty > 0
       ORDER BY CASE WHEN expiry_date = '' THEN 1 ELSE 0 END, expiry_date ASC, id ASC`,
    )
    .all(companyId, itemId, fromGodown) as unknown as BatchRow[];
  if (sourceBatches.length === 0) {
    const anyBatch = db
      .prepare('SELECT id FROM item_batches WHERE company_id = ? AND item_id = ? LIMIT 1')
      .get(companyId, itemId);
    res.status(400).json({
      error: anyBatch
        ? `No batch stock of ${item.name} in ${fromGodown} — transfer not done. Check the godown name / batch qty first.`
        : `${item.name} has no batches yet — pehle batch banao (create a batch with qty in ${fromGodown}), then transfer. Transfer not done.`,
    });
    return;
  }
  const available = Math.round(sourceBatches.reduce((s, b) => s + b.qty, 0) * 1000) / 1000;
  if (available < transferQty) {
    res.status(400).json({
      error: `Only ${available} unit(s) of ${item.name} in batches at ${fromGodown}, but transfer qty is ${transferQty} — aadha transfer nahi hoga (no partial transfer). Reduce qty or add batch stock first.`,
    });
    return;
  }
  const today = new Date().toISOString().slice(0, 10);
  let transferId = 0;
  db.exec('BEGIN');
  try {
    let remaining = transferQty;
    for (const batch of sourceBatches) {
      if (remaining <= 0) break;
      const take = Math.min(batch.qty, remaining);
      db.prepare('UPDATE item_batches SET qty = qty - ? WHERE id = ?').run(take, batch.id);
      const dest = db
        .prepare(
          `SELECT id FROM item_batches
           WHERE company_id = ? AND item_id = ? AND godown = ? AND batch_no = ? AND serial_no = ? AND expiry_date = ?`,
        )
        .get(companyId, itemId, toGodown, batch.batch_no, batch.serial_no || '', batch.expiry_date || '') as
        | { id: number }
        | undefined;
      if (dest) {
        db.prepare('UPDATE item_batches SET qty = qty + ? WHERE id = ?').run(take, dest.id);
      } else {
        db.prepare(
          'INSERT INTO item_batches (company_id, item_id, batch_no, serial_no, expiry_date, godown, qty) VALUES (?, ?, ?, ?, ?, ?, ?)',
        ).run(companyId, itemId, batch.batch_no, batch.serial_no || '', batch.expiry_date || '', toGodown, take);
      }
      remaining = Math.round((remaining - take) * 1000) / 1000;
    }
    if (remaining > 0) throw new Error('Batch stock changed during transfer');
    const r = db
      .prepare('INSERT INTO stock_transfers (company_id, item_id, from_godown, to_godown, qty, transfer_date, notes) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(companyId, itemId, fromGodown, toGodown, transferQty, today, notes || '');
    transferId = Number(r.lastInsertRowid);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(400).json({ error: `Stock transfer failed, nothing moved: ${(err as Error).message}` });
    return;
  }
  logAudit(companyId, 'TRANSFER', 'stock_transfer', transferId, `Transferred ${transferQty} units of ${item.name} from ${fromGodown} to ${toGodown} (batch-wise)`);
  res.status(201).json(db.prepare('SELECT * FROM stock_transfers WHERE id = ?').get(transferId));
});

app.get('/api/manufacturing', (req, res) => {
  res.json(
    db
      .prepare(
        `SELECT m.*, f.name as finished_item_name, r.name as raw_item_name
         FROM manufacturing_orders m
         JOIN items f ON f.id = m.finished_item_id
         JOIN items r ON r.id = m.raw_item_id
         WHERE m.company_id = ? ORDER BY m.id DESC`,
      )
      .all(Number(req.query.companyId)),
  );
});

app.post('/api/manufacturing', (req, res) => {
  const { company_id, order_no, finished_item_id, finished_qty, raw_item_id, raw_qty } = req.body;
  const fQty = Number(finished_qty);
  const rQty = Number(raw_qty);
  if (!(fQty > 0) || !(rQty > 0) || finished_item_id === raw_item_id) {
    res.status(400).json({ error: 'Valid positive quantities and distinct finished/raw items are required' });
    return;
  }
  const rawItem = db.prepare('SELECT stock_qty, name FROM items WHERE id = ? AND company_id = ?').get(raw_item_id, company_id) as unknown as { stock_qty: number; name: string } | undefined;
  if (!rawItem) {
    res.status(404).json({ error: 'Raw material item not found' });
    return;
  }
  if (rawItem.stock_qty < rQty) {
    res.status(400).json({ error: `Insufficient stock for ${rawItem.name} (available: ${rawItem.stock_qty})` });
    return;
  }
  const today = new Date().toISOString().slice(0, 10);
  db.prepare('UPDATE items SET stock_qty = stock_qty - ? WHERE id = ?').run(rQty, raw_item_id);
  db.prepare('UPDATE items SET stock_qty = stock_qty + ? WHERE id = ?').run(fQty, finished_item_id);
  const r = db
    .prepare("INSERT INTO manufacturing_orders (company_id, order_no, finished_item_id, finished_qty, raw_item_id, raw_qty, order_date, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'completed')")
    .run(company_id, order_no || `MFG-${Date.now().toString().slice(-4)}`, finished_item_id, fQty, raw_item_id, rQty, today);
  logAudit(company_id, 'MFG', 'manufacturing', Number(r.lastInsertRowid), `Job Work: consumed ${rQty} raw -> produced ${fQty} finished`);
  res.status(201).json(db.prepare('SELECT * FROM manufacturing_orders WHERE id = ?').get(Number(r.lastInsertRowid)));
});

// Phase D: OCR Purchase Bill Text & File Extractor (PDF / Image / Text)
app.post('/api/ocr/parse-bill', (req, res) => {
  const text = String(req.body.text || '');
  res.json(parsePurchaseBillText(text, 'text-parser'));
});

app.post('/api/ocr/parse-file', async (req, res) => {
  const { filename, mime_type, base64 } = req.body as {
    filename?: string;
    mime_type?: string;
    base64?: string;
  };
  if (!base64) {
    res.status(400).json({ error: 'base64 file data required' });
    return;
  }
  const cleanB64 = String(base64).includes(',') ? String(base64).split(',')[1] : String(base64);
  const buf = Buffer.from(cleanB64, 'base64');
  const name = String(filename || 'bill').toLowerCase();
  const mime = String(mime_type || '').toLowerCase();

  let extractedText = '';
  let engine = 'text-parser';

  if (mime.includes('pdf') || name.endsWith('.pdf')) {
    extractedText = extractTextFromPdfBuffer(buf);
    engine = 'pdf-stream';
  } else if (mime.startsWith('image/') || /\.(png|jpe?g|webp|bmp)$/i.test(name)) {
    const ext = path.extname(name) || '.png';
    const imgRes = await extractTextFromImageBuffer(buf, ext);
    extractedText = imgRes.text;
    engine = imgRes.engine;
  } else {
    extractedText = buf.toString('utf8');
    engine = 'text-file';
  }

  res.json(parsePurchaseBillText(extractedText, engine));
});

// CA Practice Portfolio & Document Checklist
app.get('/api/ca/portfolio', (req, res) => {
  const period = String(req.query.period || '2026-12');
  const companies = db.prepare('SELECT * FROM companies ORDER BY id ASC').all() as unknown as Company[];

  const rows = companies.map((c) => {
    const comp = db
      .prepare('SELECT * FROM client_compliance WHERE company_id = ? AND period = ?')
      .get(c.id, period) as Record<string, unknown> | undefined;
    const invs = db
      .prepare("SELECT * FROM invoices WHERE company_id = ? AND invoice_date LIKE ? AND status != 'cancelled' AND status != 'draft'")
      .all(c.id, `${period}%`) as unknown as Invoice[];
    const salesTax = invs
      .filter((i) => i.doc_type === 'sale')
      .reduce((s, i) => s + i.cgst_total + i.sgst_total + i.igst_total + i.cess_total, 0);
    const purTax = invs
      .filter((i) => i.doc_type === 'purchase')
      .reduce((s, i) => s + i.cgst_total + i.sgst_total + i.igst_total + i.cess_total, 0);
    return {
      company_id: c.id,
      company_name: c.name,
      gstin: c.gstin,
      tax_regime: c.tax_regime,
      period,
      voucher_count: invs.length,
      net_gst_payable: Math.max(0, Math.round((salesTax - purTax) * 100) / 100),
      gstr1_status: (comp?.gstr1_status as string) || 'pending',
      gstr3b_status: (comp?.gstr3b_status as string) || 'pending',
      recon2b_status: (comp?.recon2b_status as string) || 'pending',
      docs_sales: Number(comp?.docs_sales || 0),
      docs_purchase: Number(comp?.docs_purchase || 0),
      docs_bank: Number(comp?.docs_bank || 0),
      docs_gstr2b: Number(comp?.docs_gstr2b || 0),
      assigned_to: String(comp?.assigned_to || 'Senior CA'),
      phone: c.phone || '',
    };
  });
  res.json(rows);
});

app.put('/api/ca/compliance', (req, res) => {
  const {
    company_id,
    period,
    gstr1_status,
    gstr3b_status,
    recon2b_status,
    docs_sales,
    docs_purchase,
    docs_bank,
    docs_gstr2b,
    assigned_to,
  } = req.body;
  if (!company_id || !period) {
    res.status(400).json({ error: 'company_id and period required' });
    return;
  }
  db.prepare(
    `INSERT INTO client_compliance (company_id, period, gstr1_status, gstr3b_status, recon2b_status, docs_sales, docs_purchase, docs_bank, docs_gstr2b, assigned_to, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(company_id, period) DO UPDATE SET
       gstr1_status = excluded.gstr1_status,
       gstr3b_status = excluded.gstr3b_status,
       recon2b_status = excluded.recon2b_status,
       docs_sales = excluded.docs_sales,
       docs_purchase = excluded.docs_purchase,
       docs_bank = excluded.docs_bank,
       docs_gstr2b = excluded.docs_gstr2b,
       assigned_to = excluded.assigned_to,
       updated_at = datetime('now')`,
  ).run(
    company_id,
    period,
    gstr1_status || 'pending',
    gstr3b_status || 'pending',
    recon2b_status || 'pending',
    Number(docs_sales ? 1 : 0),
    Number(docs_purchase ? 1 : 0),
    Number(docs_bank ? 1 : 0),
    Number(docs_gstr2b ? 1 : 0),
    assigned_to || 'Senior CA',
  );
  logAudit(company_id, 'CA_COMPLIANCE', 'client_compliance', company_id, `Updated CA filing/doc status for ${period}`);
  res.json({ ok: true });
});

// Pre-Filing GST Scrutiny
app.get('/api/ca/scrutiny', (req, res) => {
  const companyId = Number(req.query.companyId);
  const period = String(req.query.period || '2026-12');
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as unknown as Company | undefined;
  if (!company) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }
  const invoices = db
    .prepare("SELECT * FROM invoices WHERE company_id = ? AND invoice_date LIKE ? AND status != 'cancelled'")
    .all(companyId, `${period}%`) as unknown as Array<Invoice & { party?: Party; items: InvoiceItem[] }>;
  const getParty = db.prepare('SELECT * FROM parties WHERE id = ?');
  const getLines = db.prepare('SELECT * FROM invoice_items WHERE invoice_id = ?');
  for (const inv of invoices) {
    inv.party = getParty.get(inv.party_id) as unknown as Party;
    inv.items = getLines.all(inv.id) as unknown as InvoiceItem[];
  }
  res.json(runGstScrutiny(company, invoices));
});

// Bank Statement Auto-Categorizer & Bulk Push (with TaxOne Smart Ledger Rules)
function applyCompanyLedgerRules(companyId: number, entries: ReturnType<typeof categorizeBankStatementCsv>) {
  if (!companyId) return entries;
  const rules = db
    .prepare('SELECT keyword, target_category, target_type FROM ledger_rules WHERE company_id = ?')
    .all(companyId) as Array<{ keyword: string; target_category: string; target_type: 'expense' | 'payment_in' | 'payment_out' }>;
  for (const e of entries) {
    const desc = e.description.toLowerCase();
    const hit = rules.find((r) => desc.includes(r.keyword.toLowerCase()));
    if (hit) {
      e.suggested_category = hit.target_category;
      e.target_type = hit.target_type;
    }
  }
  return entries;
}

app.post('/api/ca/bank-parse', (req, res) => {
  const csv = String(req.body.csv || '');
  const companyId = Number(req.body.company_id || 0);
  const entries = applyCompanyLedgerRules(companyId, categorizeBankStatementCsv(csv));
  res.json({ entries });
});

app.post('/api/ca/bank-parse-pdf', (req, res) => {
  const dataUrl = String(req.body.dataUrl || '');
  const companyId = Number(req.body.company_id || 0);
  const b64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
  if (!b64) {
    res.status(400).json({ error: 'PDF dataUrl is required' });
    return;
  }
  const buf = Buffer.from(b64, 'base64');
  const rawText = extractTextFromPdfBuffer(buf);
  const csv = extractBankCsvFromRawText(rawText);
  const entries = applyCompanyLedgerRules(companyId, categorizeBankStatementCsv(csv));
  res.json({ entries, csv, raw_text: rawText });
});

app.post('/api/ca/bank-push', (req, res) => {
  const { company_id, bank_account_id, entries } = req.body as {
    company_id: number;
    bank_account_id?: number | null;
    entries: BankStatementEntry[];
  };
  if (!company_id || !Array.isArray(entries) || entries.length === 0) {
    res.status(400).json({ error: 'company_id and entries required' });
    return;
  }
  const defaultParty = db.prepare('SELECT id FROM parties WHERE company_id = ? ORDER BY id ASC LIMIT 1').get(company_id) as { id: number } | undefined;
  let pushed = 0;
  let bankDelta = 0;

  for (const e of entries) {
    const lockErr = assertBooksUnlocked(company_id, e.date);
    if (lockErr) {
      res.status(403).json({ error: `${lockErr} (entry ${e.date})` });
      return;
    }
    if (e.target_type === 'payment_in' && e.credit > 0 && defaultParty) {
      db.prepare(
        "INSERT INTO payments (company_id, payment_no, payment_type, payment_date, party_id, mode, amount, notes) VALUES (?, ?, 'in', ?, ?, 'bank', ?, ?)",
      ).run(company_id, `BNK-IN-${Date.now().toString().slice(-4)}-${pushed}`, e.date, defaultParty.id, e.credit, e.description);
      bankDelta += e.credit;
      pushed++;
    } else if (e.target_type === 'payment_out' && e.debit > 0 && defaultParty) {
      db.prepare(
        "INSERT INTO payments (company_id, payment_no, payment_type, payment_date, party_id, mode, amount, notes) VALUES (?, ?, 'out', ?, ?, 'bank', ?, ?)",
      ).run(company_id, `BNK-OUT-${Date.now().toString().slice(-4)}-${pushed}`, e.date, defaultParty.id, e.debit, e.description);
      bankDelta -= e.debit;
      pushed++;
    } else if (e.debit > 0) {
      db.prepare(
        "INSERT INTO expenses (company_id, expense_date, category, vendor_name, amount, gst_amount, payment_mode, notes) VALUES (?, ?, ?, ?, ?, 0, 'bank', ?)",
      ).run(company_id, e.date, e.suggested_category, e.description, e.debit, 'Auto-pushed from Bank Statement');
      bankDelta -= e.debit;
      pushed++;
    }
  }
  void bank_account_id; // derived balance picks up the pushed entries
  logAudit(company_id, 'BANK_PUSH', 'bank_statement', bank_account_id || null, `Auto-pushed ${pushed} bank statement entries`);
  res.json({ pushed, bank_delta: Math.round(bankDelta * 100) / 100 });
});

// ---------------------------------------------------------------------------
// Bank Statement Import (generic multi-format): upload -> (mapping if the
// format is new) -> review with suggestions -> approve -> post. Nothing is
// posted to books before the explicit post call. The PDF password is used
// only in memory to open the file and is never stored or logged.
// ---------------------------------------------------------------------------

class BankImportError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function extractPdfTextLines(buf: Buffer, password: string): Promise<string[]> {
  const { getDocumentProxy } = await import('unpdf');
  let doc;
  try {
    doc = await getDocumentProxy(new Uint8Array(buf), password ? { password } : undefined);
  } catch (err) {
    const e = err as { name?: string; code?: number; message?: string };
    if (e.name === 'PasswordException' && e.code === 1) {
      throw new BankImportError(
        'password_required',
        'This PDF is password-protected. Enter the PDF password and try again. The password is only used to open the file and is never saved.',
      );
    }
    if (e.name === 'PasswordException') {
      throw new BankImportError('wrong_password', 'That PDF password did not work. Please check and try again.');
    }
    throw new BankImportError('pdf_unreadable', `Could not read this PDF (${e.message || 'unknown error'}). Please upload Excel/CSV or a text-based PDF.`);
  }
  const lines: string[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    type Item = { str: string; x: number; y: number; eol: boolean };
    const items: Item[] = [];
    for (const it of tc.items) {
      if (!('str' in it) || !it.str.trim()) continue;
      items.push({ str: it.str, x: it.transform[4], y: it.transform[5], eol: Boolean(it.hasEOL) });
    }
    items.sort((a, b) => (Math.abs(b.y - a.y) > 2 ? b.y - a.y : a.x - b.x));
    let cur = '';
    let curY: number | null = null;
    for (const it of items) {
      if (curY !== null && Math.abs(it.y - curY) > 2) {
        if (cur.trim()) lines.push(cur.trim());
        cur = '';
      }
      cur += (cur && !cur.endsWith(' ') ? ' ' : '') + it.str;
      curY = it.y;
      if (it.eol) {
        if (cur.trim()) lines.push(cur.trim());
        cur = '';
        curY = null;
      }
    }
    if (cur.trim()) lines.push(cur.trim());
  }
  return lines;
}

function existingBookEntries(companyId: number): ExistingBookEntry[] {
  const out: ExistingBookEntry[] = [];
  const payments = db
    .prepare(
      `SELECT pay.payment_no, pay.payment_type, pay.payment_date, pay.amount, pay.notes, pay.reference_no, p.name AS party_name
       FROM payments pay JOIN parties p ON p.id = pay.party_id WHERE pay.company_id = ?`,
    )
    .all(companyId) as Array<Record<string, unknown>>;
  for (const r of payments) {
    out.push({
      date: String(r.payment_date),
      amount: Number(r.amount),
      direction: r.payment_type === 'out' ? 'debit' : 'credit',
      label: String(r.party_name ?? ''),
      narration: String(r.notes ?? ''),
      source: `Payment ${r.payment_no} (${r.party_name})`,
      ref_no: String(r.reference_no ?? ''),
    });
  }
  const expenses = db
    .prepare('SELECT expense_date, category, vendor_name, amount, gst_amount, notes FROM expenses WHERE company_id = ?')
    .all(companyId) as Array<Record<string, unknown>>;
  for (const r of expenses) {
    out.push({
      date: String(r.expense_date),
      amount: round2(Number(r.amount) + Number(r.gst_amount || 0)),
      direction: 'debit',
      label: String(r.vendor_name || r.category || ''),
      narration: String(r.notes ?? ''),
      source: `Expense: ${r.category}`,
    });
  }
  const incomes = db
    .prepare('SELECT income_date, category, amount, notes FROM other_incomes WHERE company_id = ?')
    .all(companyId) as Array<Record<string, unknown>>;
  for (const r of incomes) {
    out.push({
      date: String(r.income_date),
      amount: Number(r.amount),
      direction: 'credit',
      label: String(r.category ?? ''),
      narration: String(r.notes ?? ''),
      source: `Income: ${r.category}`,
    });
  }
  const cash = db
    .prepare('SELECT adj_date, adj_type, amount, notes FROM cash_adjustments WHERE company_id = ?')
    .all(companyId) as Array<Record<string, unknown>>;
  for (const r of cash) {
    out.push({
      date: String(r.adj_date),
      amount: Number(r.amount),
      direction: r.adj_type === 'reduce' || r.adj_type === 'contra_deposit' ? 'credit' : 'debit',
      label: 'Cash',
      narration: String(r.notes ?? ''),
      source: 'Cash contra entry',
    });
  }
  return out;
}

app.post('/api/bank-import/parse', async (req, res) => {
  try {
    const {
      company_id,
      bank_account_id,
      bank_name,
      file_name,
      data_base64,
      password,
      mapping: userMapping,
      save_mapping,
      session_id,
    } = req.body as {
      company_id: number;
      bank_account_id?: number | null;
      bank_name?: string;
      file_name?: string;
      data_base64?: string;
      password?: string;
      mapping?: BankColumnMapping;
      save_mapping?: boolean;
      session_id?: number | null;
    };
    const companyId = Number(company_id);
    if (!companyId || !data_base64) {
      res.status(400).json({ error: 'company_id and file data are required', code: 'bad_request' });
      return;
    }
    const company = db.prepare('SELECT id, state_code, state_name FROM companies WHERE id = ?').get(companyId) as
      | { id: number }
      | undefined;
    if (!company) {
      res.status(404).json({ error: 'Company not found', code: 'company_not_found' });
      return;
    }
    const buf = Buffer.from(data_base64, 'base64');
    if (buf.length === 0) {
      res.status(400).json({ error: 'File is empty', code: 'empty_file' });
      return;
    }
    if (buf.length > 20 * 1024 * 1024) {
      res.status(400).json({ error: 'File is too large (max 20 MB)', code: 'file_too_large' });
      return;
    }
    const fileName = String(file_name || 'statement');
    const fileHash = createHash('sha256').update(buf).digest('hex');
    const bankName = String(bank_name || '').trim();
    const bankKey = bankKeyOf(bankName);

    const isPdf = buf.subarray(0, 4).toString('latin1') === '%PDF' || /\.pdf$/i.test(fileName);
    const isZip = buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4b;
    const isOle = buf.length >= 4 && buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0;

    let sourceType: 'csv' | 'excel' | 'pdf' | 'text' = 'csv';
    let extract: ExtractResult | null = null;
    let headers: string[] = [];
    let sampleRows: string[][] = [];
    let mapping: BankColumnMapping = {};
    let mappingSource: 'saved' | 'auto' | 'user' | 'none' = 'none';
    let needsMapping = false;

    const handleTabular = (rows: string[][]) => {
      const det = detectHeaderAndMapping(rows);
      headers = det.headers;
      const dataStart = det.headerIndex >= 0 ? det.headerIndex + 1 : 0;
      sampleRows = rows.slice(dataStart, dataStart + 8);
      const signature = headerSignature(headers);

      let chosen: BankColumnMapping | null = null;
      if (userMapping && Object.keys(userMapping).length > 0) {
        chosen = userMapping;
        mappingSource = 'user';
        if (save_mapping) {
          db.prepare(
            `INSERT INTO bank_import_mappings (company_id, bank_key, bank_name, header_signature, headers_json, mapping_json)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(company_id, bank_key, header_signature)
             DO UPDATE SET bank_name = excluded.bank_name, headers_json = excluded.headers_json,
               mapping_json = excluded.mapping_json, updated_at = datetime('now')`,
          ).run(companyId, bankKey, bankName, signature, JSON.stringify(headers), JSON.stringify(chosen));
        }
      } else {
        const saved = db
          .prepare(
            `SELECT mapping_json FROM bank_import_mappings
             WHERE company_id = ? AND header_signature = ?
             ORDER BY CASE WHEN bank_key = ? THEN 0 ELSE 1 END, updated_at DESC LIMIT 1`,
          )
          .get(companyId, signature, bankKey) as { mapping_json: string } | undefined;
        if (saved) {
          chosen = JSON.parse(saved.mapping_json) as BankColumnMapping;
          mappingSource = 'saved';
        } else if (det.confident) {
          chosen = det.mapping;
          mappingSource = 'auto';
        }
      }

      if (!chosen) {
        // New/unknown format: ask the user to map columns once.
        mapping = det.mapping;
        needsMapping = true;
        return;
      }
      mapping = chosen;
      extract = tabularRowsToTxns(rows, det.headerIndex, chosen, det.preamble);
    };

    if (isPdf) {
      sourceType = 'pdf';
      const lines = await extractPdfTextLines(buf, String(password || ''));
      const totalChars = lines.join('').length;
      extract = parseStatementTextLines(lines);
      if (extract.txns.length === 0) {
        if (totalChars < 200) {
          throw new BankImportError(
            'scanned_statement',
            'Scanned statement abhi support nahi hai. Please upload Excel/CSV ya text-based PDF (bank se download ki hui original PDF, photo/scan nahi).',
          );
        }
        throw new BankImportError(
          'no_transactions',
          'No transactions could be read from this PDF. Please upload the statement as Excel/CSV, or a text-based PDF from the bank.',
        );
      }
    } else if (isZip || isOle || /\.(xlsx|xls)$/i.test(fileName)) {
      sourceType = 'excel';
      let sheets;
      try {
        sheets = await readXlsxSheets(new Uint8Array(buf));
      } catch (err) {
        throw new BankImportError('excel_unreadable', (err as Error).message);
      }
      // Pick the sheet that looks most like a statement table.
      let bestRows: string[][] = sheets[0]?.rows ?? [];
      let bestScore = -1;
      for (const sheet of sheets) {
        const det = detectHeaderAndMapping(sheet.rows);
        const score = (det.confident ? 1000 : 0) + sheet.rows.length;
        if (score > bestScore) {
          bestScore = score;
          bestRows = sheet.rows;
        }
      }
      handleTabular(bestRows);
    } else {
      const text = buf.toString('utf8').replace(/^﻿/, '');
      const delimited = splitDelimitedText(text);
      if (delimited) {
        sourceType = 'csv';
        handleTabular(delimited.rows);
      } else {
        sourceType = 'text';
        extract = parseStatementTextLines(text.split(/\r?\n/));
        if (extract.txns.length === 0) {
          throw new BankImportError(
            'no_transactions',
            'No transactions could be read from this file. Please upload a bank statement in PDF, Excel or CSV format.',
          );
        }
      }
    }

    // Re-import warning: same file content seen before for this company.
    const prior = db
      .prepare(
        `SELECT id, file_name, created_at, status FROM bank_import_sessions
         WHERE company_id = ? AND file_hash = ? AND id != ? ORDER BY id DESC LIMIT 1`,
      )
      .get(companyId, fileHash, Number(session_id || 0)) as
      | { id: number; file_name: string; created_at: string; status: string }
      | undefined;
    const reimportWarning = prior
      ? { session_id: prior.id, file_name: prior.file_name, created_at: prior.created_at, status: prior.status }
      : null;

    if (needsMapping || !extract) {
      res.json({
        session_id: null,
        source_type: sourceType,
        file_name: fileName,
        bank_name: bankName,
        needs_mapping: true,
        mapping_source: mappingSource,
        headers,
        sample_rows: sampleRows,
        mapping,
        rows: [],
        summary: null,
        warnings: ['This statement format is new. Please confirm which column is which — it will be remembered for this bank.'],
        reimport_warning: reimportWarning,
      });
      return;
    }

    if (extract.txns.length === 0) {
      throw new BankImportError(
        'no_transactions',
        'No transactions could be read from this file. Please check the column mapping or upload Excel/CSV.',
      );
    }

    const learned = db
      .prepare('SELECT pattern_key, ledger_label, target_type, party_id FROM bank_learned_ledgers WHERE company_id = ?')
      .all(companyId) as Array<{ pattern_key: string; ledger_label: string; target_type: BankImportRow['target_type']; party_id: number | null }>;
    const parties = db.prepare('SELECT id, name, type FROM parties WHERE company_id = ?').all(companyId) as Array<{
      id: number;
      name: string;
      type: string;
    }>;
    const keywordRules = db
      .prepare('SELECT keyword, target_category, target_type FROM ledger_rules WHERE company_id = ?')
      .all(companyId) as Array<{ keyword: string; target_category: string; target_type: string }>;

    const rows = buildReviewRows(extract, {
      learned,
      parties,
      keywordRules,
      existing: existingBookEntries(companyId),
    });
    const { summary, warnings: balanceWarnings } = summarizeImport(
      rows,
      extract.opening_balance,
      extract.stated_closing_balance,
    );
    const warnings = [...extract.warnings, ...balanceWarnings];
    if (reimportWarning) {
      warnings.unshift(
        `This same file was imported before on ${reimportWarning.created_at} (${reimportWarning.status}). Importing again can create duplicate entries.`,
      );
    }

    const payload = JSON.stringify({ rows, summary, warnings, mapping, headers });
    let sessionId: number;
    const existingSession = session_id
      ? (db
          .prepare('SELECT id, status FROM bank_import_sessions WHERE id = ? AND company_id = ?')
          .get(Number(session_id), companyId) as { id: number; status: string } | undefined)
      : undefined;
    if (existingSession && existingSession.status === 'review') {
      sessionId = existingSession.id;
      db.prepare(
        `UPDATE bank_import_sessions SET bank_account_id = ?, bank_name = ?, file_name = ?, file_hash = ?,
           source_type = ?, period_from = ?, period_to = ?, opening_balance = ?, closing_balance = ?,
           total_debit = ?, total_credit = ?, row_count = ?, payload_json = ? WHERE id = ?`,
      ).run(
        bank_account_id ?? null, bankName, fileName, fileHash, sourceType,
        summary.period_from, summary.period_to, summary.opening_balance, summary.closing_balance,
        summary.total_debit, summary.total_credit, summary.row_count, payload, sessionId,
      );
    } else {
      const ins = db
        .prepare(
          `INSERT INTO bank_import_sessions
             (company_id, bank_account_id, bank_name, file_name, file_hash, source_type, period_from, period_to,
              opening_balance, closing_balance, total_debit, total_credit, row_count, payload_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          companyId, bank_account_id ?? null, bankName, fileName, fileHash, sourceType,
          summary.period_from, summary.period_to, summary.opening_balance, summary.closing_balance,
          summary.total_debit, summary.total_credit, summary.row_count, payload,
        );
      sessionId = Number(ins.lastInsertRowid);
    }

    res.json({
      session_id: sessionId,
      source_type: sourceType,
      file_name: fileName,
      bank_name: bankName,
      needs_mapping: false,
      mapping_source: mappingSource,
      headers,
      sample_rows: sampleRows,
      mapping,
      rows,
      summary,
      warnings,
      reimport_warning: reimportWarning,
    });
  } catch (err) {
    if (err instanceof BankImportError) {
      res.status(err.status).json({ error: err.message, code: err.code });
      return;
    }
    res.status(500).json({ error: (err as Error).message || 'Bank import failed', code: 'internal' });
  }
});

app.post('/api/bank-import/post', (req, res) => {
  const { company_id, session_id, bank_account_id, rows } = req.body as {
    company_id: number;
    session_id: number;
    bank_account_id?: number | null;
    rows: BankImportRow[];
  };
  const companyId = Number(company_id);
  if (!companyId || !session_id || !Array.isArray(rows)) {
    res.status(400).json({ error: 'company_id, session_id and rows are required', code: 'bad_request' });
    return;
  }
  const session = db
    .prepare('SELECT * FROM bank_import_sessions WHERE id = ? AND company_id = ?')
    .get(Number(session_id), companyId) as Record<string, unknown> | undefined;
  if (!session) {
    res.status(404).json({ error: 'Import session not found for this company', code: 'session_not_found' });
    return;
  }
  if (session.status === 'posted') {
    res.status(409).json({ error: 'This statement has already been posted. Import it again only if you really want duplicate entries.', code: 'already_posted' });
    return;
  }
  const company = db.prepare('SELECT state_code, state_name FROM companies WHERE id = ?').get(companyId) as
    | { state_code: string; state_name: string }
    | undefined;
  if (!company) {
    res.status(404).json({ error: 'Company not found', code: 'company_not_found' });
    return;
  }
  const bankAccountId = bank_account_id ?? (session.bank_account_id as number | null) ?? null;
  if (bankAccountId) {
    const acct = db.prepare('SELECT id FROM bank_accounts WHERE id = ? AND company_id = ?').get(bankAccountId, companyId);
    if (!acct) {
      res.status(400).json({ error: 'Bank account does not belong to this company', code: 'bad_bank_account' });
      return;
    }
  }

  const selected = rows.filter((r) => r.selected);
  for (const r of selected) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date) || !(r.debit > 0 || r.credit > 0) || !String(r.suggested_ledger || '').trim()) {
      res.status(400).json({ error: `Row ${r.row_no} is incomplete (date, amount and ledger are required)`, code: 'bad_row' });
      return;
    }
    const lockErr = assertBooksUnlocked(companyId, r.date);
    if (lockErr) {
      res.status(403).json({ error: `${lockErr} (row ${r.row_no}, ${r.date})`, code: 'books_locked' });
      return;
    }
  }

  let posted = 0;
  let bankDelta = 0;
  const postedRows: BankImportRow[] = rows.map((r) => ({ ...r }));
  db.exec('BEGIN');
  try {
    for (const r of postedRows) {
      if (!r.selected) continue;
      const amount = Math.round((r.debit > 0 ? r.debit : r.credit) * 100) / 100;
      const isDebit = r.debit > 0;
      const ledger = String(r.suggested_ledger).trim();
      const mode = ['UPI', 'NEFT', 'IMPS', 'RTGS', 'CHEQUE', 'CARD'].includes(r.mode) ? r.mode.toLowerCase() : 'bank';
      let ref = '';

      if (r.target_type === 'contra') {
        // Cash <-> bank: deposit (credit) reduces cash-in-hand, withdrawal adds to it.
        const ins = db
          .prepare('INSERT INTO cash_adjustments (company_id, adj_date, adj_type, amount, notes) VALUES (?, ?, ?, ?, ?)')
          .run(companyId, r.date, isDebit ? 'contra_withdraw' : 'contra_deposit', amount, `Bank import: ${r.narration}`);
        ref = `cash_adjustment:${ins.lastInsertRowid}`;
      } else if (r.target_type === 'payment_in' || r.target_type === 'payment_out') {
        let partyId = r.party_id ?? null;
        if (partyId) {
          const p = db.prepare('SELECT id FROM parties WHERE id = ? AND company_id = ?').get(partyId, companyId);
          if (!p) partyId = null;
        }
        if (!partyId) {
          const partyName = (r.party_name || ledger).trim();
          const existingParty = db
            .prepare('SELECT id FROM parties WHERE company_id = ? AND lower(name) = lower(?) LIMIT 1')
            .get(companyId, partyName) as { id: number } | undefined;
          if (existingParty) partyId = existingParty.id;
          else {
            const ins = db
              .prepare(
                `INSERT INTO parties (company_id, name, type, gstin, gst_treatment, state_code, state_name, phone, email, address, opening_balance)
                 VALUES (?, ?, ?, ?, ?, ?, ?, '', '', '', 0)`,
              )
              .run(
                companyId,
                partyName,
                isDebit ? 'supplier' : 'customer',
                r.gstin || '',
                r.gstin ? 'registered' : 'unregistered',
                company.state_code,
                company.state_name,
              );
            partyId = Number(ins.lastInsertRowid);
          }
          r.party_id = partyId;
        }
        const ins = db
          .prepare(
            `INSERT INTO payments (company_id, payment_no, payment_type, payment_date, party_id, mode, amount, reference_no, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            companyId,
            `BNK-${session_id}-${r.row_no}`,
            isDebit ? 'out' : 'in',
            r.date,
            partyId,
            mode,
            amount,
            r.ref_no || r.cheque_no || '',
            r.narration,
          );
        ref = `payment:${ins.lastInsertRowid}`;
      } else if (r.target_type === 'income' && !isDebit) {
        const ins = db
          .prepare('INSERT INTO other_incomes (company_id, income_date, category, amount, payment_mode, notes) VALUES (?, ?, ?, ?, ?, ?)')
          .run(companyId, r.date, ledger, amount, 'bank', r.narration);
        ref = `other_income:${ins.lastInsertRowid}`;
      } else {
        // expense / suspense / tax / EMI / charges (and income-target debits, expense-target credits flip side)
        if (!isDebit && (r.target_type === 'expense' || r.target_type === 'suspense')) {
          const ins = db
            .prepare('INSERT INTO other_incomes (company_id, income_date, category, amount, payment_mode, notes) VALUES (?, ?, ?, ?, ?, ?)')
            .run(companyId, r.date, ledger, amount, 'bank', r.narration);
          ref = `other_income:${ins.lastInsertRowid}`;
        } else {
          const ins = db
            .prepare(
              'INSERT INTO expenses (company_id, expense_date, category, vendor_name, amount, gst_amount, payment_mode, notes) VALUES (?, ?, ?, ?, ?, 0, ?, ?)',
            )
            .run(companyId, r.date, ledger, r.party_name || '', amount, 'bank', r.narration);
          ref = `expense:${ins.lastInsertRowid}`;
        }
      }

      r.posted_ref = ref;
      posted++;
      bankDelta += isDebit ? -amount : amount;

      // Remember the approved ledger choice for this party/narration.
      if (ledger.toLowerCase() !== 'suspense') {
        db.prepare(
          `INSERT INTO bank_learned_ledgers (company_id, pattern_key, party_name, ledger_label, target_type, party_id)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(company_id, pattern_key)
           DO UPDATE SET ledger_label = excluded.ledger_label, target_type = excluded.target_type,
             party_id = excluded.party_id, party_name = excluded.party_name,
             times_used = times_used + 1, updated_at = datetime('now')`,
        ).run(companyId, patternKeyFor(r.party_name, r.narration), r.party_name || '', ledger, r.target_type, r.party_id ?? null);
      }
    }

    void bankDelta; // book balance is derived from entries, not stored

    const prevPayload = JSON.parse(String(session.payload_json || '{}')) as Record<string, unknown>;
    db.prepare(
      `UPDATE bank_import_sessions SET status = 'posted', posted_count = ?, skipped_count = ?,
         bank_account_id = ?, payload_json = ?, posted_at = datetime('now') WHERE id = ?`,
    ).run(
      posted,
      rows.length - posted,
      bankAccountId,
      JSON.stringify({ ...prevPayload, rows: postedRows }),
      Number(session_id),
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: (err as Error).message || 'Posting failed', code: 'post_failed' });
    return;
  }

  logAudit(companyId, 'BANK_IMPORT_POST', 'bank_import_session', Number(session_id),
    `Posted ${posted} of ${rows.length} bank statement entries from ${session.file_name}`);
  const bankAfter = bankAccountId ? cashBankBalances(companyId).bank : null;
  const closing = (session.closing_balance as number | null) ?? null;
  res.json({
    posted,
    skipped: rows.length - posted,
    bank_balance_after: bankAfter,
    statement_closing_balance: closing,
    balance_difference:
      bankAfter !== null && closing !== null ? Math.round((bankAfter - closing) * 100) / 100 : null,
  });
});

app.get('/api/bank-import/history', (req, res) => {
  const companyId = Number(req.query.companyId);
  const rows = db
    .prepare(
      `SELECT id, company_id, bank_account_id, bank_name, file_name, source_type, period_from, period_to,
              opening_balance, closing_balance, total_debit, total_credit, row_count, posted_count,
              skipped_count, status, created_at, posted_at
       FROM bank_import_sessions WHERE company_id = ? ORDER BY id DESC LIMIT 100`,
    )
    .all(companyId);
  res.json(rows);
});

app.get('/api/bank-import/history/:id', (req, res) => {
  const companyId = Number(req.query.companyId);
  const row = db
    .prepare('SELECT * FROM bank_import_sessions WHERE id = ? AND company_id = ?')
    .get(Number(req.params.id), companyId) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ error: 'Import not found for this company', code: 'session_not_found' });
    return;
  }
  const { payload_json, file_hash, ...rest } = row;
  void file_hash;
  res.json({ ...rest, payload: JSON.parse(String(payload_json || '{}')) });
});

app.get('/api/bank-import/mappings', (req, res) => {
  const companyId = Number(req.query.companyId);
  const rows = db
    .prepare(
      'SELECT id, bank_key, bank_name, headers_json, mapping_json, updated_at FROM bank_import_mappings WHERE company_id = ? ORDER BY updated_at DESC',
    )
    .all(companyId) as Array<Record<string, unknown>>;
  res.json(
    rows.map((r) => ({
      id: r.id,
      bank_key: r.bank_key,
      bank_name: r.bank_name,
      headers: JSON.parse(String(r.headers_json || '[]')),
      mapping: JSON.parse(String(r.mapping_json || '{}')),
      updated_at: r.updated_at,
    })),
  );
});

// Bulk CSV Voucher Importer
app.post('/api/ca/bulk-import-invoices', (req, res) => {
  const { company_id, csv } = req.body as { company_id: number; csv: string };
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(company_id) as unknown as Company | undefined;
  if (!company) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }
  const rows = parseBulkInvoiceCsv(String(csv || ''), company.state_code);
  let imported = 0;
  const skipped: string[] = [];

  for (const r of rows) {
    if (company.books_locked_until && r.invoice_date <= company.books_locked_until) {
      skipped.push(`${r.invoice_no} (locked date)`);
      continue;
    }
    const dup = db.prepare('SELECT id FROM invoices WHERE company_id = ? AND invoice_no = ?').get(company_id, r.invoice_no);
    if (dup) {
      skipped.push(`${r.invoice_no} (duplicate)`);
      continue;
    }
    let party = db.prepare('SELECT * FROM parties WHERE company_id = ? AND LOWER(name) = LOWER(?)').get(company_id, r.party_name) as unknown as Party | undefined;
    if (!party) {
      const stName = INDIAN_STATES.find((s) => s.code === r.place_of_supply)?.name || company.state_name;
      const pRes = db
        .prepare('INSERT INTO parties (company_id, name, type, gstin, gst_treatment, state_code, state_name) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(
          company_id,
          r.party_name,
          r.doc_type === 'purchase' ? 'supplier' : 'customer',
          r.party_gstin,
          r.party_gstin ? 'registered' : 'unregistered',
          r.place_of_supply,
          stName,
        );
      party = db.prepare('SELECT * FROM parties WHERE id = ?').get(Number(pRes.lastInsertRowid)) as unknown as Party;
    }

    const calc = computeInvoiceTax(company.state_code, r.place_of_supply, getCompanyRegistrationType(company), r.doc_type, [
      { item_name: r.item_name, hsn_sac: r.hsn_sac, qty: r.qty, rate: r.rate, discount_pct: 0, gst_rate: r.gst_rate, cess_rate: 0 },
    ], { cessEnabled: company.cess_enabled !== 0 && company.cess_enabled !== false });
    const invRes = db
      .prepare(
        `INSERT INTO invoices (company_id, invoice_no, doc_type, invoice_date, party_id, place_of_supply, is_interstate, subtotal, cgst_total, sgst_total, igst_total, cess_total, round_off, grand_total, status, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', 'Bulk CSV Import')`,
      )
      .run(
        company_id,
        r.invoice_no,
        r.doc_type,
        r.invoice_date,
        party.id,
        r.place_of_supply,
        calc.is_interstate ? 1 : 0,
        calc.subtotal,
        calc.cgst_total,
        calc.sgst_total,
        calc.igst_total,
        calc.cess_total,
        calc.round_off,
        calc.grand_total,
      );
    const invId = Number(invRes.lastInsertRowid);
    const l = calc.lines[0];
    db.prepare(
      `INSERT INTO invoice_items (invoice_id, item_id, item_name, hsn_sac, qty, rate, discount_pct, taxable_value, gst_rate, cgst, sgst, igst, cess, line_total)
       VALUES (?, NULL, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(invId, l.item_name, l.hsn_sac, l.qty, l.rate, l.taxable_value, l.gst_rate, l.cgst, l.sgst, l.igst, l.cess, l.line_total);
    imported++;
  }

  logAudit(company_id, 'BULK_IMPORT', 'invoice', null, `Bulk imported ${imported} GST voucher(s)`);
  res.json({ imported, skipped });
});

// ---------------------------------------------------------------------------
// Accountant automation Phase 2-5 shared helpers: tabular file reading
// (Excel/CSV) and remembered column mappings. Every import follows
// upload -> (mapping if the format is new) -> review -> explicit post.
// Nothing is auto-posted to books.
// ---------------------------------------------------------------------------

async function tabularSheetsFromFile(buf: Buffer, fileName: string): Promise<string[][][]> {
  const isZip = buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4b;
  const isOle = buf.length >= 4 && buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0;
  if (isZip || isOle || /\.(xlsx|xls)$/i.test(fileName)) {
    const sheets = await readXlsxSheets(new Uint8Array(buf));
    return sheets.map((s) => s.rows);
  }
  const text = buf.toString('utf8').replace(/^﻿/, '');
  const delimited = splitDelimitedText(text);
  if (delimited) return [delimited.rows];
  // Small/odd CSVs the bank-oriented detector rejects: fall back to a plain
  // comma/tab split so the column-mapping screen can still handle them.
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (lines.length >= 2 && lines.some((l) => l.includes(',') || l.includes('\t'))) {
    const delim = lines[0].includes('\t') ? '\t' : ',';
    return [lines.map((l) => l.split(delim).map((c) => c.trim().replace(/^"|"$/g, '')))];
  }
  throw new Error('This file does not look like Excel or CSV. Please upload the register as .xlsx or .csv.');
}

function pickBestSheet(sheets: string[][][], score: (rows: string[][]) => number): string[][] {
  let best = sheets[0] ?? [];
  let bestScore = -Infinity;
  for (const rows of sheets) {
    const s = score(rows);
    if (s > bestScore) {
      bestScore = s;
      best = rows;
    }
  }
  return best;
}

function getSavedImportMapping(
  companyId: number,
  kind: string,
  sourceKey: string,
  signature: string,
): Record<string, string> | null {
  const saved = db
    .prepare(
      `SELECT mapping_json FROM import_column_mappings
       WHERE company_id = ? AND kind = ? AND header_signature = ?
       ORDER BY CASE WHEN source_key = ? THEN 0 ELSE 1 END, updated_at DESC LIMIT 1`,
    )
    .get(companyId, kind, signature, sourceKey) as { mapping_json: string } | undefined;
  if (!saved) return null;
  try {
    return JSON.parse(saved.mapping_json) as Record<string, string>;
  } catch {
    return null;
  }
}

function saveImportMapping(
  companyId: number,
  kind: string,
  sourceKey: string,
  signature: string,
  headers: string[],
  mapping: Record<string, string>,
) {
  db.prepare(
    `INSERT INTO import_column_mappings (company_id, kind, source_key, header_signature, headers_json, mapping_json)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(company_id, kind, source_key, header_signature)
     DO UPDATE SET headers_json = excluded.headers_json, mapping_json = excluded.mapping_json, updated_at = datetime('now')`,
  ).run(companyId, kind, sourceKey, signature, JSON.stringify(headers), JSON.stringify(mapping));
}

function decodeUpload(dataBase64: string | undefined): Buffer | null {
  if (!dataBase64) return null;
  const clean = String(dataBase64).includes(',') ? String(dataBase64).split(',')[1] : String(dataBase64);
  const buf = Buffer.from(clean, 'base64');
  return buf.length > 0 && buf.length <= 20 * 1024 * 1024 ? buf : null;
}

/** Latest GSTR-2B portal docs saved in a GST recon session, for 2B hints. */
function latestTwoBDocs(companyId: number): TwoBLite[] {
  const row = db
    .prepare('SELECT payload_json FROM gst_recon_sessions WHERE company_id = ? ORDER BY updated_at DESC, id DESC LIMIT 1')
    .get(companyId) as { payload_json: string } | undefined;
  if (!row) return [];
  try {
    const payload = JSON.parse(row.payload_json) as {
      result?: { rows?: Array<{ portal?: TwoBLite & { supplier_gstin: string }; gstr2b?: TwoBLite | null }> };
    };
    const docs: TwoBLite[] = [];
    for (const r of payload.result?.rows ?? []) {
      const doc = r.gstr2b || r.portal;
      if (doc && doc.supplier_gstin && doc.invoice_no) {
        docs.push({ supplier_gstin: doc.supplier_gstin, invoice_no: doc.invoice_no, total_value: Number(doc.total_value || 0) });
      }
    }
    return docs;
  } catch {
    return [];
  }
}

// --- Phase 2: bill / sales-purchase register import with column mapping ---
app.post('/api/bill-import/parse', async (req, res) => {
  try {
    const { company_id, doc_type, file_name, data_base64, mapping: userMapping, save_mapping, source_name } = req.body as {
      company_id: number;
      doc_type?: 'sale' | 'purchase';
      file_name?: string;
      data_base64?: string;
      mapping?: RegisterMapping;
      save_mapping?: boolean;
      source_name?: string;
    };
    const companyId = Number(company_id);
    const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as unknown as Company | undefined;
    if (!company) {
      res.status(404).json({ error: 'Company not found', code: 'company_not_found' });
      return;
    }
    const buf = decodeUpload(data_base64);
    if (!buf) {
      res.status(400).json({ error: 'Please choose an Excel or CSV file (max 20 MB).', code: 'bad_file' });
      return;
    }
    const fileName = String(file_name || 'register.csv');
    const sheets = await tabularSheetsFromFile(buf, fileName);
    const rows = pickBestSheet(sheets, (r) => {
      const det = detectRegisterMapping(r);
      return (det.confident ? 1000 : 0) + Object.keys(det.mapping).length * 10 + r.length;
    });
    const det = detectRegisterMapping(rows);
    const headers = det.headers;
    const sampleRows = rows.slice(det.headerIndex + 1, det.headerIndex + 7);
    const signature = headerSignature(headers);
    const sourceKey = bankKeyOf(String(source_name || doc_type || 'register'));

    let chosen: RegisterMapping | null = null;
    let mappingSource: 'saved' | 'auto' | 'user' | 'none' = 'none';
    if (userMapping && Object.keys(userMapping).length > 0) {
      chosen = userMapping;
      mappingSource = 'user';
      if (save_mapping) saveImportMapping(companyId, 'bill_register', sourceKey, signature, headers, chosen);
    } else {
      const saved = getSavedImportMapping(companyId, 'bill_register', sourceKey, signature);
      if (saved) {
        chosen = saved as RegisterMapping;
        mappingSource = 'saved';
      } else if (det.confident) {
        chosen = det.mapping;
        mappingSource = 'auto';
      }
    }
    if (!chosen) {
      res.json({
        needs_mapping: true,
        mapping_source: mappingSource,
        headers,
        sample_rows: sampleRows,
        mapping: det.mapping,
        missing: det.missing,
        bills: [],
        warnings: ['This register format is new. Please confirm which column is which — it will be remembered for next time.'],
      });
      return;
    }

    const bills = rowsToRegisterBills(rows, det.headerIndex, chosen, {
      defaultDocType: doc_type === 'purchase' ? 'purchase' : 'sale',
      companyStateCode: company.state_code,
    });
    const existing = db
      .prepare(
        `SELECT i.invoice_no, i.doc_type, i.invoice_date, i.grand_total, p.name AS party_name, p.gstin AS party_gstin
         FROM invoices i JOIN parties p ON p.id = i.party_id WHERE i.company_id = ? AND i.status != 'cancelled'`,
      )
      .all(companyId) as Array<{
      invoice_no: string;
      doc_type: string;
      invoice_date: string;
      grand_total: number;
      party_name: string;
      party_gstin: string;
    }>;
    markRegisterDuplicates(bills, existing);
    applyTwoBHints(bills, latestTwoBDocs(companyId));

    res.json({
      needs_mapping: false,
      mapping_source: mappingSource,
      headers,
      sample_rows: sampleRows,
      mapping: chosen,
      bills,
      summary: {
        bill_count: bills.length,
        duplicate_count: bills.filter((b) => b.duplicate).length,
        warning_count: bills.filter((b) => b.warnings.length > 0).length,
        total_value: Math.round(bills.reduce((s, b) => s + b.grand_total, 0) * 100) / 100,
      },
      warnings: bills.length === 0 ? ['No bills could be read from this file. Please check the column mapping.'] : [],
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message || 'Register import failed', code: 'parse_failed' });
  }
});

app.post('/api/bill-import/post', (req, res) => {
  const { company_id, bills } = req.body as { company_id: number; bills: RegisterBill[] };
  const companyId = Number(company_id);
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as unknown as Company | undefined;
  if (!company || !Array.isArray(bills)) {
    res.status(400).json({ error: 'company_id and reviewed bills are required', code: 'bad_request' });
    return;
  }
  let posted = 0;
  const skipped: string[] = [];
  for (const bill of bills) {
    if (!bill.selected) continue;
    if (!bill.invoice_no || !bill.invoice_date) {
      skipped.push(`${bill.invoice_no || '(no number)'} — invoice number/date missing`);
      continue;
    }
    if (company.books_locked_until && bill.invoice_date <= company.books_locked_until) {
      skipped.push(`${bill.invoice_no} — books are locked until ${company.books_locked_until}`);
      continue;
    }
    // Duplicate = same supplier (GSTIN, else name) + same invoice number +
    // same date + same amount. Invoice "001" from two suppliers is two
    // different bills; same supplier/number with a different date or
    // amount was only a parse-time warning, so it posts here.
    const dupCandidates = db
      .prepare(
        `SELECT i.invoice_no, i.grand_total, p.name AS party_name, p.gstin AS party_gstin
         FROM invoices i JOIN parties p ON p.id = i.party_id
         WHERE i.company_id = ? AND i.doc_type = ? AND i.invoice_date = ? AND i.status != 'cancelled'`,
      )
      .all(companyId, bill.doc_type, bill.invoice_date) as Array<{
      invoice_no: string;
      grand_total: number;
      party_name: string;
      party_gstin: string;
    }>;
    const billGstin = (bill.party_gstin || '').trim().toUpperCase();
    const dup = dupCandidates.find((e) => {
      if (normalizeInvoiceNo(e.invoice_no) !== normalizeInvoiceNo(bill.invoice_no)) return false;
      const existingGstin = (e.party_gstin || '').trim().toUpperCase();
      const sameSupplier =
        billGstin && existingGstin
          ? billGstin === existingGstin
          : (bill.party_name || '').trim().toLowerCase() !== '' &&
            (bill.party_name || '').trim().toLowerCase() === (e.party_name || '').trim().toLowerCase();
      return sameSupplier && Math.abs(e.grand_total - bill.grand_total) <= 1;
    });
    if (dup) {
      skipped.push(`${bill.invoice_no} — already in books (same supplier, date and amount)`);
      continue;
    }
    let party = bill.party_gstin
      ? (db.prepare('SELECT * FROM parties WHERE company_id = ? AND gstin = ?').get(companyId, bill.party_gstin) as unknown as Party | undefined)
      : undefined;
    if (!party && bill.party_name) {
      party = db
        .prepare('SELECT * FROM parties WHERE company_id = ? AND LOWER(name) = LOWER(?)')
        .get(companyId, bill.party_name) as unknown as Party | undefined;
    }
    if (!party) {
      const pos = bill.place_of_supply || company.state_code;
      const stName = INDIAN_STATES.find((s) => s.code === pos)?.name || company.state_name;
      const pRes = db
        .prepare('INSERT INTO parties (company_id, name, type, gstin, gst_treatment, state_code, state_name) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(
          companyId,
          bill.party_name || bill.party_gstin || 'Unknown Party',
          bill.doc_type === 'purchase' ? 'supplier' : 'customer',
          bill.party_gstin || '',
          bill.party_gstin ? 'registered' : 'unregistered',
          pos,
          stName,
        );
      party = db.prepare('SELECT * FROM parties WHERE id = ?').get(Number(pRes.lastInsertRowid)) as unknown as Party;
    }
    const calc = computeInvoiceTax(
      company.state_code,
      bill.place_of_supply || party.state_code,
      getCompanyRegistrationType(company),
      bill.doc_type,
      bill.lines.map((l) => ({
        item_name: l.item_name,
        hsn_sac: l.hsn_sac,
        qty: l.qty,
        rate: l.rate,
        discount_pct: l.discount_pct || 0,
        gst_rate: l.gst_rate,
        cess_rate: 0,
      })),
      { cessEnabled: company.cess_enabled !== 0 && company.cess_enabled !== false },
    );
    const invRes = db
      .prepare(
        `INSERT INTO invoices (company_id, invoice_no, doc_type, invoice_date, party_id, place_of_supply, is_interstate, subtotal, cgst_total, sgst_total, igst_total, cess_total, round_off, grand_total, status, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', 'Register import (reviewed)')`,
      )
      .run(
        companyId,
        bill.invoice_no,
        bill.doc_type,
        bill.invoice_date,
        party.id,
        bill.place_of_supply || party.state_code,
        calc.is_interstate ? 1 : 0,
        calc.subtotal,
        calc.cgst_total,
        calc.sgst_total,
        calc.igst_total,
        calc.cess_total,
        calc.round_off,
        calc.grand_total,
      );
    const invId = Number(invRes.lastInsertRowid);
    const insLine = db.prepare(
      `INSERT INTO invoice_items (invoice_id, item_id, item_name, hsn_sac, qty, rate, discount_pct, taxable_value, gst_rate, cgst, sgst, igst, cess, line_total)
       VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const l of calc.lines) {
      insLine.run(invId, l.item_name, l.hsn_sac, l.qty, l.rate, l.discount_pct, l.taxable_value, l.gst_rate, l.cgst, l.sgst, l.igst, l.cess, l.line_total);
    }
    posted++;
  }
  logAudit(companyId, 'BILL_IMPORT', 'invoice', null, `Register import posted ${posted} reviewed bill(s), skipped ${skipped.length}`);
  res.json({ posted, skipped });
});

// Bill PDF (text-based) / photo: extract only what is really there.
// Scanned/photo bills without a working OCR engine return needs_ocr —
// never invented bill data.
app.post('/api/bill-import/parse-document', async (req, res) => {
  try {
    const { file_name, data_base64, password } = req.body as { file_name?: string; data_base64?: string; password?: string };
    const buf = decodeUpload(data_base64);
    if (!buf) {
      res.status(400).json({ error: 'Please choose a bill PDF or photo (max 20 MB).', code: 'bad_file' });
      return;
    }
    const fileName = String(file_name || 'bill');
    const isPdf = buf.subarray(0, 4).toString('latin1') === '%PDF' || /\.pdf$/i.test(fileName);
    const isImage = /\.(png|jpe?g|webp|bmp)$/i.test(fileName);
    let text = '';
    let engine = 'text-parser';
    if (isPdf) {
      try {
        const lines = await extractPdfTextLines(buf, String(password || ''));
        text = lines.join('\n');
        engine = 'pdf-text';
      } catch (err) {
        if (err instanceof BankImportError) {
          res.status(err.status).json({ error: err.message, code: err.code });
          return;
        }
        text = extractTextFromPdfBuffer(buf);
        engine = 'pdf-stream';
      }
    } else if (isImage) {
      const imgRes = await extractTextFromImageBuffer(buf, path.extname(fileName) || '.png');
      text = imgRes.text;
      engine = imgRes.engine;
    } else {
      text = buf.toString('utf8');
      engine = 'text-file';
    }

    if (classifyDocumentText(text) === 'needs_ocr') {
      const cap = ocrCapability();
      res.json({
        status: 'needs_ocr',
        engine,
        ocr: cap,
        message: isImage
          ? cap.photo_ocr_available
            ? 'OCR could not read this photo clearly. Please upload a sharper photo, or enter the bill manually.'
            : 'This is a photo bill and photo OCR is not available on this computer (it needs Windows built-in OCR or a paid OCR service, which is not connected). No data was guessed. Please use a text-based PDF, Excel/CSV register, e-invoice QR text, or enter the bill manually.'
          : 'This PDF looks scanned (no readable text inside), so it needs OCR, which is not available here. No data was guessed. Please upload the original text-based PDF from the supplier, an Excel/CSV register, or enter the bill manually.',
        bill: null,
      });
      return;
    }
    const bill = parsePurchaseBillText(text, engine);
    res.json({
      status: 'extracted',
      engine,
      ocr: ocrCapability(),
      message: 'Bill details extracted. Please review every field before posting — nothing is posted automatically.',
      bill,
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message || 'Could not read this bill file', code: 'parse_failed' });
  }
});

app.post('/api/bill-import/parse-qr', (req, res) => {
  const result = parseEinvoiceQrText(String(req.body?.text || ''));
  if (!result.ok) {
    res.status(400).json({ error: result.error, code: 'qr_unreadable' });
    return;
  }
  res.json({ ...result.data, note: 'QR details decoded from the pasted text. The digital signature was not verified — match with the printed bill before posting.' });
});

app.get('/api/bill-import/ocr-status', async (_req, res) => {
  // Photo OCR capability now includes tesseract.js (all platforms), not
  // only the Windows built-in OCR — see server/billOcr.ts.
  res.json(await billOcrCapability());
});

// Bill photo OCR: image -> review fields. Nothing is posted to books here;
// the caller must show the editable review screen first. Honest states:
// ok (fields read) / unreadable (photo unclear) / needs_ocr (no engine).
const BILL_OCR_MAX_BYTES = 10 * 1024 * 1024;
app.post('/api/bill-ocr', async (req, res) => {
  try {
    const { company_id, file_base64, data_base64, file_name } = req.body as {
      company_id: number;
      file_base64?: string;
      data_base64?: string;
      file_name?: string;
    };
    const companyId = Number(company_id);
    const company = db.prepare('SELECT id FROM companies WHERE id = ?').get(companyId);
    if (!company) {
      res.status(404).json({ error: 'Company not found', code: 'company_not_found' });
      return;
    }
    const raw = String(file_base64 || data_base64 || '');
    const clean = raw.includes(',') ? raw.split(',')[1] : raw;
    if (!clean) {
      res.status(400).json({ error: 'Please choose a bill photo (PNG/JPG/WebP, max 10 MB).', code: 'bad_file' });
      return;
    }
    // Reject oversize before decoding: base64 is ~4/3 the byte size.
    if (clean.length > Math.ceil((BILL_OCR_MAX_BYTES * 4) / 3) + 1024) {
      res.status(413).json({ error: 'Bill photo is too large (max 10 MB). Please upload a smaller photo.', code: 'file_too_large' });
      return;
    }
    const buf = Buffer.from(clean, 'base64');
    if (buf.length === 0) {
      res.status(400).json({ error: 'Please choose a bill photo (PNG/JPG/WebP, max 10 MB).', code: 'bad_file' });
      return;
    }
    if (buf.length > BILL_OCR_MAX_BYTES) {
      res.status(413).json({ error: 'Bill photo is too large (max 10 MB). Please upload a smaller photo.', code: 'file_too_large' });
      return;
    }
    const result = await ocrBillImage(buf);
    res.json({ company_id: companyId, file_name: String(file_name || 'bill-photo'), ...result });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message || 'Bill photo OCR failed', code: 'ocr_failed' });
  }
});

// --- Phase 3: Tally XML export (masters + vouchers) and import ---

/**
 * Load one company's Tally masters + vouchers from the DB. Every query is
 * scoped by company_id (company isolation) and vouchers honour the optional
 * from/to date range. Shared by XML export and direct Tally push so both
 * send exactly the same data.
 */
function loadTallyData(companyId: number, from = '', to = '') {
  const parties = db.prepare('SELECT name, type, gstin, state_name, opening_balance FROM parties WHERE company_id = ?').all(companyId) as Array<{
    name: string;
    type: string;
    gstin: string;
    state_name: string;
    opening_balance: number;
  }>;
  const items = db.prepare('SELECT name, hsn_sac, unit, gst_rate, sale_price FROM items WHERE company_id = ?').all(companyId) as Array<{
    name: string;
    hsn_sac: string;
    unit: string;
    gst_rate: number;
    sale_price: number;
  }>;
  const invRows = db
    .prepare(
      `SELECT i.*, p.name AS party_name FROM invoices i JOIN parties p ON p.id = i.party_id
       WHERE i.company_id = ? AND i.status != 'cancelled' AND i.status != 'draft'
       ${from ? 'AND i.invoice_date >= ?' : ''} ${to ? 'AND i.invoice_date <= ?' : ''}
       ORDER BY i.invoice_date ASC, i.id ASC`,
    )
    .all(companyId, ...[from, to].filter(Boolean)) as unknown as Array<Invoice & { party_name: string }>;
  const getLines = db.prepare('SELECT item_name, qty, rate, taxable_value FROM invoice_items WHERE invoice_id = ?');
  const vouchers = invRows.map((inv) =>
    invoiceToTallyVoucher({ ...inv, items: getLines.all(inv.id) as Array<{ item_name: string; qty: number; rate: number; taxable_value: number }> }),
  );
  const payRows = db
    .prepare(
      `SELECT pay.*, p.name AS party_name FROM payments pay JOIN parties p ON p.id = pay.party_id
       WHERE pay.company_id = ? ${from ? 'AND pay.payment_date >= ?' : ''} ${to ? 'AND pay.payment_date <= ?' : ''}
       ORDER BY pay.payment_date ASC, pay.id ASC`,
    )
    .all(companyId, ...[from, to].filter(Boolean)) as Array<{
    payment_no: string;
    payment_type: string;
    payment_date: string;
    party_name: string;
    mode: string;
    amount: number;
    notes: string;
  }>;
  vouchers.push(...payRows.map((p) => paymentToTallyVoucher(p)));
  return { parties, items, vouchers, invoice_count: invRows.length, payment_count: payRows.length };
}

app.get('/api/tally/export', (req, res) => {
  const companyId = Number(req.query.companyId);
  const kind = String(req.query.kind || 'both');
  const from = String(req.query.from || '');
  const to = String(req.query.to || '');
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as unknown as Company | undefined;
  if (!company) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }
  const { parties, items, vouchers } = loadTallyData(companyId, from, to);
  const xml =
    kind === 'masters'
      ? buildTallyMastersXml(company.name, parties, items)
      : kind === 'vouchers'
        ? buildTallyVouchersXml(company.name, vouchers)
        : buildTallyCombinedXml(company.name, parties, items, vouchers);
  res.setHeader('Content-Type', 'application/xml');
  res.setHeader('Content-Disposition', `attachment; filename="tally-${kind}-${companyId}.xml"`);
  res.send(xml);
});

// --- TallyPrime direct push (HTTP XML, default http://localhost:9000) ---
// Tally must be reachable from the computer running this VyparCraft server.
// Outcomes are returned with HTTP 200 + ok/status (like needs_ocr) so the UI
// can show the exact state: ok / tally_off / http_error / tally_error /
// invalid_url. rawResponse is never sent to the client.
app.post('/api/tally/test', async (req, res) => {
  const { url } = req.body as { url?: string };
  const result = await testConnection(url ? String(url) : undefined);
  res.json({
    ok: result.ok,
    status: result.status,
    url: result.url,
    http_status: result.httpStatus,
    companies: result.companies,
    line_errors: result.lineErrors,
    message: result.message,
    error_code: result.errorCode,
  });
});

/** DB-backed Tally push log: duplicate protection that survives restarts. */
function tallyPushLogStore(companyId: number): TallyPushLogStore {
  return {
    get(fingerprint: string): TallyPushLogEntry | undefined {
      const row = db
        .prepare('SELECT * FROM tally_push_log WHERE company_id = ? AND fingerprint = ?')
        .get(companyId, fingerprint) as Record<string, unknown> | undefined;
      if (!row) return undefined;
      return {
        fingerprint: String(row.fingerprint),
        companyName: String(row.company_name ?? ''),
        voucherType: String(row.voucher_type ?? ''),
        voucherNumber: String(row.voucher_number ?? ''),
        voucherDate: String(row.voucher_date ?? ''),
        partyName: String(row.party_name ?? ''),
        targetUrl: String(row.target_url ?? ''),
        remoteId: String(row.remote_id ?? ''),
        status: row.status === 'uncertain' ? 'uncertain' : 'pushed',
        recordedAt: String(row.recorded_at ?? ''),
      };
    },
    record(entry: TallyPushLogEntry): void {
      db.prepare(
        `INSERT INTO tally_push_log
           (company_id, fingerprint, company_name, voucher_type, voucher_number, voucher_date, party_name, target_url, remote_id, status, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(company_id, fingerprint) DO UPDATE SET
           company_name = excluded.company_name, voucher_type = excluded.voucher_type,
           voucher_number = excluded.voucher_number, voucher_date = excluded.voucher_date,
           party_name = excluded.party_name, target_url = excluded.target_url,
           remote_id = excluded.remote_id, status = excluded.status, recorded_at = excluded.recorded_at`,
      ).run(
        companyId,
        entry.fingerprint,
        entry.companyName,
        entry.voucherType,
        entry.voucherNumber,
        entry.voucherDate,
        entry.partyName,
        entry.targetUrl,
        entry.remoteId,
        entry.status,
        entry.recordedAt,
      );
    },
  };
}

app.post('/api/tally/push', async (req, res) => {
  const { company_id, url, tally_company, kind, from, to, force_repush } = req.body as {
    company_id: number;
    url?: string;
    tally_company?: string;
    kind?: string;
    from?: string;
    to?: string;
    force_repush?: boolean;
  };
  const companyId = Number(company_id);
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as unknown as Company | undefined;
  if (!company) {
    res.status(404).json({ error: 'Company not found', code: 'company_not_found' });
    return;
  }
  const pushKind = String(kind || 'combined');
  if (!['masters', 'vouchers', 'combined'].includes(pushKind)) {
    res.status(400).json({ error: 'kind must be masters, vouchers or combined', code: 'bad_kind' });
    return;
  }
  const fromDate = String(from || '');
  const toDate = String(to || '');
  if ((fromDate && !isValidIsoDate(fromDate)) || (toDate && !isValidIsoDate(toDate)) || (fromDate && toDate && fromDate > toDate)) {
    res.status(400).json({ error: 'from/to must be real dates (YYYY-MM-DD) with from on or before to', code: 'bad_date_range' });
    return;
  }
  const tallyCompany = String(tally_company || '').trim() || company.name;
  const { parties, items, vouchers, invoice_count, payment_count } = loadTallyData(companyId, fromDate, toDate);
  const sent = {
    parties: pushKind === 'vouchers' ? 0 : parties.length,
    items: pushKind === 'vouchers' ? 0 : items.length,
    invoices: pushKind === 'masters' ? 0 : invoice_count,
    payments: pushKind === 'masters' ? 0 : payment_count,
    vouchers: pushKind === 'masters' ? 0 : vouchers.length,
  };
  const nothingToPush =
    (pushKind === 'masters' && parties.length + items.length === 0) ||
    (pushKind === 'vouchers' && vouchers.length === 0) ||
    (pushKind === 'combined' && parties.length + items.length + vouchers.length === 0);
  if (nothingToPush) {
    res.json({
      ok: false,
      status: 'nothing_to_push',
      kind: pushKind,
      tally_company: tallyCompany,
      url: String(url || 'http://localhost:9000'),
      sent,
      counts: { created: 0, altered: 0, deleted: 0, ignored: 0, cancelled: 0, errors: 0, exceptions: 0, last_vch_id: '' },
      line_errors: [],
      failed_vouchers: [],
      skipped_duplicates: [],
      voucher_outcomes: [],
      error_code: '',
      http_status: null,
      message:
        pushKind === 'vouchers'
          ? 'Is date range me koi voucher nahi hai — Tally ko kuch bheja hi nahi gaya. (No vouchers in this date range; nothing was sent to Tally.)'
          : 'Is company me bhejne ke liye kuch nahi hai — Tally ko kuch bheja hi nahi gaya. (Nothing to push for this company; nothing was sent to Tally.)',
    });
    return;
  }
  const tallyUrl = url ? String(url) : undefined;
  const pushOptions = {
    pushLog: tallyPushLogStore(companyId),
    pushScope: `company:${companyId}`,
    forceRepush: force_repush === true,
  };
  const result =
    pushKind === 'masters'
      ? await pushMasters(tallyUrl, tallyCompany, parties, items, pushOptions)
      : pushKind === 'vouchers'
        ? await pushVouchers(tallyUrl, tallyCompany, vouchers, pushOptions)
        : await pushCombined(tallyUrl, tallyCompany, parties, items, vouchers, pushOptions);
  if (result.status !== 'invalid_url') {
    logAudit(
      companyId,
      'TALLY_PUSH',
      'company',
      companyId,
      `Tally push (${pushKind}) to "${tallyCompany}" at ${result.url}: ${result.status}, ${result.created} created, ${result.altered} altered, ${result.errors} error(s)`,
    );
  }
  res.json({
    ok: result.ok,
    status: result.status,
    kind: pushKind,
    tally_company: tallyCompany,
    url: result.url,
    sent,
    counts: {
      created: result.created,
      altered: result.altered,
      deleted: result.deleted,
      ignored: result.ignored,
      cancelled: result.cancelled,
      errors: result.errors,
      exceptions: result.exceptions,
      last_vch_id: result.lastVchId,
    },
    line_errors: result.lineErrors,
    failed_vouchers: result.failedVouchers,
    skipped_duplicates: result.skippedDuplicates,
    voucher_outcomes: result.voucherOutcomes,
    error_code: result.errorCode,
    http_status: result.httpStatus,
    message: result.message,
  });
});

app.post('/api/tally/import/parse', (req, res) => {
  const { company_id, xml_text, data_base64 } = req.body as { company_id: number; xml_text?: string; data_base64?: string };
  const companyId = Number(company_id);
  const company = db.prepare('SELECT id FROM companies WHERE id = ?').get(companyId);
  if (!company) {
    res.status(404).json({ error: 'Company not found', code: 'company_not_found' });
    return;
  }
  let xml = String(xml_text || '');
  if (!xml && data_base64) {
    const buf = decodeUpload(data_base64);
    if (buf) xml = buf.toString('utf8');
  }
  if (!xml.trim()) {
    res.status(400).json({ error: 'Please upload a Tally XML file or paste its text.', code: 'bad_file' });
    return;
  }
  const parsed = parseTallyXml(xml);
  if (parsed.ledgers.length === 0 && parsed.stock_items.length === 0 && parsed.vouchers.length === 0) {
    res.status(400).json({
      error: 'No ledgers, stock items or vouchers found. Please export from Tally as XML (Display > Day Book / Masters > Export) and upload that file.',
      code: 'not_tally_xml',
    });
    return;
  }
  const existingParties = new Set(
    (db.prepare('SELECT LOWER(name) AS n FROM parties WHERE company_id = ?').all(companyId) as Array<{ n: string }>).map((r) => r.n),
  );
  const existingItems = new Set(
    (db.prepare('SELECT LOWER(name) AS n FROM items WHERE company_id = ?').all(companyId) as Array<{ n: string }>).map((r) => r.n),
  );
  for (const l of parsed.ledgers) {
    if (existingParties.has(l.name.toLowerCase())) l.selected = false;
  }
  for (const it of parsed.stock_items) {
    if (existingItems.has(it.name.toLowerCase())) it.selected = false;
  }
  for (const v of parsed.vouchers) {
    if (v.kind === 'invoice' && v.number) {
      const dup = db
        .prepare('SELECT id FROM invoices WHERE company_id = ? AND invoice_no = ? AND doc_type = ?')
        .get(companyId, v.number, v.doc_type);
      if (dup) {
        v.duplicate = `Already in books as ${v.number}`;
        v.selected = false;
      }
    }
    if (v.kind === 'payment' && v.number) {
      const dup = db.prepare('SELECT id FROM payments WHERE company_id = ? AND payment_no = ?').get(companyId, v.number);
      if (dup) {
        v.duplicate = `Payment ${v.number} already in books`;
        v.selected = false;
      }
    }
  }
  res.json({
    ...parsed,
    summary: {
      ledgers: parsed.ledgers.length,
      stock_items: parsed.stock_items.length,
      vouchers: parsed.vouchers.length,
      unsupported: parsed.vouchers.filter((v) => v.kind === 'unsupported').length,
      duplicates: parsed.vouchers.filter((v) => v.duplicate).length,
    },
  });
});

app.post('/api/tally/import/post', (req, res) => {
  const { company_id, ledgers, stock_items, vouchers } = req.body as {
    company_id: number;
    ledgers?: ParsedTallyLedger[];
    stock_items?: ParsedTallyStockItem[];
    vouchers?: TallyImportDraft[];
  };
  const companyId = Number(company_id);
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as unknown as Company | undefined;
  if (!company) {
    res.status(404).json({ error: 'Company not found', code: 'company_not_found' });
    return;
  }
  const result = { parties_created: 0, items_created: 0, invoices_posted: 0, payments_posted: 0, skipped: [] as string[], warnings: [] as string[] };

  const ensureParty = (name: string, type: 'customer' | 'supplier', gstin = '', stateName = ''): Party => {
    let party = gstin
      ? (db.prepare('SELECT * FROM parties WHERE company_id = ? AND gstin = ?').get(companyId, gstin) as unknown as Party | undefined)
      : undefined;
    if (!party) {
      party = db
        .prepare('SELECT * FROM parties WHERE company_id = ? AND LOWER(name) = LOWER(?)')
        .get(companyId, name) as unknown as Party | undefined;
    }
    if (party) return party;
    const state = INDIAN_STATES.find((s) => s.name.toLowerCase() === stateName.toLowerCase());
    const pos = gstin.length >= 2 ? gstin.slice(0, 2) : state?.code || company.state_code;
    const stName = INDIAN_STATES.find((s) => s.code === pos)?.name || stateName || company.state_name;
    const pRes = db
      .prepare('INSERT INTO parties (company_id, name, type, gstin, gst_treatment, state_code, state_name) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(companyId, name, type, gstin, gstin ? 'registered' : 'unregistered', pos, stName);
    result.parties_created++;
    return db.prepare('SELECT * FROM parties WHERE id = ?').get(Number(pRes.lastInsertRowid)) as unknown as Party;
  };

  for (const l of ledgers ?? []) {
    if (!l.selected || l.kind === 'other') continue;
    ensureParty(l.name, l.kind === 'supplier' ? 'supplier' : 'customer', l.gstin || '', l.state_name || '');
  }
  for (const it of stock_items ?? []) {
    if (!it.selected) continue;
    const exists = db.prepare('SELECT id FROM items WHERE company_id = ? AND LOWER(name) = LOWER(?)').get(companyId, it.name);
    if (exists) continue;
    // No guessing: missing HSN stays blank and missing GST rate stays 0,
    // with a warning so the user fills the real values before billing.
    if (!it.hsn_sac) result.warnings.push(`Item "${it.name}": HSN/SAC missing in Tally file — left blank (not guessed as 8471). Please fill it.`);
    if (!it.gst_rate) result.warnings.push(`Item "${it.name}": GST rate missing in Tally file — left at 0% (not guessed as 18%). Please fill it.`);
    db.prepare(
      'INSERT INTO items (company_id, name, sku, hsn_sac, unit, sale_price, purchase_price, gst_rate, cess_rate, stock_qty, min_stock) VALUES (?, ?, ?, ?, ?, 0, 0, ?, 0, 0, 0)',
    ).run(companyId, it.name, '', it.hsn_sac || '', it.unit || 'PCS', it.gst_rate || 0);
    result.items_created++;
  }

  for (const v of vouchers ?? []) {
    if (!v.selected || v.kind === 'unsupported') continue;
    if (!v.date || !v.number) {
      result.skipped.push(`${v.number || v.voucher_type} — date/number missing`);
      continue;
    }
    if (company.books_locked_until && v.date <= company.books_locked_until) {
      result.skipped.push(`${v.number} — books are locked until ${company.books_locked_until}`);
      continue;
    }
    if (v.kind === 'invoice' && v.doc_type) {
      const dup = db
        .prepare('SELECT id FROM invoices WHERE company_id = ? AND invoice_no = ? AND doc_type = ?')
        .get(companyId, v.number, v.doc_type);
      if (dup) {
        result.skipped.push(`${v.number} — already in books`);
        continue;
      }
      const party = ensureParty(v.party_name || 'Unknown Party', v.doc_type === 'purchase' || v.doc_type === 'debit_note' ? 'supplier' : 'customer');
      const taxTotal = v.cgst + v.sgst + v.igst;
      const gstRate = v.taxable > 0 ? Math.round((taxTotal / v.taxable) * 10000) / 100 : 0;
      const calc = computeInvoiceTax(
        company.state_code,
        party.state_code,
        getCompanyRegistrationType(company),
        v.doc_type,
        v.lines.map((l) => ({
          item_name: l.item_name,
          hsn_sac: '',
          qty: l.qty,
          rate: l.rate,
          discount_pct: 0,
          gst_rate: gstRate,
          cess_rate: 0,
        })),
        { cessEnabled: company.cess_enabled !== 0 && company.cess_enabled !== false },
      );
      const invRes = db
        .prepare(
          `INSERT INTO invoices (company_id, invoice_no, doc_type, invoice_date, party_id, place_of_supply, is_interstate, subtotal, cgst_total, sgst_total, igst_total, cess_total, round_off, grand_total, status, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?)`,
        )
        .run(
          companyId,
          v.number,
          v.doc_type,
          v.date,
          party.id,
          party.state_code,
          calc.is_interstate ? 1 : 0,
          calc.subtotal,
          calc.cgst_total,
          calc.sgst_total,
          calc.igst_total,
          calc.cess_total,
          calc.round_off,
          calc.grand_total,
          `Imported from Tally (${v.voucher_type})${v.narration ? `: ${v.narration}` : ''}`,
        );
      const invId = Number(invRes.lastInsertRowid);
      const insLine = db.prepare(
        `INSERT INTO invoice_items (invoice_id, item_id, item_name, hsn_sac, qty, rate, discount_pct, taxable_value, gst_rate, cgst, sgst, igst, cess, line_total)
         VALUES (?, NULL, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const l of calc.lines) {
        insLine.run(invId, l.item_name, l.hsn_sac, l.qty, l.rate, l.taxable_value, l.gst_rate, l.cgst, l.sgst, l.igst, l.cess, l.line_total);
      }
      result.invoices_posted++;
    } else if (v.kind === 'payment' && v.payment_type) {
      const dup = db.prepare('SELECT id FROM payments WHERE company_id = ? AND payment_no = ?').get(companyId, v.number);
      if (dup) {
        result.skipped.push(`${v.number} — payment already in books`);
        continue;
      }
      const party = ensureParty(v.party_name || 'Unknown Party', v.payment_type === 'in' ? 'customer' : 'supplier');
      db.prepare(
        `INSERT INTO payments (company_id, payment_no, payment_type, payment_date, party_id, invoice_id, mode, amount, reference_no, notes)
         VALUES (?, ?, ?, ?, ?, NULL, 'bank', ?, '', ?)`,
      ).run(companyId, v.number, v.payment_type, v.date, party.id, v.total, `Imported from Tally (${v.voucher_type})${v.narration ? `: ${v.narration}` : ''}`);
      result.payments_posted++;
    }
  }
  logAudit(
    companyId,
    'TALLY_IMPORT',
    'invoice',
    null,
    `Tally import: ${result.invoices_posted} invoice(s), ${result.payments_posted} payment(s), ${result.parties_created} party(ies), ${result.items_created} item(s)`,
  );
  res.json(result);
});

// --- Phase 3: e-commerce settlement sheet import ---
app.post('/api/ecommerce/parse', async (req, res) => {
  try {
    const { company_id, marketplace, file_name, data_base64, mapping: userMapping, save_mapping, amounts_include_tax, default_gst_rate } =
      req.body as {
        company_id: number;
        marketplace?: string;
        file_name?: string;
        data_base64?: string;
        mapping?: SettlementMapping;
        save_mapping?: boolean;
        amounts_include_tax?: boolean;
        default_gst_rate?: number;
      };
    const companyId = Number(company_id);
    const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as unknown as Company | undefined;
    if (!company) {
      res.status(404).json({ error: 'Company not found', code: 'company_not_found' });
      return;
    }
    const buf = decodeUpload(data_base64);
    if (!buf) {
      res.status(400).json({ error: 'Please choose the settlement Excel/CSV file (max 20 MB).', code: 'bad_file' });
      return;
    }
    const sheets = await tabularSheetsFromFile(buf, String(file_name || 'settlement.csv'));
    const rows = pickBestSheet(sheets, (r) => {
      const det = detectSettlementMapping(r);
      return (det.confident ? 1000 : 0) + Object.keys(det.mapping).length * 10 + r.length;
    });
    const det = detectSettlementMapping(rows);
    const headers = det.headers;
    const sampleRows = rows.slice(det.headerIndex + 1, det.headerIndex + 7);
    const signature = headerSignature(headers);
    const sourceKey = bankKeyOf(String(marketplace || 'marketplace'));

    let chosen: SettlementMapping | null = null;
    let mappingSource = 'none';
    if (userMapping && Object.keys(userMapping).length > 0) {
      chosen = userMapping;
      mappingSource = 'user';
      if (save_mapping) saveImportMapping(companyId, 'ecommerce', sourceKey, signature, headers, chosen);
    } else {
      const saved = getSavedImportMapping(companyId, 'ecommerce', sourceKey, signature);
      if (saved) {
        chosen = saved as SettlementMapping;
        mappingSource = 'saved';
      } else if (det.confident) {
        chosen = det.mapping;
        mappingSource = 'auto';
      }
    }
    if (!chosen) {
      res.json({
        needs_mapping: true,
        mapping_source: mappingSource,
        headers,
        sample_rows: sampleRows,
        mapping: det.mapping,
        missing: det.missing,
        rows: [],
        warnings: ['This settlement format is new. Please confirm which column is which — it will be remembered for this marketplace.'],
      });
      return;
    }
    const settlementRows = rowsToSettlement(rows, det.headerIndex, chosen, {
      companyStateCode: company.state_code,
      defaultGstRate: default_gst_rate,
      amountsIncludeTax: amounts_include_tax !== false,
    });
    for (const r of settlementRows) {
      // Credit notes are stored as CN-<order_id> with doc_type credit_note,
      // so the duplicate check must look for that document, not the sale.
      const isCn = r.doc_type === 'credit_note';
      const dup = db
        .prepare('SELECT id FROM invoices WHERE company_id = ? AND invoice_no = ? AND doc_type = ?')
        .get(companyId, isCn ? `CN-${r.order_id}` : r.order_id, isCn ? 'credit_note' : 'sale');
      if (dup) {
        r.duplicate = isCn
          ? `Credit note for order ${r.order_id} already in books`
          : `Order ${r.order_id} already in books`;
        r.selected = false;
      }
    }
    res.json({
      needs_mapping: false,
      mapping_source: mappingSource,
      headers,
      sample_rows: sampleRows,
      mapping: chosen,
      rows: settlementRows,
      summary: {
        row_count: settlementRows.length,
        duplicate_count: settlementRows.filter((r) => r.duplicate).length,
        total_sales: Math.round(settlementRows.reduce((s, r) => s + (r.doc_type === 'credit_note' ? -r.total : r.total), 0) * 100) / 100,
        total_fees: Math.round(settlementRows.reduce((s, r) => s + r.fees, 0) * 100) / 100,
        total_tcs: Math.round(settlementRows.reduce((s, r) => s + r.tcs, 0) * 100) / 100,
        total_tds: Math.round(settlementRows.reduce((s, r) => s + r.tds, 0) * 100) / 100,
      },
      warnings: settlementRows.length === 0 ? ['No orders could be read from this sheet. Please check the column mapping.'] : [],
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message || 'Settlement import failed', code: 'parse_failed' });
  }
});

app.post('/api/ecommerce/post', (req, res) => {
  const { company_id, marketplace, rows } = req.body as { company_id: number; marketplace?: string; rows: SettlementRow[] };
  const companyId = Number(company_id);
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as unknown as Company | undefined;
  if (!company || !Array.isArray(rows)) {
    res.status(400).json({ error: 'company_id and reviewed rows are required', code: 'bad_request' });
    return;
  }
  const marketName = String(marketplace || 'Marketplace').trim() || 'Marketplace';
  const partyName = `${marketName} (Marketplace)`;
  let party = db
    .prepare('SELECT * FROM parties WHERE company_id = ? AND LOWER(name) = LOWER(?)')
    .get(companyId, partyName) as unknown as Party | undefined;
  if (!party) {
    const pRes = db
      .prepare('INSERT INTO parties (company_id, name, type, gstin, gst_treatment, state_code, state_name) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(companyId, partyName, 'customer', '', 'unregistered', company.state_code, company.state_name);
    party = db.prepare('SELECT * FROM parties WHERE id = ?').get(Number(pRes.lastInsertRowid)) as unknown as Party;
  }

  let posted = 0;
  let feeExpenses = 0;
  const skipped: string[] = [];
  for (const r of rows) {
    if (!r.selected) continue;
    if (!r.order_id || !r.date) {
      skipped.push(`${r.order_id || '(no order id)'} — order id/date missing`);
      continue;
    }
    if (company.books_locked_until && r.date <= company.books_locked_until) {
      skipped.push(`${r.order_id} — books are locked until ${company.books_locked_until}`);
      continue;
    }
    const isCreditNote = r.doc_type === 'credit_note';
    const docType = isCreditNote ? 'credit_note' : 'sale';
    const invoiceNo = isCreditNote ? `CN-${r.order_id}` : r.order_id;
    const dup = db
      .prepare('SELECT id FROM invoices WHERE company_id = ? AND invoice_no = ? AND doc_type = ?')
      .get(companyId, invoiceNo, docType);
    if (dup) {
      skipped.push(`${invoiceNo} — already in books`);
      continue;
    }
    const calc = computeInvoiceTax(
      company.state_code,
      r.place_of_supply || company.state_code,
      getCompanyRegistrationType(company),
      docType,
      [
        {
          item_name: r.item_name,
          hsn_sac: r.hsn_sac,
          qty: r.qty,
          rate: r.qty > 0 ? Math.round((r.taxable / r.qty) * 100) / 100 : r.taxable,
          discount_pct: 0,
          gst_rate: r.gst_rate,
          cess_rate: 0,
        },
      ],
      { cessEnabled: company.cess_enabled !== 0 && company.cess_enabled !== false },
    );
    const noteBits = [`${marketName} settlement ${isCreditNote ? 'credit note for order' : 'order'} ${r.order_id}`];
    if (r.tcs) noteBits.push(`TCS deducted ₹${r.tcs}`);
    if (r.tds) noteBits.push(`TDS deducted ₹${r.tds}`);
    if (r.buyer_gstin) noteBits.push(`Buyer GSTIN ${r.buyer_gstin}`);
    const invRes = db
      .prepare(
        `INSERT INTO invoices (company_id, invoice_no, doc_type, invoice_date, party_id, place_of_supply, is_interstate, subtotal, cgst_total, sgst_total, igst_total, cess_total, round_off, grand_total, status, notes, orig_invoice_no)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?, ?)`,
      )
      .run(
        companyId,
        invoiceNo,
        docType,
        r.date,
        party.id,
        r.place_of_supply || company.state_code,
        calc.is_interstate ? 1 : 0,
        calc.subtotal,
        calc.cgst_total,
        calc.sgst_total,
        calc.igst_total,
        calc.cess_total,
        calc.round_off,
        calc.grand_total,
        noteBits.join('; '),
        isCreditNote ? r.order_id : '',
      );
    const l = calc.lines[0];
    db.prepare(
      `INSERT INTO invoice_items (invoice_id, item_id, item_name, hsn_sac, qty, rate, discount_pct, taxable_value, gst_rate, cgst, sgst, igst, cess, line_total)
       VALUES (?, NULL, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(Number(invRes.lastInsertRowid), l.item_name, l.hsn_sac, l.qty, l.rate, l.taxable_value, l.gst_rate, l.cgst, l.sgst, l.igst, l.cess, l.line_total);
    posted++;
    if (r.fees > 0) {
      db.prepare(
        'INSERT INTO expenses (company_id, expense_date, category, vendor_name, amount, gst_amount, payment_mode, notes) VALUES (?, ?, ?, ?, ?, 0, ?, ?)',
      ).run(companyId, r.date, 'Marketplace Fees', marketName, r.fees, 'bank', `Fees for order ${r.order_id}`);
      feeExpenses++;
    }
  }
  logAudit(companyId, 'ECOMMERCE_IMPORT', 'invoice', null, `${marketName} settlement: posted ${posted} document(s) (sales/credit notes), ${feeExpenses} fee expense(s), skipped ${skipped.length}`);
  res.json({ posted, fee_expenses: feeExpenses, skipped });
});

// --- Phase 4: CA practice tools ---
function checklistWithStatus(company: Company, period: string) {
  const saved = db
    .prepare('SELECT doc_key, label, status, note FROM doc_checklists WHERE company_id = ? AND period = ?')
    .all(company.id, period) as Array<{ doc_key: string; label: string; status: string; note: string }>;
  const byKey = new Map(saved.map((r) => [r.doc_key, r]));
  return defaultChecklist(company).map((def) => {
    const row = byKey.get(def.doc_key);
    return {
      doc_key: def.doc_key,
      label: row?.label || def.label,
      status: row?.status || 'pending',
      note: row?.note || '',
    };
  });
}

app.get('/api/ca/dashboard', (req, res) => {
  const period = String(req.query.period || new Date().toISOString().slice(0, 7));
  const today = String(req.query.today || new Date().toISOString().slice(0, 10));
  const companies = db.prepare('SELECT * FROM companies ORDER BY id ASC').all() as unknown as Company[];
  const rows = companies.map((c) => {
    const comp = db
      .prepare('SELECT * FROM client_compliance WHERE company_id = ? AND period = ?')
      .get(c.id, period) as Record<string, unknown> | undefined;
    const invs = db
      .prepare("SELECT * FROM invoices WHERE company_id = ? AND invoice_date LIKE ? AND status != 'cancelled' AND status != 'draft'")
      .all(c.id, `${period}%`) as unknown as Invoice[];
    const salesTax = invs.filter((i) => i.doc_type === 'sale').reduce((s, i) => s + i.cgst_total + i.sgst_total + i.igst_total + i.cess_total, 0);
    const purTax = invs.filter((i) => i.doc_type === 'purchase').reduce((s, i) => s + i.cgst_total + i.sgst_total + i.igst_total + i.cess_total, 0);
    const checklist = checklistWithStatus(c, period);
    const docsPending = checklist.filter((d) => d.status === 'pending').map((d) => d.label);
    const notices = db
      .prepare("SELECT COUNT(*) AS open_count, SUM(CASE WHEN due_date != '' AND due_date < ? THEN 1 ELSE 0 END) AS overdue_count FROM notices WHERE company_id = ? AND status IN ('open', 'hearing')")
      .get(today, c.id) as { open_count: number; overdue_count: number | null };
    const dues = dueDatesForCompany(c, today, 2);
    const overdueDues = dues.filter((d) => d.status === 'overdue');
    const nextDue = dues.find((d) => d.days_left >= 0) || null;
    const pendingWork: string[] = [];
    if (docsPending.length) pendingWork.push(`${docsPending.length} document(s) pending`);
    if ((comp?.gstr1_status || 'pending') !== 'filed' && getCompanyRegistrationType(c) !== 'unregistered') pendingWork.push('GSTR-1 not filed');
    if ((comp?.gstr3b_status || 'pending') !== 'filed' && getCompanyRegistrationType(c) !== 'unregistered') pendingWork.push('GSTR-3B not filed');
    if ((comp?.recon2b_status || 'pending') !== 'filed' && getCompanyRegistrationType(c) === 'regular') pendingWork.push('2B recon pending');
    if (notices.open_count > 0) pendingWork.push(`${notices.open_count} open notice(s)`);
    if (overdueDues.length) pendingWork.push(`${overdueDues.length} due date(s) overdue`);
    return {
      company_id: c.id,
      company_name: c.name,
      gstin: c.gstin,
      registration_type: getCompanyRegistrationType(c),
      gst_filing_frequency: (c as Company & { gst_filing_frequency?: string }).gst_filing_frequency || 'monthly',
      period,
      voucher_count: invs.length,
      net_gst_payable: Math.max(0, Math.round((salesTax - purTax) * 100) / 100),
      gstr1_status: (comp?.gstr1_status as string) || 'pending',
      gstr3b_status: (comp?.gstr3b_status as string) || 'pending',
      recon2b_status: (comp?.recon2b_status as string) || 'pending',
      docs_pending: docsPending,
      open_notices: notices.open_count,
      overdue_notices: notices.overdue_count || 0,
      next_due: nextDue,
      overdue_dues: overdueDues,
      pending_work: pendingWork,
    };
  });
  res.json({ period, today, rows });
});

app.get('/api/ca/due-dates', (req, res) => {
  const companyId = Number(req.query.companyId);
  const today = String(req.query.today || new Date().toISOString().slice(0, 10));
  const months = Math.min(12, Math.max(1, Number(req.query.months || 3)));
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as unknown as Company | undefined;
  if (!company) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }
  res.json({
    company_id: companyId,
    today,
    settings: {
      registration_type: getCompanyRegistrationType(company),
      gst_filing_frequency: (company as Company & { gst_filing_frequency?: string }).gst_filing_frequency || 'monthly',
      tds_enabled: Boolean(company.tds_enabled),
      advance_tax_applicable: (company as Company & { advance_tax_applicable?: number }).advance_tax_applicable !== 0,
    },
    due_dates: dueDatesForCompany(company, today, months),
    note: 'Standard statutory due dates. Government extensions are not tracked here — confirm on the GST/Income Tax portal before filing.',
  });
});

app.put('/api/ca/company-settings', (req, res) => {
  const { company_id, gst_filing_frequency, tds_enabled, advance_tax_applicable } = req.body as {
    company_id: number;
    gst_filing_frequency?: string;
    tds_enabled?: boolean;
    advance_tax_applicable?: boolean;
  };
  const companyId = Number(company_id);
  const company = db.prepare('SELECT id FROM companies WHERE id = ?').get(companyId);
  if (!company) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }
  if (gst_filing_frequency !== undefined) {
    const freq = gst_filing_frequency === 'quarterly' ? 'quarterly' : 'monthly';
    db.prepare('UPDATE companies SET gst_filing_frequency = ? WHERE id = ?').run(freq, companyId);
  }
  if (tds_enabled !== undefined) {
    db.prepare('UPDATE companies SET tds_enabled = ? WHERE id = ?').run(tds_enabled ? 1 : 0, companyId);
  }
  if (advance_tax_applicable !== undefined) {
    db.prepare('UPDATE companies SET advance_tax_applicable = ? WHERE id = ?').run(advance_tax_applicable ? 1 : 0, companyId);
  }
  logAudit(companyId, 'CA_SETTINGS', 'company', companyId, 'Updated due-date settings (filing frequency / TDS / advance tax)');
  res.json({ ok: true });
});

app.get('/api/ca/checklist', (req, res) => {
  const companyId = Number(req.query.companyId);
  const period = String(req.query.period || new Date().toISOString().slice(0, 7));
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as unknown as Company | undefined;
  if (!company) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }
  res.json({ company_id: companyId, period, period_label: periodLabel(period), items: checklistWithStatus(company, period) });
});

app.put('/api/ca/checklist', (req, res) => {
  const { company_id, period, items } = req.body as {
    company_id: number;
    period: string;
    items: Array<{ doc_key: string; label?: string; status: string; note?: string }>;
  };
  const companyId = Number(company_id);
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as unknown as Company | undefined;
  if (!company || !period || !Array.isArray(items)) {
    res.status(400).json({ error: 'company_id, period and items are required' });
    return;
  }
  const upsert = db.prepare(
    `INSERT INTO doc_checklists (company_id, period, doc_key, label, status, note, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(company_id, period, doc_key)
     DO UPDATE SET label = excluded.label, status = excluded.status, note = excluded.note, updated_at = datetime('now')`,
  );
  for (const item of items) {
    const status = ['received', 'pending', 'na'].includes(item.status) ? item.status : 'pending';
    upsert.run(companyId, period, item.doc_key, item.label || '', status, item.note || '');
  }
  // Keep the older portfolio doc flags in sync.
  const current = checklistWithStatus(company, period);
  const flag = (key: string) => (current.find((d) => d.doc_key === key)?.status === 'received' ? 1 : 0);
  db.prepare(
    `INSERT INTO client_compliance (company_id, period, docs_sales, docs_purchase, docs_bank, docs_gstr2b, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(company_id, period) DO UPDATE SET
       docs_sales = excluded.docs_sales, docs_purchase = excluded.docs_purchase,
       docs_bank = excluded.docs_bank, docs_gstr2b = excluded.docs_gstr2b, updated_at = datetime('now')`,
  ).run(companyId, period, flag('sales'), flag('purchase'), flag('bank'), flag('gstr2b'));
  logAudit(companyId, 'DOC_CHECKLIST', 'client_compliance', companyId, `Updated document checklist for ${period}`);
  res.json({ company_id: companyId, period, items: current });
});

app.get('/api/ca/doc-request-template', (req, res) => {
  const companyId = Number(req.query.companyId);
  const period = String(req.query.period || new Date().toISOString().slice(0, 7));
  const today = String(req.query.today || new Date().toISOString().slice(0, 10));
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as unknown as Company | undefined;
  if (!company) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }
  const pending = checklistWithStatus(company, period)
    .filter((d) => d.status === 'pending')
    .map((d) => d.label);
  const nextDue = dueDatesForCompany(company, today, 2).find((d) => d.days_left >= 0) || null;
  res.json({
    company_id: companyId,
    period,
    pending,
    text: whatsappDocRequestTemplate({
      companyName: company.name,
      period,
      pendingLabels: pending,
      nextDue: nextDue ? { label: nextDue.label, due_date: nextDue.due_date } : null,
    }),
    note: 'Text only — copy and send it yourself on WhatsApp. Nothing is sent automatically.',
  });
});


// --- Document collection: per-client checklist + WhatsApp reminders ---
// Company = client. Nothing is auto-sent: responses carry a ready Hinglish
// message + one-click wa.me link a human opens and sends (see
// WHATSAPP_AUTO_SEND_NOTE). Rows live in doc_collection_items; the older
// doc_checklists table (Phase 4 dashboard) is kept in sync both ways so the
// two screens never disagree.

interface DocCollectionRow {
  id: number;
  company_id: number;
  period: string;
  doc_type: string;
  label: string;
  status: string;
  received_date: string | null;
  note: string;
  due_date: string | null;
  phone: string;
}

function docRowToItem(company: Company, row: DocCollectionRow): DocChecklistItem {
  return {
    client_id: company.id,
    client_name: company.name,
    phone: row.phone || company.phone || null,
    period: row.period,
    doc_type: normalizeDocumentType(row.doc_type),
    label: row.label || documentLabel(row.doc_type),
    status: (['pending', 'received', 'not_applicable'].includes(row.status) ? row.status : 'pending') as DocumentStatus,
    received_date: row.status === 'received' ? row.received_date : null,
    note: row.note || '',
    due_date: row.due_date || null,
  };
}

function loadDocCollectionItems(company: Company, period: string): DocChecklistItem[] {
  const rows = db
    .prepare('SELECT * FROM doc_collection_items WHERE company_id = ? AND period = ? ORDER BY id ASC')
    .all(company.id, period) as unknown as DocCollectionRow[];
  return rows.map((r) => docRowToItem(company, r));
}

function upsertDocCollectionItem(companyId: number, item: DocChecklistItem, phone: string) {
  db.prepare(
    `INSERT INTO doc_collection_items (company_id, period, doc_type, label, status, received_date, note, due_date, phone, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(company_id, period, doc_type)
     DO UPDATE SET label = excluded.label, status = excluded.status, received_date = excluded.received_date,
       note = excluded.note, due_date = excluded.due_date, phone = excluded.phone, updated_at = datetime('now')`,
  ).run(
    companyId,
    item.period,
    item.doc_type,
    item.label,
    item.status,
    item.received_date,
    item.note || '',
    item.due_date,
    phone || '',
  );
}

/** Default collection due date: the period's GSTR-3B/CMP-08 due date, else the 20th of next month. */
function defaultDocDueDate(company: Company, period: string): string {
  const [y, m] = period.split('-').map(Number);
  const periodEnd = `${period}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
  const gstDue = dueDatesForCompany(company, `${period}-01`, 4)
    .filter((d) => (d.type === 'GSTR3B' || d.type === 'CMP08') && d.due_date > periodEnd)
    .sort((a, b) => a.due_date.localeCompare(b.due_date))[0];
  if (gstDue) return gstDue.due_date;
  const next = new Date(Date.UTC(y, m, 20)); // month index m = next month
  return next.toISOString().slice(0, 10);
}

/**
 * Make sure a checklist exists for company+period (creating it from the
 * company's settings on first use, seeded from the legacy doc_checklists
 * statuses so earlier work is not lost), applying any explicit due date /
 * phone / document types. Existing statuses are always preserved.
 */
function ensureDocCollection(
  company: Company,
  period: string,
  opts: { dueDate?: string | null; phone?: string; documentTypes?: string[] } = {},
): DocChecklistItem[] {
  const existing = loadDocCollectionItems(company, period);
  const phone = opts.phone !== undefined ? opts.phone : existing.find((i) => i.phone)?.phone || company.phone || '';
  if (existing.length > 0 && !opts.documentTypes?.length && opts.dueDate === undefined && opts.phone === undefined) {
    return existing;
  }
  let seed = existing;
  if (existing.length === 0) {
    // First creation: carry over Phase 4 checklist statuses (received/na).
    const legacy = db
      .prepare('SELECT doc_key, status, note FROM doc_checklists WHERE company_id = ? AND period = ?')
      .all(company.id, period) as Array<{ doc_key: string; status: string; note: string }>;
    seed = legacy.flatMap((r) => {
      try {
        const docType = normalizeDocumentType(r.doc_key);
        const status: DocumentStatus = r.status === 'received' ? 'received' : r.status === 'na' ? 'not_applicable' : 'pending';
        return [
          {
            client_id: company.id,
            client_name: company.name,
            phone: phone || null,
            period,
            doc_type: docType,
            label: documentLabel(docType),
            status,
            // Legacy rows have no received date — keep it null rather than
            // inventing a day the document arrived.
            received_date: null,
            note: r.note || '',
            due_date: null,
          } satisfies DocChecklistItem,
        ];
      } catch {
        return [];
      }
    });
  }
  const checklist = createChecklist({
    client: { id: company.id, name: company.name, phone: phone || null },
    period,
    dueDate: opts.dueDate !== undefined ? opts.dueDate : existing.find((i) => i.due_date)?.due_date || defaultDocDueDate(company, period),
    documentTypes: opts.documentTypes?.length ? opts.documentTypes : undefined,
    companySettings: company,
    existing: seed,
  });
  for (const item of checklist.items) upsertDocCollectionItem(company.id, item, phone);
  syncLegacyDocChecklist(company, period, checklist.items);
  return loadDocCollectionItems(company, period);
}

/** Keep the Phase 4 doc_checklists + portfolio doc flags in sync. */
function syncLegacyDocChecklist(company: Company, period: string, items: DocChecklistItem[]) {
  const upsert = db.prepare(
    `INSERT INTO doc_checklists (company_id, period, doc_key, label, status, note, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(company_id, period, doc_key)
     DO UPDATE SET label = excluded.label, status = excluded.status, note = excluded.note, updated_at = datetime('now')`,
  );
  for (const item of items) {
    if (item.doc_type === 'gst_data') continue; // no legacy key for this one
    upsert.run(
      company.id,
      period,
      item.doc_type,
      item.label,
      item.status === 'not_applicable' ? 'na' : item.status,
      item.note || '',
    );
  }
  const flag = (key: string) => (items.find((d) => d.doc_type === key)?.status === 'received' ? 1 : 0);
  db.prepare(
    `INSERT INTO client_compliance (company_id, period, docs_sales, docs_purchase, docs_bank, docs_gstr2b, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(company_id, period) DO UPDATE SET
       docs_sales = excluded.docs_sales, docs_purchase = excluded.docs_purchase,
       docs_bank = excluded.docs_bank, docs_gstr2b = excluded.docs_gstr2b, updated_at = datetime('now')`,
  ).run(company.id, period, flag('sales'), flag('purchase'), flag('bank'), flag('gstr2b'));
}

function docCollectionPayload(company: Company, period: string, items: DocChecklistItem[]) {
  const phone = items.find((i) => i.phone)?.phone || company.phone || '';
  const dueDate = items.find((i) => i.due_date)?.due_date || null;
  const pending = pendingItems(items);
  const message = buildWhatsAppMessage({
    clientName: company.name,
    period,
    pendingItems: pending,
    dueDate,
  });
  let whatsappLink: string | null = null;
  let phoneError: string | null = null;
  try {
    whatsappLink = buildWhatsAppLink(phone, message);
  } catch (err) {
    phoneError = err instanceof Error ? err.message : String(err);
  }
  return {
    company_id: company.id,
    company_name: company.name,
    period,
    period_label: periodLabel(period),
    due_date: dueDate,
    phone,
    items,
    summary: summarizeChecklist(items),
    whatsapp: { message, link: whatsappLink, phone_error: phoneError, delivery_mode: WHATSAPP_DELIVERY_MODE },
    auto_send_note: WHATSAPP_AUTO_SEND_NOTE,
  };
}

function parseDocPeriod(raw: unknown): string | null {
  const period = String(raw || new Date().toISOString().slice(0, 7));
  try {
    return assertPeriod(period);
  } catch {
    return null;
  }
}

app.get('/api/doc-collection', (req, res) => {
  const companyId = Number(req.query.company_id ?? req.query.companyId);
  const period = parseDocPeriod(req.query.period);
  if (!period) {
    res.status(400).json({ error: 'period must be YYYY-MM, e.g. 2026-12', code: 'bad_period' });
    return;
  }
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as unknown as Company | undefined;
  if (!company) {
    res.status(404).json({ error: 'Company not found', code: 'company_not_found' });
    return;
  }
  const items = ensureDocCollection(company, period);
  res.json(docCollectionPayload(company, period, items));
});

app.post('/api/doc-collection', (req, res) => {
  const { company_id, period: rawPeriod, due_date, phone, document_types } = req.body as {
    company_id: number;
    period?: string;
    due_date?: string | null;
    phone?: string;
    document_types?: string[];
  };
  const companyId = Number(company_id);
  const period = parseDocPeriod(rawPeriod);
  if (!period) {
    res.status(400).json({ error: 'period must be YYYY-MM, e.g. 2026-12', code: 'bad_period' });
    return;
  }
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as unknown as Company | undefined;
  if (!company) {
    res.status(404).json({ error: 'Company not found', code: 'company_not_found' });
    return;
  }
  if (due_date !== undefined && due_date !== null && due_date !== '' && !isValidIsoDate(String(due_date))) {
    res.status(400).json({ error: 'due_date must be a real date (YYYY-MM-DD)', code: 'bad_due_date' });
    return;
  }
  try {
    const items = ensureDocCollection(company, period, {
      dueDate: due_date === undefined ? undefined : due_date ? String(due_date) : null,
      phone: phone === undefined ? undefined : String(phone).trim(),
      documentTypes: Array.isArray(document_types) && document_types.length ? document_types.map(String) : undefined,
    });
    logAudit(companyId, 'DOC_COLLECTION', 'client_compliance', companyId, `Updated document collection checklist for ${period}`);
    res.json(docCollectionPayload(company, period, items));
  } catch (err) {
    res.status(400).json({ error: (err as Error).message || 'Could not save document checklist', code: 'bad_request' });
  }
});

app.post('/api/doc-collection/status', (req, res) => {
  const { company_id, period: rawPeriod, doc_type, status, received_date, note, phone, due_date } = req.body as {
    company_id: number;
    period?: string;
    doc_type?: string;
    status?: string;
    received_date?: string;
    note?: string;
    phone?: string;
    due_date?: string | null;
  };
  const companyId = Number(company_id);
  const period = parseDocPeriod(rawPeriod);
  if (!period) {
    res.status(400).json({ error: 'period must be YYYY-MM, e.g. 2026-12', code: 'bad_period' });
    return;
  }
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as unknown as Company | undefined;
  if (!company) {
    res.status(404).json({ error: 'Company not found', code: 'company_not_found' });
    return;
  }
  const nextStatus: DocumentStatus | null =
    status === 'received' || status === 'pending'
      ? status
      : status === 'not_applicable' || status === 'na'
        ? 'not_applicable'
        : null;
  if (!nextStatus) {
    res.status(400).json({ error: 'status must be received, pending or not_applicable', code: 'bad_status' });
    return;
  }
  let docType;
  try {
    docType = normalizeDocumentType(String(doc_type || ''));
  } catch (err) {
    res.status(400).json({ error: (err as Error).message, code: 'bad_doc_type' });
    return;
  }
  if (received_date && !isValidIsoDate(String(received_date))) {
    res.status(400).json({ error: 'received_date must be a real date (YYYY-MM-DD)', code: 'bad_received_date' });
    return;
  }
  if (due_date !== undefined && due_date !== null && due_date !== '' && !isValidIsoDate(String(due_date))) {
    res.status(400).json({ error: 'due_date must be a real date (YYYY-MM-DD)', code: 'bad_due_date' });
    return;
  }
  const items = ensureDocCollection(company, period, {
    dueDate: due_date === undefined ? undefined : due_date ? String(due_date) : null,
    phone: phone === undefined ? undefined : String(phone).trim(),
  });
  const current = items.find((i) => i.doc_type === docType);
  if (!current) {
    res.status(404).json({ error: `Document type "${docType}" is not on this client's checklist for ${period}`, code: 'doc_not_on_checklist' });
    return;
  }
  const today = new Date().toISOString().slice(0, 10);
  const updated = setItemStatus(current, nextStatus, {
    receivedDate: received_date ? String(received_date) : undefined,
    today,
    note: note === undefined ? undefined : String(note),
  });
  const phoneToStore = phone === undefined ? current.phone || company.phone || '' : String(phone).trim();
  upsertDocCollectionItem(companyId, updated, phoneToStore);
  const nextItems = loadDocCollectionItems(company, period);
  syncLegacyDocChecklist(company, period, nextItems);
  logAudit(companyId, 'DOC_COLLECTION', 'client_compliance', companyId, `Document "${updated.label}" marked ${nextStatus} for ${period}`);
  res.json(docCollectionPayload(company, period, nextItems));
});

// Aaj ke reminders across all clients (or one company_id), plus a per-client
// summary for the requested period with a WhatsApp button for every client.
// Overdue pending checklists are included by default (include_overdue=0 to
// see only the exact 7/3/1/0-day schedule).
app.get('/api/doc-collection/reminders/today', (req, res) => {
  const period = parseDocPeriod(req.query.period);
  if (!period) {
    res.status(400).json({ error: 'period must be YYYY-MM, e.g. 2026-12', code: 'bad_period' });
    return;
  }
  const today = String(req.query.today || new Date().toISOString().slice(0, 10));
  if (!isValidIsoDate(today)) {
    res.status(400).json({ error: 'today must be a real date (YYYY-MM-DD)', code: 'bad_today' });
    return;
  }
  const onlyCompanyId = req.query.company_id ?? req.query.companyId;
  const companies = (onlyCompanyId
    ? db.prepare('SELECT * FROM companies WHERE id = ? ORDER BY id ASC').all(Number(onlyCompanyId))
    : db.prepare('SELECT * FROM companies ORDER BY id ASC').all()) as unknown as Company[];
  if (onlyCompanyId && companies.length === 0) {
    res.status(404).json({ error: 'Company not found', code: 'company_not_found' });
    return;
  }
  // Every client gets a checklist for the requested period so reminders and
  // the all-clients list are complete; older periods already stored are
  // included in reminders too (their due dates may fall today).
  for (const company of companies) ensureDocCollection(company, period);
  const companyById = new Map(companies.map((c) => [c.id, c]));
  const rows = (onlyCompanyId
    ? db.prepare('SELECT * FROM doc_collection_items WHERE company_id = ? ORDER BY period ASC, id ASC').all(Number(onlyCompanyId))
    : db.prepare('SELECT * FROM doc_collection_items ORDER BY company_id ASC, period ASC, id ASC').all()) as unknown as DocCollectionRow[];
  const allItems = rows
    .filter((r) => companyById.has(r.company_id))
    .map((r) => docRowToItem(companyById.get(r.company_id)!, r));
  const checklists = groupIntoChecklists(allItems).map((cl) => {
    const company = companyById.get(Number(cl.client.id))!;
    return { ...cl, client: { id: company.id, name: company.name, phone: cl.client.phone || company.phone || null } };
  });
  const reminders = remindersForToday(checklists, today, {
    includeOverdue: String(req.query.include_overdue ?? '1') !== '0',
  });
  const periodItems = allItems.filter((i) => i.period === period);
  const clients = summarizeByClient(periodItems).map((summary) => {
    const company = companyById.get(Number(summary.client_id))!;
    const items = periodItems.filter((i) => Number(i.client_id) === company.id);
    const payload = docCollectionPayload(company, period, items);
    return {
      ...summary,
      phone: payload.phone,
      whatsapp_link: payload.whatsapp.link,
      whatsapp_message: payload.whatsapp.message,
      phone_error: payload.whatsapp.phone_error,
    };
  });
  res.json({
    today,
    period,
    period_label: periodLabel(period),
    reminders,
    clients,
    delivery_mode: WHATSAPP_DELIVERY_MODE,
    auto_send_note: WHATSAPP_AUTO_SEND_NOTE,
  });
});

app.get('/api/ca/gstr-validation', (req, res) => {
  const companyId = Number(req.query.companyId);
  const period = String(req.query.period || new Date().toISOString().slice(0, 7));
  const today = String(req.query.today || new Date().toISOString().slice(0, 10));
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as unknown as Company | undefined;
  if (!company) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }
  const invoices = db
    .prepare("SELECT * FROM invoices WHERE company_id = ? AND invoice_date LIKE ? AND status != 'cancelled'")
    .all(companyId, `${period}%`) as unknown as Array<Invoice & { party?: Party; items: InvoiceItem[] }>;
  const getParty = db.prepare('SELECT * FROM parties WHERE id = ?');
  const getLines = db.prepare('SELECT * FROM invoice_items WHERE invoice_id = ?');
  for (const inv of invoices) {
    inv.party = getParty.get(inv.party_id) as unknown as Party;
    inv.items = getLines.all(inv.id) as unknown as InvoiceItem[];
  }
  res.json({ company_id: companyId, period, ...validateGstr(company, invoices, period, today) });
});

// Notice tracker (per company)
app.get('/api/ca/notices', (req, res) => {
  const companyId = Number(req.query.companyId);
  const today = String(req.query.today || new Date().toISOString().slice(0, 10));
  const rows = db
    .prepare('SELECT * FROM notices WHERE company_id = ? ORDER BY CASE WHEN due_date = \'\' THEN 1 ELSE 0 END, due_date ASC, id DESC')
    .all(companyId) as Array<Record<string, unknown>>;
  res.json(
    rows.map((r) => ({
      ...r,
      overdue: Boolean(r.due_date) && String(r.due_date) < today && ['open', 'hearing'].includes(String(r.status)),
    })),
  );
});

app.post('/api/ca/notices', (req, res) => {
  const b = req.body as Record<string, unknown>;
  const companyId = Number(b.company_id);
  if (!companyId || !db.prepare('SELECT id FROM companies WHERE id = ?').get(companyId)) {
    res.status(400).json({ error: 'company_id is required' });
    return;
  }
  const r = db
    .prepare(
      `INSERT INTO notices (company_id, notice_type, reference_no, section, period, issue_date, due_date, amount, status, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      companyId,
      String(b.notice_type || 'GST'),
      String(b.reference_no || ''),
      String(b.section || ''),
      String(b.period || ''),
      String(b.issue_date || ''),
      String(b.due_date || ''),
      Number(b.amount || 0),
      ['open', 'replied', 'hearing', 'closed'].includes(String(b.status)) ? String(b.status) : 'open',
      String(b.notes || ''),
    );
  const id = Number(r.lastInsertRowid);
  logAudit(companyId, 'NOTICE_ADD', 'notice', id, `Notice ${b.reference_no || id} added, due ${b.due_date || '—'}`);
  res.status(201).json(db.prepare('SELECT * FROM notices WHERE id = ?').get(id));
});

app.put('/api/ca/notices/:id', (req, res) => {
  const id = Number(req.params.id);
  const b = req.body as Record<string, unknown>;
  const existing = db.prepare('SELECT * FROM notices WHERE id = ? AND company_id = ?').get(id, Number(b.company_id)) as
    | Record<string, unknown>
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Notice not found for this company' });
    return;
  }
  db.prepare(
    `UPDATE notices SET notice_type = ?, reference_no = ?, section = ?, period = ?, issue_date = ?, due_date = ?,
     amount = ?, status = ?, notes = ?, updated_at = datetime('now') WHERE id = ?`,
  ).run(
    String(b.notice_type ?? existing.notice_type),
    String(b.reference_no ?? existing.reference_no),
    String(b.section ?? existing.section),
    String(b.period ?? existing.period),
    String(b.issue_date ?? existing.issue_date),
    String(b.due_date ?? existing.due_date),
    Number(b.amount ?? existing.amount),
    ['open', 'replied', 'hearing', 'closed'].includes(String(b.status)) ? String(b.status) : String(existing.status),
    String(b.notes ?? existing.notes),
    id,
  );
  res.json(db.prepare('SELECT * FROM notices WHERE id = ?').get(id));
});

app.delete('/api/ca/notices/:id', (req, res) => {
  const id = Number(req.params.id);
  const companyId = Number(req.query.companyId);
  const existing = db.prepare('SELECT id FROM notices WHERE id = ? AND company_id = ?').get(id, companyId);
  if (!existing) {
    res.status(404).json({ error: 'Notice not found for this company' });
    return;
  }
  db.prepare('DELETE FROM notices WHERE id = ?').run(id);
  res.json({ ok: true });
});

// --- Phase 5: smart checks (26AS/AIS, cash warnings, bounces, month-end) ---
app.post('/api/smart-checks/tds-parse', async (req, res) => {
  try {
    const { company_id, file_name, data_base64, mapping: userMapping, save_mapping } = req.body as {
      company_id: number;
      file_name?: string;
      data_base64?: string;
      mapping?: TdsMapping;
      save_mapping?: boolean;
    };
    const companyId = Number(company_id);
    if (!db.prepare('SELECT id FROM companies WHERE id = ?').get(companyId)) {
      res.status(404).json({ error: 'Company not found', code: 'company_not_found' });
      return;
    }
    const buf = decodeUpload(data_base64);
    if (!buf) {
      res.status(400).json({ error: 'Please choose the 26AS/AIS Excel or CSV file (max 20 MB).', code: 'bad_file' });
      return;
    }
    const sheets = await tabularSheetsFromFile(buf, String(file_name || '26as.csv'));
    const rows = pickBestSheet(sheets, (r) => {
      const det = detectTdsMapping(r);
      return (det.confident ? 1000 : 0) + Object.keys(det.mapping).length * 10 + r.length;
    });
    const det = detectTdsMapping(rows);
    const headers = det.headers;
    const sampleRows = rows.slice(det.headerIndex + 1, det.headerIndex + 7);
    const signature = headerSignature(headers);
    let chosen: TdsMapping | null = null;
    let mappingSource = 'none';
    if (userMapping && Object.keys(userMapping).length > 0) {
      chosen = userMapping;
      mappingSource = 'user';
      if (save_mapping) saveImportMapping(companyId, 'tds_26as', '26as', signature, headers, chosen);
    } else {
      const saved = getSavedImportMapping(companyId, 'tds_26as', '26as', signature);
      if (saved) {
        chosen = saved as TdsMapping;
        mappingSource = 'saved';
      } else if (det.confident) {
        chosen = det.mapping;
        mappingSource = 'auto';
      }
    }
    if (!chosen) {
      res.json({
        needs_mapping: true,
        mapping_source: mappingSource,
        headers,
        sample_rows: sampleRows,
        mapping: det.mapping,
        missing: det.missing,
        credits: [],
        warnings: ['This 26AS/AIS format is new. Please confirm which column is which — it will be remembered.'],
      });
      return;
    }
    const credits = rowsToTdsCredits(rows, det.headerIndex, chosen);
    const savedKeys = new Set(
      (db.prepare('SELECT dedupe_key FROM tds_credits WHERE company_id = ?').all(companyId) as Array<{ dedupe_key: string }>).map(
        (r) => r.dedupe_key,
      ),
    );
    for (const c of credits) {
      if (savedKeys.has(tdsDedupeKey(c))) {
        c.duplicate = 'Already saved from an earlier 26AS/AIS import';
        c.selected = false;
      }
    }
    res.json({
      needs_mapping: false,
      mapping_source: mappingSource,
      headers,
      sample_rows: sampleRows,
      mapping: chosen,
      credits,
      summary: {
        credit_count: credits.length,
        total_tds: Math.round(credits.reduce((s, c) => s + c.tds_amount, 0) * 100) / 100,
        duplicate_count: credits.filter((c) => c.duplicate).length,
      },
      warnings: credits.length === 0 ? ['No TDS credits could be read. Please check the column mapping.'] : [],
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message || '26AS/AIS import failed', code: 'parse_failed' });
  }
});

app.post('/api/smart-checks/tds-post', (req, res) => {
  const { company_id, fy, source, credits } = req.body as {
    company_id: number;
    fy?: string;
    source?: string;
    credits: TdsCredit[];
  };
  const companyId = Number(company_id);
  if (!db.prepare('SELECT id FROM companies WHERE id = ?').get(companyId) || !Array.isArray(credits)) {
    res.status(400).json({ error: 'company_id and reviewed credits are required', code: 'bad_request' });
    return;
  }
  let saved = 0;
  let skipped = 0;
  const insert = db.prepare(
    `INSERT OR IGNORE INTO tds_credits (company_id, fy, deductor_name, deductor_tan, section, credit_date, amount_paid, tds_amount, source, dedupe_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const c of credits) {
    if (!c.selected) continue;
    const r = insert.run(
      companyId,
      String(fy || ''),
      c.deductor_name,
      c.deductor_tan,
      c.section,
      c.credit_date,
      c.amount_paid,
      c.tds_amount,
      source === 'ais' ? 'ais' : '26as',
      tdsDedupeKey(c),
    );
    if (Number(r.changes) > 0) saved++;
    else skipped++;
  }
  logAudit(companyId, 'TDS_IMPORT', 'tds_credit', null, `Saved ${saved} TDS credit(s) from ${source || '26as'} (${skipped} duplicate(s) skipped)`);
  res.json({ saved, skipped });
});

app.get('/api/smart-checks/tds-match', (req, res) => {
  const companyId = Number(req.query.companyId);
  const fy = String(req.query.fy || '');
  if (!db.prepare('SELECT id FROM companies WHERE id = ?').get(companyId)) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }
  const creditRows = db
    .prepare(`SELECT * FROM tds_credits WHERE company_id = ? ${fy ? 'AND fy = ?' : ''} ORDER BY credit_date ASC, id ASC`)
    .all(companyId, ...[fy].filter(Boolean)) as Array<Record<string, unknown>>;
  const credits = creditRows.map((r) => ({
    id: Number(r.id),
    row_no: Number(r.id),
    deductor_name: String(r.deductor_name),
    deductor_tan: String(r.deductor_tan),
    section: String(r.section),
    credit_date: String(r.credit_date),
    amount_paid: Number(r.amount_paid),
    tds_amount: Number(r.tds_amount),
    warnings: [] as string[],
    duplicate: null,
    selected: true,
  }));
  const sales = db
    .prepare(
      `SELECT i.invoice_no, i.invoice_date, i.subtotal, i.grand_total, p.name AS party_name
       FROM invoices i JOIN parties p ON p.id = i.party_id
       WHERE i.company_id = ? AND i.doc_type = 'sale' AND i.status != 'cancelled' AND i.status != 'draft'`,
    )
    .all(companyId) as Array<{ invoice_no: string; invoice_date: string; subtotal: number; grand_total: number; party_name: string }>;
  const incomes = db
    .prepare('SELECT income_date, category, amount FROM other_incomes WHERE company_id = ?')
    .all(companyId) as Array<{ income_date: string; category: string; amount: number }>;
  const books = [
    ...sales.map((s) => ({ ref: s.invoice_no, date: s.invoice_date, party_name: s.party_name, taxable: s.subtotal, total: s.grand_total })),
    ...incomes.map((i) => ({ ref: `Income: ${i.category}`, date: i.income_date, party_name: i.category, taxable: i.amount, total: i.amount })),
  ];
  res.json({ company_id: companyId, fy, ...matchTdsCredits(credits, books) });
});

function bankRowsForCompany(companyId: number): BankRowLite[] {
  const sessions = db
    .prepare('SELECT payload_json FROM bank_import_sessions WHERE company_id = ?')
    .all(companyId) as Array<{ payload_json: string }>;
  const rows: BankRowLite[] = [];
  for (const s of sessions) {
    try {
      const payload = JSON.parse(s.payload_json) as {
        rows?: Array<{ date: string; narration: string; debit: number; credit: number; cheque_no?: string }>;
      };
      for (const r of payload.rows ?? []) {
        rows.push({ date: r.date, narration: r.narration, debit: r.debit, credit: r.credit, cheque_no: r.cheque_no });
      }
    } catch {
      // ignore unreadable session payload
    }
  }
  return rows;
}

app.get('/api/smart-checks', (req, res) => {
  const companyId = Number(req.query.companyId);
  const period = String(req.query.period || new Date().toISOString().slice(0, 7));
  const today = String(req.query.today || new Date().toISOString().slice(0, 10));
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as unknown as Company | undefined;
  if (!company) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }
  const payments = db
    .prepare(
      `SELECT pay.payment_no, pay.payment_type, pay.payment_date, pay.mode, pay.amount, p.name AS party_name
       FROM payments pay JOIN parties p ON p.id = pay.party_id WHERE pay.company_id = ?`,
    )
    .all(companyId) as Array<{ payment_no: string; payment_type: string; payment_date: string; mode: string; amount: number; party_name: string }>;
  const expenses = db
    .prepare('SELECT expense_date, category, vendor_name, amount, payment_mode FROM expenses WHERE company_id = ?')
    .all(companyId) as Array<{ expense_date: string; category: string; vendor_name: string; amount: number; payment_mode: string }>;
  const bankRows = bankRowsForCompany(companyId);
  const cash = cashWarnings(payments, expenses);
  const bounces = chequeBounces(bankRows);
  const withdrawals = cashWithdrawalWarnings(bankRows);

  const periodStart = `${period}-01`;
  const periodEnd = `${period}-31`;
  const bankSession = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM bank_import_sessions
       WHERE company_id = ? AND period_from != '' AND period_from <= ? AND period_to >= ?`,
    )
    .get(companyId, periodEnd, periodStart) as { cnt: number };
  const comp = db
    .prepare('SELECT recon2b_status FROM client_compliance WHERE company_id = ? AND period = ?')
    .get(companyId, period) as { recon2b_status: string } | undefined;
  const negativeStock = db
    .prepare('SELECT name, stock_qty FROM items WHERE company_id = ? AND stock_qty < 0 ORDER BY stock_qty ASC')
    .all(companyId) as Array<{ name: string; stock_qty: number }>;
  const drafts = db
    .prepare("SELECT COUNT(*) AS cnt FROM invoices WHERE company_id = ? AND status = 'draft' AND invoice_date LIKE ?")
    .get(companyId, `${period}%`) as { cnt: number };
  const receivables = db
    .prepare(
      `SELECT p.name AS party_name,
              COALESCE((SELECT SUM(grand_total) FROM invoices i WHERE i.party_id = p.id AND i.doc_type = 'sale' AND i.status NOT IN ('cancelled','draft')), 0)
              - COALESCE((SELECT SUM(amount) FROM payments pay WHERE pay.party_id = p.id AND pay.payment_type = 'in'), 0)
              + p.opening_balance AS balance
       FROM parties p WHERE p.company_id = ? ORDER BY balance DESC LIMIT 10`,
    )
    .all(companyId) as Array<{ party_name: string; balance: number }>;
  const overdueNotices = db
    .prepare("SELECT COUNT(*) AS cnt FROM notices WHERE company_id = ? AND status IN ('open','hearing') AND due_date != '' AND due_date < ?")
    .get(companyId, today) as { cnt: number };

  const monthEnd = monthEndChecklist({
    period,
    bankStatementImported: bankSession.cnt > 0,
    recon2bStatus: comp?.recon2b_status || 'pending',
    docsPending: checklistWithStatus(company, period)
      .filter((d) => d.status === 'pending')
      .map((d) => d.label),
    negativeStock,
    draftInvoices: drafts.cnt,
    topReceivables: receivables.filter((r) => r.balance > 0.5),
    overdueNotices: overdueNotices.cnt,
    cashWarningCount: cash.length + withdrawals.length,
    chequeBounceCount: bounces.length,
  });

  res.json({
    company_id: companyId,
    period,
    cash_warnings: cash,
    cheque_bounces: bounces,
    withdrawal_warnings: withdrawals,
    month_end: monthEnd,
    note: 'Warnings are flags for review, not legal advice. Confirm with your CA before acting.',
  });
});

// Smart GST & Tax Assistant
app.post('/api/ca/tax-assistant', (req, res) => {
  const { company_id, period, question } = req.body as { company_id: number; period?: string; question: string };
  const retPeriod = period || '2026-12';
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(company_id) as unknown as Company | undefined;
  if (!company) {
    res.status(404).json({ error: 'Company not found' });
    return;
  }
  const invoices = db
    .prepare('SELECT * FROM invoices WHERE company_id = ? AND invoice_date LIKE ?')
    .all(company_id, `${retPeriod}%`) as unknown as Array<Invoice & { party?: Party; items: InvoiceItem[] }>;
  const getParty = db.prepare('SELECT * FROM parties WHERE id = ?');
  const getLines = db.prepare('SELECT * FROM invoice_items WHERE invoice_id = ?');
  for (const inv of invoices) {
    inv.party = getParty.get(inv.party_id) as unknown as Party;
    inv.items = getLines.all(inv.id) as unknown as InvoiceItem[];
  }
  const scrutiny = runGstScrutiny(company, invoices);
  const summary = buildGstReturnSummary(retPeriod, company, invoices);
  // Actual outstanding (grand_total - payments in), drafts/cancelled excluded.
  const receivables = round2(
    invoices
      .filter((i) => i.doc_type === 'sale' && i.status !== 'draft' && i.status !== 'cancelled')
      .reduce((s, i) => s + invoiceOutstanding(i), 0),
  );

  const answer = answerTaxQuestion(String(question || ''), company, scrutiny, summary.gstr3b.total_net_payable, receivables);
  res.json({ answer, health_score: scrutiny.score });
});

// Fixed Assets Register (FA)
app.get('/api/fixed-assets', (req, res) => {
  res.json(db.prepare('SELECT * FROM fixed_assets WHERE company_id = ? ORDER BY id DESC').all(Number(req.query.companyId)));
});

app.post('/api/fixed-assets', (req, res) => {
  const { company_id, asset_name, category, purchase_date, purchase_cost, depreciation_pct, notes } = req.body;
  const date = purchase_date || new Date().toISOString().slice(0, 10);
  const lockErr = assertBooksUnlocked(Number(company_id), date);
  if (lockErr) {
    res.status(403).json({ error: lockErr });
    return;
  }
  const r = db
    .prepare('INSERT INTO fixed_assets (company_id, asset_name, category, purchase_date, purchase_cost, depreciation_pct, notes) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(company_id, asset_name, category || 'Machinery', date, Number(purchase_cost || 0), Number(depreciation_pct ?? 15), notes || '');
  logAudit(Number(company_id), 'CREATE', 'fixed_asset', Number(r.lastInsertRowid), `Added fixed asset ${asset_name} (₹${purchase_cost})`);
  res.status(201).json(db.prepare('SELECT * FROM fixed_assets WHERE id = ?').get(r.lastInsertRowid));
});

app.delete('/api/fixed-assets/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM fixed_assets WHERE id = ?').get(Number(req.params.id)) as { company_id: number; asset_name: string; purchase_date: string } | undefined;
  if (!row) { res.status(404).json({ error: 'Fixed asset not found' }); return; }
  const lockErr = assertBooksUnlocked(row.company_id, row.purchase_date);
  if (lockErr) { res.status(403).json({ error: lockErr }); return; }
  db.prepare('DELETE FROM fixed_assets WHERE id = ?').run(Number(req.params.id));
  logAudit(row.company_id, 'DELETE', 'fixed_asset', Number(req.params.id), `Deleted fixed asset ${row.asset_name}`);
  res.json({ ok: true });
});

// Other Income
app.get('/api/other-incomes', (req, res) => {
  res.json(db.prepare('SELECT * FROM other_incomes WHERE company_id = ? ORDER BY id DESC').all(Number(req.query.companyId)));
});

app.post('/api/other-incomes', (req, res) => {
  const { company_id, income_date, category, amount, payment_mode, notes } = req.body;
  const date = income_date || new Date().toISOString().slice(0, 10);
  const lockErr = assertBooksUnlocked(Number(company_id), date);
  if (lockErr) {
    res.status(403).json({ error: lockErr });
    return;
  }
  const r = db
    .prepare('INSERT INTO other_incomes (company_id, income_date, category, amount, payment_mode, notes) VALUES (?, ?, ?, ?, ?, ?)')
    .run(company_id, date, category || 'Interest Received', Number(amount || 0), payment_mode || 'bank', notes || '');
  logAudit(Number(company_id), 'CREATE', 'other_income', Number(r.lastInsertRowid), `Recorded other income ${category || 'Misc'} (₹${amount})`);
  res.status(201).json(db.prepare('SELECT * FROM other_incomes WHERE id = ?').get(r.lastInsertRowid));
});

app.delete('/api/other-incomes/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM other_incomes WHERE id = ?').get(Number(req.params.id)) as { company_id: number; category: string; amount: number; income_date: string } | undefined;
  if (!row) { res.status(404).json({ error: 'Other income not found' }); return; }
  const lockErr = assertBooksUnlocked(row.company_id, row.income_date);
  if (lockErr) { res.status(403).json({ error: lockErr }); return; }
  db.prepare('DELETE FROM other_incomes WHERE id = ?').run(Number(req.params.id));
  logAudit(row.company_id, 'DELETE', 'other_income', Number(req.params.id), `Deleted other income ${row.category} (₹${row.amount})`);
  res.json({ ok: true });
});

// Cash-in-Hand Adjustments
app.get('/api/cash-adjustments', (req, res) => {
  res.json(db.prepare('SELECT * FROM cash_adjustments WHERE company_id = ? ORDER BY id DESC').all(Number(req.query.companyId)));
});

app.post('/api/cash-adjustments', (req, res) => {
  const { company_id, adj_date, adj_type, amount, notes } = req.body;
  const date = adj_date || new Date().toISOString().slice(0, 10);
  const lockErr = assertBooksUnlocked(Number(company_id), date);
  if (lockErr) {
    res.status(403).json({ error: lockErr });
    return;
  }
  const r = db
    .prepare('INSERT INTO cash_adjustments (company_id, adj_date, adj_type, amount, notes) VALUES (?, ?, ?, ?, ?)')
    .run(company_id, date, adj_type === 'reduce' ? 'reduce' : 'add', Number(amount || 0), notes || '');
  logAudit(Number(company_id), 'CASH_ADJ', 'cash_adjustment', Number(r.lastInsertRowid), `Cash ${adj_type === 'reduce' ? 'Reduced' : 'Added'} ₹${amount}`);
  res.status(201).json(db.prepare('SELECT * FROM cash_adjustments WHERE id = ?').get(r.lastInsertRowid));
});

// TaxOne Smart Ledger Mapping Rules
app.get('/api/ledger-rules', (req, res) => {
  res.json(db.prepare('SELECT * FROM ledger_rules WHERE company_id = ? ORDER BY id DESC').all(Number(req.query.companyId)));
});

app.post('/api/ledger-rules', (req, res) => {
  const { company_id, keyword, target_category, target_type } = req.body;
  if (!company_id || !keyword || !target_category) {
    res.status(400).json({ error: 'company_id, keyword, and target_category required' });
    return;
  }
  const r = db
    .prepare('INSERT INTO ledger_rules (company_id, keyword, target_category, target_type) VALUES (?, ?, ?, ?)')
    .run(company_id, String(keyword).trim(), String(target_category).trim(), target_type || 'expense');
  res.status(201).json(db.prepare('SELECT * FROM ledger_rules WHERE id = ?').get(r.lastInsertRowid));
});

app.delete('/api/ledger-rules/:id', (req, res) => {
  db.prepare('DELETE FROM ledger_rules WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// Service & AMC Reminders
app.get('/api/service-reminders', (req, res) => {
  const rows = db
    .prepare(
      `SELECT sr.*, p.name as party_name, p.phone as party_phone
       FROM service_reminders sr
       JOIN parties p ON p.id = sr.party_id
       WHERE sr.company_id = ?
       ORDER BY sr.due_date ASC`,
    )
    .all(Number(req.query.companyId));
  res.json(rows);
});

app.post('/api/service-reminders', (req, res) => {
  const { company_id, party_id, item_name, due_date, notes } = req.body;
  const r = db
    .prepare('INSERT INTO service_reminders (company_id, party_id, item_name, due_date, notes) VALUES (?, ?, ?, ?, ?)')
    .run(company_id, party_id, item_name, due_date || new Date().toISOString().slice(0, 10), notes || '');
  res.status(201).json(db.prepare('SELECT * FROM service_reminders WHERE id = ?').get(r.lastInsertRowid));
});

app.patch('/api/service-reminders/:id/status', (req, res) => {
  db.prepare('UPDATE service_reminders SET status = ? WHERE id = ?').run(String(req.body.status || 'completed'), Number(req.params.id));
  res.json({ ok: true });
});

app.delete('/api/service-reminders/:id', (req, res) => {
  db.prepare('DELETE FROM service_reminders WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// Customer Loyalty Points
app.get('/api/loyalty', (req, res) => {
  const companyId = Number(req.query.companyId);
  const summary = db
    .prepare(
      `SELECT p.id as party_id, p.name as party_name, COALESCE(SUM(l.points_delta), 0) as points_balance
       FROM parties p
       LEFT JOIN loyalty_txns l ON l.party_id = p.id AND l.company_id = p.company_id
       WHERE p.company_id = ?
       GROUP BY p.id, p.name
       HAVING points_balance != 0 OR p.type IN ('customer', 'both')
       ORDER BY points_balance DESC`,
    )
    .all(companyId);
  const txns = db
    .prepare(
      `SELECT l.*, p.name as party_name
       FROM loyalty_txns l
       JOIN parties p ON p.id = l.party_id
       WHERE l.company_id = ?
       ORDER BY l.id DESC LIMIT 100`,
    )
    .all(companyId);
  res.json({ summary, txns });
});

app.post('/api/loyalty', (req, res) => {
  const { company_id, party_id, invoice_id, points_delta, reason } = req.body;
  const r = db
    .prepare('INSERT INTO loyalty_txns (company_id, party_id, invoice_id, points_delta, reason) VALUES (?, ?, ?, ?, ?)')
    .run(company_id, party_id, invoice_id ?? null, Number(points_delta || 0), reason || 'Manual Adjustment');
  res.status(201).json(db.prepare('SELECT * FROM loyalty_txns WHERE id = ?').get(r.lastInsertRowid));
});

// Bulk Item Price / GST / Min-Stock Update
app.post('/api/items/bulk-update', (req, res) => {
  const { company_id, updates } = req.body as {
    company_id: number;
    updates: Array<{ id: number; sale_price: number; purchase_price: number; gst_rate: number; min_stock: number }>;
  };
  if (!company_id || !Array.isArray(updates)) {
    res.status(400).json({ error: 'company_id and updates[] required' });
    return;
  }
  const stmt = db.prepare(
    'UPDATE items SET sale_price = ?, purchase_price = ?, gst_rate = ?, min_stock = ? WHERE id = ? AND company_id = ?',
  );
  let updated = 0;
  db.exec('BEGIN');
  try {
    for (const u of updates) {
      const r = stmt.run(Number(u.sale_price || 0), Number(u.purchase_price || 0), Number(u.gst_rate || 0), Number(u.min_stock || 0), Number(u.id), Number(company_id));
      updated += Number(r.changes);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  logAudit(Number(company_id), 'BULK_UPDATE', 'item', null, `Bulk updated ${updated} items`);
  res.json({ updated });
});

// Recurring Invoices
app.get('/api/recurring', (req, res) => {
  const companyId = Number(req.query.companyId);
  const rows = db
    .prepare(
      `SELECT r.*, p.name as party_name, i.name as item_name, i.sale_price as item_rate
       FROM recurring_invoices r
       JOIN parties p ON p.id = r.party_id
       JOIN items i ON i.id = r.item_id
       WHERE r.company_id = ?
       ORDER BY r.next_run_date ASC, r.id DESC`,
    )
    .all(companyId);
  res.json(rows);
});

app.post('/api/recurring', (req, res) => {
  const { company_id, title, party_id, item_id, qty, frequency, next_run_date } = req.body;
  if (!company_id || !party_id || !item_id) {
    res.status(400).json({ error: 'company_id, party_id, and item_id required' });
    return;
  }
  const r = db
    .prepare(
      'INSERT INTO recurring_invoices (company_id, title, party_id, item_id, qty, frequency, next_run_date) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      company_id,
      String(title || 'Recurring Sale').trim(),
      party_id,
      item_id,
      Number(qty || 1),
      frequency || 'monthly',
      next_run_date || new Date().toISOString().slice(0, 10),
    );
  res.status(201).json(db.prepare('SELECT * FROM recurring_invoices WHERE id = ?').get(r.lastInsertRowid));
});

app.delete('/api/recurring/:id', (req, res) => {
  db.prepare('DELETE FROM recurring_invoices WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

app.post('/api/recurring/:id/generate', (req, res) => {
  const recId = Number(req.params.id);
  const rec = db.prepare('SELECT * FROM recurring_invoices WHERE id = ?').get(recId) as Record<string, unknown> | undefined;
  if (!rec) {
    res.status(404).json({ error: 'Recurring schedule not found' });
    return;
  }
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(Number(rec.company_id)) as unknown as Company;
  const party = db.prepare('SELECT * FROM parties WHERE id = ?').get(Number(rec.party_id)) as unknown as Party;
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(Number(rec.item_id)) as Record<string, unknown>;
  const today = new Date().toISOString().slice(0, 10);
  const lockErr = assertBooksUnlocked(company.id, today);
  if (lockErr) {
    res.status(403).json({ error: lockErr });
    return;
  }
  const lineInputs: InvoiceItemInput[] = [
    {
      item_id: Number(item.id),
      item_name: String(item.name),
      hsn_sac: String(item.hsn_sac || '9983'),
      qty: Number(rec.qty || 1),
      rate: Number(item.sale_price || 0),
      discount_pct: 0,
      gst_rate: Number(item.gst_rate || 18),
      cess_rate: 0,
    },
  ];
  const stockErr = negativeStockError(company, lineInputs);
  if (stockErr) {
    res.status(400).json({ error: stockErr });
    return;
  }
  const calc = computeInvoiceTax(company.state_code, party.state_code || company.state_code, getCompanyRegistrationType(company), 'sale', lineInputs, {
    cessEnabled: company.cess_enabled !== 0 && company.cess_enabled !== false,
  });
  const invNo = `REC-${recId}-${Date.now().toString().slice(-5)}`;
  const invRes = db
    .prepare(
      `INSERT INTO invoices (company_id, invoice_no, doc_type, invoice_date, party_id, place_of_supply, is_interstate, subtotal, cgst_total, sgst_total, igst_total, cess_total, round_off, grand_total, status, notes)
       VALUES (?, ?, 'sale', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?)`,
    )
    .run(
      company.id,
      invNo,
      today,
      party.id,
      party.state_code || company.state_code,
      calc.is_interstate ? 1 : 0,
      calc.subtotal,
      calc.cgst_total,
      calc.sgst_total,
      calc.igst_total,
      calc.cess_total,
      calc.round_off,
      calc.grand_total,
      `Auto-generated from ${String(rec.title)}`,
    );
  const invId = Number(invRes.lastInsertRowid);
  const ln = calc.lines[0];
  db.prepare(
    `INSERT INTO invoice_items (invoice_id, item_id, item_name, hsn_sac, qty, rate, discount_pct, taxable_value, gst_rate, cgst, sgst, igst, line_total)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(invId, ln.item_id, ln.item_name, ln.hsn_sac, ln.qty, ln.rate, ln.discount_pct, ln.taxable_value, ln.gst_rate, ln.cgst, ln.sgst, ln.igst, ln.line_total);
  db.prepare('UPDATE items SET stock_qty = MAX(0, stock_qty - ?) WHERE id = ?').run(ln.qty, Number(item.id));

  // Advance next_run_date
  const baseDate = new Date(`${String(rec.next_run_date || today)}T00:00:00Z`);
  if (rec.frequency === 'weekly') baseDate.setUTCDate(baseDate.getUTCDate() + 7);
  else if (rec.frequency === 'quarterly') baseDate.setUTCMonth(baseDate.getUTCMonth() + 3);
  else baseDate.setUTCMonth(baseDate.getUTCMonth() + 1);
  const nextRun = baseDate.toISOString().slice(0, 10);
  db.prepare('UPDATE recurring_invoices SET last_run_date = ?, next_run_date = ? WHERE id = ?').run(today, nextRun, recId);
  logAudit(company.id, 'CREATE', 'invoice', invId, `Generated recurring invoice ${invNo}`);

  res.status(201).json({
    invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(invId),
    next_run_date: nextRun,
  });
});

app.post('/api/invoices/:id/cancel', (req, res) => {
  const id = Number(req.params.id);
  const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(id) as unknown as Invoice | undefined;
  if (!inv || inv.status === 'cancelled') {
    res.status(400).json({ error: 'Invoice not found or already cancelled' });
    return;
  }
  if (inv.irn) {
    res.status(409).json({
      error: 'Invoice is locked after IRN is saved and cannot be cancelled. Cancel the IRN on the IRP portal within 24 hours, or issue a Credit Note instead.',
    });
    return;
  }
  const lockErr = assertBooksUnlocked(inv.company_id, inv.invoice_date);
  if (lockErr) {
    res.status(403).json({ error: lockErr });
    return;
  }
  if (settledAgainstInvoice(id, inv.doc_type) > 0.01) {
    res.status(409).json({ error: 'Invoice has payments recorded — reverse the payment first, then cancel. Or issue a Credit Note.' });
    return;
  }
  db.prepare("UPDATE invoices SET status = 'cancelled' WHERE id = ?").run(id);
  const lines = db.prepare('SELECT item_id, qty FROM invoice_items WHERE invoice_id = ?').all(id) as Array<{ item_id: number | null; qty: number }>;
  const revFactor = -stockSign(inv.doc_type, partyTypeOf(inv.party_id));
  const upd = db.prepare('UPDATE items SET stock_qty = MAX(0, stock_qty + ?) WHERE id = ?');
  for (const ln of lines) {
    if (ln.item_id) upd.run(revFactor * ln.qty, ln.item_id);
  }
  logAudit(inv.company_id, 'CANCEL', 'invoice', id, `Cancelled invoice ${inv.invoice_no}`);
  res.json({ ok: true });
});

// Journal vouchers (salary accrual, depreciation, adjustments) + contra
app.get('/api/journal-entries', (req, res) => {
  const rows = db.prepare('SELECT * FROM journal_entries WHERE company_id = ? ORDER BY journal_date DESC, id DESC')
    .all(Number(req.query.companyId)) as Array<Record<string, unknown>>;
  for (const r of rows) { try { r.lines = JSON.parse(String(r.lines_json)); } catch { r.lines = []; } }
  res.json(rows);
});
app.post('/api/journal-entries', (req, res) => {
  const { company_id, journal_date, date, narration, lines } = req.body as {
    company_id: number; journal_date?: string; date?: string; narration?: string;
    lines: Array<{ account: string; debit?: number; credit?: number }>;
  };
  const jDate = journal_date || date || new Date().toISOString().slice(0, 10);
  if (!company_id || !Array.isArray(lines) || lines.length < 2) {
    res.status(400).json({ error: 'company_id and at least two journal lines are required' });
    return;
  }
  if (!isValidDateStr(jDate)) { res.status(400).json({ error: `Invalid journal date "${jDate}"` }); return; }
  const lockErr = assertBooksUnlocked(Number(company_id), jDate);
  if (lockErr) { res.status(403).json({ error: lockErr }); return; }
  const clean = lines.map((l) => ({
    account: String(l.account || '').trim(),
    debit: round2(Number(l.debit || 0)),
    credit: round2(Number(l.credit || 0)),
  }));
  if (clean.some((l) => !l.account || l.debit < 0 || l.credit < 0 || (l.debit > 0 && l.credit > 0))) {
    res.status(400).json({ error: 'Each journal line needs an account and either a debit or a credit' });
    return;
  }
  const totalDr = round2(clean.reduce((s, l) => s + l.debit, 0));
  const totalCr = round2(clean.reduce((s, l) => s + l.credit, 0));
  if (totalDr <= 0 || Math.abs(totalDr - totalCr) > 0.01) {
    res.status(400).json({ error: `Unbalanced journal: debit ₹${totalDr} != credit ₹${totalCr}` });
    return;
  }
  const r = db.prepare('INSERT INTO journal_entries (company_id, journal_date, narration, lines_json, total) VALUES (?, ?, ?, ?, ?)')
    .run(company_id, jDate, narration || '', JSON.stringify(clean), totalDr);
  const id = Number(r.lastInsertRowid);
  logAudit(Number(company_id), 'CREATE', 'journal_entry', id, `Journal ₹${totalDr}: ${narration || clean.map((l) => l.account).join(' / ')}`);
  res.status(201).json({ id, company_id, journal_date: jDate, narration: narration || '', lines: clean, total: totalDr });
});
app.get('/api/contra-entries', (req, res) => {
  res.json(db.prepare('SELECT * FROM contra_entries WHERE company_id = ? ORDER BY contra_date DESC, id DESC').all(Number(req.query.companyId)));
});
app.post('/api/contra-entries', (req, res) => {
  const { company_id, contra_date, date, from_account, to_account, amount, bank_account_id, notes } = req.body;
  const cDate = contra_date || date || new Date().toISOString().slice(0, 10);
  const amt = round2(Number(amount));
  if (!company_id || !(amt > 0) || !['cash', 'bank'].includes(from_account) || !['cash', 'bank'].includes(to_account) || from_account === to_account) {
    res.status(400).json({ error: 'company_id, positive amount and cash<->bank direction are required' });
    return;
  }
  if (!isValidDateStr(cDate)) { res.status(400).json({ error: `Invalid contra date "${cDate}"` }); return; }
  const lockErr = assertBooksUnlocked(Number(company_id), cDate);
  if (lockErr) { res.status(403).json({ error: lockErr }); return; }
  const r = db.prepare('INSERT INTO contra_entries (company_id, contra_date, from_account, to_account, amount, bank_account_id, notes) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(company_id, cDate, from_account, to_account, amt, bank_account_id ?? null, notes || '');
  const id = Number(r.lastInsertRowid);
  logAudit(Number(company_id), 'CREATE', 'contra_entry', id, `Contra ${from_account} -> ${to_account} ₹${amt}`);
  res.status(201).json(db.prepare('SELECT * FROM contra_entries WHERE id = ?').get(id));
});

export function startServer(port = 4000, host = '127.0.0.1') {
  // Desktop app: serve the built UI from the same origin as the API so the
  // packaged app needs no separate web server (and no npm) on the user PC.
  const staticDir = process.env.VYPARCRAFT_STATIC_DIR;
  if (staticDir) {
    app.use(express.static(staticDir));
    app.get(/^(?!\/api\/).*/, (_req, res) => {
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  }
  return app.listen(port, host, () => {
    console.log(`VyparCraft API running on http://${host}:${port}`);
  });
}

const isDirectRun =
  process.env.VYPARCRAFT_DESKTOP === '1' ||
  (process.argv[1] &&
    (import.meta.url === pathToFileURL(process.argv[1]).href ||
      /server[/\\]index\.(ts|cjs|js|mjs)$/.test(process.argv[1]) ||
      /dist-server[/\\]index\.cjs$/.test(process.argv[1])));
if (isDirectRun) {
  startServer(Number(process.env.VYPARCRAFT_PORT || 4000));
}
