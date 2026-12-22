// Bill photo OCR — image buffer -> OCR text -> structured bill fields.
//
// Engine order (existing Windows path is NOT disturbed):
//   1. On Windows, the existing Windows.Media.Ocr path in ocrEngine.ts runs
//      first, exactly as before. Only if it returns no text do we fall through.
//   2. Everywhere (and as Windows fallback), tesseract.js is loaded with a
//      dynamic import. It is a normal dependency, but the dynamic import keeps
//      the server bootable even if the package is missing/broken on a machine:
//      then the result is an honest { status: 'needs_ocr' }, never fake data.
//
// Honesty rules:
//   - parseBillText() is pure and returns null for anything not actually
//     present in the text. The older parsePurchaseBillText() invents defaults
//     (invoice no "OCR-xxxx", today's date, 18% GST, a synthetic item) — those
//     defaults are stripped here, never passed off as read from the bill.
//   - Field extraction reuses parsePurchaseBillText() for line items and as a
//     cross-check, with presence checks on top for header/tax/total fields.
//   - Nothing here posts to books; caller must show a review screen first.
//
// tesseract.js language data: first use downloads eng.traineddata.gz from the
// jsDelivr CDN and caches it (default ~/.vyparcraft/ocr-cache, override with
// VYPARCRAFT_OCR_CACHE_DIR). For a fully offline install, point
// VYPARCRAFT_OCR_LANG_PATH at a local folder containing eng.traineddata.gz.
// Set VYPARCRAFT_OCR_ENGINE=off to disable photo OCR entirely.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isValidGstin, round2 } from './gstEngine.ts';
import { extractTextFromImageBuffer, parsePurchaseBillText, type OcrParsedLine } from './ocrEngine.ts';
import { classifyDocumentText } from './billImport.ts';

// ---------------------------------------------------------------------------
// Pure text -> fields extraction
// ---------------------------------------------------------------------------

export interface BillTextFields {
  party_name: string | null;
  party_gstin: string | null;
  invoice_no: string | null;
  invoice_date: string | null; // YYYY-MM-DD
  taxable_value: number | null;
  cgst: number | null;
  sgst: number | null;
  igst: number | null;
  cess: number | null;
  /** Sum of tax heads, only when the split is complete (IGST, or CGST+SGST). */
  total_tax: number | null;
  /** Stated GST rate % (e.g. "IGST @ 18%", or CGST 9% + SGST 9%). Null if not stated. */
  gst_rate: number | null;
  grand_total: number | null;
  items: OcrParsedLine[];
  /** Plain-English notes for the review screen (missing/doubtful fields). */
  warnings: string[];
  /** Heuristic 0-100 from how many key fields were found. Not OCR confidence. */
  confidence: number;
}

/** Parse an Indian-format amount: "1,23,456.78", "Rs. 14,800/-", "₹1,00,000". Null if unreadable. */
export function parseIndianAmount(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const cleaned = String(raw)
    .replace(/₹/g, ' ')
    .replace(/\b(?:INR|RS\.?)\b/gi, ' ')
    .replace(/\/-\s*$/, '')
    .trim();
  const negative = /^\(.*\)$/.test(cleaned);
  const m = cleaned.replace(/[()]/g, '').match(/-?\d[\d,]*(?:\.\d{1,2})?/);
  if (!m) return null;
  const value = Number(m[0].replace(/,/g, ''));
  if (!Number.isFinite(value)) return null;
  return round2(negative ? -Math.abs(value) : value);
}

const AMOUNT_SRC = String.raw`(?:₹|INR|RS\.?)?\s*\(?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*\)?\s*(?:/-)?`;

/** Last amount stated after any of the labels on the same line, or null. */
function labelledAmount(text: string, labels: string[]): number | null {
  let found: number | null = null;
  for (const label of labels) {
    const re = new RegExp(String.raw`(?:^|\n)[^\n]*?\b(?:${label})(?![A-Za-z])[^\n0-9₹]{0,25}?${AMOUNT_SRC}`, 'gi');
    for (const m of text.matchAll(re)) {
      const value = parseIndianAmount(m[1]);
      if (value !== null) found = value;
    }
    if (found !== null) return found; // earlier labels are more specific
  }
  return found;
}

const GST_STATE_CODES = new Set([
  ...Array.from({ length: 38 }, (_v, i) => String(i + 1).padStart(2, '0')),
  '97', // Other Territory
]);

