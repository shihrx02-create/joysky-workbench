/**
 * Workbench mail drafts, send queue, and mail-worker RPC.
 * Protocol matches joysky-confirmed-mail: HMAC joysky-worker-v1 + access token.
 */
import { generateDraftContent, restrictedReason, validateDraft, pickContact } from './draft.js';
const MAIL_PATH = '/api/mail-worker';
const SENDER = 'hebe@joy-sky.com.tw';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HEX64 = /^[0-9a-f]{64}$/;
const encoder = new TextEncoder();
const LEASE_SECONDS = 600;
const MAX_SKEW_SECONDS = 300;
const ACTIVE_SEND_STATES = ['queued', 'claimed', 'sent', 'unknown'];

let schemaReady = false;
let schemaPromise = null;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function hex(bytes) {
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(text) {
  return hex(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
}

async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(text)));
}

function timingSafeEqual(a, b) {
  const aa = encoder.encode(String(a || ''));
  const bb = encoder.encode(String(b || ''));
  if (aa.length !== bb.length) return false;
  if (crypto.subtle.timingSafeEqual) return crypto.subtle.timingSafeEqual(aa, bb);
  let out = 0;
  for (let i = 0; i < aa.length; i++) out |= aa[i] ^ bb[i];
  return out === 0;
}

export function validRecipient(value) {
  if (typeof value !== 'string' || value.length > 254 || value !== value.trim() || value.includes('..')) return false;
  const parts = value.split('@');
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  if (!local || local.length > 64 || local.startsWith('.') || local.endsWith('.') || !/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) return false;
  const labels = domain.split('.');
  return labels.length >= 2 && /^[A-Za-z]{2,63}$/.test(labels.at(-1)) && labels.every(label => label.length >= 1 && label.length <= 63 && /^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?$/.test(label));
}

export function validSubject(subject) {
  return typeof subject === 'string' && subject.trim().length > 0 && subject.length <= 200 && !/[\r\n\u0000-\u001f\u007f]/.test(subject);
}

export function validBody(body) {
  return typeof body === 'string' && body.trim().length > 0 && body.length <= 20000 && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(body);
}

async function addMissingDraftColumns(db) {
  const { results } = await db.prepare('PRAGMA table_info(drafts)').all();
  const have = new Set((results || []).map(row => row.name));
  const needed = [
    ['contact_name', 'TEXT'],
    ['contact_email', 'TEXT'],
    ['recipient', 'TEXT'],
    ['version', 'INTEGER DEFAULT 1'],
    ['generated_by', 'TEXT'],
    ['skip_reason', 'TEXT'],
  ];
  for (const [column, decl] of needed) {
    if (!have.has(column)) {
      await db.prepare('ALTER TABLE drafts ADD COLUMN ' + column + ' ' + decl).run();
    }
  }
}

