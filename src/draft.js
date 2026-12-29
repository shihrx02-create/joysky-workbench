/**
 * Outreach draft generation for the mail workspace.
 * Follows the 2026-12-29 user email spec. Never queues or sends mail.
 * Never overwrites an existing draft unless force=true.
 */
import { selectWorkPhoto } from './work-photos.js';

export const SUBJECT = 'Precision CNC Components | JoySky Precision – Taiwan';
export const PHOTO_SENTENCE_EN = 'The attached photo shows a few examples of our machining work.';
export const PHOTO_SENTENCE_ZH = '附圖展示我們加工過的例子。';
export const MATERIALS = 'aluminum, brass, stainless steel, steel, and plastics';
export const SIGNATURE = [
  'Best regards,',
  'Grace',
  'JoySky Precision Co., Ltd',
  'Address: No. 636, Huanqiu Rd., Luzhu Dist., Kaohsiung City 821, Taiwan',
  'Tel: +886-7-697-0999 ext:3115',
  'Fax: +886-7-697-5353',
  'Email: joysky@joy-sky.com.tw',
  'http://www.joy-sky.com.tw',
].join('\n');
const AI_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const RESTRICTED_RE = /(weapon|weapons|firearm|munition|ammunition|missile|warhead|gun\b|rifle|defence\s*weapon|defense\s*weapon|武器|軍火|彈藥|槍械|飛彈|導彈|兵器|國防武器)/i;
const ROLE_SCORE = [
  [/purchas|sourcing|buyer|procurement|採購|供應/i, 50],
  [/engineer|engineering|technical|技術|工程/i, 40],
  [/operation|manufactur|production|製造|生產/i, 25],
  [/sales|business|商務/i, 10],
];
const GENERIC_NAME_RE = /^(purchasing|procurement|sourcing|buyer|sales|info|contact|team|department|dept|採購|採購部|業務)$/i;

function asArray(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
  }
  return [];
}

function textOf(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value); } catch { return String(value); }
}

export function restrictedReason(prospect) {
  const chunks = [
    prospect.company_summary_zh, prospect.review_note, prospect.why_fit_zh,
    prospect.entry_point_zh, prospect.unknowns, prospect.product_name, prospect.part_name,
    prospect.product_application_zh, textOf(prospect.dedupe),
  ].map(textOf).join('\n');
  const match = chunks.match(RESTRICTED_RE);
  if (!match) return '';
  return '資料含限制／不宜開發用語（' + match[0] + '），已略過自動草稿。';
}

function contactEmail(contact) {
  return String((contact && (contact.email || contact.visibleEmail)) || '').trim();
}

function roleText(contact) {
  return [contact.title, contact.role, contact.relevance, contact.name].filter(Boolean).join(' ');
}

export function pickContact(prospect) {
  const contacts = asArray(prospect.contacts).filter(c => c && typeof c === 'object');
  const selected = String(prospect.selected_contact || '').trim();
  if (selected) {
    const hit = contacts.find(c => contactEmail(c) && (
      contactEmail(c) === selected || String(c.name || '') === selected || String(c.email || '') === selected
    ));
    if (hit) return hit;
    if (selected.includes('@')) return { name: '', email: selected, title: '' };
  }
  const withEmail = contacts.filter(c => contactEmail(c));
  withEmail.sort((a, b) => scoreContact(b) - scoreContact(a));
  return withEmail[0] || null;
}

function scoreContact(contact) {
  const text = roleText(contact);
  let score = Number(contact.priority) ? Math.max(0, 10 - Number(contact.priority)) : 0;
  for (const [re, pts] of ROLE_SCORE) if (re.test(text)) score += pts;
  return score;
}

function confirmedPersonName(contact) {
  const name = String((contact && contact.name) || '').trim();
  if (!name || GENERIC_NAME_RE.test(name) || /purchasing team|採購部/i.test(name)) return '';
  if (name.includes('@')) return '';
  return name;
}

function isConfirmedPurchasingDept(contact) {
  if (confirmedPersonName(contact)) return false;
  const text = roleText(contact || {});
  return /purchas|procurement|sourcing|採購/i.test(text);
}

export function greetingFor(contact) {
  const name = confirmedPersonName(contact);
  if (name) return 'Dear ' + name + ',';
  if (isConfirmedPurchasingDept(contact)) return 'Dear Purchasing Team,';
  return 'Hello,';
}

function clip(text, max) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  if (value.length <= max) return value;
  return value.slice(0, max - 1).trim() + '…';
}

