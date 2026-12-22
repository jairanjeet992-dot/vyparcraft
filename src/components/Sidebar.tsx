import React, { useState } from 'react';
import {
  BarChart3,
  Bot,
  Building2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  FileSpreadsheet,
  History,
  Home,
  Landmark,
  Layers,
  Package,
  Plus,
  ReceiptText,
  Search,
  Settings,
  ShieldCheck,
  TrendingUp,
  Users,
  Wallet,
  Wrench,
} from 'lucide-react';
import { getCompanyBoolPref } from '../utils/appPrefs';
import type { Company } from '../types';

export type NavTab =
  | 'dashboard'
  | 'ca_suite'
  | 'accountant_tools'
  | 'tax_assistant'
  | 'billing'
  | 'estimates'
  | 'payments'
  | 'banking'
  | 'parties'
  | 'items'
  | 'inventory_adv'
  | 'reports'
  | 'returns'
  | 'audit'
  | 'settings';

interface SidebarProps {
  activeTab: NavTab;
  activeSubKey?: string;
  onSelectTab: (tab: NavTab, subTab?: string, isQuickAdd?: boolean) => void;
  companies: Company[];
  activeCompany: Company | null;
  onSwitchCompany: (id: number) => void;
  quickSearch: string;
  onQuickSearchChange: (q: string) => void;
  onQuickSearchSubmit: () => void;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
}

interface NavChild {
  id: NavTab;
  subTab?: string;
  hasPlus?: boolean;
  label: string;
  icon: React.FC<{ className?: string }>;
}

interface NavEntry {
  key: string;
  label: string;
  icon: React.FC<{ className?: string }>;
  tab?: NavTab;
  quickPlusTab?: NavTab;
  children?: NavChild[];
}

const NAV_ENTRIES: NavEntry[] = [
  { key: 'home', label: 'Home', icon: Home, tab: 'dashboard' },
  { key: 'parties', label: 'Parties', icon: Users, tab: 'parties', quickPlusTab: 'parties' },
  { key: 'items', label: 'Items', icon: Package, tab: 'items', quickPlusTab: 'items' },
  {
    key: 'sale',
    label: 'Sale',
    icon: ReceiptText,
    children: [
      { id: 'billing', subTab: 'sale', hasPlus: true, label: 'Sale Invoices', icon: ReceiptText },
      { id: 'estimates', subTab: 'estimate', hasPlus: true, label: 'Estimate/ Quotation', icon: ClipboardList },
      { id: 'estimates', subTab: 'proforma', hasPlus: true, label: 'Proforma Invoice', icon: ClipboardList },
      { id: 'payments', subTab: 'payment_in', hasPlus: true, label: 'Payment-In', icon: Wallet },
      { id: 'estimates', subTab: 'sale_order', hasPlus: true, label: 'Sale Order', icon: ClipboardList },
      { id: 'estimates', subTab: 'delivery_challan', hasPlus: true, label: 'Delivery Challan', icon: ClipboardList },
      { id: 'billing', subTab: 'credit_note', hasPlus: true, label: 'Sale Return/ Credit Note', icon: ReceiptText },
      { id: 'billing', subTab: 'pos', label: 'VyparCraft POS', icon: ReceiptText },
    ],
  },
  {
    key: 'purchase',
    label: 'Purchase & Expense',
    icon: Wallet,
    children: [
      { id: 'billing', subTab: 'purchase', hasPlus: true, label: 'Purchase Bills', icon: ReceiptText },
      { id: 'payments', subTab: 'payment_out', hasPlus: true, label: 'Payment-Out', icon: Wallet },
      { id: 'payments', subTab: 'expenses', hasPlus: true, label: 'Expenses', icon: Wallet },
      { id: 'estimates', subTab: 'purchase_order', hasPlus: true, label: 'Purchase Order', icon: ClipboardList },
      { id: 'billing', subTab: 'debit_note', hasPlus: true, label: 'Purchase Return/ Dr. Note', icon: ReceiptText },
    ],
  },
  {
    key: 'grow',
    label: 'Grow Your Business',
    icon: TrendingUp,
    children: [
      { id: 'ca_suite', label: 'CA Practice & Automation', icon: ShieldCheck },
      { id: 'accountant_tools', label: 'Accountant Tools', icon: FileSpreadsheet },
      { id: 'tax_assistant', label: 'Smart Tax Assistant & ITR-4', icon: Bot },
      { id: 'payments', subTab: 'reminders', label: 'Service Reminders & Loyalty', icon: TrendingUp },
    ],
  },
  {
    key: 'banking',
    label: 'Cash & Bank',
    icon: Landmark,
    children: [
      { id: 'banking', subTab: 'banks', hasPlus: true, label: 'Bank Accounts', icon: Landmark },
      { id: 'banking', subTab: 'cash', hasPlus: true, label: 'Cash In Hand', icon: Wallet },
      { id: 'banking', subTab: 'cheques', label: 'Cheques', icon: ReceiptText },
      { id: 'banking', subTab: 'loans', hasPlus: true, label: 'Loan Accounts', icon: Building2 },
    ],
  },
  { key: 'reports', label: 'Reports', icon: BarChart3, tab: 'reports' },
  {
    key: 'utilities',
    label: 'Utilities',
    icon: Wrench,
    children: [
      { id: 'returns', label: 'GST Returns (1/3B/2B/4/9)', icon: FileSpreadsheet },
      { id: 'returns', subTab: 'recon', label: 'GST Recon (2A/2B/IMS)', icon: ShieldCheck },
      { id: 'inventory_adv', label: 'Batch, Transfer & OCR', icon: Layers },
      { id: 'audit', label: 'Audit Trail', icon: History },
    ],
  },
  { key: 'settings', label: 'Settings', icon: Settings, tab: 'settings' },
];

