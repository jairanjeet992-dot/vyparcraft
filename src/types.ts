export type TaxRegime = 'regular' | 'composition';
export type RegistrationType = 'regular' | 'composition' | 'unregistered' | 'sez';
export type EinvoiceMode = 'json_export' | 'manual' | 'gsp';
export type PartyType = 'customer' | 'supplier' | 'both';
export type GstTreatment = 'registered' | 'unregistered' | 'composition' | 'sez';
export type DocType = 'sale' | 'purchase' | 'credit_note' | 'debit_note';
export type InvoiceStatus = 'draft' | 'posted' | 'paid' | 'cancelled';

export interface Company {
  id: number;
  name: string;
  gstin: string;
  state_code: string;
  state_name: string;
  tax_regime: TaxRegime;
  registration_type?: RegistrationType;
  annual_turnover?: number;
  einvoice_enabled?: number | boolean;
  einvoice_mode?: EinvoiceMode;
  eway_enabled?: number | boolean;
  eway_threshold?: number;
  composition_rate?: number;
  tds_enabled?: number | boolean;
  tcs_enabled?: number | boolean;
  reverse_charge_enabled?: number | boolean;
  cess_enabled?: number | boolean;
  stop_negative_stock?: number | boolean;
  audit_logging_enabled?: number | boolean;
  gst_filing_frequency?: string;
  advance_tax_applicable?: number | boolean;
  fy_start: string;
  books_locked_until?: string;
  address: string;
  phone: string;
  email: string;
  created_at: string;
}

export type PaymentType = 'in' | 'out';
export type PaymentMode = 'cash' | 'upi' | 'bank' | 'cheque';

export interface Payment {
  id: number;
  company_id: number;
  payment_no: string;
  payment_type: PaymentType;
  payment_date: string;
  party_id: number;
  party_name?: string;
  invoice_id: number | null;
  mode: PaymentMode;
  amount: number;
  reference_no: string;
  notes: string;
  created_at: string;
}

export interface Expense {
  id: number;
  company_id: number;
  expense_date: string;
  category: string;
  vendor_name: string;
  amount: number;
  gst_amount: number;
  payment_mode: PaymentMode;
  notes: string;
  created_at: string;
}

export interface Estimate {
  id: number;
  company_id: number;
  quote_no: string;
  doc_kind: 'estimate' | 'proforma' | 'sale_order' | 'purchase_order' | 'delivery_challan';
  quote_date: string;
  valid_until: string;
  party_id: number;
  party_name?: string;
  place_of_supply: string;
  subtotal: number;
  tax_total: number;
  grand_total: number;
  status: 'open' | 'converted' | 'expired';
  converted_invoice_id: number | null;
  notes: string;
  items?: InvoiceItemInput[];
}

export interface PartyLedgerEntry {
  date: string;
  ref: string;
  type: 'opening' | 'invoice' | 'payment';
  debit: number;
  credit: number;
  balance: number;
  notes: string;
}

export type UserRole = 'admin' | 'biller' | 'accountant';

export interface AppUser {
  id: number;
  company_id: number;
  name: string;
  email: string;
  role: UserRole;
  active: number;
  created_at: string;
}

export interface FixedAsset {
  id: number;
  company_id: number;
  asset_name: string;
  category: string;
  purchase_date: string;
  purchase_cost: number;
  depreciation_pct: number;
  notes: string;
  created_at: string;
}

export interface OtherIncome {
  id: number;
  company_id: number;
  income_date: string;
  category: string;
  amount: number;
  payment_mode: PaymentMode;
  notes: string;
  created_at: string;
}

export interface CashAdjustment {
  id: number;
  company_id: number;
  adj_date: string;
  adj_type: 'add' | 'reduce';
  amount: number;
  notes: string;
  created_at: string;
}

export interface LedgerRule {
  id: number;
  company_id: number;
  keyword: string;
  target_category: string;
  target_type: 'expense' | 'payment_in' | 'payment_out';
  created_at: string;
}

export interface ServiceReminder {
  id: number;
  company_id: number;
  party_id: number;
  party_name?: string;
  party_phone?: string;
  item_name: string;
  due_date: string;
  notes: string;
  status: 'pending' | 'sent' | 'completed';
  created_at: string;
}