function stripSignature(body) {
  let text = String(body || '').replace(/\r\n/g, '\n').trim();
  text = text.replace(/\n*Best regards,[\s\S]*$/i, '').trim();
  text = text.replace(/\n*JoySky Precision(?: Co\., Ltd)?\s*$/i, '').trim();
  return text;
}

function ensureSignature(body) {
  return stripSignature(body) + '\n\n' + SIGNATURE;
}

function englishBody(contact, hello) {
  return [
    greetingFor(contact),
    '',
    hello + ' This is Grace from JoySky Precision in Taiwan, a manufacturer of custom CNC-turned and milled components.',
    '',
    'We work with ' + MATERIALS + '.',
    '',
    'We would be happy to support your upcoming projects or serve as an additional source for existing components.',
    '',
    PHOTO_SENTENCE_EN,
    '',
    'If you have any parts for which you are exploring new suppliers, we would appreciate the chance to review your drawings and estimated quantities and provide a quotation.',
    '',
    SIGNATURE,
  ].join('\n');
}

function chineseBody(contact, helloZh) {
  const greet = greetingFor(contact);
  let zhGreet = '您好，';
  if (greet.startsWith('Dear Purchasing Team')) zhGreet = '採購團隊您好，';
  else if (greet.startsWith('Dear ')) zhGreet = greet.replace(/^Dear /, '').replace(/,$/, '') + ' 您好，';
  return [
    zhGreet,
    '',
    helloZh + '我是台灣 JoySky Precision 的 Grace。我們製造客製的 CNC 車銑零件。',
    '',
    '我們加工鋁、黃銅、不鏽鋼、鋼與塑膠。',
    '',
    '我們樂意支援貴公司後續專案，或作為現有零件的另一個供應來源。',
    '',
    PHOTO_SENTENCE_ZH,
    '',
    '若有正在尋找新供應商的零件，歡迎提供圖面與預估數量，讓我們有機會報價。',
    '',
    'Best regards,',
    'Grace',
    'JoySky Precision Co., Ltd',
    '地址：台灣高雄市路竹區環球路636號（821）',
    '電話：+886-7-697-0999 ext:3115',
    '傳真：+886-7-697-5353',
    'Email: joysky@joy-sky.com.tw',
    'http://www.joy-sky.com.tw',
  ].join('\n');
}

export function templateDraft(prospect, contact) {
  return {
    subject: SUBJECT,
    body_en: englishBody(contact, 'Good day!'),
    body_zh: chineseBody(contact, '您好！'),
    generated_by: 'template',
  };
}

function stubDraft(prospect, contact) {
  return {
    subject: SUBJECT,
    body_en: englishBody(contact, 'Nice to meet you.'),
    body_zh: chineseBody(contact, '很高興認識您。'),
    generated_by: 'ai-stub',
  };
}

function buildPrompt(prospect, contact) {
  return [
    'Write one outreach email as JSON only: {"subject":"...","body_en":"...","body_zh":"..."}',
    'This is a warm, professional supplier introduction. Do not sound like a consultant who already knows the buyer product.',
    'Record analysis is INTERNAL ONLY. Do not put part analysis, diameters, fits, surfaces, cost, outsourcing strategy, or design advice into the letter.',
    'Greeting rules:',
    '- If the contact has a confirmed personal name, start with exactly: Dear [confirmed name],',
    '- Else if the confirmed recipient is the purchasing department, start with exactly: Dear Purchasing Team,',
    '- Otherwise start with exactly: Hello,',
    '- Do not guess titles such as Mr. or Ms.',
    '- After the greeting, use Good day! or Nice to meet you.',
    'Content rules:',
    '- Introduce Grace from JoySky Precision in Taiwan.',
    '- Briefly describe custom CNC turning and milling.',
    '- Materials must appear exactly as: ' + MATERIALS,
    '- Do not mention consistency of dimensions or appearance.',
    '- Mention made-to-drawing work and a second-source option for new or existing parts.',
    '- Invite drawings and estimated quantities for a quotation.',
    '- Do not mention a 2009 export department.',
    '- Do not invent certifications, equipment lists, prices, lead times, or tolerances.',
    '- Do not assume the customer has a need.',
    '- A JoySky work photo will be attached. Include this sentence exactly once: ' + PHOTO_SENTENCE_EN,
    '- Do not describe the photo beyond that sentence. Never use a customer product photo.',
    '- Subject must be exactly: ' + SUBJECT,
    '- End body_en with this signature block exactly once:\n' + SIGNATURE,
    '- Sign as Grace only. Do not add a second signature.',
    '- body_zh must be a full Traditional Chinese version semantically matching body_en, for internal review only.',
    '',
    'Confirmed contact: ' + JSON.stringify({
      name: confirmedPersonName(contact) || null,
      purchasing_department: isConfirmedPurchasingDept(contact),
      email: contactEmail(contact),
    }),
    'Internal company context, do not paste into the letter: ' + JSON.stringify({
      legal: prospect.company_legal_name,
      trading: prospect.trading_name,
      country: prospect.country,
    }),
  ].join('\n');
}

