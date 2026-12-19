/**
 * Zero-dependency SMTP client (node:net / node:tls) for sending vendor
 * reconciliation reports from VyparCraft. Supports implicit TLS (port 465),
 * STARTTLS (port 587 — Gmail / Outlook presets) and AUTH LOGIN / PLAIN.
 * No external packages, in keeping with VyparCraft's offline ethos; sending
 * obviously needs internet + the user's own mailbox credentials.
 */

import net from 'node:net';
import tls from 'node:tls';

export interface SmtpSettings {
  host: string;
  port: number;
  /** 'starttls' (587), 'tls' implicit (465), or 'none' (local relay/testing). */
  security: 'starttls' | 'tls' | 'none';
  username: string;
  password: string;
  from_name: string;
  from_email: string;
}

export interface MailAttachment {
  filename: string;
  content: Uint8Array;
  content_type?: string;
}

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  attachments?: MailAttachment[];
}

export const SMTP_PRESETS: Record<string, Partial<SmtpSettings> & { label: string; note: string }> = {
  gmail: {
    label: 'Gmail',
    host: 'smtp.gmail.com',
    port: 587,
    security: 'starttls',
    note: 'Gmail needs an App Password (Google Account → Security → App passwords), not your normal password. 2-Step Verification must be on.',
  },
  outlook: {
    label: 'Outlook / Microsoft 365',
    host: 'smtp.office365.com',
    port: 587,
    security: 'starttls',
    note: 'Use your full email as username. Some Microsoft 365 tenants disable SMTP AUTH — ask your admin if login fails.',
  },
  custom: { label: 'Custom SMTP', host: '', port: 587, security: 'starttls', note: '' },
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(email: string): boolean {
  return EMAIL_RE.test((email || '').trim());
}

/** Returns a list of human-readable problems; empty means settings are usable. */
export function validateSmtpSettings(s: Partial<SmtpSettings>): string[] {
  const errors: string[] = [];
  if (!s.host?.trim()) errors.push('SMTP host is required');
  if (!s.port || !Number.isInteger(s.port) || s.port < 1 || s.port > 65535) {
    errors.push('SMTP port must be between 1 and 65535');
  }
  if (!['starttls', 'tls', 'none'].includes(s.security || '')) {
    errors.push('Security must be starttls, tls or none');
  }
  if (!isValidEmail(s.from_email || '')) errors.push('A valid From email is required');
  if (s.username && !s.password) errors.push('SMTP password is required when a username is set');
  return errors;
}

// ---------------------------------------------------------------------------
// MIME construction
// ---------------------------------------------------------------------------

function encodeHeader(value: string): string {
  // RFC 2047 encoded-word for non-ASCII header values.
  if (/^[\x20-\x7E]*$/.test(value)) return value.replace(/[\r\n]+/g, ' ');
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

function base64Lines(data: Uint8Array | string): string {
  const b64 = (typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)).toString('base64');
  return b64.replace(/(.{76})/g, '$1\r\n');
}

/** Builds a complete RFC 5322 message (headers + MIME body) as a string. */
export function buildMimeMessage(settings: SmtpSettings, msg: MailMessage, boundarySeed = ''): string {
  const boundary = `vyparcraft_${boundarySeed || Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
  const from = settings.from_name
    ? `${encodeHeader(settings.from_name)} <${settings.from_email}>`
    : settings.from_email;
  const headers = [
    `From: ${from}`,
    `To: ${msg.to}`,
    `Subject: ${encodeHeader(msg.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
  ];
  const attachments = msg.attachments ?? [];
  if (attachments.length === 0) {
    return [
      ...headers,
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      base64Lines(msg.text),
      '',
    ].join('\r\n');
  }
  const parts: string[] = [
    ...headers,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(msg.text),
  ];
  for (const att of attachments) {
    parts.push(
      `--${boundary}`,
      `Content-Type: ${att.content_type || 'application/octet-stream'}; name="${att.filename.replace(/"/g, '')}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${att.filename.replace(/"/g, '')}"`,
      '',
      base64Lines(att.content),
    );
  }
  parts.push(`--${boundary}--`, '');
  return parts.join('\r\n');
}

// ---------------------------------------------------------------------------
// SMTP protocol
// ---------------------------------------------------------------------------

interface SmtpResponse {
  code: number;
  text: string;
}

class SmtpConnection {
  private socket: net.Socket | tls.TLSSocket;
  private buffer = '';
  private waiters: Array<{ resolve: (r: SmtpResponse) => void; reject: (e: Error) => void }> = [];

  constructor(socket: net.Socket | tls.TLSSocket) {
    this.socket = socket;
    this.attach(socket);
  }

  private attach(socket: net.Socket | tls.TLSSocket) {
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      this.buffer += chunk;
      this.drain();
    });
    socket.on('error', (err) => this.failAll(err));
  }

  private failAll(err: Error) {
    const pending = this.waiters.splice(0);
    for (const w of pending) w.reject(err);
  }

  private drain() {
    // A response ends with a line "NNN " (space), continuations are "NNN-".
    for (;;) {
      const lines = this.buffer.split('\r\n');
      let consumed = -1;
      let code = 0;
      const textLines: string[] = [];
      for (let i = 0; i < lines.length - 1; i++) {
        const m = lines[i].match(/^(\d{3})([ -])(.*)$/);
        if (!m) continue;
        code = Number(m[1]);
        textLines.push(m[3]);
        if (m[2] === ' ') {
          consumed = i;
          break;
        }
      }
      if (consumed < 0) return;
      this.buffer = lines.slice(consumed + 1).join('\r\n');
      const waiter = this.waiters.shift();
      if (waiter) waiter.resolve({ code, text: textLines.join(' ') });
    }
  }

  readResponse(timeoutMs = 30000): Promise<SmtpResponse> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('SMTP server timed out')), timeoutMs);
      this.waiters.push({
        resolve: (r) => {
          clearTimeout(timer);
          resolve(r);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.drain();
    });
  }

  async command(line: string, expect: number[], what: string): Promise<SmtpResponse> {
    this.socket.write(`${line}\r\n`);
    const res = await this.readResponse();
    if (!expect.includes(res.code)) {
      throw new Error(`${what} failed (${res.code}): ${res.text || 'no detail from server'}`);
    }
    return res;
  }

  writeRaw(data: string) {
    this.socket.write(data);
  }

  upgradeToTls(host: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const plain = this.socket as net.Socket;
      plain.removeAllListeners('data');
      plain.removeAllListeners('error');
      const secure = tls.connect({ socket: plain, servername: host }, () => {
        this.socket = secure;
        this.buffer = '';
        this.attach(secure);
        resolve();
      });
      secure.on('error', reject);
    });
  }

  close() {
    try {
      this.socket.end();
      this.socket.destroy();
    } catch {
      // already closed
    }
  }
}

