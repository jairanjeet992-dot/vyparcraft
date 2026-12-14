import React, { useEffect, useState } from 'react';
import { Lock, Plus, Save, Search, Trash2, UserPlus } from 'lucide-react';
import { api } from '../api';
import type { AppUser, AuditTrail, Company, TaxRegime, UserRole } from '../types';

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

type SettingsTab = 'GENERAL' | 'TRANSACTION' | 'TAXES & GST' | 'MULTI FIRM & STAFF' | 'BACKUP & LOCK';

const SETTINGS_TABS: SettingsTab[] = [
  'GENERAL',
  'TRANSACTION',
  'TAXES & GST',
  'MULTI FIRM & STAFF',
  'BACKUP & LOCK',
];

function loadBoolPref(key: string, fallback: boolean): boolean {
  const raw = localStorage.getItem(key);
  return raw === null ? fallback : raw === 'true';
}

export function SettingsView({ company, states, users, onRefresh, onSelectCompany }: SettingsViewProps) {
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('GENERAL');
  const [settingsSearch, setSettingsSearch] = useState('');

  const [name, setName] = useState(company.name);
  const [gstin, setGstin] = useState(company.gstin);
  const [stateCode, setStateCode] = useState(company.state_code);
  const [taxRegime, setTaxRegime] = useState<TaxRegime>(company.tax_regime);
  const [booksLockedUntil, setBooksLockedUntil] = useState(company.books_locked_until || '');
  const [address, setAddress] = useState(company.address);
  const [saved, setSaved] = useState(false);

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

  // VyaparApp-style GENERAL toggles persisted locally
  const [decimals, setDecimals] = useState(() => Number(localStorage.getItem('vyparcraft_decimals') || 2));
  const [showGstin, setShowGstin] = useState(() => loadBoolPref('vyparcraft_show_gstin', true));
  const [stopNegStock, setStopNegStock] = useState(() => loadBoolPref('vyparcraft_stop_neg_stock', true));
  const [enableEstimate, setEnableEstimate] = useState(() => loadBoolPref('vyparcraft_mod_estimate', true));
  const [enableProforma, setEnableProforma] = useState(() => loadBoolPref('vyparcraft_mod_proforma', true));
  const [enableOrder, setEnableOrder] = useState(() => loadBoolPref('vyparcraft_mod_order', true));
  const [enableChallan, setEnableChallan] = useState(() => loadBoolPref('vyparcraft_mod_challan', true));
  const [enableGodown, setEnableGodown] = useState(() => loadBoolPref('vyparcraft_mod_godown', true));
  const [auditTrailOn, setAuditTrailOn] = useState(() => loadBoolPref('vyparcraft_audit_on', true));
  const [zoomPct, setZoomPct] = useState(() => Number(localStorage.getItem('vyparcraft_zoom') || 100));
  const [zoomApplied, setZoomApplied] = useState(false);

  useEffect(() => {
    if (window.vyparcraftDesktop) {
      void window.vyparcraftDesktop.storeGet('autoLaunch').then((v) => setAutoLaunch(Boolean(v)));
    }
    const savedZoom = Number(localStorage.getItem('vyparcraft_zoom') || 100);
    if (savedZoom && savedZoom !== 100) {
      document.documentElement.style.zoom = `${savedZoom}%`;
    }
  }, []);

  const togglePref = (key: string, next: boolean, setter: (v: boolean) => void) => {
    setter(next);
    localStorage.setItem(key, String(next));
  };

  const handleSaveCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    const st = states.find((s) => s.code === stateCode);
    await api.updateCompany(company.id, {
      ...company,
      name,
      gstin,
      state_code: stateCode,
      state_name: st?.name ?? company.state_name,
      tax_regime: taxRegime,
      books_locked_until: booksLockedUntil,
      address,
    });
    setSaved(true);
    setTimeout(() => setSaved(false), 2500);
    await onRefresh();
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

  const visibleTabs = SETTINGS_TABS.filter((t) =>
    !settingsSearch.trim() || t.toLowerCase().includes(settingsSearch.trim().toLowerCase()),
  );

  return (
    <div className="flex flex-col lg:flex-row bg-white rounded-xl border border-slate-200 overflow-hidden min-h-[75vh]">
      {/* Left Dark Settings Sub-Sidebar matching VyaparApp */}
      <aside className="no-print w-full lg:w-60 bg-slate-900 text-slate-100 shrink-0 flex flex-col">
        <div className="p-4 border-b border-slate-800 space-y-3">
          <h2 className="text-base font-bold text-white">Settings</h2>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={settingsSearch}
              onChange={(e) => setSettingsSearch(e.target.value)}
              placeholder="Search settings..."
              className="w-full pl-8 pr-2.5 py-1.5 bg-slate-800 border border-slate-700 rounded-md text-xs text-slate-100 placeholder:opacity-65 focus:outline-none"
            />
          </div>
        </div>
        <nav className="py-2 flex-1">
          {visibleTabs.map((t) => {
            const active = settingsTab === t;
            return (
              <button
                key={t}
                type="button"
                onClick={() => setSettingsTab(t)}
                className={`w-full text-left px-4 py-3 text-xs font-semibold tracking-wide transition-colors ${
                  active ? 'bg-white text-slate-900' : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                {t}
              </button>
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
                      localStorage.setItem('vyparcraft_decimals', String(v));
                    }}
                    className="w-14 border border-slate-300 rounded px-2 py-1 text-xs text-center"
                  />
                </div>

                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input type="checkbox" checked={showGstin} onChange={(e) => togglePref('vyparcraft_show_gstin', e.target.checked, setShowGstin)} />
                  GSTIN Number on Invoices
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input type="checkbox" checked={stopNegStock} onChange={(e) => togglePref('vyparcraft_stop_neg_stock', e.target.checked, setStopNegStock)} />
                  Stop Sale on Negative Stock
                </label>
              </div>

              <div className="space-y-2.5">
                <h3 className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">More Transactions</h3>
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

            {/* Column 2: Multi Firm + Godown */}
            <div className="space-y-6">
              <div className="space-y-3">
                <h3 className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">Multi Firm</h3>
                <div className="p-3 rounded-lg border-2 border-blue-500 bg-blue-50/30 flex items-center justify-between text-xs">
                  <div>
                    <p className="font-bold text-slate-900">{company.name}</p>
                    <p className="text-[11px] text-slate-500">{company.gstin || 'Unregistered'} • {company.state_name}</p>
                  </div>
                  <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-700 text-[10px] font-bold">DEFAULT</span>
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
                <h3 className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">Stock Transfer Between Godowns</h3>
                <p className="text-xs text-slate-500">
                  Manage stores/godowns and transfer stock seamlessly across branches.
                </p>
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input type="checkbox" checked={enableGodown} onChange={(e) => togglePref('vyparcraft_mod_godown', e.target.checked, setEnableGodown)} />
                  Godown management &amp; Stock transfer
                </label>
              </div>
            </div>

            {/* Column 3: Backup & History + Screen Zoom */}
            <div className="space-y-6">
              <div className="space-y-3">
                <h3 className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">Backup &amp; History</h3>
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input type="checkbox" checked={auditTrailOn} onChange={(e) => togglePref('vyparcraft_audit_on', e.target.checked, setAuditTrailOn)} />
                  Audit Trail (Immutable Log)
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
                  onClick={() => setSettingsTab('BACKUP & LOCK')}
                  className="text-xs font-semibold text-blue-600 hover:underline"
                >
                  Configure Close-Book Lock →
                </button>
              </div>

              <div className="space-y-3">
                <h3 className="text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">Customize Your View</h3>
                <p className="text-xs text-slate-500">Choose Your Screen Zoom/Scale ({zoomPct}%)</p>
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    min={70}
                    max={130}
                    step={5}
                    value={zoomPct}
                    onChange={(e) => setZoomPct(Number(e.target.value))}
                    className="flex-1 accent-blue-600"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      localStorage.setItem('vyparcraft_zoom', String(zoomPct));
                      document.documentElement.style.zoom = `${zoomPct}%`;
                      setZoomApplied(true);
                      setTimeout(() => setZoomApplied(false), 2000);
                    }}
                    className="px-3 py-1 rounded-full bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold"
                  >
                    Apply
                  </button>
                </div>
                {zoomApplied && <p className="text-[11px] text-emerald-600 font-medium">Zoom set to {zoomPct}%</p>}
              </div>
            </div>
          </div>
        )}

        {(settingsTab === 'TRANSACTION' || settingsTab === 'TAXES & GST') && (
          <form onSubmit={handleSaveCompany} className="space-y-4 max-w-2xl">
            <h3 className="text-base font-bold text-slate-900 border-b pb-2">Company &amp; GST Compliance Setup</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Legal Name</label>
                <input value={name} onChange={(e) => setName(e.target.value)} required className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">GSTIN</label>
                <input value={gstin} onChange={(e) => setGstin(e.target.value.toUpperCase())} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm uppercase" />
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
                <label className="block text-xs font-medium text-slate-600 mb-1">GST Tax Regime</label>
                <select value={taxRegime} onChange={(e) => setTaxRegime(e.target.value as TaxRegime)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm">
                  <option value="regular">Regular (Tax Invoice + ITC)</option>
                  <option value="composition">Composition Scheme (Bill of Supply)</option>
                </select>
              </div>
              <div className="md:col-span-2">
                <label className="block text-xs font-medium text-slate-600 mb-1">Registered Address</label>
                <input value={address} onChange={(e) => setAddress(e.target.value)} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
              </div>
            </div>
            <div className="flex items-center gap-3">
              <button type="submit" className="inline-flex items-center gap-2 bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 rounded-lg text-sm font-medium">
                <Save className="w-4 h-4" /> Save Settings
              </button>
              {saved && <span className="text-sm text-emerald-600 font-medium">Saved!</span>}
            </div>
          </form>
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

        {settingsTab === 'BACKUP & LOCK' && (
          <div className="space-y-6 max-w-2xl">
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
          </div>
        )}
      </div>
    </div>
  );
}