export interface LoyaltyTxn {
  id: number;
  company_id: number;
  party_id: number;
  party_name?: string;
  invoice_id: number | null;
  points_delta: number;
  reason: string;
  created_at: string;
}

export interface LoyaltyPartySummary {
  party_id: number;
  party_name: string;
  points_balance: number;
}

export interface Gstr2bMatchRow {
  invoice_no: string;
  supplier_gstin: string;
  portal_taxable: number;
  portal_tax: number;
  book_taxable: number;
  book_tax: number;
  status: 'matched' | 'mismatch' | 'missing_in_books' | 'missing_in_2b';
}

export interface BankAccount {
  id: number;
  company_id: number;
  account_name: string;
  bank_name: string;
  account_no: string;
  ifsc: string;
  opening_balance: number;
  current_balance: number;
  created_at: string;
}

export interface ChequeRecord {
  id: number;
  company_id: number;
  cheque_no: string;
  cheque_type: 'received' | 'issued';
  party_name: string;
  bank_name: string;
  amount: number;
  due_date: string;
  status: 'pending' | 'cleared' | 'bounced';
  created_at: string;
}

export interface LoanAccount {
  id: number;
  company_id: number;
  lender_name: string;
  account_no: string;
  principal: number;
  interest_rate: number;
  balance: number;
  emi_amount: number;
  created_at: string;
}

export interface ItemBatch {
  id: number;
  company_id: number;
  item_id: number;
  item_name?: string;
  batch_no: string;
  serial_no: string;
  expiry_date: string;
  godown: string;
  qty: number;
  created_at: string;
}

export interface StockTransfer {
  id: number;
  company_id: number;
  item_id: number;
  item_name?: string;
  from_godown: string;
  to_godown: string;
  qty: number;
  transfer_date: string;
  notes: string;
}

export interface ManufacturingOrder {
  id: number;
  company_id: number;
  order_no: string;
  finished_item_id: number;
  finished_item_name?: string;
  finished_qty: number;
  raw_item_id: number;
  raw_item_name?: string;
  raw_qty: number;
  order_date: string;
  status: 'completed';
}

export interface FinancialReportData {
  pnl: {
    sales_revenue: number;
    purchase_cost: number;
    gross_profit: number;
    operating_expenses: number;
    net_profit: number;
  };
  balance_sheet: {
    assets: { cash_and_bank: number; receivables: number; closing_stock: number; total: number };
    liabilities: { payables: number; net_gst_payable: number; loans: number; retained_earnings: number; opening_capital: number; total: number };
    difference: number;
    balanced: boolean;
  };
  trial_balance: Array<{ account: string; debit: number; credit: number }>;
  trial_balance_summary: { total_debit: number; total_credit: number; difference: number; balanced: boolean };
  day_book: Array<{ date: string; ref: string; kind: string; party: string; debit: number; credit: number }>;
  cash_flow: { operating_in: number; operating_out: number; expenses_out: number; net_cash_flow: number };
  sale_aging: Array<{ invoice_no: string; party_name: string; invoice_date: string; days_old: number; bucket: string; amount: number }>;
  bill_wise_pnl: Array<{ invoice_no: string; party_name: string; sale_value: number; est_cost: number; margin: number }>;
  tds_tcs: Array<{ invoice_no: string; party_name: string; section: string; base_amount: number; rate_pct: number; tax_amount: number }>;
  schedule_h1: Array<{ invoice_no: string; date: string; party_name: string; item_name: string; hsn_sac: string; qty: number }>;
  party_wise_pnl: Array<{ party_name: string; sales: number; cost: number; profit: number; invoice_count: number }>;
  item_wise_pnl: Array<{ item_name: string; hsn_sac: string; qty_sold: number; revenue: number; cost: number; profit: number; margin_pct: number }>;
  expense_categories: Array<{ category: string; count: number; gst_amount: number; total_amount: number }>;
  stock_summary: Array<{ item_name: string; sku: string; hsn_sac: string; stock_qty: number; min_stock: number; purchase_price: number; sale_price: number; stock_value: number; low_stock: boolean }>;
  discount_summary: Array<{ invoice_no: string; date: string; party_name: string; discount_amount: number }>;
  monthly_series: Array<{ month: string; sales: number; purchases: number; expenses: number }>;
  hsn_summary: Array<{ hsn_sac: string; qty: number; taxable_value: number; cgst: number; sgst: number; igst: number; total_tax: number; total_value: number }>;
  tax_rate_summary: Array<{ gst_rate: number; taxable_value: number; cgst: number; sgst: number; igst: number; total_tax: number }>;
  tds_report?: Array<{ invoice_no: string; date: string; party_name: string; gstin: string; section: string; base_amount: number; rate_pct: number; tax_amount: number }>;
  tcs_report?: Array<{ invoice_no: string; date: string; party_name: string; gstin: string; section: string; base_amount: number; rate_pct: number; tax_amount: number }>;
}

