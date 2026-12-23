import type {
  AppUser,
  AuditTrail,
  BankAccount,
  BankColumnMapping,
  BankImportParseResult,
  BankImportPostResult,
  BankImportRow,
  BankImportSession,
  BankStatementEntry,
  BillDocumentResult,
  BillImportParseResult,
  BillOcrResult,
  DocCollectionRemindersResult,
  DocCollectionResult,
  DocCollectionStatus,
  CaClientPortfolioRow,
  ChecklistItem,
  ClientDashboardRow,
  DueDateEvent,
  GstrCheckIssue,
  NoticeRecord,
  EinvoiceQrResult,
  RegisterBill,
  SmartChecksResult,
  TdsCredit,
  TdsMatchResult,
  TdsParseResult,
  SettlementParseResult,
  SettlementRow,
  TallyImportParseResult,
  TallyPushResult,
  TallyTestResult,
  TallyLedgerDraft,
  TallyStockItemDraft,
  TallyVoucherDraft,
  CashAdjustment,
  ChequeRecord,
  Company,
  Estimate,
  Expense,
  FinancialReportData,
  GstReturnSummary,
  GstScrutinyCheck,
  FixedAsset,
  Gstr2bMatchRow,
  Invoice,
  InvoiceItemInput,
  Item,
  ItemBatch,
  LedgerRule,
  LoanAccount,
  LoyaltyPartySummary,
  LoyaltyTxn,
  ManufacturingOrder,
  OcrParsedBill,
  OtherIncome,
  Party,
  PartyLedgerEntry,
  Payment,
  ServiceReminder,
  StockTransfer,
} from './types';

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    const e = new Error(err.error || 'Request failed') as Error & { code?: string };
    if (err.code) e.code = err.code;
    throw e;
  }
  return res.json();
}

