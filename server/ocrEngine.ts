import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const execFileAsync = promisify(execFile);

export interface OcrParsedLine {
  item_name: string;
  hsn_sac: string;
  qty: number;
  rate: number;
  gst_rate: number;
  amount: number;
}

export interface OcrParsedBill {
  raw_text: string;
  engine: string;
  supplier_gstin: string;
  supplier_name: string;
  invoice_no: string;
  invoice_date: string;
  subtotal: number;
  cgst: number;
  sgst: number;
  igst: number;
  gst_rate: number;
  grand_total: number;
  confidence: number;
  items: OcrParsedLine[];
  warnings: string[];
}

function decodePdfLiteralString(raw: string): string {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\')
    .replace(/\\([0-7]{1,3})/g, (_m, oct) => String.fromCharCode(parseInt(oct, 8)));
}

function extractOperatorsText(streamText: string): string {
  const chunks: string[] = [];
  const tjMatches = streamText.matchAll(/\(((?:\\.|[^\\()])*)\)\s*Tj/g);
  for (const m of tjMatches) {
    chunks.push(decodePdfLiteralString(m[1]));
  }
  const tjArrMatches = streamText.matchAll(/\[([\s\S]*?)\]\s*TJ/g);
  for (const m of tjArrMatches) {
    const inner = [...m[1].matchAll(/\(((?:\\.|[^\\()])*)\)/g)]
      .map((s) => decodePdfLiteralString(s[1]))
      .join('');
    if (inner.trim()) chunks.push(inner);
  }
  return chunks.join('\n');
}

/** Extract readable text from uncompressed and FlateDecode PDF streams using Node zlib. */
export function extractTextFromPdfBuffer(buf: Buffer): string {
  const latin = buf.toString('latin1');
  const extracted: string[] = [];

  let cursor = 0;
  while (cursor < latin.length) {
    const streamIdx = latin.indexOf('stream', cursor);
    if (streamIdx === -1) break;
    let start = streamIdx + 6;
    if (latin[start] === '\r' && latin[start + 1] === '\n') start += 2;
    else if (latin[start] === '\n' || latin[start] === '\r') start += 1;

    const endIdx = latin.indexOf('endstream', start);
    if (endIdx === -1) break;

    const dictWindow = latin.slice(Math.max(0, streamIdx - 300), streamIdx);
    const rawSlice = buf.subarray(start, endIdx);
    let content = '';
    if (/FlateDecode/i.test(dictWindow)) {
      try {
        content = zlib.inflateSync(rawSlice).toString('latin1');
      } catch {
        content = '';
      }
    } else {
      content = rawSlice.toString('latin1');
    }
    const text = extractOperatorsText(content);
    if (text.trim()) extracted.push(text);
    cursor = endIdx + 9;
  }

  if (extracted.length > 0) return extracted.join('\n');
  // Fallback: extract printable ASCII lines if PDF uses plain text objects
  return latin
    .replace(/[^\x20-\x7E\r\n]/g, ' ')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 4 && /[A-Za-z0-9]/.test(l))
    .join('\n');
}

/** Attempt offline Windows.Media.Ocr extraction on an image buffer; gracefully falls back if unavailable. */
export async function extractTextFromImageBuffer(
  buf: Buffer,
  ext = '.png',
): Promise<{ text: string; engine: string }> {
  if (process.platform !== 'win32') {
    return { text: '', engine: 'preview-only' };
  }
  const safeExt = /\.(png|jpe?g|webp|bmp)$/i.test(ext) ? ext : '.png';
  const tmpFile = path.join(os.tmpdir(), `vyparcraft-ocr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}${safeExt}`);
  try {
    await fs.writeFile(tmpFile, buf);
    const psScript = [
      'Add-Type -AssemblyName System.Runtime.WindowsRuntime',
      '$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]',
      '$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics,ContentType=WindowsRuntime]',
      '$null = [Windows.Media.Ocr.OcrEngine,Windows.Media.Ocr,ContentType=WindowsRuntime]',
      '$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq "AsTask" -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq "IAsyncOperation`1" })[0]',
      'function Await($op, $type) { $m = $asTaskGeneric.MakeGenericMethod($type); $t = $m.Invoke($null, @($op)); $t.Wait(); return $t.Result }',
      `$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync('${tmpFile.replace(/'/g, "''")}')) ([Windows.Storage.StorageFile])`,
      '$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])',
      '$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])',
      '$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])',
      '$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()',
      'if ($null -eq $engine) { Write-Output ""; exit 0 }',
      '$res = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])',
      'Write-Output $res.Text',
    ].join('; ');

    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      { timeout: 8000, windowsHide: true },
    );
    const clean = stdout.trim();
    return { text: clean, engine: clean ? 'windows-media-ocr' : 'preview-only' };
  } catch {
    return { text: '', engine: 'preview-only' };
  } finally {
    await fs.unlink(tmpFile).catch(() => {});
  }
}

