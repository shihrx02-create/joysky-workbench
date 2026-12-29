/**
 * Local HTML mail check: card preview assets, confirm-send, MIME, brochure, BCC.
 * Usage: node test/mail-photo-e2e.mjs
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const BASE = process.env.WORKBENCH_URL || 'http://127.0.0.1:8787';
const PASSWORD = process.env.WORKBENCH_PASSWORD || 'local-test-password';
const PAIRING_KEY = process.env.JOYSKY_PAIRING_KEY;
const ACCESS_TOKEN = process.env.JOYSKY_SITE_ACCESS_TOKEN;
const ARTIFACT = process.env.PHOTO_EML_PATH || '/opt/cursor/artifacts/joysky-html-mail.eml';
const SAMPLE = new URL('../docs/sample.eml', import.meta.url);

if (!PAIRING_KEY || !ACCESS_TOKEN) {
  throw new Error('JOYSKY_PAIRING_KEY and JOYSKY_SITE_ACCESS_TOKEN are required');
}

async function api(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Workbench-Key': PASSWORD },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

async function loadMailWorker() {
  const src = readFileSync(new URL('../mail-worker/worker.js', import.meta.url), 'utf8')
    .replace("import { connect } from 'cloudflare:sockets';", 'const connect = () => { throw new Error("SMTP sockets are stubbed in this test"); };');
  const tmp = new URL('../mail-worker/.worker-test.mjs', import.meta.url);
  writeFileSync(tmp, src);
  return import(pathToFileURL(tmp.pathname).href + '?t=' + Date.now());
}

function splitMultipart(raw, boundary) {
  return raw.split('--' + boundary).slice(1).filter(part => !part.startsWith('--'));
}

function partBody(part) {
  const split = part.indexOf('\r\n\r\n');
  assert(split > 0, 'MIME part missing header break');
  return { header: part.slice(0, split), body: part.slice(split + 4) };
}

function parseEml(raw) {
  const split = raw.indexOf('\r\n\r\n');
  assert(split > 0, 'eml missing header break');
  const header = raw.slice(0, split);
  assert(/^From: Grace <hebe@joy-sky\.com\.tw>\r?$/m.test(header), 'From header should show Grace');
  const mixed = (header.match(/boundary="([^"]+)"/) || [])[1];
  assert(/multipart\/mixed/i.test(header) && mixed, 'expected multipart/mixed');
  const mixedParts = splitMultipart(raw.slice(split + 4), mixed);
  assert(mixedParts.length === 2, 'expected related part and pdf part, got ' + mixedParts.length);

  const related = partBody(mixedParts[0]);
  const relatedBoundary = (related.header.match(/boundary="([^"]+)"/) || [])[1];
  assert(/multipart\/related/i.test(related.header) && relatedBoundary, 'expected multipart/related');
  const relatedParts = splitMultipart(related.body, relatedBoundary);
  assert(relatedParts.length === 2, 'expected alternative part and inline image');

  const alternative = partBody(relatedParts[0]);
  const altBoundary = (alternative.header.match(/boundary="([^"]+)"/) || [])[1];
  assert(/multipart\/alternative/i.test(alternative.header) && altBoundary, 'expected multipart/alternative');
  const altParts = splitMultipart(alternative.body, altBoundary);
  assert(altParts.length === 2, 'expected plain and html parts');
  assert(/Content-Type:\s*text\/plain;\s*charset=UTF-8/i.test(altParts[0]), 'plain part missing');
  assert(/Content-Type:\s*text\/html;\s*charset=UTF-8/i.test(altParts[1]), 'html part missing');

  const text = Buffer.from(partBody(altParts[0]).body.replace(/\s+/g, ''), 'base64').toString('utf8');
  const html = Buffer.from(partBody(altParts[1]).body.replace(/\s+/g, ''), 'base64').toString('utf8');
  assert(text.includes('▶ Discover JoySky Precision in 48 seconds: https://drive.google.com/file/d/12vuoQQsUPfkLKf_8ocy70TlwRrYcvWXp/view?usp=sharing'), 'plain text missing inline video URL');
  assert(!text.split(/\r?\n/).includes('https://drive.google.com/file/d/12vuoQQsUPfkLKf_8ocy70TlwRrYcvWXp/view?usp=sharing'), 'plain text should not keep the video URL on its own line');
  assert(!text.includes('The attached photo shows'), 'plain text still has photo sentence');

  const image = partBody(relatedParts[1]);
  const cid = (image.header.match(/Content-ID:\s*<([^>]+)>/i) || [])[1];
  assert(cid, 'inline image missing Content-ID');
  assert(html.includes('cid:' + cid), 'HTML CID does not match inline image');
  assert(html.includes('JoySky Precision – selected CNC components'), 'HTML missing card alt text');
  assert(html.includes('href="https://drive.google.com/file/d/12vuoQQsUPfkLKf_8ocy70TlwRrYcvWXp/view?usp=sharing"'), 'HTML missing video hyperlink');
  assert(!html.includes('>https://drive.google.com/file/d/12vuoQQsUPfkLKf_8ocy70TlwRrYcvWXp/view?usp=sharing<'), 'HTML should not show the raw video URL');
  assert(html.includes('font-weight:bold') && html.includes('font-size:15px') && html.includes('color:#1a5fb4'), 'HTML video link should be bold, 15px, brand blue');
  const videoAt = html.indexOf('▶ Discover JoySky Precision in 48 seconds');
  const cardAt = html.indexOf('cid:' + cid);
  const closingAt = html.indexOf("If you're considering a second source for your machined components");
  const signAt = html.indexOf('Best regards,');
  assert(videoAt >= 0 && cardAt > videoAt && closingAt > cardAt && signAt > closingAt, 'HTML order should be video line, then card, then closing, then signature');
  const cardBlock = html.slice(html.lastIndexOf('<p', cardAt), html.indexOf('</p>', cardAt) + 4);
  assert(cardBlock.includes('<img') && !cardBlock.includes('<a '), 'card image must not be a link');
  const imageBytes = Buffer.from(image.body.replace(/\s+/g, ''), 'base64');
  assert(imageBytes[0] === 0xff && imageBytes[1] === 0xd8, 'inline card is not JPEG');
  assert(imageBytes.length > 1000 && imageBytes.length < 300 * 1024, 'card size out of range: ' + imageBytes.length);

  const pdf = partBody(mixedParts[1]);
  assert(/Content-Type:\s*application\/pdf/i.test(pdf.header), 'pdf part missing');
  assert(/filename="JoySky_Capabilities\.pdf"/.test(pdf.header), 'brochure filename mismatch');
  const pdfBytes = Buffer.from(pdf.body.replace(/\s+/g, ''), 'base64');
  assert(pdfBytes.slice(0, 4).toString() === '%PDF', 'brochure is not a PDF');
  const longLine = pdf.body.split('\r\n').find(line => line.length > 76);
  assert(!longLine, 'base64 line longer than 76 characters');

  return { text, html, cid, imageBytes: imageBytes.length, pdfBytes: pdfBytes.length };
}

function smtpSocket(log) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let controller;
  let pending = '';
  let authStep = 0;
  let inData = false;
  const readable = new ReadableStream({ start(c) { controller = c; } });
  const reply = (text) => controller.enqueue(encoder.encode(text));
  const writable = new WritableStream({
    write(chunk) {
      pending += decoder.decode(chunk, { stream: true });
      while (pending.includes('\r\n')) {
        const index = pending.indexOf('\r\n');
        const line = pending.slice(0, index);
        pending = pending.slice(index + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            reply('250 accepted\r\n');
          }
          continue;
        }
        log.push(line);
        if (line.startsWith('EHLO')) reply('250-localhost\r\n250-STARTTLS\r\n250 AUTH LOGIN\r\n');
        else if (line === 'STARTTLS') reply('220 ready\r\n');
        else if (line === 'AUTH LOGIN') { authStep = 1; reply('334 VXNlcm5hbWU6\r\n'); }
        else if (authStep === 1) { authStep = 2; reply('334 UGFzc3dvcmQ6\r\n'); }
        else if (authStep === 2) { authStep = 3; reply('235 ok\r\n'); }
        else if (line.startsWith('MAIL FROM') || line.startsWith('RCPT TO')) reply('250 ok\r\n');
        else if (line === 'DATA') { inData = true; reply('354 go\r\n'); }
      }
    },
  });
  const socket = {
    opened: Promise.resolve(),
    closed: Promise.resolve(),
    readable,
    writable,
    startTls() { return socket; },
    close() { return Promise.resolve(); },
  };
  reply('220 localhost\r\n');
  return socket;
}

const worker = await loadMailWorker();
const drainEnv = {
  JOYSKY_PAIRING_KEY: PAIRING_KEY,
  JOYSKY_SITE_ACCESS_TOKEN: ACCESS_TOKEN,
  JOYSKY_SMTP_PASSWORD: 'stub-password',
  JOYSKY_RUN_MODE: 'send',
  JOYSKY_SEND_ENABLED: 'true',
  JOYSKY_PLATFORM: BASE,
};
const drainIo = {
  crypto,
  connect: () => { throw new Error('connect should not be used'); },
  fetch: (request) => fetch(request),
  smtp: async () => ({ state: 'accepted', code: 'SMTP_ACCEPTED' }),
};
for (let i = 0; i < 20; i++) {
  const drained = await worker.runScheduled(drainEnv, drainIo);
  if (drained.state === 'idle') break;
  assert(drained.report_saved === true, 'failed to drain leftover job: ' + JSON.stringify(drained));
}

const cardRes = await fetch(BASE + '/mail-assets/joysky-selected-components.jpg');
assert(cardRes.ok, 'card image should be served');
const pdfRes = await fetch(BASE + '/mail-assets/JoySky_Capabilities.pdf');
assert(pdfRes.ok, 'brochure PDF should be served');

const prospectId = 'mail-html-' + Date.now().toString(36);
const created = await api('POST', '/api/prospects', {
  prospect_id: prospectId,
  company_legal_name: 'HTML Mail Co',
  country: 'United States',
  website: 'https://example.test/',
  product_name: 'brass threaded fitting',
  part_name: 'hex fitting',
  contacts: [{ name: 'Ada Buyer', title: 'Purchasing', email: 'ada.photo@example.test' }],
  review_status: 'pending',
});
assert(created.status === 201, 'create prospect failed: ' + JSON.stringify(created));
assert((await api('PUT', '/api/prospects/' + prospectId, { review_status: 'approved' })).status === 200, 'approve failed');

let workspace = null;
for (let i = 0; i < 20; i++) {
  workspace = await api('GET', '/api/mail-workspace/' + prospectId);
  if (workspace.data.draft && workspace.data.draft.body_en) break;
  await new Promise(resolve => setTimeout(resolve, 250));
}
const draft = (workspace && workspace.data.draft) || {};
assert(draft.body_en && draft.body_en.includes("If you're considering a second source"), 'new draft closing missing');
assert(!draft.photo_id, 'draft should not auto-pick a photo');
assert(!String(draft.body_en).includes('The attached photo shows'), 'photo sentence should be absent');

const queued = await api('POST', '/api/prospects/' + prospectId + '/send', { confirm: true });
assert(queued.status === 201, 'confirm send failed: ' + JSON.stringify(queued));

let savedEml = '';
const env = {
  JOYSKY_PAIRING_KEY: PAIRING_KEY,
  JOYSKY_SITE_ACCESS_TOKEN: ACCESS_TOKEN,
  JOYSKY_SMTP_PASSWORD: 'stub-password',
  JOYSKY_RUN_MODE: 'send',
  JOYSKY_SEND_ENABLED: 'true',
  JOYSKY_PLATFORM: BASE,
};
const io = {
  crypto,
  connect: () => { throw new Error('connect should not be used'); },
  fetch: (request) => fetch(request),
  smtp: async (job) => {
    assert(job.card && job.card.base64 && job.brochure && job.brochure.base64, 'claimed job should include card and brochure');
    savedEml = worker.message(job);
    return { state: 'accepted', code: 'SMTP_ACCEPTED' };
  },
};

const sent = await worker.runScheduled(env, io);
assert(sent.state === 'accepted' && sent.report_saved === true, 'html send failed: ' + JSON.stringify(sent));
const parsed = parseEml(savedEml);
mkdirSync('/opt/cursor/artifacts', { recursive: true });
writeFileSync(ARTIFACT, savedEml);
writeFileSync(SAMPLE, savedEml);

const smtpLog = [];
const bccJob = {
  id: queued.data.job.id,
  claim_token: 'a'.repeat(64),
  sender: 'hebe@joy-sky.com.tw',
  recipient: 'ada.photo@example.test',
  version: 1,
  expires_at: Math.floor(Date.now() / 1000) + 600,
  subject: draft.subject,
  body: draft.body_en,
  text: draft.body_en,
  html: '<img src="cid:joysky-selected-components@joy-sky.com.tw" alt="JoySky Precision – selected CNC components">',
  card: {
    filename: 'joysky-selected-components.jpg',
    content_type: 'image/jpeg',
    content_id: 'joysky-selected-components@joy-sky.com.tw',
    base64: Buffer.from(await (await fetch(BASE + '/mail-assets/joysky-selected-components.jpg')).arrayBuffer()).toString('base64'),
  },
  brochure: {
    filename: 'JoySky_Capabilities.pdf',
    content_type: 'application/pdf',
    base64: Buffer.from(await (await fetch(BASE + '/mail-assets/JoySky_Capabilities.pdf')).arrayBuffer()).toString('base64'),
  },
};
const bccResult = await worker.smtpSession(bccJob, 'stub-password', () => smtpSocket(smtpLog));
assert(bccResult.state === 'accepted', 'SMTP stub session failed: ' + JSON.stringify(bccResult) + ' log=' + smtpLog.join(' | '));
assert(smtpLog.includes('RCPT TO:<ada.photo@example.test>'), 'recipient RCPT missing');
assert(smtpLog.includes('RCPT TO:<hebe@joy-sky.com.tw>'), 'BCC RCPT missing');
assert(!savedEml.toLowerCase().includes('\nbcc:'), 'BCC must stay envelope-only');

console.log(JSON.stringify({
  ok: true,
  prospect_id: prospectId,
  parsed,
  bcc: smtpLog.filter(line => line.startsWith('RCPT TO:')),
  eml: ARTIFACT,
  sample: 'docs/sample.eml',
}, null, 2));
