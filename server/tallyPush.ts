// TallyPrime direct push — HTTP XML interface (default http://localhost:9000).
//
// TallyPrime, when its HTTP server is enabled (Gateway of Tally > F1 Help >
// Settings > Connectivity > Client/Server configuration: TallyPrime acts as
// Server, port 9000), accepts the same XML envelope that tally.ts builds for
// file import, POSTed to the root URL. It replies with an import-result XML
// (<CREATED>/<ALTERED>/<ERRORS>/<EXCEPTIONS> counts, plus <LINEERROR>
// messages when something is rejected).
//
// This module is transport only: it never builds voucher/master content
// itself beyond reusing tally.ts builders, and it never throws for network
// or Tally-side failures — every outcome is a typed result the caller (API
// route / UI) can show to the user as-is:
//
//   ok           Tally accepted the request (counts may still be zero)
//   tally_off    connection refused / DNS failure / timeout — TallyPrime is
//                probably not running or its HTTP server is not enabled
//   http_error   something answered, but with a non-2xx HTTP status
//   tally_error  Tally answered 2xx but reported LINEERROR / ERRORS /
//                EXCEPTIONS, or the reply was not recognisable Tally XML
//   invalid_url  the configured URL is not usable (see normalizeTallyUrl)
//   invalid_xml  pushXml was handed empty / non-envelope XML; nothing sent

import {
  buildTallyCombinedXml,
  buildTallyMastersXml,
  buildTallyVouchersXml,
  decodeXml,
  type TallyItemLite,
  type TallyPartyLite,
  type TallyVoucher,
} from './tally.ts';

export const DEFAULT_TALLY_URL = 'http://localhost:9000';
export const DEFAULT_TALLY_TIMEOUT_MS = 15_000;
export const DEFAULT_TALLY_PUSH_TIMEOUT_MS = 30_000;

export type TallyPushStatus =
  | 'ok'
  | 'tally_off'
  | 'http_error'
  | 'tally_error'
  | 'invalid_url'
  | 'invalid_xml';

export interface TallyPushOptions {
  /** Per-request timeout. Clamped to 100ms..120s. */
  timeoutMs?: number;
  /**
   * Allow a public (non-localhost / non-private-LAN) host. Off by default so
   * a mistyped or attacker-supplied URL cannot turn the VyparCraft server
   * into an SSRF client; Tally normally lives on localhost or the LAN.
   */
  allowPublicHosts?: boolean;
  /** Injectable for tests / alternate runtimes; defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

export interface TallyImportCounts {
  created: number;
  altered: number;
  deleted: number;
  ignored: number;
  cancelled: number;
  errors: number;
  exceptions: number;
  /** Tally's id of the last voucher created, when reported. */
  lastVchId: string;
  lineErrors: string[];
}

export interface TallyPushResult extends TallyImportCounts {
  status: TallyPushStatus;
  ok: boolean;
  /** Normalised URL the request was (or would be) sent to. */
  url: string;
  httpStatus: number | null;
  /** Human-readable summary, safe to show in the UI. */
  message: string;
  /** Machine-readable network error code (ECONNREFUSED, ETIMEDOUT, ...). */
  errorCode: string;
  /** Response body, capped — for logs/debugging, not for display. */
  rawResponse: string;
}

export interface TallyCompaniesResult {
  status: TallyPushStatus;
  ok: boolean;
  url: string;
  httpStatus: number | null;
  companies: string[];
  lineErrors: string[];
  message: string;
  errorCode: string;
  rawResponse: string;
}

// ---------------------------------------------------------------------------
// URL validation / normalisation
// ---------------------------------------------------------------------------

function isPrivateOrLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  // LAN-style names: single label ("tally-pc") or common local suffixes.
  if (!host.includes('.')) return true;
  if (/\.(local|lan|home|internal|intranet)$/.test(host)) return true;

  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 127 || a === 10 || a === 0) return true; // loopback / private / this-host
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 169 && b === 254) return true; // link-local
    return false;
  }
  // IPv6 loopback / unique-local / link-local.
  if (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe8') || host.startsWith('fe9') || host.startsWith('fea') || host.startsWith('feb')) {
    return host.includes(':');
  }
  return false;
}

export type NormalizedTallyUrl =
  | { ok: true; url: string }
  | { ok: false; url: string; message: string };

/**
 * Normalise a user-configured Tally URL.
 * - empty/undefined -> http://localhost:9000
 * - scheme-less "192.168.1.5:9000" -> http://192.168.1.5:9000
 * - only http/https; embedded credentials, query and fragment are rejected
 * - public hosts are rejected unless allowPublicHosts is set
 */