export interface OcrParsedLine {
  item_name: string;
  hsn_sac: string;
  qty: number;
  rate: number;
  gst_rate: number;
  amount: number;
}

export interface OcrParsedBill {
  raw_text: string;
  engine: string;
  supplier_gstin: string;
  supplier_name: string;
  invoice_no: string;
  invoice_date: string;
  subtotal: number;
  cgst: number;
  sgst: number;
  igst: number;
  gst_rate: number;
  grand_total: number;
  confidence: number;
  items: OcrParsedLine[];
}

export type FilingStatus = 'pending' | 'prepared' | 'filed';

export interface CaClientPortfolioRow {
  company_id: number;
  company_name: string;
  gstin: string;
  tax_regime: TaxRegime;
  period: string;
  voucher_count: number;
  net_gst_payable: number;
  gstr1_status: FilingStatus;
  gstr3b_status: FilingStatus;
  recon2b_status: FilingStatus;
  docs_sales: number;
  docs_purchase: number;
  docs_bank: number;
  docs_gstr2b: number;
  assigned_to: string;
  phone: string;
}

export interface GstScrutinyCheck {
  code: string;
  title: string;
  severity: 'pass' | 'warn' | 'fail';
  detail: string;
  ref?: string;
}

export interface BankStatementEntry {
  row_no: number;
  date: string;
  description: string;
  debit: number;
  credit: number;
  suggested_category: string;
  target_type: 'expense' | 'payment_in' | 'payment_out';
}

// --- Bank Statement Import (generic multi-format) ---
export type BankColumnRole =
  | 'date'
  | 'value_date'
  | 'narration'
  | 'debit'
  | 'credit'
  | 'amount'
  | 'drcr'
  | 'balance'
  | 'ref'
  | 'ignore';

/** Column index (as string key, JSON-safe) -> role chosen/auto-detected for that column. */
export type BankColumnMapping = Record<string, BankColumnRole>;

export type BankLedgerTarget = 'payment_in' | 'payment_out' | 'expense' | 'income' | 'contra' | 'suspense';
export type BankSuggestionConfidence = 'sure' | 'maybe' | 'unknown';

export interface BankImportRow {
  row_no: number;
  date: string; // YYYY-MM-DD
  narration: string;
  party_name: string;
  vpa: string;
  gstin: string;
  cheque_no: string;
  ref_no: string;
  mode: string; // UPI / NEFT / IMPS / RTGS / CHEQUE / CASH / CARD / OTHER
  debit: number;
  credit: number;
  balance: number | null;
  suggested_ledger: string;
  target_type: BankLedgerTarget;
  party_id: number | null;
  confidence: BankSuggestionConfidence;
  suggestion_reason: string;
  duplicate_of: number | null;
  already_in_books: string | null;
  balance_ok: boolean | null;
  direction_uncertain: boolean;
  selected: boolean;
  posted_ref?: string;
}

export interface BankImportSummary {
  row_count: number;
  total_debit: number;
  total_credit: number;
  opening_balance: number | null;
  closing_balance: number | null;
  stated_closing_balance: number | null;
  balance_diff: number | null;
  balance_ok: boolean;
  period_from: string;
  period_to: string;
}

