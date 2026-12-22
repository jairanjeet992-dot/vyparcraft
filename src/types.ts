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
  };
  trial_balance: Array<{ account: string; debit: number; credit: number }>;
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
