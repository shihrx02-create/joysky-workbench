import { connect } from 'cloudflare:sockets';
export const SMTP_HOST = 'www.hibox.hinet.net';
export const SMTP_PORT = 587;
export const SENDER = 'hebe@joy-sky.com.tw';
export const SENDER_NAME = 'Grace';
// Every outgoing message is also delivered to this mailbox as a blind copy (envelope only, no Bcc header).
export const BCC_BACKUP = 'hebe@joy-sky.com.tw';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const textEncoder = new TextEncoder();

function fail(code) { throw new Error(code); }
export function validRecipient(value) {
  if (typeof value !== 'string' || value.length > 254 || value !== value.trim() || value.includes('..')) return false;
  const parts = value.split('@');
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  if (!local || local.length > 64 || local.startsWith('.') || local.endsWith('.') || !/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) return false;
  const labels = domain.split('.');
  return labels.length >= 2 && /^[A-Za-z]{2,63}$/.test(labels.at(-1)) && labels.every(label => label.length >= 1 && label.length <= 63 && /^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?$/.test(label));
}
export function validJob(job, now = Date.now()) {
  return Boolean(job && UUID.test(job.id) && /^[0-9a-f]{64}$/.test(job.claim_token) &&
    job.sender === SENDER && validRecipient(job.recipient) &&
    Number.isSafeInteger(job.version) && job.version >= 1 &&
    Number.isSafeInteger(job.expires_at) && job.expires_at * 1000 > now &&
    typeof job.subject === 'string' && job.subject.trim().length > 0 && job.subject.length <= 200 && !/[\r\n\u0000-\u001f\u007f]/.test(job.subject) &&
    typeof job.body === 'string' && job.body.trim().length > 0 && job.body.length <= 20000 && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(job.body));
}
function base64(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function wrappedBase64(value) { return base64(textEncoder.encode(value)).match(/.{1,76}/g)?.join('\r\n') ?? ''; }
const MAX_ATTACHMENT_BYTES = 300 * 1024;
function decodeBase64(value) {
  const binary = atob(String(value || '').replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
function wrapBase64(value) {
  return String(value || '').replace(/\s+/g, '').match(/.{1,76}/g)?.join('\r\n') ?? '';
}
export function validAttachment(attachment) {
  if (!attachment) return true;
  if (typeof attachment !== 'object') return false;
  if (attachment.content_type !== 'image/jpeg') return false;
  if (typeof attachment.filename !== 'string' || !/^[A-Za-z0-9._-]{1,80}\.jpg$/.test(attachment.filename)) return false;
  if (typeof attachment.base64 !== 'string' || attachment.base64.length < 8 || attachment.base64.length > 420000) return false;
  try {
    const bytes = decodeBase64(attachment.base64);
    if (bytes.length < 4 || bytes.length > MAX_ATTACHMENT_BYTES) return false;
    if (Number.isSafeInteger(attachment.bytes) && attachment.bytes !== bytes.length) return false;
    return bytes[0] === 0xff && bytes[1] === 0xd8;
  } catch {
    return false;
  }
}
function validMailAssets(job) {
  const card = job && job.card;
  const brochure = job && job.brochure;
  if (!card || !brochure || typeof job.html !== 'string' || !job.html.includes('cid:')) return false;
  if (card.content_type !== 'image/jpeg' || typeof card.base64 !== 'string' || typeof card.content_id !== 'string') return false;
  if (brochure.filename !== 'JoySky_Capabilities.pdf' || brochure.content_type !== 'application/pdf' || typeof brochure.base64 !== 'string') return false;
  try {
    const cardBytes = decodeBase64(card.base64);
    const pdfBytes = decodeBase64(brochure.base64);
    if (cardBytes.length < 4 || cardBytes.length > MAX_ATTACHMENT_BYTES) return false;
    if (cardBytes[0] !== 0xff || cardBytes[1] !== 0xd8) return false;
    if (pdfBytes.length < 5 || pdfBytes[0] !== 0x25 || pdfBytes[1] !== 0x50 || pdfBytes[2] !== 0x44 || pdfBytes[3] !== 0x46) return false;
    if (!job.html.includes('cid:' + card.content_id)) return false;
    return true;
  } catch {
    return false;
  }
}
export function message(job, now = Date.now()) {
  if (!validJob(job, now)) fail('INVALID_OR_EXPIRED_JOB');
  if (!validMailAssets(job)) fail('INVALID_ATTACHMENT');
  // Keep each encoded-word below RFC 2047's 75-character limit, without splitting Unicode characters.
  const words = [];
  let chunk = '';
  for (const char of job.subject) {
    if (textEncoder.encode(chunk + char).length > 42) { words.push(chunk); chunk = ''; }
    chunk += char;
  }
  if (chunk) words.push(chunk);
  const subject = /[^\x20-\x7e]/.test(job.subject)
    ? words.map(word => `=?UTF-8?B?${base64(textEncoder.encode(word))}?=`).join('\r\n ')
    : job.subject;
  const plain = String(job.text || job.body).replace(/\r\n|\r|\n/g, '\r\n');
  const html = String(job.html).replace(/\r\n|\r|\n/g, '\r\n');
  const id = job.id.replace(/-/g, '');
  const mixed = 'joysky_mix_' + id;
  const related = 'joysky_rel_' + id;
  const alternative = 'joysky_alt_' + id;
  return [
    `From: ${SENDER_NAME} <${SENDER}>`, `To: <${job.recipient}>`, `Subject: ${subject}`,
    `Date: ${new Date(now).toUTCString()}`, `Message-ID: <${job.id}@joy-sky.com.tw>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${mixed}"`, '',
    `--${mixed}`,
    `Content-Type: multipart/related; boundary="${related}"`, '',
    `--${related}`,
    `Content-Type: multipart/alternative; boundary="${alternative}"`, '',
    `--${alternative}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64', '',
    wrappedBase64(plain),
    `--${alternative}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64', '',
    wrappedBase64(html),
    `--${alternative}--`, '',
    `--${related}`,
    `Content-Type: image/jpeg; name="${job.card.filename || 'joysky-selected-components.jpg'}"`,
    'Content-Transfer-Encoding: base64',
    `Content-ID: <${job.card.content_id}>`,
    'Content-Disposition: inline; filename="joysky-selected-components.jpg"', '',
    wrapBase64(job.card.base64),
    `--${related}--`, '',
    `--${mixed}`,
    'Content-Type: application/pdf; name="JoySky_Capabilities.pdf"',
    'Content-Transfer-Encoding: base64',
    'Content-Disposition: attachment; filename="JoySky_Capabilities.pdf"', '',
    wrapBase64(job.brochure.base64),
    `--${mixed}--`, '',
  ].join('\r\n');
}
async function bounded(promise, end) {
  let timer;
  const timeout = Math.min(5000, end - Date.now());
  if (timeout <= 0) fail('TIMEOUT');
  try { return await Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('TIMEOUT')), timeout);
  })]); } finally { clearTimeout(timer); }
}
function channel(socket, end) {
  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();
  const decoder = new TextDecoder();
  let buffer = '';
  return {
    async reply() {
      const lines = [];
      let code;
      let bytes = 0;
      for (;;) {
        while (!buffer.includes('\r\n')) {
          const part = await bounded(reader.read(), end);
          if (part.done) fail('SMTP_EOF');
          buffer += decoder.decode(part.value, { stream: true });
          if (buffer.length > 32768) fail('SMTP_REPLY_TOO_LARGE');
        }
        const endLine = buffer.indexOf('\r\n');
        const line = buffer.slice(0, endLine);
        buffer = buffer.slice(endLine + 2);
        bytes += line.length;
        if (bytes > 32768 || lines.length >= 100) fail('SMTP_REPLY_TOO_LARGE');
        const match = /^(\d{3})([ -])(.*)$/.exec(line);
        if (!match || (code && code !== Number(match[1]))) fail('SMTP_INVALID_REPLY');
        code = Number(match[1]);
        lines.push(match[3]);
        if (match[2] === ' ') return { code, lines };
      }
    },
    async write(value) { await bounded(writer.write(textEncoder.encode(value)), end); },
    release() { reader.releaseLock(); writer.releaseLock(); },
  };
}
function expect(reply, codes, code) { if (!codes.includes(reply.code)) fail(code); }

