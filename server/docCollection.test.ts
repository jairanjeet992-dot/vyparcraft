import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_REMIND_DAYS_BEFORE,
  InMemoryDocCollectionStore,
  WHATSAPP_AUTO_SEND_NOTE,
  WHATSAPP_DELIVERY_MODE,
  buildChecklistWhatsAppLink,
  buildWhatsAppLink,
  buildWhatsAppMessage,
  createChecklist,
  documentLabel,
  groupIntoChecklists,
  isValidIndianPhone,
  markNotApplicable,
  markPending,
  markReceived,
  nextReminderDate,
  normalizeDocumentType,
  normalizeIndianPhone,
  pendingItems,
  reminderSchedule,
  remindersForToday,
  setItemStatus,
  summarizeByClient,
  summarizeChecklist,
} from './docCollection.ts';

const CLIENT = { id: 7, name: 'Kaveri Retail', phone: '+91 98765 43210' };

describe('checklist model', () => {
  it('default checklist has bank/purchase/sales/gst/tds/expenses, all pending', () => {
    const cl = createChecklist({ client: CLIENT, period: '2026-12', dueDate: '2027-01-11' });
    assert.deepEqual(
      cl.items.map((i) => i.doc_type),
      ['bank', 'purchase', 'sales', 'gst_data', 'tds', 'expenses'],
    );
    assert.ok(cl.items.every((i) => i.status === 'pending'));
    assert.ok(cl.items.every((i) => i.received_date === null && i.note === ''));
    assert.ok(cl.items.every((i) => i.client_id === 7 && i.period === '2026-12' && i.due_date === '2027-01-11'));
    assert.equal(cl.items[0].label, 'Bank statement');
  });

  it('company settings reuse caPractice checklist (gstr2b/tds only when applicable)', () => {
    const regular = createChecklist({
      client: CLIENT,
      period: '2026-12',
      companySettings: { registration_type: 'regular', tds_enabled: 1 },
    });
    assert.ok(regular.items.some((i) => i.doc_type === 'gstr2b'));
    assert.ok(regular.items.some((i) => i.doc_type === 'tds'));

    const unreg = createChecklist({
      client: CLIENT,
      period: '2026-12',
      companySettings: { registration_type: 'unregistered' },
    });
    assert.ok(!unreg.items.some((i) => i.doc_type === 'gstr2b'));
    assert.ok(!unreg.items.some((i) => i.doc_type === 'tds'));
  });

  it('aliases accepted, duplicates removed, unknown type rejected', () => {
    const cl = createChecklist({
      client: CLIENT,
      period: '2026-12',
      documentTypes: ['bank_statement', 'bank', 'purchase_bills', 'tds_data'],
    });
    assert.deepEqual(cl.items.map((i) => i.doc_type), ['bank', 'purchase', 'tds']);
    assert.equal(normalizeDocumentType('Sales Bills'), 'sales');
    assert.throws(() => normalizeDocumentType('passport'), /Unknown document type/);
    assert.equal(documentLabel('bank', 'hi'), 'Bank statement');
  });

  it('regenerating with existing items preserves status/date/note', () => {
    const first = createChecklist({ client: CLIENT, period: '2026-12' });
    const bankDone = markReceived(first.items[0], '2026-12-28', 'PDF mila');
    const again = createChecklist({
      client: CLIENT,
      period: '2026-12',
      existing: [bankDone, ...first.items.slice(1)],
    });
    const bank = again.items.find((i) => i.doc_type === 'bank')!;
    assert.equal(bank.status, 'received');
    assert.equal(bank.received_date, '2026-12-28');
    assert.equal(bank.note, 'PDF mila');
  });

  it('invalid period / due date / client rejected', () => {
    assert.throws(() => createChecklist({ client: CLIENT, period: '2026-13' }), /Invalid period/);
    assert.throws(() => createChecklist({ client: CLIENT, period: 'Dec 2026' }), /Invalid period/);
    assert.throws(
      () => createChecklist({ client: CLIENT, period: '2026-12', dueDate: '2027-02-30' }),
      /Invalid due date/,
    );
    assert.throws(() => createChecklist({ client: { id: '', name: 'X' }, period: '2026-12' }), /client\.id/);
    assert.throws(() => createChecklist({ client: { id: 1, name: ' ' }, period: '2026-12' }), /client\.name/);
  });
});

