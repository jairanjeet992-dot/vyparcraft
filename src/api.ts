import type {
  AppUser,
  AuditTrail,
  BankAccount,
  BankStatementEntry,
  CaClientPortfolioRow,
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
    throw new Error(err.error || 'Request failed');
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
  bulkImportInvoices: (company_id: number, csv: string) =>
    request<{ imported: number; skipped: string[] }>('/api/ca/bulk-import-invoices', {
      method: 'POST',
      body: JSON.stringify({ company_id, csv }),
    }),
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

export function setDisplayCurrency(currency: CurrencyCode) {
  activeCurrency = currency;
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
    const rawDec = Number(localStorage.getItem('vyparcraft_decimals'));
    if (localStorage.getItem('vyparcraft_decimals') !== null && Number.isFinite(rawDec)) {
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