export interface BankImportParseResult {
  session_id: number | null;
  source_type: 'csv' | 'excel' | 'pdf' | 'text';
  file_name: string;
  bank_name: string;
  needs_mapping: boolean;
  mapping_source: 'saved' | 'auto' | 'user' | 'none';
  headers: string[];
  sample_rows: string[][];
  mapping: BankColumnMapping;
  rows: BankImportRow[];
  summary: BankImportSummary | null;
  warnings: string[];
  reimport_warning: { session_id: number; file_name: string; created_at: string; status: string } | null;
}

export interface BankImportSession {
  id: number;
  company_id: number;
  bank_account_id: number | null;
  bank_name: string;
  file_name: string;
  source_type: string;
  period_from: string;
  period_to: string;
  opening_balance: number | null;
  closing_balance: number | null;
  total_debit: number;
  total_credit: number;
  row_count: number;
  posted_count: number;
  skipped_count: number;
  status: 'review' | 'posted';
  created_at: string;
  posted_at: string | null;
  payload?: { rows: BankImportRow[]; summary: BankImportSummary | null; warnings: string[] };
}

export interface BankImportPostResult {
  posted: number;
  skipped: number;
  bank_balance_after: number | null;
  statement_closing_balance: number | null;
  balance_difference: number | null;
}

export interface Party {
  id: number;
  company_id: number;
  name: string;
  type: PartyType;
  gstin: string;
  gst_treatment: GstTreatment;
  state_code: string;
  state_name: string;
  phone: string;
  email: string;
  address: string;
  opening_balance: number;
  created_at: string;
}

export interface Item {
  id: number;
  company_id: number;
  name: string;
  sku: string;
  hsn_sac: string;
  unit: string;
  sale_price: number;
  purchase_price: number;
  gst_rate: number;
  cess_rate: number;
  stock_qty: number;
  min_stock: number;
  created_at: string;
}

export interface InvoiceItemInput {
  item_id?: number | null;
  item_name: string;
  hsn_sac: string;
  qty: number;
  rate: number;
  discount_pct: number;
  gst_rate: number;
  cess_rate: number;
}

export interface InvoiceItem extends InvoiceItemInput {
  id: number;
  invoice_id: number;
  taxable_value: number;
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
  line_total: number;
}

export interface Invoice {
  id: number;
  company_id: number;
  invoice_no: string;
  doc_type: DocType;
  invoice_date: string;
  party_id: number;
  party_name?: string;
  party_gstin?: string;
  place_of_supply: string;
  is_interstate: number;
  subtotal: number;
  cgst_total: number;
  sgst_total: number;
  igst_total: number;
  cess_total: number;
  round_off: number;
  additional_charges?: number;
  grand_total: number;
  status: InvoiceStatus;
  irn: string | null;
  ack_no: string | null;
  ack_date?: string | null;
  signed_qr?: string | null;
  eway_bill_no: string | null;
  eway_valid_until?: string | null;
  consolidated_eway_bill_no?: string | null;
  rcm_supply_type?: string;
  self_invoice_no?: string;
  self_invoice_date?: string;
  supply_received_date?: string;
  compliance_warnings?: string[];
  orig_invoice_no?: string;
  orig_invoice_date?: string;
  meta_json?: string;
  notes: string;
  created_at: string;
  items?: InvoiceItem[];
}

export interface GstrValidationIssue {
  category: 'business' | 'item' | 'party' | 'invoice';
  doc_no: string;
  entity_name: string;
  message: string;
  fix_hint: string;
}

export interface Gstr1TransactionRow {
  id: number;
  section: 'B2B' | 'B2C(L)' | 'B2C(S)' | 'CDNR' | 'CDNUR' | 'Export' | 'Nil';
  doc_type: DocType;
  invoice_no: string;
  invoice_date: string;
  party_name: string;
  party_gstin: string;
  place_of_supply: string;
  orig_invoice_no?: string;
  orig_invoice_date?: string;
  taxable_value: number;
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
  total_tax: number;
  grand_total: number;
}

export interface AuditTrail {
  id: number;
  company_id: number;
  timestamp: string;
  action: string;
  entity_type: string;
  entity_id: number | null;
  summary: string;
}