describe('status changes (pure)', () => {
  it('received sets date, pending/not_applicable clear it, input untouched', () => {
    const cl = createChecklist({ client: CLIENT, period: '2026-12' });
    const item = cl.items[0];

    const received = markReceived(item, '2026-12-30', 'ok');
    assert.equal(received.status, 'received');
    assert.equal(received.received_date, '2026-12-30');
    assert.equal(item.status, 'pending'); // original not mutated

    const na = markNotApplicable(received, 'cash only');
    assert.equal(na.status, 'not_applicable');
    assert.equal(na.received_date, null);
    assert.equal(na.note, 'cash only');

    const back = markPending(received);
    assert.equal(back.status, 'pending');
    assert.equal(back.received_date, null);
  });

  it('received without any date is an error; today fallback works', () => {
    const item = createChecklist({ client: CLIENT, period: '2026-12' }).items[0];
    assert.throws(() => setItemStatus(item, 'received'), /receivedDate/);
    assert.equal(setItemStatus(item, 'received', { today: '2026-12-31' }).received_date, '2026-12-31');
    assert.throws(() => markReceived(item, '31-12-2026'), /Invalid received date/);
  });
});

describe('summary', () => {
  it('counts received/pending/NA and completion % excludes NA', () => {
    const cl = createChecklist({
      client: CLIENT,
      period: '2026-12',
      documentTypes: ['bank', 'purchase', 'sales', 'tds'],
    });
    const items = [
      markReceived(cl.items[0], '2026-12-28'),
      markReceived(cl.items[1], '2026-12-28'),
      cl.items[2], // pending
      markNotApplicable(cl.items[3]),
    ];
    const s = summarizeChecklist(items);
    assert.deepEqual(
      { total: s.total, applicable: s.applicable, received: s.received, pending: s.pending, na: s.not_applicable },
      { total: 4, applicable: 3, received: 2, pending: 1, na: 1 },
    );
    assert.equal(s.completion_pct, 66.7);
    assert.equal(s.is_complete, false);
    assert.equal(pendingItems(items).length, 1);
  });

  it('all received or all NA => 100% complete', () => {
    const cl = createChecklist({ client: CLIENT, period: '2026-12', documentTypes: ['bank', 'tds'] });
    const done = summarizeChecklist(cl.items.map((i) => markReceived(i, '2026-12-28')));
    assert.equal(done.completion_pct, 100);
    assert.equal(done.is_complete, true);
    const na = summarizeChecklist(cl.items.map((i) => markNotApplicable(i)));
    assert.equal(na.completion_pct, 100);
    assert.equal(na.is_complete, true);
  });

  it('summarizeByClient groups flat items, most pending first', () => {
    const a = createChecklist({ client: CLIENT, period: '2026-12', dueDate: '2027-01-11' });
    const b = createChecklist({
      client: { id: 8, name: 'Sharma Traders', phone: '9812345678' },
      period: '2026-12',
      documentTypes: ['bank'],
    });
    const summaries = summarizeByClient([...a.items, ...b.items.map((i) => markReceived(i, '2026-12-20'))]);
    assert.equal(summaries.length, 2);
    assert.equal(summaries[0].client_name, 'Kaveri Retail');
    assert.equal(summaries[0].pending, 6);
    assert.equal(summaries[0].due_date, '2027-01-11');
    assert.ok(summaries[0].pending_labels.includes('Bank statement'));
    assert.equal(summaries[1].completion_pct, 100);
  });
});

describe('reminder schedule', () => {
  it('default schedule is 7/3/1/0 days before due date, chronological', () => {
    assert.deepEqual([...DEFAULT_REMIND_DAYS_BEFORE], [7, 3, 1, 0]);
    const slots = reminderSchedule('2027-01-11');
    assert.deepEqual(
      slots.map((s) => s.remind_date),
      ['2027-01-04', '2027-01-08', '2027-01-10', '2027-01-11'],
    );
    assert.deepEqual(slots.map((s) => s.days_before_due), [7, 3, 1, 0]);
  });

  it('configurable days, deduped; negative/non-integer rejected', () => {
    const slots = reminderSchedule('2027-01-11', { remindDaysBefore: [2, 5, 2] });
    assert.deepEqual(slots.map((s) => s.remind_date), ['2027-01-06', '2027-01-09']);
    assert.throws(() => reminderSchedule('2027-01-11', { remindDaysBefore: [-1] }), /non-negative/);
    assert.throws(() => reminderSchedule('2027-01-11', { remindDaysBefore: [1.5] }), /non-negative/);
  });

  it('month boundary + nextReminderDate', () => {
    assert.equal(reminderSchedule('2027-03-02', { remindDaysBefore: [3] })[0].remind_date, '2027-02-27');
    assert.equal(nextReminderDate('2027-01-11', '2027-01-05'), '2027-01-08');
    assert.equal(nextReminderDate('2027-01-11', '2027-01-11'), '2027-01-11');
    assert.equal(nextReminderDate('2027-01-11', '2027-01-12'), null);
  });
});