export function normalizeTallyUrl(
  input?: string | null,
  options: Pick<TallyPushOptions, 'allowPublicHosts'> = {},
): NormalizedTallyUrl {
  const raw = String(input ?? '').trim();
  if (!raw) return { ok: true, url: DEFAULT_TALLY_URL };

  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { ok: false, url: raw, message: `"${raw}" is not a valid Tally URL. Example: http://localhost:9000` };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, url: raw, message: `Tally URL must start with http:// or https:// (got ${parsed.protocol}//).` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, url: raw, message: 'Tally URL must not contain a username or password.' };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, url: raw, message: 'Tally URL must not contain a query string or fragment.' };
  }
  if (!parsed.hostname) {
    return { ok: false, url: raw, message: 'Tally URL has no host. Example: http://localhost:9000' };
  }
  if (!options.allowPublicHosts && !isPrivateOrLocalHost(parsed.hostname)) {
    return {
      ok: false,
      url: raw,
      message:
        `Tally host "${parsed.hostname}" is not localhost or a private LAN address. ` +
        'TallyPrime normally runs on this computer or the local network; ' +
        'allow public hosts explicitly if this is intentional.',
    };
  }
  const path = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
  return { ok: true, url: `${parsed.origin}${path}` };
}

// ---------------------------------------------------------------------------
// Request / response XML helpers
// ---------------------------------------------------------------------------

/** Collection request that lists the companies currently open in Tally. */
export function buildListCompaniesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Collection</TYPE>
    <ID>List of Companies</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT></STATICVARIABLES>
      <TDL>
        <TDLMESSAGE>
          <COLLECTION NAME="List of Companies" ISMODIFY="No">
            <TYPE>Company</TYPE>
            <FETCH>Name</FETCH>
          </COLLECTION>
        </TDLMESSAGE>
      </TDL>
    </DESC>
  </BODY>