function extractGstin(text: string, warnings: string[]): string | null {
  // Allow OCR spacing: "29 AABCN 5544K 1Z7"
  const candidates = [...text.matchAll(/\b[0-9]{2}\s?[A-Z]{5}\s?[0-9]{4}\s?[A-Z]\s?[1-9A-Z]\s?Z\s?[0-9A-Z]\b/gi)]
    .map((m) => m[0].replace(/\s+/g, '').toUpperCase());
  for (const candidate of candidates) {
    if (isValidGstin(candidate) && GST_STATE_CODES.has(candidate.slice(0, 2))) return candidate;
  }
  if (candidates.length > 0) {
    warnings.push(`GSTIN "${candidates[0]}" looks wrong (check the 15 characters) — not accepted`);
    return null;
  }
  const labelled = text.match(/GSTIN\s*[:\-]?\s*([A-Z0-9]{8,20})/i)?.[1]?.toUpperCase();
  if (labelled) warnings.push(`GSTIN "${labelled}" could not be read properly — please type it from the bill`);
  return null;
}

function extractInvoiceNo(text: string): string | null {
  const patterns = [
    /\b(?:tax\s+)?(?:invoice|bill|inv\.?|voucher)\s*(?:no\.?|number|#)\s*[:\-]?\s*([A-Z0-9][A-Z0-9\-\/]*)/i,
    /\b(?:invoice|bill)\s*[:\-]\s*([A-Z0-9][A-Z0-9\-\/]*)/i,
  ];
  for (const re of patterns) {
    const raw = text.match(re)?.[1]?.replace(/[\-\/]+$/, '');
    if (!raw) continue;
    if (/^(date|total|amount|value|copy|original)$/i.test(raw)) continue;
    if (/^\d{2}[\/\-]\d{2}[\/\-]\d{2,4}$/.test(raw)) continue; // a date, not a number
    return raw;
  }
  return null;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function toIsoDate(year: number, month: number, day: number): string | null {
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return d.toISOString().slice(0, 10);
}

function datesInLine(line: string): Array<string | null> {
  const out: Array<string | null> = [];
  for (const m of line.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) out.push(toIsoDate(+m[1], +m[2], +m[3]));
  for (const m of line.matchAll(/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4}|\d{2})\b/g)) {
    const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    out.push(toIsoDate(year, +m[2], +m[1])); // Indian bills are DD/MM/YYYY
  }
  for (const m of line.matchAll(/\b(\d{1,2})[\s\-]([A-Za-z]{3,9})[\s\-](\d{4})\b/g)) {
    const month = MONTHS[m[2].slice(0, 3).toLowerCase()];
    out.push(month ? toIsoDate(+m[3], month, +m[1]) : null);
  }
  for (const m of line.matchAll(/\b([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})\b/g)) {
    const month = MONTHS[m[1].slice(0, 3).toLowerCase()];
    out.push(month ? toIsoDate(+m[3], month, +m[2]) : null);
  }
  return out;
}

function extractInvoiceDate(text: string, warnings: string[]): string | null {
  const lines = text.split(/\r?\n/);
  const labelled = lines.filter((l) => /\b(?:invoice|bill)?\s*date\b/i.test(l) && !/due\s*date/i.test(l));
  const rest = lines.filter((l) => !labelled.includes(l) && !/due\s*date|valid\s*(till|upto)/i.test(l));
  let sawInvalid = false;
  for (const line of [...labelled, ...rest]) {
    for (const candidate of datesInLine(line)) {
      if (candidate) return candidate;
      sawInvalid = true;
    }
  }
  if (sawInvalid) warnings.push('Invoice date on the bill is not a real calendar date — please check it');
  return null;
}

