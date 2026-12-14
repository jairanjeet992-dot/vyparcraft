# VyparCraft

**VyparCraft** is an independent, offline-first open-source GST billing, inventory, accounting, and tax compliance application for Indian SMEs built with React, TypeScript, Tailwind CSS, Node.js (`node:sqlite`), and an optional hardened Electron desktop shell.

---

## Key Features
- **GST Billing & Notes:** Sale Invoices, Purchase Bills, Credit Notes, Debit Notes, automatic intra-state (`CGST + SGST`) vs. inter-state (`IGST`) split, and Composition Scheme support.
- **E-Invoice & E-Way Bill (Offline Helper):** Deterministic IRN/Ack generation, E-Way Bill numbering (`>= ₹50,000`), and scannable QR SVG previews.
- **Estimates & Proforma:** Create quotations/proforma invoices and convert them to Tax Invoices in one click.
- **Payments, Expenses & Banking:** Payment-In/Out receipts, business expenses, party running-balance ledgers, bank accounts, cheque register (`pending`/`cleared`/`bounced`), and loan tracking.
- **Inventory & Manufacturing:** HSN/SAC master, `-`/`+` stock adjustments, Batch/Serial/Expiry tracking, Godown Stock Transfers, Manufacturing/Job Work, 1D Barcode labels, and OCR Purchase Bill text extractor.
- **GST Returns & Financial Reports:** GSTR-1 (+ HSN Table 12), GSTR-3B, GSTR-2B ITC & Reconciliation, Profit & Loss, Balance Sheet, balanced Trial Balance, Day Book, Cash Flow, Sale Aging, Bill-wise P&L (real COGS), TDS/TCS, and Schedule H1.
- **Printing & Exports:** A4 Tax Invoice + Thermal 80mm/58mm POS receipt print views, Tally XML voucher export, formula-safe Excel CSV export, and WhatsApp share links.
- **CA Practice & Automation Suite:** Multi-client GSTIN filing status tracker (`GSTR-1`, `GSTR-3B`, `2B Recon`), client document collection checklist with WhatsApp reminders, 7-point GST Pre-Filing Scrutiny (`0–100` Health Score), Bank Statement CSV Auto-Categorizer & Bulk Push, Bulk CSV Voucher Importer, and offline-first Smart Tax Assistant.
- **Governance & Security:** Staff roles (`Admin`, `Biller`, `Accountant`), Financial-Year Close-Book Lock, Audit Trail, loopback-only (`127.0.0.1`) API server, and sandboxed Electron shell (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`).

---

## Tech Stack
- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, Lucide Icons
- **Backend:** Express 5 + Node.js built-in `node:sqlite` (`vyparcraft.db`)
- **Desktop Wrapper (Optional):** Electron (`electron/main.mjs`, `electron/preload.mjs`, `electron/fuses.json`)

---

## Getting Started

```bash
npm install
npm run dev
```

- API server runs on `http://127.0.0.1:4000`
- Web UI runs on `http://localhost:5173`

### Scripts
- `npm run typecheck` — TypeScript strict check
- `npm test` — GST engine unit tests (`node --test`)
- `npm run build` — Production Vite bundle

---

## Legal & Non-Affiliation Notice
**VyparCraft** is an independent clean-room open-source project released under the [MIT License](LICENSE). It contains no proprietary source code, binaries, or assets from third-party commercial accounting software and is not affiliated with, sponsored by, or endorsed by any third-party accounting or GST software vendor. Sample companies, GSTINs, and invoices seeded on first run are fictitious placeholders for local testing only; users are responsible for verifying statutory tax filings with their Chartered Accountant and official GST portal rules.
