/**
 * Local mail workspace checks: approve -> draft, no auto-queue, existing drafts kept.
 * Usage: node test/mail-workspace.mjs
 */
const BASE = process.env.WORKBENCH_URL || 'http://127.0.0.1:8789';
const PASSWORD = process.env.WORKBENCH_PASSWORD || 'local-test-password';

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

const stamp = Date.now().toString(36);
const approveId = 'mail-ws-approve-' + stamp;
const keepId = 'mail-ws-keep-' + stamp;
const skipId = 'mail-ws-skip-' + stamp;

async function createProspect(id, extra = {}) {
  const created = await api('POST', '/api/prospects', {
    prospect_id: id,
    company_legal_name: extra.company_legal_name || ('Workspace Co ' + id),
    country: 'Germany',
    website: 'https://example.test/',
    product_name: 'Valve housing',
    part_name: 'Housing end cap',
    company_summary_zh: extra.company_summary_zh || '製造工業閥件。',
    review_status: 'pending',
    contacts: extra.contacts || [{ name: 'Ada Buyer', title: 'Purchasing Manager', email: 'ada.buyer@example.test' }],
  });
  assert(created.status === 201, 'create failed ' + JSON.stringify(created));
}

await createProspect(approveId);
await createProspect(keepId);
await createProspect(skipId, {
  company_summary_zh: '此筆涉及武器零件，不適合開發。',
  contacts: [{ name: 'Lee', title: 'Purchasing', email: 'lee@example.test' }],
});

const keepDraft = {
  recipient: 'keep@example.test',
  contact_email: 'keep@example.test',
  subject: 'KEEP EXISTING DRAFT',
  body_en: 'This existing draft must stay unchanged.',
  body_zh: '既有草稿不可被覆寫。',
};
const savedKeep = await api('PUT', '/api/prospects/' + keepId + '/draft', keepDraft);
assert(savedKeep.status === 200, 'seed existing draft failed');

for (const id of [approveId, keepId, skipId]) {
  const approved = await api('PUT', '/api/prospects/' + id, { review_status: 'approved' });
  assert(approved.status === 200, 'approve failed ' + id);
}

await new Promise(r => setTimeout(r, 800));

const list = await api('GET', '/api/mail-workspace');
assert(list.status === 200, 'workspace list failed');
const ids = (list.data.items || []).map(i => i.prospect_id);
assert(ids.includes(approveId) && ids.includes(keepId) && ids.includes(skipId), 'approved prospects missing from workspace');
const listed = (list.data.items || []).find(item => item.prospect_id === approveId);
assert(listed && listed.website === 'https://example.test/', 'workspace list should include the official website');
const draftedListed = await api('GET', '/api/mail-workspace?status=drafted');
assert(draftedListed.status === 200, 'drafted workspace list failed');
assert(!(draftedListed.data.items || []).some(item => ['queued', 'claimed', 'sent', 'unknown'].includes(item.send_state)), '已有草稿 still includes a confirmed send');

