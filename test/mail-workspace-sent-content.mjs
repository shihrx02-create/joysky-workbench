/**
 * Sent/queued workspace items must show the stored mail_jobs content, not the current HTML template.
 * Usage: WORKBENCH_URL=http://127.0.0.1:8791 node test/mail-workspace-sent-content.mjs
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const BASE = process.env.WORKBENCH_URL || 'http://127.0.0.1:8787';
const PASSWORD = process.env.WORKBENCH_PASSWORD || 'local-test-password';
const VIDEO_LINE = '▶ Discover JoySky Precision in 48 seconds';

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

function sql(command) {
  execFileSync('npx', ['wrangler', 'd1', 'execute', 'joysky-prospects', '--local', '--command', command], {
    cwd: new URL('..', import.meta.url),
    stdio: 'pipe',
  });
}

function insertJob({ id, prospectId, recipient, subject, body, photoFilename, confirmedAt, reportedAt }) {
  const photoSql = photoFilename ? `'${photoFilename.replace(/'/g, "''")}'` : 'NULL';
  const bodySql = body.replace(/'/g, "''");
  sql(`INSERT INTO mail_jobs (
    id, prospect_id, draft_version, sender, recipient, subject, body, state, code,
    claim_token, version, expires_at, created_at, claimed_at, reported_at, confirmed_at,
    photo_id, photo_filename
  ) VALUES (
    '${id}', '${prospectId}', 1, 'hebe@joy-sky.com.tw', '${recipient}', '${subject.replace(/'/g, "''")}',
    '${bodySql}', 'sent', 'SMTP_ACCEPTED', NULL, 1, NULL, '${confirmedAt}', '${reportedAt}', '${reportedAt}', '${confirmedAt}',
    NULL, ${photoSql}
  )`);
}

async function waitForDraft(id) {
  for (let i = 0; i < 20; i++) {
    const opened = await api('GET', '/api/mail-workspace/' + id);
    if (opened.data.draft && opened.data.draft.body_en) return opened;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('draft was not generated for ' + id);
}

const stamp = Date.now().toString(36);
const draftId = 'mail-sent-draft-' + stamp;
const htmlId = 'mail-sent-html-' + stamp;
const plainId = 'mail-sent-plain-' + stamp;
const photoId = 'mail-sent-photo-' + stamp;

async function createApproved(id, name) {
  const created = await api('POST', '/api/prospects', {
    prospect_id: id,
    company_legal_name: name,
    country: 'Sweden',
    website: 'https://example.test/',
    product_name: 'Valve housing',
    part_name: 'Housing end cap',
    company_summary_zh: '製造工業閥件。',
    review_status: 'pending',
    contacts: [{ name: 'Ada Buyer', title: 'Purchasing Manager', email: id + '@example.test' }],
  });
  assert(created.status === 201, 'create failed ' + JSON.stringify(created));
  assert((await api('PUT', '/api/prospects/' + id, { review_status: 'approved' })).status === 200, 'approve failed ' + id);
}

await createApproved(draftId, 'Unsent Draft Co ' + stamp);
await createApproved(htmlId, 'HTML Sent Co ' + stamp);
await createApproved(plainId, 'Plain Sent Co ' + stamp);
await createApproved(photoId, 'Photo Sent Co ' + stamp);

const draftOpened = await waitForDraft(draftId);
assert(!((draftOpened.data.sends || [])[0]), 'unsent draft should have no mail job');
assert(draftOpened.data.draft.body_en.includes(VIDEO_LINE), 'unsent draft should keep the current template');

const htmlOpened = await waitForDraft(htmlId);
const htmlQueued = await api('POST', '/api/prospects/' + htmlId + '/send', { confirm: true });
assert(htmlQueued.status === 201, 'html confirm send failed: ' + JSON.stringify(htmlQueued));
const htmlAfter = await api('GET', '/api/mail-workspace/' + htmlId);
const htmlJob = (htmlAfter.data.sends || [])[0];
assert(htmlJob && htmlJob.body === htmlOpened.data.draft.body_en, 'queued HTML job should expose the stored body');
assert(htmlJob.send_format === 'html', 'video-line job should be html format');
assert(htmlJob.recipient && htmlJob.subject && htmlJob.confirmed_at, 'queued job missing recipient/subject/time');

await waitForDraft(plainId);
await waitForDraft(photoId);

const plainBody = [
  'Dear Fritiof,',
  '',
  'Nice to meet you. I am Grace from JoySky Precision in Taiwan, a manufacturer specializing in custom CNC-turned and milled components.',
  '',
  'We work with aluminum, brass, stainless steel, steel, and plastics.',
  '',
  'Best regards,',
  'Grace',
].join('\n');
const photoBody = [
  'Dear Ada Buyer,',
  '',
  'The attached photo shows a few examples of our machining work.',
  '',
  'Best regards,',
  'Grace',
].join('\n');

insertJob({
  id: randomUUID(),
  prospectId: plainId,
  recipient: 'plain@example.test',
  subject: 'Old plain outreach',
  body: plainBody,
  confirmedAt: '2026-12-29T05:14:30.310Z',
  reportedAt: '2026-12-29T05:15:29.180Z',
});
insertJob({
  id: randomUUID(),
  prospectId: photoId,
  recipient: 'photo@example.test',
  subject: 'Old photo outreach',
  body: photoBody,
  photoFilename: 'turned-stainless-group.jpg',
  confirmedAt: '2026-12-29T04:00:00.000Z',
  reportedAt: '2026-12-29T04:01:00.000Z',
});

const plainAfter = await api('GET', '/api/mail-workspace/' + plainId);
const plainJob = (plainAfter.data.sends || [])[0];
assert(plainJob && plainJob.body === plainBody, 'plain sent job should return the stored body exactly');
assert(plainJob.send_format === 'plain', 'plain job should not be treated as HTML');
assert(!plainJob.body.includes(VIDEO_LINE), 'plain job body should not gain a video line');
assert(!plainJob.photo_filename, 'plain job should not invent a photo attachment');
assert(plainJob.reported_at === '2026-12-29T05:15:29.180Z', 'plain job should keep the stored send time');

const photoAfter = await api('GET', '/api/mail-workspace/' + photoId);
const photoJob = (photoAfter.data.sends || [])[0];
assert(photoJob && photoJob.body === photoBody, 'photo sent job should return the stored body exactly');
assert(photoJob.send_format === 'photo', 'photo_filename job should be photo format');
assert(photoJob.photo_filename === 'turned-stainless-group.jpg', 'photo job should keep photo_filename');

const page = await fetch(BASE + '/');
assert(page.ok, 'workspace page should load');
const pageHtml = await page.text();
assert(pageHtml.includes('實際寄出內容'), 'sent section label missing');
assert(pageHtml.includes('Asia/Taipei'), 'Taipei time formatting missing');
assert(pageHtml.includes('jobSendFormat'), 'job format detection missing');
assert(pageHtml.includes("format==='photo'") && pageHtml.includes('附件：'), 'photo attachment label missing');
assert(pageHtml.includes('renderPlainMailBody'), 'plain sent body renderer missing');
assert(pageHtml.includes("getElementById('m-subject').readOnly=frozen"), 'sent edit fields should become read-only');
assert(pageHtml.includes('data-ms="drafted">已有草稿</button>') && pageHtml.includes('class="tab active" data-ms="drafted"'), 'mail workspace should default to 已有草稿');
assert(pageHtml.includes("mailFilter='drafted'"), 'mail workspace filter should default to drafted');
assert(pageHtml.includes('openMailItem(mailItems[0].prospect_id)'), 'mail workspace should auto-select the first item');
assert(pageHtml.includes('position:sticky;top:0'), 'mail action bar should stay visible while scrolling');
assert(pageHtml.includes('#mail-detail{padding-top:0}'), 'mail detail should let the sticky bar sit flush at the top');
assert(pageHtml.includes("getElementById('mail-detail').scrollTop=0"), 'opening a mail item should reset detail scroll');
assert(pageHtml.includes('id="m-action-bar"'), 'mail action bar missing');
const actionBarAt = pageHtml.indexOf('id="m-action-bar"');
const draftSectionAt = pageHtml.indexOf('開發信草稿');
assert(actionBarAt >= 0 && draftSectionAt > actionBarAt, 'action buttons should sit above the draft fields');
assert((pageHtml.match(/id="btn-mail-send"/g) || []).length === 1, 'confirm-send button should appear only once');
assert(pageHtml.includes("getElementById('m-action-buttons').classList.toggle('hidden', actual)"), 'sent items should hide confirm/remove actions');

const stillDraft = await api('GET', '/api/mail-workspace/' + draftId);
assert(stillDraft.data.draft.body_en === draftOpened.data.draft.body_en, 'unsent draft body changed');
assert(!(stillDraft.data.sends || []).length, 'unsent draft should stay unsent');

console.log(JSON.stringify({
  ok: true,
  draftId,
  htmlId,
  plainId,
  photoId,
}, null, 2));
