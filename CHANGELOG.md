# Changelog

All notable changes to VyparCraft are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
This project does not use semantic-version releases yet; entries are grouped by
branch/work batch with their date.

## [1.1.0] — 2027-01-02

Setup release with all fixes since v1.0.0 (23 Dec 2026): payment/outstanding
and backup-restore fixes, accountant month + CA books audit fixes, GST
changes effective 1 Jan 2027 (RCM self-invoice e-invoice RCMDOM/RCMIMP,
14-digit e-way bill), professional README, and GSTR-1 portal-upload JSON
export. 321 tests pass.

## [Unreleased] — `feat/taxone-parity` — 2026-12-22

TaxOne-parity batch: TallyPrime direct push, bill photo OCR on all platforms,
and WhatsApp document collection. Verified 2026-12-22 with `npm test`
(177/177 passing, including 61 new tests for the three modules),
`npm run typecheck` (clean) and `npm run build` (succeeds; one chunk-size
warning for the main JS bundle). API routes were also smoke-tested against a
mock Tally server and a generated bill photo (OCR read the bill; a misread
GSTIN was rejected with a warning instead of being accepted).

### Added

- **TallyPrime direct push** (`server/tallyPush.ts`): Push masters, vouchers
  or both straight into a running TallyPrime over its HTTP XML interface
  (default `http://localhost:9000`, localhost/private-LAN hosts only) —
  no XML file download/import round-trip. API: `POST /api/tally/test`
  (connection + open Tally companies) and `POST /api/tally/push`
  (`masters|vouchers|combined`, optional voucher date range, company-scoped
  data, sent counts + Tally created/altered/error counts and line errors).
  Honest states: `tally_off` (Tally band / unreachable), `http_error`,
  `tally_error`, `invalid_url`, `nothing_to_push`. UI: Accountant Tools →
  Tally tab (URL remembered in localStorage, Test Connection, Tally company
  dropdown, Push Masters/Vouchers/Both, counts + errors, clear Hindi/English
  guidance when Tally is off). XML export/import is unchanged and shares the
  same data loader.
- **Bill photo OCR** (`server/billOcr.ts`, `tesseract.js` dependency): Photo
  bills now read on every platform — Windows built-in OCR first on Windows,
  tesseract.js elsewhere/as fallback (first use downloads English OCR data
  once, then cached offline; `VYPARCRAFT_OCR_ENGINE=off` disables,
  `VYPARCRAFT_OCR_LANG_PATH` for a local language-data folder). API:
  `POST /api/bill-ocr` (company-checked, 10 MB limit) returns editable review
  fields (party, GSTIN, invoice no/date, taxable, CGST/SGST/IGST/cess, GST
  rate, grand total, items, warnings, confidence); unreadable fields stay
  null — no invented invoice numbers, dates or rates. States: `ok` /
  `unreadable` / `needs_ocr`. `GET /api/bill-import/ocr-status` now reports
  the real cross-platform capability. UI: Accountant Tools → Bill Import →
  Bill Photo OCR (preview, editable review fields, warnings, raw text).
  Nothing is posted to books from the OCR screen.
- **WhatsApp document collection** (`server/docCollection.ts` +
  `doc_collection_items` table): Per-client (company = client) document
  checklist per period — pending / received (with received date) /
  not-applicable — with a due date (defaults to the period's GSTR-3B/CMP-08
  due date) and WhatsApp number (company record phone, overridable per
  checklist). API: `GET`/`POST /api/doc-collection`,
  `POST /api/doc-collection/status`, and
  `GET /api/doc-collection/reminders/today` (reminders due today on the
  7/3/1/0-day schedule plus overdue, and a per-client summary). Statuses stay
  in sync with the Phase 4 checklist/dashboard both ways. UI: Accountant
  Tools → Client Work (status toggles, number/due-date settings, today's
  reminders, WhatsApp button for every client with a ready Hinglish
  message). One-click manual only: the `wa.me` link opens WhatsApp with the
  message ready and a human presses Send — auto-send would need the
  official WhatsApp Business Platform / Cloud API (Meta Business account,
  registered number, approved templates, per-message pricing), which is
  not connected; the UI says so plainly.
- **Docs**: README feature/limitation/test sections updated for the above
  (177 tests); this changelog entry.

### Known limitations (this batch)

- Tally push needs TallyPrime open with its HTTP server enabled and the
  target company open, reachable from the VyparCraft server machine; a
  partial/error push should be checked in Tally before re-pushing.
- Photo OCR quality depends on the photo; handwritten bills read poorly.
  Review every field — the OCR screen never posts to books by itself.
- WhatsApp reminders are never auto-sent (see above).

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