describe('remindersForToday', () => {
  function checklistFor(
    id: number,
    name: string,
    phone: string | null,
    dueDate: string | null,
    complete = false,
  ) {
    const cl = createChecklist({
      client: { id, name, phone },
      period: '2026-12',
      dueDate,
      documentTypes: ['bank', 'purchase'],
    });
    if (complete) cl.items = cl.items.map((i) => markReceived(i, '2026-12-20'));
    return cl;
  }

  it('only scheduled-day, still-pending clients appear, with message + wa.me link', () => {
    const today = '2027-01-08'; // 3 days before 2027-01-11
    const due = checklistFor(1, 'Kaveri Retail', '9876543210', '2027-01-11');
    const notToday = checklistFor(2, 'Later Ltd', '9812345678', '2027-01-20');
    const complete = checklistFor(3, 'Done Co', '9812345679', '2027-01-11', true);
    const noDue = checklistFor(4, 'No Due Co', '9812345680', null);

    const reminders = remindersForToday([due, notToday, complete, noDue], today, { senderName: 'Vinay' });
    assert.equal(reminders.length, 1);
    const r = reminders[0];
    assert.equal(r.client_name, 'Kaveri Retail');
    assert.equal(r.days_left, 3);
    assert.equal(r.is_overdue, false);
    assert.deepEqual(r.pending_labels, ['Bank statement', 'Purchase bills']);
    assert.ok(r.message.includes('Namaste Kaveri Retail ji'));
    assert.ok(r.message.includes('Dec 2026'));
    assert.ok(r.whatsapp_link?.startsWith('https://wa.me/919876543210?text='));
    assert.equal(r.phone_error, null);
    assert.equal(r.delivery_mode, 'manual_one_click');
    assert.equal(r.summary.pending, 2);
  });

  it('custom remind days change who fires today', () => {
    const cl = checklistFor(1, 'Kaveri Retail', '9876543210', '2027-01-11');
    assert.equal(remindersForToday([cl], '2027-01-09').length, 0); // 2 days left, not a default slot
    assert.equal(
      remindersForToday([cl], '2027-01-09', { remindDaysBefore: [2] }).length,
      1,
    );
  });

  it('overdue only when includeOverdue, and sorts most overdue first', () => {
    const a = checklistFor(1, 'A Co', '9876543210', '2027-01-10');
    const b = checklistFor(2, 'B Co', '9812345678', '2027-01-05');
    assert.equal(remindersForToday([a, b], '2027-01-12').length, 0);
    const reminders = remindersForToday([a, b], '2027-01-12', { includeOverdue: true });
    assert.deepEqual(reminders.map((r) => r.client_name), ['B Co', 'A Co']);
    assert.ok(reminders.every((r) => r.is_overdue && r.days_left < 0));
  });

  it('bad/missing phone does not break the list: link null + phone_error', () => {
    const bad = checklistFor(1, 'Bad Phone Co', '12345', '2027-01-11');
    const missing = checklistFor(2, 'No Phone Co', null, '2027-01-11');
    const reminders = remindersForToday([bad, missing], '2027-01-11');
    assert.equal(reminders.length, 2);
    assert.ok(reminders.every((r) => r.whatsapp_link === null && r.phone_error));
    assert.ok(reminders.every((r) => r.message.includes('baaki hain')));
  });
});

describe('phone normalization (India +91)', () => {
  it('accepts common Indian formats', () => {
    for (const input of [
      '9876543210',
      '+91 98765 43210',
      '919876543210',
      '+919876543210',
      '09876543210',
      '98765-43210',
      '(+91) 98765 43210',
    ]) {
      assert.equal(normalizeIndianPhone(input), '919876543210', input);
      assert.equal(isValidIndianPhone(input), true, input);
    }
  });

  it('rejects galat numbers with a clear error', () => {
    for (const input of ['', '12345', '987654321', '98765432109', 'abcdefghij', '+1 2025550123', '1234567890', '5876543210']) {
      assert.throws(() => normalizeIndianPhone(input), /phone|mobile/i, JSON.stringify(input));
      assert.equal(isValidIndianPhone(input), false, JSON.stringify(input));
    }
    assert.throws(() => normalizeIndianPhone(null), /missing/);
    assert.throws(() => buildWhatsAppLink('123', 'hi'), /mobile/i);
  });
});

