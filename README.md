<div align="center">

# VyparCraft

### Free GST Billing & Accounting Software for India — Offline, Open Source

**A free, offline Tally alternative for Indian shops, accountants and CAs.**
GST invoicing, inventory, GSTR-1 / GSTR-3B reports, GSTR-2A / 2B / IMS
reconciliation, bank statement import, bill OCR and Tally push — in one app,
with **no monthly subscription** and your data stored on **your own computer**.

**[⬇️ Download VyparCraft for Windows / Linux](https://github.com/jairanjeet992-dot/vyparcraft/releases/latest)**

[![CI](https://github.com/jairanjeet992-dot/vyparcraft/actions/workflows/ci.yml/badge.svg)](https://github.com/jairanjeet992-dot/vyparcraft/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Tests](https://img.shields.io/badge/Tests-321%20passing-brightgreen)](package.json)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20Linux-lightgrey)](https://github.com/jairanjeet992-dot/vyparcraft/releases/latest)
[![Offline](https://img.shields.io/badge/Works-100%25%20Offline-success)](#why-vyparcraft)
[![Made for India](https://img.shields.io/badge/Made%20for-India%20GST-orange)](#gst-features)

*Dukaan ka hisaab, accountant ki speed — bina subscription ke.*
*(Shop accounting at accountant speed — without a subscription.)*

</div>

---

## Table of Contents

- [Download & Install](#download--install)
- [Why VyparCraft?](#why-vyparcraft)
- [Who Is It For?](#who-is-it-for)
- [Features](#features)
  - [GST Billing & Invoicing](#gst-billing--invoicing)
  - [GST Features (GSTR-1, 3B, 2B, E-Invoice, E-Way Bill)](#gst-features)
  - [GST Reconciliation — GSTR-2A / 2B / IMS](#gst-reconciliation--gstr-2a--2b--ims)
  - [Bank Statement Import](#bank-statement-import)
  - [Bill Import & OCR](#bill-import--ocr)
  - [Inventory & Stock](#inventory--stock)
  - [Accounting Books & Reports](#accounting-books--reports)
  - [Tally Integration](#tally-integration)
  - [CA Practice Tools](#ca-practice-tools)
- [Honest Limits — What VyparCraft Does Not Do Yet](#honest-limits--what-vyparcraft-does-not-do-yet)
- [Comparison with Paid Billing Software](#comparison-with-paid-billing-software)
- [FAQ](#faq)
- [Run from Source (Developers)](#run-from-source-developers)
- [Tech Stack](#tech-stack)
- [Roadmap](#roadmap)
- [License](#license)

---

## Download & Install

**[👉 Get the latest release](https://github.com/jairanjeet992-dot/vyparcraft/releases/latest)** — no Node.js, no npm, no commands needed.

| Computer | File | How to install |
|---|---|---|
| **Windows** | `VyparCraft.Setup.x.x.x.exe` | Download, double-click, Next → Next → Finish. A desktop icon is created. |
| **Linux** | `VyparCraft-x.x.x.AppImage` | Download, make it executable (`chmod +x`), double-click. |

On first launch:

- The app starts its own local server automatically — nothing else to install.
- Your data lives in a local SQLite file in your user folder
  (Windows: `%APPDATA%\VyparCraft\vyparcraft.db`), so updates/uninstalls don't delete it.
- A **Create Your Company** screen appears. No sample data is loaded automatically;
  to try it out, use Settings → **Load demo data**.
- Windows SmartScreen may show an "unknown publisher" warning (the app is not
  code-signed yet) — click **More info → Run anyway**.

## Why VyparCraft?

Most GST billing software in India is cloud-based and subscription-priced:
your books sit on someone else's server, and billing stops when the plan lapses.
VyparCraft takes the opposite approach:

- **Free forever** — MIT-licensed open source, no subscription, no per-user fees.
- **100% offline** — billing, stock and reports work without internet.
- **Your data stays with you** — one local SQLite file you can back up, copy or move.
- **Accountant-grade, not just billing** — bank statement import, GST reconciliation,
  journal/contra vouchers, trial balance, P&L and balance sheet that actually tally.
- **Honest by design** — imports always go through a review screen, figures are
  never guessed, and [known limits](#honest-limits--what-vyparcraft-does-not-do-yet)
  are documented instead of hidden.

If you are searching for **free GST billing software in India**, an **offline
accounting software** for your shop, or a **Tally alternative** that also helps
with GSTR reconciliation and bank imports, VyparCraft is built for exactly that.

## Who Is It For?

| User | What they use VyparCraft for |
|---|---|
| 🏪 **Shopkeepers & traders** | GST bills, stock, udhaar (credit) tracking, thermal printing — without subscription |
| 🧮 **Accountants** | Bank statement import, GSTR-2B reconciliation, Tally push, month-end checklist |
| 👔 **CAs & tax consultants** | Multi-client dashboard, due-date calendar, document checklist, 26AS/AIS matching |
| 💻 **Developers** | Open-source codebase — fork it, audit it, adapt it |

## Features

### GST Billing & Invoicing

- Sale & purchase invoices, credit notes, debit notes, estimates, sales orders,
  delivery challans and recurring invoices
- Automatic **CGST / SGST / IGST** based on place of supply, composition scheme,
  cess and round-off
- All **36 GST state codes** (including North-East states) with GSTIN checksum validation
- POS billing with 58mm / 80mm thermal printing and UPI QR code on invoices
- Advance receipts auto-adjust against invoices; cheque-bounce reverses the linked
  payment and reopens the invoice
- Partial payments keep the invoice open with the correct outstanding amount —
  an invoice is marked paid only when fully paid

### GST Features

- **GSTR-1, GSTR-3B, GSTR-4 and GSTR-9** summary reports with pre-filing error checks
  (credit-note 30-November limit, B2C-Large ₹1 lakh threshold, HSN 4/6-digit rule,
  composition limits, e-invoice ₹5 crore warning)
- **GSTR-1 portal-upload JSON** in the GST Returns Offline Tool format
  (`gstin`, `fp`, `b2b`, `b2cl`, `b2cs`, `exp`, `nil`, `cdnr`, `cdnur`,
  `hsn` with B2B/B2C split, `doc_issue`) — download it and upload on
  gst.gov.in under GSTR-1 → Prepare Offline. Anything the data cannot fill
  honestly (Table 11 advance rate/place-of-supply, export shipping-bill
  details) is left out with a warning on screen, never guessed
- **E-invoice JSON export** in IRP format with manual IRN entry — no fake IRNs are generated
- **RCM self-invoices** for reverse-charge purchases: `RCMDOM` (unregistered supplier)
  and `RCMIMP` (import of services), with the 1 January 2027 IRN requirement
  (Notification 04/2026–Central Tax) and 30-day Rule 47A deadline warnings
- **E-way bill** numbers of 12 or 14 digits (consolidated 10 or 11) accepted,
  per the January 2027 GSTN advisory
- GSTR-1 Table 11 advance received/adjusted totals in the summary report
  (not in the portal JSON yet — see Honest Limits), GSTR-7A Table 7 invoice-wise working
- ITC safeguards: blank-GSTIN invoices are never auto-matched, IMS-rejected
  documents are flagged not-to-claim, 180-day payment rule warnings

> **Note:** there are two JSON downloads — the **GSTR-1 Portal JSON** for
> upload on gst.gov.in, and a **summary JSON** for your own records.
> VyparCraft does not log in to the portal: you upload the file, check the
> portal summary against your books, and file with EVC/DSC yourself.
> RCM liability/ITC posting and TDS/TCS are currently note-only. See
> [Honest Limits](#honest-limits--what-vyparcraft-does-not-do-yet).

### GST Reconciliation — GSTR-2A / 2B / IMS

- Import portal files (JSON / Excel / CSV, any column layout) and auto-match against books
- Matched / mismatch / missing / duplicate clearly separated, with an ITC at-risk dashboard
- **IMS mode:** accept / reject / pending suggestions with reasons
  (the change on the portal is made by you)
- Vendor-wise mismatch report, Excel export, and mismatch email to vendors via your own SMTP

### Bank Statement Import

- Import bank statements from **PDF, Excel, CSV or TSV** — including password-protected
  PDFs (the password is never saved)
- Column auto-detection; confirm the mapping once and **that bank's format is remembered**
- Handles different date styles, separate debit/credit columns or a single Dr/Cr column,
  with or without running balance
- Narration-based party recognition (UPI / NEFT / IMPS) with ledger suggestions
  and duplicate detection using supplier + date + amount + reference/UTR
- **Nothing posts without review** — you see every entry before confirming

### Bill Import & OCR

- Purchase/sales register import from Excel/CSV with mapping memory
- Bill photo OCR (Windows OCR / tesseract.js) into an editable review screen
- Data extraction from text-PDF bills and e-invoice QR codes
- If a value can't be read, it is left blank with a warning — **GST rate and HSN
  are never guessed**

### Inventory & Stock

- Multi-firm support, batch / expiry / serial-number stock, godowns, barcode labels
- Expired batches cannot be sold; stock transfers actually move batch/godown quantities
- Delivery challans reduce stock on dispatch without double-counting at invoice time

### Accounting Books & Reports

- Party ledgers, outstanding ageing, day book, journal and contra vouchers
- **Trial balance, P&L and balance sheet** with opening balances (bank/cash/stock/party)
  that genuinely balance — no plug figures; any gap is shown as a difference
- Receivables/payables show actual outstanding (total − payments), not invoice totals
- Audit trail that cannot be switched off, duplicate-number and backdated-entry checks
- Full company **backup to JSON** with merge-restore (deleted data returns, no duplicates)
- Smart checks: 26AS/AIS matching, large-cash warnings (269ST / 40A(3) / 194N),
  month-end checklist

### Tally Integration

- **Tally XML export/import** for masters and vouchers
- **Tally direct push** — with TallyPrime open, entries go straight into Tally,
  with duplicate-protection push logs: an already-pushed voucher is never sent
  twice, and failed vouchers are listed with the reason
- E-commerce settlement sheet import (Amazon / Flipkart / Meesho-style sheets via
  generic column mapping); refunds become credit notes, never positive sales

### CA Practice Tools

- Multi-client dashboard and due-date calendar (GSTR-1/3B, TDS, advance tax…)
- Document collection checklist with **manual** WhatsApp reminders — the message is
  prepared for you, you press Send; there is no auto-send
- GSTR validation checks and a notice tracker
- Per-company rules (regular / composition / unregistered, e-invoice on/off,
  e-way bill) enforced in the backend, not just shown in the UI

## Honest Limits — What VyparCraft Does Not Do Yet

We would rather tell you plainly than oversell:

- ❌ **No direct GST portal filing** — VyparCraft makes the GSTR-1
  portal-upload JSON, but it does not log in to gst.gov.in. You upload the
  file (Prepare Offline), check the portal summary, and file yourself.
  The JSON structure and figures are covered by automated tests against a
  hand-worked month; an actual upload on the live GST portal has **not**
  been tested yet, so check the first upload's summary carefully.
- ⚠️ **GSTR-1 JSON gaps, warned on screen instead of guessed:** Table 11
  advances (`at`/`txpd`) are not emitted because advance payments store no
  GST rate / place of supply — fill Table 11 on the portal if tax applies
  to your advances. Export shipping-bill number/date/port, outward
  reverse-charge flag (`rchrg` is always `N`), e-commerce operator tables
  (14/15), deemed exports and amendment tables (9A/10) are not modelled.
  Nil-rated, exempt and non-GST lines all go to Table 8 `nil_amt`.
- ❌ **No login / multi-user** — it is a local, single-user app; no staff-wise
  permissions yet. Do not expose it directly to the internet.
- ❌ **RCM liability/ITC posting and TDS/TCS are note-only** (the RCM self-invoice
  document and IRN workflow do work).
- ❌ **No mobile app, no cloud sync, no WhatsApp auto-send, no bank auto-feed** yet.
- ⚠️ Place-of-supply determination (IGST Act s.12/13), time-of-supply for service
  advances, and export LUT/shipping-bill handling are not built in — enter the
  correct state code yourself.
- ⚠️ Always review imported entries and tax figures before posting or filing,
  and verify statutory filings with your CA.

### Hindi me short me — seemayein saaf-saaf

- **GSTR-1 Portal JSON** banta hai (portal par upload ke liye), lekin VyparCraft portal par login nahi karta — upload, summary check aur filing aapko khud karni hogi. Portal par asal upload abhi test nahi hua hai, pehli baar summary dhyaan se milana.
- Table 11 advance ka rate/place-of-supply store nahi hota, isliye advance JSON me nahi jata — warning dikhti hai, portal par manually bharna hoga. Export shipping bill, outward reverse charge aur e-commerce Table 14/15 bhi abhi nahi hain.
- RCM purchase par **self-invoice document** banta hai (RCMDOM / RCMIMP), IRN workflow ke saath; RCM liability/ITC posting aur TDS/TCS abhi note-only hain.
- E-way bill 12 ya **14 digit**, consolidated 10 ya 11 digit — dono chalte hain.
- WhatsApp reminder manual hai, **auto-send nahi hota** — Send aapko khud dabana padta hai.
- Backup **restore merge hai** — deleted data wapas aata hai, duplicate nahi banta.
- **Login / multi-user abhi nahi hai** — ye local, single-user app hai.
- E-commerce settlement ke liye **generic column mapping** hai, platform ka official auto-format nahi.

## Comparison with Paid Billing Software

Indicative listed prices around December 2026, GST extra:

| | **VyparCraft** | Munim | Vyapar | TaxOne | TallyPrime |
|---|---|---|---|---|---|
| **Price** | **Free (MIT open source)** | ₹3,599/yr billing + ₹5,999/yr GST filing | ₹4,399/yr | ~₹14,000/yr | ₹22,500 one-time |
| **Data location** | Your computer, offline | Cloud | Cloud + desktop sync | Cloud | Your computer |
| **GST billing + stock** | ✅ | ✅ | ✅ | ❌ (CA tool) | ✅ |
| **Bank statement import** | ✅ PDF/Excel/CSV, mapping remembered | Bank recon | Basic | ✅ | Bank recon |
| **GST recon 2A/2B/IMS** | ✅ With IMS suggestions | ✅ (GST plan) | Basic | ✅ | ✅ |
| **Bill photo OCR** | ✅ With review screen | ✅ AI credits | ❌ | ✅ | ❌ |
| **Tally connection** | ✅ XML + direct push | Import | Export | ✅ Direct push | — (is Tally) |
| **CA tools** | ✅ | Partial | ❌ | ✅ | ❌ |
| **Direct portal filing** | ⚠️ GSTR-1 JSON export, upload manual | ✅ | ✅ | ✅ | ✅ |
| **Mobile app** | ❌ Roadmap | ✅ | ✅ | ✅ | ❌ |

Paid software charges for cloud hosting, portal filing, mobile apps and support.
VyparCraft is free because your data stays on your PC and those services are
not included — the trade-off is stated openly above.

## FAQ

**Is VyparCraft really free?**
Yes. It is MIT-licensed open source. Download it, use it for your business,
no subscription and no per-invoice charges.

**Does it work without internet?**
Yes. Billing, inventory, reports and reconciliation all work offline.
(OCR language data may download once on first use.)

**Is it a Tally alternative?**
For day-to-day GST billing, stock, bank import and GST reconciliation, yes —
and it can also push entries into TallyPrime if you continue using Tally.
It does not yet offer Tally's multi-user security or direct portal filing.

**Can it file GSTR-1 / GSTR-3B on the GST portal?**
Not directly. It prepares the GSTR-1 portal-upload JSON plus GSTR-1/3B
summaries and reconciliation, but uploading the file on gst.gov.in,
checking the portal summary and filing with EVC/DSC is done by you or
your CA. GSTR-3B is a summary working, not a portal JSON.

**Where is my data stored? Is it safe?**
In a single SQLite file on your computer. Use the built-in full backup
(JSON) regularly and keep a copy somewhere safe.

**Which businesses is it suitable for?**
Indian shops, traders, service providers, accountants and CA firms handling
GST billing, stock, bank entries and client compliance work.

## Run from Source (Developers)

Regular users should use the [Download](#download--install) above.
This section is only for changing the code.

**Requires:** [Node.js 22.13+](https://nodejs.org) (for built-in SQLite)

```bash
git clone https://github.com/jairanjeet992-dot/vyparcraft.git
cd vyparcraft
npm install
npm run dev
```

Then open **http://localhost:5173**
(the API server runs on `http://127.0.0.1:4000` — your computer only, not the internet).

| Command | Purpose |
|---|---|
| `npm run dev` | Run the app (API + web) |
| `npm test` | Run the 321 tests |
| `npm run typecheck` | TypeScript check |
| `npm run build` | Production build (`dist/`) |
| `npm run electron` | Preview the desktop app |
| `npm run dist:win` | Build the Windows installer (`.exe`) |
| `npm run dist:linux` | Build the Linux AppImage |

## Tech Stack

- **Frontend:** React 19, TypeScript, Tailwind CSS v4, Lucide icons
- **Backend:** Express 5, Node.js built-in SQLite (`node:sqlite`, WAL mode)
- **Desktop:** Electron shell (`electron/`) for the Windows/Linux app
- **OCR:** Windows built-in OCR / tesseract.js

## Roadmap

- [ ] Login + multi-user with staff permissions
- [ ] Mobile-friendly version / app
- [ ] Direct GST portal filing (needs a GSP account; e-invoice auto-sync with it)
- [ ] WhatsApp auto-send (official WhatsApp Business API, per-message pricing)
- [ ] Cloud/hosted version (only after login + cloud database make it safe)
- [ ] Bank feed auto-import

## License

[MIT License](LICENSE) — free to use, modify and distribute; keep the license notice.

VyparCraft is an independent open-source project and is not affiliated with
Tally, Vyapar, Munim, TaxOne or any other commercial accounting/GST software
company. Any sample company/GSTIN loaded from Settings is dummy test data.

---

<div align="center">

**VyparCraft** — free GST billing & accounting software for India.
*Hisaab aasan, data aapka, keemat zero.* 🧾

⭐ If VyparCraft helps your business, star the repo so other shopkeepers and accountants can find it.

</div>