export interface GstReturnSummary {
  period: string;
  company: Company;
  registration_type?: RegistrationType;
  applicable?: boolean;
  composition?: {
    rate: 1 | 5 | 6;
    taxable_turnover: number;
    tax_payable: number;
  };
  gstr1: {
    b2b_count: number;
    b2b_taxable: number;
    b2b_tax: number;
    b2cl_count?: number;
    b2cl_taxable?: number;
    b2cl_tax?: number;
    b2c_count: number;
    b2c_taxable: number;
    b2c_tax: number;
    cdnr_count: number;
    cdnr_taxable: number;
    cdnr_tax: number;
    cdnur_count?: number;
    cdnur_taxable?: number;
    cdnur_tax?: number;
    export_count?: number;
    export_taxable?: number;
    export_tax?: number;
    nil_count?: number;
    nil_taxable?: number;
    advance_received?: number;
    advance_adjusted?: number;
    transactions?: Gstr1TransactionRow[];
    errors?: {
      business: GstrValidationIssue[];
      item: GstrValidationIssue[];
      party: GstrValidationIssue[];
      invoice: GstrValidationIssue[];
      total: number;
    };
    hsn_summary: Array<{
      hsn_sac: string;
      qty: number;
      taxable_value: number;
      cgst: number;
      sgst: number;
      igst: number;
      cess: number;
      total_tax: number;
    }>;
  };
  gstr3b: {
    outward_taxable: number;
    outward_cgst: number;
    outward_sgst: number;
    outward_igst: number;
    outward_cess: number;
    itc_cgst: number;
    itc_sgst: number;
    itc_igst: number;
    itc_cess: number;
    net_cgst_payable: number;
    net_sgst_payable: number;
    net_igst_payable: number;
    net_cess_payable: number;
    total_net_payable: number;
  };
  gstr2b_itc: Array<{
    invoice_id: number;
    invoice_no: string;
    invoice_date: string;
    supplier_name: string;
    supplier_gstin: string;
    taxable_value: number;
    cgst: number;
    sgst: number;
    igst: number;
    cess: number;
    itc_eligible: boolean;
  }>;
  gstr9?: {
    fy_label: string;
    outward_taxable: number;
    outward_tax: number;
    inward_itc: number;
    net_payable: number;
    invoice_count: number;
    credit_note_count: number;
  };
}

export interface RecurringInvoice {
  id: number;
  company_id: number;
  title: string;
  party_id: number;
  party_name?: string;
  item_id: number;
  item_name?: string;
  item_rate?: number;
  qty: number;
  frequency: 'weekly' | 'monthly' | 'quarterly';
  next_run_date: string;
  last_run_date: string;
  active: number;
  created_at: string;
}

// --- Accountant automation Phase 2-5 (bill import, Tally, CA practice, smart checks) ---
export interface RegisterBillLine {
  item_name: string;
  hsn_sac: string;
  qty: number;
  rate: number;
  discount_pct: number;
  gst_rate: number;
  taxable_value: number;
}

export interface RegisterBill {
  row_no: number;
  invoice_no: string;
  invoice_date: string;
  doc_type: 'sale' | 'purchase';
  party_name: string;
  party_gstin: string;
  place_of_supply: string;
  lines: RegisterBillLine[];
  taxable_total: number;
  cgst: number;
  sgst: number;
  igst: number;
  stated_total: number | null;
  grand_total: number;
  warnings: string[];
  duplicate: string | null;
  two_b_hint: 'in_2b' | 'not_in_2b' | 'na';
  selected: boolean;
}

export interface BillImportParseResult {
  needs_mapping: boolean;
  mapping_source: string;
  headers: string[];
  sample_rows: string[][];
  mapping: Record<string, string>;
  missing?: string[];
  bills: RegisterBill[];
  summary?: { bill_count: number; duplicate_count: number; warning_count: number; total_value: number };
  warnings: string[];
}

export interface BillDocumentResult {
  status: 'extracted' | 'needs_ocr';
  engine: string;
  message: string;
  ocr: { photo_ocr_available: boolean; engine: string; message: string };
  bill: OcrParsedBill | null;
}

export interface EinvoiceQrResult {
  seller_gstin: string;
  buyer_gstin: string;
  doc_no: string;
  doc_type: string;
  doc_date: string;
  total_value: number;
  item_count: number;
  main_hsn: string;
  irn: string;
  irn_date: string;
  signature_verified: boolean;
  note: string;
}