function plausiblePartyName(line: string): string | null {
  const clean = line.replace(/\s+/g, ' ').trim().replace(/[:\-]+$/, '').trim();
  if (clean.length < 3 || clean.length > 80) return null;
  if (!/[A-Za-z]{3}/.test(clean)) return null;
  if (/@|www\.|https?:/i.test(clean)) return null;
  if (/^(tax\s*invoice|invoice|bill|gstin|date|total|sub\s*total|cgst|sgst|igst|qty|hsn|original|duplicate|triplicate|e-?invoice|credit\s*note|debit\s*note|delivery\s*challan)\b/i.test(clean)) return null;
  if (/\b(?:invoice|bill)\s*(?:no|number|#|date)\b/i.test(clean)) return null;
  if (/^(?:phone|mobile|tel|email|address|state\s*code|place\s*of\s*supply|bill\s*to|ship\s*to|buyer|consignee)\b/i.test(clean)) return null;
  const digits = (clean.match(/\d/g) || []).length;
  if (digits > clean.length / 3) return null; // address / phone / GSTIN line
  return clean;
}

function extractPartyName(text: string): string | null {
  const labelled = text.match(/(?:^|\n)\s*(?:supplier|seller|vendor|from)\s*(?:name)?\s*[:\-]\s*(.+)/i)?.[1];
  if (labelled) {
    const name = plausiblePartyName(labelled);
    if (name) return name;
  }
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines.slice(0, 6)) {
    const name = plausiblePartyName(line);
    if (name) return name;
  }
  return null;
}

function extractGstRate(text: string, warnings: string[]): number | null {
  const rateAfter = (label: string): number | null => {
    const m = text.match(new RegExp(String.raw`\b${label}\b[^\n%]{0,20}?@?\s*(\d+(?:\.\d+)?)\s*%`, 'i'));
    return m ? Number(m[1]) : null;
  };
  let rate = rateAfter('IGST') ?? rateAfter('GST');
  if (rate === null) {
    const cgst = rateAfter('CGST');
    const sgst = rateAfter('SGST') ?? rateAfter('UTGST');
    if (cgst !== null && sgst !== null) rate = round2(cgst + sgst);
    else if (cgst !== null) rate = round2(cgst * 2); // CGST is half of the GST rate
  }
  if (rate === null) return null;
  if (!Number.isFinite(rate) || rate < 0 || rate > 40) {
    warnings.push(`GST rate "${rate}%" on the bill looks wrong — not accepted`);
    return null;
  }
  return rate;
}

/**
 * Pure bill-text extraction. Reuses parsePurchaseBillText() for line items,
 * but every header/tax/total field is null unless actually stated in the
 * text — no invented invoice numbers, dates, rates or items.
 */
export function parseBillText(rawText: string): BillTextFields {
  const text = String(rawText || '').replace(/\u00a0/g, ' ').trim();
  const warnings: string[] = [];
  const empty: BillTextFields = {
    party_name: null, party_gstin: null, invoice_no: null, invoice_date: null,
    taxable_value: null, cgst: null, sgst: null, igst: null, cess: null,
    total_tax: null, gst_rate: null, grand_total: null, items: [],
    warnings, confidence: 0,
  };
  if (!text) {
    warnings.push('No text could be read from the bill');
    return empty;
  }

  const base = parsePurchaseBillText(text, 'bill-text');
  const items = base.items.filter((it) => it.item_name !== 'OCR Imported Purchase Item');

  const party_gstin = extractGstin(text, warnings);
  const party_name = extractPartyName(text);
  const invoice_no = extractInvoiceNo(text);
  const invoice_date = extractInvoiceDate(text, warnings);

  const taxable_value = labelledAmount(text, [
    String.raw`taxable\s*(?:value|amount)`,
    String.raw`sub\s*total`,
    String.raw`amount\s*before\s*tax`,
    String.raw`basic\s*(?:value|amount)`,
  ]);
  const cgst = labelledAmount(text, [String.raw`cgst(?:\s*@?\s*\d+(?:\.\d+)?\s*%)?`]);
  const sgst = labelledAmount(text, [String.raw`(?:sgst|utgst)(?:\s*@?\s*\d+(?:\.\d+)?\s*%)?`]);
  const igst = labelledAmount(text, [String.raw`igst(?:\s*@?\s*\d+(?:\.\d+)?\s*%)?`]);
  const cess = labelledAmount(text, [String.raw`cess(?:\s*@?\s*\d+(?:\.\d+)?\s*%)?`]);
  const gst_rate = extractGstRate(text, warnings);

  let grand_total = labelledAmount(text, [
    String.raw`grand\s*total`,
    String.raw`net\s*(?:payable|total|amount)`,
    String.raw`(?:amount|total)\s*payable`,
    String.raw`invoice\s*(?:value|total|amount)`,
    String.raw`total\s*amount`,
    String.raw`rounded\s*total`,
  ]);
  if (grand_total === null) {
    // Plain "Total:" only — never the sub-total / taxable / tax lines.
    for (const line of text.split(/\r?\n/)) {
      if (/\b(?:sub\s*total|taxable|cgst|sgst|utgst|igst|cess|total\s*tax|tax\s*total|total\s*(?:qty|quantity|items?|weight))\b/i.test(line)) continue;
      const m = line.match(new RegExp(String.raw`\btotal\b[^\n0-9₹]{0,25}?${AMOUNT_SRC}`, 'i'));
      const value = m ? parseIndianAmount(m[1]) : null;
      if (value !== null) grand_total = value;
    }
  }

  let total_tax: number | null = null;
  if (igst !== null) total_tax = round2(igst + (cess ?? 0));
  else if (cgst !== null && sgst !== null) total_tax = round2(cgst + sgst + (cess ?? 0));

  if (!party_gstin && !warnings.some((w) => w.startsWith('GSTIN'))) warnings.push('Party GSTIN could not be read');
  if (!party_name) warnings.push('Party name could not be read');
  if (!invoice_no) warnings.push('Invoice number could not be read');
  if (!invoice_date && !warnings.some((w) => w.startsWith('Invoice date'))) warnings.push('Invoice date could not be read');
  if (grand_total === null) warnings.push('Bill total could not be read');
  if (taxable_value !== null && total_tax !== null && grand_total !== null) {
    const expected = round2(taxable_value + total_tax);
    if (Math.abs(expected - grand_total) > 2) {
      warnings.push(`Taxable + tax is ₹${expected} but bill total reads ₹${grand_total} — please check (discount/round-off?)`);
    }
  }

  let confidence = 0;
  if (party_gstin) confidence += 20;
  if (invoice_no) confidence += 15;
  if (invoice_date) confidence += 10;
  if (grand_total !== null) confidence += 20;
  if (party_name) confidence += 10;
  if (total_tax !== null) confidence += 15;
  if (items.length > 0) confidence += 10;

  return {
    party_name, party_gstin, invoice_no, invoice_date,
    taxable_value, cgst, sgst, igst, cess, total_tax, gst_rate, grand_total,
    items, warnings, confidence,
  };
}

// ---------------------------------------------------------------------------
// OCR engines
// ---------------------------------------------------------------------------

export interface BillOcrEngine {
  name: string;
  recognize(image: Buffer): Promise<string | { text: string; confidence?: number | null }>;
}

export type BillOcrResult =
  | { status: 'ok'; engine: string; raw_text: string; ocr_confidence: number | null; fields: BillTextFields }
  | { status: 'unreadable'; engine: string; raw_text: string; ocr_confidence: number | null; fields: BillTextFields; message: string }
  | { status: 'needs_ocr'; engine: 'none'; raw_text: ''; ocr_confidence: null; fields: null; message: string };

export interface OcrBillOptions {
  /** Inject an engine (tests / custom OCR). Pass null to force "unavailable". Omit for the default chain. */
  engine?: BillOcrEngine | null;
  platform?: string;
  timeoutMs?: number;
  /** tesseract.js language-data folder (local path or URL). Default: CDN download + cache. */
  langPath?: string;
  /** Where downloaded language data is cached. Default ~/.vyparcraft/ocr-cache. */
  cacheDir?: string;
  languages?: string; // default 'eng'
}

function needsOcr(message: string): BillOcrResult {
  return { status: 'needs_ocr', engine: 'none', raw_text: '', ocr_confidence: null, fields: null, message };
}

function imageExt(buf: Buffer): string | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return '.png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return '.webp';
  if (buf.length >= 2 && buf.toString('ascii', 0, 2) === 'BM') return '.bmp';
  if (buf.length >= 6 && /^GIF8[79]a/.test(buf.toString('ascii', 0, 6))) return '.gif';
  if (buf.length >= 4 && (buf.toString('ascii', 0, 4) === 'II*\0' || buf.toString('ascii', 0, 4) === 'MM\0*')) return '.tiff';
  return null;
}