</ENVELOPE>`;
}

function tagNumber(xml: string, tag: string): number | null {
  const m = xml.match(new RegExp(`<${tag}>([^<]*)</${tag}>`, 'i'));
  if (!m) return null;
  const n = Number(m[1].trim());
  return Number.isFinite(n) ? n : null;
}

function tagString(xml: string, tag: string): string {
  const m = xml.match(new RegExp(`<${tag}>([^<]*)</${tag}>`, 'i'));
  return m ? decodeXml(m[1]) : '';
}

export function parseLineErrors(xml: string): string[] {
  const out: string[] = [];
  for (const m of String(xml ?? '').matchAll(/<LINEERROR>([\s\S]*?)<\/LINEERROR>/gi)) {
    const text = decodeXml(m[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
    if (text) out.push(text);
  }
  return out;
}

/**
 * Parse a Tally import reply. Handles both shapes seen in the wild:
 * <RESPONSE><CREATED>..</CREATED>...</RESPONSE> and the same counts wrapped
 * in <IMPORTRESULT> inside an envelope. Returns null when the body carries
 * no import counts at all (i.e. it is not an import reply).
 */
export function parseTallyImportResponse(xml: string): TallyImportCounts | null {
  const text = String(xml ?? '');
  const created = tagNumber(text, 'CREATED');
  const altered = tagNumber(text, 'ALTERED');
  const errors = tagNumber(text, 'ERRORS');
  const exceptions = tagNumber(text, 'EXCEPTIONS');
  if (created === null && altered === null && errors === null && exceptions === null) {
    return null;
  }
  return {
    created: created ?? 0,
    altered: altered ?? 0,
    deleted: tagNumber(text, 'DELETED') ?? 0,
    ignored: tagNumber(text, 'IGNORED') ?? 0,
    cancelled: tagNumber(text, 'CANCELLED') ?? 0,
    errors: errors ?? 0,
    exceptions: exceptions ?? 0,
    lastVchId: tagString(text, 'LASTVCHID'),
    lineErrors: parseLineErrors(text),
  };
}

/**
 * Parse the company list reply. Tolerant of the shapes Tally produces:
 * <COMPANY NAME="X"><NAME TYPE="String">X</NAME>..., <NAME.LIST><NAME>X,
 * and flat <COMPANYNAME>X</COMPANYNAME> report output. Order preserved,
 * duplicates removed.
 */
export function parseTallyCompanies(xml: string): string[] {
  const text = String(xml ?? '');
  const names: string[] = [];
  const add = (name: string) => {
    const clean = decodeXml(name).replace(/\s+/g, ' ');
    if (clean && !names.includes(clean)) names.push(clean);
  };

  for (const m of text.matchAll(/<COMPANYNAME>([^<]*)<\/COMPANYNAME>/gi)) add(m[1]);

  for (const m of text.matchAll(/<COMPANY(\s[^>]*)?>([\s\S]*?)<\/COMPANY>/gi)) {
    const attr = (m[1] || '').match(/\bNAME="([^"]*)"/i);
    if (attr) {
      add(attr[1]);
      continue;
    }
    const inner = m[2].match(/<NAME(?:\s[^>]*)?>([^<]*)<\/NAME>/i);
    if (inner) add(inner[1]);
  }
  return names;
}

// ---------------------------------------------------------------------------
// HTTP transport
// ---------------------------------------------------------------------------

interface TransportOutcome {
  status: TallyPushStatus;
  httpStatus: number | null;
  body: string;
  message: string;
  errorCode: string;
}

function clampTimeout(ms: number | undefined, fallback: number): number {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(120_000, Math.max(100, Math.round(n)));
}

function networkErrorCode(err: unknown): string {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return String(e?.cause?.code || e?.code || '');
}

async function postXml(
  url: string,
  xml: string,
  options: TallyPushOptions,
  fallbackTimeoutMs: number,
): Promise<TransportOutcome> {
  const timeoutMs = clampTimeout(options.timeoutMs, fallbackTimeoutMs);
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/xml; charset=utf-8', Accept: 'text/xml' },
      body: xml,
      signal: controller.signal,
    });
    const body = await res.text();
    if (!res.ok) {
      return {
        status: 'http_error',
        httpStatus: res.status,
        body,
        message: `Tally address ${url} answered HTTP ${res.status}. Check that TallyPrime (not another program) is listening on this port.`,
        errorCode: '',
      };
    }
    return { status: 'ok', httpStatus: res.status, body, message: '', errorCode: '' };
  } catch (err) {
    const code = networkErrorCode(err);
    const timedOut = controller.signal.aborted || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT';
    if (timedOut) {
      return {
        status: 'tally_off',
        httpStatus: null,
        body: '',
        message:
          `No reply from Tally at ${url} within ${Math.round(timeoutMs / 1000)}s (timeout). ` +
          'Open TallyPrime, keep the company open, and check its HTTP server port.',
        errorCode: code || 'ETIMEDOUT',
      };
    }
    const hint =
      code === 'ECONNREFUSED'
        ? 'Connection refused — TallyPrime is not running, or its HTTP server is off / on another port.'
        : code === 'ENOTFOUND' || code === 'EAI_AGAIN'
          ? 'Host not found — check the Tally computer name / IP address.'
          : 'Could not reach Tally.';
    return {
      status: 'tally_off',
      httpStatus: null,
      body: '',
      message: `${hint} (${url}${code ? `, ${code}` : ''})`,
      errorCode: code,
    };
  } finally {
    clearTimeout(timer);
  }
}

const capRaw = (body: string) => (body.length > 10_000 ? `${body.slice(0, 10_000)}…[truncated]` : body);

const emptyCounts = (): TallyImportCounts => ({
  created: 0,
  altered: 0,
  deleted: 0,
  ignored: 0,
  cancelled: 0,
  errors: 0,
  exceptions: 0,
  lastVchId: '',
  lineErrors: [],
});

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Push one Tally XML envelope (from tally.ts builders, or any envelope with
 * an <ENVELOPE> root) to TallyPrime and report what Tally did with it.
 * A reply with ERRORS/EXCEPTIONS > 0 or any LINEERROR is tally_error even
 * when some records were created — counts are returned either way so the
 * caller can show the partial result.
 */
export async function pushXml(
  url: string | null | undefined,
  xml: string,
  options: TallyPushOptions = {},
): Promise<TallyPushResult> {
  const normalized = normalizeTallyUrl(url, options);
  if (!normalized.ok) {
    return {
      ...emptyCounts(),
      status: 'invalid_url',
      ok: false,
      url: normalized.url,
      httpStatus: null,
      message: normalized.message,
      errorCode: '',
      rawResponse: '',
    };
  }
  const body = String(xml ?? '');
  if (!/<ENVELOPE[\s>]/i.test(body)) {
    return {
      ...emptyCounts(),
      status: 'invalid_xml',
      ok: false,
      url: normalized.url,
      httpStatus: null,
      message: 'Nothing was sent: the XML to push has no <ENVELOPE> root element.',
      errorCode: '',
      rawResponse: '',
    };
  }

  const outcome = await postXml(normalized.url, body, options, DEFAULT_TALLY_PUSH_TIMEOUT_MS);
  const lineErrors = parseLineErrors(outcome.body);
  if (outcome.status !== 'ok') {
    return {
      ...emptyCounts(),
      lineErrors,
      status: outcome.status,
      ok: false,
      url: normalized.url,
      httpStatus: outcome.httpStatus,
      message: outcome.message,
      errorCode: outcome.errorCode,
      rawResponse: capRaw(outcome.body),
    };
  }

  const counts = parseTallyImportResponse(outcome.body);
  if (!counts) {
    return {
      ...emptyCounts(),
      lineErrors,
      status: 'tally_error',
      ok: false,
      url: normalized.url,
      httpStatus: outcome.httpStatus,
      message:
        lineErrors.length > 0
          ? `Tally rejected the data: ${lineErrors.join('; ')}`
          : `Something answered at ${normalized.url} but the reply was not a Tally import result. Check that TallyPrime is listening on this port.`,
      errorCode: '',
      rawResponse: capRaw(outcome.body),
    };
  }

  const failed = counts.errors > 0 || counts.exceptions > 0 || counts.lineErrors.length > 0;
  const summary =
    `${counts.created} created, ${counts.altered} altered` +
    (counts.ignored ? `, ${counts.ignored} ignored` : '') +
    (counts.errors ? `, ${counts.errors} error(s)` : '') +
    (counts.exceptions ? `, ${counts.exceptions} exception(s)` : '');
  return {
    ...counts,
    status: failed ? 'tally_error' : 'ok',
    ok: !failed,
    url: normalized.url,
    httpStatus: outcome.httpStatus,
    message: failed
      ? `Tally reported problems (${summary}).${counts.lineErrors.length ? ` ${counts.lineErrors.join('; ')}` : ''}`
      : `Pushed to Tally: ${summary}.`,
    errorCode: '',
    rawResponse: capRaw(outcome.body),
  };
}

/** List the companies currently open in TallyPrime. */
export async function listCompanies(
  url?: string | null,
  options: TallyPushOptions = {},
): Promise<TallyCompaniesResult> {
  const normalized = normalizeTallyUrl(url, options);
  if (!normalized.ok) {
    return {
      status: 'invalid_url',
      ok: false,
      url: normalized.url,
      httpStatus: null,
      companies: [],
      lineErrors: [],
      message: normalized.message,
      errorCode: '',
      rawResponse: '',
    };
  }

  const outcome = await postXml(normalized.url, buildListCompaniesXml(), options, DEFAULT_TALLY_TIMEOUT_MS);
  const lineErrors = parseLineErrors(outcome.body);
  if (outcome.status !== 'ok') {
    return {
      status: outcome.status,
      ok: false,
      url: normalized.url,
      httpStatus: outcome.httpStatus,
      companies: [],
      lineErrors,
      message: outcome.message,
      errorCode: outcome.errorCode,
      rawResponse: capRaw(outcome.body),
    };
  }

  const companies = parseTallyCompanies(outcome.body);
  const looksLikeTally = /<ENVELOPE[\s>]/i.test(outcome.body) || companies.length > 0;
  if (!looksLikeTally || lineErrors.length > 0) {
    return {
      status: 'tally_error',
      ok: false,
      url: normalized.url,
      httpStatus: outcome.httpStatus,
      companies,
      lineErrors,
      message:
        lineErrors.length > 0
          ? `Tally reported an error: ${lineErrors.join('; ')}`
          : `Something answered at ${normalized.url} but it does not look like TallyPrime. Check the port.`,
      errorCode: '',
      rawResponse: capRaw(outcome.body),
    };
  }
  return {
    status: 'ok',
    ok: true,
    url: normalized.url,
    httpStatus: outcome.httpStatus,
    companies,
    lineErrors,
    message:
      companies.length > 0
        ? `Connected to Tally. Open ${companies.length === 1 ? 'company' : 'companies'}: ${companies.join(', ')}.`
        : 'Connected to Tally, but no company is open. Open the company in TallyPrime first.',
    errorCode: '',
    rawResponse: capRaw(outcome.body),
  };
}

/**
 * Check that TallyPrime's HTTP server answers at the URL. Uses the company
 * list request, so a successful test also returns the open companies —
 * an empty list still means "connected", just no company open.
 */
export async function testConnection(
  url?: string | null,
  options: TallyPushOptions = {},
): Promise<TallyCompaniesResult> {
  return listCompanies(url, options);
}

// Convenience wrappers reusing the tally.ts envelope builders, so callers do
// not have to build XML themselves. Masters should be pushed before vouchers
// that reference them (or use pushCombined for one request).

export async function pushMasters(
  url: string | null | undefined,
  companyName: string,
  parties: TallyPartyLite[],
  items: TallyItemLite[],
  options: TallyPushOptions = {},
): Promise<TallyPushResult> {
  return pushXml(url, buildTallyMastersXml(companyName, parties, items), options);
}

export async function pushVouchers(
  url: string | null | undefined,
  companyName: string,
  vouchers: TallyVoucher[],
  options: TallyPushOptions = {},
): Promise<TallyPushResult> {
  return pushXml(url, buildTallyVouchersXml(companyName, vouchers), options);
}

export async function pushCombined(
  url: string | null | undefined,
  companyName: string,
  parties: TallyPartyLite[],
  items: TallyItemLite[],
  vouchers: TallyVoucher[],
  options: TallyPushOptions = {},
): Promise<TallyPushResult> {
  return pushXml(url, buildTallyCombinedXml(companyName, parties, items, vouchers), options);
}
