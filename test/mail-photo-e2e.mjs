/**
 * Local photo attachment check: draft photo, confirm-send, claim, MIME .eml.
 * Usage: node test/mail-photo-e2e.mjs
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const BASE = process.env.WORKBENCH_URL || 'http://127.0.0.1:8787';
const PASSWORD = process.env.WORKBENCH_PASSWORD || 'local-test-password';
const PAIRING_KEY = process.env.JOYSKY_PAIRING_KEY;
const ACCESS_TOKEN = process.env.JOYSKY_SITE_ACCESS_TOKEN;
const ARTIFACT = process.env.PHOTO_EML_PATH || '/opt/cursor/artifacts/joysky-photo-attachment.eml';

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

function parseEml(raw) {
  const split = raw.indexOf('\r\n\r\n');
  assert(split > 0, 'eml missing header break');
  const header = raw.slice(0, split);
  const body = raw.slice(split + 4);
  const type = (header.match(/^Content-Type:\s*(.+)$/mi) || [])[1] || '';
  const boundary = (type.match(/boundary="([^"]+)"/) || [])[1];
  assert(/multipart\/mixed/i.test(type) && boundary, 'expected multipart/mixed');
  const parts = body.split('--' + boundary).slice(1).filter(part => !part.startsWith('--'));
  assert(parts.length === 2, 'expected text part and image part, got ' + parts.length);
  const textPart = parts[0];
  const imagePart = parts[1];
  assert(/Content-Type:\s*text\/plain;\s*charset=UTF-8/i.test(textPart), 'text part missing');
  assert(/Content-Type:\s*image\/jpeg/i.test(imagePart), 'image part missing');
  assert(/Content-Disposition:\s*attachment;\s*filename="[^"]+\.jpg"/i.test(imagePart), 'filename missing');
  const imageB64 = imagePart.split('\r\n\r\n')[1].replace(/\s+/g, '');
  const image = Buffer.from(imageB64, 'base64');
  assert(image[0] === 0xff && image[1] === 0xd8, 'attachment is not JPEG');
  assert(image.length > 1000 && image.length < 300 * 1024, 'attachment size out of range: ' + image.length);
  const textB64 = textPart.split('\r\n\r\n')[1].replace(/\s+/g, '');
  const text = Buffer.from(textB64, 'base64').toString('utf8');
  assert(text.includes('The attached photo shows a few examples of our machining work.'), 'sent body missing photo sentence');
  return { text, imageBytes: image.length, filename: (imagePart.match(/filename="([^"]+)"/) || [])[1] };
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

const prospectId = 'mail-photo-' + Date.now().toString(36);
const created = await api('POST', '/api/prospects', {
  prospect_id: prospectId,
  company_legal_name: 'Photo E2E Co',
  country: 'United States',
  website: 'https://example.test/',
  product_name: 'brass threaded fitting',
  part_name: 'hex fitting',
  confirmed_material: 'brass',
  why_fit_zh: '需要黃銅螺紋接頭車削',
  contacts: [{ name: 'Ada Buyer', title: 'Purchasing', email: 'ada.photo@example.test' }],
  review_status: 'pending',
});
assert(created.status === 201, 'create prospect failed: ' + JSON.stringify(created));

const approved = await api('PUT', '/api/prospects/' + prospectId, { review_status: 'approved' });
assert(approved.status === 200, 'approve failed: ' + JSON.stringify(approved));

let workspace = null;
for (let i = 0; i < 20; i++) {
  workspace = await api('GET', '/api/mail-workspace/' + prospectId);
  if (workspace.data.draft && workspace.data.draft.body_en) break;
  await new Promise(resolve => setTimeout(resolve, 250));
}
assert(workspace && workspace.status === 200, 'workspace load failed: ' + JSON.stringify(workspace));
const draft = workspace.data.draft || {};
assert(draft.photo_id, 'draft should auto-pick a JoySky photo');
assert(draft.photo && draft.photo.url, 'draft should include photo url');
assert(String(draft.body_en).includes('The attached photo shows a few examples of our machining work.'), 'EN photo sentence missing');
assert(String(draft.body_zh).includes('附圖展示我們加工過的例子。'), 'ZH photo sentence missing');
assert(/brass|黃銅/.test(draft.photo_reason || '') || /黃銅|螺紋|接頭/.test((draft.photo && draft.photo.title_zh) || ''), 'photo should relate to brass fitting: ' + draft.photo_id + ' ' + draft.photo_reason);

const photoRes = await fetch(BASE + draft.photo.url);
assert(photoRes.ok, 'photo asset should be served');
assert((photoRes.headers.get('content-type') || '').includes('image/jpeg'), 'photo content type');

const queued = await api('POST', '/api/prospects/' + prospectId + '/send', { confirm: true });
assert(queued.status === 201, 'confirm send failed: ' + JSON.stringify(queued));

let savedEml = '';
let claimedAttachment = null;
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
    assert(job.attachment && job.attachment.base64, 'claimed job should include fetched photo');
    claimedAttachment = { filename: job.attachment.filename, bytes: job.attachment.bytes };
    savedEml = worker.message(job);
    return { state: 'accepted', code: 'SMTP_ACCEPTED' };
  },
};

const sent = await worker.runScheduled(env, io);
assert(sent.state === 'accepted' && sent.report_saved === true, 'photo send failed: ' + JSON.stringify(sent));
assert(savedEml.includes('multipart/mixed'), 'MIME message should be multipart');
const parsed = parseEml(savedEml);
mkdirSync('/opt/cursor/artifacts', { recursive: true });
writeFileSync(ARTIFACT, savedEml);

const plain = worker.message({
  id: queued.data.job.id,
  claim_token: 'a'.repeat(64),
  sender: 'hebe@joy-sky.com.tw',
  recipient: 'ada.photo@example.test',
  version: 1,
  expires_at: Math.floor(Date.now() / 1000) + 600,
  subject: 'Plain text still works',
  body: 'Hello,\n\nPlain text body.\n',
});
assert(plain.includes('Content-Type: text/plain; charset=UTF-8'), 'plain text MIME changed');
assert(!plain.includes('multipart/mixed'), 'plain text job must stay plain');

console.log(JSON.stringify({
  ok: true,
  prospect_id: prospectId,
  photo_id: draft.photo_id,
  photo_reason: draft.photo_reason,
  claimedAttachment,
  parsed,
  eml: ARTIFACT,
}, null, 2));