describe('WhatsApp message + link builder', () => {
  it('Hinglish polite message lists pending documents and due date', () => {
    const cl = createChecklist({
      client: CLIENT,
      period: '2026-12',
      dueDate: '2027-01-11',
      documentTypes: ['bank_statement', 'purchase_bills'],
    });
    const msg = buildWhatsAppMessage({
      clientName: CLIENT.name,
      period: '2026-12',
      pendingItems: cl.items,
      dueDate: '2027-01-11',
      senderName: 'Vinay (VyparCraft)',
    });
    assert.ok(msg.startsWith('Namaste Kaveri Retail ji,'));
    assert.ok(msg.includes('Dec 2026'));
    assert.ok(msg.includes('1. Bank statement'));
    assert.ok(msg.includes('2. Purchase bills (kharid ke bill)'));
    assert.ok(msg.includes('Last date 2027-01-11'));
    assert.ok(msg.endsWith('Vinay (VyparCraft)'));
  });

  it('no pending => thank-you message, no list', () => {
    const msg = buildWhatsAppMessage({ clientName: 'Kaveri Retail', period: '2026-12', pendingLabels: [] });
    assert.ok(msg.includes('saare documents mil gaye'));
    assert.ok(!msg.includes('1.'));
  });

  it('wa.me link URL-encodes the message and normalizes the number', () => {
    const link = buildWhatsAppLink('098765 43210', 'Namaste ji,\nBank statement bhej dijiye & dhanyavaad');
    assert.ok(link.startsWith('https://wa.me/919876543210?text='));
    assert.ok(link.includes('%0A')); // newline encoded
    assert.ok(link.includes('%26')); // & encoded, cannot break the URL
    assert.equal(decodeURIComponent(link.split('?text=')[1]), 'Namaste ji,\nBank statement bhej dijiye & dhanyavaad');
    assert.equal(buildWhatsAppLink('9876543210', ''), 'https://wa.me/919876543210');
  });

  it('buildChecklistWhatsAppLink combines message + link, throws on bad phone', () => {
    const cl = createChecklist({ client: CLIENT, period: '2026-12', dueDate: '2027-01-11' });
    const out = buildChecklistWhatsAppLink(cl, { senderName: 'Vinay' });
    assert.ok(out.whatsapp_link.startsWith('https://wa.me/919876543210?text='));
    assert.equal(out.pending_labels.length, 6);

    const bad = createChecklist({ client: { id: 9, name: 'X', phone: '999' }, period: '2026-12' });
    assert.throws(() => buildChecklistWhatsAppLink(bad), /mobile/i);
  });

  it('auto-send seema is explicit in exported constants', () => {
    assert.equal(WHATSAPP_DELIVERY_MODE, 'manual_one_click');
    assert.ok(WHATSAPP_AUTO_SEND_NOTE.includes('WhatsApp Business API'));
    assert.ok(WHATSAPP_AUTO_SEND_NOTE.includes('one-click manual'));
  });
});

describe('in-memory store', () => {
  it('upsert/list/filter/remove by client+period+doc_type, copies not references', () => {
    const store = new InMemoryDocCollectionStore();
    const cl = createChecklist({ client: CLIENT, period: '2026-12', dueDate: '2027-01-11' });
    store.upsertMany(cl.items);
    assert.equal(store.list().length, 6);
    assert.equal(store.list({ clientId: 7, period: '2026-12' }).length, 6);
    assert.equal(store.list({ clientId: 999 }).length, 0);

    // Update in place via upsert (same key), no duplicate row.
    const bank = store.list({ status: 'pending' }).find((i) => i.doc_type === 'bank')!;
    store.upsert(markReceived(bank, '2026-12-29', 'mil gaya'));
    assert.equal(store.list().length, 6);
    assert.equal(store.list({ status: 'received' }).length, 1);
    assert.equal(store.list({ status: 'received' })[0].note, 'mil gaya');

    // Returned rows are copies.
    const copy = store.list()[0];
    copy.status = 'received';
    assert.notEqual(store.list().find((i) => i.doc_type === copy.doc_type)?.status, undefined);
    assert.equal(store.list({ status: 'received' }).length, 1);

    assert.equal(store.remove(7, '2026-12', 'bank_statement'), true); // alias ok
    assert.equal(store.remove(7, '2026-12', 'bank'), false);
    assert.equal(store.list().length, 5);
  });

  it('store rejects received without date and bad status', () => {
    const store = new InMemoryDocCollectionStore();
    const item = createChecklist({ client: CLIENT, period: '2026-12' }).items[0];
    assert.throws(
      () => store.upsert({ ...item, status: 'received', received_date: null }),
      /received_date/,
    );
    assert.throws(
      () => store.upsert({ ...item, status: 'done' as never }),
      /Invalid status/,
    );
  });

  it('flat items group back into checklists for reminders', () => {
    const store = new InMemoryDocCollectionStore();
    store.upsertMany(createChecklist({ client: CLIENT, period: '2026-12', dueDate: '2027-01-11' }).items);
    const checklists = groupIntoChecklists(store.list());
    assert.equal(checklists.length, 1);
    assert.equal(checklists[0].client.name, 'Kaveri Retail');
    assert.equal(checklists[0].due_date, '2027-01-11');
    assert.equal(remindersForToday(checklists, '2027-01-10').length, 1); // 1 day before
  });
});
