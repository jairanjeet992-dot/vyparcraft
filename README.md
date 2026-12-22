# VyparCraft — Open-Source GST Billing, Inventory & Tax Compliance Software (India)

[![CI](https://github.com/jairanjeet992-dot/vyparcraft/actions/workflows/ci.yml/badge.svg)](https://github.com/jairanjeet992-dot/vyparcraft/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)](tsconfig.json)
[![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](package.json)
[![Offline SQLite](https://img.shields.io/badge/Database-Offline%20SQLite3-003B57?logo=sqlite&logoColor=white)](server/db.ts)
[![Platform](https://img.shields.io/badge/Platform-Web%20%7C%20Windows%20Desktop%20(Electron)-slate)](electron/main.mjs)

**VyparCraft** is an **open-source, offline-first alternative to Vyapar** and commercial Indian GST billing & accounting suites — built with **React 19, TypeScript, Tailwind CSS v4, Express 5, built-in Node SQLite (`node:sqlite`), and Electron**.

Designed for Indian SMEs, wholesalers, retailers, pharmacies, freelancers, and **Chartered Accountants (TaxOne / CA Practice Suite)** — with **zero subscription fees, zero phone/OTP wall, and 100% local data ownership** (`vyparcraft.db`).

---

## Why VyparCraft? (Free & Open-Source Vyapar Alternative)

| Capability | VyparCraft (Open Source) | Typical Paid Desktop/Cloud Tools |
|---|---|---|
| **Price & Ownership** | **Free forever (MIT License)** — Local SQLite DB | ₹2,599–₹67,500/year or one-time lock-in |
| **Offline-First & Privacy** | 100% local (`127.0.0.1` + SQLite WAL) | Cloud sync / phone + OTP required |
| **GST Invoices** | Sale, Purchase, Credit Note, Debit Note, POS (`CGST/SGST/UTGST/IGST`, Composition) | Extra paid tiers for multi-firm/themes |
| **Credit / Debit Note Matching** | Dedicated **Original Invoice/Bill Ref No. & Date** + 1-click Return conversion | Often manual |
| **GSTR-1 Pre-Filing Errors Bar** | Live checks (`Business`, `Item`, `Party`, `Invoice`) + **Summary & Transaction View** | Basic or CSV-only on base tiers |
| **GSTR-1 / 2B / 3B / 4 / 9** | Full JSON Export, **GSTR-2B 4-way Reconciliation**, HSN Table 12 CSV, Tally XML | GSTR-2B recon & JSON locked to premium plans |
| **Bill & Bank Import** | **Multi-format bank statement import** (PDF/Excel/CSV/TSV/TXT, any bank layout), purchase/sale register import, text-PDF bill + e-invoice QR parsing, bill photo OCR with editable review fields (see Limitations) | Add-on paid modules |
| **Accountant Automation** | Tally XML export/import + direct push to TallyPrime (localhost:9000), marketplace settlement import, multi-client dashboard + due dates, document collection with WhatsApp one-click reminders, GSTR validation, notice tracker, 26AS/AIS match, cash warnings, month-end checklist | Add-on paid modules |
| **TDS / TCS & Income Tax** | Sec `194C/194J/206C(1H)` + **ITR-4 (44AD/44ADA) Old vs New + 234B/C** estimator | External / CA add-on |
| **Post-Save Print Studio** | Instant preview with **Classic / Tally / Landscape** & **80mm/58mm Thermal** receipts, UPI/IRN QR, Signatory & Watermark | Limited to 2–3 templates on paid tiers |
| **Settings-to-Form Wiring** | **11 Settings Tabs** live-controlling Invoice columns (`MRP`, `Batch`, `Exp/Mfg`, `Serial`, `Free Qty`, `RCM`, `TCS/TDS`) | Fixed forms |

---

## Core Modules & Features

### 1. Billing, POS & Returns
- **Sale & Purchase Invoices**: Intra-state (`CGST + SGST/UTGST`), Inter-state (`IGST`), Composition Scheme, With/Without-Tax rates, Additional Charges, Round-off toggle, and `Credit / Cash` payment toggle.
- **Credit Notes (Sale Return) & Debit Notes (Purchase Return)**: Dedicated **Quick Pick Original Invoice/Bill**, `Return Ref No.`, and `Original Date` inputs for GSTR-1 Table 9A/9B accuracy + 1-click conversion from any invoice.
- **Parallel Draft Tabs & Thermal POS**: Multi-tab billing drafts + dedicated **VyparCraft POS** catalog checkout printing 80mm/58mm thermal receipts with scannable **UPI / E-Invoice IRN QR codes**.
- **Estimates, Proforma, Orders & Challans**: Manage Quotations, Proforma Invoices, Sale Orders, Purchase Orders, and Delivery Challans with 1-click conversion to Tax Invoices.
- **Recurring Invoices**: Automated Weekly / Monthly / Quarterly recurring bill scheduler.

### 2. GST Compliance, Scrutiny & E-Way / IRN
- **GSTR-1 (`Summary View` & `Transaction View`)**: Live **`GSTR Errors`** validation strip (`Business`, `Item`, `Party`, `Invoice`), full tables (`B2B 4A`, `B2C(L) 5A/5B`, `B2C(S) 7` net of CN, `CDNR 9A`, `CDNUR 9B`, `Export 6`, `Nil/Exempt 8`, `Table 12 HSN`), and one-click JSON / HSN CSV / Tally XML export.
- **Advanced GST Reconciliation (2A / 2B / IMS vs Purchase Register)**: Upload multiple portal files (JSON, Excel `.xlsx`, CSV/TSV — any column layout, auto-detected with remembered mappings) and a purchase register, or reconcile against VyparCraft purchases directly. Smart matching cleans invoice numbers, falls back to PAN-level matching and close-match suggestions; results cover `Matched`, `Amount Mismatch`, `Missing in Books`, `Missing in Portal`, `Duplicates` and `Suggested`. Includes IMS Accept/Pending/Reject suggestions with reasons, carry-forward of pending items with age badges across saved sessions, smart checks (wrong recipient GSTIN, wrong period, duplicates, credit-note detection), vendor-wise summaries with per-vendor CSV/Excel reports, full/mismatch CSV + native Excel (`.xlsx`) export (Summary + Documents + Vendor Summary sheets, all-vendors ZIP), print/PDF, and **direct vendor email sending** over your own SMTP (Gmail/Outlook presets, STARTTLS, per-vendor Excel attached, bulk send with per-vendor results; vendor emails remembered per GSTIN). Excel writing and the SMTP client are hand-rolled with zero dependencies; reconciliation itself is 100% offline (sending email obviously needs internet). Note: the SMTP password is stored in the local SQLite database file — use a Gmail **App Password** or dedicated mailbox password, never your primary account password.
- **GSTR-3B, GSTR-4 & GSTR-9**: Auto-computed net tax liability, eligible ITC, composition turnover calculator, and annual GSTR-9 summary.
- **E-Invoice & E-Way Bill (JSON + manual mode, no fake numbers)**: Exports official IRP e-invoice JSON v1.1 for upload on the IRP portal, then you paste the portal's 64-character IRN/Ack back in (saving an IRN locks the invoice against cancellation). E-Way Bill numbers are likewise entered manually from the portal. There is **no GSP/API auto-sync** — that mode is shown as "Coming Soon" and cannot be enabled yet (see Limitations).

### 3. Inventory, OCR & Godowns
- **Item Master & Pricing**: HSN/SAC GST rate auto-suggester, Bulk Price/Stock editor, 1D Barcode label generator, and Stop-Sale-on-Negative-Stock protection.
- **Advanced Inventory**: **Batch No., Serial/IMEI, Expiry Date**, **Godown Stock Transfers**, and **Manufacturing / BOM Consumption Orders**.
- **Purchase Bill Import**: Parse text-based bill PDFs, pasted bill text, and e-invoice QR payloads into draft Purchase Bills locally. Scanned/photo bills need OCR: that works only through the built-in **Windows OCR** on a Windows computer, or a paid OCR service that is **not connected** — elsewhere the app honestly reports "Needs OCR" instead of guessing bill data (see Limitations).

### 4. Cash, Bank & TaxOne CA Practice Suite
- **Banking & Credit**: Bank Accounts, Cash-in-Hand adjustments, Cheques (`Pending / Cleared / Bounced`), and Loan EMI tracking.
- **Bank Statement Import (multi-format, any bank)**: Upload a statement as **PDF, Excel (`.xlsx`/`.xls`), CSV, TSV or TXT** — no fixed bank layout is assumed. Columns are auto-detected from header synonyms (Debit/Credit, Withdrawal/Deposit, single Amount + Dr/Cr, etc.); when detection is not confident you confirm the column mapping once and it is **remembered per bank** for the next statement. Handles Indian comma amounts, `Dr/Cr` suffixes, bracket negatives, common Indian date formats, preamble/header/footer noise, and statements with or without a balance column (running-balance check included). Each row gets a **suggested ledger/party** (GST/TDS challan, salary, rent, EMI, bank charges, UPI/NEFT narration parsing, learned patterns from your past postings), duplicates are flagged and left unselected, and **nothing posts until you review and confirm** the rows.
- **CA Practice Dashboard**: Track multi-client GSTIN filing statuses (`Pending / Prepared / Filed`), run **7-point GST Scrutiny Health Score (0–100)**, bulk import vouchers via CSV, and query the offline **Smart Tax Assistant & ITR-4 Estimator**.

### 5. Post-Save Print Studio & 11 Live Settings Tabs
- **11 Settings Sections**: `GENERAL`, `TRANSACTION`, `PRINT`, `TAXES & GST`, `TRANSACTION MESSAGE`, `PARTY` (`Loyalty Points`, `Credit Limit`, `Shipping Address`, `4 Custom Fields`), `ITEM` (`MRP`, `Batch`, `Exp/Mfg Date`, `Serial`, `Qty Decimals`, `Low Stock`), `SERVICE REMINDERS`, `ACCOUNTING` (`Close-Book Lock`, `Passcode PIN`, `GSTR-1 Errors Toggle`, `Full JSON Backup & Restore`), `MULTI CURRENCY` (`INR / USD / AED`), `MULTI FIRM & STAFF`.

### 6. Accountant Automation (Accountant Tools)
Open **Grow Your Business → Accountant Tools**. Every import below is shown for your review first — nothing is posted automatically.

- **Bill Import**: Import a purchase or sales **register** (Excel/CSV/TSV/TXT) with auto-detected columns and **mapping memory** (confirmed mappings are remembered). Rows are checked for **duplicates, GSTIN validity, and GSTR-2B presence** before posting. A single bill can also be read from a **text-based PDF** or an **e-invoice QR** payload, and a **bill photo** can be read with OCR (Windows built-in OCR, or tesseract.js elsewhere) into **editable review fields** — fields that could not be read stay blank with a warning, nothing is guessed and nothing is posted from the OCR screen.
- **Tally XML Export & Import + Direct Push**: Export masters (party ledgers with GSTIN, stock items with HSN/GST rates) and sale/purchase vouchers as Tally XML, and import Tally XML masters/vouchers back in (unsupported voucher types, e.g. journals, are reported as unsupported rather than silently dropped). If TallyPrime is open with its HTTP server on (default `http://localhost:9000`), **Test Connection** lists the open Tally companies and **Push Masters / Vouchers / Both** sends the same data directly — created/altered/error counts and Tally's own error messages are shown, and a switched-off Tally is reported clearly instead of failing silently.
- **E-Commerce Settlement Import**: Import marketplace settlement files (Amazon/Flipkart/Meesho/other, Excel/CSV) with column auto-detection; taxable value and tax split are derived, and warnings flag net-payout mismatches and missing buyer state.
- **Client Dashboard & Due Dates**: Multi-client dashboard (vouchers, net GST, next due date, pending work per client), a **due-date calendar**, a per-client **document checklist** with a ready-to-send **WhatsApp message template**, and **document collection**: per-client checklist (pending/received/not-applicable) with a due date, **today's reminders** (7/3/1/0 days before due, plus overdue), and a **one-click WhatsApp button per client** that opens WhatsApp with a ready Hinglish message asking for the pending documents. Sending is manual — see Limitations for auto-send.
- **GSTR Validation**: Pre-filing validation checks over GSTR data before you export/file.
- **Notice Tracker**: Track GST / Income Tax / TDS notices with reference/DIN, section, period, amount, reply due date and status (`Open / Replied / Hearing / Closed`).
- **26AS / AIS TDS Match**: Import Form 26AS / AIS credits (Excel/CSV, columns auto-detected) and match them against your books by amount + party; amount-only matches are marked "possible", unmatched credits are flagged.
- **Cash & Cheque Warnings**: Flags cash transactions relevant to **Sec 269ST** (single + aggregate) and **40A(3)**, cheque bounces, and **194N** cash-withdrawal levels from bank rows. These are warnings to review, not a substitute for professional advice.
- **Month-End Checklist**: One screen showing what is still pending for the month — unposted bank rows, 2B reconciliation, missing documents, negative stock, drafts, and balance warnings — or "done" when everything is clear.

---

## How to Test the New Features

1. Start the app (see Getting Started), open **Cash & Bank → Bank Accounts**, then the **Bank Statement** tab (**Banking → Bank Statement**).
2. Upload a bank statement file (PDF/Excel/CSV/TSV/TXT) and pick/create the bank account. If columns are not detected confidently, confirm the column mapping once — it is remembered for that bank next time.
3. Check the review screen before posting: row count, total debit/credit, opening/closing balance, suggested ledgers, and duplicate rows (left unselected). Post only the rows you accept.

Reference numbers from the built-in sample statements used by the test suite (`server/bankImport.test.ts`) — if you import equivalent sample files, you should see exactly these totals:

| Sample | Rows | Total Debit | Total Credit | Opening | Closing | Notes |
|---|---|---|---|---|---|---|
| SBI-style CSV (`Txn Date, Description, Debit, Credit, Balance`) | 11 | ₹94,537 | ₹91,240 | ₹1,00,000 | ₹96,703 | The repeated ₹7,500 IMPS credit (15/12/2026) is flagged as a duplicate and left unselected |
| HDFC-style CSV (`Date, Narration, Withdrawal Amt., Deposit Amt., Closing Balance`) | 6 | ₹34,900 | ₹71,250 | ₹25,000 | ₹61,350 | Withdrawal/Deposit headers auto-detected |

Then open **Grow Your Business → Accountant Tools** and try each tab: **Bill Import** (register Excel/CSV, text-PDF bill, bill photo OCR, QR), **Tally & E-Commerce** (Tally direct push + XML export/import, marketplace settlement file), **Client Work & Due Dates** (dashboard, due dates, document checklist/WhatsApp template, document collection reminders, GSTR validation, notice tracker), and **Smart Checks** (26AS/AIS import + match, cash/cheque warnings, month-end checklist).

To verify the code itself: `npm test` (177 tests), `npm run typecheck`, `npm run build` — see Verification & Build Scripts below. See [CHANGELOG.md](CHANGELOG.md) for what changed and when.

---

## Limitations (please read before relying on it)

- **Bill photo OCR**: Text-based PDF bills, Excel/CSV registers and e-invoice QR text work everywhere. Photo OCR uses the **built-in Windows OCR on Windows** and **tesseract.js** on other systems (first use downloads the English OCR data once, then it works offline from cache; set `VYPARCRAFT_OCR_ENGINE=off` to disable, or `VYPARCRAFT_OCR_LANG_PATH` for a local language-data folder). OCR only fills an **editable review screen** — unreadable photos report "unreadable"/"needs_ocr" and no bill data is invented or auto-posted. Handwritten bills and poor photos will still read badly; always check every field.
- **Tally direct push**: Needs TallyPrime running with its HTTP server enabled (Gateway of Tally → F1 Help → Settings → Connectivity → TallyPrime acts as Server, port 9000), reachable from the computer running the VyparCraft server (localhost or private LAN only — public hosts are rejected). The company must be open in Tally; push results are whatever Tally reports (created/altered/errors), so check Tally after a partial/error push before re-pushing.
- **WhatsApp reminders are one-click manual, not auto-send**: The document-collection WhatsApp button only opens `wa.me` with the message ready — you press Send. True auto-send needs the official **WhatsApp Business Platform / Cloud API** (Meta Business account, registered WhatsApp Business number, approved message templates, per-message pricing), which is **not connected**.
- **E-Invoice / E-Way Bill**: **JSON export + manual entry only.** You upload the IRP JSON on the official portal and paste the IRN/Ack (and E-Way Bill number) back in. No GSP account/API auto-sync yet, and no IRN/EWB numbers are generated locally.
- **Live hosting**: **Not available yet.** VyparCraft currently runs locally/offline (web app on your own machine + local SQLite, or the Electron desktop shell). There is no hosted/cloud version, no multi-user login/auth for internet deployment, and the SQLite file database is not suited to serverless hosting as-is — do not expose it directly to the internet.
- **Review before posting**: Import suggestions (ledgers, matches, warnings) are aids, not guarantees. Always review imported rows, tax figures and warnings before posting or filing, and verify statutory filings with your CA and the official portals.

---

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl + F` / `Ctrl + K` | Focus **Open Anything** search bar |
| `Alt + S` | Quick launch **Add Sale** |
| `Alt + P` | Quick launch **Add Purchase** |
| `Alt + R` | Open **Reports** |
| `Alt + D` | Return to **Home Dashboard** |

---

## Getting Started

### Prerequisites
- **Node.js 22.13+** (required for built-in `node:sqlite` and `--experimental-strip-types`)

### Install & Run Locally

```bash
git clone https://github.com/jairanjeet992-dot/vyparcraft.git
cd vyparcraft
npm install
npm run dev
```

- **Backend API (SQLite + Express 5):** `http://127.0.0.1:4000`
- **Frontend Web App (Vite):** `http://localhost:5173`

### Verification & Build Scripts

```bash
npm run typecheck   # TypeScript strict type checking (noEmit)
npm test            # 177 tests: GST engine/recon, bank & bill import, bill photo OCR, Tally XML/push + e-commerce, CA practice, document collection, smart checks & full API E2E
npm run build       # Production frontend bundle (dist/)
```

---

## Tech Stack & Architecture

- **Frontend:** React 19, TypeScript (strict), Tailwind CSS v4, Lucide Icons, deterministic QR/Barcode SVG generator
- **Backend:** Express 5, Node.js `node:sqlite` with WAL mode & automatic schema migrations (`server/db.ts`, `server/gstEngine.ts`, `server/caAutomation.ts`, `server/ocrEngine.ts`)
- **Desktop Wrapper:** Hardened Electron shell (`electron/main.mjs`, `electron/preload.mjs`, `electron/fuses.json`) with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, native PDF export, and startup launch option
- **Security Practices:** Loopback-bound (`127.0.0.1`) API server, formula-injection-safe CSV exports (`csvCell`), financial-year close-book lock enforcement, and append-only `audit_trails`

---

## Legal & Non-Affiliation Notice
**VyparCraft** is an independent clean-room open-source project released under the [MIT License](LICENSE). It contains no proprietary source code, binaries, or assets from third-party commercial accounting software and is not affiliated with, sponsored by, or endorsed by any third-party accounting or GST software vendor. Sample companies, GSTINs, and invoices seeded on first run are fictitious placeholders for local testing only; users are responsible for verifying statutory tax filings with their Chartered Accountant and official GST portal rules.
