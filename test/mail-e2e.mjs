/**
 * Local end-to-end check: workbench queue + modified mail worker RPC + stub SMTP.
 * Usage: node test/mail-e2e.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const BASE = process.env.WORKBENCH_URL || 'http://127.0.0.1:8787';
const PASSWORD = process.env.WORKBENCH_PASSWORD || 'local-test-password';
const PAIRING_KEY = process.env.JOYSKY_PAIRING_KEY;
const ACCESS_TOKEN = process.env.JOYSKY_SITE_ACCESS_TOKEN;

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

const prospectId = 'mail-e2e-' + Date.now().toString(36);
const created = await api('POST', '/api/prospects', {
  prospect_id: prospectId,
  company_legal_name: 'Mail E2E Co',
  country: 'United States',
  website: 'https://example.test/',
  contacts: [{ name: 'Ada Buyer', title: 'Purchasing', email: 'ada.buyer@example.test' }],
});
assert(created.status === 201, 'create prospect failed: ' + JSON.stringify(created));

const unconfirmed = await api('POST', '/api/prospects/' + prospectId + '/send', { confirm: false });
assert(unconfirmed.status === 400, 'send without confirm should fail');

const draft = await api('PUT', '/api/prospects/' + prospectId + '/draft', {
  contact_name: 'Ada Buyer',
  contact_email: 'ada.buyer@example.test',
  recipient: 'ada.buyer@example.test',
  subject: 'JoySky precision parts for Mail E2E Co',
  body_en: [
    'Hello,',
    '',
    'Good day! This is Grace from JoySky Precision in Taiwan, a manufacturer of custom CNC-turned and milled components.',
    '',
    'We work with aluminum, brass, stainless steel, steel, and plastics.',
    '',
    'We would be happy to support your upcoming projects or serve as an additional source for existing components.',
    '',
    '▶ Discover JoySky Precision in 48 seconds',
    'https://drive.google.com/file/d/12vuoQQsUPfkLKf_8ocy70TlwRrYcvWXp/view?usp=sharing',
    '',
    "If you're considering a second source for your machined components, I'd be happy to review your drawings and provide a quotation.",
    '',
    'Best regards,',
    'Grace',
    'JoySky Precision Co., Ltd',
    'Address: No. 636, Huanqiu Rd., Luzhu Dist., Kaohsiung City 821, Taiwan',
    'Tel: +886-7-697-0999 ext:3115',
    'Fax: +886-7-697-5353',
    'Email: joysky@joy-sky.com.tw',
    'http://www.joy-sky.com.tw',
  ].join('\n'),
  body_zh: '內部備註，不應寄出',
});
assert(draft.status === 200, 'save draft failed: ' + JSON.stringify(draft));

const queued = await api('POST', '/api/prospects/' + prospectId + '/send', { confirm: true });
assert(queued.status === 201, 'confirm send failed: ' + JSON.stringify(queued));
assert(queued.data.job.state === 'queued', 'job should be queued');

const duplicate = await api('POST', '/api/prospects/' + prospectId + '/send', { confirm: true });
assert(duplicate.status === 409, 'duplicate send should be rejected');

let smtpCalls = 0;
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
    smtpCalls += 1;
    assert(job.recipient === 'ada.buyer@example.test', 'claimed recipient mismatch');
    assert(job.sender === 'hebe@joy-sky.com.tw', 'claimed sender mismatch');
    assert(job.body.includes('second source for your machined components'), 'claimed body mismatch');
    assert(!String(job.body).includes('內部備註'), 'Chinese note must not be sent');
    return { state: 'accepted', code: 'SMTP_ACCEPTED' };
  },
};

const first = await worker.runScheduled(env, io);
assert(first.state === 'accepted' && first.report_saved === true, 'first scheduled send failed: ' + JSON.stringify(first));
assert(smtpCalls === 1, 'SMTP stub should run once');

const history = await api('GET', '/api/prospects/' + prospectId + '/draft');
assert(history.data.sends[0].state === 'sent', 'workbench should show sent');
assert(history.data.sends[0].code === 'SMTP_ACCEPTED', 'workbench should store SMTP code');

const second = await worker.runScheduled(env, io);
assert(second.state === 'idle' && second.code === 'NO_CONFIRMED_JOB', 'second claim should be idle: ' + JSON.stringify(second));
assert(smtpCalls === 1, 'idle run must not send again');

const duplicateAfter = await api('POST', '/api/prospects/' + prospectId + '/send', { confirm: true });
assert(duplicateAfter.status === 409, 'duplicate send after sent should be rejected');

const unsigned = await fetch(BASE + '/api/mail-worker', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ operation: 'pairing_check' }),
});
assert(unsigned.status === 401, 'unsigned mail RPC should be rejected');

console.log(JSON.stringify({
  ok: true,
  prospect_id: prospectId,
  job_id: queued.data.job.id,
  first,
  second,
  smtpCalls,
}, null, 2));