interface TesseractWorkerLike {
  recognize(image: Buffer): Promise<{ data: { text: string; confidence?: number } }>;
  terminate(): Promise<unknown>;
}

// Shared worker state. A worker is only terminated once no job is using it:
// terminating tesseract.js mid-recognize crashes the process, so timeouts
// mark the worker dead and termination waits for in-flight jobs to settle.
interface WorkerState {
  key: string;
  promise: Promise<TesseractWorkerLike>;
  refs: number;
  dead: boolean;
}

let sharedState: WorkerState | null = null;
let recognizeQueue: Promise<unknown> = Promise.resolve();

async function loadTesseractWorker(opts: OcrBillOptions): Promise<TesseractWorkerLike> {
  // Dynamic import: a missing/broken tesseract.js must not stop the server.
  const mod = (await import('tesseract.js')) as unknown as {
    createWorker?: unknown;
    default?: { createWorker?: unknown };
  };
  const createWorker = (mod.createWorker ?? mod.default?.createWorker) as
    | ((langs: string, oem: undefined, options: Record<string, unknown>) => Promise<TesseractWorkerLike>)
    | undefined;
  if (typeof createWorker !== 'function') throw new Error('tesseract.js loaded but createWorker is missing');

  const cacheDir = opts.cacheDir || process.env.VYPARCRAFT_OCR_CACHE_DIR || path.join(os.homedir(), '.vyparcraft', 'ocr-cache');
  const langPath = opts.langPath || process.env.VYPARCRAFT_OCR_LANG_PATH || undefined;
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
  } catch {
    // Cache dir is best-effort; tesseract will surface a real error if needed.
  }
  return createWorker(opts.languages || 'eng', undefined, {
    cachePath: cacheDir,
    ...(langPath ? { langPath } : {}),
  });
}

