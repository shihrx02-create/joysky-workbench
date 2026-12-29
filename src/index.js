/**
 * JoySky 工作台 - Cloudflare Worker + D1 (精簡穩定版)
 */
import { handleMailWorkerRpc, handleDraftApi, handleSendApi, handleMailWorkspaceApi, maybeAutoDraft } from './mail.js';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Workbench-Key',
};

const JSON_FIELDS = ['product_sources', 'photo_sources', 'scale', 'factory_footprint', 'contacts', 'dedupe'];
const WRITABLE_FIELDS = [
  'batch_date', 'original_batch_date', 'company_legal_name', 'trading_name',
  'country', 'website', 'industry', 'company_summary_zh', 'product_name', 'product_model',
  'product_application_zh', 'part_name', 'entry_point_zh', 'why_fit_zh', 'confirmed_material',
  'unknowns', 'product_sources', 'photo_sources', 'scale', 'factory_footprint', 'contacts',
  'dedupe', 'research_status', 'delivery_status', 'review_status', 'review_note',
  'selected_product', 'selected_contact',
];
const SUMMARY_COLUMNS = [
  'prospect_id', 'batch_date', 'company_legal_name', 'trading_name', 'country',
  'website', 'product_name', 'part_name', 'review_status', 'last_updated',
].join(', ');

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  });
}

function safeParse(str, fallback) {
  if (str == null || str === '') return fallback;
  if (typeof str !== 'string') return str;
  try { return JSON.parse(str); } catch { return fallback; }
}

function rowToProspect(row) {
  if (!row) return null;
  return {
    ...row,
    product_sources: safeParse(row.product_sources, []),
    photo_sources: safeParse(row.photo_sources, []),
    scale: safeParse(row.scale, null),
    factory_footprint: safeParse(row.factory_footprint, []),
    contacts: safeParse(row.contacts, []),
    dedupe: safeParse(row.dedupe, {}),
  };
}

function encodeField(key, value) {
  if (JSON_FIELDS.includes(key)) {
    if (value === undefined) return null;
    return JSON.stringify(value);
  }
  return value === undefined ? null : value;
}

function checkAuth(request, env) {
  const expected = env.WORKBENCH_PASSWORD;
  if (!expected) return false;
  const key = request.headers.get('X-Workbench-Key') || '';
  const auth = request.headers.get('Authorization') || '';
  if (key === expected) return true;
  if (auth.startsWith('Bearer ') && auth.slice(7) === expected) return true;
  return false;
}

function prospectFilters(url) {
  const status = url.searchParams.get('status');
  const date = url.searchParams.get('date');
  const q = url.searchParams.get('q');
  let where = ' WHERE 1=1';
  const params = [];
  if (status && status !== 'all') { where += ' AND review_status = ?'; params.push(status); }
  if (date) { where += ' AND batch_date = ?'; params.push(date); }
  if (q) {
    where += ' AND (company_legal_name LIKE ? OR trading_name LIKE ? OR country LIKE ? OR product_name LIKE ? OR part_name LIKE ?)';
    const like = '%' + q + '%';
    params.push(like, like, like, like, like);
  }
  return { where, params };
}

function parsePage(url) {
  const rawLimit = parseInt(url.searchParams.get('limit') || '50', 10);
  const rawOffset = parseInt(url.searchParams.get('offset') || '0', 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 200) : 50;
  const offset = Number.isFinite(rawOffset) ? Math.max(rawOffset, 0) : 0;
  return { limit, offset };
}

function mergeProspect(existing, body) {
  const merged = { ...existing };
  for (const key of WRITABLE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(body, key)) merged[key] = body[key];
  }
  merged.prospect_id = existing.prospect_id;
  merged.last_updated = new Date().toISOString();
  return merged;
}

async function writeProspect(env, prospect) {
  await env.DB.prepare(`
    UPDATE prospects SET
      batch_date=?, original_batch_date=?, company_legal_name=?, trading_name=?,
      country=?, website=?, industry=?, company_summary_zh=?, product_name=?, product_model=?,
      product_application_zh=?, part_name=?, entry_point_zh=?, why_fit_zh=?, confirmed_material=?,
      unknowns=?, product_sources=?, photo_sources=?, scale=?, factory_footprint=?, contacts=?,
      dedupe=?, research_status=?, delivery_status=?, review_status=?, review_note=?,
      selected_product=?, selected_contact=?, last_updated=?
    WHERE prospect_id=?
  `).bind(
    prospect.batch_date, prospect.original_batch_date, prospect.company_legal_name, prospect.trading_name || null,
    prospect.country || null, prospect.website || null, prospect.industry || null, prospect.company_summary_zh || null,
    prospect.product_name || null, prospect.product_model || null, prospect.product_application_zh || null,
    prospect.part_name || null, prospect.entry_point_zh || null, prospect.why_fit_zh || null, prospect.confirmed_material || null,
    prospect.unknowns || null,
    encodeField('product_sources', prospect.product_sources || []),
    encodeField('photo_sources', prospect.photo_sources || []),
    encodeField('scale', prospect.scale == null ? null : prospect.scale),
    encodeField('factory_footprint', prospect.factory_footprint || []),
    encodeField('contacts', prospect.contacts || []),
    encodeField('dedupe', prospect.dedupe || {}),
    prospect.research_status || 'qualified', prospect.delivery_status || 'ready',
    prospect.review_status || 'pending', prospect.review_note || null,
    prospect.selected_product || null, prospect.selected_contact || null,
    prospect.last_updated, prospect.prospect_id
  ).run();
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: CORS });
    }

    if ((path.startsWith('/work-photos/') || path.startsWith('/mail-assets/')) && request.method === 'GET') {
      if (!env.ASSETS || typeof env.ASSETS.fetch !== 'function') {
        return new Response('Mail asset unavailable', { status: 503 });
      }
      return env.ASSETS.fetch(request);
    }

    // Mail worker RPC uses HMAC pairing auth, not the workbench password.
    if (path === '/api/mail-worker') {
      try {
        return await handleMailWorkerRpc(request, env);
      } catch (err) {
        return json({ error: err.message || String(err) }, 500);
      }
    }

    // API
    if (path.startsWith('/api/')) {
      if (!env.WORKBENCH_PASSWORD) {
        return json({ error: 'WORKBENCH_PASSWORD is not configured' }, 503);
      }
      if (!checkAuth(request, env)) {
        return json({ error: 'Unauthorized' }, 401);
      }
      try {
        if (path === '/api/prospects' && request.method === 'GET') {
          const { where, params } = prospectFilters(url);
          const { limit, offset } = parsePage(url);
          const countRow = await env.DB.prepare('SELECT COUNT(*) AS total FROM prospects' + where).bind(...params).first();
          const { results } = await env.DB.prepare(
            'SELECT ' + SUMMARY_COLUMNS + ' FROM prospects' + where + ' ORDER BY batch_date DESC, last_updated DESC LIMIT ? OFFSET ?'
          ).bind(...params, limit, offset).all();
          return json({
            items: results || [],
            total: countRow ? countRow.total : 0,
            limit,
            offset,
          });
        }

        if (path.match(/^\/api\/prospects\/[^/]+$/) && request.method === 'GET') {
          const id = decodeURIComponent(path.split('/').pop());
          const row = await env.DB.prepare('SELECT * FROM prospects WHERE prospect_id = ?').bind(id).first();
          if (!row) return json({ error: 'Not found' }, 404);
          return json(rowToProspect(row));
        }

        if (path === '/api/prospects' && request.method === 'POST') {
          const body = await request.json();
          if (!body.prospect_id) body.prospect_id = 'p_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
          if (!body.batch_date) body.batch_date = new Date().toISOString().slice(0, 10);
          if (!body.original_batch_date) body.original_batch_date = body.batch_date;
          body.last_updated = new Date().toISOString();

          await env.DB.prepare(`
            INSERT INTO prospects (
              prospect_id, batch_date, original_batch_date, company_legal_name, trading_name,
              country, website, industry, company_summary_zh, product_name, product_model,
              product_application_zh, part_name, entry_point_zh, why_fit_zh, confirmed_material,
              unknowns, product_sources, photo_sources, scale, factory_footprint, contacts,
              dedupe, research_status, delivery_status, review_status, review_note, last_updated
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          `).bind(
            body.prospect_id, body.batch_date, body.original_batch_date, body.company_legal_name, body.trading_name || null,
            body.country || null, body.website || null, body.industry || null, body.company_summary_zh || null,
            body.product_name || null, body.product_model || null, body.product_application_zh || null,
            body.part_name || null, body.entry_point_zh || null, body.why_fit_zh || null, body.confirmed_material || null,
            body.unknowns || null,
            JSON.stringify(body.product_sources || []), JSON.stringify(body.photo_sources || []),
            JSON.stringify(body.scale || null), JSON.stringify(body.factory_footprint || []),
            JSON.stringify(body.contacts || []), JSON.stringify(body.dedupe || {}),
            body.research_status || 'qualified', body.delivery_status || 'ready',
            body.review_status || 'pending', body.review_note || null, body.last_updated
          ).run();
          return json(body, 201);
        }

        if (path.match(/^\/api\/prospects\/[^/]+$/) && request.method === 'PUT') {
          const id = decodeURIComponent(path.split('/').pop());
          const body = await request.json();
          const row = await env.DB.prepare('SELECT * FROM prospects WHERE prospect_id = ?').bind(id).first();
          if (!row) return json({ error: 'Not found' }, 404);
          const merged = mergeProspect(rowToProspect(row), body || {});
          if (!merged.company_legal_name) return json({ error: 'company_legal_name is required' }, 400);
          await writeProspect(env, merged);
          const becameApproved = (row.review_status || '') !== 'approved' && merged.review_status === 'approved';
          if (becameApproved) {
            const task = maybeAutoDraft(env, id).catch(() => {});
            if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(task);
            else await task;
          }
          return json(merged);
        }

        if (path.match(/^\/api\/prospects\/[^/]+$/) && request.method === 'DELETE') {
          const id = decodeURIComponent(path.split('/').pop());
          await env.DB.prepare('DELETE FROM prospects WHERE prospect_id = ?').bind(id).run();
          return json({ ok: true });
        }

        if (path === '/api/mail-workspace' || path.startsWith('/api/mail-workspace/')) {
          return handleMailWorkspaceApi(request, env, url);
        }

        const draftMatch = path.match(/^\/api\/prospects\/([^/]+)\/draft$/);
        if (draftMatch) {
          return handleDraftApi(request, env, decodeURIComponent(draftMatch[1]));
        }

        const sendMatch = path.match(/^\/api\/prospects\/([^/]+)\/send$/);
        if (sendMatch) {
          return handleSendApi(request, env, decodeURIComponent(sendMatch[1]));
        }

        if (path === '/api/stats' && request.method === 'GET') {
          const today = new Date().toISOString().slice(0, 10);
          const { results: all } = await env.DB.prepare('SELECT review_status, batch_date FROM prospects').all();
          const todayList = all.filter(r => r.batch_date === today);
          const byStatus = {};
          all.forEach(r => {
            const s = r.review_status || 'pending';
            byStatus[s] = (byStatus[s] || 0) + 1;
          });
          return json({
            today,
            today_count: todayList.length,
            today_approved: todayList.filter(r => r.review_status === 'approved').length,
            today_pending: todayList.filter(r => r.review_status === 'pending').length,
            total: all.length,
            by_status: byStatus,
          });
        }

        return json({ error: 'Not found' }, 404);
      } catch (err) {
        return json({ error: err.message || String(err) }, 500);
      }
    }

    // Frontend
    return new Response(HTML, {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  },
};

