/**
 * Outreach drafts must not mention consistency of dimensions or appearance.
 * Usage: node test/draft-consistency.mjs
 */
import { templateDraft, validateDraft, applyPhotoToDraft, MATERIALS } from '../src/draft.js';

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

const contact = { name: 'Ada Buyer', title: 'Purchasing', email: 'ada@example.test' };
const draft = applyPhotoToDraft(templateDraft({}, contact), {}, {
  photo: { id: 'turned-stainless-group', filename: 'turned-stainless-group.jpg' },
  reason_zh: 'test',
});
assert(draft.body_en.includes('We work with ' + MATERIALS + '.'), 'English materials sentence should end at plastics');
assert(!/consistent dimensions|dimensions and appearance/i.test(draft.body_en), 'English template still mentions consistency');
assert(draft.body_zh.includes('我們加工鋁、黃銅、不鏽鋼、鋼與塑膠。'), 'Chinese materials sentence should end at 塑膠');
assert(!draft.body_zh.includes('尺寸與外觀的一致性'), 'Chinese template still mentions consistency');

const clean = validateDraft(draft, contact);
assert(clean.ok, 'updated template should pass validation: ' + JSON.stringify(clean.issues));

const flagged = validateDraft({
  ...draft,
  body_en: draft.body_en.replace(
    'We work with ' + MATERIALS + '.',
    'We work with ' + MATERIALS + ', and place particular emphasis on consistent dimensions and appearance throughout production.'
  ),
  body_zh: draft.body_zh.replace(
    '我們加工鋁、黃銅、不鏽鋼、鋼與塑膠。',
    '我們加工鋁、黃銅、不鏽鋼、鋼與塑膠，並特別重視生產過程中尺寸與外觀的一致性。'
  ),
}, contact);
assert(!flagged.ok, 'validator should reject consistency wording');
assert(flagged.issues.some(issue => issue.includes('英文正文不應提到尺寸或外觀一致性')), 'missing English consistency issue');
assert(flagged.issues.some(issue => issue.includes('中文全文不應提到尺寸與外觀的一致性')), 'missing Chinese consistency issue');

console.log(JSON.stringify({ ok: true }, null, 2));
