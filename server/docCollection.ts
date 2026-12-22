// WhatsApp document collection — backend/logic only.
//
// Scope / seema (important):
// - This module NEVER sends a WhatsApp message by itself. It only builds the
//   Hinglish message text and a one-click `https://wa.me/...` link that a
//   human opens and presses Send on.
// - True auto-send (scheduled, no human click) needs the official WhatsApp
//   Business Platform / Cloud API: a Meta Business account, a registered
//   WhatsApp Business phone number, approved message templates, and per-
//   message pricing. That integration is intentionally NOT done here.
// - No DB here either: pure functions + a small store interface. The parent
//   wires persistence (SQLite tables/endpoints) on top of DocCollectionStore.
//
// Reuses the existing checklist definitions from caPractice.ts
// (defaultChecklist / periodLabel) so doc_keys stay consistent across the app:
// sales, purchase, bank, expenses, gstr2b, tds, other (+ gst_data added here).

import { defaultChecklist, periodLabel } from './caPractice.ts';
import type { CompanyDueSettings } from './caPractice.ts';

/** Delivery mode of everything built here: human clicks, human sends. */
export const WHATSAPP_DELIVERY_MODE = 'manual_one_click' as const;

export const WHATSAPP_AUTO_SEND_NOTE =
  'Auto-send ke liye official WhatsApp Business API (Meta Cloud API) lagega — ' +
  'Meta Business account, registered WhatsApp Business number, approved message ' +
  'templates aur per-message charges ke saath. Ye module sirf one-click manual hai: ' +
  'wa.me link kholo, message ready milega, Send aapko khud dabana hai. ' +
  'Bina API ke koi message apne aap nahi jata.';

// ---------------------------------------------------------------------------
// Document types
// ---------------------------------------------------------------------------

export type DocumentType =
  | 'bank' // Bank statement
  | 'purchase' // Purchase bills
  | 'sales' // Sales bills / register
  | 'gst_data' // GST data (portal / 2B / 3B related)
  | 'gstr2b'
  | 'tds' // TDS data / challans
  | 'expenses'
  | 'other';

export interface DocumentTypeDef {
  doc_type: DocumentType;
  /** Label shown in UI / English lists. */
  label: string;
  /** Label used inside the Hinglish WhatsApp message. */
  label_hi: string;
}

export const DOCUMENT_CATALOG: readonly DocumentTypeDef[] = [
  { doc_type: 'bank', label: 'Bank statement', label_hi: 'Bank statement' },
  { doc_type: 'purchase', label: 'Purchase bills', label_hi: 'Purchase bills (kharid ke bill)' },
  { doc_type: 'sales', label: 'Sales bills / sales register', label_hi: 'Sales bills / sales register' },
  { doc_type: 'gst_data', label: 'GST data', label_hi: 'GST data' },
  { doc_type: 'gstr2b', label: 'GSTR-2B (portal download)', label_hi: 'GSTR-2B (portal se download)' },
  { doc_type: 'tds', label: 'TDS data / challans', label_hi: 'TDS data / challan' },
  { doc_type: 'expenses', label: 'Expense bills / vouchers', label_hi: 'Expense bills / vouchers' },
  { doc_type: 'other', label: 'Other documents (notices, agreements)', label_hi: 'Baaki documents (notice, agreement aadi)' },
] as const;

/** Sensible default set when no company settings are supplied. */
export const DEFAULT_DOCUMENT_TYPES: readonly DocumentType[] = [
  'bank',
  'purchase',
  'sales',
  'gst_data',
  'tds',
  'expenses',
] as const;

// Friendly aliases -> canonical doc_type (so callers may say "bank_statement").
const DOC_TYPE_ALIASES: Record<string, DocumentType> = {
  bank: 'bank',
  bank_statement: 'bank',
  bankstatement: 'bank',
  purchase: 'purchase',
  purchase_bills: 'purchase',
  purchase_bill: 'purchase',
  sales: 'sales',
  sale: 'sales',
  sales_bills: 'sales',
  sales_bill: 'sales',
  sales_register: 'sales',
  gst: 'gst_data',
  gst_data: 'gst_data',
  gstr2b: 'gstr2b',
  'gstr-2b': 'gstr2b',
  tds: 'tds',
  tds_data: 'tds',
  expenses: 'expenses',
  expense: 'expenses',
  expense_bills: 'expenses',
  other: 'other',
  others: 'other',
};