async function initMailSchema(db) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS drafts (
      prospect_id TEXT PRIMARY KEY,
      subject TEXT,
      body_en TEXT,
      body_zh TEXT,
      photos TEXT,
      contact_name TEXT,
      contact_email TEXT,
      recipient TEXT,
      version INTEGER DEFAULT 1,
      updated_at TEXT
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS mail_jobs (
      id TEXT PRIMARY KEY,
      prospect_id TEXT NOT NULL,
      draft_version INTEGER NOT NULL,
      sender TEXT NOT NULL,
      recipient TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      state TEXT NOT NULL,
      code TEXT,
      claim_token TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      expires_at INTEGER,
      created_at TEXT NOT NULL,
      claimed_at TEXT,
      reported_at TEXT,
      confirmed_at TEXT NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS mail_nonces (
      nonce TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL
    )`),
    db.prepare('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_mail_jobs_state ON mail_jobs(state, created_at)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_mail_jobs_prospect ON mail_jobs(prospect_id, created_at)'),
  ]);
  await addMissingDraftColumns(db);
}

export async function ensureMailSchema(db) {
  if (schemaReady) return;
  if (!schemaPromise) {
    schemaPromise = initMailSchema(db).then(() => {
      schemaReady = true;
    }).catch(err => {
      schemaPromise = null;
      throw err;
    });
  }
  await schemaPromise;
}

function draftFingerprint(recipient, subject, body) {
  return [recipient || '', subject || '', body || ''].join('\n');
}

async function getDraft(db, prospectId) {
  return db.prepare('SELECT * FROM drafts WHERE prospect_id = ?').bind(prospectId).first();
}

async function listJobs(db, prospectId) {
  const { results } = await db.prepare(
    'SELECT id, prospect_id, draft_version, sender, recipient, subject, state, code, version, expires_at, created_at, claimed_at, reported_at, confirmed_at FROM mail_jobs WHERE prospect_id = ? ORDER BY created_at DESC'
  ).bind(prospectId).all();
  return results || [];
}

function publicJob(row) {
  if (!row) return null;
  return {
    id: row.id,
    prospect_id: row.prospect_id,
    draft_version: row.draft_version,
    sender: row.sender,
    recipient: row.recipient,
    subject: row.subject,
    state: row.state,
    code: row.code,
    version: row.version,
    expires_at: row.expires_at,
    created_at: row.created_at,
    claimed_at: row.claimed_at,
    reported_at: row.reported_at,
    confirmed_at: row.confirmed_at,
  };
}

export async function handleDraftApi(request, env, prospectId) {
  await ensureMailSchema(env.DB);
  const prospect = await env.DB.prepare('SELECT prospect_id, contacts FROM prospects WHERE prospect_id = ?').bind(prospectId).first();
  if (!prospect) return json({ error: 'Not found' }, 404);

  if (request.method === 'GET') {
    const draft = await getDraft(env.DB, prospectId);
    const jobs = await listJobs(env.DB, prospectId);
    return json({ draft: draft || null, sends: jobs.map(publicJob) });
  }

  if (request.method === 'PUT') {
    const body = await request.json();
    const recipient = String(body.recipient || body.contact_email || '').trim();
    const subject = String(body.subject || '');
    const bodyEn = String(body.body_en || '');
    const bodyZh = body.body_zh == null ? '' : String(body.body_zh);
    if (recipient && !validRecipient(recipient)) return json({ error: '收件者 Email 格式不正確' }, 400);
    if (subject && !validSubject(subject)) return json({ error: '主旨不可空白、不可換行，且最多 200 字' }, 400);
    if (bodyEn && !validBody(bodyEn)) return json({ error: '英文正文不可空白，且最多 20000 字' }, 400);
    const existing = await getDraft(env.DB, prospectId);
    const version = existing ? (Number(existing.version) || 1) + 1 : 1;
    const now = new Date().toISOString();
    await env.DB.prepare(`
      INSERT INTO drafts (prospect_id, subject, body_en, body_zh, photos, contact_name, contact_email, recipient, version, generated_by, skip_reason, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(prospect_id) DO UPDATE SET
        subject=excluded.subject, body_en=excluded.body_en, body_zh=excluded.body_zh,
        contact_name=excluded.contact_name, contact_email=excluded.contact_email,
        recipient=excluded.recipient, version=excluded.version, generated_by=excluded.generated_by,
        skip_reason=excluded.skip_reason, updated_at=excluded.updated_at
    `).bind(
      prospectId, subject, bodyEn, bodyZh, existing ? existing.photos : null,
      body.contact_name || null, recipient || null, recipient || null, version, 'manual', null, now
    ).run();
    const draft = await getDraft(env.DB, prospectId);
    return json({ draft, sends: (await listJobs(env.DB, prospectId)).map(publicJob) });
  }

  return json({ error: 'Method not allowed' }, 405);
}

export async function handleSendApi(request, env, prospectId) {
  await ensureMailSchema(env.DB);
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const body = await request.json();
  if (body.confirm !== true) return json({ error: '必須明確確認後才會排入寄送' }, 400);

  const prospect = await env.DB.prepare('SELECT prospect_id FROM prospects WHERE prospect_id = ?').bind(prospectId).first();
  if (!prospect) return json({ error: 'Not found' }, 404);
  const draft = await getDraft(env.DB, prospectId);
  if (!draft) return json({ error: '請先儲存草稿' }, 400);

  const recipient = String(draft.recipient || draft.contact_email || '').trim();
  const subject = String(draft.subject || '');
  const mailBody = String(draft.body_en || '');
  if (!validRecipient(recipient)) return json({ error: '收件者 Email 格式不正確' }, 400);
  if (!validSubject(subject)) return json({ error: '主旨不可空白、不可換行，且最多 200 字' }, 400);
  if (!validBody(mailBody)) return json({ error: '英文正文不可空白，且最多 20000 字' }, 400);

  const fingerprint = draftFingerprint(recipient, subject, mailBody);
  const { results: existing } = await env.DB.prepare(
    'SELECT id, state, recipient, subject, body FROM mail_jobs WHERE prospect_id = ?'
  ).bind(prospectId).all();
  const duplicate = (existing || []).find(job =>
    ACTIVE_SEND_STATES.includes(job.state) && draftFingerprint(job.recipient, job.subject, job.body) === fingerprint
  );
  if (duplicate) {
    return json({ error: '這份草稿已排入或寄出，不能重複寄送', job: publicJob(duplicate) }, 409);
  }
  const inflight = (existing || []).find(job => job.state === 'queued' || job.state === 'claimed');
  if (inflight) {
    return json({ error: '這家公司已有進行中的寄送工作', job: publicJob(inflight) }, 409);
  }

  const now = new Date().toISOString();
  const job = {
    id: crypto.randomUUID(),
    prospect_id: prospectId,
    draft_version: Number(draft.version) || 1,
    sender: SENDER,
    recipient,
    subject,
    body: mailBody,
    state: 'queued',
    code: 'QUEUED',
    version: 1,
    created_at: now,
    confirmed_at: now,
  };
  await env.DB.prepare(`
    INSERT INTO mail_jobs (
      id, prospect_id, draft_version, sender, recipient, subject, body, state, code,
      claim_token, version, expires_at, created_at, claimed_at, reported_at, confirmed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, NULL, NULL, ?)
  `).bind(
    job.id, job.prospect_id, job.draft_version, job.sender, job.recipient, job.subject, job.body,
    job.state, job.code, job.version, job.created_at, job.confirmed_at
  ).run();
  return json({ ok: true, job: publicJob(job), sends: (await listJobs(env.DB, prospectId)).map(publicJob) }, 201);
}

function accessTokenFrom(request) {
  const sites = request.headers.get('OAI-Sites-Authorization') || '';
  if (sites.startsWith('Bearer ')) return sites.slice(7);
  const auth = request.headers.get('Authorization') || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7);
  return request.headers.get('X-Joysky-Access-Token') || '';
}

async function verifyMailWorkerAuth(request, env, rawBody) {
  const pairingKey = env.JOYSKY_PAIRING_KEY;
  const accessToken = env.JOYSKY_SITE_ACCESS_TOKEN;
  if (!pairingKey || !HEX64.test(pairingKey) || !accessToken) {
    return { ok: false, status: 503, error: 'MAIL_WORKER_SECRETS_NOT_CONFIGURED' };
  }
  if (!timingSafeEqual(accessTokenFrom(request), accessToken)) {
    return { ok: false, status: 401, error: 'WORKER_AUTH_FAILED' };
  }
  const timestamp = request.headers.get('x-joysky-timestamp') || '';
  const nonce = request.headers.get('x-joysky-nonce') || '';
  const signature = request.headers.get('x-joysky-signature') || '';
  if (!/^[0-9]{10,12}$/.test(timestamp) || !nonce || !HEX64.test(signature)) {
    return { ok: false, status: 401, error: 'WORKER_AUTH_FAILED' };
  }
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(timestamp)) > MAX_SKEW_SECONDS) {
    return { ok: false, status: 401, error: 'WORKER_AUTH_FAILED' };
  }
  const hash = await sha256Hex(rawBody);
  const expected = await hmacHex(pairingKey, `joysky-worker-v1\nPOST\n${MAIL_PATH}\n${timestamp}\n${nonce}\n${hash}`);
  if (!timingSafeEqual(signature, expected)) {
    return { ok: false, status: 401, error: 'WORKER_AUTH_FAILED' };
  }
  try {
    await env.DB.prepare('INSERT INTO mail_nonces (nonce, created_at) VALUES (?, ?)').bind(nonce, now).run();
  } catch {
    return { ok: false, status: 401, error: 'WORKER_AUTH_FAILED' };
  }
  await env.DB.prepare('DELETE FROM mail_nonces WHERE created_at < ?').bind(now - 86400).run();
  return { ok: true };
}

function mailEnabled(env) {
  if (env.JOYSKY_MAIL_ENABLED === 'false') return false;
  return true;
}

async function expireStaleClaims(db, now) {
  await db.prepare(
    "UPDATE mail_jobs SET state='unknown', code='CLAIM_LEASE_EXPIRED', reported_at=? WHERE state='claimed' AND expires_at IS NOT NULL AND expires_at < ?"
  ).bind(new Date().toISOString(), now).run();
}

async function claimJob(db) {
  const now = Math.floor(Date.now() / 1000);
  await expireStaleClaims(db, now);
  const next = await db.prepare(
    "SELECT id FROM mail_jobs WHERE state='queued' ORDER BY created_at ASC LIMIT 1"
  ).first();
  if (!next) return { job: null };
  const claimToken = hex(crypto.getRandomValues(new Uint8Array(32)));
  const expires = now + LEASE_SECONDS;
  const claimedAt = new Date().toISOString();
  const result = await db.prepare(
    "UPDATE mail_jobs SET state='claimed', claim_token=?, expires_at=?, claimed_at=?, code='CLAIMED' WHERE id=? AND state='queued'"
  ).bind(claimToken, expires, claimedAt, next.id).run();
  if (!result.meta || result.meta.changes !== 1) return { job: null };
  const row = await db.prepare('SELECT * FROM mail_jobs WHERE id = ?').bind(next.id).first();
  return {
    job: {
      id: row.id,
      claim_token: row.claim_token,
      sender: row.sender,
      recipient: row.recipient,
      version: row.version,
      expires_at: row.expires_at,
      subject: row.subject,
      body: row.body,
    },
  };
}

function mapReportState(state) {
  if (state === 'accepted') return 'sent';
  if (state === 'failed' || state === 'unknown' || state === 'sent') return state;
  return null;
}

async function reportJob(db, body) {
  const jobId = body.job_id;
  const claimToken = body.claim_token;
  const mapped = mapReportState(body.state);
  const code = typeof body.code === 'string' ? body.code : '';
  if (!UUID_V4.test(jobId || '') || !HEX64.test(claimToken || '') || !mapped || !code) {
    return json({ ok: false, error: 'INVALID_REPORT' }, 400);
  }
  const row = await db.prepare('SELECT * FROM mail_jobs WHERE id = ?').bind(jobId).first();
  if (!row || row.claim_token !== claimToken) return json({ ok: false, error: 'CLAIM_MISMATCH' }, 409);

  if (row.state === 'sent' || row.state === 'failed' || row.state === 'unknown') {
    if (row.state === mapped && row.code === code) {
      return json({ ok: true, saved: true, job: { id: row.id, state: body.state === 'accepted' ? 'accepted' : row.state, code: row.code } });
    }
    return json({ ok: false, error: 'ALREADY_REPORTED', job: { id: row.id, state: row.state, code: row.code } }, 409);
  }
  if (row.state !== 'claimed') return json({ ok: false, error: 'NOT_CLAIMED' }, 409);

  const reportedAt = new Date().toISOString();
  const result = await db.prepare(
    "UPDATE mail_jobs SET state=?, code=?, reported_at=? WHERE id=? AND claim_token=? AND state='claimed'"
  ).bind(mapped, code, reportedAt, jobId, claimToken).run();
  if (!result.meta || result.meta.changes !== 1) {
    const again = await db.prepare('SELECT * FROM mail_jobs WHERE id = ?').bind(jobId).first();
    if (again && again.state === mapped && again.code === code) {
      return json({ ok: true, saved: true, job: { id: again.id, state: body.state === 'accepted' ? 'accepted' : again.state, code: again.code } });
    }
    return json({ ok: false, error: 'REPORT_CONFLICT' }, 409);
  }
  return json({
    ok: true,
    saved: true,
    job: { id: jobId, state: body.state === 'accepted' ? 'accepted' : mapped, code },
  });
}

export async function handleMailWorkerRpc(request, env) {
  if (request.method !== 'POST') return json({ error: 'NOT_FOUND' }, 405);
  await ensureMailSchema(env.DB);
  const rawBody = await request.text();
  const auth = await verifyMailWorkerAuth(request, env, rawBody);
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  let body;
  try { body = JSON.parse(rawBody); } catch { return json({ error: 'INVALID_JSON' }, 400); }
  const operation = body && body.operation;

  if (operation === 'pairing_check') {
    return json({ ok: true, paired: true, mail_enabled: mailEnabled(env) });
  }
  if (operation === 'claim') {
    if (!mailEnabled(env)) return json({ ok: true, job: null, mail_enabled: false });
    return json({ ok: true, ...(await claimJob(env.DB)) });
  }
  if (operation === 'report') {
    return reportJob(env.DB, body);
  }
  return json({ error: 'UNKNOWN_OPERATION' }, 400);
}

function parseProspect(row) {
  if (!row) return null;
  const parse = (value, fallback) => {
    if (value == null || value === '') return fallback;
    if (typeof value !== 'string') return value;
    try { return JSON.parse(value); } catch { return fallback; }
  };
  return {
    ...row,
    contacts: parse(row.contacts, []),
    dedupe: parse(row.dedupe, {}),
  };
}

function draftExists(draft) {
  return Boolean(draft && (draft.subject || draft.body_en || draft.skip_reason));
}

function workspaceStatus(draft, job) {
  if (draft && draft.skip_reason) return 'skipped';
  if (job && (job.state === 'queued' || job.state === 'claimed')) return 'queued';
  if (job && job.state === 'sent') return 'sent';
  if (job && (job.state === 'failed' || job.state === 'unknown')) return 'failed';
  if (draftExists(draft) && (draft.subject || draft.body_en)) return 'drafted';
  return 'no_draft';
}

export async function maybeAutoDraft(env, prospectId, { force = false } = {}) {
  await ensureMailSchema(env.DB);
  const row = await env.DB.prepare('SELECT * FROM prospects WHERE prospect_id = ?').bind(prospectId).first();
  if (!row) return { error: 'Not found' };
  const prospect = parseProspect(row);
  if (prospect.review_status !== 'approved' && !force) return { skipped: 'not_approved' };

  const existing = await getDraft(env.DB, prospectId);
  if (!force && draftExists(existing)) return { draft: existing, kept: true };

  const reason = restrictedReason(prospect);
  const now = new Date().toISOString();
  if (reason) {
    if (!force && existing) return { draft: existing, kept: true };
    await env.DB.prepare(`
      INSERT INTO drafts (prospect_id, subject, body_en, body_zh, contact_name, contact_email, recipient, version, generated_by, skip_reason, updated_at)
      VALUES (?, '', '', '', NULL, NULL, NULL, 1, 'skipped', ?, ?)
      ON CONFLICT(prospect_id) DO UPDATE SET
        skip_reason=excluded.skip_reason, generated_by=excluded.generated_by, updated_at=excluded.updated_at
    `).bind(prospectId, reason, now).run();
    return { draft: await getDraft(env.DB, prospectId), skipped: reason };
  }

  const generated = await generateDraftContent(env, prospect);
  if (generated.error) return generated;

  const again = await getDraft(env.DB, prospectId);
  if (!force && draftExists(again)) return { draft: again, kept: true };

  const contact = generated.contact || {};
  const version = again ? (Number(again.version) || 1) + 1 : 1;
  if (force && again) {
    await env.DB.prepare(`
      UPDATE drafts SET subject=?, body_en=?, body_zh=?, contact_name=?, contact_email=?, recipient=?, version=?, generated_by=?, skip_reason=NULL, updated_at=?
      WHERE prospect_id=?
    `).bind(
      generated.subject, generated.body_en, generated.body_zh || '',
      contact.name || null, contact.email || null, contact.email || null,
      version, generated.generated_by, now, prospectId
    ).run();
  } else {
    await env.DB.prepare(`
      INSERT INTO drafts (prospect_id, subject, body_en, body_zh, contact_name, contact_email, recipient, version, generated_by, skip_reason, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
      ON CONFLICT(prospect_id) DO NOTHING
    `).bind(
      prospectId, generated.subject, generated.body_en, generated.body_zh || '',
      contact.name || null, contact.email || null, contact.email || null,
      version, generated.generated_by, now
    ).run();
  }
  return { draft: await getDraft(env.DB, prospectId), generated_by: generated.generated_by };
}

export async function handleMailWorkspaceApi(request, env, url) {
  await ensureMailSchema(env.DB);
  const path = url.pathname;

  if (path === '/api/mail-workspace' && request.method === 'GET') {
    const status = url.searchParams.get('status') || 'all';
    const { results } = await env.DB.prepare(`
      WITH latest_jobs AS (
        SELECT prospect_id, state, code,
               ROW_NUMBER() OVER (PARTITION BY prospect_id ORDER BY created_at DESC, id DESC) AS rn
        FROM mail_jobs
      ),
      workspace AS (
        SELECT
          p.prospect_id, p.company_legal_name, p.trading_name, p.country,
          p.product_name, p.part_name, p.review_status, p.last_updated,
          d.recipient, d.subject, d.skip_reason,
          j.state AS send_state, j.code AS send_code,
          CASE
            WHEN d.skip_reason IS NOT NULL AND d.skip_reason != '' THEN 'skipped'
            WHEN j.state IN ('queued', 'claimed') THEN 'queued'
            WHEN j.state = 'sent' THEN 'sent'
            WHEN j.state IN ('failed', 'unknown') THEN 'failed'
            WHEN (d.subject IS NOT NULL AND d.subject != '') OR (d.body_en IS NOT NULL AND d.body_en != '') THEN 'drafted'
            ELSE 'no_draft'
          END AS draft_status
        FROM prospects p
        LEFT JOIN drafts d ON d.prospect_id = p.prospect_id
        LEFT JOIN latest_jobs j ON j.prospect_id = p.prospect_id AND j.rn = 1
        WHERE p.review_status = 'approved'
      )
      SELECT prospect_id, company_legal_name, trading_name, country, product_name, part_name,
             review_status, draft_status, recipient, subject, skip_reason, send_state, send_code
      FROM workspace
      WHERE (? = 'all' OR draft_status = ?)
      ORDER BY last_updated DESC
    `).bind(status, status).all();
    const items = results || [];
    return json({ items, total: items.length });
  }

  const itemMatch = path.match(/^\/api\/mail-workspace\/([^/]+)$/);
  if (itemMatch && request.method === 'GET') {
    const id = decodeURIComponent(itemMatch[1]);
    const row = await env.DB.prepare('SELECT * FROM prospects WHERE prospect_id = ?').bind(id).first();
    if (!row) return json({ error: 'Not found' }, 404);
    if (row.review_status !== 'approved') return json({ error: '尚未通過審核' }, 400);
    let draft = await getDraft(env.DB, id);
    if (!draftExists(draft)) {
      await maybeAutoDraft(env, id);
      draft = await getDraft(env.DB, id);
    }
    const jobs = await listJobs(env.DB, id);
    const prospect = parseProspect(row);
    return json({
      prospect,
      draft: draft || null,
      sends: jobs.map(publicJob),
      draft_status: workspaceStatus(draft, jobs[0] || null),
      validation: draft && draft.body_en ? validateDraft(draft, pickContact(prospect)) : { ok: true, issues: [] },
    });
  }

  const regenMatch = path.match(/^\/api\/mail-workspace\/([^/]+)\/regenerate$/);
  if (regenMatch && request.method === 'POST') {
    const id = decodeURIComponent(regenMatch[1]);
    const result = await maybeAutoDraft(env, id, { force: true });
    if (result.error === 'Not found') return json({ error: 'Not found' }, 404);
    if (result.error) return json({ error: result.error }, 400);
    const jobs = await listJobs(env.DB, id);
    return json({ draft: result.draft, skipped: result.skipped || null, sends: jobs.map(publicJob) });
  }

  return json({ error: 'Not found' }, 404);
}