function retireWorker(state: WorkerState): void {
  state.dead = true;
  if (sharedState === state) sharedState = null;
  if (state.refs === 0) state.promise.then((w) => w.terminate()).catch(() => {});
}

function releaseWorker(state: WorkerState): void {
  state.refs -= 1;
  if (state.dead && state.refs === 0) state.promise.then((w) => w.terminate()).catch(() => {});
}

async function tesseractRecognize(
  buf: Buffer,
  opts: OcrBillOptions,
  timeoutMs: number,
): Promise<{ text: string; confidence: number | null }> {
  const key = `${opts.languages || 'eng'}|${opts.langPath || ''}|${opts.cacheDir || ''}`;
  if (!sharedState || sharedState.key !== key || sharedState.dead) {
    if (sharedState) retireWorker(sharedState);
    const state: WorkerState = {
      key,
      refs: 0,
      dead: false,
      promise: loadTesseractWorker(opts).catch((err) => {
        if (sharedState === state) sharedState = null; // allow retry (e.g. network back)
        throw err;
      }),
    };
    sharedState = state;
  }
  const state = sharedState;
  state.refs += 1;
  let released = false;
  const release = () => {
    if (!released) {
      released = true;
      releaseWorker(state);
    }
  };
  try {
    const work = (async () => {
      const worker = await state.promise;
      // Serialize jobs on the shared worker; bill photos are one-at-a-time anyway.
      const job = recognizeQueue.then(() => worker.recognize(buf));
      recognizeQueue = job.catch(() => {});
      return job;
    })();
    // Release only when the underlying work settles, even if the caller
    // times out first — the worker must not be terminated mid-job.
    work.then(release, release);
    const result = await withTimeout(work, timeoutMs, 'OCR');
    const confidence = typeof result.data.confidence === 'number' ? round2(result.data.confidence) : null;
    return { text: String(result.data.text || ''), confidence };
  } catch (err) {
    if (err instanceof Error && /timed out/.test(err.message)) retireWorker(state);
    throw err;
  }
}

/**
 * Stop the shared tesseract worker (server shutdown / tests). Safe to call
 * anytime; if a job is in flight, termination waits for it to settle.
 */
export async function terminateBillOcrWorker(): Promise<void> {
  if (sharedState) retireWorker(sharedState);
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)}s` : `${timeoutMs}ms`}`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * OCR one bill photo. Never invents data: when no engine can run the result
 * is { status: 'needs_ocr' }; when OCR ran but the photo is unreadable the
 * result is { status: 'unreadable' } with whatever (possibly null) fields
 * could honestly be read.
 */