function normalizeDate(raw: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const m = raw.match(/^(\d{2})[\/\-](\d{2})[\/\-](\d{4})$/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  return new Date().toISOString().slice(0, 10);
}

function parseNumber(val: string | undefined): number {
  if (!val) return 0;
  const n = Number(val.replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
}

/** Parse Indian GST purchase bill text into structured header, taxes, and line items. */
export function parsePurchaseBillText(rawText: string, engine = 'text-parser'): OcrParsedBill {
  const text = String(rawText || '').trim();
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  const gstinMatch = text.match(/[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]/i);
  const invMatch = text.match(/\b(?:INVOICE\s*(?:NO|#|NUMBER)?|BILL\s*(?:NO|#)?|INV\s*(?:NO|#)?)\s*[:\-]\s*([A-Z0-9\-\/]+)/i);
  const dateMatch = text.match(/(\d{4}-\d{2}-\d{2}|\d{2}[\/\-]\d{2}[\/\-]\d{4})/);

  const supplierLine = lines.find(
    (l) => !/^(tax\s*invoice|invoice|gstin|date|bill|total|cgst|sgst|igst|qty|hsn)/i.test(l) && l.length >= 3,
  );
  const supplierFromLabel = text.match(/(?:SUPPLIER|FROM|VENDOR|SELLER)\s*[:\-]\s*(.+)/i)?.[1]?.trim();

  const amtMatches = [...text.matchAll(/(?:GRAND\s*TOTAL|NET\s*TOTAL|TOTAL\s*AMOUNT|TOTAL)\s*[:\-]?\s*(?:₹|INR|RS\.?)?\s*([0-9,]+(?:\.\d{1,2})?)/gi)];
  const grandTotal = amtMatches.length ? parseNumber(amtMatches[amtMatches.length - 1][1]) : 0;

  const subtotalMatch = text.match(/(?:SUB\s*TOTAL|TAXABLE(?:\s*VALUE)?)\s*[:\-]?\s*(?:₹|INR|RS\.?)?\s*([0-9,]+(?:\.\d{1,2})?)/i);
  const cgstMatch = text.match(/CGST(?:\s*@\s*\d+(?:\.\d+)?%?)?\s*[:\-]?\s*(?:₹|INR|RS\.?)?\s*([0-9,]+(?:\.\d{1,2})?)/i);
  const sgstMatch = text.match(/SGST(?:\s*@\s*\d+(?:\.\d+)?%?)?\s*[:\-]?\s*(?:₹|INR|RS\.?)?\s*([0-9,]+(?:\.\d{1,2})?)/i);
  const igstMatch = text.match(/IGST(?:\s*@\s*\d+(?:\.\d+)?%?)?\s*[:\-]?\s*(?:₹|INR|RS\.?)?\s*([0-9,]+(?:\.\d{1,2})?)/i);

  const cgst = parseNumber(cgstMatch?.[1]);
  const sgst = parseNumber(sgstMatch?.[1]);
  const igst = parseNumber(igstMatch?.[1]);

  // Extract structured item lines: e.g. "1. Thermal Printer | 8443 | 2 | 4800 | 18% | 11328" or "Barcode Scanner HSN 8471 Qty 3 Rate 2200 GST 18% 7788"
  const parsedItems: OcrParsedLine[] = [];
  for (const line of lines) {
    if (/^(tax\s*invoice|invoice|gstin|date|sub\s*total|grand\s*total|cgst|sgst|igst|total)/i.test(line)) continue;
    const pipeMatch = line.match(
      /^(?:\d+[\.\)]\s*)?([A-Za-z][A-Za-z0-9\s\-\/\(\)]{2,45}?)\s*[\|,]\s*(\d{4,8})\s*[\|,]\s*(\d+(?:\.\d+)?)\s*[\|,]\s*([0-9,]+(?:\.\d+)?)\s*[\|,]\s*(\d{1,2})%?(?:\s*[\|,]\s*([0-9,]+(?:\.\d+)?))?/,
    );
    if (pipeMatch) {
      const qty = Number(pipeMatch[3]);
      const rate = parseNumber(pipeMatch[4]);
      const gstRate = Number(pipeMatch[5]);
      const amt = pipeMatch[6] ? parseNumber(pipeMatch[6]) : Math.round(qty * rate * (1 + gstRate / 100) * 100) / 100;
      parsedItems.push({
        item_name: pipeMatch[1].trim(),
        hsn_sac: pipeMatch[2],
        qty,
        rate,
        gst_rate: gstRate,
        amount: amt,
      });
      continue;
    }

    const inlineMatch = line.match(
      /^(?:\d+[\.\)]\s*)?([A-Za-z][A-Za-z0-9\s\-]{2,40}?)\s+(?:HSN\s*)?(\d{4,8})\s+(?:Qty\s*)?(\d+(?:\.\d+)?)\s+(?:x|@|Rate\s*)?([0-9,]+(?:\.\d+)?)(?:\s+(\d{1,2})%)?/i,
    );
    if (inlineMatch) {
      const qty = Number(inlineMatch[3]);
      const rate = parseNumber(inlineMatch[4]);
      const gstRate = inlineMatch[5] ? Number(inlineMatch[5]) : 18;
      parsedItems.push({
        item_name: inlineMatch[1].trim(),
        hsn_sac: inlineMatch[2],
        qty,
        rate,
        gst_rate: gstRate,
        amount: Math.round(qty * rate * (1 + gstRate / 100) * 100) / 100,
      });
    }
  }

  let subtotal = parseNumber(subtotalMatch?.[1]);
  if (!subtotal && parsedItems.length > 0) {
    subtotal = Math.round(parsedItems.reduce((s, it) => s + it.qty * it.rate, 0) * 100) / 100;
  }
  const totalTax = cgst + sgst + igst;
  const resolvedTotal = grandTotal || (subtotal ? Math.round((subtotal + totalTax) * 100) / 100 : 0);
  if (!subtotal && resolvedTotal > 0) {
    subtotal = totalTax > 0 ? Math.round((resolvedTotal - totalTax) * 100) / 100 : Math.round((resolvedTotal / 1.18) * 100) / 100;
  }

  const gstRate =
    subtotal > 0 && totalTax > 0
      ? Math.round((totalTax / subtotal) * 100)
      : parsedItems[0]?.gst_rate ?? 18;

  if (parsedItems.length === 0 && resolvedTotal > 0) {
    parsedItems.push({
      item_name: 'OCR Imported Purchase Item',
      hsn_sac: '',
      qty: 1,
      rate: subtotal || Math.round((resolvedTotal / 1.18) * 100) / 100,
      gst_rate: gstRate,
      amount: resolvedTotal,
    });
  }

  let confidence = 25;
  if (gstinMatch) confidence += 20;
  if (invMatch) confidence += 15;
  if (dateMatch) confidence += 10;
  if (resolvedTotal > 0) confidence += 20;
  if (parsedItems.length > 0 && parsedItems[0].item_name !== 'OCR Imported Purchase Item') confidence += 10;

  return {
    raw_text: text,
    engine,
    supplier_gstin: gstinMatch ? gstinMatch[0].toUpperCase() : '',
    supplier_name: supplierFromLabel || supplierLine || '',
    invoice_no: invMatch ? invMatch[1] : `OCR-${Date.now().toString().slice(-4)}`,
    invoice_date: dateMatch ? normalizeDate(dateMatch[1]) : new Date().toISOString().slice(0, 10),
    subtotal,
    cgst,
    sgst,
    igst,
    gst_rate: gstRate,
    grand_total: resolvedTotal,
    confidence: Math.min(100, confidence),
    items: parsedItems,
    warnings: parsedItems.some((l) => !l.hsn_sac)
      ? ['HSN/SAC could not be read from the bill — left blank (not guessed). Please fill the correct HSN before posting.']
      : [],
  };
}