export function Sidebar({
  activeTab,
  activeSubKey,
  onSelectTab,
  companies,
  activeCompany,
  onSwitchCompany,
  quickSearch,
  onQuickSearchChange,
  onQuickSearchSubmit,
  searchInputRef,
}: SidebarProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({
    sale: true,
    purchase: false,
    grow: false,
    utilities: false,
  });

  const toggleGroup = (key: string) => {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const isChildVisible = (child: NavChild): boolean => {
    const cid = activeCompany?.id;
    if (child.id === 'estimates') {
      if (child.subTab === 'estimate' && !getCompanyBoolPref('vyparcraft_mod_estimate', true, cid)) return false;
      if (child.subTab === 'proforma' && !getCompanyBoolPref('vyparcraft_mod_proforma', true, cid)) return false;
      if ((child.subTab === 'sale_order' || child.subTab === 'purchase_order') && !getCompanyBoolPref('vyparcraft_mod_order', true, cid)) return false;
      if (child.subTab === 'delivery_challan' && !getCompanyBoolPref('vyparcraft_mod_challan', true, cid)) return false;
    }
    if (child.id === 'audit' && activeCompany?.audit_logging_enabled === 0) return false;
    return true;
  };

  return (
    <aside className="no-print w-64 bg-slate-900 text-slate-100 flex flex-col shrink-0 min-h-screen border-r border-slate-800 select-none">
      {/* Brand + Open Anything (Ctrl+F) */}
      <div className="px-3 pt-3 pb-2.5 border-b border-slate-800 space-y-2.5">
        <div className="flex items-center gap-2.5 px-1">
          <div className="w-7 h-7 rounded-md bg-rose-600 flex items-center justify-center font-bold text-xs text-white shadow-xs">
            VC
          </div>
          <div className="leading-tight">
            <h1 className="font-bold text-sm tracking-tight text-white">VyparCraft</h1>
            <p className="text-[10px] text-slate-400">GST Billing &amp; TaxOne</p>
          </div>
        </div>

        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            ref={searchInputRef}
            value={quickSearch}
            onChange={(e) => onQuickSearchChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onQuickSearchSubmit();
            }}
            placeholder="Open Anything (Ctrl+F)"
            className="w-full pl-8 pr-3 py-1.5 bg-slate-800 border border-slate-700 rounded-full text-xs text-slate-100 placeholder:opacity-65 focus:outline-none focus:ring-1 focus:ring-rose-500"
          />
        </div>
      </div>

      {/* Single-column Vyapar-style Navigation */}
      <nav className="flex-1 py-2 overflow-y-auto space-y-0.5">
        {NAV_ENTRIES.map((entry) => {
          const Icon = entry.icon;
          const isDirectActive = entry.tab === activeTab;
          const hasActiveChild = entry.children?.some((c) => c.id === activeTab) ?? false;
          const isOpen = expanded[entry.key] || hasActiveChild;

          if (entry.children) {
            return (
              <div key={entry.key}>
                <button
                  type="button"
                  onClick={() => toggleGroup(entry.key)}
                  className={`w-full flex items-center justify-between px-4 py-2 text-[13px] font-medium transition-colors border-l-4 ${
                    hasActiveChild
                      ? 'border-rose-600 bg-slate-800/80 text-white'
                      : 'border-transparent text-slate-300 hover:bg-slate-800/60 hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    <Icon className="w-4 h-4 shrink-0 text-slate-400" />
                    <span className="truncate">{entry.label}</span>
                  </span>
                  {isOpen ? (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  )}
                </button>
                {isOpen && (
                  <div className="bg-slate-950/35 py-0.5">
                    {entry.children.filter(isChildVisible).map((child) => {
                      const ChildIcon = child.icon;
                      const childActive = child.subTab
                        ? activeTab === child.id && activeSubKey === `${child.id}:${child.subTab}`
                        : activeTab === child.id && !activeSubKey;
                      return (
                        <div
                          key={`${child.id}-${child.subTab || child.label}`}
                          className={`w-full flex items-center justify-between pl-8 pr-3 py-1.5 text-xs transition-colors border-l-4 ${
                            childActive
                              ? 'border-rose-600 bg-slate-800 text-white font-semibold'
                              : 'border-transparent text-slate-400 hover:text-slate-100 hover:bg-slate-800/40'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => onSelectTab(child.id, child.subTab, false)}
                            className="flex items-center gap-2.5 truncate flex-1 text-left cursor-pointer"
                          >
                            <ChildIcon className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">{child.label}</span>
                          </button>
                          {child.hasPlus && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelectTab(child.id, child.subTab, true);
                              }}
                              title={`Quick Add ${child.label}`}
                              className="p-0.5 rounded hover:bg-slate-700 text-slate-400 hover:text-white cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5 shrink-0" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          }

          return (
            <button
              key={entry.key}
              type="button"
              onClick={() => entry.tab && onSelectTab(entry.tab)}
              className={`w-full flex items-center justify-between px-4 py-2 text-[13px] font-medium transition-colors border-l-4 ${
                isDirectActive
                  ? 'border-rose-600 bg-slate-800 text-white font-semibold'
                  : 'border-transparent text-slate-300 hover:bg-slate-800/60 hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2.5 truncate">
                <Icon className={`w-4 h-4 shrink-0 ${isDirectActive ? 'text-white' : 'text-slate-400'}`} />
                <span className="truncate">{entry.label}</span>
              </span>
              {entry.quickPlusTab && (
                <Plus className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              )}
            </button>
          );
        })}
      </nav>

      {/* Bottom Company Switcher ("My Company >" style) */}
      <div className="p-3 border-t border-slate-800 bg-slate-950/40 space-y-1.5">
        <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-slate-400 px-1">
          <span className="flex items-center gap-1">
            <Building2 className="w-3 h-3" /> My Company
          </span>
          {activeCompany && (
            <span className="px-1.5 py-0.5 rounded bg-slate-800 text-emerald-400 capitalize text-[10px]">
              {activeCompany.tax_regime}
            </span>
          )}
        </div>
        <select
          value={activeCompany?.id ?? ''}
          onChange={(e) => onSwitchCompany(Number(e.target.value))}
          className="w-full bg-slate-800 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:ring-1 focus:ring-rose-500"
        >
          {companies.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        {activeCompany && (
          <p className="text-[10px] text-slate-400 px-1 truncate">
            GSTIN: {activeCompany.gstin || 'Unregistered'}
          </p>
        )}
      </div>
    </aside>
  );
}