export const api = {
  getStates: () => request<Array<{ code: string; name: string }>>('/api/states'),
  getCompanies: () => request<Company[]>('/api/companies'),
  createCompany: (data: Partial<Company>) =>
    request<Company>('/api/companies', { method: 'POST', body: JSON.stringify(data) }),
  updateCompany: (id: number, data: Partial<Company>) =>
    request<Company>(`/api/companies/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  loadDemoData: () => request<Company>('/api/demo-data', { method: 'POST', body: JSON.stringify({}) }),

  getParties: (companyId: number) => request<Party[]>(`/api/parties?companyId=${companyId}`),
  createParty: (data: Partial<Party>) =>
    request<Party>('/api/parties', { method: 'POST', body: JSON.stringify(data) }),
  deleteParty: (id: number) => request<{ ok: boolean }>(`/api/parties/${id}`, { method: 'DELETE' }),

  getItems: (companyId: number) => request<Item[]>(`/api/items?companyId=${companyId}`),
  createItem: (data: Partial<Item>) =>
    request<Item>('/api/items', { method: 'POST', body: JSON.stringify(data) }),
  adjustStock: (id: number, delta: number) =>
    request<Item>(`/api/items/${id}/adjust-stock`, { method: 'POST', body: JSON.stringify({ delta }) }),

  getInvoices: (companyId: number) => request<Invoice[]>(`/api/invoices?companyId=${companyId}`),
  createInvoice: (data: {
    company_id: number;
    invoice_no: string;
    doc_type: string;
    invoice_date: string;
    party_id: number;
    place_of_supply: string;
    status: string;
    notes: string;
    additional_charges?: number;
    orig_invoice_no?: string;
    orig_invoice_date?: string;
    eway_bill_no?: string;
    meta_json?: string;
    round_off_enabled?: boolean;
    items: InvoiceItemInput[];
  }) => request<Invoice>('/api/invoices', { method: 'POST', body: JSON.stringify(data) }),
  updateInvoiceStatus: (id: number, status: string) =>
    request<Invoice>(`/api/invoices/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  getEInvoiceJson: (id: number) =>
    request<{ filename: string; einvoice_json: Record<string, unknown> }>(`/api/invoices/${id}/einvoice-json`),
  saveManualIrn: (id: number, data: { irn: string; ack_no: string; ack_date?: string; signed_qr?: string }) =>
    request<Invoice>(`/api/invoices/${id}/einvoice-manual`, { method: 'POST', body: JSON.stringify(data) }),
  saveManualEwayBill: (id: number, data: { eway_bill_no: string; eway_valid_until?: string }) =>
    request<Invoice>(`/api/invoices/${id}/ewaybill-manual`, { method: 'POST', body: JSON.stringify(data) }),
  cancelInvoice: (id: number) =>
    request<{ ok: boolean }>(`/api/invoices/${id}/cancel`, { method: 'POST' }),

  getGstReturns: (companyId: number, period: string) =>
    request<GstReturnSummary>(`/api/gst-returns?companyId=${companyId}&period=${period}`),
  getAuditTrails: (companyId: number) => request<AuditTrail[]>(`/api/audit-trails?companyId=${companyId}`),

  getPartyLedger: (partyId: number) =>
    request<{ party: Party; ledger: PartyLedgerEntry[]; closing_balance: number }>(`/api/parties/${partyId}/ledger`),

  getPayments: (companyId: number) => request<Payment[]>(`/api/payments?companyId=${companyId}`),
  createPayment: (data: Partial<Payment>) =>
    request<Payment>('/api/payments', { method: 'POST', body: JSON.stringify(data) }),

  getExpenses: (companyId: number) => request<Expense[]>(`/api/expenses?companyId=${companyId}`),
  createExpense: (data: Partial<Expense>) =>
    request<Expense>('/api/expenses', { method: 'POST', body: JSON.stringify(data) }),
  deleteExpense: (id: number) => request<{ ok: boolean }>(`/api/expenses/${id}`, { method: 'DELETE' }),

  getFixedAssets: (companyId: number) => request<FixedAsset[]>(`/api/fixed-assets?companyId=${companyId}`),
  createFixedAsset: (data: Partial<FixedAsset>) =>
    request<FixedAsset>('/api/fixed-assets', { method: 'POST', body: JSON.stringify(data) }),
  deleteFixedAsset: (id: number) => request<{ ok: boolean }>(`/api/fixed-assets/${id}`, { method: 'DELETE' }),

  getOtherIncomes: (companyId: number) => request<OtherIncome[]>(`/api/other-incomes?companyId=${companyId}`),
  createOtherIncome: (data: Partial<OtherIncome>) =>
    request<OtherIncome>('/api/other-incomes', { method: 'POST', body: JSON.stringify(data) }),
  deleteOtherIncome: (id: number) => request<{ ok: boolean }>(`/api/other-incomes/${id}`, { method: 'DELETE' }),

  getCashAdjustments: (companyId: number) => request<CashAdjustment[]>(`/api/cash-adjustments?companyId=${companyId}`),
  createCashAdjustment: (data: Partial<CashAdjustment>) =>
    request<CashAdjustment>('/api/cash-adjustments', { method: 'POST', body: JSON.stringify(data) }),

  getLedgerRules: (companyId: number) => request<LedgerRule[]>(`/api/ledger-rules?companyId=${companyId}`),
  createLedgerRule: (data: Partial<LedgerRule>) =>
    request<LedgerRule>('/api/ledger-rules', { method: 'POST', body: JSON.stringify(data) }),
  deleteLedgerRule: (id: number) => request<{ ok: boolean }>(`/api/ledger-rules/${id}`, { method: 'DELETE' }),

  getServiceReminders: (companyId: number) => request<ServiceReminder[]>(`/api/service-reminders?companyId=${companyId}`),
  createServiceReminder: (data: Partial<ServiceReminder>) =>
    request<ServiceReminder>('/api/service-reminders', { method: 'POST', body: JSON.stringify(data) }),
  updateServiceReminderStatus: (id: number, status: ServiceReminder['status']) =>
    request<{ ok: boolean }>(`/api/service-reminders/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  deleteServiceReminder: (id: number) => request<{ ok: boolean }>(`/api/service-reminders/${id}`, { method: 'DELETE' }),

  getLoyalty: (companyId: number) =>
    request<{ summary: LoyaltyPartySummary[]; txns: LoyaltyTxn[] }>(`/api/loyalty?companyId=${companyId}`),
  createLoyaltyTxn: (data: Partial<LoyaltyTxn>) =>
    request<LoyaltyTxn>('/api/loyalty', { method: 'POST', body: JSON.stringify(data) }),

  getEstimates: (companyId: number) => request<Estimate[]>(`/api/estimates?companyId=${companyId}`),
  createEstimate: (data: Partial<Estimate>) =>
    request<Estimate>('/api/estimates', { method: 'POST', body: JSON.stringify(data) }),
  convertEstimate: (id: number) =>
    request<{ invoice_id: number; invoice_no: string }>(`/api/estimates/${id}/convert`, { method: 'POST' }),
  convertInvoiceToReturn: (id: number) =>
    request<Invoice>(`/api/invoices/${id}/convert-return`, { method: 'POST' }),

  reconcileGstr2b: (companyId: number, period: string, portalBills: Array<{ invoice_no: string; supplier_gstin: string; taxable_value: number; tax: number }>) =>
    request<{ rows: Gstr2bMatchRow[]; summary: { matched: number; mismatch: number; missing_in_books: number; missing_in_2b: number } }>(
      '/api/gstr2b/reconcile',
      { method: 'POST', body: JSON.stringify({ company_id: companyId, period, portal_bills: portalBills }) },
    ),

  runGstRecon: (data: {
    company_id: number;
    company_gstin?: string;
    mode?: import('../server/gstRecon').ReconMode;
    period_from?: string;
    period_to?: string;
    portal_docs?: import('../server/gstRecon').ReconDoc[];
    book_docs?: import('../server/gstRecon').ReconDoc[];
    gstr2a_docs?: import('../server/gstRecon').ReconDoc[];
    gstr2b_docs?: import('../server/gstRecon').ReconDoc[];
    use_vyparcraft_books?: boolean;
    carry_forward?: import('../server/gstRecon').ReconDoc[];
    carry_forward_from?: string;
    tolerance?: number;
    ignore_amount_diff?: boolean;
    ignore_date_diff?: boolean;
    date_tolerance_days?: number;
    clean_invoice_no?: boolean;
    strip_fy_suffix?: boolean;
    pan_level_match?: boolean;
    suggest_matches?: boolean;
  }) =>
    request<import('../server/gstRecon').ReconResult>('/api/gst-recon/run', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  listReconSessions: (companyId: number) =>
    request<Array<{ id: number; name: string; period_from: string; period_to: string; updated_at: string }>>(
      `/api/gst-recon/sessions?companyId=${companyId}`,
    ),
  getReconSession: (id: number, companyId?: number) =>
    request<{ id: number; name: string; period_from: string; period_to: string; payload: Record<string, unknown> }>(
      `/api/gst-recon/sessions/${id}${companyId ? `?companyId=${companyId}` : ''}`,
    ),
  saveReconSession: (data: {
    id?: number;
    company_id: number;
    name: string;
    period_from?: string;
    period_to?: string;
    payload: unknown;
  }) => request<{ id: number }>('/api/gst-recon/sessions', { method: 'POST', body: JSON.stringify(data) }),
  deleteReconSession: (id: number, companyId?: number) =>
    request<{ ok: boolean }>(`/api/gst-recon/sessions/${id}${companyId ? `?companyId=${companyId}` : ''}`, {
      method: 'DELETE',
    }),

  exportReconExcel: async (data: {
    company_id: number;
    company_name?: string;
    company_gstin?: string;
    kind: 'full' | 'mismatches' | 'vendor' | 'all_vendors';
    vendor_gstin?: string;
    result: import('../server/gstRecon').ReconResult;
    manual?: Record<string, 'matched' | 'unmatched'>;
    period_from?: string;
    period_to?: string;
    source_type?: string;
  }): Promise<{ blob: Blob; filename: string }> => {
    const res = await fetch('/api/gst-recon/export.xlsx', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(err.error || 'Excel export failed');
    }
    const disposition = res.headers.get('Content-Disposition') || '';
    const filename = disposition.match(/filename="([^"]+)"/)?.[1] || 'gst-recon.xlsx';
    return { blob: await res.blob(), filename };
  },
  downloadVendorEmailTemplate: async (
    vendors: Array<{ supplier_gstin: string; supplier_name: string; email?: string }>,
  ): Promise<{ blob: Blob; filename: string }> => {
    const res = await fetch('/api/gst-recon/vendor-emails/template.xlsx', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vendors }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(err.error || 'Template download failed');
    }
    return { blob: await res.blob(), filename: 'vendor-emails-template.xlsx' };
  },
  importVendorEmails: (companyId: number, entries: Array<{ supplier_gstin: string; email: string }>) =>
    request<{ ok: boolean; imported: number; skipped: number; vendor_emails: Record<string, string> }>(
      '/api/gst-recon/vendor-emails/import',
      { method: 'POST', body: JSON.stringify({ company_id: companyId, entries }) },
    ),
  getReconEmailSettings: (companyId: number) =>
    request<{
      presets: Record<string, { label: string; host?: string; port?: number; security?: string; note: string }>;
      settings: {
        host: string;
        port: number;
        security: 'starttls' | 'tls' | 'none';
        username: string;
        password: string;
        has_password: boolean;
        from_name: string;
        from_email: string;
      } | null;
      vendor_emails: Record<string, string>;
    }>(`/api/gst-recon/email-settings?companyId=${companyId}`),
  saveReconEmailSettings: (data: {
    company_id: number;
    host: string;
    port: number;
    security: 'starttls' | 'tls' | 'none';
    username: string;
    password: string;
    from_name: string;
    from_email: string;
  }) =>
    request<{ ok: boolean; has_password: boolean }>('/api/gst-recon/email-settings', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  testReconEmail: (companyId: number, to?: string) =>
    request<{ ok: boolean; to: string }>('/api/gst-recon/email-test', {
      method: 'POST',
      body: JSON.stringify({ company_id: companyId, to }),
    }),
  sendVendorEmails: (data: {
    company_id: number;
    result: import('../server/gstRecon').ReconResult;
    manual?: Record<string, 'matched' | 'unmatched'>;
    period_from?: string;
    period_to?: string;
    source_type?: string;
    vendors: Array<{ supplier_gstin: string; email: string }>;
  }) =>
    request<{
      ok: boolean;
      sent: number;
      failed: number;
      outcomes: Array<{ supplier_gstin: string; email: string; ok: boolean; error?: string }>;
    }>('/api/gst-recon/send-vendor-emails', { method: 'POST', body: JSON.stringify(data) }),

  getUsers: (companyId: number) => request<AppUser[]>(`/api/users?companyId=${companyId}`),
  createUser: (data: Partial<AppUser>) =>
    request<AppUser>('/api/users', { method: 'POST', body: JSON.stringify(data) }),
  deleteUser: (id: number) => request<{ ok: boolean }>(`/api/users/${id}`, { method: 'DELETE' }),

  getFinancialReports: (companyId: number) =>
    request<FinancialReportData>(`/api/reports/financial?companyId=${companyId}`),

  getBankAccounts: (companyId: number) => request<BankAccount[]>(`/api/bank-accounts?companyId=${companyId}`),
  createBankAccount: (data: Partial<BankAccount>) =>
    request<BankAccount>('/api/bank-accounts', { method: 'POST', body: JSON.stringify(data) }),

  getCheques: (companyId: number) => request<ChequeRecord[]>(`/api/cheques?companyId=${companyId}`),
  createCheque: (data: Partial<ChequeRecord>) =>
    request<ChequeRecord>('/api/cheques', { method: 'POST', body: JSON.stringify(data) }),
  updateChequeStatus: (id: number, status: string) =>
    request<ChequeRecord>(`/api/cheques/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) }),

  getLoans: (companyId: number) => request<LoanAccount[]>(`/api/loans?companyId=${companyId}`),
  createLoan: (data: Partial<LoanAccount>) =>
    request<LoanAccount>('/api/loans', { method: 'POST', body: JSON.stringify(data) }),

  getBatches: (companyId: number) => request<ItemBatch[]>(`/api/batches?companyId=${companyId}`),
  createBatch: (data: Partial<ItemBatch>) =>
    request<ItemBatch>('/api/batches', { method: 'POST', body: JSON.stringify(data) }),

  getStockTransfers: (companyId: number) => request<StockTransfer[]>(`/api/stock-transfers?companyId=${companyId}`),
  createStockTransfer: (data: Partial<StockTransfer>) =>
    request<StockTransfer>('/api/stock-transfers', { method: 'POST', body: JSON.stringify(data) }),

  getManufacturing: (companyId: number) => request<ManufacturingOrder[]>(`/api/manufacturing?companyId=${companyId}`),
  createManufacturing: (data: Partial<ManufacturingOrder>) =>
    request<ManufacturingOrder>('/api/manufacturing', { method: 'POST', body: JSON.stringify(data) }),

  parseOcrBill: (text: string) =>
    request<OcrParsedBill>(
      '/api/ocr/parse-bill',
      { method: 'POST', body: JSON.stringify({ text }) },
    ),
  parseOcrFile: (filename: string, mime_type: string, base64: string) =>
    request<OcrParsedBill>(
      '/api/ocr/parse-file',
      { method: 'POST', body: JSON.stringify({ filename, mime_type, base64 }) },
    ),

  getCaPortfolio: (period: string) => request<CaClientPortfolioRow[]>(`/api/ca/portfolio?period=${period}`),
  updateCaCompliance: (data: Partial<CaClientPortfolioRow> & { company_id: number; period: string }) =>
    request<{ ok: boolean }>('/api/ca/compliance', { method: 'PUT', body: JSON.stringify(data) }),
  getGstScrutiny: (companyId: number, period: string) =>
    request<{ score: number; checks: GstScrutinyCheck[] }>(`/api/ca/scrutiny?companyId=${companyId}&period=${period}`),
  parseBankStatement: (csv: string, companyId?: number) =>
    request<{ entries: BankStatementEntry[] }>('/api/ca/bank-parse', {
      method: 'POST',
      body: JSON.stringify({ csv, company_id: companyId }),
    }),
  parseBankPdf: (dataUrl: string, fileName: string, companyId?: number) =>
    request<{ entries: BankStatementEntry[]; csv: string; raw_text: string }>('/api/ca/bank-parse-pdf', {
      method: 'POST',
      body: JSON.stringify({ dataUrl, fileName, company_id: companyId }),
    }),
  pushBankStatement: (company_id: number, bank_account_id: number | null, entries: BankStatementEntry[]) =>
    request<{ pushed: number; bank_delta: number }>('/api/ca/bank-push', {
      method: 'POST',
      body: JSON.stringify({ company_id, bank_account_id, entries }),
    }),

  // Bank Statement Import (generic multi-format, review before post)
  parseBankImport: (data: {
    company_id: number;
    bank_account_id?: number | null;
    bank_name?: string;
    file_name: string;
    data_base64: string;
    password?: string;
    mapping?: BankColumnMapping;
    save_mapping?: boolean;
    session_id?: number | null;
  }) =>
    request<BankImportParseResult>('/api/bank-import/parse', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  postBankImport: (data: {
    company_id: number;
    session_id: number;
    bank_account_id?: number | null;
    rows: BankImportRow[];
  }) =>
    request<BankImportPostResult>('/api/bank-import/post', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  getBankImportHistory: (companyId: number) =>
    request<BankImportSession[]>(`/api/bank-import/history?companyId=${companyId}`),
  getBankImportSession: (companyId: number, id: number) =>
    request<BankImportSession>(`/api/bank-import/history/${id}?companyId=${companyId}`),
  bulkImportInvoices: (company_id: number, csv: string) =>
    request<{ imported: number; skipped: string[] }>('/api/ca/bulk-import-invoices', {
      method: 'POST',
      body: JSON.stringify({ company_id, csv }),
    }),
  // Accountant automation Phase 2: bill/register import (review before post)
  parseBillRegister: (data: {
    company_id: number;
    doc_type: 'sale' | 'purchase';
    file_name: string;
    data_base64: string;
    mapping?: Record<string, string>;
    save_mapping?: boolean;
    source_name?: string;
  }) => request<BillImportParseResult>('/api/bill-import/parse', { method: 'POST', body: JSON.stringify(data) }),
  postBillRegister: (company_id: number, bills: RegisterBill[]) =>
    request<{ posted: number; skipped: string[] }>('/api/bill-import/post', {
      method: 'POST',
      body: JSON.stringify({ company_id, bills }),
    }),
  parseBillDocument: (file_name: string, data_base64: string, password?: string) =>
    request<BillDocumentResult>('/api/bill-import/parse-document', {
      method: 'POST',
      body: JSON.stringify({ file_name, data_base64, password }),
    }),
  parseEinvoiceQr: (text: string) =>
    request<EinvoiceQrResult>('/api/bill-import/parse-qr', { method: 'POST', body: JSON.stringify({ text }) }),
  getOcrStatus: () =>
    request<{ photo_ocr_available: boolean; engine: string; message: string }>('/api/bill-import/ocr-status'),
  // Bill photo OCR: returns review fields only — nothing is posted.
  ocrBillPhoto: (company_id: number, file_name: string, file_base64: string) =>
    request<BillOcrResult>('/api/bill-ocr', {
      method: 'POST',
      body: JSON.stringify({ company_id, file_name, file_base64 }),
    }),
  // Accountant automation Phase 3: Tally + e-commerce settlement
  tallyExportUrl: (companyId: number, kind: 'masters' | 'vouchers' | 'both') =>
    `/api/tally/export?companyId=${companyId}&kind=${kind}`,
  // TallyPrime direct push (HTTP XML). Tally-off etc. come back as
  // ok:false + status, not as thrown errors, so the UI can show them.
  testTallyConnection: (url: string) =>
    request<TallyTestResult>('/api/tally/test', { method: 'POST', body: JSON.stringify({ url }) }),
  pushToTally: (data: {
    company_id: number;
    url: string;
    tally_company: string;
    kind: 'masters' | 'vouchers' | 'combined';
    from?: string;
    to?: string;
  }) => request<TallyPushResult>('/api/tally/push', { method: 'POST', body: JSON.stringify(data) }),
  parseTallyImport: (company_id: number, data_base64?: string, xml_text?: string) =>
    request<TallyImportParseResult>('/api/tally/import/parse', {
      method: 'POST',
      body: JSON.stringify({ company_id, data_base64, xml_text }),
    }),
  postTallyImport: (
    company_id: number,
    ledgers: TallyLedgerDraft[],
    stock_items: TallyStockItemDraft[],
    vouchers: TallyVoucherDraft[],
  ) =>
    request<{ parties_created: number; items_created: number; invoices_posted: number; payments_posted: number; skipped: string[] }>(
      '/api/tally/import/post',
      { method: 'POST', body: JSON.stringify({ company_id, ledgers, stock_items, vouchers }) },
    ),
  parseSettlement: (data: {
    company_id: number;
    marketplace: string;
    file_name: string;
    data_base64: string;
    mapping?: Record<string, string>;
    save_mapping?: boolean;
    amounts_include_tax?: boolean;
  }) => request<SettlementParseResult>('/api/ecommerce/parse', { method: 'POST', body: JSON.stringify(data) }),
  postSettlement: (company_id: number, marketplace: string, rows: SettlementRow[]) =>
    request<{ posted: number; fee_expenses: number; skipped: string[] }>('/api/ecommerce/post', {
      method: 'POST',
      body: JSON.stringify({ company_id, marketplace, rows }),
    }),
  // Accountant automation Phase 4: CA practice tools
  getClientDashboard: (period: string) =>
    request<{ period: string; today: string; rows: ClientDashboardRow[] }>(`/api/ca/dashboard?period=${period}`),
  getDueDates: (companyId: number) =>
    request<{
      settings: { registration_type: string; gst_filing_frequency: string; tds_enabled: boolean; advance_tax_applicable: boolean };
      due_dates: DueDateEvent[];
      note: string;
    }>(`/api/ca/due-dates?companyId=${companyId}&months=4`),
  updateCaCompanySettings: (data: {
    company_id: number;
    gst_filing_frequency?: string;
    tds_enabled?: boolean;
    advance_tax_applicable?: boolean;
  }) => request<{ ok: boolean }>('/api/ca/company-settings', { method: 'PUT', body: JSON.stringify(data) }),
  getChecklist: (companyId: number, period: string) =>
    request<{ items: ChecklistItem[]; period_label: string }>(`/api/ca/checklist?companyId=${companyId}&period=${period}`),
  updateChecklist: (company_id: number, period: string, items: ChecklistItem[]) =>
    request<{ items: ChecklistItem[] }>('/api/ca/checklist', {
      method: 'PUT',
      body: JSON.stringify({ company_id, period, items }),
    }),
  // Document collection: checklist + WhatsApp one-click reminders.
  // Nothing is auto-sent; links open WhatsApp with the message ready.
  getDocCollection: (companyId: number, period: string) =>
    request<DocCollectionResult>(`/api/doc-collection?company_id=${companyId}&period=${period}`),
  saveDocCollection: (data: { company_id: number; period: string; due_date?: string | null; phone?: string }) =>
    request<DocCollectionResult>('/api/doc-collection', { method: 'POST', body: JSON.stringify(data) }),
  updateDocCollectionStatus: (data: {
    company_id: number;
    period: string;
    doc_type: string;
    status: DocCollectionStatus;
    received_date?: string;
    note?: string;
  }) => request<DocCollectionResult>('/api/doc-collection/status', { method: 'POST', body: JSON.stringify(data) }),
  getDocCollectionReminders: (period: string) =>
    request<DocCollectionRemindersResult>(`/api/doc-collection/reminders/today?period=${period}`),
  getDocRequestTemplate: (companyId: number, period: string) =>
    request<{ pending: string[]; text: string; note: string }>(
      `/api/ca/doc-request-template?companyId=${companyId}&period=${period}`,
    ),
  getGstrValidation: (companyId: number, period: string) =>
    request<{ issues: GstrCheckIssue[]; summary: { fail: number; warn: number; checked: number }; score: number }>(
      `/api/ca/gstr-validation?companyId=${companyId}&period=${period}`,
    ),
  getNotices: (companyId: number) => request<NoticeRecord[]>(`/api/ca/notices?companyId=${companyId}`),
  createNotice: (data: Partial<NoticeRecord> & { company_id: number }) =>
    request<NoticeRecord>('/api/ca/notices', { method: 'POST', body: JSON.stringify(data) }),
  updateNotice: (id: number, data: Partial<NoticeRecord> & { company_id: number }) =>
    request<NoticeRecord>(`/api/ca/notices/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteNotice: (id: number, companyId: number) =>
    request<{ ok: boolean }>(`/api/ca/notices/${id}?companyId=${companyId}`, { method: 'DELETE' }),
  // Accountant automation Phase 5: smart checks
  parseTdsSheet: (data: {
    company_id: number;
    file_name: string;
    data_base64: string;
    mapping?: Record<string, string>;
    save_mapping?: boolean;
  }) => request<TdsParseResult>('/api/smart-checks/tds-parse', { method: 'POST', body: JSON.stringify(data) }),
  postTdsCredits: (company_id: number, fy: string, source: string, credits: TdsCredit[]) =>
    request<{ saved: number; skipped: number }>('/api/smart-checks/tds-post', {
      method: 'POST',
      body: JSON.stringify({ company_id, fy, source, credits }),
    }),
  getTdsMatch: (companyId: number, fy: string) =>
    request<TdsMatchResult>(`/api/smart-checks/tds-match?companyId=${companyId}&fy=${encodeURIComponent(fy)}`),
  getSmartChecks: (companyId: number, period: string) =>
    request<SmartChecksResult>(`/api/smart-checks?companyId=${companyId}&period=${period}`),
  askTaxAssistant: (company_id: number, period: string, question: string) =>
    request<{ answer: string; health_score: number }>('/api/ca/tax-assistant', {
      method: 'POST',
      body: JSON.stringify({ company_id, period, question }),
    }),
  bulkUpdateItems: (
    company_id: number,
    updates: Array<{ id: number; sale_price: number; purchase_price: number; gst_rate: number; min_stock: number }>,
  ) =>
    request<{ updated: number }>('/api/items/bulk-update', {
      method: 'POST',
      body: JSON.stringify({ company_id, updates }),
    }),
  getRecurring: (companyId: number) =>
    request<import('./types').RecurringInvoice[]>(`/api/recurring?companyId=${companyId}`),
  createRecurring: (data: Partial<import('./types').RecurringInvoice>) =>
    request<import('./types').RecurringInvoice>('/api/recurring', { method: 'POST', body: JSON.stringify(data) }),
  deleteRecurring: (id: number) => request<{ ok: boolean }>(`/api/recurring/${id}`, { method: 'DELETE' }),
  generateRecurring: (id: number) =>
    request<{ invoice: Invoice; next_run_date: string }>(`/api/recurring/${id}/generate`, { method: 'POST' }),
};

declare global {
  interface Window {
    vyparcraftDesktop?: {
      platform: string;
      runtime: string;
      savePdf: (defaultName: string) => Promise<{ ok: boolean; filePath?: string; canceled?: boolean; error?: string }>;
      openPath: (targetPath: string) => Promise<string>;
      printPage: () => Promise<boolean>;
      setAutoLaunch: (enabled: boolean) => Promise<boolean>;
      storeGet: (key?: string) => Promise<unknown>;
      storeSet: (key: string, value: unknown) => Promise<boolean>;
    };
  }
}

export type CurrencyCode = 'INR' | 'USD' | 'AED';
let activeCurrency: CurrencyCode = 'INR';
let activeCompanyId: number | null = null;

export function setDisplayCurrency(currency: CurrencyCode) {
  activeCurrency = currency;
}

/** Decimals preference is per-company; App sets this on company switch. */
export function setPrefsCompanyId(companyId: number | null) {
  activeCompanyId = companyId;
}

function getCurrencyRate(code: CurrencyCode): number {
  if (code === 'INR') return 1;
  if (typeof window !== 'undefined') {
    const raw = Number(localStorage.getItem(code === 'USD' ? 'vyparcraft_rate_usd' : 'vyparcraft_rate_aed'));
    if (Number.isFinite(raw) && raw > 0) return 1 / raw;
  }
  return code === 'USD' ? 0.012 : 0.044;
}

export function formatINR(amount: number): string {
  const converted = (amount || 0) * getCurrencyRate(activeCurrency);
  let decimals = 2;
  if (typeof window !== 'undefined') {
    // Per-company decimals first, legacy global key only as fallback.
    const scoped = activeCompanyId ? localStorage.getItem(`vyparcraft_decimals_${activeCompanyId}`) : null;
    const raw = scoped ?? localStorage.getItem('vyparcraft_decimals');
    const rawDec = Number(raw);
    if (raw !== null && Number.isFinite(rawDec)) {
      decimals = Math.min(4, Math.max(0, Math.round(rawDec)));
    }
  }
  return new Intl.NumberFormat(activeCurrency === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency',
    currency: activeCurrency,
    maximumFractionDigits: decimals,
  }).format(converted);
}

/**
 * Escapes CSV cells and neutralizes spreadsheet formula injection (=, +, -, @, tab, CR).
 */
export function csvCell(value: string | number | null | undefined): string {
  const raw = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}
