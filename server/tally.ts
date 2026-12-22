// Phase 3 — Tally connection: XML export (masters + vouchers) that Tally
// can import, and Tally XML import (masters + day book vouchers) back into
// VyparCraft as review drafts. Pure functions; posting lives in index.ts
// and only happens after explicit review.
//
// Tally sign convention: in ALLLEDGERENTRIES, a NEGATIVE amount is a debit
// and a POSITIVE amount is a credit. Entries of one voucher sum to zero.

import { round2 } from './gstEngine.ts';

export function escXml(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function decodeXml(s: string): string {
  return String(s ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&')
    .trim();
}

export interface TallyPartyLite {
  name: string;
  type: string; // customer | supplier | both
  gstin: string;
  state_name: string;
  opening_balance?: number;
}

export interface TallyItemLite {
  name: string;
  hsn_sac: string;
  unit: string;
  gst_rate: number;
  sale_price?: number;
}

export interface TallyLedgerEntry {
  ledger: string;
  amount: number; // Tally signed: negative = debit, positive = credit
}

export interface TallyInventoryEntry {
  item_name: string;
  qty: number;
  unit: string;
  rate: number;
  amount: number; // signed like ledger entries of the party side
}

export interface TallyVoucher {
  voucher_type: string; // Sales | Purchase | Credit Note | Debit Note | Receipt | Payment
  date: string; // YYYY-MM-DD
  number: string;
  party_name: string;
  narration: string;
  entries: TallyLedgerEntry[];
  inventory: TallyInventoryEntry[];
}

function envelope(companyName: string, reportName: string, messages: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
  <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>${reportName}</REPORTNAME>
        <STATICVARIABLES><SVCURRENTCOMPANY>${escXml(companyName)}</SVCURRENTCOMPANY></STATICVARIABLES>
      </REQUESTDESC>
      <REQUESTDATA>
${messages}
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;
}

const TAX_LEDGERS = ['CGST', 'SGST', 'IGST', 'CESS'];
const SYSTEM_LEDGERS: Array<{ name: string; parent: string }> = [
  { name: 'Sales A/c', parent: 'Sales Accounts' },
  { name: 'Purchase A/c', parent: 'Purchase Accounts' },
  { name: 'CGST', parent: 'Duties & Taxes' },
  { name: 'SGST', parent: 'Duties & Taxes' },
  { name: 'IGST', parent: 'Duties & Taxes' },
  { name: 'CESS', parent: 'Duties & Taxes' },
  { name: 'Cash', parent: 'Cash-in-Hand' },
  { name: 'Bank', parent: 'Bank Accounts' },
];

export function buildTallyMastersXml(
  companyName: string,
  parties: TallyPartyLite[],
  items: TallyItemLite[],
): string {
  const messages: string[] = [];
  for (const l of SYSTEM_LEDGERS) {
    messages.push(`    <TALLYMESSAGE xmlns:UDF="TallyUDF">
      <LEDGER NAME="${escXml(l.name)}" ACTION="Create">
        <NAME>${escXml(l.name)}</NAME>
        <PARENT>${escXml(l.parent)}</PARENT>
      </LEDGER>
    </TALLYMESSAGE>`);
  }
  for (const p of parties) {
    const parent = p.type === 'supplier' ? 'Sundry Creditors' : 'Sundry Debtors';
    messages.push(`    <TALLYMESSAGE xmlns:UDF="TallyUDF">
      <LEDGER NAME="${escXml(p.name)}" ACTION="Create">
        <NAME>${escXml(p.name)}</NAME>
        <PARENT>${parent}</PARENT>
        ${p.gstin ? `<PARTYGSTIN>${escXml(p.gstin)}</PARTYGSTIN>` : ''}
        ${p.state_name ? `<LEDSTATENAME>${escXml(p.state_name)}</LEDSTATENAME>` : ''}
        <OPENINGBALANCE>${round2(p.opening_balance ?? 0)}</OPENINGBALANCE>
      </LEDGER>
    </TALLYMESSAGE>`);
  }
  for (const it of items) {
    messages.push(`    <TALLYMESSAGE xmlns:UDF="TallyUDF">
      <STOCKITEM NAME="${escXml(it.name)}" ACTION="Create">
        <NAME>${escXml(it.name)}</NAME>
        <PARENT>Primary</PARENT>
        <BASEUNITS>${escXml(it.unit || 'PCS')}</BASEUNITS>
        <GSTAPPLICABLE>Applicable</GSTAPPLICABLE>
        <HSNCODE>${escXml(it.hsn_sac)}</HSNCODE>
        <GSTDETAILS.LIST>
          <HSNCODE>${escXml(it.hsn_sac)}</HSNCODE>
          <TAXABILITY>Taxable</TAXABILITY>
          <STATEWISEDETAILS.LIST>
            <STATENAME>Any</STATENAME>
            <RATEDETAILS.LIST><GSTRATEDUTYHEAD>Central Tax</GSTRATEDUTYHEAD><GSTRATE>${round2(it.gst_rate / 2)}</GSTRATE></RATEDETAILS.LIST>
            <RATEDETAILS.LIST><GSTRATEDUTYHEAD>State Tax</GSTRATEDUTYHEAD><GSTRATE>${round2(it.gst_rate / 2)}</GSTRATE></RATEDETAILS.LIST>
            <RATEDETAILS.LIST><GSTRATEDUTYHEAD>Integrated Tax</GSTRATEDUTYHEAD><GSTRATE>${it.gst_rate}</GSTRATE></RATEDETAILS.LIST>
          </STATEWISEDETAILS.LIST>
        </GSTDETAILS.LIST>
      </STOCKITEM>
    </TALLYMESSAGE>`);
  }
  return envelope(companyName, 'All Masters', messages.join('\n'));
}

export interface InvoiceForTally {
  invoice_no: string;
  doc_type: string;
  invoice_date: string;
  party_name: string;
  subtotal: number;
  cgst_total: number;
  sgst_total: number;
  igst_total: number;
  cess_total: number;
  grand_total: number;
  notes?: string;
  items?: Array<{ item_name: string; qty: number; rate: number; taxable_value: number }>;
}

const DOC_TO_VCH: Record<string, string> = {
  sale: 'Sales',
  purchase: 'Purchase',
  credit_note: 'Credit Note',
  debit_note: 'Debit Note',
};

export function invoiceToTallyVoucher(inv: InvoiceForTally): TallyVoucher {
  const voucherType = DOC_TO_VCH[inv.doc_type] || 'Sales';
  // Sale / debit note: party is debited. Purchase / credit note: party credited.
  const partyDebit = inv.doc_type === 'sale' || inv.doc_type === 'debit_note';
  const sign = partyDebit ? -1 : 1; // party entry sign; other entries opposite
  const entries: TallyLedgerEntry[] = [{ ledger: inv.party_name, amount: round2(sign * inv.grand_total) }];
  const accountLedger = inv.doc_type === 'purchase' || inv.doc_type === 'debit_note' ? 'Purchase A/c' : 'Sales A/c';
  entries.push({ ledger: accountLedger, amount: round2(-sign * inv.subtotal) });
  if (inv.cgst_total) entries.push({ ledger: 'CGST', amount: round2(-sign * inv.cgst_total) });
  if (inv.sgst_total) entries.push({ ledger: 'SGST', amount: round2(-sign * inv.sgst_total) });
  if (inv.igst_total) entries.push({ ledger: 'IGST', amount: round2(-sign * inv.igst_total) });
  if (inv.cess_total) entries.push({ ledger: 'CESS', amount: round2(-sign * inv.cess_total) });
  // Round-off difference so the voucher balances exactly in Tally.
  const diff = round2(entries.reduce((s, e) => s + e.amount, 0));
  if (diff !== 0) entries.push({ ledger: 'Round Off', amount: round2(-diff) });

  const inventory: TallyInventoryEntry[] = (inv.items ?? []).map((l) => ({
    item_name: l.item_name,
    qty: l.qty,
    unit: 'PCS',
    rate: l.rate,
    amount: round2(-sign * l.taxable_value),
  }));
  return {
    voucher_type: voucherType,
    date: inv.invoice_date,
    number: inv.invoice_no,
    party_name: inv.party_name,
    narration: inv.notes || '',
    entries,
    inventory,
  };
}

export interface PaymentForTally {
  payment_no: string;
  payment_type: string; // in | out
  payment_date: string;
  party_name: string;
  mode: string;
  amount: number;
  notes?: string;
}

export function paymentToTallyVoucher(pay: PaymentForTally): TallyVoucher {
  const isReceipt = pay.payment_type === 'in';
  const cashLedger = pay.mode === 'cash' ? 'Cash' : 'Bank';
  const entries: TallyLedgerEntry[] = isReceipt
    ? [
        { ledger: cashLedger, amount: round2(-pay.amount) },
        { ledger: pay.party_name, amount: round2(pay.amount) },
      ]
    : [
        { ledger: pay.party_name, amount: round2(-pay.amount) },
        { ledger: cashLedger, amount: round2(pay.amount) },
      ];
  return {
    voucher_type: isReceipt ? 'Receipt' : 'Payment',
    date: pay.payment_date,
    number: pay.payment_no,
    party_name: pay.party_name,
    narration: pay.notes || '',
    entries,
    inventory: [],
  };
}

export function buildTallyVouchersXml(companyName: string, vouchers: TallyVoucher[]): string {
  const messages = vouchers.map((v) => {
    const ledgerEntries = v.entries
      .map(
        (e) => `        <ALLLEDGERENTRIES.LIST>
          <LEDGERNAME>${escXml(e.ledger)}</LEDGERNAME>
          <ISDEEMEDPOSITIVE>${e.amount < 0 ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>
          <AMOUNT>${e.amount}</AMOUNT>
        </ALLLEDGERENTRIES.LIST>`,
      )
      .join('\n');
    const inventoryEntries = v.inventory
      .map(
        (i) => `        <ALLINVENTORYENTRIES.LIST>
          <STOCKITEMNAME>${escXml(i.item_name)}</STOCKITEMNAME>
          <ISDEEMEDPOSITIVE>${i.amount < 0 ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>
          <RATE>${i.rate}/${escXml(i.unit)}</RATE>
          <AMOUNT>${i.amount}</AMOUNT>
          <ACTUALQTY>${i.qty} ${escXml(i.unit)}</ACTUALQTY>
          <BILLEDQTY>${i.qty} ${escXml(i.unit)}</BILLEDQTY>
        </ALLINVENTORYENTRIES.LIST>`,
      )
      .join('\n');
    return `    <TALLYMESSAGE xmlns:UDF="TallyUDF">
      <VOUCHER VCHTYPE="${escXml(v.voucher_type)}" ACTION="Create">
        <DATE>${v.date.replace(/-/g, '')}</DATE>
        <VOUCHERTYPENAME>${escXml(v.voucher_type)}</VOUCHERTYPENAME>
        <VOUCHERNUMBER>${escXml(v.number)}</VOUCHERNUMBER>
        <PARTYLEDGERNAME>${escXml(v.party_name)}</PARTYLEDGERNAME>
        ${v.narration ? `<NARRATION>${escXml(v.narration)}</NARRATION>` : ''}
${ledgerEntries}
${inventoryEntries}
      </VOUCHER>
    </TALLYMESSAGE>`;
  });
  return envelope(companyName, 'Vouchers', messages.join('\n'));
}

/** Combined masters + vouchers in one file (import masters first in Tally). */
export function buildTallyCombinedXml(
  companyName: string,
  parties: TallyPartyLite[],
  items: TallyItemLite[],
  vouchers: TallyVoucher[],
): string {
  const masters = buildTallyMastersXml(companyName, parties, items);
  const vch = buildTallyVouchersXml(companyName, vouchers);
  const extract = (xml: string) => xml.split('<REQUESTDATA>')[1]?.split('</REQUESTDATA>')[0]?.trim() ?? '';
  return envelope(companyName, 'All Masters', `${extract(masters)}\n${extract(vch)}`);
}

// ---------------------------------------------------------------------------
// Tally XML import parsing (masters + day book). Tolerant regex parser for
// the well-known Tally export shape; unknown tags are ignored.
// ---------------------------------------------------------------------------

export interface ParsedTallyLedger {
  name: string;
  parent: string;
  gstin: string;
  state_name: string;
  opening_balance: number;
  kind: 'customer' | 'supplier' | 'other';
  selected: boolean;
}

export interface ParsedTallyStockItem {
  name: string;
  parent: string;
  unit: string;
  hsn_sac: string;
  gst_rate: number;
  selected: boolean;
}

export interface TallyImportDraft {
  voucher_type: string;
  date: string;
  number: string;
  party_name: string;
  narration: string;
  kind: 'invoice' | 'payment' | 'unsupported';
  doc_type: 'sale' | 'purchase' | 'credit_note' | 'debit_note' | '';
  payment_type: 'in' | 'out' | '';
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
  lines: Array<{ item_name: string; qty: number; rate: number; taxable_value: number }>;
  warnings: string[];
  duplicate: string | null;
  selected: boolean;
}

function tagText(block: string, tag: string): string {
  const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i'));
  return m ? decodeXml(m[1].replace(/<[^>]+>/g, ' ')) : '';
}

function attrValue(openTag: string, attr: string): string {
  const m = openTag.match(new RegExp(`${attr}="([^"]*)"`, 'i'));
  return m ? decodeXml(m[1]) : '';
}

function tallyDate(raw: string): string {
  const s = String(raw || '').trim();
  const m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : '';
}

function num(raw: string): number {
  const n = Number(String(raw || '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
}

export function parseTallyXml(xml: string): {
  ledgers: ParsedTallyLedger[];
  stock_items: ParsedTallyStockItem[];
  vouchers: TallyImportDraft[];
} {
  const text = String(xml || '');
  const ledgers: ParsedTallyLedger[] = [];
  const stockItems: ParsedTallyStockItem[] = [];
  const vouchers: TallyImportDraft[] = [];

  for (const m of text.matchAll(/<LEDGER(\s[^>]*)?>([\s\S]*?)<\/LEDGER>/gi)) {
    const name = attrValue(m[1] || '', 'NAME') || tagText(m[2], 'NAME');
    if (!name) continue;
    const parent = tagText(m[2], 'PARENT');
    const kind = /creditor/i.test(parent) ? 'supplier' : /debtor/i.test(parent) ? 'customer' : 'other';
    ledgers.push({
      name,
      parent,
      gstin: (tagText(m[2], 'PARTYGSTIN') || tagText(m[2], 'GSTIN')).toUpperCase(),
      state_name: tagText(m[2], 'LEDSTATENAME'),
      opening_balance: num(tagText(m[2], 'OPENINGBALANCE')),
      kind,
      selected: kind !== 'other',
    });
  }

  for (const m of text.matchAll(/<STOCKITEM(\s[^>]*)?>([\s\S]*?)<\/STOCKITEM>/gi)) {
    const name = attrValue(m[1] || '', 'NAME') || tagText(m[2], 'NAME');
    if (!name) continue;
    // Integrated tax rate if present, else central+state.
    let gstRate = 0;
    const rateBlocks = [...m[2].matchAll(/<RATEDETAILS\.LIST>([\s\S]*?)<\/RATEDETAILS\.LIST>/gi)];
    let central = 0;
    let state = 0;
    for (const rb of rateBlocks) {
      const head = tagText(rb[1], 'GSTRATEDUTYHEAD');
      const rate = num(tagText(rb[1], 'GSTRATE'));
      if (/integrated/i.test(head)) gstRate = rate;
      else if (/central/i.test(head)) central = rate;
      else if (/state/i.test(head)) state = rate;
    }
    if (!gstRate) gstRate = round2(central + state);
    stockItems.push({
      name,
      parent: tagText(m[2], 'PARENT'),
      unit: tagText(m[2], 'BASEUNITS') || 'PCS',
      hsn_sac: tagText(m[2], 'HSNCODE').replace(/[^0-9]/g, ''),
      gst_rate: gstRate,
      selected: true,
    });
  }

  for (const m of text.matchAll(/<VOUCHER(\s[^>]*)?>([\s\S]*?)<\/VOUCHER>/gi)) {
    const block = m[2];
    const voucherType = attrValue(m[1] || '', 'VCHTYPE') || tagText(block, 'VOUCHERTYPENAME');
    const date = tallyDate(tagText(block, 'DATE'));
    const number = tagText(block, 'VOUCHERNUMBER');
    const partyName = tagText(block, 'PARTYLEDGERNAME');
    const narration = tagText(block, 'NARRATION');

    const entries: TallyLedgerEntry[] = [];
    for (const em of block.matchAll(/<(?:ALL)?LEDGERENTRIES\.LIST>([\s\S]*?)<\/(?:ALL)?LEDGERENTRIES\.LIST>/gi)) {
      const ledger = tagText(em[1], 'LEDGERNAME');
      if (ledger) entries.push({ ledger, amount: num(tagText(em[1], 'AMOUNT')) });
    }
    const lines: TallyImportDraft['lines'] = [];
    for (const im of block.matchAll(/<(?:ALL)?INVENTORYENTRIES\.LIST>([\s\S]*?)<\/(?:ALL)?INVENTORYENTRIES\.LIST>/gi)) {
      const itemName = tagText(im[1], 'STOCKITEMNAME');
      if (!itemName) continue;
      const qty = Math.abs(num(tagText(im[1], 'BILLEDQTY') || tagText(im[1], 'ACTUALQTY'))) || 1;
      const amount = Math.abs(num(tagText(im[1], 'AMOUNT')));
      const rateRaw = tagText(im[1], 'RATE').split('/')[0];
      lines.push({ item_name: itemName, qty, rate: Math.abs(num(rateRaw)) || round2(amount / qty), taxable_value: amount });
    }

    const warnings: string[] = [];
    if (!date) warnings.push('Voucher date could not be read');
    if (!number) warnings.push('Voucher number is missing');
    const taxOf = (name: string) =>
      round2(Math.abs(entries.filter((e) => e.ledger.toUpperCase().includes(name)).reduce((s, e) => s + e.amount, 0)));
    const cgst = taxOf('CGST');
    const sgst = taxOf('SGST') + taxOf('UTGST');
    const igst = taxOf('IGST');
    const partyEntry = entries.find((e) => e.ledger === partyName);
    const total = partyEntry ? Math.abs(partyEntry.amount) : round2(Math.max(0, ...entries.map((e) => Math.abs(e.amount)), 0));
    const accountEntries = entries.filter(
      (e) => e.ledger !== partyName && !TAX_LEDGERS.some((t) => e.ledger.toUpperCase().includes(t)) && !/round/i.test(e.ledger),
    );
    let taxable = round2(Math.abs(accountEntries.reduce((s, e) => s + e.amount, 0)));
    if (!taxable && total) taxable = round2(total - cgst - sgst - igst);

    const typeLower = voucherType.toLowerCase();
    let kind: TallyImportDraft['kind'] = 'unsupported';
    let docType: TallyImportDraft['doc_type'] = '';
    let paymentType: TallyImportDraft['payment_type'] = '';
    if (/credit note/.test(typeLower)) {
      kind = 'invoice';
      docType = 'credit_note';
    } else if (/debit note/.test(typeLower)) {
      kind = 'invoice';
      docType = 'debit_note';
    } else if (/sales/.test(typeLower)) {
      kind = 'invoice';
      docType = 'sale';
    } else if (/purchase/.test(typeLower)) {
      kind = 'invoice';
      docType = 'purchase';
    } else if (/receipt/.test(typeLower)) {
      kind = 'payment';
      paymentType = 'in';
    } else if (/payment/.test(typeLower)) {
      kind = 'payment';
      paymentType = 'out';
    } else {
      warnings.push(`Voucher type "${voucherType}" is not imported (only Sales, Purchase, Credit/Debit Note, Receipt, Payment)`);
    }
    if (kind === 'invoice' && lines.length === 0 && taxable > 0) {
      lines.push({ item_name: 'Goods / Service (from Tally)', qty: 1, rate: taxable, taxable_value: taxable });
      warnings.push('No stock items in this voucher — one summary line will be created, HSN/GST rate need checking');
    }

    vouchers.push({
      voucher_type: voucherType,
      date,
      number,
      party_name: partyName,
      narration,
      kind,
      doc_type: docType,
      payment_type: paymentType,
      taxable,
      cgst,
      sgst,
      igst,
      total,
      lines,
      warnings,
      duplicate: null,
      selected: kind !== 'unsupported',
    });
  }

  return { ledgers, stock_items: stockItems, vouchers };
}
