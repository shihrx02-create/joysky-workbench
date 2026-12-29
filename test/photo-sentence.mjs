/**
 * Photo sentence spacing: fallback insert, idempotency, and clean strip.
 * Usage: node test/photo-sentence.mjs
 */
import {
  PHOTO_SENTENCE_EN,
  PHOTO_SENTENCE_ZH,
  insertPhotoSentence,
  stripPhotoSentence,
} from '../src/draft.js';

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

const enFallback = [
  'Hello,',
  '',
  'We would be happy to support your upcoming projects.',
  '',
  'Best regards,',
  'Grace',
].join('\n');

const zhFallback = [
  '您好，',
  '',
  '我們樂意支援貴公司後續專案。',
  '',
  'Best regards,',
  'Grace',
].join('\n');

const enInserted = insertPhotoSentence(enFallback, PHOTO_SENTENCE_EN, [
  'If you have any parts for which you are exploring new suppliers',
]);
assert(
  enInserted.includes(PHOTO_SENTENCE_EN + '\n\nBest regards,'),
  'English fallback must keep a blank line before Best regards: ' + JSON.stringify(enInserted)
);
assert(
  !enInserted.includes(PHOTO_SENTENCE_EN + '\nBest regards,'),
  'English fallback must not glue the photo sentence to Best regards'
);

const zhInserted = insertPhotoSentence(zhFallback, PHOTO_SENTENCE_ZH, [
  '若有正在尋找新供應商的零件',
]);
assert(
  zhInserted.includes(PHOTO_SENTENCE_ZH + '\n\nBest regards,'),
  'Chinese fallback must keep a blank line before Best regards: ' + JSON.stringify(zhInserted)
);

const enAgain = insertPhotoSentence(enInserted, PHOTO_SENTENCE_EN, []);
assert(enAgain === enInserted, 'English insert must be idempotent');
assert((enAgain.match(new RegExp(PHOTO_SENTENCE_EN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length === 1, 'English sentence must appear once');

const zhAgain = insertPhotoSentence(zhInserted, PHOTO_SENTENCE_ZH, []);
assert(zhAgain === zhInserted, 'Chinese insert must be idempotent');

const glued = enFallback.replace('\nBest regards,', '\n' + PHOTO_SENTENCE_EN + '\nBest regards,');
const repaired = insertPhotoSentence(glued, PHOTO_SENTENCE_EN, []);
assert(
  repaired.includes(PHOTO_SENTENCE_EN + '\n\nBest regards,'),
  'Existing glued sentence must be repaired to a blank line before Best regards'
);
assert(insertPhotoSentence(repaired, PHOTO_SENTENCE_EN, []) === repaired, 'Repair must stay idempotent');

const anchored = insertPhotoSentence(
  'Hello,\n\nIntro.\n\nIf you have any parts for which you are exploring new suppliers, please send drawings.\n\nBest regards,\nGrace',
  PHOTO_SENTENCE_EN,
  ['If you have any parts for which you are exploring new suppliers']
);
assert(anchored.includes(PHOTO_SENTENCE_EN + '\n\nIf you have any parts'), 'Anchor insert must keep a blank line after the sentence');

const strippedEn = stripPhotoSentence(enInserted, PHOTO_SENTENCE_EN);
assert(!strippedEn.includes(PHOTO_SENTENCE_EN), 'Strip must remove the English sentence');
assert(strippedEn.includes('projects.\n\nBest regards,'), 'Strip must restore a blank line before Best regards: ' + JSON.stringify(strippedEn));
assert(!/\n{3,}/.test(strippedEn), 'Strip must not leave triple newlines');

const strippedZh = stripPhotoSentence(zhInserted, PHOTO_SENTENCE_ZH);
assert(strippedZh.includes('專案。\n\nBest regards,'), 'Chinese strip must restore a blank line before Best regards');

const strippedGlued = stripPhotoSentence(glued, PHOTO_SENTENCE_EN);
assert(strippedGlued.includes('projects.\n\nBest regards,'), 'Strip of a glued sentence must still leave clean spacing');

console.log(JSON.stringify({ ok: true }, null, 2));