export function normalizeDocumentType(input: string): DocumentType {
  const key = String(input || '').trim().toLowerCase().replace(/[\s]+/g, '_');
  const docType = DOC_TYPE_ALIASES[key];
  if (!docType) {
    throw new Error(
      `Unknown document type "${input}". Valid types: ${DOCUMENT_CATALOG.map((d) => d.doc_type).join(', ')}`,
    );
  }
  return docType;
}

export function documentLabel(docType: string, lang: 'en' | 'hi' = 'en'): string {
  const def = DOCUMENT_CATALOG.find((d) => d.doc_type === normalizeDocumentType(docType));
  // normalizeDocumentType throws on unknown, so def always exists here.
  return lang === 'hi' ? def!.label_hi : def!.label;
}

// ---------------------------------------------------------------------------
// Checklist model
// ---------------------------------------------------------------------------

export type DocumentStatus = 'pending' | 'received' | 'not_applicable';

export const DOCUMENT_STATUSES: readonly DocumentStatus[] = [
  'pending',
  'received',
  'not_applicable',
] as const;

export interface DocClient {
  id: string | number;
  name: string;
  /** Raw phone as stored (any Indian format); normalized only when linking. */
  phone?: string | null;
}

/**
 * One checklist row. Flat on purpose — this is the shape a DB table would
 * store (client + period + doc_type is the natural unique key).
 */
export interface DocChecklistItem {
  client_id: string | number;
  client_name: string;
  /** Client phone snapshot (raw); may be null if unknown. */
  phone: string | null;
  /** Accounting period, YYYY-MM. */
  period: string;
  doc_type: DocumentType;
  label: string;
  status: DocumentStatus;
  /** YYYY-MM-DD when status === 'received', otherwise null. */
  received_date: string | null;
  note: string;
  /** Filing/collection due date YYYY-MM-DD for reminders, or null. */
  due_date: string | null;
}

/** Items of one client for one period, grouped for reminders/messages. */
export interface ClientChecklist {
  client: DocClient;
  period: string;
  due_date: string | null;
  items: DocChecklistItem[];
}

export interface DocCollectionSummary {
  total: number;
  /** total minus not_applicable — the denominator for completion %. */
  applicable: number;
  received: number;
  pending: number;
  not_applicable: number;
  /** received / applicable * 100, 1 decimal. 100 when nothing is applicable. */
  completion_pct: number;
  is_complete: boolean;
}

// ---------------------------------------------------------------------------
// Date helpers (UTC, YYYY-MM-DD only — no timezone drift)
// ---------------------------------------------------------------------------

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PERIOD_RE = /^(\d{4})-(\d{2})$/;

export function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_RE.test(String(value || ''))) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function assertPeriod(period: string): string {
  const m = PERIOD_RE.exec(String(period || ''));
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) {
    throw new Error(`Invalid period "${period}". Expected YYYY-MM, e.g. "2026-12".`);
  }
  return period;
}

function assertIsoDate(value: string, field: string): string {
  if (!isValidIsoDate(value)) {
    throw new Error(`Invalid ${field} "${value}". Expected a real date as YYYY-MM-DD.`);
  }
  return value;
}

