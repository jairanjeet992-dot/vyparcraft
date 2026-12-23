import React, { useEffect, useState } from 'react';
import {
  Bell,
  BookOpen,
  Building2,
  Coins,
  FileText,
  Lock,
  MessageSquare,
  Package,
  Plus,
  Printer,
  Save,
  Search,
  Settings,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { api, formatINR } from '../api';
import { getPrintSettings, PRINT_PRESETS, savePrintSettings, type PrintDesignPreset, type PrintSettings } from '../utils/printSettings';
import {
  BUSINESS_PRESETS,
  getCompanyBoolPref,
  getCompanyNumPref,
  getInvoiceNumberConfig,
  getVyaparPrefs,
  saveInvoiceNumberConfig,
  saveVyaparPrefs,
  setCompanyBoolPref,
  setCompanyNumPref,
  type InvoiceNumberConfig,
  type VyaparPrefs,
} from '../utils/appPrefs';
import type { AppUser, AuditTrail, Company, EinvoiceMode, RegistrationType, UserRole } from '../types';

export function AuditView({ trails }: { trails: AuditTrail[] }) {
  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">Audit Trail</h2>
        <p className="text-sm text-slate-500">Immutable activity log of billing, parties, items, and tax filings</p>
      </div>
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        <table className="w-full text-sm text-left">
          <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b border-slate-200">
            <tr>
              <th className="px-4 py-3">Timestamp</th>
              <th className="px-4 py-3">Action</th>
              <th className="px-4 py-3">Entity</th>
              <th className="px-4 py-3">Summary</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {trails.map((t) => (
              <tr key={t.id} className="hover:bg-slate-50">
                <td className="px-4 py-3 text-xs font-mono text-slate-500">{t.timestamp}</td>
                <td className="px-4 py-3">
                  <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-xs font-semibold">
                    {t.action}
                  </span>
                </td>
                <td className="px-4 py-3 capitalize text-slate-600">{t.entity_type}</td>
                <td className="px-4 py-3 text-slate-800">{t.summary}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

interface SettingsViewProps {
  company: Company;
  states: Array<{ code: string; name: string }>;
  users: AppUser[];
  onRefresh: () => Promise<void>;
  onSelectCompany: (id: number) => void;
}

type SettingsTab =
  | 'GENERAL'
  | 'TRANSACTION'
  | 'PRINT'
  | 'TAXES & GST'
  | 'TRANSACTION MESSAGE'
  | 'PARTY'
  | 'ITEM'
  | 'SERVICE REMINDERS'
  | 'ACCOUNTING'
  | 'MULTI CURRENCY'
  | 'MULTI FIRM & STAFF';

const SETTINGS_NAV: Array<{
  id: SettingsTab;
  label: string;
  group: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { id: 'GENERAL', label: 'General & Security', group: 'Workspace', icon: Settings },
  { id: 'MULTI FIRM & STAFF', label: 'Firms & Staff', group: 'Workspace', icon: Building2 },
  { id: 'TAXES & GST', label: 'Company & GST', group: 'Tax & Billing', icon: ShieldCheck },
  { id: 'TRANSACTION', label: 'Transactions & Numbering', group: 'Tax & Billing', icon: FileText },
  { id: 'PRINT', label: 'Invoice & Print', group: 'Tax & Billing', icon: Printer },
  { id: 'PARTY', label: 'Party Settings', group: 'Masters', icon: Users },
  { id: 'ITEM', label: 'Item & Stock Settings', group: 'Masters', icon: Package },
  { id: 'TRANSACTION MESSAGE', label: 'WhatsApp / SMS Templates', group: 'Communication', icon: MessageSquare },
  { id: 'SERVICE REMINDERS', label: 'Service Reminders', group: 'Communication', icon: Bell },
  { id: 'ACCOUNTING', label: 'Accounting & Books Lock', group: 'Finance', icon: BookOpen },
  { id: 'MULTI CURRENCY', label: 'Multi-Currency', group: 'Finance', icon: Coins },
];

function loadBoolPref(key: string, fallback: boolean): boolean {
  const raw = localStorage.getItem(key);
  return raw === null ? fallback : raw === 'true';
}

export function SettingsView({ company, states, users, onRefresh, onSelectCompany }: SettingsViewProps) {
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('GENERAL');
  const [settingsSearch, setSettingsSearch] = useState('');

  const initRegType = (c: Company): RegistrationType =>
    c.registration_type || (c.tax_regime === 'composition' ? 'composition' : 'regular');

  const [name, setName] = useState(company.name);
  const [gstin, setGstin] = useState(company.gstin);
  const [stateCode, setStateCode] = useState(company.state_code);
  const [registrationType, setRegistrationType] = useState<RegistrationType>(() => initRegType(company));
  const [annualTurnover, setAnnualTurnover] = useState<number>(Number(company.annual_turnover || 0));
  const [einvoiceEnabled, setEinvoiceEnabled] = useState<boolean>(Boolean(company.einvoice_enabled));
  const [einvoiceMode, setEinvoiceMode] = useState<EinvoiceMode>(company.einvoice_mode === 'manual' ? 'manual' : 'json_export');
  const [ewayEnabled, setEwayEnabled] = useState<boolean>(company.eway_enabled !== 0 && company.eway_enabled !== false);
  const [ewayThreshold, setEwayThreshold] = useState<number>(Number(company.eway_threshold) > 0 ? Number(company.eway_threshold) : 50000);
  const [compositionRate, setCompositionRate] = useState<1 | 5 | 6>(
    company.composition_rate === 5 || company.composition_rate === 6 ? company.composition_rate : 1,
  );
  const [tdsEnabled, setTdsEnabled] = useState<boolean>(Boolean(company.tds_enabled));
  const [tcsEnabled, setTcsEnabled] = useState<boolean>(Boolean(company.tcs_enabled));
  const [reverseChargeEnabled, setReverseChargeEnabled] = useState<boolean>(Boolean(company.reverse_charge_enabled));
  const [cessEnabled, setCessEnabled] = useState<boolean>(company.cess_enabled !== 0 && company.cess_enabled !== false);
  const [stopNegStock, setStopNegStock] = useState<boolean>(company.stop_negative_stock !== 0 && company.stop_negative_stock !== false);
  const [auditLoggingEnabled, setAuditLoggingEnabled] = useState<boolean>(company.audit_logging_enabled !== 0 && company.audit_logging_enabled !== false);
  const [booksLockedUntil, setBooksLockedUntil] = useState(company.books_locked_until || '');
  const [address, setAddress] = useState(company.address);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState('');

  const [newName, setNewName] = useState('');
  const [newGstin, setNewGstin] = useState('');
  const [newState, setNewState] = useState('29');

  const [userName, setUserName] = useState('');
  const [userEmail, setUserEmail] = useState('');
  const [userRole, setUserRole] = useState<UserRole>('biller');
  const [autoLaunch, setAutoLaunch] = useState(false);

  const [passcodeEnabled, setPasscodeEnabled] = useState(() => Boolean(localStorage.getItem('vyparcraft_passcode')));
  const [passcodeInput, setPasscodeInput] = useState(() => localStorage.getItem('vyparcraft_passcode') || '');
  const [passcodeMsg, setPasscodeMsg] = useState('');
  const [printCfg, setPrintCfg] = useState<PrintSettings>(() => getPrintSettings());
  const [printSaved, setPrintSaved] = useState(false);
  const [invNumCfg, setInvNumCfg] = useState<InvoiceNumberConfig>(() => getInvoiceNumberConfig(company.id));
  const [invNumSaved, setInvNumSaved] = useState(false);
  const [presetMsg, setPresetMsg] = useState('');
  const [backupMsg, setBackupMsg] = useState('');

  const updatePrintCfg = (patch: Partial<PrintSettings>) => {
    const next = { ...printCfg, ...patch };
    setPrintCfg(next);
    savePrintSettings(next);
    setPrintSaved(true);
    setTimeout(() => setPrintSaved(false), 1800);
  };

  // Per-company GENERAL toggles persisted locally scoped by company.id
  const [decimals, setDecimals] = useState(() => getCompanyNumPref('vyparcraft_decimals', 2, company.id));
  const [showGstin, setShowGstin] = useState(() => getCompanyBoolPref('vyparcraft_show_gstin', true, company.id));
  const [enableEstimate, setEnableEstimate] = useState(() => getCompanyBoolPref('vyparcraft_mod_estimate', true, company.id));
  const [enableProforma, setEnableProforma] = useState(() => getCompanyBoolPref('vyparcraft_mod_proforma', true, company.id));
  const [enableOrder, setEnableOrder] = useState(() => getCompanyBoolPref('vyparcraft_mod_order', true, company.id));
  const [enableChallan, setEnableChallan] = useState(() => getCompanyBoolPref('vyparcraft_mod_challan', true, company.id));
  const [zoomPct, setZoomPct] = useState(() => getCompanyNumPref('vyparcraft_zoom', 100, company.id));
  const [zoomApplied, setZoomApplied] = useState(false);

  // Per-company Settings tabs state
  const [txMsgSale, setTxMsgSale] = useState(() => localStorage.getItem('vyparcraft_msg_sale') || 'Namaste {party}, thank you for shopping with {company}. Invoice {invoice_no} for {amount} is ready.');
  const [txMsgPayment, setTxMsgPayment] = useState(() => localStorage.getItem('vyparcraft_msg_pay') || 'Namaste {party}, we received {amount} against {invoice_no}. Thank you! - {company}');
  const [txMsgReminder, setTxMsgReminder] = useState(() => localStorage.getItem('vyparcraft_msg_rem') || 'Namaste {party}, gentle reminder for pending balance {amount} due to {company}.');
  const [partyLoyalty, setPartyLoyalty] = useState(() => getCompanyBoolPref('vyparcraft_party_loyalty', true, company.id));
  const [partyCustomFields, setPartyCustomFields] = useState(() => getCompanyBoolPref('vyparcraft_party_fields', false, company.id));
  const [itemBatchSerial, setItemBatchSerial] = useState(() => getCompanyBoolPref('vyparcraft_item_batch', true, company.id));
  const [itemLowStockThreshold, setItemLowStockThreshold] = useState(() => getCompanyNumPref('vyparcraft_item_low_stock', 5, company.id));
  const [serviceReminderDays, setServiceReminderDays] = useState(() => Number(localStorage.getItem('vyparcraft_srv_days') || 7));
  const [serviceReminderMsg, setServiceReminderMsg] = useState(() => localStorage.getItem('vyparcraft_srv_msg') || 'Reminder: Your scheduled service / AMC is due on {due_date}.');
  const [multiCurrencyEnabled, setMultiCurrencyEnabled] = useState(() => loadBoolPref('vyparcraft_multi_ccy', true));
  const [usdRate, setUsdRate] = useState(() => localStorage.getItem('vyparcraft_rate_usd') || '84.50');
  const [aedRate, setAedRate] = useState(() => localStorage.getItem('vyparcraft_rate_aed') || '23.00');
  const [tabSavedMsg, setTabSavedMsg] = useState('');
  const [vPrefs, setVPrefs] = useState<VyaparPrefs>(() => getVyaparPrefs(company.id));

  // Reload all DB + localStorage settings whenever active company switches
  useEffect(() => {
    setName(company.name);
    setGstin(company.gstin);
    setStateCode(company.state_code);
    setRegistrationType(initRegType(company));
    setAnnualTurnover(Number(company.annual_turnover || 0));
    setEinvoiceEnabled(Boolean(company.einvoice_enabled));
    setEinvoiceMode(company.einvoice_mode === 'manual' ? 'manual' : 'json_export');
    setEwayEnabled(company.eway_enabled !== 0 && company.eway_enabled !== false);
    setEwayThreshold(Number(company.eway_threshold) > 0 ? Number(company.eway_threshold) : 50000);
    setCompositionRate(company.composition_rate === 5 || company.composition_rate === 6 ? company.composition_rate : 1);
    setTdsEnabled(Boolean(company.tds_enabled));
    setTcsEnabled(Boolean(company.tcs_enabled));
    setReverseChargeEnabled(Boolean(company.reverse_charge_enabled));
    setCessEnabled(company.cess_enabled !== 0 && company.cess_enabled !== false);
    setStopNegStock(company.stop_negative_stock !== 0 && company.stop_negative_stock !== false);
    setAuditLoggingEnabled(company.audit_logging_enabled !== 0 && company.audit_logging_enabled !== false);
    setBooksLockedUntil(company.books_locked_until || '');
    setAddress(company.address);
    setInvNumCfg(getInvoiceNumberConfig(company.id));
    setVPrefs(getVyaparPrefs(company.id));
    setDecimals(getCompanyNumPref('vyparcraft_decimals', 2, company.id));
    setShowGstin(getCompanyBoolPref('vyparcraft_show_gstin', true, company.id));
    setEnableEstimate(getCompanyBoolPref('vyparcraft_mod_estimate', true, company.id));
    setEnableProforma(getCompanyBoolPref('vyparcraft_mod_proforma', true, company.id));
    setEnableOrder(getCompanyBoolPref('vyparcraft_mod_order', true, company.id));
    setEnableChallan(getCompanyBoolPref('vyparcraft_mod_challan', true, company.id));
    setZoomPct(getCompanyNumPref('vyparcraft_zoom', 100, company.id));
    setPartyLoyalty(getCompanyBoolPref('vyparcraft_party_loyalty', true, company.id));
    setPartyCustomFields(getCompanyBoolPref('vyparcraft_party_fields', false, company.id));
    setItemBatchSerial(getCompanyBoolPref('vyparcraft_item_batch', true, company.id));
    setItemLowStockThreshold(getCompanyNumPref('vyparcraft_item_low_stock', 5, company.id));
  }, [company]);

  const patchVPrefs = (patch: Partial<VyaparPrefs>) => {
    const next = { ...vPrefs, ...patch };
    setVPrefs(next);
    saveVyaparPrefs(next, company.id);
    setTabSavedMsg('Preference saved for ' + company.name);
    setTimeout(() => setTabSavedMsg(''), 1800);
  };

  useEffect(() => {
    if (window.vyparcraftDesktop) {
      void window.vyparcraftDesktop.storeGet('autoLaunch').then((v) => setAutoLaunch(Boolean(v)));
    }
  }, []);

  const togglePref = (key: string, next: boolean, setter: (v: boolean) => void) => {
    setter(next);
    setCompanyBoolPref(key, next, company.id);
  };

  const persistCompanyPatch = async (patch: Partial<Company>) => {
    setSaveError('');
    try {
      await api.updateCompany(company.id, patch);
      setSaved(true);
      setTimeout(() => setSaved(false), 2200);
      await onRefresh();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save company settings');
    }
  };

  const handleSaveCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    const st = states.find((s) => s.code === stateCode);
    await persistCompanyPatch({
      name,
      gstin: registrationType === 'unregistered' ? '' : gstin,
      state_code: stateCode,
      state_name: st?.name ?? company.state_name,
      registration_type: registrationType,
      tax_regime: registrationType === 'composition' ? 'composition' : 'regular',
      annual_turnover: annualTurnover,
      einvoice_enabled: registrationType === 'composition' || registrationType === 'unregistered' ? false : einvoiceEnabled,
      einvoice_mode: einvoiceMode === 'manual' ? 'manual' : 'json_export',
      eway_enabled: ewayEnabled,
      eway_threshold: ewayThreshold,
      composition_rate: compositionRate,
      tds_enabled: tdsEnabled,
      tcs_enabled: tcsEnabled,
      reverse_charge_enabled: reverseChargeEnabled,
      cess_enabled: cessEnabled,
      stop_negative_stock: stopNegStock,
      audit_logging_enabled: auditLoggingEnabled,
      books_locked_until: booksLockedUntil,
      address,
    });
  };

  const handleCreateCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    const st = states.find((s) => s.code === newState);
    const created = await api.createCompany({
      name: newName,
      gstin: newGstin,
      state_code: newState,
      state_name: st?.name ?? 'Karnataka',
      tax_regime: 'regular',
    });
    setNewName('');
    setNewGstin('');
    await onRefresh();
    onSelectCompany(created.id);
  };

  const visibleTabs = SETTINGS_NAV.filter(
    (t) =>
      !settingsSearch.trim() ||
      t.label.toLowerCase().includes(settingsSearch.trim().toLowerCase()) ||
      t.id.toLowerCase().includes(settingsSearch.trim().toLowerCase()) ||
      t.group.toLowerCase().includes(settingsSearch.trim().toLowerCase()),
  );

  let lastSettingsGroup = '';

  return (
    <div className="flex flex-col lg:flex-row bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden min-h-[75vh]">
      {/* Clean Light Categorized Settings Panel */}
      <aside className="no-print w-full lg:w-64 bg-slate-50/80 border-b lg:border-b-0 lg:border-r border-slate-200 shrink-0 flex flex-col">
        <div className="p-4 border-b border-slate-200 space-y-2.5 bg-white">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900">Settings</h2>
            <span className="text-[10px] font-medium text-slate-400">{visibleTabs.length} sections</span>
          </div>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              value={settingsSearch}
              onChange={(e) => setSettingsSearch(e.target.value)}
              placeholder="Search settings..."
              className="w-full pl-8 pr-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-rose-500"
            />
          </div>
        </div>
        <nav className="p-2 flex-1 overflow-y-auto space-y-0.5">
          {visibleTabs.map((t) => {
            const Icon = t.icon;
            const active = settingsTab === t.id;
            const showGroup = t.group !== lastSettingsGroup;
            lastSettingsGroup = t.group;
            return (
              <React.Fragment key={t.id}>
                {showGroup && (
                  <div className="px-3 pt-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    {t.group}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setSettingsTab(t.id)}
                  className={`w-full flex items-center gap-2.5 text-left px-3 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-rose-50 text-rose-700 font-semibold border border-rose-200/80'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 border border-transparent'
                  }`}
                >
                  <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-rose-600' : 'text-slate-400'}`} />
                  <span className="truncate">{t.label}</span>
                </button>
              </React.Fragment>
            );
          })}
        </nav>
      </aside>

      {/* Right Settings Workspace */}
      <div className="flex-1 p-6 bg-white overflow-y-auto space-y-6">
        {settingsTab === 'GENERAL' && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            {/* Column 1: Application + More Transactions */}
            <div className="space-y-6">
              <div className="space-y-3">
                <h3 className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">Application</h3>
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={passcodeEnabled}
                    onChange={(e) => {
                      setPasscodeEnabled(e.target.checked);
                      if (!e.target.checked) {
                        localStorage.removeItem('vyparcraft_passcode');
                        setPasscodeInput('');
                        setPasscodeMsg('Passcode removed');
                      }
                    }}
                  />
                  Enable Passcode (4-Digit PIN)
                </label>
                {passcodeEnabled && (
                  <div className="flex items-center gap-2 pl-5">
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={4}
                      value={passcodeInput}
                      onChange={(e) => setPasscodeInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                      placeholder="4-digit PIN"
                      className="border border-slate-300 rounded px-2 py-1 text-xs w-24 tracking-widest"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (passcodeInput.length !== 4) {
                          setPasscodeMsg('Enter 4 digits');
                          return;
                        }
                        localStorage.setItem('vyparcraft_passcode', passcodeInput);
                        setPasscodeMsg('Saved!');
                      }}
                      className="bg-rose-600 text-white px-2.5 py-1 rounded text-xs font-semibold"
                    >
                      Save
                    </button>
                    {passcodeMsg && <span className="text-[11px] text-emerald-600">{passcodeMsg}</span>}
                  </div>
                )}

                <div className="flex items-center justify-between text-xs text-slate-700 pt-1">
                  <span>Amount (Decimal Places)</span>
                  <input
                    type="number"
                    min={0}
                    max={4}
                    value={decimals}
                    onChange={(e) => {
                      const v = Math.min(4, Math.max(0, Number(e.target.value)));
                      setDecimals(v);
                      setCompanyNumPref('vyparcraft_decimals', v, company.id);
                    }}
                    className="w-14 border border-slate-300 rounded px-2 py-1 text-xs text-center"
                  />
                </div>

                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input type="checkbox" checked={showGstin} onChange={(e) => togglePref('vyparcraft_show_gstin', e.target.checked, setShowGstin)} />
                  GSTIN Number on Invoices
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={stopNegStock}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setStopNegStock(next);
                      void persistCompanyPatch({ stop_negative_stock: next });
                    }}
                  />
                  Stop Sale on Negative Stock (backend-enforced)
                </label>
              </div>

              <div className="space-y-2.5">
                <h3 className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">More Transactions (Sidebar)</h3>
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input type="checkbox" checked={enableEstimate} onChange={(e) => togglePref('vyparcraft_mod_estimate', e.target.checked, setEnableEstimate)} />
                  Estimate / Quotation
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input type="checkbox" checked={enableProforma} onChange={(e) => togglePref('vyparcraft_mod_proforma', e.target.checked, setEnableProforma)} />
                  Proforma Invoice
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input type="checkbox" checked={enableOrder} onChange={(e) => togglePref('vyparcraft_mod_order', e.target.checked, setEnableOrder)} />
                  Sale / Purchase Order
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input type="checkbox" checked={enableChallan} onChange={(e) => togglePref('vyparcraft_mod_challan', e.target.checked, setEnableChallan)} />
                  Delivery Challan
                </label>
              </div>
            </div>

            {/* Column 2: Multi Firm + Compliance quick link */}
            <div className="space-y-6">
              <div className="space-y-3">
                <h3 className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">Multi Firm</h3>
                <div className="p-3 rounded-lg border-2 border-blue-500 bg-blue-50/30 flex items-center justify-between text-xs">
                  <div>
                    <p className="font-bold text-slate-900">{company.name}</p>
                    <p className="text-[11px] text-slate-500">{company.gstin || 'Unregistered'} • {company.state_name}</p>
                  </div>
                  <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-700 text-[10px] font-bold uppercase">{registrationType}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setSettingsTab('MULTI FIRM & STAFF')}
                  className="text-xs font-semibold text-blue-600 hover:underline"
                >
                  + Add / Switch Company or Staff →
                </button>
              </div>

              <div className="space-y-2.5">
                <h3 className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">Compliance Summary</h3>
                <div className="text-xs text-slate-600 space-y-1 bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <div>Registration: <strong className="capitalize text-slate-900">{registrationType}</strong></div>
                  <div>E-Invoice: <strong className={einvoiceEnabled ? 'text-emerald-700' : 'text-slate-500'}>{einvoiceEnabled ? `ON (${einvoiceMode})` : 'OFF'}</strong></div>
                  <div>E-Way Bill: <strong className={ewayEnabled ? 'text-emerald-700' : 'text-slate-500'}>{ewayEnabled ? `ON (≥ ₹${ewayThreshold.toLocaleString('en-IN')})` : 'OFF'}</strong></div>
                </div>
                <button
                  type="button"
                  onClick={() => setSettingsTab('TAXES & GST')}
                  className="text-xs font-semibold text-blue-600 hover:underline"
                >
                  Open Compliance Settings →
                </button>
              </div>
            </div>

            {/* Column 3: Backup & History + Screen Zoom */}
            <div className="space-y-6">
              <div className="space-y-3">
                <h3 className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">Backup &amp; History</h3>
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={auditLoggingEnabled}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setAuditLoggingEnabled(next);
                      void persistCompanyPatch({ audit_logging_enabled: next });
                    }}
                  />
                  Audit Trail Logging (starts/stops backend log &amp; menu)
                </label>
                {window.vyparcraftDesktop && (
                  <label className="flex items-center gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={autoLaunch}
                      onChange={async (e) => {
                        const next = await window.vyparcraftDesktop?.setAutoLaunch(e.target.checked);
                        setAutoLaunch(Boolean(next));
                      }}
                    />
                    Launch VyparCraft at Windows startup
                  </label>
                )}
                <button
                  type="button"
                  onClick={() => setSettingsTab('ACCOUNTING')}
                  className="text-xs font-semibold text-blue-600 hover:underline"
                >
                  Configure Close-Book Lock →
                </button>
              </div>

              <div className="space-y-3">
                <h3 className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">Customize Your View</h3>
                <p className="text-xs text-slate-500">Screen Scale for {company.name} ({zoomPct}%)</p>
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    min={85}
                    max={125}
                    step={5}
                    value={zoomPct}
                    onChange={(e) => setZoomPct(Number(e.target.value))}
                    className="flex-1 accent-blue-600"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setCompanyNumPref('vyparcraft_zoom', zoomPct, company.id);
                      document.documentElement.style.fontSize = `${zoomPct}%`;
                      setZoomApplied(true);
                      setTimeout(() => setZoomApplied(false), 2000);
                    }}
                    className="px-3 py-1 rounded-full bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold"
                  >
                    Apply
                  </button>
                </div>
                {zoomApplied && <p className="text-[11px] text-emerald-600 font-medium">Scale saved to {zoomPct}% for {company.name}</p>}
              </div>

              <div className="space-y-2">
                <h3 className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">Business-Type Presets</h3>
                <div className="grid grid-cols-2 gap-1.5">
                  {BUSINESS_PRESETS.map((bp) => (
                    <button
                      key={bp.id}
                      type="button"
                      onClick={() => {
                        togglePref('vyparcraft_mod_estimate', bp.enableEstimate, setEnableEstimate);
                        localStorage.setItem('vyparcraft_default_hsn', bp.defaultHsn);
                        setPresetMsg(`Applied ${bp.label} preset`);
                        setTimeout(() => setPresetMsg(''), 2500);
                      }}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-[11px] font-medium text-slate-700 text-left cursor-pointer"
                    >
                      {bp.label}
                    </button>
                  ))}
                </div>
                {presetMsg && <p className="text-[11px] text-emerald-600 font-medium">{presetMsg}</p>}
              </div>
            </div>
          </div>
        )}

        {settingsTab === 'PRINT' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b pb-2">
                <h3 className="text-base font-bold text-slate-900">Print Studio &amp; Design Presets</h3>
                {printSaved && <span className="text-xs font-semibold text-emerald-600">Saved!</span>}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold text-slate-600">Default Printer:</span>
                {[
                  { id: 'regular', label: 'Regular Printer (A4)' },
                  { id: 'thermal80', label: 'Thermal 3-Inch (80mm)' },
                  { id: 'thermal58', label: 'Thermal 2-Inch (58mm)' },
                ].map((pr) => (
                  <button
                    key={pr.id}
                    type="button"
                    onClick={() => updatePrintCfg({ defaultPrinter: pr.id as PrintSettings['defaultPrinter'] })}
                    className={`px-3 py-1.5 rounded-lg border font-semibold cursor-pointer ${
                      printCfg.defaultPrinter === pr.id ? 'bg-slate-900 text-white border-slate-900' : 'border-slate-200 text-slate-600'
                    }`}
                  >
                    {pr.label}
                  </button>
                ))}
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1.5">Layout Theme</label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { id: 'classic', label: 'Classic GST Theme' },
                    { id: 'tally', label: 'Tally Theme' },
                    { id: 'landscape', label: 'Landscape Theme' },
                  ].map((ly) => (
                    <button
                      key={ly.id}
                      type="button"
                      onClick={() => updatePrintCfg({ layoutStyle: ly.id as PrintSettings['layoutStyle'] })}
                      className={`px-3 py-2 rounded-lg border text-xs font-semibold cursor-pointer ${
                        printCfg.layoutStyle === ly.id ? 'border-rose-600 bg-rose-50 text-rose-700' : 'border-slate-200 text-slate-600'
                      }`}
                    >
                      {ly.label}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1.5">Design Preset (Change Colors)</label>
                <div className="grid grid-cols-2 gap-2">
                  {(Object.entries(PRINT_PRESETS) as Array<[PrintDesignPreset, { label: string; accentColor: string }]>).map(([key, p]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => updatePrintCfg({ preset: key, accentColor: p.accentColor })}
                      className={`px-3 py-2 rounded-lg border text-xs font-semibold flex items-center gap-2 cursor-pointer ${
                        printCfg.preset === key ? 'border-slate-900 bg-slate-50 text-slate-900' : 'border-slate-200 text-slate-600'
                      }`}
                    >
                      <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: p.accentColor }} />
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block font-medium text-slate-600 mb-1">Accent Colour</label>
                  <input type="color" value={printCfg.accentColor} onChange={(e) => updatePrintCfg({ accentColor: e.target.value })} className="h-9 w-full border border-slate-300 rounded-lg p-1 cursor-pointer" />
                </div>
                <div>
                  <label className="block font-medium text-slate-600 mb-1">Page Margin (mm)</label>
                  <input type="number" min={4} max={25} value={printCfg.marginMm} onChange={(e) => updatePrintCfg({ marginMm: Number(e.target.value) || 10 })} className="w-full border border-slate-300 rounded-lg px-3 py-2" />
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block font-medium text-slate-600 mb-1">Watermark (e.g. DRAFT / ORIGINAL)</label>
                  <input value={printCfg.watermark} onChange={(e) => updatePrintCfg({ watermark: e.target.value })} placeholder="Optional diagonal watermark" className="w-full border border-slate-300 rounded-lg px-3 py-2" />
                </div>
                <div>
                  <label className="block font-medium text-slate-600 mb-1">Google Review Feedback QR URL</label>
                  <input value={printCfg.feedbackQrUrl} onChange={(e) => updatePrintCfg({ feedbackQrUrl: e.target.value })} placeholder="https://g.page/r/..." className="w-full border border-slate-300 rounded-lg px-3 py-2" />
                </div>
              </div>
              <div className="space-y-2 text-xs text-slate-700 pt-1">
                <p className="font-semibold text-slate-600">Print Company Info / Columns</p>
                <div className="grid grid-cols-2 gap-2">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={printCfg.showHsn} onChange={(e) => updatePrintCfg({ showHsn: e.target.checked })} />
                    Show HSN Column
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={printCfg.showUpiQr} onChange={(e) => updatePrintCfg({ showUpiQr: e.target.checked })} />
                    Show Invoice / UPI QR
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={printCfg.showBankDetails} onChange={(e) => updatePrintCfg({ showBankDetails: e.target.checked })} />
                    Show Bank / Signatory Footer
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={printCfg.showAddress} onChange={(e) => updatePrintCfg({ showAddress: e.target.checked })} />
                    Company Address
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={printCfg.showPhone} onChange={(e) => updatePrintCfg({ showPhone: e.target.checked })} />
                    Company Phone Number
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={printCfg.showEmail} onChange={(e) => updatePrintCfg({ showEmail: e.target.checked })} />
                    Company Email
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={printCfg.showGstinOnSale} onChange={(e) => updatePrintCfg({ showGstinOnSale: e.target.checked })} />
                    GSTIN on Sale Invoice
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={printCfg.repeatHeaderAllPages} onChange={(e) => updatePrintCfg({ repeatHeaderAllPages: e.target.checked })} />
                    Repeat Header All Pages
                  </label>
                </div>
              </div>
              <div className="text-xs space-y-1.5">
                <label className="block font-medium text-slate-600">Authorized Signatory / Stamp Image</label>
                <div className="flex items-center gap-3">
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      const r = new FileReader();
                      r.onload = () => updatePrintCfg({ signatureDataUrl: String(r.result || '') });
                      r.readAsDataURL(f);
                    }}
                    className="text-xs"
                  />
                  {printCfg.signatureDataUrl && (
                    <button type="button" onClick={() => updatePrintCfg({ signatureDataUrl: '' })} className="text-rose-600 underline cursor-pointer">
                      Remove
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Live Split-View Print Preview */}
            <div className="bg-slate-50 rounded-xl border border-slate-200 p-4">
              <p className="text-[11px] font-semibold uppercase text-slate-500 mb-2">
                Live {printCfg.layoutStyle.toUpperCase()} ({printCfg.defaultPrinter}) Preview
              </p>
              <div className="bg-white border border-slate-200 rounded-lg shadow-xs relative overflow-hidden text-[11px]" style={{ padding: `${printCfg.marginMm}px` }}>
                {printCfg.watermark && (
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none opacity-10 -rotate-12 text-3xl font-black uppercase text-slate-900">
                    {printCfg.watermark}
                  </div>
                )}
                <div className="flex justify-between items-start pb-2 border-b-2" style={{ borderColor: printCfg.accentColor }}>
                  <div>
                    <p className="font-bold text-sm text-slate-900">{company.name}</p>
                    {printCfg.showAddress && company.address && <p className="text-slate-500">{company.address}</p>}
                    {printCfg.showPhone && company.phone && <p className="text-slate-500">Ph: {company.phone}</p>}
                    {printCfg.showEmail && company.email && <p className="text-slate-500">{company.email}</p>}
                    {printCfg.showGstinOnSale && <p className="text-slate-600 font-medium">GSTIN: {company.gstin || 'Unregistered'}</p>}
                  </div>
                  <div className="text-right">
                    <span className="px-2 py-0.5 rounded text-white text-[10px] font-bold" style={{ backgroundColor: printCfg.accentColor }}>
                      TAX INVOICE
                    </span>
                    <p className="font-semibold mt-1">INV-2627-001</p>
                  </div>
                </div>
                <div className="py-2 flex justify-between text-slate-600">
                  <span>Sample Item {printCfg.showHsn ? '(HSN 8471)' : ''}</span>
                  <span className="font-semibold text-slate-900">{formatINR(11800)}</span>
                </div>
                <div className="pt-2 border-t border-slate-100 flex justify-between items-end">
                  <span className="text-[10px] text-slate-400">{printCfg.showUpiQr ? '[QR Enabled]' : '[QR Hidden]'}</span>
                  <div className="text-right">
                    {printCfg.signatureDataUrl && <img src={printCfg.signatureDataUrl} alt="Signature" className="h-8 ml-auto object-contain mb-0.5" />}
                    <span className="text-[10px] text-slate-600 font-medium">Authorized Signatory</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {settingsTab === 'TRANSACTION' && (
          <div className="space-y-6">
            <div className="flex items-center justify-between border-b pb-2">
              <div>
                <h3 className="text-base font-bold text-slate-900">Transaction Settings</h3>
                <p className="text-xs text-slate-500">Controls billing headers, line columns, defaults &amp; prefixes live inside Sale / Purchase forms</p>
              </div>
              {tabSavedMsg && <span className="text-xs font-semibold text-emerald-600">{tabSavedMsg}</span>}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 text-xs text-slate-700">
              <div className="space-y-2.5">
                <h4 className="font-bold text-slate-900 border-b pb-1.5">Transaction Header</h4>
                {[
                  { k: 'addTimeOnTxn', label: 'Add Time on Transactions' },
                  { k: 'cashSaleByDefault', label: 'Cash Sale by default' },
                  { k: 'showBillingName', label: 'Billing Name of Parties' },
                  { k: 'showCustomerPo', label: 'Customers P.O. Details (No. & Date)' },
                ].map((opt) => (
                  <label key={opt.k} className="flex items-center gap-2 cursor-pointer py-0.5">
                    <input
                      type="checkbox"
                      checked={Boolean(vPrefs[opt.k as keyof VyaparPrefs])}
                      onChange={(e) => patchVPrefs({ [opt.k]: e.target.checked })}
                      className="accent-blue-600"
                    />
                    <span>{opt.label}</span>
                  </label>
                ))}
              </div>

              <div className="space-y-2.5">
                <h4 className="font-bold text-slate-900 border-b pb-1.5">Items Table &amp; Totals</h4>
                {[
                  { k: 'defaultPriceWithTax', label: 'Inclusive Tax on Rate by Default' },
                  { k: 'displayPurchasePriceInDropdown', label: 'Display Purchase Price in Dropdown' },
                  { k: 'showFreeQty', label: 'Free Item Quantity Column' },
                  { k: 'showItemCountFooter', label: 'Show Item/Qty Count in Footer' },
                  { k: 'txnWiseTax', label: 'Transaction wise Tax' },
                  { k: 'txnWiseDiscount', label: 'Transaction wise Discount' },
                  { k: 'roundOffTo1', label: 'Round Off Total Nearest To 1' },
                ].map((opt) => (
                  <label key={opt.k} className="flex items-center gap-2 cursor-pointer py-0.5">
                    <input
                      type="checkbox"
                      checked={Boolean(vPrefs[opt.k as keyof VyaparPrefs])}
                      onChange={(e) => patchVPrefs({ [opt.k]: e.target.checked })}
                      className="accent-blue-600"
                    />
                    <span>{opt.label}</span>
                  </label>
                ))}
              </div>

              <div className="space-y-2.5">
                <h4 className="font-bold text-slate-900 border-b pb-1.5">More Transaction Features</h4>
                {[
                  { k: 'showEwayBillField', label: 'E-way Bill No. Field' },
                  { k: 'noPostSavePreview', label: 'Do not Show Invoice Preview on Save' },
                  { k: 'showDueDateTerms', label: 'Due Dates & Payment Terms' },
                ].map((opt) => (
                  <label key={opt.k} className="flex items-center gap-2 cursor-pointer py-0.5">
                    <input
                      type="checkbox"
                      checked={Boolean(vPrefs[opt.k as keyof VyaparPrefs])}
                      onChange={(e) => patchVPrefs({ [opt.k]: e.target.checked })}
                      className="accent-blue-600"
                    />
                    <span>{opt.label}</span>
                  </label>
                ))}

                <h4 className="font-bold text-slate-900 border-b pb-1.5 pt-3">Transaction Prefixes</h4>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { k: 'sale', label: 'Sale Prefix' },
                    { k: 'purchase', label: 'Purchase Prefix' },
                    { k: 'credit_note', label: 'Credit Note' },
                    { k: 'debit_note', label: 'Debit Note' },
                  ].map((px) => (
                    <div key={px.k}>
                      <label className="block text-[11px] text-slate-500 mb-0.5">{px.label}</label>
                      <input
                        value={vPrefs.docPrefixes[px.k as keyof VyaparPrefs['docPrefixes']]}
                        onChange={(e) =>
                          patchVPrefs({
                            docPrefixes: { ...vPrefs.docPrefixes, [px.k]: e.target.value.toUpperCase() },
                          })
                        }
                        className="w-full border border-slate-300 rounded px-2 py-1 uppercase bg-white"
                      />
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-bold text-slate-900">Invoice Number Format</h4>
                {invNumSaved && <span className="text-xs font-semibold text-emerald-600">Saved!</span>}
              </div>
              <div className="grid grid-cols-3 gap-3 text-xs">
                <div>
                  <label className="block font-medium text-slate-600 mb-1">Prefix</label>
                  <input value={invNumCfg.prefix} onChange={(e) => setInvNumCfg((p) => ({ ...p, prefix: e.target.value.toUpperCase() }))} className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white uppercase" />
                </div>
                <div>
                  <label className="block font-medium text-slate-600 mb-1">FY Label</label>
                  <input value={invNumCfg.fyLabel} onChange={(e) => setInvNumCfg((p) => ({ ...p, fyLabel: e.target.value }))} className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white" />
                </div>
                <div>
                  <label className="block font-medium text-slate-600 mb-1">Start Counter</label>
                  <input type="number" min={1} value={invNumCfg.startSeq} onChange={(e) => setInvNumCfg((p) => ({ ...p, startSeq: Number(e.target.value) || 1 }))} className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white" />
                </div>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-500">
                  Preview: <strong className="text-slate-900">{invNumCfg.prefix || 'INV'}-{invNumCfg.fyLabel || '2627'}-{String(invNumCfg.startSeq).padStart(3, '0')}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    saveInvoiceNumberConfig(company.id, invNumCfg);
                    setInvNumSaved(true);
                    setTimeout(() => setInvNumSaved(false), 2000);
                  }}
                  className="bg-slate-900 text-white px-3.5 py-1.5 rounded-lg font-semibold cursor-pointer"
                >
                  Save Number Format
                </button>
              </div>
            </div>
          </div>
        )}

        {settingsTab === 'TAXES & GST' && (
          <div className="space-y-6 max-w-3xl">
            <form onSubmit={handleSaveCompany} className="space-y-5">
              <div className="flex items-center justify-between border-b pb-2">
                <div>
                  <h3 className="text-base font-bold text-slate-900">Compliance &amp; GST Setup ({company.name})</h3>
                  <p className="text-xs text-slate-500">All rules below are stored per company in the database and enforced on the backend.</p>
                </div>
              </div>

              {saveError && (
                <div className="bg-rose-50 border border-rose-200 text-rose-700 rounded-lg px-3 py-2 text-xs font-medium">
                  {saveError}
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Legal Name</label>
                  <input value={name} onChange={(e) => setName(e.target.value)} required className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    GSTIN {registrationType === 'unregistered' && <span className="text-slate-400">(not required)</span>}
                  </label>
                  <input
                    value={registrationType === 'unregistered' ? '' : gstin}
                    onChange={(e) => setGstin(e.target.value.toUpperCase())}
                    disabled={registrationType === 'unregistered'}
                    placeholder={registrationType === 'unregistered' ? 'Not required for unregistered' : '29ABCDE1234F1Z5'}
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm uppercase disabled:bg-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Home State</label>
                  <select value={stateCode} onChange={(e) => setStateCode(e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm">
                    {states.map((s) => (
                      <option key={s.code} value={s.code}>{s.code} - {s.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Registration Type</label>
                  <select
                    value={registrationType}
                    onChange={(e) => {
                      const next = e.target.value as RegistrationType;
                      setRegistrationType(next);
                      if (next === 'composition' || next === 'unregistered') {
                        setEinvoiceEnabled(false);
                      }
                    }}
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                  >
                    <option value="regular">Regular (Tax Invoice + ITC)</option>
                    <option value="composition">Composition Scheme (Bill of Supply)</option>
                    <option value="unregistered">Unregistered (No GSTIN / No GST / No Returns)</option>
                    <option value="sez">SEZ (Special Economic Zone)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Annual Turnover (₹)</label>
                  <input
                    type="number"
                    min={0}
                    value={annualTurnover}
                    onChange={(e) => setAnnualTurnover(Math.max(0, Number(e.target.value) || 0))}
                    placeholder="e.g. 50000000"
                    className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
                  />
                  {annualTurnover > 50000000 && (
                    <p className="text-[11px] text-amber-700 mt-1 font-medium">
                      Turnover exceeds ₹5 Cr — E-Invoicing &amp; 6-digit HSN are mandatory for B2B.
                    </p>
                  )}
                </div>
                {registrationType === 'composition' && (
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Composition Tax Rate</label>
                    <select
                      value={compositionRate}
                      onChange={(e) => setCompositionRate(Number(e.target.value) as 1 | 5 | 6)}
                      className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
                    >
                      <option value={1}>1% (Traders / Manufacturers)</option>
                      <option value={5}>5% (Restaurants)</option>
                      <option value={6}>6% (Service Providers)</option>
                    </select>
                  </div>
                )}
                <div className="md:col-span-2">
                  <label className="block text-xs font-medium text-slate-600 mb-1">Registered Address</label>
                  <input value={address} onChange={(e) => setAddress(e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
                </div>
              </div>

              {/* E-Invoice & E-Way Bill */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-slate-50 rounded-xl border border-slate-200 p-4">
                <div className="space-y-2.5">
                  <label className="flex items-center gap-2 text-xs font-bold text-slate-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={einvoiceEnabled}
                      disabled={registrationType === 'composition' || registrationType === 'unregistered'}
                      onChange={(e) => setEinvoiceEnabled(e.target.checked)}
                      className="accent-indigo-600"
                    />
                    Enable E-Invoice (B2B only)
                  </label>
                  {(registrationType === 'composition' || registrationType === 'unregistered') && (
                    <p className="text-[11px] text-amber-700">Blocked for {registrationType} businesses.</p>
                  )}
                  <div>
                    <label className="block text-[11px] text-slate-600 mb-1">E-Invoice Mode</label>
                    <select
                      value={einvoiceMode}
                      disabled={!einvoiceEnabled}
                      onChange={(e) => setEinvoiceMode(e.target.value as EinvoiceMode)}
                      className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs bg-white disabled:bg-slate-100"
                    >
                      <option value="json_export">JSON Export (Upload to IRP portal)</option>
                      <option value="manual">Manual IRN Entry</option>
                      <option value="gsp" disabled>GSP API Auto-Sync (Coming Soon)</option>
                    </select>
                  </div>
                </div>

                <div className="space-y-2.5">
                  <label className="flex items-center gap-2 text-xs font-bold text-slate-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={ewayEnabled}
                      onChange={(e) => setEwayEnabled(e.target.checked)}
                      className="accent-emerald-600"
                    />
                    Enable E-Way Bill Reminders
                  </label>
                  <div>
                    <label className="block text-[11px] text-slate-600 mb-1">E-Way Threshold (₹)</label>
                    <input
                      type="number"
                      min={0}
                      disabled={!ewayEnabled}
                      value={ewayThreshold}
                      onChange={(e) => setEwayThreshold(Math.max(0, Number(e.target.value) || 0))}
                      className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs bg-white disabled:bg-slate-100"
                    />
                  </div>
                </div>
              </div>

              {/* Company-level statutory flags */}
              <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-3">
                <h4 className="text-xs font-bold text-slate-900 uppercase">Company Statutory Flags</h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs text-slate-700">
                  <label className="flex items-center gap-2 bg-white px-3 py-2 rounded-lg border border-slate-200 cursor-pointer">
                    <input type="checkbox" checked={cessEnabled} onChange={(e) => setCessEnabled(e.target.checked)} className="accent-blue-600" />
                    <span className="font-medium">Enable GST Cess (backend-enforced)</span>
                  </label>
                  <label className="flex items-center gap-2 bg-white px-3 py-2 rounded-lg border border-slate-200 cursor-pointer">
                    <input type="checkbox" checked={stopNegStock} onChange={(e) => setStopNegStock(e.target.checked)} className="accent-blue-600" />
                    <span className="font-medium">Stop Negative Stock (backend-enforced)</span>
                  </label>
                  <label className="flex items-center gap-2 bg-white px-3 py-2 rounded-lg border border-slate-200 cursor-pointer">
                    <input type="checkbox" checked={reverseChargeEnabled} onChange={(e) => setReverseChargeEnabled(e.target.checked)} className="accent-amber-600" />
                    <span className="font-medium">Reverse Charge (RCM — <em className="text-amber-700">note only</em>)</span>
                  </label>
                  <label className="flex items-center gap-2 bg-white px-3 py-2 rounded-lg border border-slate-200 cursor-pointer">
                    <input type="checkbox" checked={tdsEnabled} onChange={(e) => setTdsEnabled(e.target.checked)} className="accent-amber-600" />
                    <span className="font-medium">TDS (194C/194J — <em className="text-amber-700">note only</em>)</span>
                  </label>
                  <label className="flex items-center gap-2 bg-white px-3 py-2 rounded-lg border border-slate-200 cursor-pointer">
                    <input type="checkbox" checked={tcsEnabled} onChange={(e) => setTcsEnabled(e.target.checked)} className="accent-amber-600" />
                    <span className="font-medium">TCS (206C — <em className="text-amber-700">note only</em>)</span>
                  </label>
                </div>
                <p className="text-[11px] text-slate-500">
                  Items marked <em>note only</em> print on invoices for reference and are <strong>not</strong> auto-posted into ledger or GSTR tax totals.
                </p>
              </div>

              <div className="flex items-center gap-3">
                <button type="submit" className="inline-flex items-center gap-2 bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 rounded-lg text-sm font-medium">
                  <Save className="w-4 h-4" /> Save Compliance Settings
                </button>
                {saved && <span className="text-sm text-emerald-600 font-medium">Saved for {company.name}!</span>}
              </div>
            </form>

            <div className="bg-slate-50 rounded-xl border border-slate-200 p-5 space-y-3">
              <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                <h3 className="text-sm font-bold text-slate-900">Invoice Form Columns ({company.name})</h3>
                {tabSavedMsg && <span className="text-xs font-semibold text-emerald-600">{tabSavedMsg}</span>}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs text-slate-700">
                {[
                  { k: 'enableGst', label: 'Show GST Tax Columns' },
                  { k: 'enableHsn', label: 'Show HSN / SAC Column' },
                  { k: 'enablePlaceOfSupply', label: 'Show Place of Supply' },
                ].map((opt) => (
                  <label key={opt.k} className="flex items-center gap-2 bg-white px-3 py-2 rounded-lg border border-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(vPrefs[opt.k as keyof VyaparPrefs])}
                      onChange={(e) => patchVPrefs({ [opt.k]: e.target.checked })}
                      className="accent-blue-600"
                    />
                    <span className="font-medium">{opt.label}</span>
                  </label>
                ))}
              </div>
            </div>
          </div>
        )}

        {settingsTab === 'MULTI FIRM & STAFF' && (
          <div className="space-y-6 max-w-3xl">
            <form onSubmit={handleCreateCompany} className="bg-slate-50 rounded-xl border border-slate-200 p-5 space-y-4">
              <h3 className="font-semibold text-slate-800">Add New Company</h3>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <input value={newName} onChange={(e) => setNewName(e.target.value)} required placeholder="Company Name" className="border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white" />
                <input value={newGstin} onChange={(e) => setNewGstin(e.target.value.toUpperCase())} placeholder="GSTIN (Optional)" className="border border-slate-300 rounded-lg px-3 py-2 text-sm uppercase bg-white" />
                <select value={newState} onChange={(e) => setNewState(e.target.value)} className="border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white">
                  {states.map((s) => (
                    <option key={s.code} value={s.code}>{s.code} - {s.name}</option>
                  ))}
                </select>
              </div>
              <button type="submit" className="inline-flex items-center gap-2 bg-slate-900 hover:bg-slate-800 text-white px-4 py-2 rounded-lg text-sm font-medium">
                <Plus className="w-4 h-4" /> Create &amp; Switch Company
              </button>
            </form>

            <div className="bg-amber-50 rounded-xl border border-amber-200 p-5 space-y-2">
              <h3 className="font-semibold text-slate-800">Demo Data (Optional)</h3>
              <p className="text-xs text-slate-600">
                Sirf try karne ke liye ek alag sample company (Sample Traders) banegi. Aapki asli company ka data bilkul
                nahi badlega. Ye kabhi apne aap load nahi hota.
              </p>
              <button
                type="button"
                onClick={async () => {
                  const demo = await api.loadDemoData();
                  await onRefresh();
                  onSelectCompany(demo.id);
                }}
                className="inline-flex items-center gap-2 bg-amber-600 hover:bg-amber-700 text-white px-4 py-2 rounded-lg text-sm font-medium cursor-pointer"
              >
                Demo data load karo
              </button>
            </div>

            <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
              <h3 className="font-semibold text-slate-800">Users, Roles &amp; Permissions</h3>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  await api.createUser({ company_id: company.id, name: userName, email: userEmail, role: userRole });
                  setUserName('');
                  setUserEmail('');
                  await onRefresh();
                }}
                className="grid grid-cols-1 md:grid-cols-4 gap-3"
              >
                <input value={userName} onChange={(e) => setUserName(e.target.value)} required placeholder="Staff Name" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
                <input type="email" value={userEmail} onChange={(e) => setUserEmail(e.target.value)} required placeholder="Email" className="border border-slate-300 rounded-lg px-3 py-2 text-sm" />
                <select value={userRole} onChange={(e) => setUserRole(e.target.value as UserRole)} className="border border-slate-300 rounded-lg px-3 py-2 text-sm">
                  <option value="admin">Admin (Full Access)</option>
                  <option value="biller">Biller (Invoices &amp; POS)</option>
                  <option value="accountant">CA / Accountant (Returns &amp; Audit)</option>
                </select>
                <button type="submit" className="inline-flex items-center justify-center gap-1.5 bg-rose-600 hover:bg-rose-700 text-white px-3 py-2 rounded-lg text-sm font-medium">
                  <UserPlus className="w-4 h-4" /> Add Staff
                </button>
              </form>
              <div className="divide-y divide-slate-100 text-sm">
                {users.map((u) => (
                  <div key={u.id} className="py-2 flex items-center justify-between">
                    <div>
                      <span className="font-medium text-slate-900">{u.name}</span>{' '}
                      <span className="text-xs text-slate-500">({u.email})</span>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="px-2 py-0.5 rounded bg-slate-100 text-xs font-medium capitalize">{u.role}</span>
                      <button onClick={() => void api.deleteUser(u.id).then(onRefresh)} className="text-slate-400 hover:text-rose-600">
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
                {users.length === 0 && <p className="text-xs text-slate-400 py-2">No additional staff users added yet.</p>}
              </div>
            </div>
          </div>
        )}

        {settingsTab === 'ACCOUNTING' && (
          <div className="space-y-6 max-w-2xl">
            <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3 text-sm">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                <h3 className="font-semibold text-slate-800">Accounting &amp; GSTR-1 Controls</h3>
                {tabSavedMsg && <span className="text-xs font-medium text-emerald-700">{tabSavedMsg}</span>}
              </div>
              <p className="text-xs text-slate-500">
                Trial Balance, P&amp;L, and Balance Sheet are always available under <strong>Financial Reports</strong>.
              </p>
              <label className="flex items-center justify-between py-1 cursor-pointer">
                <span>Show GSTR-1 Errors Validation Bar</span>
                <input
                  type="checkbox"
                  checked={vPrefs.showGstr1Errors}
                  onChange={(e) => patchVPrefs({ showGstr1Errors: e.target.checked })}
                  className="w-4 h-4 accent-blue-600"
                />
              </label>
            </div>

            <form onSubmit={handleSaveCompany} className="bg-slate-50 rounded-xl border border-slate-200 p-5 space-y-3">
              <h3 className="font-semibold text-slate-800 flex items-center gap-2">
                <Lock className="w-4 h-4 text-amber-600" /> Close-Book Lock Date
              </h3>
              <p className="text-xs text-slate-500">Block invoices, edits, and return conversions on or before the locked date.</p>
              <div className="flex items-center gap-3">
                <input type="date" value={booksLockedUntil} onChange={(e) => setBooksLockedUntil(e.target.value)} className="border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white" />
                <button type="submit" className="bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 rounded-lg text-xs font-semibold">
                  Save Lock Date
                </button>
                {saved && <span className="text-xs text-emerald-600 font-medium">Saved!</span>}
              </div>
            </form>

            <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
              <h3 className="font-semibold text-slate-800 flex items-center gap-2">
                <Lock className="w-4 h-4 text-rose-600" /> App Passcode Lock (4-Digit PIN)
              </h3>
              <div className="flex flex-wrap items-center gap-3">
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={4}
                  value={passcodeInput}
                  onChange={(e) => setPasscodeInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="4-digit PIN"
                  className="border border-slate-300 rounded-lg px-3 py-2 text-sm w-36 tracking-widest"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (passcodeInput.length !== 4) {
                      setPasscodeMsg('Enter exactly 4 digits');
                      return;
                    }
                    localStorage.setItem('vyparcraft_passcode', passcodeInput);
                    setPasscodeEnabled(true);
                    setPasscodeMsg('4-digit passcode enabled');
                  }}
                  className="bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 rounded-lg text-xs font-semibold"
                >
                  Save Passcode
                </button>
                <button
                  type="button"
                  onClick={() => {
                    localStorage.removeItem('vyparcraft_passcode');
                    setPasscodeEnabled(false);
                    setPasscodeInput('');
                    setPasscodeMsg('Passcode lock removed');
                  }}
                  className="bg-slate-100 hover:bg-slate-200 text-slate-700 px-3 py-2 rounded-lg text-xs font-medium"
                >
                  Disable Lock
                </button>
                {passcodeMsg && <span className="text-xs text-emerald-700 font-medium">{passcodeMsg}</span>}
              </div>
            </div>

            <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
              <h3 className="font-semibold text-slate-800">Full JSON Backup &amp; Restore</h3>
              <p className="text-xs text-slate-500">Download a complete offline JSON snapshot of {company.name} or restore parties &amp; items from a backup.</p>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={async () => {
                    const [parties, items, invoices, payments, expenses, estimates, banks, cheques, loans] = await Promise.all([
                      api.getParties(company.id),
                      api.getItems(company.id),
                      api.getInvoices(company.id),
                      api.getPayments(company.id),
                      api.getExpenses(company.id),
                      api.getEstimates(company.id),
                      api.getBankAccounts(company.id),
                      api.getCheques(company.id),
                      api.getLoans(company.id),
                    ]);
                    const snapshot = {
                      app: 'VyparCraft',
                      exported_at: new Date().toISOString(),
                      company,
                      parties,
                      items,
                      invoices,
                      payments,
                      expenses,
                      estimates,
                      banks,
                      cheques,
                      loans,
                    };
                    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `vyparcraft-backup-${company.id}-${new Date().toISOString().slice(0, 10)}.json`;
                    a.click();
                    URL.revokeObjectURL(url);
                    setBackupMsg('Backup JSON downloaded');
                  }}
                  className="bg-slate-900 hover:bg-slate-800 text-white px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer"
                >
                  Download Full Backup (.json)
                </button>
                <label className="cursor-pointer bg-slate-100 hover:bg-slate-200 text-slate-700 px-3 py-2 rounded-lg text-xs font-semibold">
                  Restore Parties &amp; Items JSON
                  <input
                    type="file"
                    accept=".json"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      const reader = new FileReader();
                      reader.onload = async () => {
                        try {
                          const data = JSON.parse(String(reader.result || '{}'));
                          let restored = 0;
                          if (Array.isArray(data.parties)) {
                            for (const p of data.parties) {
                              await api.createParty({ ...p, company_id: company.id });
                              restored++;
                            }
                          }
                          if (Array.isArray(data.items)) {
                            for (const it of data.items) {
                              await api.createItem({ ...it, company_id: company.id });
                              restored++;
                            }
                          }
                          setBackupMsg(`Restored ${restored} master records`);
                          await onRefresh();
                        } catch {
                          setBackupMsg('Invalid backup JSON file');
                        }
                      };
                      reader.readAsText(f);
                    }}
                  />
                </label>
                {backupMsg && <span className="text-xs font-medium text-emerald-700">{backupMsg}</span>}
              </div>
            </div>
          </div>
        )}

        {settingsTab === 'TRANSACTION MESSAGE' && (
          <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-center justify-between border-b pb-3">
              <div>
                <h3 className="font-bold text-slate-900">Transaction Message (WhatsApp / SMS)</h3>
                <p className="text-xs text-slate-500">Customize automated WhatsApp &amp; SMS templates for Sale, Payment &amp; Reminders</p>
              </div>
              {tabSavedMsg && <span className="text-xs font-medium text-emerald-700">{tabSavedMsg}</span>}
            </div>
            <div className="space-y-3 text-sm">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Sale Invoice Template</label>
                <textarea rows={2} value={txMsgSale} onChange={(e) => setTxMsgSale(e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Payment Receipt Template</label>
                <textarea rows={2} value={txMsgPayment} onChange={(e) => setTxMsgPayment(e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Payment Reminder Template</label>
                <textarea rows={2} value={txMsgReminder} onChange={(e) => setTxMsgReminder(e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs" />
              </div>
              <button
                type="button"
                onClick={() => {
                  localStorage.setItem('vyparcraft_msg_sale', txMsgSale);
                  localStorage.setItem('vyparcraft_msg_pay', txMsgPayment);
                  localStorage.setItem('vyparcraft_msg_rem', txMsgReminder);
                  setTabSavedMsg('Message templates saved');
                  setTimeout(() => setTabSavedMsg(''), 2000);
                }}
                className="inline-flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 text-white px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" /> Save Templates
              </button>
            </div>
          </div>
        )}

        {settingsTab === 'PARTY' && (
          <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-center justify-between border-b pb-3">
              <h3 className="font-bold text-slate-900">Party Settings</h3>
              {tabSavedMsg && <span className="text-xs font-medium text-emerald-700">{tabSavedMsg}</span>}
            </div>
            <div className="space-y-3 text-sm">
              <label className="flex items-center justify-between py-2 border-b border-slate-100 cursor-pointer">
                <span>Enable Loyalty Points for Parties</span>
                <input type="checkbox" checked={partyLoyalty} onChange={(e) => togglePref('vyparcraft_party_loyalty', e.target.checked, setPartyLoyalty)} className="w-4 h-4 accent-blue-600" />
              </label>
              <label className="flex items-center justify-between py-2 border-b border-slate-100 cursor-pointer">
                <span>Shipping Address on Sale / Purchase Forms &amp; Print</span>
                <input type="checkbox" checked={vPrefs.showShippingAddress} onChange={(e) => patchVPrefs({ showShippingAddress: e.target.checked })} className="w-4 h-4 accent-blue-600" />
              </label>
              <label className="flex items-center justify-between py-2 border-b border-slate-100 cursor-pointer">
                <span>Enable Additional Party Fields Master</span>
                <input type="checkbox" checked={partyCustomFields} onChange={(e) => togglePref('vyparcraft_party_fields', e.target.checked, setPartyCustomFields)} className="w-4 h-4 accent-blue-600" />
              </label>
              <div className="pt-2 space-y-2">
                <p className="text-xs font-bold text-slate-700 uppercase">Additional Fields 1–4 (VyaparApp Style)</p>
                {vPrefs.additionalPartyFields.map((fld, idx) => (
                  <div key={idx} className="flex flex-wrap items-center gap-3 text-xs bg-slate-50 px-3 py-2 rounded-lg border border-slate-200">
                    <label className="flex items-center gap-1.5 cursor-pointer font-semibold">
                      <input
                        type="checkbox"
                        checked={fld.enabled}
                        onChange={(e) => {
                          const next = vPrefs.additionalPartyFields.map((f, i) => (i === idx ? { ...f, enabled: e.target.checked } : f));
                          patchVPrefs({ additionalPartyFields: next });
                        }}
                      />
                      Field {idx + 1}
                    </label>
                    <input
                      value={fld.label}
                      onChange={(e) => {
                        const next = vPrefs.additionalPartyFields.map((f, i) => (i === idx ? { ...f, label: e.target.value } : f));
                        patchVPrefs({ additionalPartyFields: next });
                      }}
                      className="border border-slate-300 rounded px-2 py-1 bg-white w-44"
                    />
                    <label className="flex items-center gap-1.5 cursor-pointer text-slate-600">
                      <input
                        type="checkbox"
                        checked={fld.showInPrint}
                        onChange={(e) => {
                          const next = vPrefs.additionalPartyFields.map((f, i) => (i === idx ? { ...f, showInPrint: e.target.checked } : f));
                          patchVPrefs({ additionalPartyFields: next });
                        }}
                      />
                      Show In Print
                    </label>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {settingsTab === 'ITEM' && (
          <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-5">
            <div className="flex items-center justify-between border-b pb-3">
              <h3 className="font-bold text-slate-900">Item &amp; Inventory Settings</h3>
              {tabSavedMsg && <span className="text-xs font-medium text-emerald-700">{tabSavedMsg}</span>}
            </div>
            <div className="space-y-3 text-sm">
              <label className="flex items-center justify-between py-2 border-b border-slate-100 cursor-pointer">
                <span>Enable Batch No., Expiry &amp; Serial Tracking</span>
                <input type="checkbox" checked={itemBatchSerial} onChange={(e) => togglePref('vyparcraft_item_batch', e.target.checked, setItemBatchSerial)} className="w-4 h-4 accent-blue-600" />
              </label>
              <div className="flex items-center justify-between py-2 border-b border-slate-100">
                <span>Quantity Decimal Places</span>
                <select
                  value={vPrefs.qtyDecimals}
                  onChange={(e) => patchVPrefs({ qtyDecimals: Number(e.target.value) })}
                  className="border border-slate-300 rounded-lg px-3 py-1.5 text-xs bg-white"
                >
                  {[0, 1, 2, 3].map((d) => (
                    <option key={d} value={d}>{d} decimals</option>
                  ))}
                </select>
              </div>
              <div className="flex items-center justify-between py-2 border-b border-slate-100">
                <span>Default Low Stock Alert Threshold</span>
                <input
                  type="number"
                  min={0}
                  value={itemLowStockThreshold}
                  onChange={(e) => {
                    const v = Math.max(0, Number(e.target.value));
                    setItemLowStockThreshold(v);
                    setCompanyNumPref('vyparcraft_item_low_stock', v, company.id);
                  }}
                  className="w-24 border border-slate-300 rounded-lg px-3 py-1.5 text-sm text-right"
                />
              </div>
              <div className="pt-1">
                <p className="text-xs font-bold text-slate-700 uppercase mb-2">Invoice Item Table Columns &amp; Fields</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5 text-xs">
                  {[
                    { k: 'itemWiseTax', label: 'Item wise Tax (%)' },
                    { k: 'itemWiseDiscount', label: 'Item wise Discount (%)' },
                    { k: 'showItemDescCol', label: 'Item Description Column' },
                    { k: 'showMrpCol', label: 'MRP Column' },
                    { k: 'showBatchCol', label: 'Batch No. Column' },
                    { k: 'showExpDateCol', label: 'Expiry Date Column' },
                    { k: 'showMfgDateCol', label: 'Mfg Date Column' },
                    { k: 'showSerialCol', label: 'Serial No. / IMEI Column' },
                  ].map((opt) => (
                    <label key={opt.k} className="flex items-center gap-2 bg-slate-50 px-3 py-2 rounded-lg border border-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(vPrefs[opt.k as keyof VyaparPrefs])}
                        onChange={(e) => patchVPrefs({ [opt.k]: e.target.checked })}
                        className="accent-blue-600"
                      />
                      <span>{opt.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {settingsTab === 'SERVICE REMINDERS' && (
          <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-center justify-between border-b pb-3">
              <h3 className="font-bold text-slate-900">Service Reminders</h3>
              {tabSavedMsg && <span className="text-xs font-medium text-emerald-700">{tabSavedMsg}</span>}
            </div>
            <div className="space-y-3 text-sm">
              <div className="flex items-center justify-between">
                <span>Remind Before Due Date (Days)</span>
                <input
                  type="number"
                  min={1}
                  max={90}
                  value={serviceReminderDays}
                  onChange={(e) => setServiceReminderDays(Math.max(1, Number(e.target.value)))}
                  className="w-24 border border-slate-300 rounded-lg px-3 py-1.5 text-sm text-right"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Default Reminder Message</label>
                <textarea rows={2} value={serviceReminderMsg} onChange={(e) => setServiceReminderMsg(e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs" />
              </div>
              <button
                type="button"
                onClick={() => {
                  localStorage.setItem('vyparcraft_srv_days', String(serviceReminderDays));
                  localStorage.setItem('vyparcraft_srv_msg', serviceReminderMsg);
                  setTabSavedMsg('Service reminder defaults saved');
                  setTimeout(() => setTabSavedMsg(''), 2000);
                }}
                className="inline-flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 text-white px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" /> Save Reminder Settings
              </button>
            </div>
          </div>
        )}

        {settingsTab === 'MULTI CURRENCY' && (
          <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-center justify-between border-b pb-3">
              <h3 className="font-bold text-slate-900">Multi Currency &amp; Exchange Rates</h3>
              {tabSavedMsg && <span className="text-xs font-medium text-emerald-700">{tabSavedMsg}</span>}
            </div>
            <div className="space-y-3 text-sm">
              <label className="flex items-center justify-between py-2 border-b border-slate-100 cursor-pointer">
                <span>Enable Multi-Currency Display (INR / USD / AED)</span>
                <input type="checkbox" checked={multiCurrencyEnabled} onChange={(e) => togglePref('vyparcraft_multi_ccy', e.target.checked, setMultiCurrencyEnabled)} className="w-4 h-4 accent-blue-600" />
              </label>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">1 USD = (INR ₹)</label>
                  <input value={usdRate} onChange={(e) => setUsdRate(e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-1.5 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">1 AED = (INR ₹)</label>
                  <input value={aedRate} onChange={(e) => setAedRate(e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-1.5 text-sm" />
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  localStorage.setItem('vyparcraft_rate_usd', usdRate);
                  localStorage.setItem('vyparcraft_rate_aed', aedRate);
                  setTabSavedMsg('Exchange rates saved');
                  setTimeout(() => setTabSavedMsg(''), 2000);
                }}
                className="inline-flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 text-white px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" /> Save Exchange Rates
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