const HTML = `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>JoySky 工作台</title>
<style>
:root{--bg:#f4f6f9;--surface:#fff;--border:#e2e8f0;--text:#1e293b;--muted:#64748b;--primary:#0f766e;--primary-light:#ccfbf1;--accent:#0369a1}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--text);font-size:14px;line-height:1.5}
.topbar{display:flex;align-items:center;justify-content:space-between;padding:12px 20px;background:var(--surface);border-bottom:1px solid var(--border);position:sticky;top:0;z-index:50}
.logo{background:var(--primary);color:#fff;font-weight:700;padding:8px 12px;border-radius:8px;font-size:14px}
.btn{padding:8px 14px;border-radius:8px;border:1px solid transparent;font-size:13px;font-weight:500;cursor:pointer;font-family:inherit}
.btn-primary{background:var(--primary);color:#fff}.btn-ghost{background:transparent;border-color:var(--border)}.btn-danger{background:#fff;color:#b91c1c;border-color:#fecaca}
.btn:disabled{opacity:.55;cursor:not-allowed}
.mail-action-bar{position:sticky;top:0;z-index:6;display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:0 -24px 12px;padding:10px 24px;background:var(--bg);border-bottom:1px solid var(--border);box-shadow:0 1px 0 var(--border)}
.mail-action-bar .btn-row{display:flex;gap:8px;flex-wrap:wrap}
#m-send-status{color:var(--muted);font-size:12px}
.filter-bar{display:flex;gap:12px;padding:10px 20px;background:var(--surface);border-bottom:1px solid var(--border);flex-wrap:wrap;align-items:center}
.tab{padding:6px 12px;border-radius:6px;border:none;background:transparent;font-size:13px;cursor:pointer;color:var(--muted)}
.tab.active{background:var(--primary-light);color:var(--primary);font-weight:600}
.main{display:grid;grid-template-columns:320px 1fr;height:calc(100vh - 100px)}
.list{background:var(--surface);border-right:1px solid var(--border);overflow-y:auto;padding:8px}
.card{padding:12px;border-radius:8px;cursor:pointer;margin-bottom:6px;border:1px solid transparent}
.card:hover{background:#f8fafc}.card.active{background:var(--primary-light);border-color:#5eead4}
.card-name{font-weight:600;font-size:13.5px}.card-meta{font-size:11.5px;color:var(--muted);margin-top:2px}
.badge{display:inline-block;font-size:10px;padding:2px 7px;border-radius:999px;font-weight:600}
.st-pending{background:#fef3c7;color:#92400e}.st-approved{background:#dcfce7;color:#166534}
.st-rejected{background:#fee2e2;color:#991b1b}.st-existing{background:#e0e7ff;color:#3730a3}.st-review{background:#f3e8ff;color:#6b21a8}
.detail{overflow-y:auto;padding:20px 24px}
#mail-detail{padding-top:0}
#mail-content{padding-top:20px}
.empty{text-align:center;padding:60px 20px;color:var(--muted)}
.core{display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;margin:16px 0}
.block{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:14px}
.block.hi{background:#f0fdfa;border-color:#5eead4}
.block label{display:block;font-size:11px;font-weight:600;color:var(--muted);text-transform:uppercase;margin-bottom:6px}
.section{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:14px;margin-bottom:12px}
.section-title{font-size:12px;font-weight:600;color:var(--muted);margin-bottom:8px}
.modal{position:fixed;inset:0;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;z-index:100}
.modal-box{background:#fff;border-radius:12px;width:90%;max-width:700px;max-height:90vh;overflow:auto;padding:20px}
.form-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.form-group{display:flex;flex-direction:column;gap:4px}
.form-group.full{grid-column:1/-1}
.form-group label{font-size:12px;color:var(--muted)}
.form-group input,.form-group select,.form-group textarea{padding:8px 10px;border:1px solid var(--border);border-radius:6px;font-size:13px;font-family:inherit}
.hidden{display:none!important}
#login{position:fixed;inset:0;background:#0f172a;display:flex;align-items:center;justify-content:center;z-index:9999}
.login-box{background:#fff;padding:32px;border-radius:12px;width:300px;text-align:center}
.login-box input{width:100%;padding:10px;border:1px solid #e2e8f0;border-radius:8px;margin:12px 0}
.toast{position:fixed;bottom:24px;right:24px;background:#0f172a;color:#fff;padding:12px 18px;border-radius:8px;z-index:200}
.web-link{display:inline-block;margin-top:8px;color:var(--accent);word-break:break-all}
.photo-grid{display:flex;flex-wrap:wrap;gap:10px}
.photo-card{width:148px;border:1px solid var(--border);border-radius:8px;overflow:hidden;background:#f8fafc}
.photo-card img{display:block;width:148px;height:110px;object-fit:cover;cursor:pointer;background:#e2e8f0}
.photo-card .cap{padding:6px 8px;font-size:11px;color:var(--muted);line-height:1.35}
.photo-card a{color:var(--accent);font-size:11px}
.src-list{display:flex;flex-direction:column;gap:8px}
.src-item{padding:6px 0;border-bottom:1px solid #f1f5f9}
.src-item a{color:var(--accent);word-break:break-all}
.src-item .claim{font-size:12px;color:var(--muted);margin-top:2px}
.list-foot{padding:10px 8px 16px;text-align:center;color:var(--muted);font-size:12px}
#lightbox{position:fixed;inset:0;background:rgba(15,23,42,.82);display:flex;align-items:center;justify-content:center;z-index:300;padding:24px}
#lightbox img{max-width:92vw;max-height:82vh;border-radius:8px;background:#fff;cursor:pointer}
#lightbox .lb-bar{position:absolute;top:16px;right:16px;display:flex;gap:8px}
.draft-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.draft-grid .full{grid-column:1/-1}
.draft-grid label{display:block;font-size:12px;color:var(--muted);margin-bottom:4px}
.draft-grid input,.draft-grid select,.draft-grid textarea{width:100%;padding:8px 10px;border:1px solid var(--border);border-radius:6px;font-size:13px;font-family:inherit}
.send-row{padding:8px 0;border-bottom:1px solid #f1f5f9;font-size:12.5px}
.send-row .code{color:var(--muted)}
.st-queued{background:#e0f2fe;color:#075985}.st-claimed{background:#fef3c7;color:#92400e}
.st-sent{background:#dcfce7;color:#166534}.st-failed{background:#fee2e2;color:#991b1b}.st-unknown{background:#f3e8ff;color:#6b21a8}
@media(max-width:800px){.main{grid-template-columns:1fr}.core{grid-template-columns:1fr}}
</style>
</head>
<body>
<div id="login">
  <div class="login-box">
    <div style="font-size:18px;font-weight:700">JoySky 工作台</div>
    <div style="font-size:13px;color:#64748b;margin-top:4px">請輸入密碼</div>
    <input type="password" id="pwd" placeholder="密碼">
    <button class="btn btn-primary" style="width:100%" id="btn-login">進入</button>
    <div id="login-err" style="color:#dc2626;font-size:12px;margin-top:8px;display:none">密碼錯誤</div>
  </div>
</div>

<div id="app" class="hidden">
  <header class="topbar">
    <div style="display:flex;align-items:center;gap:12px">
      <div class="logo">JoySky</div>
      <div><div style="font-weight:600">海外新客開發</div><div style="font-size:12px;color:var(--muted)">Cloudflare 雲端版</div></div>
    </div>
    <div style="display:flex;gap:8px">
      <button class="btn btn-ghost" id="btn-stats">今日統計</button>
      <button class="btn btn-ghost" id="btn-review-view">審核列表</button>
      <button class="btn btn-primary" id="btn-mail-view">寄信工作區</button>
      <button class="btn btn-primary" id="btn-add">＋ 新增公司</button>
    </div>
  </header>
  <div class="filter-bar" id="review-filters">
    <input type="date" id="filter-date">
    <button class="btn btn-ghost" id="btn-today" style="padding:6px 10px">今天</button>
    <div id="tabs">
      <button class="tab active" data-s="all">全部</button>
      <button class="tab" data-s="pending">待審核</button>
      <button class="tab" data-s="approved">已通過</button>
      <button class="tab" data-s="rejected">已排除</button>
      <button class="tab" data-s="existing">現有客戶</button>
      <button class="tab" data-s="review">待複核</button>
    </div>
    <input type="search" id="search" placeholder="搜尋公司、產品…" style="padding:6px 10px;border:1px solid var(--border);border-radius:6px;width:180px">
  </div>
  <div class="main" id="review-main">
    <div class="list" id="list"></div>
    <div class="detail" id="detail">
      <div class="empty" id="empty">請選擇左側公司開始審核</div>
      <div id="detail-content" class="hidden">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:12px">
          <div>
            <h2 id="d-name" style="font-size:20px"></h2>
            <div style="font-size:13px;margin-top:4px">
              <span id="d-country" style="background:#e0f2fe;color:#0369a1;padding:2px 8px;border-radius:4px;font-size:12px"></span>
              <span id="d-scale" style="margin-left:8px;color:var(--muted)"></span>
            </div>
            <div>
              <a id="d-web" class="web-link" href="#" target="_blank" rel="noopener noreferrer"></a>
            </div>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <select id="d-status">
              <option value="pending">待審核</option>
              <option value="approved">已通過</option>
              <option value="rejected">已排除</option>
              <option value="existing">現有客戶</option>
              <option value="review">待複核</option>
            </select>
            <button class="btn btn-primary" id="btn-save-review">儲存審核</button>
          </div>
        </div>
        <div class="core">
          <div class="block"><label>公司在做什麼</label><p id="d-summary"></p></div>
          <div class="block"><label>主要產品及用途</label><p id="d-product"></p></div>
          <div class="block hi"><label>久翔可切入的零件</label><p id="d-entry"></p></div>
        </div>
        <div class="section"><div class="section-title">產品照片</div><div id="d-photos"></div></div>
        <div class="section"><div class="section-title">產品來源</div><div id="d-sources"></div></div>
        <div class="section"><div class="section-title">聯絡窗口</div><div id="d-contacts"></div></div>
        <div class="section">
          <div class="section-title">Grace 審核備註</div>
          <textarea id="d-note" rows="3" style="width:100%;padding:8px;border:1px solid var(--border);border-radius:6px;font-family:inherit"></textarea>
        </div>
        <div style="display:flex;gap:8px">
          <button class="btn btn-ghost" id="btn-edit">編輯</button>
        </div>
      </div>
    </div>
  </div>
  <div class="filter-bar hidden" id="mail-filters">
    <div id="mail-tabs">
      <button class="tab" data-ms="all">全部</button>
      <button class="tab" data-ms="no_draft">尚無草稿</button>
      <button class="tab active" data-ms="drafted">已有草稿</button>
      <button class="tab" data-ms="queued">已排隊</button>
      <button class="tab" data-ms="sent">已寄出</button>
      <button class="tab" data-ms="failed">失敗</button>
      <button class="tab" data-ms="skipped">已略過</button>
    </div>
  </div>
  <div class="main hidden" id="mail-main">
    <div class="list" id="mail-list"></div>
    <div class="detail" id="mail-detail">
      <div class="empty" id="mail-empty">請選擇已通過的公司來檢查開發信</div>
      <div id="mail-content" class="hidden">
        <h2 id="m-name" style="font-size:20px"></h2>
        <div id="m-meta" style="font-size:13px;color:var(--muted);margin:6px 0 8px"></div>
        <div id="m-website" style="margin:0 0 12px"></div>
        <div id="m-action-bar" class="mail-action-bar">
          <div id="m-action-buttons" class="btn-row">
            <button class="btn btn-ghost" id="btn-mail-save">儲存草稿</button>
            <button class="btn btn-ghost" id="btn-mail-regen">重新產生草稿</button>
            <button class="btn btn-primary" id="btn-mail-send">確認寄出</button>
            <button class="btn btn-danger" id="btn-mail-remove">不適合，移除</button>
          </div>
          <div id="m-send-status"></div>
        </div>
        <div id="m-skip" class="section hidden"></div>
        <div class="section">
          <div class="section-title">開發信草稿</div>
          <div class="draft-grid">
            <div class="full"><label>收件者</label><input id="m-recipient" readonly></div>
            <div class="full"><label>主旨</label><input id="m-subject" maxlength="80"></div>
            <div class="full"><label>英文正文（實際寄出）</label><textarea id="m-body" rows="22"></textarea></div>
            <div class="full"><label>中文全文（供審核，不會寄出）</label><textarea id="m-zh" rows="18"></textarea></div>
            <div class="full" id="m-preview-box">
              <label id="m-preview-label">寄出預覽（收件者看到的格式）</label>
              <div id="m-sent-meta" class="hidden" style="margin:8px 0;font-size:13px;color:var(--muted)"></div>
              <div id="m-preview" style="margin:8px 0;padding:14px;border:1px solid var(--border);border-radius:8px;background:#fff;font-family:Arial,Calibri,sans-serif;font-size:14px;line-height:1.5;color:#1f2933"></div>
              <div id="m-attach" style="font-size:12px;color:var(--muted)">附件：JoySky_Capabilities.pdf</div>
            </div>
            <div class="full" id="m-validation" style="font-size:12px;color:#92400e"></div>
          </div>
          <div id="m-send-history" style="margin-top:8px"></div>
        </div>
      </div>
    </div>
  </div>
</div>

<div id="modal" class="modal hidden">
  <div class="modal-box">
    <h3 id="form-title" style="margin-bottom:12px">新增公司</h3>
    <div class="form-grid">
      <div class="form-group"><label>法律名稱 *</label><input id="f-legal"></div>
      <div class="form-group"><label>國家 *</label>
        <select id="f-country"><option value="">選擇</option>
          <option>United States</option><option>Australia</option><option>United Kingdom</option>
          <option>Germany</option><option>Switzerland</option><option>Canada</option>
          <option>Sweden</option><option>Netherlands</option><option>France</option><option>Italy</option>
          <option>美國</option><option>德國</option><option>英國</option><option>瑞士</option>
          <option>加拿大</option><option>瑞典</option><option>荷蘭</option><option>法國</option>
          <option>義大利</option><option>芬蘭</option><option>丹麥</option><option>挪威</option>
          <option>澳洲</option><option>Other</option>
        </select>
      </div>
      <div class="form-group full"><label>官網 *</label><input id="f-web" placeholder="https://"></div>
      <div class="form-group full"><label>公司在做什麼（中文）*</label><input id="f-summary"></div>
      <div class="form-group"><label>產品名稱 *</label><input id="f-product"></div>
      <div class="form-group"><label>切入零件名稱 *</label><input id="f-part"></div>
      <div class="form-group full"><label>產品用途（中文）*</label><input id="f-app"></div>
      <div class="form-group full"><label>久翔切入點說明 *</label><textarea id="f-entry" rows="2"></textarea></div>
      <div class="form-group"><label>聯絡人姓名 *</label><input id="f-cname"></div>
      <div class="form-group"><label>職稱 *</label><input id="f-ctitle"></div>
      <div class="form-group"><label>工作 Email *</label><input id="f-cemail" type="email"></div>
      <div class="form-group"><label>批次日期</label><input id="f-date" type="date"></div>
      <div class="form-group full"><label>營收／人數／來源</label><input id="f-scale" placeholder="e.g. USD 12M 2024 / 180 employees / annual report"></div>
      <div class="form-group full"><label>產品圖連結（每行一個）</label><textarea id="f-photos" rows="2"></textarea></div>
    </div>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px">
      <button class="btn btn-ghost" id="btn-cancel">取消</button>
      <button class="btn btn-primary" id="btn-save">儲存</button>
    </div>
  </div>
</div>
<div id="lightbox" class="hidden">
  <div class="lb-bar">
    <a id="lightbox-open" class="btn btn-primary" href="#" target="_blank" rel="noopener noreferrer">開原圖</a>
    <button class="btn btn-ghost" id="lightbox-close" style="background:#fff">關閉</button>
  </div>
  <img id="lightbox-img" alt="">
</div>
<div id="send-modal" class="modal hidden">
  <div class="modal-box" style="max-width:520px">
    <h3 style="margin-bottom:12px">確認寄出</h3>
    <p style="margin-bottom:8px">請再次確認收件者與主旨。確認後才會排入寄送佇列，系統不會自動寄出。</p>
    <p><b>收件者：</b><span id="send-confirm-recipient"></span></p>
    <p><b>主旨：</b><span id="send-confirm-subject"></span></p>
    <p><b>官網：</b><span id="send-confirm-website"></span></p>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px">
      <button class="btn btn-ghost" id="btn-send-cancel">取消</button>
      <button class="btn btn-primary" id="btn-send-ok">確認寄出</button>
    </div>
  </div>
</div>
<div id="remove-modal" class="modal hidden">
  <div class="modal-box" style="max-width:520px">
    <h3 style="margin-bottom:12px">不適合，移除</h3>
    <p style="margin-bottom:8px">確認後會把這家公司改為已排除，並從寄信工作區拿掉。草稿會保留。</p>
    <label for="remove-reason" style="display:block;margin:10px 0 6px">原因（選填）</label>
    <input id="remove-reason" maxlength="200" placeholder="例如：重新看官網後產品不符" style="width:100%;padding:8px;border:1px solid var(--border);border-radius:6px;font-family:inherit">
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px">
      <button class="btn btn-ghost" id="btn-remove-cancel">取消</button>
      <button class="btn btn-danger" id="btn-remove-ok">確認移除</button>
    </div>
  </div>
</div>
<div id="toast" class="toast hidden"></div>

<script>
const API='/api';
const PAGE_SIZE=50;
let key=sessionStorage.getItem('jk')||'';
let list=[], cur=null, current=null, filter={s:'all',date:'',q:''};
let total=0, offset=0, loading=false, loadSeq=0, searchTimer=null;
let formPhotoSnapshot='';
let formScaleSnapshot='';

function toast(m){const t=document.getElementById('toast');t.textContent=m;t.classList.remove('hidden');setTimeout(()=>t.classList.add('hidden'),2500)}
function today(){return new Date().toISOString().slice(0,10)}
function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}
function attr(s){return esc(s).replace(/"/g,'&quot;')}
function asArray(v){
  if(!v)return [];
  if(Array.isArray(v))return v;
  if(typeof v==='string'){
    try{const p=JSON.parse(v);return Array.isArray(p)?p:[v]}catch(e){return v.trim()?[v]:[]}
  }
  if(typeof v==='object')return [v];
  return [];
}
function isHttp(u){return /^https?:\\/\\//i.test(String(u||''))}
function websiteHref(w){
  w=String(w||'').trim();
  if(!w)return '';
  if(isHttp(w))return w;
  return 'https://'+w.replace(/^\\/\\//,'');
}
function mailWebsiteHref(w){
  let value=String(w||'').trim();
  if(!value)return '';
  if(value.indexOf('//')===0)value='https:'+value;
  else if(!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value))value='https://'+value;
  try{
    const url=new URL(value);
    if(url.protocol!=='http:'&&url.protocol!=='https:')return '';
    return url.href;
  }catch(e){return ''}
}
function mailWebsiteHtml(website){
  const href=mailWebsiteHref(website);
  if(!href)return '<span style="color:#94a3b8">無官網</span>';
  return '<a href="'+attr(href)+'" target="_blank" rel="noopener" onclick="event.stopPropagation()">官網 ↗</a>';
}
function isImageUrl(u){
  u=String(u||'').trim();
  if(!u)return false;
  if(u.indexOf('data:image')===0)return true;
  if(!isHttp(u))return false;
  const low=u.toLowerCase();
  if(/\\.(png|jpe?g|gif|webp|svg|bmp|avif)(\\?|#|$)/.test(low))return true;
  if(/wp-content\\/uploads\\/|wixstatic\\.com|i0\\.wp\\.com|imgix|cloudinary|\\/images\\/|\\/image\\//.test(low) && !/\\.pdf(\\?|#|$)/.test(low) && !/\\.html?(\\?|#|$)/.test(low))return true;
  return false;
}
function itemUrls(item){
  if(typeof item==='string')return [item];
  if(!item||typeof item!=='object')return [];
  return [item.sourceImage,item.sourceImageUrl,item.originalUrl,item.preview,item.src,item.url,item.source,item.sourcePage,item.productSource,item.href].filter(Boolean);
}
function imageFromItem(item){
  const urls=itemUrls(item);
  for(let i=0;i<urls.length;i++){if(isImageUrl(urls[i]))return urls[i]}
  return '';
}
function pageFromItem(item){
  if(typeof item==='string')return isHttp(item)?item:'';
  if(!item||typeof item!=='object')return '';
  const keys=['url','source','sourcePage','productSource','href','sourceImage'];
  for(let i=0;i<keys.length;i++){
    const v=item[keys[i]];
    if(isHttp(v))return v;
  }
  return '';
}
function captionFromItem(item){
  if(!item||typeof item==='string')return '';
  return item.caption||item.alt||item.label||item.kindLabel||item.kind||item.thumbnailLabel||'';
}
function legacyRecord(p){
  const dedupe=p&&p.dedupe||{};
  const legacy=dedupe.legacy_import||{};
  return legacy.record||{};
}
function collectPhotoItems(p){
  const rec=legacyRecord(p);
  const photos=asArray(p.photo_sources);
  const gallery=asArray((rec.backupGalleryReference||{}).images);
  const visual=asArray((rec.productVisualLinks||{}).sources);
  const items=[];
  const seen={};
  function add(item){
    const img=imageFromItem(item);
    const page=pageFromItem(item);
    const key=(img||'')+'|'+(page||'')+'|'+(typeof item==='string'?item:JSON.stringify(item).slice(0,180));
    if(seen[key])return;
    seen[key]=1;
    items.push(item);
  }
  photos.forEach(add);
  if(!photos.some(imageFromItem))gallery.forEach(add);
  if(!items.some(imageFromItem))visual.forEach(add);
  if(!items.some(imageFromItem)){
    asArray(p.product_sources).forEach(src=>{
      if(imageFromItem(src) || (src&&src.imageUrl)) add(typeof src==='object'?Object.assign({url:src.imageUrl||src.url}, src):src);
    });
  }
  return items;
}
function sourceEntries(list){
  return asArray(list).map(item=>{
    if(typeof item==='string')return {url:item, claim:''};
    if(!item||typeof item!=='object')return null;
    const url=item.url||item.source||item.href||item.sourcePage||item.productSource||'';
    return {url:url, claim:item.claim||item.label||item.qualification||item.title||''};
  }).filter(x=>x && x.url);
}
function scaleText(scale){
  if(!scale)return '';
  if(typeof scale==='string')return scale;
  let sc='';
  if(scale.revenue)sc=scale.revenue+' '+(scale.currency||'')+' ('+(scale.year||'')+')';
  if(scale.headcount)sc+=(sc?' / ':'')+'HC '+scale.headcount;
  if(!sc && scale.original_employees){
    const e=scale.original_employees;
    if(e.range&&e.range.length)sc='員工 '+e.range.join('-');
    else if(e.minimum!=null)sc='員工 '+e.minimum+(e.maximum&&e.maximum!==e.minimum?'-'+e.maximum:'');
  }
  if(!sc && scale.source)sc=scale.source;
  return sc;
}
function formScaleValue(scale){
  if(!scale)return '';
  if(typeof scale==='string')return scale;
  const joined=[scale.revenue,scale.currency,scale.year,scale.headcount,scale.source].filter(Boolean).join(' / ');
  return joined || scaleText(scale);
}
function formPhotoValue(p){
  return collectPhotoItems(p).map(item=>{
    if(typeof item==='string')return item;
    return imageFromItem(item)||pageFromItem(item)||item.src||item.url||'';
  }).filter(Boolean).join('\\n');
}

async function api(method,path,body){
  const o={method,headers:{'Content-Type':'application/json','X-Workbench-Key':key}};
  if(body)o.body=JSON.stringify(body);
  const r=await fetch(API+path,o);
  if(r.status===401){sessionStorage.removeItem('jk');key='';document.getElementById('login').style.display='flex';document.getElementById('app').classList.add('hidden');throw new Error('密碼錯誤或已過期')}
  if(!r.ok){const e=await r.json().catch(()=>({}));throw new Error(e.error||r.statusText)}
  return r.json();
}

function tryLogin(){
  const p=document.getElementById('pwd').value;
  if(!p)return;
  key=p;
  fetch(API+'/stats',{headers:{'X-Workbench-Key':p}}).then(r=>{
    if(r.ok){sessionStorage.setItem('jk',p);document.getElementById('login').style.display='none';document.getElementById('app').classList.remove('hidden');document.getElementById('login-err').style.display='none';load();if(view==='mail')setView('mail')}
    else{document.getElementById('login-err').style.display='block';key=''}
  }).catch(()=>{document.getElementById('login-err').style.display='block';key=''});
}

function listQuery(nextOffset){
  let q='?limit='+PAGE_SIZE+'&offset='+nextOffset;
  if(filter.s!=='all')q+='&status='+encodeURIComponent(filter.s);
  if(filter.date)q+='&date='+encodeURIComponent(filter.date);
  if(filter.q)q+='&q='+encodeURIComponent(filter.q);
  return q;
}

async function load(reset){
  if(reset===false && loading)return;
  const seq=++loadSeq;
  if(reset!==false){offset=0;list=[]}
  loading=true;
  try{
    const data=await api('GET','/prospects'+listQuery(offset));
    if(seq!==loadSeq)return;
    const items=Array.isArray(data)?data:(data.items||[]);
    total=Array.isArray(data)?items.length:(data.total||items.length);
    list=reset===false?list.concat(items):items;
    offset=list.length;
    renderList();
  }catch(e){if(seq===loadSeq)toast(e.message)}
  if(seq===loadSeq)loading=false;
}

function renderList(){
  const el=document.getElementById('list');
  if(!list.length){el.innerHTML='<div style="padding:20px;color:#94a3b8;text-align:center">尚無公司</div>';return}
  el.innerHTML=list.map(p=>'<div class="card '+(p.prospect_id===cur?'active':'')+'" data-id="'+attr(p.prospect_id)+'"><div class="card-name">'+esc(p.company_legal_name||'未命名')+'</div><div class="card-meta">'+esc(p.country||'')+' <span class="badge st-'+(p.review_status||'pending')+'">'+(p.review_status||'pending')+'</span></div><div class="card-meta">'+esc(p.part_name||p.product_name||'')+'</div></div>').join('')
    +'<div class="list-foot">已顯示 '+list.length+' / '+total+(list.length<total?'<div style="margin-top:8px"><button class="btn btn-ghost" id="btn-more">載入更多</button></div>':'')+'</div>';
  el.querySelectorAll('.card').forEach(c=>c.onclick=()=>select(c.dataset.id));
  const more=document.getElementById('btn-more');
  if(more)more.onclick=()=>load(false);
}

function renderPhotos(p){
  const items=collectPhotoItems(p);
  const el=document.getElementById('d-photos');
  if(!items.length){el.innerHTML='<span style="color:#94a3b8">尚無產品照片</span>';return}
  el.innerHTML='<div class="photo-grid">'+items.map((item,i)=>{
    const img=imageFromItem(item);
    const page=pageFromItem(item);
    const cap=captionFromItem(item);
    let html='<div class="photo-card">';
    if(img){
      html+='<img src="'+attr(img)+'" alt="'+attr(cap||'產品照片')+'" data-full="'+attr(img)+'" data-page="'+attr(page||img)+'">';
    }else{
      html+='<div class="cap" style="min-height:110px;display:flex;align-items:center">此筆僅有來源頁，沒有可直接顯示的圖檔</div>';
    }
    html+='<div class="cap">'+(cap?esc(cap)+'<br>':'');
    if(page)html+='<a href="'+attr(page)+'" target="_blank" rel="noopener noreferrer">開啟來源</a>';
    else if(img)html+='<a href="'+attr(img)+'" target="_blank" rel="noopener noreferrer">開原圖</a>';
    html+='</div></div>';
    return html;
  }).join('')+'</div>';
  el.querySelectorAll('img').forEach(img=>{
    img.onerror=()=>{img.style.display='none'};
    img.onclick=()=>openLightbox(img.dataset.full, img.dataset.page||img.dataset.full);
  });
}

function renderSources(p){
  const rec=legacyRecord(p);
  const entries=sourceEntries(p.product_sources);
  asArray((rec.productVisualLinks||{}).sources).forEach(item=>{
    const url=pageFromItem(item)||imageFromItem(item);
    if(url && !entries.some(e=>e.url===url)) entries.push({url:url, claim:captionFromItem(item)});
  });
  const el=document.getElementById('d-sources');
  if(!entries.length){el.innerHTML='<span style="color:#94a3b8">尚無產品來源</span>';return}
  el.innerHTML='<div class="src-list">'+entries.map(e=>'<div class="src-item"><a href="'+attr(e.url)+'" target="_blank" rel="noopener noreferrer">'+esc(e.url)+'</a>'+(e.claim?'<div class="claim">'+esc(e.claim)+'</div>':'')+'</div>').join('')+'</div>';
}

function openLightbox(src, page){
  const box=document.getElementById('lightbox');
  const img=document.getElementById('lightbox-img');
  const open=document.getElementById('lightbox-open');
  img.src=src;
  img.onclick=()=>window.open(page||src,'_blank','noopener');
  open.href=page||src;
  box.classList.remove('hidden');
}
function closeLightbox(){document.getElementById('lightbox').classList.add('hidden');document.getElementById('lightbox-img').src=''}

function fillDetail(p){
  current=p;
  document.getElementById('empty').classList.add('hidden');
  document.getElementById('detail-content').classList.remove('hidden');
  document.getElementById('d-name').textContent=p.company_legal_name||'';
  document.getElementById('d-country').textContent=p.country||'';
  const w=document.getElementById('d-web');
  const href=websiteHref(p.website);
  if(href){w.href=href;w.textContent=p.website;w.classList.remove('hidden')}
  else{w.removeAttribute('href');w.textContent='';}
  document.getElementById('d-scale').textContent=scaleText(p.scale)||'';
  document.getElementById('d-summary').textContent=p.company_summary_zh||'-';
  document.getElementById('d-product').textContent=(p.product_name||'')+(p.product_application_zh?' - '+p.product_application_zh:'');
  document.getElementById('d-entry').textContent=(p.part_name?p.part_name+': ':'')+(p.entry_point_zh||'-');
  document.getElementById('d-status').value=p.review_status||'pending';
  document.getElementById('d-note').value=p.review_note||'';
  renderPhotos(p);
  renderSources(p);
  const cs=asArray(p.contacts);
  document.getElementById('d-contacts').innerHTML=cs.length?cs.map(c=>'<div style="padding:6px 0;border-bottom:1px solid #f1f5f9"><b>'+esc(c.name)+'</b> <span style="color:#64748b">'+esc(c.title||c.role)+'</span><br><a href="mailto:'+attr(c.email)+'" style="color:var(--accent)">'+esc(c.email)+'</a></div>').join(''):'<span style="color:#94a3b8">尚無窗口</span>';
}

async function select(id){
  cur=id;
  renderList();
  document.getElementById('empty').classList.add('hidden');
  document.getElementById('detail-content').classList.remove('hidden');
  document.getElementById('d-name').textContent='載入中…';
  try{
    const p=await api('GET','/prospects/'+encodeURIComponent(id));
    if(cur!==id)return;
    fillDetail(p);
  }catch(e){
    toast(e.message);
    document.getElementById('empty').classList.remove('hidden');
    document.getElementById('detail-content').classList.add('hidden');
  }
}

function ensureCountryOption(value){
  const sel=document.getElementById('f-country');
  if(!value)return;
  if(![...sel.options].some(o=>o.value===value||o.textContent===value)){
    const opt=document.createElement('option');
    opt.value=value;opt.textContent=value;sel.appendChild(opt);
  }
  sel.value=value;
}

function openForm(edit){
  document.getElementById('modal').classList.remove('hidden');
  document.getElementById('form-title').textContent=edit?'編輯公司':'新增公司';
  document.getElementById('f-legal').value='';
  document.getElementById('f-country').value='';
  document.getElementById('f-web').value='';
  document.getElementById('f-summary').value='';
  document.getElementById('f-product').value='';
  document.getElementById('f-part').value='';
  document.getElementById('f-app').value='';
  document.getElementById('f-entry').value='';
  document.getElementById('f-cname').value='';
  document.getElementById('f-ctitle').value='';
  document.getElementById('f-cemail').value='';
  document.getElementById('f-date').value=today();
  document.getElementById('f-scale').value='';
  document.getElementById('f-photos').value='';
  document.getElementById('modal').dataset.edit=edit||'';
  formPhotoSnapshot='';
  formScaleSnapshot='';
  if(edit){
    const p=current&&current.prospect_id===edit?current:null;
    if(!p){toast('請先開啟公司資料');return}
    document.getElementById('f-legal').value=p.company_legal_name||'';
    ensureCountryOption(p.country||'');
    document.getElementById('f-web').value=p.website||'';
    document.getElementById('f-summary').value=p.company_summary_zh||'';
    document.getElementById('f-product').value=p.product_name||'';
    document.getElementById('f-part').value=p.part_name||'';
    document.getElementById('f-app').value=p.product_application_zh||'';
    document.getElementById('f-entry').value=p.entry_point_zh||'';
    const c=asArray(p.contacts)[0]||{};
    document.getElementById('f-cname').value=c.name||'';
    document.getElementById('f-ctitle').value=c.title||c.role||'';
    document.getElementById('f-cemail').value=c.email||'';
    document.getElementById('f-date').value=p.batch_date||today();
    formScaleSnapshot=formScaleValue(p.scale);
    document.getElementById('f-scale').value=formScaleSnapshot;
    formPhotoSnapshot=formPhotoValue(p);
    document.getElementById('f-photos').value=formPhotoSnapshot;
  }
}

function mergeEditedContacts(existing, name, title, email){
  const contacts=asArray(existing).map(c=>typeof c==='object'&&c?Object.assign({},c):{name:String(c||'')});
  if(!contacts.length)contacts.push({});
  contacts[0]=Object.assign({}, contacts[0], {name:name, title:title, email:email});
  if(contacts[0].role && contacts[0].role===contacts[0].title)contacts[0].role=title;
  return contacts;
}

function mergeEditedPhotos(existing, lines){
  const prev=asArray(existing);
  const unused=prev.slice();
  return lines.map(line=>{
    const idx=unused.findIndex(item=>{
      if(typeof item==='string')return item===line;
      return imageFromItem(item)===line || pageFromItem(item)===line || item.src===line || item.url===line;
    });
    if(idx>=0){const keep=unused[idx];unused.splice(idx,1);return keep}
    return {url:line};
  });
}

async function saveForm(){
  const edit=document.getElementById('modal').dataset.edit;
  const legal=document.getElementById('f-legal').value.trim();
  if(!legal){toast('請填寫法律名稱');return}
  const photos=document.getElementById('f-photos').value.split('\\n').map(s=>s.trim()).filter(Boolean);
  const scaleValue=document.getElementById('f-scale').value.trim();
  const data={
    batch_date:document.getElementById('f-date').value||today(),
    company_legal_name:legal,
    country:document.getElementById('f-country').value,
    website:document.getElementById('f-web').value.trim(),
    company_summary_zh:document.getElementById('f-summary').value.trim(),
    product_name:document.getElementById('f-product').value.trim(),
    part_name:document.getElementById('f-part').value.trim(),
    product_application_zh:document.getElementById('f-app').value.trim(),
    entry_point_zh:document.getElementById('f-entry').value.trim()
  };
  try{
    if(edit){
      const p=current&&current.prospect_id===edit?current:await api('GET','/prospects/'+encodeURIComponent(edit));
      data.contacts=mergeEditedContacts(p.contacts, document.getElementById('f-cname').value.trim(), document.getElementById('f-ctitle').value.trim(), document.getElementById('f-cemail').value.trim());
      if(document.getElementById('f-photos').value!==formPhotoSnapshot)data.photo_sources=mergeEditedPhotos(p.photo_sources, photos);
      if(scaleValue!==formScaleSnapshot){
        if(p.scale && typeof p.scale==='object') data.scale=Object.assign({}, p.scale, {source:scaleValue||null});
        else data.scale={source:scaleValue||null};
      }
      await api('PUT','/prospects/'+edit,data);
    }else{
      data.contacts=[{name:document.getElementById('f-cname').value.trim(),title:document.getElementById('f-ctitle').value.trim(),email:document.getElementById('f-cemail').value.trim(),priority:1}];
      data.photo_sources=photos.map(u=>({url:u}));
      data.scale={source:scaleValue||null};
      data.review_status='pending';
      data.review_note='';
      await api('POST','/prospects',data);
    }
    document.getElementById('modal').classList.add('hidden');
    await load();
    if(edit)await select(edit);
    toast('已儲存');
  }catch(e){toast(e.message)}
}

let view='review', mailItems=[], mailCur=null, mailFilter='drafted', mailCurrent=null;
function syncMailTabs(){
  document.querySelectorAll('#mail-tabs .tab').forEach(tab=>tab.classList.toggle('active', tab.dataset.ms===mailFilter));
}
function setView(next){
  view=next;
  document.getElementById('review-filters').classList.toggle('hidden', view!=='review');
  document.getElementById('review-main').classList.toggle('hidden', view!=='review');
  document.getElementById('mail-filters').classList.toggle('hidden', view!=='mail');
  document.getElementById('mail-main').classList.toggle('hidden', view!=='mail');
  document.getElementById('btn-add').classList.toggle('hidden', view!=='review');
  if(view==='mail'){
    syncMailTabs();
    loadMailWorkspace();
  }
}
function renderSendHistory(sends){
  const el=document.getElementById('m-send-history');
  const status=document.getElementById('m-send-status');
  if(!el||!status)return;
  if(!sends||!sends.length){
    status.textContent='尚未排入寄送';
    el.innerHTML='';
    return;
  }
  const latest=sends[0];
  status.textContent='最近狀態：'+latest.state+(latest.code?' / '+latest.code:'');
  el.innerHTML=sends.map(job=>'<div class="send-row"><span class="badge st-'+esc(job.state)+'">'+esc(job.state)+'</span> '+esc(job.recipient)+' · '+esc(job.subject)+'<div class="code">'+esc(job.code||'')+' · '+esc(job.confirmed_at||job.created_at||'')+'</div></div>').join('');
}
async function loadMailWorkspace(){
  const el=document.getElementById('mail-list');
  el.innerHTML='<div style="padding:20px;color:#94a3b8;text-align:center">載入寄信工作區…</div>';
  try{
    const q=mailFilter==='all'?'':'?status='+encodeURIComponent(mailFilter);
    const data=await api('GET','/mail-workspace'+q);
    mailItems=data.items||[];
    renderMailList();
    if(!mailItems.length){
      clearMailDetail(mailFilter==='drafted'?'目前沒有待確認的草稿':'請選擇已通過的公司來檢查開發信');
      return;
    }
    if(!mailCur || !mailItems.some(item=>item.prospect_id===mailCur)){
      await openMailItem(mailItems[0].prospect_id);
    }
  }catch(e){
    mailItems=[];
    el.innerHTML='<div style="padding:20px;color:#b91c1c;text-align:center">寄信工作區載入失敗：'+esc(e.message||'請稍後再試')+'</div>';
    toast(e.message);
  }
}
function renderMailList(){
  const el=document.getElementById('mail-list');
  if(!mailItems.length){el.innerHTML='<div style="padding:20px;color:#94a3b8;text-align:center">尚無符合的已通過公司</div>';return}
  el.innerHTML=mailItems.map(p=>'<div class="card '+(p.prospect_id===mailCur?'active':'')+'" data-id="'+attr(p.prospect_id)+'"><div class="card-name">'+esc(p.company_legal_name||'未命名')+'</div><div class="card-meta">'+esc(p.draft_status||'')+' · '+esc(p.country||'')+' · '+mailWebsiteHtml(p.website)+'</div><div class="card-meta">'+esc(p.subject||p.part_name||p.product_name||'')+'</div></div>').join('');
  el.querySelectorAll('.card').forEach(c=>c.onclick=()=>openMailItem(c.dataset.id));
}
function clearMailDetail(message){
  mailCur=null;
  mailCurrent=null;
  document.getElementById('mail-content').classList.add('hidden');
  const empty=document.getElementById('mail-empty');
  empty.classList.remove('hidden');
  empty.textContent=message||'請選擇已通過的公司來檢查開發信';
}
function confirmedDraftLeavesTab(filter){
  return filter!=='all' && filter!=='queued';
}
function advanceMailAfterConfirm(id){
  const idx=mailItems.findIndex(p=>p.prospect_id===id);
  if(confirmedDraftLeavesTab(mailFilter)){
    if(idx>=0)mailItems.splice(idx,1);
    renderMailList();
    if(!mailItems.length){
      clearMailDetail(mailFilter==='drafted'?'目前沒有待確認的草稿':'請選擇已通過的公司來檢查開發信');
      return;
    }
    const nextIdx=idx<0?0:Math.min(idx, mailItems.length-1);
    openMailItem(mailItems[nextIdx].prospect_id);
    return;
  }
  if(idx>=0){
    mailItems[idx]=Object.assign({}, mailItems[idx], {draft_status:'queued', send_state:'queued', send_code:'QUEUED'});
  }
  renderMailList();
  const next=idx>=0?(mailItems[idx+1]||(idx>0?mailItems[idx-1]:null)):mailItems[0];
  if(next&&next.prospect_id!==id)openMailItem(next.prospect_id);
}
function advanceMailAfterRemove(id){
  const idx=mailItems.findIndex(p=>p.prospect_id===id);
  if(idx>=0)mailItems.splice(idx,1);
  renderMailList();
  if(!mailItems.length){
    clearMailDetail(mailFilter==='drafted'?'目前沒有待確認的草稿':'請選擇已通過的公司來檢查開發信');
    return;
  }
  const nextIdx=idx<0?0:Math.min(idx, mailItems.length-1);
  openMailItem(mailItems[nextIdx].prospect_id);
}
async function openMailItem(id){
  mailCur=id;
  renderMailList();
  document.getElementById('mail-detail').scrollTop=0;
  document.getElementById('mail-empty').classList.add('hidden');
  document.getElementById('mail-content').classList.remove('hidden');
  document.getElementById('m-name').textContent='載入中…';
  document.getElementById('m-meta').textContent='';
  document.getElementById('m-website').innerHTML='';
  document.getElementById('m-skip').classList.add('hidden');
  document.getElementById('m-skip').textContent='';
  document.getElementById('m-recipient').value='';
  document.getElementById('m-subject').value='';
  document.getElementById('m-body').value='';
  document.getElementById('m-zh').value='';
  document.getElementById('m-validation').textContent='';
  document.getElementById('m-send-status').textContent='';
  document.getElementById('m-send-history').innerHTML='';
  try{
    const data=await api('GET','/mail-workspace/'+encodeURIComponent(id));
    if(mailCur!==id)return;
    mailCurrent=data;
    const p=data.prospect||{};
    const draft=data.draft||{};
    document.getElementById('m-name').textContent=p.company_legal_name||'';
    document.getElementById('m-meta').textContent=(p.country||'')+' · '+(data.draft_status||'')+(draft.generated_by?' · '+draft.generated_by:'');
    document.getElementById('m-website').innerHTML=mailWebsiteHtml(p.website);
    const skip=document.getElementById('m-skip');
    if(draft.skip_reason){skip.classList.remove('hidden');skip.textContent=draft.skip_reason}
    else{skip.classList.add('hidden');skip.textContent=''}
    const locked=Boolean(draft.skip_reason);
    const latest=(data.sends||[])[0]||null;
    const actual=Boolean(latest&&['queued','claimed','sent','unknown'].includes(latest.state));
    const frozen=locked||actual;
    document.getElementById('btn-mail-save').disabled=frozen;
    document.getElementById('btn-mail-send').disabled=frozen;
    document.getElementById('btn-mail-regen').disabled=frozen;
    document.getElementById('btn-mail-remove').disabled=actual;
    document.getElementById('m-action-buttons').classList.toggle('hidden', actual);
    document.getElementById('m-subject').readOnly=frozen;
    document.getElementById('m-body').readOnly=frozen;
    document.getElementById('m-zh').readOnly=frozen;
    document.getElementById('m-recipient').value=actual?(latest.recipient||''):(draft.recipient||'');
    document.getElementById('m-subject').value=actual?(latest.subject||''):(draft.subject||'');
    document.getElementById('m-body').value=actual?(latest.body||''):(draft.body_en||'');
    document.getElementById('m-zh').value=draft.body_zh||'';
    renderMailPreview(actual?(latest.body||''):(draft.body_en||''), actual?latest:null);
    const validation=data.validation||{ok:true,issues:[]};
    const box=document.getElementById('m-validation');
    if(actual){box.style.color='#166534';box.textContent='';}
    else if(validation.ok){box.style.color='#166534';box.textContent=draft.body_en?'草稿符合開發信規格':'';}
    else{box.style.color='#92400e';box.innerHTML='規格檢查：<br>'+(validation.issues||[]).map(x=>'• '+esc(x)).join('<br>')}
    renderSendHistory(data.sends||[]);
  }catch(e){toast(e.message)}
}
function formatTaipei(iso){
  if(!iso)return '';
  const d=new Date(iso);
  if(isNaN(d.getTime()))return String(iso);
  return new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(d)+'（台北）';
}
function jobSendFormat(job){
  if(job&&job.send_format)return job.send_format;
  const body=String((job&&job.body)||'');
  if(body.includes('▶ Discover JoySky Precision in 48 seconds'))return 'html';
  if(job&&job.photo_filename)return 'photo';
  return 'plain';
}
function renderPlainMailBody(body, photoFilename){
  const text=String(body||'').replace(/\\r\\n/g,'\\n').trim();
  const blocks=text.split(/\\n{2,}/).map(part=>part.trim()).filter(Boolean);
  let html=blocks.map(block=>'<p style="margin:0 0 14px">'+block.split('\\n').map(esc).join('<br>')+'</p>').join('');
  if(photoFilename)html+='<p style="margin:18px 0"><img src="/work-photos/'+attr(photoFilename)+'" alt="'+attr(photoFilename)+'" style="display:block;width:100%;max-width:600px;height:auto;border:0"></p>';
  return html;
}
function renderMailPreview(body, job){
  const preview=document.getElementById('m-preview');
  const label=document.getElementById('m-preview-label');
  const meta=document.getElementById('m-sent-meta');
  const attach=document.getElementById('m-attach');
  if(!preview)return;
  const actual=Boolean(job);
  const format=actual?jobSendFormat(job):'html';
  if(label)label.textContent=actual?'實際寄出內容':'寄出預覽（收件者看到的格式）';
  if(meta){
    if(actual){
      const when=job.reported_at||job.confirmed_at||job.created_at||'';
      const timeLabel=job.state==='sent'?'寄出時間':'確認時間';
      meta.classList.remove('hidden');
      meta.innerHTML='收件者：'+esc(job.recipient||'')+'<br>主旨：'+esc(job.subject||'')+'<br>'+timeLabel+'：'+esc(formatTaipei(when));
    }else{
      meta.classList.add('hidden');
      meta.innerHTML='';
    }
  }
  if(attach){
    if(!actual||format==='html')attach.textContent='附件：JoySky_Capabilities.pdf';
    else if(format==='photo')attach.textContent='附件：'+(job.photo_filename||'');
    else attach.textContent='無附件';
  }
  if(actual && format!=='html'){
    preview.innerHTML=renderPlainMailBody(body, format==='photo'?job.photo_filename:'')||'<div style="color:var(--muted);font-size:12px">尚無寄出內容</div>';
    return;
  }
  const text=String(body||'').replace(/\\r\\n/g,'\\n').trim();
  const signAt=text.search(/\\nBest regards,/);
  const main=signAt>=0?text.slice(0,signAt).trim():text;
  const signature=signAt>=0?text.slice(signAt).trim():'';
  const blocks=main.split(/\\n{2,}/).map(part=>part.trim()).filter(Boolean);
  let html='';
  let card=false;
  const cardHtml='<p style="margin:18px 0"><img src="/mail-assets/joysky-selected-components.jpg" alt="JoySky Precision – selected CNC components" style="display:block;width:100%;max-width:600px;height:auto;border:0"></p>';
  blocks.forEach(block=>{
    const lines=block.split('\\n').map(line=>line.trim()).filter(line=>line && line!=='https://drive.google.com/file/d/12vuoQQsUPfkLKf_8ocy70TlwRrYcvWXp/view?usp=sharing');
    if(!lines.length)return;
    if(lines[0]==='▶ Discover JoySky Precision in 48 seconds'){
      html+='<p style="margin:0 0 14px"><a href="https://drive.google.com/file/d/12vuoQQsUPfkLKf_8ocy70TlwRrYcvWXp/view?usp=sharing" target="_blank" rel="noopener" style="font-weight:bold;font-size:15px;color:#1a5fb4;text-decoration:underline">▶ Discover JoySky Precision in 48 seconds</a></p>';
      if(!card){html+=cardHtml;card=true}
      if(lines.length>1)html+='<p style="margin:0 0 14px">'+lines.slice(1).map(esc).join('<br>')+'</p>';
      return;
    }
    html+='<p style="margin:0 0 14px">'+lines.map(esc).join('<br>')+'</p>';
  });
  if(!card)html+=cardHtml;
  if(signature)html+='<p style="margin:18px 0 0">'+signature.split('\\n').map(esc).join('<br>')+'</p>';
  preview.innerHTML=html||'<div style="color:var(--muted);font-size:12px">尚無草稿可預覽</div>';
}
async function saveMailDraft(options){
  if(!mailCur)return false;
  const recipient=document.getElementById('m-recipient').value.trim();
  if(!recipient){toast('沒有收件者');return false}
  const quiet=Boolean(options&&options.quiet);
  try{
    await api('PUT','/prospects/'+encodeURIComponent(mailCur)+'/draft',{
      recipient:recipient,
      contact_email:recipient,
      subject:document.getElementById('m-subject').value,
      body_en:document.getElementById('m-body').value,
      body_zh:document.getElementById('m-zh').value
    });
    if(!quiet){
      toast('草稿已儲存');
      await openMailItem(mailCur);
      await loadMailWorkspace();
    }
    return true;
  }catch(e){toast(e.message);return false}
}
async function regenMailDraft(){
  if(!mailCur)return;
  try{
    await api('POST','/mail-workspace/'+encodeURIComponent(mailCur)+'/regenerate',{});
    toast('已重新產生草稿');
    await openMailItem(mailCur);
    await loadMailWorkspace();
  }catch(e){toast(e.message)}
}
function openSendConfirm(){
  if(!mailCur)return;
  const recipient=document.getElementById('m-recipient').value.trim();
  const subject=document.getElementById('m-subject').value.trim();
  const body=document.getElementById('m-body').value.trim();
  if(!recipient){toast('沒有收件者');return}
  if(!subject||!body){toast('請先填寫主旨與英文正文並儲存草稿');return}
  document.getElementById('send-confirm-recipient').textContent=recipient;
  document.getElementById('send-confirm-subject').textContent=subject;
  const website=(mailCurrent&&mailCurrent.prospect&&mailCurrent.prospect.website)||'';
  document.getElementById('send-confirm-website').innerHTML=mailWebsiteHtml(website);
  document.getElementById('send-modal').classList.remove('hidden');
}
async function confirmSend(){
  if(!mailCur)return;
  const confirmedId=mailCur;
  const company=(mailCurrent&&mailCurrent.prospect&&mailCurrent.prospect.company_legal_name)
    ||((mailItems.find(p=>p.prospect_id===confirmedId)||{}).company_legal_name)
    ||'';
  try{
    if(!await saveMailDraft({quiet:true}))return;
    await api('POST','/prospects/'+encodeURIComponent(confirmedId)+'/send',{confirm:true});
    document.getElementById('send-modal').classList.add('hidden');
    advanceMailAfterConfirm(confirmedId);
    toast('已加入寄送：'+company);
  }catch(e){
    document.getElementById('send-modal').classList.add('hidden');
    toast(e.message);
  }
}
function openRemoveConfirm(){
  if(!mailCur)return;
  document.getElementById('remove-reason').value='';
  document.getElementById('remove-modal').classList.remove('hidden');
  document.getElementById('remove-reason').focus();
}
async function confirmRemove(){
  if(!mailCur)return;
  const ok=document.getElementById('btn-remove-ok');
  if(ok.disabled)return;
  ok.disabled=true;
  const removedId=mailCur;
  const company=(mailCurrent&&mailCurrent.prospect&&mailCurrent.prospect.company_legal_name)
    ||((mailItems.find(p=>p.prospect_id===removedId)||{}).company_legal_name)
    ||'';
  const reason=document.getElementById('remove-reason').value.trim();
  try{
    await api('POST','/mail-workspace/'+encodeURIComponent(removedId)+'/remove',{reason:reason});
    document.getElementById('remove-modal').classList.add('hidden');
    advanceMailAfterRemove(removedId);
    toast('已移除：'+company);
  }catch(e){
    document.getElementById('remove-modal').classList.add('hidden');
    toast(e.message);
  }finally{
    ok.disabled=false;
  }
}

async function saveReview(){
  if(!cur)return;
  try{
    await api('PUT','/prospects/'+cur,{
      review_status:document.getElementById('d-status').value,
      review_note:document.getElementById('d-note').value
    });
    await load();
    await select(cur);
    toast('已儲存審核');
  }catch(e){toast(e.message)}
}

document.getElementById('btn-login').onclick=tryLogin;
document.getElementById('pwd').onkeydown=e=>{if(e.key==='Enter')tryLogin()};
document.getElementById('tabs').onclick=e=>{if(e.target.classList.contains('tab')){document.querySelectorAll('.tab').forEach(t=>t.classList.remove('active'));e.target.classList.add('active');filter.s=e.target.dataset.s;load()}};
document.getElementById('filter-date').onchange=e=>{filter.date=e.target.value;load()};
document.getElementById('btn-today').onclick=()=>{document.getElementById('filter-date').value=today();filter.date=today();load()};
document.getElementById('search').oninput=e=>{filter.q=e.target.value;clearTimeout(searchTimer);searchTimer=setTimeout(()=>load(),250)};
document.getElementById('btn-add').onclick=()=>openForm();
document.getElementById('btn-edit').onclick=()=>openForm(cur);
document.getElementById('btn-cancel').onclick=()=>document.getElementById('modal').classList.add('hidden');
document.getElementById('btn-save').onclick=saveForm;
document.getElementById('btn-save-review').onclick=saveReview;
document.getElementById('btn-review-view').onclick=()=>setView('review');
document.getElementById('btn-mail-view').onclick=()=>setView('mail');
document.getElementById('mail-tabs').onclick=e=>{if(e.target.classList.contains('tab')){mailFilter=e.target.dataset.ms;syncMailTabs();loadMailWorkspace()}};
document.getElementById('btn-mail-save').onclick=saveMailDraft;
document.getElementById('btn-mail-regen').onclick=regenMailDraft;
document.getElementById('btn-mail-send').onclick=openSendConfirm;
document.getElementById('btn-mail-remove').onclick=openRemoveConfirm;
document.getElementById('btn-send-cancel').onclick=()=>document.getElementById('send-modal').classList.add('hidden');
document.getElementById('btn-send-ok').onclick=confirmSend;
document.getElementById('btn-remove-cancel').onclick=()=>document.getElementById('remove-modal').classList.add('hidden');
document.getElementById('btn-remove-ok').onclick=confirmRemove;
document.getElementById('lightbox-close').onclick=closeLightbox;
document.getElementById('lightbox').onclick=e=>{if(e.target.id==='lightbox')closeLightbox()};
document.getElementById('btn-stats').onclick=async()=>{try{const s=await api('GET','/stats');alert('今天 '+s.today+'\\n今天批次: '+s.today_count+'\\n已通過: '+s.today_approved+'\\n待審核: '+s.today_pending+'\\n總計: '+s.total)}catch(e){toast(e.message)}};

if(key){
  fetch(API+'/stats',{headers:{'X-Workbench-Key':key}}).then(r=>{
    if(r.ok){document.getElementById('login').style.display='none';document.getElementById('app').classList.remove('hidden');load();if(view==='mail')setView('mail')}
    else{sessionStorage.removeItem('jk');key=''}
  }).catch(()=>{sessionStorage.removeItem('jk');key=''});
}
</script>
</body>
</html>`;
