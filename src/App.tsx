import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, Lock, Plus, RefreshCw, Search, Settings as SettingsIcon } from 'lucide-react';
import { api, setDisplayCurrency, setPrefsCompanyId, type CurrencyCode } from './api';
import { AuditView, SettingsView } from './components/AuditSettingsView';
import { BankingView } from './components/BankingView';
import { BillingView } from './components/BillingView';
import { CaAutomationView } from './components/CaAutomationView';
import { AccountantToolsView } from './components/AccountantToolsView';
import { DashboardView } from './components/DashboardView';
import { EstimatesView } from './components/EstimatesView';
import { GstReturnsView } from './components/GstReturnsView';
import { InventoryAdvView } from './components/InventoryAdvView';
import { ItemsView, PartiesView } from './components/PartiesItemsView';
import { PaymentsExpensesView } from './components/PaymentsExpensesView';
import { ReportsView } from './components/ReportsView';
import { Sidebar, type NavTab } from './components/Sidebar';
import { TaxAssistantView } from './components/TaxAssistantView';
import { getCompanyNumPref } from './utils/appPrefs';
import type {
  AppUser,
  AuditTrail,
  BankAccount,
  ChequeRecord,
  Company,
  Estimate,
  Expense,
  FinancialReportData,
  GstReturnSummary,
  Invoice,
  Item,
  ItemBatch,
  LoanAccount,
  ManufacturingOrder,
  Party,
  Payment,
  StockTransfer,
} from './types';