// Credentials and raw replies never leave this function or enter logs.
// At most one SMTP submission per claimed job. There is no SMTP retry here.
export async function smtpSession(job, password, connect, verifyOnly = false) {
  if (typeof password !== 'string' || !password || password.length > 4096 || /[\r\n\0]/.test(password)) return { state: 'failed', code: 'SMTP_CREDENTIAL_UNAVAILABLE' };
  if (!verifyOnly && !validJob(job)) return { state: 'failed', code: 'INVALID_OR_EXPIRED_JOB' };
  let socket;
  let smtp;
  let submitting = false;
  let stage = 'CONNECT';
  const end = Date.now() + 80000;
  try {
    socket = connect({ hostname: SMTP_HOST, port: SMTP_PORT }, { secureTransport: 'starttls' });
    socket.closed.catch(() => {});
    await bounded(socket.opened, end);
    smtp = channel(socket, end);
    stage = 'BANNER';
    expect(await smtp.reply(), [220], 'SMTP_BANNER_REJECTED');
    stage = 'EHLO';
    await smtp.write('EHLO joysky-mail-worker.invalid\r\n');
    const hello = await smtp.reply();
    expect(hello, [250], 'SMTP_EHLO_REJECTED');
    if (!hello.lines.some(line => /^STARTTLS(?:\s|$)/i.test(line))) fail('STARTTLS_REQUIRED');
    stage = 'STARTTLS';
    await smtp.write('STARTTLS\r\n');
    expect(await smtp.reply(), [220], 'STARTTLS_REJECTED');
    smtp.release(); smtp = null;
    socket = socket.startTls();
    socket.closed.catch(() => {});
    await bounded(socket.opened, end);
    smtp = channel(socket, end);
    await smtp.write('EHLO joysky-mail-worker.invalid\r\n');
    const encryptedHello = await smtp.reply();
    expect(encryptedHello, [250], 'TLS_EHLO_REJECTED');
    const mechanisms = encryptedHello.lines.filter(line => /^AUTH[ =]/i.test(line)).flatMap(line => line.replace(/^AUTH[ =]+/i, '').toUpperCase().split(/\s+/));
    stage = 'AUTH';
    if (mechanisms.includes('PLAIN')) {
      await smtp.write(`AUTH PLAIN ${base64(textEncoder.encode(`\0${SENDER}\0${password}`))}\r\n`);
      expect(await smtp.reply(), [235], 'SMTP_AUTH_REJECTED');
    } else if (mechanisms.includes('LOGIN')) {
      await smtp.write('AUTH LOGIN\r\n');
      expect(await smtp.reply(), [334], 'SMTP_AUTH_REJECTED');
      await smtp.write(base64(textEncoder.encode(SENDER)) + '\r\n');
      expect(await smtp.reply(), [334], 'SMTP_AUTH_REJECTED');
      await smtp.write(base64(textEncoder.encode(password)) + '\r\n');
      expect(await smtp.reply(), [235], 'SMTP_AUTH_REJECTED');
    } else fail('SMTP_AUTH_UNSUPPORTED');
    if (verifyOnly) return { state: 'verified', code: 'SMTP_AUTH_VERIFIED' };
    if (!validJob(job)) fail('INVALID_OR_EXPIRED_JOB');
    stage = 'ENVELOPE';
    await smtp.write(`MAIL FROM:<${SENDER}>\r\n`);
    expect(await smtp.reply(), [250], 'SMTP_SENDER_REJECTED');
    await smtp.write(`RCPT TO:<${job.recipient}>\r\n`);
    expect(await smtp.reply(), [250, 251], 'SMTP_RECIPIENT_REJECTED');
    if (BCC_BACKUP && BCC_BACKUP.toLowerCase() !== job.recipient.toLowerCase()) {
      await smtp.write(`RCPT TO:<${BCC_BACKUP}>\r\n`);
      await smtp.reply(); // backup copy is best-effort; never block the real send
    }
    const content = message(job);
    stage = 'DATA_COMMAND';
    await smtp.write('DATA\r\n');
    expect(await smtp.reply(), [354], 'SMTP_DATA_REJECTED');
    // Set before writing any payload: write failure may follow partial/full acceptance.
    submitting = true;
    stage = 'SUBMISSION';
    await smtp.write(content + '.\r\n');
    const accepted = await smtp.reply();
    if (accepted.code === 250) return { state: 'accepted', code: 'SMTP_ACCEPTED' };
    if (accepted.code >= 400 && accepted.code <= 599) return { state: 'failed', code: 'SMTP_FINAL_REJECTED' };
    return { state: 'unknown', code: 'SMTP_FINAL_UNEXPECTED' };
  } catch (error) {
    // Never include a provider reply, exception text, username/password, or message in a report.
    const known = new Set(['SMTP_BANNER_REJECTED','SMTP_EHLO_REJECTED','STARTTLS_REQUIRED','STARTTLS_REJECTED','TLS_EHLO_REJECTED','SMTP_AUTH_REJECTED','SMTP_AUTH_UNSUPPORTED','INVALID_OR_EXPIRED_JOB','SMTP_SENDER_REJECTED','SMTP_RECIPIENT_REJECTED','SMTP_DATA_REJECTED']);
    return { state: submitting ? 'unknown' : 'failed', code: submitting ? 'SMTP_SUBMISSION_UNKNOWN' : known.has(error.message) ? error.message : `SMTP_${stage}_FAILED` };
  } finally {
    if (smtp) smtp.release();
    if (socket) await socket.close().catch(() => {});
  }
}

