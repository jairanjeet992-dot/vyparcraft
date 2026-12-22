import React, { useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  BarChart3,
  Bot,
  Building2,
  Calculator,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  CreditCard,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  History,
  Home,
  Landmark,
  Layers,
  Menu,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Receipt,
  ReceiptText,
  Scale,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Store,
  Truck,
  Users,
  Wallet,
  X,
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
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export interface NavChild {
  id: NavTab;
  subTab?: string;
  hasPlus?: boolean;
  label: string;
  keywords?: string;
  icon: React.FC<{ className?: string }>;
}

interface NavGroup {
  key: string;
  section: string;
  label: string;
  icon: React.FC<{ className?: string }>;
  tab?: NavTab;
  quickPlusTab?: NavTab;
  keywords?: string;
  children?: NavChild[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    key: 'dashboard',
    section: 'Overview',
    label: 'Dashboard',
    icon: Home,
    tab: 'dashboard',
    keywords: 'home overview summary kpi',
  },
  {
    key: 'sales',
    section: 'Transactions',
    label: 'Sales',
    icon: ReceiptText,
    children: [
      { id: 'billing', subTab: 'sale', hasPlus: true, label: 'Sale Invoices', icon: ReceiptText, keywords: 'invoice bill tax sale' },
      { id: 'billing', subTab: 'pos', label: 'POS Billing', icon: Store, keywords: 'pos counter retail' },
      { id: 'estimates', subTab: 'estimate', hasPlus: true, label: 'Estimates / Quotes', icon: ClipboardList, keywords: 'quotation quote' },
      { id: 'estimates', subTab: 'proforma', hasPlus: true, label: 'Proforma Invoices', icon: FileText, keywords: 'proforma' },
      { id: 'estimates', subTab: 'sale_order', hasPlus: true, label: 'Sale Orders', icon: FileCheck2, keywords: 'order' },
      { id: 'estimates', subTab: 'delivery_challan', hasPlus: true, label: 'Delivery Challans', icon: Truck, keywords: 'challan dispatch' },
      { id: 'billing', subTab: 'credit_note', hasPlus: true, label: 'Credit Notes / Returns', icon: ArrowLeftRight, keywords: 'sale return credit note' },
      { id: 'payments', subTab: 'payment_in', hasPlus: true, label: 'Payment-In', icon: Wallet, keywords: 'receipt collection received' },
    ],
  },
  {
    key: 'purchases',
    section: 'Transactions',
    label: 'Purchases & Expenses',
    icon: Receipt,
    children: [
      { id: 'billing', subTab: 'purchase', hasPlus: true, label: 'Purchase Bills', icon: Receipt, keywords: 'purchase vendor bill' },
      { id: 'estimates', subTab: 'purchase_order', hasPlus: true, label: 'Purchase Orders', icon: ClipboardList, keywords: 'po order' },
      { id: 'billing', subTab: 'debit_note', hasPlus: true, label: 'Debit Notes / Returns', icon: ArrowLeftRight, keywords: 'purchase return debit note' },
      { id: 'payments', subTab: 'payment_out', hasPlus: true, label: 'Payment-Out', icon: Wallet, keywords: 'vendor payment paid' },
      { id: 'payments', subTab: 'expenses', hasPlus: true, label: 'Expenses', icon: CreditCard, keywords: 'expense overhead' },
    ],
  },
  {
    key: 'parties',
    section: 'Masters & Stock',
    label: 'Parties',
    icon: Users,
    tab: 'parties',
    quickPlusTab: 'parties',
    keywords: 'customers suppliers vendors ledgers',
  },
  {
    key: 'items',
    section: 'Masters & Stock',
    label: 'Items & Stock',
    icon: Package,
    tab: 'items',
    quickPlusTab: 'items',
    keywords: 'products inventory hsn stock',
  },
  {
    key: 'inventory_adv',
    section: 'Masters & Stock',
    label: 'Batches, Transfer & OCR',
    icon: Layers,
    tab: 'inventory_adv',
    keywords: 'batch godown manufacturing bill ocr scan',
  },
  {
    key: 'banking',
    section: 'Money & Banking',
    label: 'Cash & Banking',
    icon: Landmark,
    children: [
      { id: 'banking', subTab: 'banks', hasPlus: true, label: 'Bank Accounts', icon: Landmark, keywords: 'bank statement import' },
      { id: 'banking', subTab: 'cash', hasPlus: true, label: 'Cash In Hand', icon: Wallet, keywords: 'cashbook petty cash' },
      { id: 'banking', subTab: 'cheques', label: 'Cheques', icon: ReceiptText, keywords: 'pdc cheque' },
      { id: 'banking', subTab: 'loans', hasPlus: true, label: 'Loan Accounts', icon: Building2, keywords: 'emi loan' },
    ],
  },
  {
    key: 'gst_ca',
    section: 'GST, CA & Tax',
    label: 'GST & Tax Suite',
    icon: ShieldCheck,
    children: [
      { id: 'returns', label: 'GST Returns (1/3B/2B/4/9)', icon: FileSpreadsheet, keywords: 'gstr1 gstr3b filing' },
      { id: 'returns', subTab: 'recon', label: 'GST Recon (2A/2B/IMS)', icon: Scale, keywords: 'reconciliation mismatch itc' },
      { id: 'ca_suite', label: 'CA Practice & Automation', icon: ShieldCheck, keywords: 'ca client tally push' },
      { id: 'accountant_tools', label: 'Accountant Tools', icon: Calculator, keywords: 'journal ledger trial' },
      { id: 'tax_assistant', label: 'Smart Tax Assistant & ITR-4', icon: Bot, keywords: 'ai assistant itr4' },
      { id: 'payments', subTab: 'reminders', label: 'Reminders & Loyalty', icon: Sparkles, keywords: 'followup whatsapp' },
    ],
  },
  {
    key: 'reports',
    section: 'Reports & System',
    label: 'Reports',
    icon: BarChart3,
    tab: 'reports',
    keywords: 'profit loss balance sheet daybook',
  },
  {
    key: 'audit',
    section: 'Reports & System',
    label: 'Audit Trail',
    icon: History,
    tab: 'audit',
    keywords: 'logs history activity',
  },
  {
    key: 'settings',
    section: 'Reports & System',
    label: 'Settings',
    icon: Settings,
    tab: 'settings',
    keywords: 'company gstin print passcode backup',
  },
];

function isChildExactMatch(child: NavChild, activeTab: NavTab, activeSubKey?: string): boolean {
  if (child.subTab) {
    return activeTab === child.id && activeSubKey === `${child.id}:${child.subTab}`;
  }
  return activeTab === child.id && (!activeSubKey || activeSubKey === child.id);
}

export function getActiveNavTitle(activeTab: NavTab, activeSubKey?: string): { section: string; title: string } {
  for (const group of NAV_GROUPS) {
    if (group.tab === activeTab && !group.children) {
      return { section: group.section, title: group.label };
    }
    if (group.children) {
      const matched = group.children.find((c) => isChildExactMatch(c, activeTab, activeSubKey));
      if (matched) {
        return { section: group.label, title: matched.label };
      }
    }
  }
  // Fallback if activeSubKey wasn't set for a grouped tab
  for (const group of NAV_GROUPS) {
    const fallback = group.children?.find((c) => c.id === activeTab);
    if (fallback) {
      return { section: group.label, title: fallback.label };
    }
  }
  return { section: 'VyparCraft', title: 'Workspace' };
}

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
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({
    sales: true,
    purchases: true,
    banking: false,
    gst_ca: false,
  });

  const isChildVisible = (child: NavChild): boolean => {
    const cid = activeCompany?.id;
    if (child.id === 'estimates') {
      if (child.subTab === 'estimate' && !getCompanyBoolPref('vyparcraft_mod_estimate', true, cid)) return false;
      if (child.subTab === 'proforma' && !getCompanyBoolPref('vyparcraft_mod_proforma', true, cid)) return false;
      if ((child.subTab === 'sale_order' || child.subTab === 'purchase_order') && !getCompanyBoolPref('vyparcraft_mod_order', true, cid)) return false;
      if (child.subTab === 'delivery_challan' && !getCompanyBoolPref('vyparcraft_mod_challan', true, cid)) return false;
    }
    return true;
  };

  const isEntryVisible = (entry: NavGroup): boolean => {
    if (entry.tab === 'audit' && activeCompany?.audit_logging_enabled === 0) return false;
    return true;
  };

  const quickNavMatches = useMemo(() => {
    const q = quickSearch.trim().toLowerCase();
    if (!q) return [];
    const results: Array<{ label: string; group: string; tab: NavTab; subTab?: string }> = [];
    for (const g of NAV_GROUPS) {
      if (!isEntryVisible(g)) continue;
      if (g.tab && (g.label.toLowerCase().includes(q) || g.keywords?.includes(q))) {
        results.push({ label: g.label, group: g.section, tab: g.tab });
      }
      if (g.children) {
        for (const c of g.children) {
          if (!isChildVisible(c)) continue;
          if (c.label.toLowerCase().includes(q) || c.keywords?.includes(q)) {
            results.push({ label: c.label, group: g.label, tab: c.id, subTab: c.subTab });
          }
        }
      }
    }
    return results.slice(0, 6);
  }, [quickSearch, activeCompany]);

  const toggleGroup = (key: string) => {
    if (collapsed) {
      onToggleCollapse();
      setExpanded((prev) => ({ ...prev, [key]: true }));
      return;
    }
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleSelect = (tab: NavTab, subTab?: string, isQuickAdd?: boolean) => {
    onSelectTab(tab, subTab, isQuickAdd);
    onCloseMobile();
  };

  let lastSection = '';

  const sidebarContent = (
    <aside
      className={`no-print bg-slate-900 text-slate-100 flex flex-col shrink-0 h-screen border-r border-slate-800 select-none transition-all duration-200 ${
        collapsed ? 'w-[72px]' : 'w-64'
      }`}
    >
      {/* Brand + Collapse Toggle */}
      <div className="px-3 pt-3 pb-2.5 border-b border-slate-800 space-y-2.5 shrink-0">
        <div className={`flex items-center ${collapsed ? 'justify-center' : 'justify-between'} gap-2 px-1`}>
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-rose-600 flex items-center justify-center font-bold text-xs text-white shadow-xs shrink-0">
              VC
            </div>
            {!collapsed && (
              <div className="leading-tight truncate">
                <h1 className="font-bold text-sm tracking-tight text-white">VyparCraft</h1>
                <p className="text-[10px] text-slate-400">GST Billing &amp; TaxOne</p>
              </div>
            )}
          </div>
          {!collapsed && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={onToggleCollapse}
                title="Collapse Side Panel"
                className="hidden lg:inline-flex p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                <PanelLeftClose className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={onCloseMobile}
                title="Close Menu"
                className="lg:hidden p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>

        {collapsed ? (
          <button
            type="button"
            onClick={onToggleCollapse}
            title="Expand Side Panel"
            className="w-full flex items-center justify-center py-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-800 text-slate-300 hover:text-white cursor-pointer"
          >
            <PanelLeftOpen className="w-4 h-4" />
          </button>
        ) : (
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              value={quickSearch}
              onChange={(e) => onQuickSearchChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  if (quickNavMatches[0]) {
                    handleSelect(quickNavMatches[0].tab, quickNavMatches[0].subTab);
                    onQuickSearchChange('');
                  } else {
                    onQuickSearchSubmit();
                  }
                }
              }}
              placeholder="Jump to menu / search (Ctrl+F)"
              className="w-full pl-8 pr-7 py-1.5 bg-slate-800 border border-slate-700 rounded-lg text-xs text-slate-100 placeholder:opacity-65 focus:outline-none focus:ring-1 focus:ring-rose-500"
            />
            {quickSearch && (
              <button
                type="button"
                onClick={() => onQuickSearchChange('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
              >
                <X className="w-3 h-3" />
              </button>
            )}
            {quickNavMatches.length > 0 && (
              <div className="absolute left-0 right-0 mt-1 bg-slate-800 border border-slate-700 rounded-lg shadow-xl z-50 py-1 max-h-56 overflow-y-auto">
                <div className="px-2.5 py-1 text-[10px] uppercase tracking-wider text-slate-400">
                  Quick Jump
                </div>
                {quickNavMatches.map((m) => (
                  <button
                    key={`${m.tab}-${m.subTab || m.label}`}
                    type="button"
                    onClick={() => {
                      handleSelect(m.tab, m.subTab);
                      onQuickSearchChange('');
                    }}
                    className="w-full text-left px-2.5 py-1.5 text-xs hover:bg-slate-700/80 flex items-center justify-between gap-2 cursor-pointer"
                  >
                    <span className="text-slate-100 font-medium truncate">{m.label}</span>
                    <span className="text-[10px] text-slate-400 shrink-0">{m.group}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Systematic Categorized Navigation */}
      <nav className="flex-1 py-2 overflow-y-auto space-y-0.5">
        {NAV_GROUPS.filter(isEntryVisible).map((entry) => {
          const Icon = entry.icon;
          const showSectionHeader = !collapsed && entry.section !== lastSection;
          lastSection = entry.section;

          const visibleChildren = entry.children?.filter(isChildVisible) ?? [];
          const hasExactActiveChild = visibleChildren.some((c) =>
            isChildExactMatch(c, activeTab, activeSubKey)
          );
          const isDirectActive = !entry.children && entry.tab === activeTab;
          const isOpen = !collapsed && (expanded[entry.key] || hasExactActiveChild);

          return (
            <React.Fragment key={entry.key}>
              {showSectionHeader && (
                <div className="px-4 pt-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  {entry.section}
                </div>
              )}

              {entry.children ? (
                <div>
                  <button
                    type="button"
                    onClick={() => toggleGroup(entry.key)}
                    title={collapsed ? entry.label : undefined}
                    className={`w-full flex items-center ${
                      collapsed ? 'justify-center px-2' : 'justify-between px-4'
                    } py-2 text-[13px] font-medium transition-colors border-l-4 cursor-pointer ${
                      hasExactActiveChild
                        ? 'border-rose-600 bg-slate-800/80 text-white'
                        : 'border-transparent text-slate-300 hover:bg-slate-800/60 hover:text-white'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 truncate">
                      <Icon
                        className={`w-4 h-4 shrink-0 ${
                          hasExactActiveChild ? 'text-rose-400' : 'text-slate-400'
                        }`}
                      />
                      {!collapsed && <span className="truncate">{entry.label}</span>}
                    </span>
                    {!collapsed &&
                      (isOpen ? (
                        <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      ))}
                  </button>

                  {isOpen && (
                    <div className="bg-slate-950/40 py-1 space-y-0.5">
                      {visibleChildren.map((child) => {
                        const ChildIcon = child.icon;
                        const childActive = isChildExactMatch(child, activeTab, activeSubKey);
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
                              onClick={() => handleSelect(child.id, child.subTab, false)}
                              className="flex items-center gap-2.5 truncate flex-1 text-left cursor-pointer"
                            >
                              <ChildIcon
                                className={`w-3.5 h-3.5 shrink-0 ${
                                  childActive ? 'text-rose-400' : ''
                                }`}
                              />
                              <span className="truncate">{child.label}</span>
                            </button>
                            {child.hasPlus && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleSelect(child.id, child.subTab, true);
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
              ) : (
                <div
                  className={`w-full flex items-center ${
                    collapsed ? 'justify-center px-2' : 'justify-between px-4'
                  } py-2 text-[13px] font-medium transition-colors border-l-4 ${
                    isDirectActive
                      ? 'border-rose-600 bg-slate-800 text-white font-semibold'
                      : 'border-transparent text-slate-300 hover:bg-slate-800/60 hover:text-white'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => entry.tab && handleSelect(entry.tab)}
                    title={collapsed ? entry.label : undefined}
                    className={`flex items-center gap-2.5 truncate ${
                      collapsed ? 'justify-center' : 'flex-1 text-left'
                    } cursor-pointer`}
                  >
                    <Icon
                      className={`w-4 h-4 shrink-0 ${
                        isDirectActive ? 'text-rose-400' : 'text-slate-400'
                      }`}
                    />
                    {!collapsed && <span className="truncate">{entry.label}</span>}
                  </button>
                  {!collapsed && entry.quickPlusTab && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSelect(entry.quickPlusTab!, undefined, true);
                      }}
                      title={`Quick Add ${entry.label}`}
                      className="p-0.5 rounded hover:bg-slate-700 text-slate-400 hover:text-white cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5 shrink-0" />
                    </button>
                  )}
                </div>
              )}
            </React.Fragment>
          );
        })}
      </nav>

      {/* Bottom Company Switcher */}
      <div className="p-3 border-t border-slate-800 bg-slate-950/50 space-y-1.5 shrink-0">
        {collapsed ? (
          <button
            type="button"
            onClick={onToggleCollapse}
            title={activeCompany ? `${activeCompany.name} (${activeCompany.tax_regime})` : 'Company'}
            className="w-full flex items-center justify-center p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
          >
            <Building2 className="w-4 h-4 text-emerald-400" />
          </button>
        ) : (
          <>
            <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-slate-400 px-1">
              <span className="flex items-center gap-1">
                <Building2 className="w-3 h-3" /> Active Company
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
          </>
        )}
      </div>
    </aside>
  );

  return (
    <>
      {/* Desktop fixed sidebar */}
      <div className="hidden lg:block shrink-0">{sidebarContent}</div>

      {/* Mobile drawer overlay */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/60 backdrop-blur-[1px]"
            onClick={onCloseMobile}
          />
          <div className="relative z-10">{sidebarContent}</div>
        </div>
      )}
    </>
  );
}

export function MobileMenuButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title="Open Navigation Menu"
      className="lg:hidden p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
    >
      <Menu className="w-4 h-4" />
    </button>
  );
}
