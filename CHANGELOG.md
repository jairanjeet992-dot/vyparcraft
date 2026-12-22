# Changelog

All notable changes to VyparCraft are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
This project does not use semantic-version releases yet; entries are grouped by
branch/work batch with their date.

## [Unreleased] — `feat/accountant-automation` — 2026-12-22

Accountant/CA automation batch: settings audit fixes, multi-format bank
statement import, and Accountant Tools Phases 2–5. Verified 2026-12-22 with
`npm test` (116/116 passing), `npm run typecheck` (clean) and
`npm run build` (succeeds; one chunk-size warning for the main JS bundle).

### Fixed

- **Settings audit bugs (6)** (`698ba90`): GST no longer chargeable to
  unregistered companies through estimate-convert / bulk-import / recurring
  paths; an invoice with a saved IRN can no longer be cancelled via the API;
  e-invoice JSON PIN and other-charges (`OthChrg`) handling; per-company
  preference isolation; TCS included correctly in totals.

### Added

- **Bank statement import, multi-format** (`e4f2029`): PDF, Excel
  (`.xlsx`/`.xls`), CSV, TSV and TXT statements from any bank — no fixed
  layout assumed. Column auto-detection from header synonyms with a one-time
  mapping screen whose confirmed mapping is remembered per bank; Indian comma
  amounts, Dr/Cr suffixes, bracket negatives, common Indian date formats,
  preamble/header/footer noise, optional balance column with running-balance
  check. Per-row ledger/party suggestions (GST/TDS challan, salary, rent,
  EMI, bank charges, UPI/NEFT narration parsing, learned patterns), duplicate
  flagging (duplicates left unselected), and review-before-post — nothing is
  posted without confirmation. UI: Cash & Bank → Bank Statement tab.
- **Bill import — Phase 2** (`5bc8494`): Purchase/sales register import
  (Excel/CSV/TSV/TXT) with mapping memory; duplicate, GSTIN-validity and
  GSTR-2B checks before posting; single-bill reading from text-based PDFs and
  e-invoice QR payloads; honest OCR state — scanned/photo bills report
  "Needs OCR" instead of guessing data (photo OCR only via built-in Windows
  OCR; no paid OCR service connected).
- **Tally & e-commerce — Phase 3** (`54d7749`): Tally XML export of masters
  (party ledgers with GSTIN, stock items with HSN/GST rates) and
  sale/purchase vouchers, plus Tally XML import of masters/vouchers
  (unsupported voucher types reported, not dropped). Marketplace settlement
  import (Amazon/Flipkart/Meesho/other) with column auto-detection, derived
  taxable/tax split, and net-payout / missing-buyer-state warnings.
- **CA practice — Phase 4** (`e0e6fc6`): Multi-client dashboard (vouchers, net
  GST, next due date, pending work), due-date calendar, per-client document
  checklist with a WhatsApp request-message template, GSTR pre-filing
  validation, and a notice tracker (GST/Income Tax/TDS notices with
  reference/DIN, section, period, amount, reply due date, status).
- **Smart checks — Phase 5** (`e071949`): Form 26AS/AIS TDS credit import
  (Excel/CSV, auto-detected columns) matched against books by amount + party
  (amount-only = "possible", unmatched flagged); cash warnings for Sec 269ST
  (single + aggregate) and 40A(3), cheque-bounce and 194N withdrawal-level
  warnings; month-end checklist (pending bank rows, 2B, documents, stock,
  drafts, balances). Includes Phase 2–5 API end-to-end tests.
- **Docs**: README sections for the new features, how to test them (including
  SBI/HDFC sample-statement reference totals), and explicit limitations;
  this changelog.

### Known limitations (unchanged in this batch)

- Scanned/photo bill OCR: Windows built-in OCR only, or a paid OCR service
  (not connected). Text PDFs, registers and QR work without OCR.
- E-Invoice / E-Way Bill: IRP JSON export + manual IRN/EWB entry only; no
  GSP/API auto-sync, and no locally generated IRN/EWB numbers.
- No live/cloud hosting yet: local/offline use only (local web app + SQLite,
  or Electron desktop). No internet-facing login/auth; do not expose the
  local server directly to the internet.
