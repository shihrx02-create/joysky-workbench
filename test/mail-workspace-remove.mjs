/**
 * Mail workspace remove: reject before send, keep draft, restore on re-approve.
 * Usage: node test/mail-workspace-remove.mjs
 */
const BASE = process.env.WORKBENCH_URL || 'http://127.0.0.1:8787';
const PASSWORD = process.env.WORKBENCH_PASSWORD || 'local-test-password';

async function api(method, path, body, key = PASSWORD) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(key ? { 'X-Workbench-Key': key } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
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
const removeId = 'mail-rm-' + stamp;
const queuedId = 'mail-rm-queued-' + stamp;
const keptNote = '原本的審核備註';
const keptBody = 'KEEP THIS DRAFT AFTER REMOVE ' + stamp;

const created = await api('POST', '/api/prospects', {
  prospect_id: removeId,
  company_legal_name: 'Remove Co ' + stamp,
  country: 'Germany',
  website: 'https://example.test/',
  product_name: 'Valve housing',
  part_name: 'Housing end cap',
  company_summary_zh: '製造工業閥件。',
  review_status: 'pending',
  review_note: keptNote,
  contacts: [{ name: 'Ada Buyer', title: 'Purchasing Manager', email: 'ada.buyer@example.test' }],
});
assert(created.status === 201, 'create failed ' + JSON.stringify(created));
assert((await api('PUT', '/api/prospects/' + removeId, { review_status: 'approved' })).status === 200, 'approve failed');
const opened = await waitForDraft(removeId);
const saved = await api('PUT', '/api/prospects/' + removeId + '/draft', {
  recipient: 'ada.buyer@example.test',
  contact_email: 'ada.buyer@example.test',
  subject: opened.data.draft.subject,
  body_en: keptBody + '\n\n' + opened.data.draft.body_en,
  body_zh: opened.data.draft.body_zh,
});
assert(saved.status === 200, 'seed draft failed: ' + JSON.stringify(saved));
const before = await api('GET', '/api/prospects/' + removeId + '/draft');
assert(before.data.draft && before.data.draft.body_en.includes(keptBody), 'seeded draft missing marker');

const unsigned = await api('POST', '/api/mail-workspace/' + removeId + '/remove', { reason: 'nope' }, '');
assert(unsigned.status === 401, 'remove without key should be unauthorized');

const missing = await api('POST', '/api/mail-workspace/does-not-exist-' + stamp + '/remove', {});
assert(missing.status === 404, 'unknown prospect should 404');

const page = await fetch(BASE + '/');
assert(page.ok, 'workspace page should load');
const pageHtml = await page.text();
assert(pageHtml.includes('不適合，移除'), 'remove button missing');
assert(pageHtml.includes('例如：重新看官網後產品不符'), 'reason placeholder missing');
assert(pageHtml.includes('確認移除') && pageHtml.includes('已移除：'), 'remove confirm flow missing');

const removed = await api('POST', '/api/mail-workspace/' + removeId + '/remove', {
  reason: '重新看官網後產品不符',
});
assert(removed.status === 200 && removed.data.ok === true, 'remove failed: ' + JSON.stringify(removed));
assert(removed.data.review_status === 'rejected', 'remove should reject the prospect');
assert(String(removed.data.review_note || '').includes(keptNote), 'existing review note should be kept');
assert(/寄信前移除：\d{4}-\d{2}-\d{2} 重新看官網後產品不符/.test(removed.data.review_note), 'remove note missing prefix, date, or reason');
assert(removed.data.last_updated, 'last_updated missing');

const prospect = await api('GET', '/api/prospects/' + removeId);
assert(prospect.data.review_status === 'rejected', 'prospect should be rejected');
assert(prospect.data.review_note === removed.data.review_note, 'stored review note mismatch');
assert(prospect.data.last_updated === removed.data.last_updated, 'stored last_updated mismatch');

const afterDraft = await api('GET', '/api/prospects/' + removeId + '/draft');
assert(afterDraft.data.draft.body_en === before.data.draft.body_en, 'remove must not change the draft');
assert(afterDraft.data.draft.subject === before.data.draft.subject, 'remove must not change the subject');
assert((afterDraft.data.sends || []).length === 0, 'remove must not queue a send');

const listed = await api('GET', '/api/mail-workspace');
assert(!(listed.data.items || []).some(item => item.prospect_id === removeId), 'removed prospect still listed in workspace');
const openRemoved = await api('GET', '/api/mail-workspace/' + removeId);
assert(openRemoved.status === 400, 'removed prospect should leave the mail workspace');

const again = await api('POST', '/api/mail-workspace/' + removeId + '/remove', { reason: 'again' });
assert(again.status === 400, 'second remove should fail after rejection');

assert((await api('PUT', '/api/prospects/' + removeId, { review_status: 'approved' })).status === 200, 're-approve failed');
await new Promise(resolve => setTimeout(resolve, 800));
const restoredList = await api('GET', '/api/mail-workspace?status=drafted');
assert((restoredList.data.items || []).some(item => item.prospect_id === removeId), 're-approved prospect should reappear in 已有草稿');
const restored = await api('GET', '/api/mail-workspace/' + removeId);
assert(restored.status === 200, 're-approved workspace item failed');
assert(restored.data.draft.body_en === before.data.draft.body_en, 're-approve must keep the existing draft');
assert(restored.data.draft.generated_by === before.data.draft.generated_by, 're-approve must not regenerate the draft');

const queuedCreated = await api('POST', '/api/prospects', {
  prospect_id: queuedId,
  company_legal_name: 'Queued Remove Co ' + stamp,
  country: 'Germany',
  website: 'https://example.test/',
  product_name: 'Valve housing',
  part_name: 'Housing end cap',
  company_summary_zh: '製造工業閥件。',
  review_status: 'pending',
  contacts: [{ name: 'Ada Buyer', title: 'Purchasing Manager', email: 'ada.queued@example.test' }],
});
assert(queuedCreated.status === 201, 'queued create failed');
assert((await api('PUT', '/api/prospects/' + queuedId, { review_status: 'approved' })).status === 200, 'queued approve failed');
await waitForDraft(queuedId);
const queued = await api('POST', '/api/prospects/' + queuedId + '/send', { confirm: true });
assert(queued.status === 201, 'confirm send failed: ' + JSON.stringify(queued));
const blocked = await api('POST', '/api/mail-workspace/' + queuedId + '/remove', { reason: 'too late' });
assert(blocked.status === 409, 'queued prospect remove should 409: ' + JSON.stringify(blocked));
const stillApproved = await api('GET', '/api/prospects/' + queuedId);
assert(stillApproved.data.review_status === 'approved', '409 remove must not reject the prospect');

console.log(JSON.stringify({
  ok: true,
  removeId,
  queuedId,
  review_note: prospect.data.review_note,
}, null, 2));