export function addDaysIso(isoDate: string, days: number): string {
  assertIsoDate(isoDate, 'date');
  if (!Number.isInteger(days)) throw new Error(`days must be an integer, got ${days}.`);
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

/** Whole days from `fromIso` to `toIso` (negative if toIso is earlier). */
export function daysBetweenIso(fromIso: string, toIso: string): number {
  assertIsoDate(fromIso, 'from date');
  assertIsoDate(toIso, 'to date');
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}

// ---------------------------------------------------------------------------
// Checklist creation + status changes (pure — inputs are never mutated)
// ---------------------------------------------------------------------------

export interface CreateChecklistInput {
  client: DocClient;
  period: string;
  dueDate?: string | null;
  /**
   * Explicit document types. Wins over companySettings/defaults.
   * Aliases like 'bank_statement' are accepted.
   */
  documentTypes?: readonly string[];
  /**
   * When given (and documentTypes is not), the set comes from the existing
   * caPractice.defaultChecklist() — registration type + TDS aware.
   */
  companySettings?: CompanyDueSettings;
  /**
   * Previously saved items for this client/period. Matching doc_types keep
   * their status/received_date/note, so regenerating a checklist never
   * wipes progress.
   */
  existing?: readonly DocChecklistItem[];
}

export function createChecklist(input: CreateChecklistInput): ClientChecklist {
  const { client } = input;
  if (!client || client.id === undefined || client.id === null || String(client.id) === '') {
    throw new Error('createChecklist: client.id is required.');
  }
  if (!String(client.name || '').trim()) {
    throw new Error('createChecklist: client.name is required.');
  }
  const period = assertPeriod(input.period);
  const dueDate = input.dueDate ? assertIsoDate(input.dueDate, 'due date') : null;

  let docTypes: DocumentType[];
  if (input.documentTypes && input.documentTypes.length > 0) {
    docTypes = input.documentTypes.map(normalizeDocumentType);
  } else if (input.companySettings) {
    docTypes = defaultChecklist(input.companySettings).map((d) => normalizeDocumentType(d.doc_key));
  } else {
    docTypes = [...DEFAULT_DOCUMENT_TYPES];
  }
  docTypes = [...new Set(docTypes)]; // dedupe, keep order
  if (docTypes.length === 0) throw new Error('createChecklist: at least one document type is required.');

  const existingByType = new Map<DocumentType, DocChecklistItem>();
  for (const item of input.existing ?? []) {
    if (String(item.client_id) === String(client.id) && item.period === period) {
      existingByType.set(item.doc_type, item);
    }
  }

  const items: DocChecklistItem[] = docTypes.map((docType) => {
    const prev = existingByType.get(docType);
    return {
      client_id: client.id,
      client_name: client.name,
      phone: client.phone ?? prev?.phone ?? null,
      period,
      doc_type: docType,
      label: documentLabel(docType),
      status: prev?.status ?? 'pending',
      received_date: prev?.status === 'received' ? prev.received_date : null,
      note: prev?.note ?? '',
      due_date: dueDate ?? prev?.due_date ?? null,
    };
  });

  return { client: { ...client }, period, due_date: dueDate, items };
}

export interface SetStatusOptions {
  /** Required in effect for 'received' unless `today` is given. YYYY-MM-DD. */
  receivedDate?: string;
  /** Fallback received date (usually today) when receivedDate is omitted. */
  today?: string;
  note?: string;
}

/**
 * Return a NEW item with the status applied.
 * - received: received_date set (explicit, else today, else error).
 * - pending / not_applicable: received_date cleared.
 */
export function setItemStatus(
  item: DocChecklistItem,
  status: DocumentStatus,
  options: SetStatusOptions = {},
): DocChecklistItem {
  if (!DOCUMENT_STATUSES.includes(status)) {
    throw new Error(`Invalid status "${status}". Valid: ${DOCUMENT_STATUSES.join(', ')}.`);
  }
  let receivedDate: string | null = null;
  if (status === 'received') {
    const raw = options.receivedDate ?? options.today;
    if (!raw) {
      throw new Error('Marking received needs a receivedDate (or today) — YYYY-MM-DD.');
    }
    receivedDate = assertIsoDate(raw, 'received date');
  }
  return {
    ...item,
    status,
    received_date: receivedDate,
    note: options.note !== undefined ? options.note : item.note,
  };
}

export function markReceived(
  item: DocChecklistItem,
  receivedDateOrToday: string,
  note?: string,
): DocChecklistItem {
  return setItemStatus(item, 'received', { receivedDate: receivedDateOrToday, note });
}

export function markNotApplicable(item: DocChecklistItem, note?: string): DocChecklistItem {
  return setItemStatus(item, 'not_applicable', { note });
}

export function markPending(item: DocChecklistItem, note?: string): DocChecklistItem {
  return setItemStatus(item, 'pending', { note });
}

export function pendingItems(items: readonly DocChecklistItem[]): DocChecklistItem[] {
  return items.filter((i) => i.status === 'pending');
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

export function summarizeChecklist(items: readonly DocChecklistItem[]): DocCollectionSummary {
  const received = items.filter((i) => i.status === 'received').length;
  const pending = items.filter((i) => i.status === 'pending').length;
  const notApplicable = items.filter((i) => i.status === 'not_applicable').length;
  const applicable = items.length - notApplicable;
  const completionPct =
    applicable === 0 ? 100 : Math.round((received / applicable) * 1000) / 10;
  return {
    total: items.length,
    applicable,
    received,
    pending,
    not_applicable: notApplicable,
    completion_pct: completionPct,
    is_complete: pending === 0,
  };
}

export interface ClientSummary extends DocCollectionSummary {
  client_id: string | number;
  client_name: string;
  period: string;
  due_date: string | null;
  pending_labels: string[];
}

/** Per client+period summary from flat items, most-pending first. */
export function summarizeByClient(items: readonly DocChecklistItem[]): ClientSummary[] {
  const groups = new Map<string, DocChecklistItem[]>();
  for (const item of items) {
    const key = `${item.client_id}|${item.period}`;
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  return [...groups.values()]
    .map((group) => ({
      client_id: group[0].client_id,
      client_name: group[0].client_name,
      period: group[0].period,
      due_date: group.find((i) => i.due_date)?.due_date ?? null,
      pending_labels: pendingItems(group).map((i) => i.label),
      ...summarizeChecklist(group),
    }))
    .sort(
      (a, b) =>
        b.pending - a.pending ||
        String(a.client_name).localeCompare(String(b.client_name)) ||
        a.period.localeCompare(b.period),
    );
}

/** Group flat DB-style items back into ClientChecklist objects. */
export function groupIntoChecklists(items: readonly DocChecklistItem[]): ClientChecklist[] {
  const groups = new Map<string, DocChecklistItem[]>();
  for (const item of items) {
    const key = `${item.client_id}|${item.period}`;
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => ({
    client: {
      id: group[0].client_id,
      name: group[0].client_name,
      phone: group.find((i) => i.phone)?.phone ?? null,
    },
    period: group[0].period,
    due_date: group.find((i) => i.due_date)?.due_date ?? null,
    items: [...group],
  }));
}

// ---------------------------------------------------------------------------
// Reminder schedule
// ---------------------------------------------------------------------------

/** Default: remind 7, 3 and 1 day(s) before the due date, and on the day. */
export const DEFAULT_REMIND_DAYS_BEFORE: readonly number[] = [7, 3, 1, 0] as const;

export interface ReminderConfig {
  /**
   * Days before the due date on which to remind, e.g. [7, 3, 1, 0].
   * Configurable per call; duplicates/invalid values are rejected or deduped.
   */
  remindDaysBefore?: readonly number[];
  /**
   * Also surface clients whose due date has passed with documents still
   * pending (every day, until complete). Default false — only the exact
   * scheduled days above fire.
   */
  includeOverdue?: boolean;
  /** Name signed at the end of the WhatsApp message, e.g. firm/accountant. */
  senderName?: string;
}

function normalizeRemindDays(config?: ReminderConfig): number[] {
  const raw = config?.remindDaysBefore ?? DEFAULT_REMIND_DAYS_BEFORE;
  for (const d of raw) {
    if (!Number.isInteger(d) || d < 0) {
      throw new Error(`remindDaysBefore must be non-negative integers, got ${d}.`);
    }
  }
  return [...new Set(raw)].sort((a, b) => b - a);
}

export interface ReminderSlot {
  remind_date: string; // YYYY-MM-DD
  days_before_due: number;
  due_date: string;
}

/** All reminder dates for one due date, chronological. */
export function reminderSchedule(dueDate: string, config?: ReminderConfig): ReminderSlot[] {
  assertIsoDate(dueDate, 'due date');
  return normalizeRemindDays(config)
    .map((daysBefore) => ({
      remind_date: addDaysIso(dueDate, -daysBefore),
      days_before_due: daysBefore,
      due_date: dueDate,
    }))
    .sort((a, b) => a.remind_date.localeCompare(b.remind_date));
}

/** Next scheduled reminder date on/after `todayIso`, or null if none left. */
export function nextReminderDate(
  dueDate: string,
  todayIso: string,
  config?: ReminderConfig,
): string | null {
  assertIsoDate(todayIso, 'today');
  const upcoming = reminderSchedule(dueDate, config).filter((s) => s.remind_date >= todayIso);
  return upcoming.length > 0 ? upcoming[0].remind_date : null;
}

export interface DueReminder {
  client_id: string | number;
  client_name: string;
  phone: string | null;
  period: string;
  due_date: string;
  remind_date: string; // == today
  /** due_date minus today; negative when overdue. */
  days_left: number;
  is_overdue: boolean;
  pending_items: DocChecklistItem[];
  pending_labels: string[];
  summary: DocCollectionSummary;
  /** Ready Hinglish message text. */
  message: string;
  /** One-click wa.me link, or null when the phone is missing/invalid. */
  whatsapp_link: string | null;
  /** Why whatsapp_link is null (bad/missing phone), else null. */
  phone_error: string | null;
  delivery_mode: typeof WHATSAPP_DELIVERY_MODE;
}

/**
 * Aaj ke reminders: clients with pending documents whose reminder slot
 * falls exactly today (or, with includeOverdue, already overdue).
 * A bad phone number never breaks the list — that row just gets
 * whatsapp_link: null plus phone_error. Sorted: overdue/most urgent first.
 */
export function remindersForToday(
  checklists: readonly ClientChecklist[],
  todayIso: string,
  config?: ReminderConfig,
): DueReminder[] {
  assertIsoDate(todayIso, 'today');
  const remindDays = normalizeRemindDays(config);
  const reminders: DueReminder[] = [];

  for (const checklist of checklists) {
    const dueDate = checklist.due_date ?? checklist.items.find((i) => i.due_date)?.due_date ?? null;
    if (!dueDate) continue; // no due date -> cannot schedule
    assertIsoDate(dueDate, 'due date');

    const pending = pendingItems(checklist.items);
    if (pending.length === 0) continue; // sab aa gaya, reminder nahi

    const daysLeft = daysBetweenIso(todayIso, dueDate);
    const isScheduledToday = remindDays.includes(daysLeft);
    const isOverdue = daysLeft < 0;
    if (!isScheduledToday && !(isOverdue && config?.includeOverdue)) continue;

    const message = buildWhatsAppMessage({
      clientName: checklist.client.name,
      period: checklist.period,
      pendingItems: pending,
      dueDate,
      senderName: config?.senderName,
    });

    let whatsappLink: string | null = null;
    let phoneError: string | null = null;
    try {
      whatsappLink = buildWhatsAppLink(checklist.client.phone ?? '', message);
    } catch (err) {
      phoneError = err instanceof Error ? err.message : String(err);
    }

    reminders.push({
      client_id: checklist.client.id,
      client_name: checklist.client.name,
      phone: checklist.client.phone ?? null,
      period: checklist.period,
      due_date: dueDate,
      remind_date: todayIso,
      days_left: daysLeft,
      is_overdue: isOverdue,
      pending_items: pending,
      pending_labels: pending.map((i) => i.label),
      summary: summarizeChecklist(checklist.items),
      message,
      whatsapp_link: whatsappLink,
      phone_error: phoneError,
      delivery_mode: WHATSAPP_DELIVERY_MODE,
    });
  }

  return reminders.sort(
    (a, b) =>
      a.days_left - b.days_left ||
      b.pending_items.length - a.pending_items.length ||
      String(a.client_name).localeCompare(String(b.client_name)),
  );
}

// ---------------------------------------------------------------------------
// Phone normalization + WhatsApp message/link builders
// ---------------------------------------------------------------------------

/**
 * Normalize an Indian mobile number to wa.me form: "91" + 10 digits.
 * Accepts "+91 98765 43210", "919876543210", "09876543210", "98765-43210".
 * Throws a clear error for anything else (short numbers, landlines,
 * non-Indian numbers, letters) — galat number par message nahi jana chahiye.
 */
export function normalizeIndianPhone(input: string | number | null | undefined): string {
  const raw = String(input ?? '').trim();
  if (!raw) throw new Error('Phone number is missing.');
  // Allow only digits, +, spaces, dashes, brackets, dots.
  if (!/^[+(\d][+\d\s().-]*$/.test(raw) || (raw.match(/\+/g) ?? []).length > 1) {
    throw new Error(`Invalid phone number "${raw}": only digits, +, spaces and dashes allowed.`);
  }
  let digits = raw.replace(/\D/g, '');
  if (digits.startsWith('91') && digits.length === 12) {
    digits = digits.slice(2);
  } else if (digits.startsWith('0') && digits.length === 11) {
    digits = digits.slice(1);
  }
  if (digits.length !== 10) {
    throw new Error(
      `Invalid Indian mobile number "${raw}": expected 10 digits (with optional +91 / 0 prefix), got ${digits.length} digit(s).`,
    );
  }
  if (!/^[6-9]/.test(digits)) {
    throw new Error(
      `Invalid Indian mobile number "${raw}": mobile numbers start with 6, 7, 8 or 9 (landline par WhatsApp nahi chalega).`,
    );
  }
  return `91${digits}`;
}

export function isValidIndianPhone(input: string | number | null | undefined): boolean {
  try {
    normalizeIndianPhone(input);
    return true;
  } catch {
    return false;
  }
}

export interface WhatsAppMessageInput {
  clientName: string;
  period: string;
  /** Pending items (preferred — Hindi labels are derived from doc_type). */
  pendingItems?: readonly DocChecklistItem[];
  /** Or plain labels, if items are not available. */
  pendingLabels?: readonly string[];
  dueDate?: string | null;
  senderName?: string;
}

/**
 * Polite Hinglish reminder text. Text only — sending stays manual
 * (see WHATSAPP_AUTO_SEND_NOTE).
 */
export function buildWhatsAppMessage(input: WhatsAppMessageInput): string {
  const clientName = String(input.clientName || '').trim();
  if (!clientName) throw new Error('buildWhatsAppMessage: clientName is required.');
  const period = assertPeriod(input.period);
  const dueDate = input.dueDate ? assertIsoDate(input.dueDate, 'due date') : null;

  const labels: string[] =
    input.pendingItems && input.pendingItems.length > 0
      ? input.pendingItems.map((i) => documentLabel(i.doc_type, 'hi'))
      : [...(input.pendingLabels ?? [])];

  const lines: string[] = [`Namaste ${clientName} ji,`, ''];
  if (labels.length === 0) {
    lines.push(
      `${periodLabel(period)} ke saare documents mil gaye hain. Dhanyavaad! ` +
        'Kuch aur chahiye hoga to hum bata denge.',
    );
  } else {
    lines.push(
      `${periodLabel(period)} ke hisaab-kitab / GST kaam ke liye ye documents abhi baaki hain, ` +
        'kripya bhej dijiye:',
      '',
      ...labels.map((label, i) => `${i + 1}. ${label}`),
      '',
    );
    if (dueDate) {
      lines.push(
        `Last date ${dueDate} hai, isliye kripya samay par bhej dijiye taaki filing me deri na ho.`,
      );
    } else {
      lines.push('Kripya jald bhej dijiye taaki filing me deri na ho.');
    }
    lines.push('Documents yahin WhatsApp par photo/PDF bhej sakte hain.');
  }
  lines.push('', 'Dhanyavaad.');
  if (input.senderName && input.senderName.trim()) lines.push(input.senderName.trim());
  return lines.join('\n');
}

/**
 * One-click link: opens WhatsApp with the message pre-filled.
 * The user still has to press Send — nothing is auto-sent.
 */
export function buildWhatsAppLink(phone: string | number | null | undefined, message: string): string {
  const normalized = normalizeIndianPhone(phone); // throws on galat number
  const text = String(message ?? '');
  return text
    ? `https://wa.me/${normalized}?text=${encodeURIComponent(text)}`
    : `https://wa.me/${normalized}`;
}

/** Convenience: checklist -> { message, link } in one call. Throws on bad phone. */
export function buildChecklistWhatsAppLink(
  checklist: ClientChecklist,
  options: { senderName?: string } = {},
): { message: string; whatsapp_link: string; pending_labels: string[] } {
  const pending = pendingItems(checklist.items);
  const message = buildWhatsAppMessage({
    clientName: checklist.client.name,
    period: checklist.period,
    pendingItems: pending,
    dueDate: checklist.due_date,
    senderName: options.senderName,
  });
  return {
    message,
    whatsapp_link: buildWhatsAppLink(checklist.client.phone ?? '', message),
    pending_labels: pending.map((i) => i.label),
  };
}

// ---------------------------------------------------------------------------
// Store interface + in-memory implementation (DB wiring is the parent's job)
// ---------------------------------------------------------------------------

export interface DocCollectionFilter {
  clientId?: string | number;
  period?: string;
  status?: DocumentStatus;
}

/**
 * Persistence contract. A SQLite-backed implementation only needs these
 * four operations; the in-memory one below is for tests / prototyping.
 * Unique key everywhere: (client_id, period, doc_type).
 */
export interface DocCollectionStore {
  list(filter?: DocCollectionFilter): DocChecklistItem[];
  /** Insert or replace by (client_id, period, doc_type). Returns stored copy. */
  upsert(item: DocChecklistItem): DocChecklistItem;
  upsertMany(items: readonly DocChecklistItem[]): DocChecklistItem[];
  remove(clientId: string | number, period: string, docType: string): boolean;
}

function storeKey(clientId: string | number, period: string, docType: string): string {
  return `${clientId}|${period}|${docType}`;
}

export class InMemoryDocCollectionStore implements DocCollectionStore {
  private readonly rows = new Map<string, DocChecklistItem>();

  constructor(seed: readonly DocChecklistItem[] = []) {
    this.upsertMany(seed);
  }

  list(filter: DocCollectionFilter = {}): DocChecklistItem[] {
    return [...this.rows.values()]
      .filter(
        (i) =>
          (filter.clientId === undefined || String(i.client_id) === String(filter.clientId)) &&
          (filter.period === undefined || i.period === filter.period) &&
          (filter.status === undefined || i.status === filter.status),
      )
      .map((i) => ({ ...i })) // copies — callers cannot mutate the store
      .sort(
        (a, b) =>
          String(a.client_name).localeCompare(String(b.client_name)) ||
          a.period.localeCompare(b.period) ||
          a.doc_type.localeCompare(b.doc_type),
      );
  }

  upsert(item: DocChecklistItem): DocChecklistItem {
    assertPeriod(item.period);
    const stored: DocChecklistItem = {
      ...item,
      doc_type: normalizeDocumentType(item.doc_type),
      label: item.label || documentLabel(item.doc_type),
    };
    if (!DOCUMENT_STATUSES.includes(stored.status)) {
      throw new Error(`Invalid status "${stored.status}". Valid: ${DOCUMENT_STATUSES.join(', ')}.`);
    }
    if (stored.status === 'received') {
      if (!stored.received_date) throw new Error('Received item must have received_date.');
      assertIsoDate(stored.received_date, 'received date');
    } else {
      stored.received_date = null;
    }
    if (stored.due_date) assertIsoDate(stored.due_date, 'due date');
    this.rows.set(storeKey(stored.client_id, stored.period, stored.doc_type), stored);
    return { ...stored };
  }

  upsertMany(items: readonly DocChecklistItem[]): DocChecklistItem[] {
    return items.map((i) => this.upsert(i));
  }

  remove(clientId: string | number, period: string, docType: string): boolean {
    return this.rows.delete(storeKey(clientId, period, normalizeDocumentType(docType)));
  }
}