export const PLATFORM = 'https://joysky-workbench1.shihrx02.workers.dev';
const PATH = '/api/mail-worker';
const encoder = new TextEncoder();
const hex = bytes => [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
function platformUrl(env) {
  const value = env && typeof env.JOYSKY_PLATFORM === 'string' ? env.JOYSKY_PLATFORM.trim() : '';
  return value || PLATFORM;
}

export async function signedRequest(operation, secret, cryptoApi, now = Date.now(), serviceAccess = null, platform = PLATFORM) {
  const body = JSON.stringify(operation);
  const timestamp = String(Math.floor(now / 1000));
  const nonce = cryptoApi.randomUUID();
  const hash = hex(await cryptoApi.subtle.digest('SHA-256', encoder.encode(body)));
  const key = await cryptoApi.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = hex(await cryptoApi.subtle.sign('HMAC', key, encoder.encode(`joysky-worker-v1\nPOST\n${PATH}\n${timestamp}\n${nonce}\n${hash}`)));
  return new Request(platform + PATH, {
    method: 'POST', redirect: 'manual', body,
    headers: {
      ...(serviceAccess ? { 'OAI-Sites-Authorization': `Bearer ${serviceAccess}` } : {}),
      'Content-Type': 'application/json', 'User-Agent': 'JoySky-CloudMail/1.0 (confirmed-mail worker)',
      'x-joysky-timestamp': timestamp, 'x-joysky-nonce': nonce, 'x-joysky-signature': signature,
    },
    signal: AbortSignal.timeout(10000),
  });
}
async function rpc(operation, env, io, maxBytes = 131072) {
  const response = await io.fetch(await signedRequest(operation, env.JOYSKY_PAIRING_KEY, io.crypto, Date.now(), env.JOYSKY_SITE_ACCESS_TOKEN, platformUrl(env)));
  if (!response.ok) { await response.body?.cancel(); throw new Error(`PLATFORM_HTTP_${response.status}`); }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > maxBytes) { await reader.cancel(); throw new Error('PLATFORM_RESPONSE_TOO_LARGE'); }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return JSON.parse(new TextDecoder().decode(bytes));
}
export function readiness(env) {
  return {
    pairing_configured: typeof env.JOYSKY_PAIRING_KEY === 'string' && /^[0-9a-f]{64}$/.test(env.JOYSKY_PAIRING_KEY),
    smtp_configured: typeof env.JOYSKY_SMTP_PASSWORD === 'string' && Boolean(env.JOYSKY_SMTP_PASSWORD),
    send_enabled: env.JOYSKY_SEND_ENABLED === 'true' && env.JOYSKY_RUN_MODE === 'send',
  };
}
// No public request can invoke this function. Only a separately approved scheduled trigger.
export async function runScheduled(env, io) {
  const ready = readiness(env);
  if (!ready.pairing_configured) return { state: 'disabled', code: 'PAIRING_NOT_CONFIGURED' };
  if (!['pairing_check', 'verify', 'send'].includes(env.JOYSKY_RUN_MODE)) return { state: 'disabled', code: 'WORKER_DISABLED' };
  if (env.JOYSKY_RUN_MODE === 'send' && (!ready.send_enabled || !ready.smtp_configured)) return { state: 'disabled', code: 'SEND_DISABLED' };
  if (env.JOYSKY_RUN_MODE === 'verify' && !ready.smtp_configured) return { state: 'disabled', code: 'SMTP_NOT_CONFIGURED' };
  let pairing;
  try { pairing = await rpc({ operation: 'pairing_check' }, env, io); }
  catch (error) { const message = error?.message ?? ''; const code = /^PLATFORM_HTTP_[0-9]{3}$/.test(message) || message === 'PLATFORM_RESPONSE_TOO_LARGE' ? message : /redirect/i.test(message) ? 'PLATFORM_REDIRECT_BLOCKED' : /illegal invocation/i.test(message) ? 'PLATFORM_ILLEGAL_INVOCATION' : error?.name === 'SyntaxError' ? 'PLATFORM_INVALID_JSON' : error?.name === 'TimeoutError' ? 'PLATFORM_TIMEOUT' : error?.name === 'TypeError' ? 'PLATFORM_TRANSPORT_TYPE_ERROR' : 'PAIRING_CHECK_FAILED'; return { state: 'blocked', code }; }
  if (pairing?.ok !== true || pairing?.paired !== true) return { state: 'blocked', code: 'PAIRING_NOT_VERIFIED' };
  if (env.JOYSKY_RUN_MODE === 'pairing_check') return { state: 'verified', code: 'PLATFORM_PAIRING_VERIFIED' };
  const smtp = io.smtp ?? smtpSession;
  if (env.JOYSKY_RUN_MODE === 'verify') return smtp(null, env.JOYSKY_SMTP_PASSWORD, io.connect, true);
  if (pairing.mail_enabled !== true) return { state: 'disabled', code: 'PLATFORM_MAIL_DISABLED' };
  let claim;
  // Never retry a claim: an ambiguous response may already have leased a job.
  try { claim = await rpc({ operation: 'claim' }, env, io); }
  catch { return { state: 'unknown', code: 'CLAIM_RESPONSE_UNKNOWN' }; }
  if (claim?.job === null) return { state: 'idle', code: 'NO_CONFIRMED_JOB' };
  const job = claim?.job;
  // Without an authenticated job/claim identifier, fail closed and submit nothing.
  if (!job || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(job.id) || !/^[0-9a-f]{64}$/.test(job.claim_token)) return { state: 'unknown', code: 'INVALID_CLAIM_RESPONSE' };
  let sendJob = job;
  let attachmentError = null;
  if (validJob(job) && job.sender === SENDER) {
    try {
      const fetched = await rpc({ operation: 'mail_assets', job_id: job.id, claim_token: job.claim_token }, env, io, 4000000);
      if (!fetched || fetched.ok !== true) attachmentError = 'ATTACHMENT_UNAVAILABLE';
      else sendJob = { ...job, text: fetched.text || job.body, html: fetched.html, card: fetched.card, brochure: fetched.brochure };
      if (!attachmentError && !validMailAssets(sendJob)) attachmentError = 'ATTACHMENT_UNAVAILABLE';
    } catch {
      attachmentError = 'ATTACHMENT_UNAVAILABLE';
    }
  }
  const outcome = attachmentError
    ? { state: 'failed', code: attachmentError }
    : validJob(sendJob) && sendJob.sender === SENDER
      ? await smtp(sendJob, env.JOYSKY_SMTP_PASSWORD, io.connect, false)
      : { state: 'failed', code: 'INVALID_OR_EXPIRED_JOB' };
  const report = { operation: 'report', job_id: job.id, claim_token: job.claim_token, state: outcome.state, code: outcome.code };
  // Retry only the same idempotent result, never the SMTP transaction or claim.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const saved = await rpc(report, env, io);
      if (saved.ok === true && saved.saved === true && saved.job?.id === job.id && saved.job?.state === outcome.state && saved.job?.code === outcome.code) return { ...outcome, report_saved: true };
    } catch { /* A lost report response must not cause another SMTP submission. */ }
  }
  return { state: 'unknown', code: 'REPORT_NOT_CONFIRMED', report_saved: false };
}

export default {
  fetch(request, env) {
    if (request.method !== 'GET' || new URL(request.url).pathname !== '/health') return Response.json({ error: 'NOT_FOUND' }, { status: 404 });
    const ready = readiness(env);
    return Response.json({ mode: env.JOYSKY_RUN_MODE ?? 'disabled', ...ready, sender: 'hebe@joy-sky.com.tw', smtp_host: 'www.hibox.hinet.net', smtp_port: 587, security: 'STARTTLS_REQUIRED' }, { headers: { 'Cache-Control': 'no-store' } });
  },
  async scheduled(_event, env) {
    const result = await runScheduled(env, {
      crypto, connect: (address, options) => connect(address, options),
      fetch: (request) => (env.WORKBENCH && typeof env.WORKBENCH.fetch === 'function' ? env.WORKBENCH.fetch(request) : fetch(request)),
    });
    // Only fixed, safe status codes. Never log messages, keys, passwords, or raw SMTP replies.
    console.info({ state: result.state, code: result.code, report_saved: result.report_saved ?? null });
  },
};
