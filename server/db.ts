import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { computeInvoiceTax } from './gstEngine.ts';

const dbPath = process.env.VYPARCRAFT_DB_PATH || path.join(process.cwd(), 'vyparcraft.db');
export const db = new DatabaseSync(dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS companies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    gstin TEXT NOT NULL,
    state_code TEXT NOT NULL,
    state_name TEXT NOT NULL,
    tax_regime TEXT NOT NULL DEFAULT 'regular',
    fy_start TEXT NOT NULL DEFAULT '2026-04-01',
    books_locked_until TEXT NOT NULL DEFAULT '',
    address TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    email TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS parties (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'customer',
    gstin TEXT DEFAULT '',
    gst_treatment TEXT NOT NULL DEFAULT 'registered',
    state_code TEXT NOT NULL,
    state_name TEXT NOT NULL,
    phone TEXT DEFAULT '',
    email TEXT DEFAULT '',
    address TEXT DEFAULT '',
    opening_balance REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    sku TEXT DEFAULT '',
    hsn_sac TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT 'PCS',
    sale_price REAL NOT NULL DEFAULT 0,
    purchase_price REAL NOT NULL DEFAULT 0,
    gst_rate REAL NOT NULL DEFAULT 18,
    cess_rate REAL NOT NULL DEFAULT 0,
    stock_qty REAL NOT NULL DEFAULT 0,
    min_stock REAL NOT NULL DEFAULT 5,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    invoice_no TEXT NOT NULL,
    doc_type TEXT NOT NULL DEFAULT 'sale',
    invoice_date TEXT NOT NULL,
    party_id INTEGER NOT NULL REFERENCES parties(id),
    place_of_supply TEXT NOT NULL,
    is_interstate INTEGER NOT NULL DEFAULT 0,
    subtotal REAL NOT NULL DEFAULT 0,
    cgst_total REAL NOT NULL DEFAULT 0,
    sgst_total REAL NOT NULL DEFAULT 0,
    igst_total REAL NOT NULL DEFAULT 0,
    cess_total REAL NOT NULL DEFAULT 0,
    round_off REAL NOT NULL DEFAULT 0,
    additional_charges REAL NOT NULL DEFAULT 0,
    grand_total REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'posted',
    irn TEXT DEFAULT NULL,
    ack_no TEXT DEFAULT NULL,
    eway_bill_no TEXT DEFAULT NULL,
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS invoice_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    item_id INTEGER REFERENCES items(id),
    item_name TEXT NOT NULL,
    hsn_sac TEXT NOT NULL,
    qty REAL NOT NULL,
    rate REAL NOT NULL,
    discount_pct REAL NOT NULL DEFAULT 0,
    taxable_value REAL NOT NULL,
    gst_rate REAL NOT NULL,
    cgst REAL NOT NULL DEFAULT 0,
    sgst REAL NOT NULL DEFAULT 0,
    igst REAL NOT NULL DEFAULT 0,
    cess REAL NOT NULL DEFAULT 0,
    line_total REAL NOT NULL
  );

  CREATE TABLE IF NOT EXISTS audit_trails (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    timestamp TEXT NOT NULL DEFAULT (datetime('now')),
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id INTEGER,
    summary TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    payment_no TEXT NOT NULL,
    payment_type TEXT NOT NULL DEFAULT 'in',
    payment_date TEXT NOT NULL,
    party_id INTEGER NOT NULL REFERENCES parties(id),
    invoice_id INTEGER REFERENCES invoices(id),
    mode TEXT NOT NULL DEFAULT 'upi',
    amount REAL NOT NULL,
    reference_no TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    expense_date TEXT NOT NULL,
    category TEXT NOT NULL,
    vendor_name TEXT DEFAULT '',
    amount REAL NOT NULL,
    gst_amount REAL NOT NULL DEFAULT 0,
    payment_mode TEXT NOT NULL DEFAULT 'cash',
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS estimates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    quote_no TEXT NOT NULL,
    doc_kind TEXT NOT NULL DEFAULT 'estimate',
    quote_date TEXT NOT NULL,
    valid_until TEXT DEFAULT '',
    party_id INTEGER NOT NULL REFERENCES parties(id),
    place_of_supply TEXT NOT NULL,
    subtotal REAL NOT NULL DEFAULT 0,
    tax_total REAL NOT NULL DEFAULT 0,
    grand_total REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'open',
    converted_invoice_id INTEGER REFERENCES invoices(id),
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS estimate_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    estimate_id INTEGER NOT NULL REFERENCES estimates(id) ON DELETE CASCADE,
    item_id INTEGER REFERENCES items(id),
    item_name TEXT NOT NULL,
    hsn_sac TEXT NOT NULL,
    qty REAL NOT NULL,
    rate REAL NOT NULL,
    discount_pct REAL NOT NULL DEFAULT 0,
    gst_rate REAL NOT NULL,
    cess_rate REAL NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'admin',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS bank_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    account_name TEXT NOT NULL,
    bank_name TEXT NOT NULL,
    account_no TEXT DEFAULT '',
    ifsc TEXT DEFAULT '',
    opening_balance REAL NOT NULL DEFAULT 0,
    current_balance REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS cheques (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    cheque_no TEXT NOT NULL,
    cheque_type TEXT NOT NULL DEFAULT 'received',
    party_name TEXT NOT NULL,
    bank_name TEXT DEFAULT '',
    amount REAL NOT NULL,
    due_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS loans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    lender_name TEXT NOT NULL,
    account_no TEXT DEFAULT '',
    principal REAL NOT NULL,
    interest_rate REAL NOT NULL DEFAULT 10,
    balance REAL NOT NULL,
    emi_amount REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS item_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    batch_no TEXT NOT NULL,
    serial_no TEXT DEFAULT '',
    expiry_date TEXT DEFAULT '',
    godown TEXT NOT NULL DEFAULT 'Main Godown',
    qty REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS stock_transfers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    from_godown TEXT NOT NULL,
    to_godown TEXT NOT NULL,
    qty REAL NOT NULL,
    transfer_date TEXT NOT NULL,
    notes TEXT DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS tally_push_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL,
    company_name TEXT NOT NULL DEFAULT '',
    voucher_type TEXT NOT NULL DEFAULT '',
    voucher_number TEXT NOT NULL DEFAULT '',
    voucher_date TEXT NOT NULL DEFAULT '',
    party_name TEXT NOT NULL DEFAULT '',
    target_url TEXT NOT NULL DEFAULT '',
    remote_id TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pushed',
    recorded_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(company_id, fingerprint)
  );

  CREATE TABLE IF NOT EXISTS manufacturing_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    order_no TEXT NOT NULL,
    finished_item_id INTEGER NOT NULL REFERENCES items(id),
    finished_qty REAL NOT NULL,
    raw_item_id INTEGER NOT NULL REFERENCES items(id),
    raw_qty REAL NOT NULL,
    order_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'completed'
  );

  CREATE TABLE IF NOT EXISTS client_compliance (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    period TEXT NOT NULL,
    gstr1_status TEXT NOT NULL DEFAULT 'pending',
    gstr3b_status TEXT NOT NULL DEFAULT 'pending',
    recon2b_status TEXT NOT NULL DEFAULT 'pending',
    docs_sales INTEGER NOT NULL DEFAULT 0,
    docs_purchase INTEGER NOT NULL DEFAULT 0,
    docs_bank INTEGER NOT NULL DEFAULT 0,
    docs_gstr2b INTEGER NOT NULL DEFAULT 0,
    assigned_to TEXT DEFAULT 'Senior CA',
    notes TEXT DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(company_id, period)
  );

  CREATE TABLE IF NOT EXISTS fixed_assets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    asset_name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Machinery',
    purchase_date TEXT NOT NULL,
    purchase_cost REAL NOT NULL DEFAULT 0,
    depreciation_pct REAL NOT NULL DEFAULT 15,
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS other_incomes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    income_date TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Interest Received',
    amount REAL NOT NULL DEFAULT 0,
    payment_mode TEXT NOT NULL DEFAULT 'bank',
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS cash_adjustments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    adj_date TEXT NOT NULL,
    adj_type TEXT NOT NULL DEFAULT 'add',
    amount REAL NOT NULL DEFAULT 0,
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS ledger_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    keyword TEXT NOT NULL,
    target_category TEXT NOT NULL,
    target_type TEXT NOT NULL DEFAULT 'expense',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS service_reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    party_id INTEGER NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
    item_name TEXT NOT NULL,
    due_date TEXT NOT NULL,
    notes TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS loyalty_txns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    party_id INTEGER NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
    invoice_id INTEGER,
    points_delta REAL NOT NULL DEFAULT 0,
    reason TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS recurring_invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    party_id INTEGER NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    qty REAL NOT NULL DEFAULT 1,
    frequency TEXT NOT NULL DEFAULT 'monthly',
    next_run_date TEXT NOT NULL,
    last_run_date TEXT DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS gst_recon_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    period_from TEXT NOT NULL DEFAULT '',
    period_to TEXT NOT NULL DEFAULT '',
    payload_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- SMTP settings for vendor report emails. NOTE: the password is stored in
  -- this local SQLite file (plaintext) because VyparCraft is offline-first
  -- with no key store; it is never sent back to the client. Use a Gmail App
  -- Password / dedicated mailbox password, not a primary account password.
  CREATE TABLE IF NOT EXISTS email_settings (
    company_id INTEGER PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
    host TEXT NOT NULL DEFAULT '',
    port INTEGER NOT NULL DEFAULT 587,
    security TEXT NOT NULL DEFAULT 'starttls',
    username TEXT NOT NULL DEFAULT '',
    password TEXT NOT NULL DEFAULT '',
    from_name TEXT NOT NULL DEFAULT '',
    from_email TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS vendor_emails (
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    supplier_gstin TEXT NOT NULL,
    email TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (company_id, supplier_gstin)
  );

  -- Bank statement import: remembered column mapping per bank/format, so a
  -- bank whose format was mapped once goes straight to review next time.
  CREATE TABLE IF NOT EXISTS bank_import_mappings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    bank_key TEXT NOT NULL,
    bank_name TEXT NOT NULL DEFAULT '',
    header_signature TEXT NOT NULL,
    headers_json TEXT NOT NULL DEFAULT '[]',
    mapping_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(company_id, bank_key, header_signature)
  );

  -- One row per statement import (review -> posted). payload_json holds the
  -- reviewed rows; the PDF password is never stored anywhere.
  CREATE TABLE IF NOT EXISTS bank_import_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    bank_account_id INTEGER REFERENCES bank_accounts(id),
    bank_name TEXT NOT NULL DEFAULT '',
    file_name TEXT NOT NULL DEFAULT '',
    file_hash TEXT NOT NULL DEFAULT '',
    source_type TEXT NOT NULL DEFAULT 'csv',
    period_from TEXT NOT NULL DEFAULT '',
    period_to TEXT NOT NULL DEFAULT '',
    opening_balance REAL,
    closing_balance REAL,
    total_debit REAL NOT NULL DEFAULT 0,
    total_credit REAL NOT NULL DEFAULT 0,
    row_count INTEGER NOT NULL DEFAULT 0,
    posted_count INTEGER NOT NULL DEFAULT 0,
    skipped_count INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'review',
    payload_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    posted_at TEXT
  );

  -- Remembered column mapping for register/settlement/TDS sheet imports
  -- (Phase 2/3/5), per company + import kind + source, so a format mapped
  -- once goes straight to review next time.
  CREATE TABLE IF NOT EXISTS import_column_mappings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    source_key TEXT NOT NULL DEFAULT '',
    header_signature TEXT NOT NULL,
    headers_json TEXT NOT NULL DEFAULT '[]',
    mapping_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(company_id, kind, source_key, header_signature)
  );

  -- Phase 4: document checklist per client/period.
  CREATE TABLE IF NOT EXISTS doc_checklists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    period TEXT NOT NULL,
    doc_key TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    note TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(company_id, period, doc_key)
  );

  -- Document collection (WhatsApp reminders): one row per client company +
  -- period + document type. Company = client. Status flow is
  -- pending / received / not_applicable; received_date is set only when
  -- received. phone is the WhatsApp number snapshot for this checklist
  -- (defaults to the company record's phone, overridable per checklist).
  -- Messages are never auto-sent from here — see server/docCollection.ts.
  CREATE TABLE IF NOT EXISTS doc_collection_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    period TEXT NOT NULL,
    doc_type TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    received_date TEXT,
    note TEXT NOT NULL DEFAULT '',
    due_date TEXT,
    phone TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(company_id, period, doc_type)
  );

  -- Phase 4: GST/IT notice tracker per client.
  CREATE TABLE IF NOT EXISTS notices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    notice_type TEXT NOT NULL DEFAULT 'GST',
    reference_no TEXT NOT NULL DEFAULT '',
    section TEXT NOT NULL DEFAULT '',
    period TEXT NOT NULL DEFAULT '',
    issue_date TEXT NOT NULL DEFAULT '',
    due_date TEXT NOT NULL DEFAULT '',
    amount REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'open',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Phase 5: TDS credits imported from 26AS/AIS sheets, per company.
  CREATE TABLE IF NOT EXISTS tds_credits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    fy TEXT NOT NULL DEFAULT '',
    deductor_name TEXT NOT NULL DEFAULT '',
    deductor_tan TEXT NOT NULL DEFAULT '',
    section TEXT NOT NULL DEFAULT '',
    credit_date TEXT NOT NULL DEFAULT '',
    amount_paid REAL NOT NULL DEFAULT 0,
    tds_amount REAL NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT '26as',
    dedupe_key TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(company_id, dedupe_key)
  );

  -- Learned "this party/narration -> that ledger" choices, per company.
  CREATE TABLE IF NOT EXISTS bank_learned_ledgers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    pattern_key TEXT NOT NULL,
    party_name TEXT NOT NULL DEFAULT '',
    ledger_label TEXT NOT NULL,
    target_type TEXT NOT NULL DEFAULT 'expense',
    party_id INTEGER REFERENCES parties(id),
    times_used INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(company_id, pattern_key)
  );