export async function ocrBillImage(buf: Buffer, opts: OcrBillOptions = {}): Promise<BillOcrResult> {
  if (!buf || buf.length === 0) return needsOcr('No image was received. Upload a clear photo/scan of the bill.');
  const ext = imageExt(buf);
  if (!ext) return needsOcr('This file does not look like a photo/scan image (PNG/JPG/WebP/BMP/GIF/TIFF). For a PDF bill, use the PDF import instead.');
  if (opts.engine === null) return needsOcr('Photo OCR is not available on this computer. Use a text PDF, Excel/CSV register, or e-invoice QR text instead.');
  if (opts.engine === undefined && /^(off|none|0)$/i.test(process.env.VYPARCRAFT_OCR_ENGINE || '')) {
    return needsOcr('Photo OCR is switched off (VYPARCRAFT_OCR_ENGINE=off).');
  }

  // Generous default: first use also downloads the ~5 MB language data.
  const timeoutMs = opts.timeoutMs ?? 180_000;
  const platform = opts.platform ?? process.platform;
  let engineName = '';
  let rawText = '';
  let ocrConfidence: number | null = null;
  const failures: string[] = [];
  let engineRan = false;

  try {
    if (opts.engine) {
      engineName = opts.engine.name;
      const out = await withTimeout(opts.engine.recognize(buf), timeoutMs, 'OCR');
      engineRan = true;
      if (typeof out === 'string') rawText = out;
      else {
        rawText = out.text;
        ocrConfidence = out.confidence ?? null;
      }
    } else {
      // 1) Existing Windows OCR first on Windows — unchanged behaviour.
      if (platform === 'win32') {
        try {
          const win = await withTimeout(extractTextFromImageBuffer(buf, ext), timeoutMs, 'Windows OCR');
          if (win.text.trim()) {
            engineName = win.engine;
            rawText = win.text;
            engineRan = true;
          }
        } catch (err) {
          failures.push(`Windows OCR: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      // 2) tesseract.js (all platforms; Windows fallback).
      if (!rawText.trim()) {
        try {
          const tess = await tesseractRecognize(buf, opts, timeoutMs);
          engineName = 'tesseract.js';
          engineRan = true;
          rawText = tess.text;
          ocrConfidence = tess.confidence;
        } catch (err) {
          failures.push(`tesseract.js: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  } catch (err) {
    failures.push(`${engineName || 'OCR'}: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!engineRan) {
    return needsOcr(
      'Photo OCR could not run on this computer' +
        (failures.length ? ` (${failures.join('; ')})` : '') +
        '. First use needs internet once to download the English OCR data, unless it is already cached. ' +
        'Text PDF bills, Excel/CSV registers and e-invoice QR text work without OCR.',
    );
  }

  const fields = parseBillText(rawText);
  const hasKeyField = Boolean(fields.party_gstin || fields.invoice_no || fields.grand_total !== null);
  if (classifyDocumentText(rawText) === 'needs_ocr' || !hasKeyField) {
    return {
      status: 'unreadable',
      engine: engineName,
      raw_text: rawText,
      ocr_confidence: ocrConfidence,
      fields,
      message: 'The photo could not be read clearly enough to trust. Retake it straight, well-lit and full-frame, or enter the bill manually. Nothing was filled in by guessing.',
    };
  }
  return { status: 'ok', engine: engineName, raw_text: rawText, ocr_confidence: ocrConfidence, fields };
}

export interface BillOcrCapability {
  photo_ocr_available: boolean;
  engine: string;
  message: string;
}

/**
 * Can photo OCR run here? Note: billImport.ocrCapability() still reports the
 * old Windows-only state — wiring the UI to this check is a separate step.
 * "Available" means an engine loads; tesseract still needs its language data
 * cached or one internet download on first use.
 */
export async function billOcrCapability(platform: string = process.platform): Promise<BillOcrCapability> {
  if (/^(off|none|0)$/i.test(process.env.VYPARCRAFT_OCR_ENGINE || '')) {
    return { photo_ocr_available: false, engine: 'none', message: 'Photo OCR is switched off (VYPARCRAFT_OCR_ENGINE=off).' };
  }
  if (platform === 'win32') {
    return {
      photo_ocr_available: true,
      engine: 'windows-media-ocr',
      message: 'Photo OCR uses the built-in Windows OCR, with tesseract.js as fallback. Always review the extracted bill before posting.',
    };
  }
  try {
    const mod = (await import('tesseract.js')) as unknown as { createWorker?: unknown; default?: { createWorker?: unknown } };
    if (typeof (mod.createWorker ?? mod.default?.createWorker) !== 'function') throw new Error('createWorker missing');
    return {
      photo_ocr_available: true,
      engine: 'tesseract.js',
      message: 'Photo OCR uses tesseract.js on this computer. First use downloads the English OCR data once (then it works offline from cache). Always review the extracted bill before posting.',
    };
  } catch (err) {
    return {
      photo_ocr_available: false,
      engine: 'none',
      message: `Photo OCR is not available on this computer (tesseract.js could not load: ${err instanceof Error ? err.message : String(err)}). Text PDF bills, Excel/CSV registers and e-invoice QR text work without OCR.`,
    };
  }
}