let opened = await api('GET', '/api/mail-workspace/' + approveId);
if (!opened.data.draft || !opened.data.draft.body_en) {
  await new Promise(r => setTimeout(r, 1200));
  opened = await api('GET', '/api/mail-workspace/' + approveId);
}
assert(opened.status === 200, 'open workspace item failed');
assert(opened.data.draft && opened.data.draft.body_en, 'approve did not produce a draft');
assert(opened.data.draft.subject === 'Precision CNC Components | JoySky Precision – Taiwan', 'subject mismatch');
assert(opened.data.draft.body_en.includes('aluminum, brass, stainless steel, steel, and plastics'), 'materials missing');
assert(!/consistent dimensions|dimensions and appearance/i.test(opened.data.draft.body_en), 'English draft still mentions consistency');
assert(!(opened.data.draft.body_zh || '').includes('尺寸與外觀的一致性'), 'Chinese draft still mentions consistency');
assert(opened.data.draft.body_en.includes('JoySky Precision Co., Ltd'), 'signature missing');
assert(opened.data.draft.body_zh && opened.data.draft.body_zh.includes('圖面'), 'Chinese full text missing');
assert(opened.data.draft.body_en.includes("If you're considering a second source for your machined components"), 'new closing missing');
assert(opened.data.draft.body_en.includes('▶ Discover JoySky Precision in 48 seconds'), 'video line missing');
assert(!opened.data.draft.body_en.includes('https://drive.google.com/'), 'stored English draft should not include the raw video URL');
assert(!(opened.data.draft.body_zh || '').includes('https://drive.google.com/'), 'stored Chinese draft should not include the raw video URL');
assert(!opened.data.draft.body_en.includes('The attached photo shows'), 'photo sentence should be gone');
const page = await fetch(BASE + '/');
assert(page.ok, 'workspace page should load');
const pageHtml = await page.text();
assert(pageHtml.includes('font-weight:bold;font-size:15px;color:#1a5fb4'), 'workspace preview should style the video link');
const previewFn = pageHtml.slice(pageHtml.indexOf('function renderMailPreview'), pageHtml.indexOf('async function saveMailDraft'));
const previewVideoAt = previewFn.indexOf('text-decoration:underline');
const previewCardAt = previewFn.indexOf('if(!card){html+=cardHtml;card=true}');
assert(previewVideoAt >= 0 && previewCardAt > previewVideoAt, 'workspace preview should insert the card after the video line');
assert(previewFn.includes('<img src="/mail-assets/joysky-selected-components.jpg"'), 'workspace preview card should be an unlinked image');
assert(!previewFn.includes('<a href="/mail-assets/joysky-selected-components.jpg"'), 'workspace preview card must not be a link');
assert(!opened.data.draft.photo_id, 'new drafts should not pick a per-draft photo');
assert((opened.data.sends || []).length === 0, 'approval must not queue a send');
assert(opened.data.validation && opened.data.validation.ok === true, 'generated draft failed spec: ' + JSON.stringify(opened.data.validation));

const kept = await api('GET', '/api/mail-workspace/' + keepId);
assert(kept.data.draft.subject === 'KEEP EXISTING DRAFT', 'existing draft was overwritten');
assert(kept.data.draft.body_en === 'This existing draft must stay unchanged.', 'existing draft body changed');

const skipped = await api('GET', '/api/mail-workspace/' + skipId);
assert(skipped.data.draft && skipped.data.draft.skip_reason, 'restricted record should be skipped');
assert(!skipped.data.draft.body_en, 'restricted record should not get a letter');

const jobs = await api('GET', '/api/prospects/' + approveId + '/draft');
assert((jobs.data.sends || []).length === 0, 'no send should be queued automatically');

const draftedBefore = await api('GET', '/api/mail-workspace?status=drafted');
assert((draftedBefore.data.items || []).some(item => item.prospect_id === approveId), 'unconfirmed draft missing from 已有草稿');

const confirmed = await api('POST', '/api/prospects/' + approveId + '/send', { confirm: true });
assert(confirmed.status === 201, 'confirm send failed: ' + JSON.stringify(confirmed));

const draftedAfter = await api('GET', '/api/mail-workspace?status=drafted');
assert(!(draftedAfter.data.items || []).some(item => item.prospect_id === approveId), 'confirmed draft still listed in 已有草稿');
const queuedAfter = await api('GET', '/api/mail-workspace?status=queued');
assert((queuedAfter.data.items || []).some(item => item.prospect_id === approveId), 'confirmed draft missing from 已排隊');

const duplicate = await api('POST', '/api/prospects/' + approveId + '/send', { confirm: true });
assert(duplicate.status === 409, 'duplicate confirm should fail');