`);

const compCols = db.prepare('PRAGMA table_info(companies)').all() as Array<{ name: string }>;
const ensureCompCol = (col: string, def: string) => {
  if (!compCols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE companies ADD COLUMN ${col} ${def}`);
  }
};
ensureCompCol('books_locked_until', "TEXT NOT NULL DEFAULT ''");
ensureCompCol('registration_type', "TEXT NOT NULL DEFAULT 'regular'");
ensureCompCol('annual_turnover', 'REAL NOT NULL DEFAULT 0');
ensureCompCol('einvoice_enabled', 'INTEGER NOT NULL DEFAULT 0');
ensureCompCol('einvoice_mode', "TEXT NOT NULL DEFAULT 'json_export'");
ensureCompCol('eway_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureCompCol('eway_threshold', 'REAL NOT NULL DEFAULT 50000');
ensureCompCol('composition_rate', 'REAL NOT NULL DEFAULT 1');
ensureCompCol('tds_enabled', 'INTEGER NOT NULL DEFAULT 0');
ensureCompCol('tcs_enabled', 'INTEGER NOT NULL DEFAULT 0');
ensureCompCol('reverse_charge_enabled', 'INTEGER NOT NULL DEFAULT 0');
ensureCompCol('cess_enabled', 'INTEGER NOT NULL DEFAULT 0');
ensureCompCol('stop_negative_stock', 'INTEGER NOT NULL DEFAULT 1');
ensureCompCol('audit_logging_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureCompCol('gst_filing_frequency', "TEXT NOT NULL DEFAULT 'monthly'");
ensureCompCol('advance_tax_applicable', 'INTEGER NOT NULL DEFAULT 1');

// Keep registration_type synced with legacy tax_regime for existing rows
db.exec("UPDATE companies SET registration_type = 'composition' WHERE tax_regime = 'composition' AND registration_type = 'regular'");

const invCols = db.prepare('PRAGMA table_info(invoices)').all() as Array<{ name: string }>;
const ensureInvCol = (col: string, def: string) => {
  if (!invCols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE invoices ADD COLUMN ${col} ${def}`);
  }
};
ensureInvCol('additional_charges', 'REAL NOT NULL DEFAULT 0');
ensureInvCol('orig_invoice_no', "TEXT NOT NULL DEFAULT ''");
ensureInvCol('orig_invoice_date', "TEXT NOT NULL DEFAULT ''");
ensureInvCol('meta_json', "TEXT NOT NULL DEFAULT '{}'");
ensureInvCol('ack_date', 'TEXT DEFAULT NULL');
ensureInvCol('signed_qr', 'TEXT DEFAULT NULL');
ensureInvCol('eway_valid_until', 'TEXT DEFAULT NULL');
// 1 Jan 2027 GST changes: RCM self-invoice (RCMDOM/RCMIMP) + consolidated EWB
ensureInvCol('rcm_supply_type', "TEXT NOT NULL DEFAULT ''");
ensureInvCol('self_invoice_no', "TEXT NOT NULL DEFAULT ''");
ensureInvCol('self_invoice_date', "TEXT NOT NULL DEFAULT ''");
ensureInvCol('supply_received_date', "TEXT NOT NULL DEFAULT ''");
ensureInvCol('consolidated_eway_bill_no', 'TEXT DEFAULT NULL');

// --- Accountant/CA audit round: journal + contra vouchers, cheque links,
// advance flag, opening stock snapshot ---
db.exec(`
  CREATE TABLE IF NOT EXISTS journal_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    journal_date TEXT NOT NULL,
    narration TEXT NOT NULL DEFAULT '',
    lines_json TEXT NOT NULL DEFAULT '[]',
    total REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS contra_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    contra_date TEXT NOT NULL,
    from_account TEXT NOT NULL,
    to_account TEXT NOT NULL,
    amount REAL NOT NULL DEFAULT 0,
    bank_account_id INTEGER REFERENCES bank_accounts(id),
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);
const ensureCol = (table: string, col: string, def: string) => {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
};
ensureCol('cheques', 'party_id', 'INTEGER REFERENCES parties(id)');
ensureCol('cheques', 'invoice_id', 'INTEGER REFERENCES invoices(id)');
ensureCol('cheques', 'payment_id', 'INTEGER REFERENCES payments(id)');
ensureCol('payments', 'is_advance', 'INTEGER NOT NULL DEFAULT 0');
ensureCol('items', 'opening_stock_qty', 'REAL');
ensureCol('estimates', 'stock_moved', 'INTEGER NOT NULL DEFAULT 0');
// Snapshot opening stock for rows created before this column existed: only
// where no stock-moving invoice exists yet can we know it equals current.
db.exec(`UPDATE items SET opening_stock_qty = stock_qty WHERE opening_stock_qty IS NULL
  AND id NOT IN (SELECT DISTINCT item_id FROM invoice_items WHERE item_id IS NOT NULL)`);
db.exec(`UPDATE items SET opening_stock_qty = 0 WHERE opening_stock_qty IS NULL`);

export function logAudit(
  companyId: number,
  action: string,
  entityType: string,
  entityId: number | null,
  summary: string,
) {
  // Audit trail cannot be switched off (Companies (Audit and Auditors) Rules).
  db.prepare(
    'INSERT INTO audit_trails (company_id, action, entity_type, entity_id, summary) VALUES (?, ?, ?, ?, ?)',
  ).run(companyId, action, entityType, entityId, summary);
}

/**
 * Demo data is NEVER created automatically. A fresh database stays empty so
 * the app can show the first-run "Apni Company Banao" screen. This is only
 * called when the user explicitly clicks "Demo data load karo" in Settings.
 * Returns the demo company id (existing one if already loaded).
 */
export function seedDemoData(): number {
  const existing = db.prepare("SELECT id FROM companies WHERE gstin = '29AABCA0000A1ZT'").get() as { id: number } | undefined;
  if (existing) return existing.id;

  const compRes = db
    .prepare(
      `INSERT INTO companies (name, gstin, state_code, state_name, tax_regime, fy_start, address, phone, email)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      'Sample Traders Pvt Ltd',
      '29AABCA0000A1ZT',
      '29',
      'Karnataka',
      'regular',
      '2026-04-01',
      '100 Demo Road, Bengaluru 560001',
      '+91 90000 00001',
      'accounts@example.in',
    );
  const companyId = Number(compRes.lastInsertRowid);

  const insertParty = db.prepare(
    `INSERT INTO parties (company_id, name, type, gstin, gst_treatment, state_code, state_name, phone, email, address, opening_balance)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  const p1 = Number(
    insertParty.run(
      companyId,
      'Kaveri Retail Solutions',
      'customer',
      '29AABCK4321L1ZG',
      'registered',
      '29',
      'Karnataka',
      '9880123456',
      'billing@kaveriretail.in',
      'Jayanagar 4th Block, Bengaluru',
      0,
    ).lastInsertRowid,
  );
  const p2 = Number(
    insertParty.run(
      companyId,
      'Sahyadri Tech Distributors',
      'customer',
      '27AABCS8765M1ZM',
      'registered',
      '27',
      'Maharashtra',
      '9820198765',
      'ap@sahyadritech.in',
      'Andheri East, Mumbai',
      0,
    ).lastInsertRowid,
  );
  const p3 = Number(
    insertParty.run(
      companyId,
      'Nandi Wholesale Traders',
      'supplier',
      '29AABCN5544K1Z4',
      'registered',
      '29',
      'Karnataka',
      '9900112233',
      'sales@nandiwholesale.in',
      'Chickpet, Bengaluru',
      0,
    ).lastInsertRowid,
  );
  const p4 = Number(
    insertParty.run(
      companyId,
      'Walk-in Retail Customer',
      'customer',
      '',
      'unregistered',
      '29',
      'Karnataka',
      '9000000000',
      '',
      'Bengaluru',
      0,
    ).lastInsertRowid,
  );

  const insertItem = db.prepare(
    `INSERT INTO items (company_id, name, sku, hsn_sac, unit, sale_price, purchase_price, gst_rate, cess_rate, stock_qty, min_stock, opening_stock_qty)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  const i1 = Number(insertItem.run(companyId, 'Thermal POS Printer 3-Inch', 'POS-300', '8443', 'PCS', 6500, 4800, 18, 0, 24, 5, 24).lastInsertRowid);
  const i2 = Number(insertItem.run(companyId, 'Barcode Scanner Wireless', 'SCN-2D', '8471', 'PCS', 3200, 2200, 18, 0, 40, 8, 40).lastInsertRowid);
  const i3 = Number(insertItem.run(companyId, 'VyparCraft Pro Annual License', 'TAX-PRO', '9983', 'LIC', 4999, 0, 18, 0, 100, 10, 100).lastInsertRowid);
  const i4 = Number(insertItem.run(companyId, 'Thermal Paper Roll (Pack of 10)', 'TPR-10', '4802', 'BOX', 450, 310, 12, 0, 85, 15, 85).lastInsertRowid);

  const seedInvoice = (
    invoiceNo: string,
    docType: 'sale' | 'purchase',
    date: string,
    partyId: number,
    pos: string,
    status: 'posted' | 'paid',
    lines: Array<{ item_id: number; item_name: string; hsn_sac: string; qty: number; rate: number; discount_pct: number; gst_rate: number; cess_rate: number }>,
  ) => {
    const calc = computeInvoiceTax('29', pos, 'regular', docType, lines);
    const invRes = db
      .prepare(
        `INSERT INTO invoices (company_id, invoice_no, doc_type, invoice_date, party_id, place_of_supply, is_interstate, subtotal, cgst_total, sgst_total, igst_total, cess_total, round_off, grand_total, status, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        companyId,
        invoiceNo,
        docType,
        date,
        partyId,
        pos,
        calc.is_interstate ? 1 : 0,
        calc.subtotal,
        calc.cgst_total,
        calc.sgst_total,
        calc.igst_total,
        calc.cess_total,
        calc.round_off,
        calc.grand_total,
        status,
        'Seeded sample GST document',
      );
    const invId = Number(invRes.lastInsertRowid);
    const insLine = db.prepare(
      `INSERT INTO invoice_items (invoice_id, item_id, item_name, hsn_sac, qty, rate, discount_pct, taxable_value, gst_rate, cgst, sgst, igst, cess, line_total)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const l of calc.lines) {
      insLine.run(invId, l.item_id, l.item_name, l.hsn_sac, l.qty, l.rate, l.discount_pct, l.taxable_value, l.gst_rate, l.cgst, l.sgst, l.igst, l.cess, l.line_total);
    }
  };

  seedInvoice('INV-2627-001', 'sale', '2026-12-05', p1, '29', 'paid', [
    { item_id: i1, item_name: 'Thermal POS Printer 3-Inch', hsn_sac: '8443', qty: 4, rate: 6500, discount_pct: 0, gst_rate: 18, cess_rate: 0 },
    { item_id: i4, item_name: 'Thermal Paper Roll (Pack of 10)', hsn_sac: '4802', qty: 10, rate: 450, discount_pct: 0, gst_rate: 12, cess_rate: 0 },
  ]);
  seedInvoice('INV-2627-002', 'sale', '2026-12-08', p2, '27', 'posted', [
    { item_id: i2, item_name: 'Barcode Scanner Wireless', hsn_sac: '8471', qty: 15, rate: 3200, discount_pct: 5, gst_rate: 18, cess_rate: 0 },
    { item_id: i3, item_name: 'VyparCraft Pro Annual License', hsn_sac: '9983', qty: 2, rate: 4999, discount_pct: 0, gst_rate: 18, cess_rate: 0 },
  ]);
  seedInvoice('PUR-2627-001', 'purchase', '2026-12-03', p3, '29', 'paid', [
    { item_id: i1, item_name: 'Thermal POS Printer 3-Inch', hsn_sac: '8443', qty: 10, rate: 4800, discount_pct: 0, gst_rate: 18, cess_rate: 0 },
  ]);
  seedInvoice('INV-2627-003', 'sale', '2026-12-12', p4, '29', 'paid', [
    { item_id: i4, item_name: 'Thermal Paper Roll (Pack of 10)', hsn_sac: '4802', qty: 4, rate: 450, discount_pct: 0, gst_rate: 12, cess_rate: 0 },
  ]);

  logAudit(companyId, 'SEED', 'company', companyId, 'Demo data manually loaded from Settings (Sample Traders Pvt Ltd)');
  return companyId;
}