export function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [states, setStates] = useState<Array<{ code: string; name: string }>>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [activeCompanyId, setActiveCompanyId] = useState<number>(1);
  const [parties, setParties] = useState<Party[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [gstSummary, setGstSummary] = useState<GstReturnSummary | null>(null);
  const [auditTrails, setAuditTrails] = useState<AuditTrail[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [estimates, setEstimates] = useState<Estimate[]>([]);
  const [users, setUsers] = useState<AppUser[]>([]);
  const [finReports, setFinReports] = useState<FinancialReportData | null>(null);
  const [banks, setBanks] = useState<BankAccount[]>([]);
  const [cheques, setCheques] = useState<ChequeRecord[]>([]);
  const [loans, setLoans] = useState<LoanAccount[]>([]);
  const [batches, setBatches] = useState<ItemBatch[]>([]);
  const [transfers, setTransfers] = useState<StockTransfer[]>([]);
  const [mfgOrders, setMfgOrders] = useState<ManufacturingOrder[]>([]);
  const [lang, setLang] = useState<'en' | 'hi'>('en');
  const [currency, setCurrency] = useState<CurrencyCode>('INR');
  const [billingQuickLaunch, setBillingQuickLaunch] = useState<{ docType: 'sale' | 'purchase' | 'credit_note' | 'debit_note'; seq: number; openForm?: boolean; pos?: boolean } | null>(null);
  const [estimateQuickLaunch, setEstimateQuickLaunch] = useState<{ kind: 'estimate' | 'proforma' | 'sale_order' | 'purchase_order' | 'delivery_challan'; seq: number; openForm?: boolean } | null>(null);
  const [paymentsQuickLaunch, setPaymentsQuickLaunch] = useState<{ mode: 'payment_in' | 'payment_out' | 'expenses' | 'reminders'; seq: number; openForm?: boolean } | null>(null);
  const [bankingQuickLaunch, setBankingQuickLaunch] = useState<{ tab: 'banks' | 'cash' | 'cheques' | 'loans'; seq: number; openForm?: boolean } | null>(null);
  const [partiesQuickAddSeq, setPartiesQuickAddSeq] = useState<number>(0);
  const [itemsQuickAddSeq, setItemsQuickAddSeq] = useState<number>(0);
  const [activeSubKey, setActiveSubKey] = useState<string>('');
  const [period, setPeriod] = useState<string>('2026-12');
  const [quickSearch, setQuickSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [passcodeLocked, setPasscodeLocked] = useState<boolean>(() => Boolean(localStorage.getItem('vyparcraft_passcode')));
  const [pinEntry, setPinEntry] = useState('');
  const [pinError, setPinError] = useState('');
  const [reportInitialTab, setReportInitialTab] = useState<string>('sale_invoices');
  const [bankingInitialTab, setBankingInitialTab] = useState<'banks' | 'cash' | 'cheques' | 'loans'>('banks');
  const [showBell, setShowBell] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  setDisplayCurrency(currency);

  const loadAll = useCallback(async (companyId: number, retPeriod: string) => {
    const [pList, iList, invList, gst, trails, payList, expList, estList, userList, fin, bnk, chq, lon, bch, trf, mfg] = await Promise.all([
      api.getParties(companyId),
      api.getItems(companyId),
      api.getInvoices(companyId),
      api.getGstReturns(companyId, retPeriod),
      api.getAuditTrails(companyId),
      api.getPayments(companyId),
      api.getExpenses(companyId),
      api.getEstimates(companyId),
      api.getUsers(companyId),
      api.getFinancialReports(companyId),
      api.getBankAccounts(companyId),
      api.getCheques(companyId),
      api.getLoans(companyId),
      api.getBatches(companyId),
      api.getStockTransfers(companyId),
      api.getManufacturing(companyId),
    ]);
    setParties(pList);
    setItems(iList);
    setInvoices(invList);
    setGstSummary(gst);
    setAuditTrails(trails);
    setPayments(payList);
    setExpenses(expList);
    setEstimates(estList);
    setUsers(userList);
    setFinReports(fin);
    setBanks(bnk);
    setCheques(chq);
    setLoans(lon);
    setBatches(bch);
    setTransfers(trf);
    setMfgOrders(mfg);
  }, []);

  const refreshCompaniesAndData = useCallback(async () => {
    const [stList, compList] = await Promise.all([api.getStates(), api.getCompanies()]);
    setStates(stList);
    setCompanies(compList);
    const id = compList.some((c) => c.id === activeCompanyId) ? activeCompanyId : compList[0]?.id;
    if (id) {
      setActiveCompanyId(id);
      await loadAll(id, period);
    }
    setLoading(false);
  }, [activeCompanyId, loadAll, period]);

  useEffect(() => {
    void refreshCompaniesAndData();
  }, [refreshCompaniesAndData]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'f' || e.key.toLowerCase() === 'k')) {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }
      if (!e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 's') {
        e.preventDefault();
        setBillingQuickLaunch({ docType: 'sale', seq: Date.now() });
        setActiveTab('billing');
      } else if (k === 'p') {
        e.preventDefault();
        setBillingQuickLaunch({ docType: 'purchase', seq: Date.now() });
        setActiveTab('billing');
      } else if (k === 'r') {
        e.preventDefault();
        setActiveTab('reports');
      } else if (k === 'd') {
        e.preventDefault();
        setActiveTab('dashboard');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const activeCompany = companies.find((c) => c.id === activeCompanyId) ?? companies[0] ?? null;

  useEffect(() => {
    setPrefsCompanyId(activeCompanyId);
    const savedZoom = getCompanyNumPref('vyparcraft_zoom', 100, activeCompanyId);
    document.documentElement.style.fontSize = `${Math.max(85, Math.min(125, savedZoom))}%`;
  }, [activeCompanyId]);

  if (loading || !activeCompany) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-600 text-sm">
        Loading VyparCraft...
      </div>
    );
  }

  return (
    <div className="min-h-screen flex bg-slate-50">
      <Sidebar
        activeTab={activeTab}
        activeSubKey={activeSubKey}
        onSelectTab={(tab, subTab, isQuickAdd) => {
          setActiveSubKey(subTab ? `${tab}:${subTab}` : '');
          if (tab === 'banking' && subTab) {
            setBankingInitialTab(subTab as 'banks' | 'cash' | 'cheques' | 'loans');
            setBankingQuickLaunch({ tab: subTab as 'banks' | 'cash' | 'cheques' | 'loans', seq: Date.now(), openForm: Boolean(isQuickAdd) });
          } else if (tab === 'billing') {
            if (subTab === 'pos') {
              setBillingQuickLaunch({ docType: 'sale', seq: Date.now(), pos: true });
            } else if (subTab === 'sale' || subTab === 'purchase' || subTab === 'credit_note' || subTab === 'debit_note') {
              setBillingQuickLaunch({ docType: subTab, seq: Date.now(), openForm: Boolean(isQuickAdd) });
            }
          } else if (tab === 'estimates' && subTab) {
            setEstimateQuickLaunch({ kind: subTab as 'estimate' | 'proforma' | 'sale_order' | 'purchase_order' | 'delivery_challan', seq: Date.now(), openForm: Boolean(isQuickAdd) });
          } else if (tab === 'payments' && subTab) {
            setPaymentsQuickLaunch({ mode: subTab as 'payment_in' | 'payment_out' | 'expenses' | 'reminders', seq: Date.now(), openForm: Boolean(isQuickAdd) });
          } else if (tab === 'parties' && isQuickAdd) {
            setPartiesQuickAddSeq(Date.now());
          } else if (tab === 'items' && isQuickAdd) {
            setItemsQuickAddSeq(Date.now());
          }
          setActiveTab(tab);
        }}
        companies={companies}
        activeCompany={activeCompany}
        onSwitchCompany={(id) => {
          setActiveCompanyId(id);
          void loadAll(id, period);
        }}
        quickSearch={quickSearch}
        onQuickSearchChange={setQuickSearch}
        onQuickSearchSubmit={() => {
          if (!quickSearch.trim()) return;
          const q = quickSearch.toLowerCase();
          if (parties.some((p) => p.name.toLowerCase().includes(q))) setActiveTab('parties');
          else if (items.some((i) => i.name.toLowerCase().includes(q) || i.hsn_sac.includes(q))) setActiveTab('items');
          else if (q.includes('report') || q.includes('profit') || q.includes('balance') || q.includes('trial')) setActiveTab('reports');
          else if (q.includes('gst') || q.includes('gstr')) setActiveTab('returns');
          else setActiveTab('billing');
        }}
        searchInputRef={searchInputRef}
      />

      <div className="flex-1 flex flex-col min-w-0">
        {/* Vyapar-style slim utility menu bar */}
        <div className="no-print bg-white border-b border-slate-200 px-5 py-1.5 flex items-center justify-between text-[11px] text-slate-600">
          <div className="flex items-center gap-4">
            <button type="button" onClick={() => setActiveTab('settings')} className="hover:text-slate-900 font-medium">
              Company
            </button>
            <button type="button" onClick={() => setActiveTab('tax_assistant')} className="hover:text-slate-900 font-medium">
              Help
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('dashboard')}
              title="Shortcuts: Ctrl+F Search | Alt+S Sale | Alt+P Purchase | Alt+R Reports | Alt+D Home"
              className="hover:text-slate-900 font-medium"
            >
              Shortcuts
            </button>
            <button
              type="button"
              onClick={() => void loadAll(activeCompany.id, period)}
              title="Refresh Data"
              className="p-0.5 rounded hover:bg-slate-100 text-slate-500 hover:text-slate-900"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="hidden sm:flex items-center gap-3 text-[11px] text-slate-500">
            <span>Offline SQLite3 • FY 2026-27</span>
            <span className="text-emerald-600 font-medium">● Ready</span>
          </div>
        </div>

        {/* Clean sub-header with Business Name & Quick Action Pills */}
        <header className="no-print bg-white border-b border-slate-200 px-6 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-4 min-w-0">
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              className="flex items-center gap-2 text-left group shrink-0"
              title="Edit Business Name & GSTIN in Settings"
            >
              <span className="w-2 h-2 rounded-full bg-rose-600 inline-block" />
              <span className="font-semibold text-sm text-slate-700 group-hover:text-slate-900">
                {activeCompany.name || 'Enter Business Name'}
              </span>
              {activeCompany.gstin && (
                <span className="hidden xl:inline-block text-[11px] text-slate-400 font-normal">
                  ({activeCompany.gstin})
                </span>
              )}
            </button>
            <div className="hidden md:flex items-center relative w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 pointer-events-none" />
              <input
                value={quickSearch}
                onChange={(e) => setQuickSearch(e.target.value)}
                placeholder="Search Transactions"
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-full text-slate-700 placeholder:opacity-65 focus:outline-none focus:ring-1 focus:ring-rose-500"
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => {
                setBillingQuickLaunch({ docType: 'sale', seq: Date.now() });
                setActiveTab('billing');
              }}
              className="inline-flex items-center gap-1 bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> {lang === 'hi' ? 'बिक्री जोड़ें' : 'Add Sale'}
            </button>
            <button
              onClick={() => {
                setBillingQuickLaunch({ docType: 'purchase', seq: Date.now() });
                setActiveTab('billing');
              }}
              className="inline-flex items-center gap-1 bg-blue-50 hover:bg-blue-100 text-blue-600 border border-blue-200 px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> {lang === 'hi' ? 'खरीद जोड़ें' : 'Add Purchase'}
            </button>
            <button
              onClick={() => {
                setPaymentsQuickLaunch({ mode: 'payment_in', seq: Date.now(), openForm: true });
                setActiveTab('payments');
              }}
              title="Record Payment-In"
              className="inline-flex items-center justify-center w-7 h-7 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-full text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            {localStorage.getItem('vyparcraft_multi_ccy') !== 'false' && (
              <select value={currency} onChange={(e) => setCurrency(e.target.value as CurrencyCode)} className="border border-slate-200 rounded-full px-2.5 py-1 text-xs bg-slate-50">
                <option value="INR">INR ₹</option>
                <option value="USD">USD $</option>
                <option value="AED">AED</option>
              </select>
            )}
            <select value={lang} onChange={(e) => setLang(e.target.value as 'en' | 'hi')} className="border border-slate-200 rounded-full px-2.5 py-1 text-xs bg-slate-50">
              <option value="en">EN</option>
              <option value="hi">हिंदी</option>
            </select>
            {localStorage.getItem('vyparcraft_passcode') && (
              <button
                onClick={() => {
                  setPinEntry('');
                  setPinError('');
                  setPasscodeLocked(true);
                }}
                title="Lock App with 4-Digit Passcode"
                className="inline-flex items-center gap-1 bg-slate-900 hover:bg-slate-800 text-white px-2.5 py-1 rounded-full text-xs font-medium"
              >
                <Lock className="w-3 h-3" /> Lock
              </button>
            )}
            {(() => {
              const unpaidCount = invoices.filter((i) => i.doc_type === 'sale' && i.status === 'posted').length;
              const lowStockCount = items.filter((it) => it.stock_qty <= it.min_stock).length;
              const pendingGst = (gstSummary?.gstr3b.total_net_payable ?? 0) > 0 ? 1 : 0;
              const totalAlerts = unpaidCount + lowStockCount + pendingGst;
              return (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setShowBell((v) => !v)}
                    title="Alerts: Overdue Invoices, Low Stock & GST Filings"
                    className="relative p-1.5 rounded-full text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                  >
                    <Bell className="w-4 h-4" />
                    {totalAlerts > 0 && (
                      <span className="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 rounded-full bg-rose-600 text-white text-[9px] font-bold flex items-center justify-center">
                        {totalAlerts}
                      </span>
                    )}
                  </button>
                  {showBell && (
                    <div className="absolute right-0 mt-2 w-72 bg-white rounded-xl border border-slate-200 shadow-lg z-50 p-3 space-y-2 text-xs">
                      <div className="font-bold text-slate-900 border-b pb-1.5 flex items-center justify-between">
                        <span>Action Alerts ({totalAlerts})</span>
                        <button type="button" onClick={() => setShowBell(false)} className="text-slate-400 hover:text-slate-700">✕</button>
                      </div>
                      <button
                        type="button"
                        onClick={() => { setShowBell(false); setActiveTab('billing'); }}
                        className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-slate-50 flex justify-between"
                      >
                        <span>Unpaid / Overdue Sales</span>
                        <strong className="text-rose-600">{unpaidCount}</strong>
                      </button>
                      <button
                        type="button"
                        onClick={() => { setShowBell(false); setActiveTab('items'); }}
                        className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-slate-50 flex justify-between"
                      >
                        <span>Low Stock Items</span>
                        <strong className="text-amber-600">{lowStockCount}</strong>
                      </button>
                      <button
                        type="button"
                        onClick={() => { setShowBell(false); setActiveTab('returns'); }}
                        className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-slate-50 flex justify-between"
                      >
                        <span>GSTR-3B Net Payable</span>
                        <strong className="text-blue-600">{pendingGst ? 'Due' : 'Nil'}</strong>
                      </button>
                    </div>
                  )}
                </div>
              );
            })()}
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              title="Settings"
              className="p-1.5 rounded-full text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            >
              <SettingsIcon className="w-4 h-4" />
            </button>
          </div>
        </header>

        {passcodeLocked && (
          <div className="fixed inset-0 z-50 bg-slate-900/80 flex items-center justify-center p-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const saved = localStorage.getItem('vyparcraft_passcode') || '';
                if (pinEntry === saved) {
                  setPasscodeLocked(false);
                  setPinEntry('');
                  setPinError('');
                } else {
                  setPinError('Incorrect 4-digit passcode');
                }
              }}
              className="bg-white rounded-xl shadow-xl p-7 w-full max-w-xs space-y-4 text-center"
            >
              <div className="w-11 h-11 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center mx-auto">
                <Lock className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-slate-900 text-lg">Enter your passcode</h3>
                <p className="text-xs text-slate-500 mt-0.5">VyparCraft 4-digit desktop lock</p>
              </div>
              <input
                type="password"
                inputMode="numeric"
                maxLength={4}
                autoFocus
                value={pinEntry}
                onChange={(e) => setPinEntry(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="••••"
                className="w-full text-center tracking-[0.6em] text-2xl font-bold border border-slate-300 rounded-lg py-2.5 focus:outline-none focus:ring-2 focus:ring-rose-600"
              />
              {pinError && <p className="text-xs text-rose-600 font-medium">{pinError}</p>}
              <button type="submit" className="w-full bg-rose-600 hover:bg-rose-700 text-white py-2.5 rounded-lg text-sm font-semibold">
                Unlock VyparCraft
              </button>
              <button
                type="button"
                onClick={() => {
                  localStorage.removeItem('vyparcraft_passcode');
                  setPasscodeLocked(false);
                  setPinEntry('');
                }}
                className="text-xs text-blue-600 hover:underline"
              >
                Forgot passcode? Reset lock
              </button>
            </form>
          </div>
        )}

        <main className="flex-1 p-6 md:p-8 overflow-y-auto">
          {activeTab === 'dashboard' && (
            <DashboardView
              invoices={invoices}
              items={items}
              payments={payments}
              expenses={expenses}
              gstSummary={gstSummary}
              finReports={finReports}
              onNavigate={setActiveTab}
              onOpenReport={(reportTab) => {
                setReportInitialTab(reportTab);
                setActiveTab('reports');
              }}
            />
          )}
          {activeTab === 'ca_suite' && (
            <CaAutomationView
              key={activeCompany.id}
              company={activeCompany}
              period={period}
              banks={banks}
              onSwitchCompany={(id) => {
                setActiveCompanyId(id);
                void loadAll(id, period);
              }}
              onRefresh={() => loadAll(activeCompany.id, period)}
            />
          )}
          {activeTab === 'accountant_tools' && (
            <AccountantToolsView
              key={activeCompany.id}
              company={activeCompany}
              period={period}
              onSwitchCompany={(id) => {
                setActiveCompanyId(id);
                void loadAll(id, period);
              }}
              onRefresh={() => loadAll(activeCompany.id, period)}
            />
          )}
          {activeTab === 'tax_assistant' && (
            <TaxAssistantView key={activeCompany.id} company={activeCompany} period={period} />
          )}
          {activeTab === 'billing' && (
          <BillingView
            key={activeCompany.id}
            company={activeCompany}
            parties={parties}
            items={items}
            invoices={invoices}
            payments={payments}
            states={states}
            searchQuery={quickSearch}
            quickLaunch={billingQuickLaunch}
            onOpenOcr={() => setActiveTab('inventory_adv')}
            onRefresh={() => loadAll(activeCompany.id, period)}
          />
        )}
        {activeTab === 'estimates' && (
          <EstimatesView
            key={activeCompany.id}
            company={activeCompany}
            parties={parties}
            items={items}
            estimates={estimates}
            quickLaunch={estimateQuickLaunch}
            onRefresh={() => loadAll(activeCompany.id, period)}
            onConverted={() => setActiveTab('billing')}
          />
        )}
        {activeTab === 'payments' && (
          <PaymentsExpensesView
            key={activeCompany.id}
            company={activeCompany}
            parties={parties}
            invoices={invoices}
            payments={payments}
            expenses={expenses}
            quickLaunch={paymentsQuickLaunch}
            onRefresh={() => loadAll(activeCompany.id, period)}
          />
        )}
          {activeTab === 'banking' && (
            <BankingView
              key={activeCompany.id}
              company={activeCompany}
              banks={banks}
              cheques={cheques}
              loans={loans}
              cashInHand={finReports?.cash_flow.net_cash_flow ?? 0}
              initialTab={bankingInitialTab}
              quickLaunch={bankingQuickLaunch}
              onRefresh={() => loadAll(activeCompany.id, period)}
            />
          )}
          {activeTab === 'inventory_adv' && (
            <InventoryAdvView
              key={activeCompany.id}
              company={activeCompany}
              items={items}
              parties={parties}
              batches={batches}
              transfers={transfers}
              mfgOrders={mfgOrders}
              onRefresh={() => loadAll(activeCompany.id, period)}
              onOcrCreated={() => setActiveTab('billing')}
            />
          )}
          {activeTab === 'reports' && (
            <ReportsView
              data={finReports}
              invoices={invoices}
              parties={parties}
              payments={payments}
              expenses={expenses}
              estimates={estimates}
              loans={loans}
              gstSummary={gstSummary}
              initialTab={reportInitialTab}
              companyName={activeCompany.name}
              onAddSale={() => {
                setBillingQuickLaunch({ docType: 'sale', seq: Date.now() });
                setActiveTab('billing');
              }}
              onOpenGstReturns={() => setActiveTab('returns')}
            />
          )}
          {activeTab === 'parties' && (
          <PartiesView
            key={activeCompany.id}
            company={activeCompany}
            parties={parties}
            states={states}
            searchQuery={quickSearch}
            quickAddSeq={partiesQuickAddSeq}
            onRefresh={() => loadAll(activeCompany.id, period)}
          />
        )}
        {activeTab === 'items' && (
          <ItemsView key={activeCompany.id} company={activeCompany} items={items} searchQuery={quickSearch} quickAddSeq={itemsQuickAddSeq} onRefresh={() => loadAll(activeCompany.id, period)} />
        )}
        {activeTab === 'returns' && (
          <GstReturnsView
            period={period}
            onChangePeriod={(p) => {
              setPeriod(p);
              void loadAll(activeCompany.id, p);
            }}
            summary={gstSummary}
            initialSubTab={activeSubKey === 'returns:recon' ? 'recon' : undefined}
          />
        )}
        {activeTab === 'audit' && <AuditView trails={auditTrails} />}
        {activeTab === 'settings' && (
          <SettingsView
            key={activeCompany.id}
            company={activeCompany}
            states={states}
            users={users}
            onRefresh={refreshCompaniesAndData}
            onSelectCompany={(id) => setActiveCompanyId(id)}
          />
        )}
        </main>
      </div>
    </div>
  );
}
