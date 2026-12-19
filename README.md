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
| **Bill OCR & Bank PDF Import** | Built-in **Purchase Bill OCR (PDF/Image/Text)** & **Bank Statement PDF/CSV Auto-Categorizer** | Add-on paid modules |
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
- **Offline E-Invoice & E-Way Bill Helper**: Deterministic SHA-256 IRN/Ack generator and E-Way Bill numbering for invoices `>= ₹50,000`.

### 3. Inventory, OCR & Godowns
- **Item Master & Pricing**: HSN/SAC GST rate auto-suggester, Bulk Price/Stock editor, 1D Barcode label generator, and Stop-Sale-on-Negative-Stock protection.
- **Advanced Inventory**: **Batch No., Serial/IMEI, Expiry Date**, **Godown Stock Transfers**, and **Manufacturing / BOM Consumption Orders**.
- **Offline Purchase Bill OCR**: Parse raw bill text, PDF streams (`FlateDecode`), or uploaded bill images into draft Purchase Bills without sending documents to external servers.

### 4. Cash, Bank & TaxOne CA Practice Suite
- **Banking & Credit**: Bank Accounts, Cash-in-Hand adjustments, Cheques (`Pending / Cleared / Bounced`), and Loan EMI tracking.
- **Bank Statement Parser & Ledger Rules**: Upload Bank Statement PDF or CSV with keyword-based **Ledger Rules** to auto-categorize and bulk-push receipts/expenses.
- **CA Practice Dashboard**: Track multi-client GSTIN filing statuses (`Pending / Prepared / Filed`), run **7-point GST Scrutiny Health Score (0–100)**, bulk import vouchers via CSV, and query the offline **Smart Tax Assistant & ITR-4 Estimator**.

### 5. Post-Save Print Studio & 11 Live Settings Tabs
- **11 Settings Sections**: `GENERAL`, `TRANSACTION`, `PRINT`, `TAXES & GST`, `TRANSACTION MESSAGE`, `PARTY` (`Loyalty Points`, `Credit Limit`, `Shipping Address`, `4 Custom Fields`), `ITEM` (`MRP`, `Batch`, `Exp/Mfg Date`, `Serial`, `Qty Decimals`, `Low Stock`), `SERVICE REMINDERS`, `ACCOUNTING` (`Close-Book Lock`, `Passcode PIN`, `GSTR-1 Errors Toggle`, `Full JSON Backup & Restore`), `MULTI CURRENCY` (`INR / USD / AED`), `MULTI FIRM & STAFF`.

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
npm test            # GST engine, OCR engine, CA automation & full API E2E suite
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
