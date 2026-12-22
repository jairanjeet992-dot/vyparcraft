import express from 'express';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { db, logAudit, seedIfEmpty } from './db.ts';
import {
  INDIAN_STATES,
  buildEInvoiceJson,
  buildGstReturnSummary,
  canGenerateEInvoice,
  computeInvoiceTax,
  getCompanyRegistrationType,
  isEinvoiceEnabled,
  isEwayEnabled,
} from './gstEngine.ts';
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
import { makeDoc, reconcile, type ReconDoc, type ReconMode, type ReconResult } from './gstRecon.ts';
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
import type { BankStatementEntry, Company, Invoice, InvoiceItem, InvoiceItemInput, Party } from '../src/types.ts';

seedIfEmpty();

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '10mb' }));

function assertBooksUnlocked(companyId: number, txDate: string): string | null {
  const company = db.prepare('SELECT books_locked_until FROM companies WHERE id = ?').get(companyId) as { books_locked_until?: string } | undefined;
  if (!company) return 'Company not found';
  if (company.books_locked_until && txDate <= company.books_locked_until) {
    return `Books are locked until ${company.books_locked_until}`;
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
    audit_logging_enabled: toBoolInt(body.audit_logging_enabled, existing?.audit_logging_enabled, 1),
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
  logAudit(id, 'UPDATE', 'company', id, `Updated company settings for ${nextName}`);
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
  const used = db.prepare('SELECT COUNT(*) as cnt FROM invoices WHERE party_id = ?').get(id) as { cnt: number };
  if (used.cnt > 0) {
    res.status(409).json({ error: 'Cannot delete party with existing invoices' });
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
      `INSERT INTO items (company_id, name, sku, hsn_sac, unit, sale_price, purchase_price, gst_rate, cess_rate, stock_qty, min_stock)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
  const party = db.prepare('SELECT id FROM parties WHERE id = ? AND company_id = ?').get(party_id, company_id);
  if (!party) {
    res.status(400).json({ error: 'Party does not belong to this company' });
    return;
  }
  const dup = db.prepare('SELECT id FROM invoices WHERE company_id = ? AND invoice_no = ?').get(company_id, invoice_no);
  if (dup) {
    res.status(409).json({ error: `Invoice number ${invoice_no} already exists` });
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

  // Backend negative stock enforcement when stop_negative_stock is ON (default ON)
  if ((status || 'posted') !== 'draft' && (doc_type === 'sale' || doc_type === 'debit_note') && company.stop_negative_stock !== 0) {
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
      if (dbItem && dbItem.stock_qty - info.reqQty < 0) {
        res.status(400).json({
          error: `Insufficient stock for "${dbItem.name}". Available: ${dbItem.stock_qty}, Requested: ${info.reqQty}.`,
        });
        return;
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
    { cessEnabled: company.cess_enabled !== 0 && company.cess_enabled !== false },
  );

  const addCharges = Math.max(0, Number(req.body.additional_charges || 0));
  const rawTotal = calc.subtotal + calc.cgst_total + calc.sgst_total + calc.igst_total + calc.cess_total + addCharges;
  const doRound = round_off_enabled !== false;
  const finalGrandTotal = doRound ? Math.round(rawTotal) : Math.round(rawTotal * 100) / 100;
  const finalRoundOff = Math.round((finalGrandTotal - rawTotal) * 100) / 100;

  const invRes = db
    .prepare(
      `INSERT INTO invoices (company_id, invoice_no, doc_type, invoice_date, party_id, place_of_supply, is_interstate, subtotal, cgst_total, sgst_total, igst_total, cess_total, round_off, additional_charges, grand_total, status, eway_bill_no, orig_invoice_no, orig_invoice_date, meta_json, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      company_id,
      invoice_no,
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
      eway_bill_no || null,
      orig_invoice_no || '',
      orig_invoice_date || '',
      meta_json || '{}',
      notes || '',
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
      const delta = doc_type === 'sale' || doc_type === 'debit_note' ? -line.qty : line.qty;
      updateStock.run(delta, line.item_id);
    }
  }

  logAudit(company_id, 'CREATE', 'invoice', invId, `Created ${doc_type} ${invoice_no} for ₹${calc.grand_total}`);
  const created = db
    .prepare(
      `SELECT i.*, p.name as party_name, p.gstin as party_gstin
       FROM invoices i JOIN parties p ON p.id = i.party_id WHERE i.id = ?`,
    )
    .get(invId) as unknown as Invoice;
  created.items = db.prepare('SELECT * FROM invoice_items WHERE invoice_id = ?').all(invId) as unknown as InvoiceItem[];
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

  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(inv.company_id) as unknown as Company | undefined;
  const wasActive = inv.status !== 'draft' && inv.status !== 'cancelled';
  const willBeActive = status !== 'draft' && status !== 'cancelled';
  if (wasActive !== willBeActive) {
    const lines = db.prepare('SELECT item_id, item_name, qty FROM invoice_items WHERE invoice_id = ?').all(id) as Array<{ item_id: number | null; item_name: string; qty: number }>;
    const sign = inv.doc_type === 'sale' || inv.doc_type === 'debit_note' ? -1 : 1;
    const multiplier = willBeActive ? sign : -sign;
    if (multiplier < 0 && company && company.stop_negative_stock !== 0) {
      for (const l of lines) {
        if (!l.item_id) continue;
        const dbItem = db.prepare('SELECT name, stock_qty FROM items WHERE id = ? AND company_id = ?').get(l.item_id, inv.company_id) as { name: string; stock_qty: number } | undefined;
        if (dbItem && dbItem.stock_qty + multiplier * l.qty < 0) {
          res.status(400).json({ error: `Insufficient stock for "${dbItem.name}". Available: ${dbItem.stock_qty}, Requested: ${l.qty}.` });
          return;
        }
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
  const eligibility = canGenerateEInvoice(company, inv, party);
  if (!eligibility.ok) {
    res.status(eligibility.status).json({ error: eligibility.error });
    return;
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
  if (!cleanIrn || cleanIrn.length < 10) {
    res.status(400).json({ error: 'Please enter a valid IRN from the IRP portal.' });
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
  const cleanEwb = String(eway_bill_no || '').trim();
  const cleanValid = String(eway_valid_until || '').trim();
  if (!cleanEwb || cleanEwb.length < 6) {
    res.status(400).json({ error: 'Please enter a valid E-Way Bill number from the portal.' });
    return;
  }
  db.prepare('UPDATE invoices SET eway_bill_no = ?, eway_valid_until = ? WHERE id = ?').run(cleanEwb, cleanValid, id);
  logAudit(inv.company_id, 'EWAYBILL', 'invoice', id, `Saved manual E-Way Bill ${cleanEwb} for ${inv.invoice_no}`);
  res.json(db.prepare('SELECT * FROM invoices WHERE id = ?').get(id));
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
  const today = new Date().toISOString().slice(0, 10);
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
  const fySummary = buildGstReturnSummary(period, company, allFyInvoices);
  const gstr9 = {
    fy_label: company.fy_start ? `FY ${company.fy_start.slice(0, 4)}-${String(Number(company.fy_start.slice(0, 4)) + 1).slice(-2)}` : 'FY 2026-27',
    outward_taxable: fySummary.gstr3b.outward_taxable,
    outward_tax: Math.round((fySummary.gstr3b.outward_cgst + fySummary.gstr3b.outward_sgst + fySummary.gstr3b.outward_igst + fySummary.gstr3b.outward_cess) * 100) / 100,
    inward_itc: Math.round((fySummary.gstr3b.itc_cgst + fySummary.gstr3b.itc_sgst + fySummary.gstr3b.itc_igst + fySummary.gstr3b.itc_cess) * 100) / 100,
    net_payable: fySummary.gstr3b.total_net_payable,
    invoice_count: allFyInvoices.filter((i) => i.doc_type === 'sale').length,
    credit_note_count: allFyInvoices.filter((i) => i.doc_type === 'credit_note').length,
  };

  res.json({ ...buildGstReturnSummary(period, company, invoices), gstr9 });
});

// Audit Trails
app.get('/api/audit-trails', (req, res) => {
  const companyId = Number(req.query.companyId);
  const rows = db
    .prepare('SELECT * FROM audit_trails WHERE company_id = ? ORDER BY id DESC LIMIT 100')
    .all(companyId);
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
    .prepare("SELECT invoice_no, doc_type, invoice_date, grand_total, notes FROM invoices WHERE party_id = ? AND status != 'cancelled'")
    .all(partyId) as Array<{ invoice_no: string; doc_type: string; invoice_date: string; grand_total: number; notes: string }>;
  const pays = db
    .prepare('SELECT payment_no, payment_type, payment_date, amount, mode, notes FROM payments WHERE party_id = ?')
    .all(partyId) as Array<{ payment_no: string; payment_type: string; payment_date: string; amount: number; mode: string; notes: string }>;

  const events: Array<{ date: string; ref: string; type: 'opening' | 'invoice' | 'payment'; debit: number; credit: number; notes: string }> = [
    {
      date: party.created_at.slice(0, 10),
      ref: 'OPENING',
      type: 'opening',
      debit: party.opening_balance > 0 ? party.opening_balance : 0,
      credit: party.opening_balance < 0 ? Math.abs(party.opening_balance) : 0,
      notes: 'Opening Balance',
    },
  ];
  for (const inv of invs) {
    const isDebit = inv.doc_type === 'sale' || inv.doc_type === 'debit_note';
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
  events.sort((a, b) => a.date.localeCompare(b.date));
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
  if (!company_id || !party_id || !(Number(amount) > 0)) {
    res.status(400).json({ error: 'company_id, party_id, and positive amount are required' });
    return;
  }
  const pDate = payment_date || new Date().toISOString().slice(0, 10);
  const lockErr = assertBooksUnlocked(Number(company_id), pDate);
  if (lockErr) {
    res.status(403).json({ error: lockErr });
    return;
  }
  const resIns = db
    .prepare(
      `INSERT INTO payments (company_id, payment_no, payment_type, payment_date, party_id, invoice_id, mode, amount, reference_no, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      company_id,
      payment_no || `PAY-${Date.now().toString().slice(-5)}`,
      payment_type || 'in',
      payment_date || new Date().toISOString().slice(0, 10),
      party_id,
      invoice_id || null,
      mode || 'upi',
      Number(amount),
      reference_no || '',
      notes || '',
    );
  const id = Number(resIns.lastInsertRowid);
  if (invoice_id) {
    db.prepare("UPDATE invoices SET status = 'paid' WHERE id = ?").run(invoice_id);
  }
  logAudit(company_id, 'PAYMENT', 'payment', id, `Recorded Payment-${(payment_type || 'in').toUpperCase()} ₹${amount} via ${mode || 'upi'}`);
  res.status(201).json(db.prepare('SELECT * FROM payments WHERE id = ?').get(id));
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
  const exp = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id) as unknown as { company_id: number; category: string; amount: number } | undefined;
  if (!exp) {
    res.status(404).json({ error: 'Expense not found' });
    return;
  }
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
    doc_kind: 'estimate' | 'proforma';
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
  const today = new Date().toISOString().slice(0, 10);
  const lockErr = assertBooksUnlocked(company.id, today);
  if (lockErr) {
    res.status(403).json({ error: lockErr });
    return;
  }
  const items = db.prepare('SELECT * FROM estimate_items WHERE estimate_id = ?').all(estId) as unknown as InvoiceItemInput[];
  const targetDocType = String(est.doc_kind) === 'purchase_order' ? 'purchase' : 'sale';
  const calc = computeInvoiceTax(company.state_code, String(est.place_of_supply), company.tax_regime, targetDocType, items);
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
    if (l.item_id) updStock.run(l.qty, l.item_id);
  }
  db.prepare("UPDATE estimates SET status = 'converted', converted_invoice_id = ? WHERE id = ?").run(invId, estId);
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
  const invoices = db
    .prepare(
      `SELECT i.*, p.name as party_name FROM invoices i JOIN parties p ON p.id = i.party_id WHERE i.company_id = ? AND i.status != 'cancelled' AND i.status != 'draft'`,
    )
    .all(companyId) as unknown as Invoice[];
  const items = db.prepare('SELECT * FROM items WHERE company_id = ?').all(companyId) as unknown as Array<{
    id: number; name: string; sku: string; hsn_sac: string; stock_qty: number; min_stock: number; purchase_price: number; sale_price: number;
  }>;
  const itemPriceMap = new Map(items.map((it) => [it.id, it.purchase_price]));
  const payments = db
    .prepare(
      `SELECT pay.*, p.name as party_name FROM payments pay JOIN parties p ON p.id = pay.party_id WHERE pay.company_id = ?`,
    )
    .all(companyId) as unknown as Array<{ payment_no: string; payment_type: string; payment_date: string; party_name: string; amount: number }>;
  const expenses = db.prepare('SELECT * FROM expenses WHERE company_id = ?').all(companyId) as unknown as Array<{
    expense_date: string; category: string; vendor_name: string; amount: number; gst_amount: number;
  }>;
  const banks = db.prepare('SELECT current_balance FROM bank_accounts WHERE company_id = ?').all(companyId) as Array<{ current_balance: number }>;
  const loans = db.prepare('SELECT balance FROM loans WHERE company_id = ?').all(companyId) as Array<{ balance: number }>;

  const sales = invoices.filter((i) => i.doc_type === 'sale');
  const creditNotes = invoices.filter((i) => i.doc_type === 'credit_note');
  const purchases = invoices.filter((i) => i.doc_type === 'purchase');
  const debitNotes = invoices.filter((i) => i.doc_type === 'debit_note');
  const salesRev = Math.round((sales.reduce((s, i) => s + i.subtotal, 0) - creditNotes.reduce((s, i) => s + i.subtotal, 0)) * 100) / 100;
  const purchaseCost = Math.round((purchases.reduce((s, i) => s + i.subtotal, 0) - debitNotes.reduce((s, i) => s + i.subtotal, 0)) * 100) / 100;
  const opExp = expenses.reduce((s, e) => s + e.amount, 0);
  const grossProfit = Math.round((salesRev - purchaseCost) * 100) / 100;
  const netProfit = Math.round((grossProfit - opExp) * 100) / 100;

  const cashIn = payments.filter((p) => p.payment_type === 'in').reduce((s, p) => s + p.amount, 0);
  const cashOut = payments.filter((p) => p.payment_type === 'out').reduce((s, p) => s + p.amount, 0);
  const bankTotal = banks.reduce((s, b) => s + b.current_balance, 0);
  const cashAndBank = Math.round((bankTotal + cashIn - cashOut - opExp) * 100) / 100;
  const receivables = sales.filter((i) => i.status === 'posted').reduce((s, i) => s + i.grand_total, 0);
  const payables = purchases.filter((i) => i.status === 'posted').reduce((s, i) => s + i.grand_total, 0);
  const closingStock = Math.round(items.reduce((s, it) => s + it.stock_qty * it.purchase_price, 0) * 100) / 100;
  const outTax = sales.reduce((s, i) => s + i.cgst_total + i.sgst_total + i.igst_total, 0) - creditNotes.reduce((s, i) => s + i.cgst_total + i.sgst_total + i.igst_total, 0);
  const inTax = purchases.reduce((s, i) => s + i.cgst_total + i.sgst_total + i.igst_total, 0) - debitNotes.reduce((s, i) => s + i.cgst_total + i.sgst_total + i.igst_total, 0);
  const netGstPayable = Math.max(0, Math.round((outTax - inTax) * 100) / 100);
  const loanTotal = loans.reduce((s, l) => s + l.balance, 0);

  const dayBook = [
    ...invoices.map((i) => ({
      date: i.invoice_date,
      ref: i.invoice_no,
      kind: i.doc_type.toUpperCase(),
      party: i.party_name || '',
      debit: i.doc_type === 'sale' ? i.grand_total : 0,
      credit: i.doc_type === 'purchase' ? i.grand_total : 0,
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
      credit: e.amount,
    })),
  ].sort((a, b) => b.date.localeCompare(a.date));

  const nowMs = Date.now();
  const saleAging = sales
    .filter((s) => s.status === 'posted')
    .map((s) => {
      const daysOld = Math.max(0, Math.floor((nowMs - new Date(s.invoice_date).getTime()) / 86400000));
      const bucket = daysOld <= 30 ? '0-30 Days' : daysOld <= 60 ? '31-60 Days' : daysOld <= 90 ? '61-90 Days' : '90+ Days';
      return { invoice_no: s.invoice_no, party_name: s.party_name || '', invoice_date: s.invoice_date, days_old: daysOld, bucket, amount: s.grand_total };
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
       WHERE i.company_id = ? AND i.doc_type = 'sale' AND (ii.hsn_sac LIKE '3004%' OR ii.hsn_sac LIKE '30%')`,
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

  const rawTrialRows = [
    { account: 'Sales Account', debit: 0, credit: Math.max(0, salesRev) },
    { account: 'Purchase Account', debit: Math.max(0, purchaseCost), credit: 0 },
    { account: 'Indirect Expenses', debit: opExp, credit: 0 },
    { account: 'Sundry Debtors (Receivables)', debit: receivables, credit: 0 },
    { account: 'Sundry Creditors (Payables)', debit: 0, credit: payables },
    { account: 'Cash & Bank Balances', debit: Math.max(0, cashAndBank), credit: cashAndBank < 0 ? Math.abs(cashAndBank) : 0 },
    { account: 'Loan Accounts', debit: 0, credit: loanTotal },
    { account: 'GST Output / Net Payable', debit: 0, credit: netGstPayable },
  ];
  const tbDebits = rawTrialRows.reduce((s, r) => s + r.debit, 0);
  const tbCredits = rawTrialRows.reduce((s, r) => s + r.credit, 0);
  const tbDiff = Math.round((tbDebits - tbCredits) * 100) / 100;
  if (Math.abs(tbDiff) > 0.01) {
    rawTrialRows.push({
      account: 'Opening Capital / Retained Adjustment',
      debit: tbDiff < 0 ? Math.abs(tbDiff) : 0,
      credit: tbDiff > 0 ? tbDiff : 0,
    });
  }

  const assetsTotal = Math.round((cashAndBank + receivables + closingStock) * 100) / 100;
  const baseLiabilities = payables + netGstPayable + loanTotal + netProfit;
  const openingCapital = Math.round((assetsTotal - baseLiabilities) * 100) / 100;
  const liabilitiesTotal = Math.round((baseLiabilities + openingCapital) * 100) / 100;

  res.json({
    pnl: { sales_revenue: salesRev, purchase_cost: purchaseCost, gross_profit: grossProfit, operating_expenses: opExp, net_profit: netProfit },
    balance_sheet: {
      assets: { cash_and_bank: cashAndBank, receivables, closing_stock: closingStock, total: assetsTotal },
      liabilities: { payables, net_gst_payable: netGstPayable, loans: loanTotal, retained_earnings: netProfit, opening_capital: openingCapital, total: liabilitiesTotal },
    },
    trial_balance: rawTrialRows,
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
  res.json(db.prepare('SELECT * FROM bank_accounts WHERE company_id = ? ORDER BY id DESC').all(Number(req.query.companyId)));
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
  const { company_id, cheque_no, cheque_type, party_name, bank_name, amount, due_date } = req.body;
  const r = db
    .prepare("INSERT INTO cheques (company_id, cheque_no, cheque_type, party_name, bank_name, amount, due_date, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')")
    .run(company_id, cheque_no, cheque_type || 'received', party_name, bank_name || '', Number(amount), due_date);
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
  const chq = db.prepare('SELECT * FROM cheques WHERE id = ?').get(id) as unknown as { company_id: number; cheque_no: string } | undefined;
  if (!chq) {
    res.status(404).json({ error: 'Cheque not found' });
    return;
  }
  db.prepare('UPDATE cheques SET status = ? WHERE id = ?').run(status, id);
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
  const today = new Date().toISOString().slice(0, 10);
  const r = db
    .prepare('INSERT INTO stock_transfers (company_id, item_id, from_godown, to_godown, qty, transfer_date, notes) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(company_id, item_id, from_godown, to_godown, Number(qty), today, notes || '');
  logAudit(company_id, 'TRANSFER', 'stock_transfer', Number(r.lastInsertRowid), `Transferred ${qty} units from ${from_godown} to ${to_godown}`);
  res.status(201).json(db.prepare('SELECT * FROM stock_transfers WHERE id = ?').get(Number(r.lastInsertRowid)));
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
  if (bank_account_id) {
    db.prepare('UPDATE bank_accounts SET current_balance = current_balance + ? WHERE id = ? AND company_id = ?').run(
      Math.round(bankDelta * 100) / 100,
      bank_account_id,
      company_id,
    );
  }
  logAudit(company_id, 'BANK_PUSH', 'bank_statement', bank_account_id || null, `Auto-pushed ${pushed} bank statement entries`);
  res.json({ pushed, bank_delta: Math.round(bankDelta * 100) / 100 });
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

    const calc = computeInvoiceTax(company.state_code, r.place_of_supply, company.tax_regime, r.doc_type, [
      { item_name: r.item_name, hsn_sac: r.hsn_sac, qty: r.qty, rate: r.rate, discount_pct: 0, gst_rate: r.gst_rate, cess_rate: 0 },
    ]);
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
  const receivables = invoices
    .filter((i) => i.doc_type === 'sale' && i.status === 'posted')
    .reduce((s, i) => s + i.grand_total, 0);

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
  db.prepare('DELETE FROM fixed_assets WHERE id = ?').run(Number(req.params.id));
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
  db.prepare('DELETE FROM other_incomes WHERE id = ?').run(Number(req.params.id));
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
  const calc = computeInvoiceTax(company.state_code, party.state_code || company.state_code, company.tax_regime, 'sale', lineInputs);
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
  const lockErr = assertBooksUnlocked(inv.company_id, inv.invoice_date);
  if (lockErr) {
    res.status(403).json({ error: lockErr });
    return;
  }
  db.prepare("UPDATE invoices SET status = 'cancelled' WHERE id = ?").run(id);
  const lines = db.prepare('SELECT item_id, qty FROM invoice_items WHERE invoice_id = ?').all(id) as Array<{ item_id: number | null; qty: number }>;
  const revFactor = inv.doc_type === 'sale' || inv.doc_type === 'debit_note' ? 1 : -1;
  const upd = db.prepare('UPDATE items SET stock_qty = MAX(0, stock_qty + ?) WHERE id = ?');
  for (const ln of lines) {
    if (ln.item_id) upd.run(revFactor * ln.qty, ln.item_id);
  }
  logAudit(inv.company_id, 'CANCEL', 'invoice', id, `Cancelled invoice ${inv.invoice_no}`);
  res.json({ ok: true });
});

export function startServer(port = 4000, host = '127.0.0.1') {
  return app.listen(port, host, () => {
    console.log(`VyparCraft API running on http://${host}:${port}`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer();
}