const legacyId = 'mail-ws-legacy-' + stamp;
await createProspect(legacyId);
const legacyBody = [
  'Dear Ada Buyer,',
  '',
  'Good day! This is Grace from JoySky Precision in Taiwan, a manufacturer of custom CNC-turned and milled components.',
  '',
  'We work with aluminum, brass, stainless steel, steel, and plastics.',
  '',
  'We would be happy to support your upcoming projects or serve as an additional source for existing components.',
  '',
  'The attached photo shows a few examples of our machining work.',
  '',
  'If you have any parts for which you are exploring new suppliers, we would appreciate the chance to review your drawings and estimated quantities and provide a quotation.',
  '',
  'Best regards,',
  'Grace',
  'JoySky Precision Co., Ltd',
  'Address: No. 636, Huanqiu Rd., Luzhu Dist., Kaohsiung City 821, Taiwan',
  'Tel: +886-7-697-0999 ext:3115',
  'Fax: +886-7-697-5353',
  'Email: joysky@joy-sky.com.tw',
  'http://www.joy-sky.com.tw',
].join('\n');
assert((await api('PUT', '/api/prospects/' + legacyId + '/draft', {
  recipient: 'ada.buyer@example.test',
  contact_email: 'ada.buyer@example.test',
  subject: 'Precision CNC Components | JoySky Precision – Taiwan',
  body_en: legacyBody,
  body_zh: 'Ada Buyer 您好，\n\n您好！我是台灣 JoySky Precision 的 Grace。我們製造客製的 CNC 車銑零件。\n\n我們加工鋁、黃銅、不鏽鋼、鋼與塑膠。\n\n我們樂意支援貴公司後續專案，或作為現有零件的另一個供應來源。\n\n附圖展示我們加工過的例子。\n\n若有正在尋找新供應商的零件，歡迎提供圖面與預估數量，讓我們有機會報價。\n\nBest regards,\nGrace\nJoySky Precision Co., Ltd',
})).status === 200, 'legacy draft seed failed');
assert((await api('PUT', '/api/prospects/' + legacyId, { review_status: 'approved' })).status === 200, 'legacy approve failed');
const migrated = await api('POST', '/api/mail-workspace/migrate-format', {});
assert(migrated.status === 200 && migrated.data.ok === true, 'migrate failed: ' + JSON.stringify(migrated));
const legacyOpened = await api('GET', '/api/mail-workspace/' + legacyId);
assert(legacyOpened.data.draft.body_en.includes("If you're considering a second source"), 'migration did not rewrite legacy draft');
assert(!legacyOpened.data.draft.body_en.includes('The attached photo shows'), 'migration left photo sentence');
assert(!legacyOpened.data.draft.body_en.includes('https://drive.google.com/'), 'migration should not store the raw video URL');
const keptAfter = await api('GET', '/api/mail-workspace/' + keepId);
assert(keptAfter.data.draft.body_en === 'This existing draft must stay unchanged.', 'migration guessed a rewrite for an unknown draft');
const sentStill = await api('GET', '/api/mail-workspace/' + approveId);
assert(sentStill.data.sends && sentStill.data.sends.length > 0, 'queued draft lost its send job');
const migratedAgain = await api('POST', '/api/mail-workspace/migrate-format', {});
assert(migratedAgain.status === 200, 'second migrate failed');
const legacyAgain = await api('GET', '/api/mail-workspace/' + legacyId);
assert(legacyAgain.data.draft.body_en === legacyOpened.data.draft.body_en, 'migration was not idempotent');
const draftedAfterFail = await api('GET', '/api/mail-workspace?status=drafted');
assert(!(draftedAfterFail.data.items || []).some(item => item.prospect_id === approveId), 'failed duplicate confirm should not restore 已有草稿');

console.log(JSON.stringify({
  ok: true,
  approveId,
  generated_by: opened.data.draft.generated_by,
  keep_subject: kept.data.draft.subject,
  skip_reason: skipped.data.draft.skip_reason,
  queued: confirmed.data.job && confirmed.data.job.state,
}, null, 2));