function parseAiJson(raw) {
  const text = typeof raw === 'string' ? raw : (raw && (raw.response || raw.result || '')) || '';
  const match = String(text).match(/\{[\s\S]*\}/);
  if (!match) return null;
  try { return JSON.parse(match[0]); } catch { return null; }
}

export function draftHasPhoto(draft) {
  return Boolean(draft && (draft.photo_id || draft.photo_filename));
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function ensureBlankLineBeforeSignature(text, sentence) {
  if (!sentence || !text.includes(sentence)) return text;
  return text.replace(new RegExp(escapeRegExp(sentence) + '\\n+(?=Best regards,)'), sentence + '\n\n');
}

export function insertPhotoSentence(body, sentence, anchors) {
  let text = String(body || '').replace(/\r\n/g, '\n');
  if (!sentence) return text;
  if (!text.includes(sentence)) {
    let inserted = false;
    for (const anchor of anchors || []) {
      const index = text.indexOf(anchor);
      if (index < 0) continue;
      const before = text.slice(0, index).replace(/\s+$/, '');
      const after = text.slice(index).replace(/^\s+/, '');
      text = before + '\n\n' + sentence + '\n\n' + after;
      inserted = true;
      break;
    }
    if (!inserted) {
      const sign = text.search(/\nBest regards,/);
      if (sign >= 0) {
        const before = text.slice(0, sign).replace(/\s+$/, '');
        const after = text.slice(sign).replace(/^\n+/, '');
        text = before + '\n\n' + sentence + '\n\n' + after;
      } else {
        text = text.replace(/\s+$/, '') + '\n\n' + sentence + '\n';
      }
    }
  }
  return ensureBlankLineBeforeSignature(text, sentence);
}

export function stripPhotoSentence(body, sentence) {
  let text = String(body || '').replace(/\r\n/g, '\n');
  if (sentence) text = text.split(sentence).join('');
  return text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '').replace(/\n+$/, '\n');
}

export function applyPhotoToDraft(draft, prospect, photoChoice) {
  const choice = photoChoice === undefined ? selectWorkPhoto(prospect) : photoChoice;
  const next = { ...draft };
  if (choice && choice.photo) {
    next.photo_id = choice.photo.id;
    next.photo_filename = choice.photo.filename;
    next.photo_reason = choice.reason_zh || '';
    next.body_en = insertPhotoSentence(next.body_en, PHOTO_SENTENCE_EN, [
      'If you have any parts for which you are exploring new suppliers',
    ]);
    next.body_zh = insertPhotoSentence(next.body_zh, PHOTO_SENTENCE_ZH, [
      '若有正在尋找新供應商的零件',
    ]);
  } else {
    next.photo_id = null;
    next.photo_filename = null;
    next.photo_reason = null;
    next.body_en = stripPhotoSentence(next.body_en, PHOTO_SENTENCE_EN);
    next.body_zh = stripPhotoSentence(next.body_zh, PHOTO_SENTENCE_ZH);
  }
  return next;
}

