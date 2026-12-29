/**
 * Outreach drafts must use the new closing and must not mention the old photo sentence.
 * Usage: node test/draft-consistency.mjs
 */
import {
  templateDraft,
  validateDraft,
  rewriteDraftFormat,
  renderOutreachHtml,
  renderOutreachText,
  MATERIALS,
  CLOSING_EN,
  VIDEO_LINE_EN,
  VIDEO_URL,
  CARD_CID,
} from '../src/draft.js';

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

const contact = { name: 'Ada Buyer', title: 'Purchasing', email: 'ada@example.test' };
const draft = templateDraft({}, contact);
assert(draft.body_en.includes('We work with ' + MATERIALS + '.'), 'English materials sentence should end at plastics');
assert(!/consistent dimensions|dimensions and appearance/i.test(draft.body_en), 'English template still mentions consistency');
assert(draft.body_en.includes(VIDEO_LINE_EN), 'English template missing video line');
assert(!draft.body_en.includes(VIDEO_URL), 'English template should not store the raw video URL');
assert(!(draft.body_zh || '').includes(VIDEO_URL), 'Chinese template should not store the raw video URL');
assert(draft.body_en.includes(CLOSING_EN), 'English template missing new closing');
assert(!draft.body_en.includes('The attached photo shows'), 'English template still mentions the photo');
assert(draft.body_zh.includes('我們加工鋁、黃銅、不鏽鋼、鋼與塑膠。'), 'Chinese materials sentence should end at 塑膠');
assert(!draft.body_zh.includes('尺寸與外觀的一致性'), 'Chinese template still mentions consistency');
assert(!draft.body_zh.includes('附圖展示我們加工過的例子。'), 'Chinese template still mentions the photo');

const clean = validateDraft(draft, contact);
assert(clean.ok, 'updated template should pass validation: ' + JSON.stringify(clean.issues));

const html = renderOutreachHtml(draft.body_en);
assert(html.includes('cid:' + CARD_CID), 'HTML missing card CID');
assert(html.includes('JoySky Precision – selected CNC components'), 'HTML missing card alt text');
assert(html.includes('href="' + VIDEO_URL + '"'), 'HTML missing video link');
assert(!html.includes('>' + VIDEO_URL + '<'), 'HTML should not show the raw video URL');
assert(html.includes('font-weight:bold') && html.includes('font-size:15px') && html.includes('color:#1a5fb4'), 'HTML video link should be bold, 15px, brand blue');
const videoAt = html.indexOf('▶ Discover JoySky Precision in 48 seconds');
const cardAt = html.indexOf('cid:' + CARD_CID);
const closingAt = html.indexOf(CLOSING_EN);
const signAt = html.indexOf('Best regards,');
assert(videoAt >= 0 && cardAt > videoAt && closingAt > cardAt && signAt > closingAt, 'HTML order should be video line, then card, then closing, then signature');
const cardBlock = html.slice(html.lastIndexOf('<p', cardAt), html.indexOf('</p>', cardAt) + 4);
assert(cardBlock.includes('<img') && !cardBlock.includes('<a '), 'card image must not be a link');
const plain = renderOutreachText(draft.body_en + '\n' + VIDEO_URL);
assert(plain.includes(VIDEO_LINE_EN + ': ' + VIDEO_URL), 'plain text should put the video URL on the video line');
assert(!plain.split('\n').includes(VIDEO_URL), 'plain text should not keep a standalone video URL line');
assert(plain.indexOf(VIDEO_LINE_EN) < plain.indexOf(CLOSING_EN), 'plain text order should stay video line then closing');
const legacyWithUrl = renderOutreachHtml(draft.body_en.replace(VIDEO_LINE_EN, VIDEO_LINE_EN + '\n' + VIDEO_URL));
assert(!legacyWithUrl.includes('>' + VIDEO_URL + '<'), 'HTML should swallow a following raw video URL');
assert(legacyWithUrl.indexOf('cid:' + CARD_CID) > legacyWithUrl.indexOf('▶ Discover JoySky Precision in 48 seconds'), 'legacy HTML should still place the card after the video line');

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

const legacy = rewriteDraftFormat({
  body_en: [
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
  ].join('\n'),
  body_zh: [
    'Ada Buyer 您好，',
    '',
    '您好！我是台灣 JoySky Precision 的 Grace。我們製造客製的 CNC 車銑零件。',
    '',
    '我們加工鋁、黃銅、不鏽鋼、鋼與塑膠。',
    '',
    '我們樂意支援貴公司後續專案，或作為現有零件的另一個供應來源。',
    '',
    '附圖展示我們加工過的例子。',
    '',
    '若有正在尋找新供應商的零件，歡迎提供圖面與預估數量，讓我們有機會報價。',
    '',
    'Best regards,',
    'Grace',
  ].join('\n'),
  photo_id: 'turned-stainless-group',
});
assert(legacy.ok && legacy.changed, 'legacy draft should rewrite: ' + JSON.stringify(legacy));
assert(legacy.body_en.includes(CLOSING_EN) && !legacy.body_en.includes('The attached photo shows'), 'legacy English rewrite failed');
assert(!legacy.body_en.includes(VIDEO_URL) && !legacy.body_zh.includes(VIDEO_URL), 'rewrite should not add the raw video URL');
const stripped = rewriteDraftFormat({
  body_en: legacy.body_en.replace(VIDEO_LINE_EN, VIDEO_LINE_EN + '\n' + VIDEO_URL),
  body_zh: legacy.body_zh.replace('▶ 48 秒認識久翔精密（影片連結）', '▶ 48 秒認識久翔精密（影片連結）\n' + VIDEO_URL),
});
assert(stripped.ok && stripped.changed, 'rewrite should strip a following raw video URL');
assert(!stripped.body_en.includes(VIDEO_URL) && !stripped.body_zh.includes(VIDEO_URL), 'raw video URL line should be removed');
assert(validateDraft({ ...draft, body_en: legacy.body_en, body_zh: legacy.body_zh }, contact).ok, 'rewritten draft should validate');

const again = rewriteDraftFormat({ body_en: legacy.body_en, body_zh: legacy.body_zh });
assert(again.ok && again.changed === false, 'rewrite should be idempotent');

console.log(JSON.stringify({ ok: true }, null, 2));