export interface TallyLedgerDraft {
  name: string;
  parent: string;
  gstin: string;
  state_name: string;
  opening_balance: number;
  kind: 'customer' | 'supplier' | 'other';
  selected: boolean;
}

export interface TallyStockItemDraft {
  name: string;
  parent: string;
  unit: string;
  hsn_sac: string;
  gst_rate: number;
  selected: boolean;
}

export interface TallyVoucherDraft {
  voucher_type: string;
  date: string;
  number: string;
  party_name: string;
  narration: string;
  kind: 'invoice' | 'payment' | 'unsupported';
  doc_type: string;
  payment_type: string;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
  lines: Array<{ item_name: string; qty: number; rate: number; taxable_value: number }>;
  warnings: string[];
  duplicate: string | null;
  selected: boolean;
}

export interface TallyImportParseResult {
  ledgers: TallyLedgerDraft[];
  stock_items: TallyStockItemDraft[];
  vouchers: TallyVoucherDraft[];
  summary: { ledgers: number; stock_items: number; vouchers: number; unsupported: number; duplicates: number };
}

export interface SettlementRow {
  row_no: number;
  order_id: string;
  doc_type: 'sale' | 'credit_note';
  date: string;
  item_name: string;
  hsn_sac: string;
  qty: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  gst_rate: number;
  total: number;
  fees: number;
  tcs: number;
  tds: number;
  net_payout: number | null;
  place_of_supply: string;
  buyer_gstin: string;
  warnings: string[];
  duplicate: string | null;
  selected: boolean;
}

export interface SettlementParseResult {
  needs_mapping: boolean;
  mapping_source: string;
  headers: string[];
  sample_rows: string[][];
  mapping: Record<string, string>;
  missing?: string[];
  rows: SettlementRow[];
  summary?: {
    row_count: number;
    duplicate_count: number;
    total_sales: number;
    total_fees: number;
    total_tcs: number;
    total_tds: number;
  };
  warnings: string[];
}

export interface DueDateEvent {
  type: string;
  label: string;
  period_label: string;
  due_date: string;
  days_left: number;
  status: 'overdue' | 'due_soon' | 'upcoming';
  detail: string;
}

export interface ClientDashboardRow {
  company_id: number;
  company_name: string;
  gstin: string;
  registration_type: string;
  gst_filing_frequency: string;
  period: string;
  voucher_count: number;
  net_gst_payable: number;
  gstr1_status: string;
  gstr3b_status: string;
  recon2b_status: string;
  docs_pending: string[];
  open_notices: number;
  overdue_notices: number;
  next_due: DueDateEvent | null;
  overdue_dues: DueDateEvent[];
  pending_work: string[];
}

export interface ChecklistItem {
  doc_key: string;
  label: string;
  status: 'received' | 'pending' | 'na';
  note: string;
}

export interface GstrCheckIssue {
  code: string;
  severity: 'fail' | 'warn';
  invoice_no: string;
  detail: string;
}

export interface NoticeRecord {
  id: number;
  company_id: number;
  notice_type: string;
  reference_no: string;
  section: string;
  period: string;
  issue_date: string;
  due_date: string;
  amount: number;
  status: 'open' | 'replied' | 'hearing' | 'closed';
  notes: string;
  overdue?: boolean;
}

export interface TdsCredit {
  id?: number;
  row_no: number;
  deductor_name: string;
  deductor_tan: string;
  section: string;
  credit_date: string;
  amount_paid: number;
  tds_amount: number;
  warnings: string[];
  duplicate: string | null;
  selected: boolean;
}

export interface TdsParseResult {
  needs_mapping: boolean;
  mapping_source: string;
  headers: string[];
  sample_rows: string[][];
  mapping: Record<string, string>;
  missing?: string[];
  credits: TdsCredit[];
  summary?: { credit_count: number; total_tds: number; duplicate_count: number };
  warnings: string[];
}

export interface TdsMatchResult {
  rows: Array<{ credit: TdsCredit; status: 'matched' | 'possible' | 'unmatched'; matched_ref: string; detail: string }>;
  summary: { total_credits: number; total_tds: number; matched: number; possible: number; unmatched: number; unmatched_tds: number };
}