export function validateDraft(draft, contact) {
  const issues = [];
  const subject = String((draft && draft.subject) || '');
  const body = String((draft && (draft.body_en || draft.body)) || '').replace(/\r\n/g, '\n');
  const zh = String((draft && draft.body_zh) || '');
  const hasPhoto = draftHasPhoto(draft);
  const first = (body.split('\n').find(line => line.trim()) || '').trim();
  if (!/^(Dear .+,|Dear Purchasing Team,|Hello,)$/.test(first)) {
    issues.push('開首稱呼不符合 Dear [確認姓名], / Dear Purchasing Team, / Hello,');
  }
  if (contact) {
    const expected = greetingFor(contact);
    if (first && first !== expected) issues.push('稱呼與已確認窗口不一致，應為 ' + expected);
  }
  if (!/\b(Good day!|Nice to meet you\.)/.test(body)) {
    issues.push('稱呼後缺少 Good day! 或 Nice to meet you.');
  }
  if (!body.includes(MATERIALS)) {
    issues.push('材料排列必須是 aluminum, brass, stainless steel, steel, and plastics');
  }
  if (/consistent dimensions|dimensions and appearance/i.test(body)) {
    issues.push('英文正文不應提到尺寸或外觀一致性');
  }
  if (/尺寸與外觀的一致性/.test(zh)) {
    issues.push('中文全文不應提到尺寸與外觀的一致性');
  }
  if (!/drawings and estimated quantities/i.test(body)) {
    issues.push('英文正文應邀請提供圖面與預估數量');
  }
  const photoMention = /attached photo shows|照片展示我們加工過的例子|附圖展示我們加工過的例子/i.test(body + '\n' + zh);
  if (hasPhoto && !body.includes(PHOTO_SENTENCE_EN)) {
    issues.push('已選擇久翔成品圖，英文正文應寫照片句子');
  }
  if (hasPhoto && zh && !zh.includes(PHOTO_SENTENCE_ZH) && !/照片展示我們加工過的例子/.test(zh)) {
    issues.push('已選擇久翔成品圖，中文全文應寫照片句子');
  }
  if (!hasPhoto && photoMention) {
    issues.push('目前沒有久翔成品圖，不應寫照片句子');
  }
  const required = [
    'Best regards,',
    'Grace',
    'JoySky Precision Co., Ltd',
    'Address: No. 636, Huanqiu Rd., Luzhu Dist., Kaohsiung City 821, Taiwan',
    'Tel: +886-7-697-0999 ext:3115',
    'Fax: +886-7-697-5353',
    'Email: joysky@joy-sky.com.tw',
    'http://www.joy-sky.com.tw',
  ];
  for (const field of required) {
    if (!body.includes(field)) issues.push('英文署名缺少：' + field);
  }
  const regardsCount = (body.match(/Best regards,/g) || []).length;
  const graceSignCount = (body.match(/^Grace$/gm) || []).length;
  if (regardsCount !== 1 || graceSignCount !== 1) issues.push('署名重複或缺少 Best regards / Grace');
  if (subject !== SUBJECT) issues.push('主旨應為 ' + SUBJECT);
  if (!zh.trim()) issues.push('缺少供審核的中文全文');
  else {
    if (!/圖面/.test(zh) || !/數量/.test(zh)) issues.push('中文全文應提到圖面與預估數量');
    if (!/鋁/.test(zh) || !/黃銅/.test(zh) || !/不鏽鋼/.test(zh) || !/塑膠/.test(zh)) {
      issues.push('中文全文材料應與英文一致');
    }
  }
  return { ok: issues.length === 0, issues };
}

function sanitizeGenerated(parsed, prospect, contact) {
  if (!parsed) return null;
  const draft = {
    subject: SUBJECT,
    body_en: ensureSignature(parsed.body_en || parsed.body || ''),
    body_zh: String(parsed.body_zh || '').trim() || chineseBody(contact, '您好！'),
    generated_by: 'ai',
  };
  const withPhoto = applyPhotoToDraft(draft, prospect);
  const check = validateDraft(withPhoto, contact);
  return check.ok ? withPhoto : null;
}

export async function generateDraftContent(env, prospect) {
  const contact = pickContact(prospect);
  if (!contact || !contactEmail(contact)) {
    return { error: '沒有可用的收件 Email，無法產生草稿。' };
  }
  if (env.JOYSKY_AI_STUB === 'ok') {
    const draft = applyPhotoToDraft(stubDraft(prospect, contact), prospect);
    return { contact, ...draft, validation: validateDraft(draft, contact) };
  }
  if (env.JOYSKY_AI_STUB === 'fail' || !env.AI || typeof env.AI.run !== 'function') {
    const draft = applyPhotoToDraft(templateDraft(prospect, contact), prospect);
    return { contact, ...draft, validation: validateDraft(draft, contact) };
  }
  try {
    const result = await env.AI.run(AI_MODEL, {
      messages: [
        { role: 'system', content: 'You write warm supplier introduction emails. Reply with JSON only.' },
        { role: 'user', content: buildPrompt(prospect, contact) },
      ],
      max_tokens: 900,
    });
    const clean = sanitizeGenerated(parseAiJson(result), prospect, contact);
    if (clean) return { contact, ...clean, validation: validateDraft(clean, contact) };
  } catch {
    // Fall through to the deterministic template.
  }
  const draft = applyPhotoToDraft(templateDraft(prospect, contact), prospect);
  return { contact, ...draft, validation: validateDraft(draft, contact) };
}

export { AI_MODEL };