function connectSocket(settings: SmtpSettings): Promise<net.Socket | tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => reject(new Error(`Cannot connect to ${settings.host}:${settings.port} — ${err.message}`));
    const socket =
      settings.security === 'tls'
        ? tls.connect({ host: settings.host, port: settings.port, servername: settings.host }, () => resolve(socket))
        : net.connect({ host: settings.host, port: settings.port }, () => resolve(socket));
    socket.setTimeout(30000, () => {
      socket.destroy();
      reject(new Error(`Connection to ${settings.host}:${settings.port} timed out`));
    });
    socket.on('error', onError);
  });
}

/**
 * Sends one email through the configured SMTP server.
 * Throws with a readable message on any failure.
 */
export async function sendSmtpEmail(settings: SmtpSettings, msg: MailMessage): Promise<void> {
  const errors = validateSmtpSettings(settings);
  if (errors.length) throw new Error(errors.join('; '));
  if (!isValidEmail(msg.to)) throw new Error(`Invalid recipient email: ${msg.to}`);

  const socket = await connectSocket(settings);
  const conn = new SmtpConnection(socket);
  try {
    const greeting = await conn.readResponse();
    if (greeting.code !== 220) throw new Error(`SMTP greeting failed (${greeting.code}): ${greeting.text}`);

    const ehloName = 'vyparcraft.local';
    let ehlo = await conn.command(`EHLO ${ehloName}`, [250], 'EHLO');

    if (settings.security === 'starttls') {
      if (!/STARTTLS/i.test(ehlo.text)) {
        throw new Error('SMTP server does not offer STARTTLS — check host/port or choose implicit TLS (465)');
      }
      await conn.command('STARTTLS', [220], 'STARTTLS');
      await conn.upgradeToTls(settings.host);
      ehlo = await conn.command(`EHLO ${ehloName}`, [250], 'EHLO after STARTTLS');
    }

    if (settings.username) {
      if (/AUTH[^\n]*LOGIN/i.test(ehlo.text) || !/AUTH/i.test(ehlo.text)) {
        await conn.command('AUTH LOGIN', [334], 'AUTH LOGIN');
        await conn.command(Buffer.from(settings.username, 'utf8').toString('base64'), [334], 'SMTP username');
        await conn.command(Buffer.from(settings.password, 'utf8').toString('base64'), [235], 'SMTP login (check username / app password)');
      } else {
        const token = Buffer.from(`\0${settings.username}\0${settings.password}`, 'utf8').toString('base64');
        await conn.command(`AUTH PLAIN ${token}`, [235], 'SMTP login (check username / app password)');
      }
    }

    await conn.command(`MAIL FROM:<${settings.from_email}>`, [250], 'MAIL FROM');
    await conn.command(`RCPT TO:<${msg.to}>`, [250, 251], `Recipient ${msg.to}`);
    await conn.command('DATA', [354], 'DATA');
    const mime = buildMimeMessage(settings, msg);
    // Dot-stuff lines starting with '.' per RFC 5321.
    const stuffed = mime.replace(/\r\n\./g, '\r\n..');
    conn.writeRaw(`${stuffed}\r\n.\r\n`);
    const done = await conn.readResponse(60000);
    if (done.code !== 250) throw new Error(`Sending failed (${done.code}): ${done.text}`);
    await conn.command('QUIT', [221, 250], 'QUIT').catch(() => undefined);
  } finally {
    conn.close();
  }
}