export interface SmartWarning {
  code: string;
  severity: 'warn' | 'info';
  title: string;
  detail: string;
  date: string;
  amount: number;
}

export interface MonthEndItem {
  key: string;
  label: string;
  status: 'done' | 'pending' | 'warn';
  detail: string;
}

export interface SmartChecksResult {
  cash_warnings: SmartWarning[];
  cheque_bounces: SmartWarning[];
  withdrawal_warnings: SmartWarning[];
  month_end: MonthEndItem[];
  note: string;
}

// --- TallyPrime direct push / bill photo OCR / document collection ---
export type TallyPushStatus = 'ok' | 'tally_off' | 'http_error' | 'tally_error' | 'invalid_url' | 'invalid_xml' | 'nothing_to_push';

export interface TallyTestResult {
  ok: boolean;
  status: TallyPushStatus;
  url: string;
  http_status: number | null;
  companies: string[];
  line_errors: string[];
  message: string;
  error_code: string;
}

export interface TallyPushResult {
  ok: boolean;
  status: TallyPushStatus;
  kind: 'masters' | 'vouchers' | 'combined';
  tally_company: string;
  url: string;
  sent: { parties: number; items: number; invoices: number; payments: number; vouchers: number };
  counts: {
    created: number;
    altered: number;
    deleted: number;
    ignored: number;
    cancelled: number;
    errors: number;
    exceptions: number;
    last_vch_id: string;
  };
  line_errors: string[];
  error_code: string;
  http_status: number | null;
  message: string;
}

export interface BillOcrFields {
  party_name: string | null;
  party_gstin: string | null;
  invoice_no: string | null;
  invoice_date: string | null;
  taxable_value: number | null;
  cgst: number | null;
  sgst: number | null;
  igst: number | null;
  cess: number | null;
  total_tax: number | null;
  gst_rate: number | null;
  grand_total: number | null;
  items: Array<{ item_name: string; hsn_sac: string; qty: number; rate: number; gst_rate: number; amount: number }>;
  warnings: string[];
  confidence: number;
}

export interface BillOcrResult {
  company_id: number;
  file_name: string;
  status: 'ok' | 'unreadable' | 'needs_ocr';
  engine: string;
  raw_text: string;
  ocr_confidence: number | null;
  fields: BillOcrFields | null;
  message?: string;
}

export type DocCollectionStatus = 'pending' | 'received' | 'not_applicable';

export interface DocCollectionItem {
  client_id: number;
  client_name: string;
  phone: string | null;
  period: string;
  doc_type: string;
  label: string;
  status: DocCollectionStatus;
  received_date: string | null;
  note: string;
  due_date: string | null;
}

export interface DocCollectionSummary {
  total: number;
  applicable: number;
  received: number;
  pending: number;
  not_applicable: number;
  completion_pct: number;
  is_complete: boolean;
}

export interface DocCollectionResult {
  company_id: number;
  company_name: string;
  period: string;
  period_label: string;
  due_date: string | null;
  phone: string;
  items: DocCollectionItem[];
  summary: DocCollectionSummary;
  whatsapp: { message: string; link: string | null; phone_error: string | null; delivery_mode: string };
  auto_send_note: string;
}

export interface DocCollectionReminder {
  client_id: number;
  client_name: string;
  phone: string | null;
  period: string;
  due_date: string;
  remind_date: string;
  days_left: number;
  is_overdue: boolean;
  pending_labels: string[];
  summary: DocCollectionSummary;
  message: string;
  whatsapp_link: string | null;
  phone_error: string | null;
  delivery_mode: string;
}

export interface DocCollectionClientSummary extends DocCollectionSummary {
  client_id: number;
  client_name: string;
  period: string;
  due_date: string | null;
  pending_labels: string[];
  phone: string;
  whatsapp_link: string | null;
  whatsapp_message: string;
  phone_error: string | null;
}

export interface DocCollectionRemindersResult {
  today: string;
  period: string;
  period_label: string;
  reminders: DocCollectionReminder[];
  clients: DocCollectionClientSummary[];
  delivery_mode: string;
  auto_send_note: string;
}
