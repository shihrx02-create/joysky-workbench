/**
 * JoySky Workbench - Cloudflare Worker + D1 (精簡穩定版)
 */
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Workbench-Key',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  });
}

function safeParse(str, fallback) {
  if (!str) return fallback;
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

function checkAuth(request, env) {
  const expected = env.WORKBENCH_PASSWORD || 'joysky2026';
  const key = request.headers.get('X-Workbench-Key') || '';
  const auth = request.headers.get('Authorization') || '';
  if (key === expected) return true;
  if (auth.startsWith('Bearer ') && auth.slice(7) === expected) return true;
  return false;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: CORS });
    }

    // API
    if (path.startsWith('/api/')) {
      if (!checkAuth(request, env)) {
        return json({ error: 'Unauthorized' }, 401);
      }
      try {
        if (path === '/api/prospects' && request.method === 'GET') {
          const status = url.searchParams.get('status');
          const date = url.searchParams.get('date');
          const q = url.searchParams.get('q');
          let sql = 'SELECT * FROM prospects WHERE 1=1';
          const params = [];
          if (status && status !== 'all') { sql += ' AND review_status = ?'; params.push(status); }
          if (date) { sql += ' AND batch_date = ?'; params.push(date); }
          if (q) {
            sql += ' AND (company_legal_name LIKE ? OR trading_name LIKE ? OR country LIKE ? OR product_name LIKE ? OR part_name LIKE ?)';
            const like = '%' + q + '%';
            params.push(like, like, like, like, like);
          }
          sql += ' ORDER BY batch_date DESC, last_updated DESC';
          const { results } = await env.DB.prepare(sql).bind(...params).all();
          return json(results.map(rowToProspect));
        }

        if (path.match(/^\/api\/prospects\/[^/]+$/) && request.method === 'GET') {
          const id = path.split('/').pop();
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
          const id = path.split('/').pop();
          const body = await request.json();
          body.prospect_id = id;
          body.last_updated = new Date().toISOString();

          await env.DB.prepare(`
            UPDATE prospects SET
              batch_date=?, original_batch_date=?, company_legal_name=?, trading_name=?,
              country=?, website=?, industry=?, company_summary_zh=?, product_name=?, product_model=?,
              product_application_zh=?, part_name=?, entry_point_zh=?, why_fit_zh=?, confirmed_material=?,
              unknowns=?, product_sources=?, photo_sources=?, scale=?, factory_footprint=?, contacts=?,
              dedupe=?, research_status=?, delivery_status=?, review_status=?, review_note=?, last_updated=?
            WHERE prospect_id=?
          `).bind(
            body.batch_date, body.original_batch_date, body.company_legal_name, body.trading_name || null,
            body.country || null, body.website || null, body.industry || null, body.company_summary_zh || null,
            body.product_name || null, body.product_model || null, body.product_application_zh || null,
            body.part_name || null, body.entry_point_zh || null, body.why_fit_zh || null, body.confirmed_material || null,
            body.unknowns || null,
            JSON.stringify(body.product_sources || []), JSON.stringify(body.photo_sources || []),
            JSON.stringify(body.scale || null), JSON.stringify(body.factory_footprint || []),
            JSON.stringify(body.contacts || []), JSON.stringify(body.dedupe || {}),
            body.research_status || 'qualified', body.delivery_status || 'ready',
            body.review_status || 'pending', body.review_note || null, body.last_updated, id
          ).run();
          return json(body);
        }

        if (path.match(/^\/api\/prospects\/[^/]+$/) && request.method === 'DELETE') {
          const id = path.split('/').pop();
          await env.DB.prepare('DELETE FROM prospects WHERE prospect_id = ?').bind(id).run();
          return json({ ok: true });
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
<title>JoySky Workbench</title>
<style>
:root{--bg:#f4f6f9;--surface:#fff;--border:#e2e8f0;--text:#1e293b;--muted:#64748b;--primary:#0f766e;--primary-light:#ccfbf1;--accent:#0369a1}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--text);font-size:14px;line-height:1.5}
.topbar{display:flex;align-items:center;justify-content:space-between;padding:12px 20px;background:var(--surface);border-bottom:1px solid var(--border);position:sticky;top:0;z-index:50}
.logo{background:var(--primary);color:#fff;font-weight:700;padding:8px 12px;border-radius:8px;font-size:14px}
.btn{padding:8px 14px;border-radius:8px;border:1px solid transparent;font-size:13px;font-weight:500;cursor:pointer;font-family:inherit}
.btn-primary{background:var(--primary);color:#fff}.btn-ghost{background:transparent;border-color:var(--border)}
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
@media(max-width:800px){.main{grid-template-columns:1fr}.core{grid-template-columns:1fr}}
</style>
</head>
<body>
<div id="login">
  <div class="login-box">
    <div style="font-size:18px;font-weight:700">JoySky Workbench</div>
    <div style="font-size:13px;color:#64748b;margin-top:4px">Enter password</div>
    <input type="password" id="pwd" placeholder="Password">
    <button class="btn btn-primary" style="width:100%" id="btn-login">Enter</button>
    <div id="login-err" style="color:#dc2626;font-size:12px;margin-top:8px;display:none">Wrong password</div>
  </div>
</div>

<div id="app" class="hidden">
  <header class="topbar">
    <div style="display:flex;align-items:center;gap:12px">
      <div class="logo">JoySky</div>
      <div><div style="font-weight:600">Overseas Prospecting</div><div style="font-size:12px;color:var(--muted)">Cloudflare + D1</div></div>
    </div>
    <div style="display:flex;gap:8px">
      <button class="btn btn-ghost" id="btn-stats">Stats</button>
      <button class="btn btn-primary" id="btn-add">+ Add Company</button>
    </div>
  </header>
  <div class="filter-bar">
    <input type="date" id="filter-date">
    <button class="btn btn-ghost" id="btn-today" style="padding:6px 10px">Today</button>
    <div id="tabs">
      <button class="tab active" data-s="all">All</button>
      <button class="tab" data-s="pending">Pending</button>
      <button class="tab" data-s="approved">Approved</button>
      <button class="tab" data-s="rejected">Rejected</button>
      <button class="tab" data-s="existing">Existing</button>
      <button class="tab" data-s="review">Review</button>
    </div>
    <input type="search" id="search" placeholder="Search..." style="padding:6px 10px;border:1px solid var(--border);border-radius:6px;width:180px">
  </div>
  <div class="main">
    <div class="list" id="list"></div>
    <div class="detail" id="detail">
      <div class="empty" id="empty">Select a company on the left</div>
      <div id="detail-content" class="hidden">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:12px">
          <div>
            <h2 id="d-name" style="font-size:20px"></h2>
            <div style="font-size:13px;margin-top:4px">
              <span id="d-country" style="background:#e0f2fe;color:#0369a1;padding:2px 8px;border-radius:4px;font-size:12px"></span>
              <a id="d-web" href="#" target="_blank" style="margin-left:8px;color:var(--accent)"></a>
              <span id="d-scale" style="margin-left:8px;color:var(--muted)"></span>
            </div>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <select id="d-status">
              <option value="pending">Pending</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
              <option value="existing">Existing</option>
              <option value="review">Review</option>
            </select>
            <button class="btn btn-primary" id="btn-save-review">Save Review</button>
          </div>
        </div>
        <div class="core">
          <div class="block"><label>Company does</label><p id="d-summary"></p></div>
          <div class="block"><label>Product / Use</label><p id="d-product"></p></div>
          <div class="block hi"><label>Entry point (part)</label><p id="d-entry"></p></div>
        </div>
        <div class="section"><div class="section-title">Contacts</div><div id="d-contacts"></div></div>
        <div class="section">
          <div class="section-title">Grace note</div>
          <textarea id="d-note" rows="3" style="width:100%;padding:8px;border:1px solid var(--border);border-radius:6px;font-family:inherit"></textarea>
        </div>
        <div style="display:flex;gap:8px">
          <button class="btn btn-ghost" id="btn-edit">Edit</button>
        </div>
      </div>
    </div>
  </div>
</div>

<div id="modal" class="modal hidden">
  <div class="modal-box">
    <h3 id="form-title" style="margin-bottom:12px">Add Company</h3>
    <div class="form-grid">
      <div class="form-group"><label>Legal name *</label><input id="f-legal"></div>
      <div class="form-group"><label>Country *</label>
        <select id="f-country"><option value="">Select</option>
          <option>United States</option><option>Australia</option><option>United Kingdom</option>
          <option>Germany</option><option>Switzerland</option><option>Canada</option>
          <option>Sweden</option><option>Netherlands</option><option>France</option><option>Italy</option><option>Other</option>
        </select>
      </div>
      <div class="form-group full"><label>Website *</label><input id="f-web" placeholder="https://"></div>
      <div class="form-group full"><label>Company summary (ZH) *</label><input id="f-summary"></div>
      <div class="form-group"><label>Product name *</label><input id="f-product"></div>
      <div class="form-group"><label>Part name *</label><input id="f-part"></div>
      <div class="form-group full"><label>Product application (ZH) *</label><input id="f-app"></div>
      <div class="form-group full"><label>Entry point (ZH) *</label><textarea id="f-entry" rows="2"></textarea></div>
      <div class="form-group"><label>Contact name *</label><input id="f-cname"></div>
      <div class="form-group"><label>Title *</label><input id="f-ctitle"></div>
      <div class="form-group"><label>Email *</label><input id="f-cemail" type="email"></div>
      <div class="form-group"><label>Batch date</label><input id="f-date" type="date"></div>
      <div class="form-group full"><label>Revenue / Headcount / Source</label><input id="f-scale" placeholder="e.g. USD 12M 2024 / 180 employees / annual report"></div>
      <div class="form-group full"><label>Photo URLs (one per line)</label><textarea id="f-photos" rows="2"></textarea></div>
    </div>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px">
      <button class="btn btn-ghost" id="btn-cancel">Cancel</button>
      <button class="btn btn-primary" id="btn-save">Save</button>
    </div>
  </div>
</div>
<div id="toast" class="toast hidden"></div>

<script>
const API='/api';
let key=sessionStorage.getItem('jk')||'';
let list=[], cur=null, filter={s:'all',date:'',q:''};

function toast(m){const t=document.getElementById('toast');t.textContent=m;t.classList.remove('hidden');setTimeout(()=>t.classList.add('hidden'),2500)}
function today(){return new Date().toISOString().slice(0,10)}
function esc(s){return (s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}

async function api(method,path,body){
  const o={method,headers:{'Content-Type':'application/json','X-Workbench-Key':key}};
  if(body)o.body=JSON.stringify(body);
  const r=await fetch(API+path,o);
  if(r.status===401){sessionStorage.removeItem('jk');key='';document.getElementById('login').style.display='flex';document.getElementById('app').classList.add('hidden');throw new Error('Auth failed')}
  if(!r.ok){const e=await r.json().catch(()=>({}));throw new Error(e.error||r.statusText)}
  return r.json();
}

function tryLogin(){
  const p=document.getElementById('pwd').value;
  if(!p)return;
  key=p;
  fetch(API+'/stats',{headers:{'X-Workbench-Key':p}}).then(r=>{
    if(r.ok){sessionStorage.setItem('jk',p);document.getElementById('login').style.display='none';document.getElementById('app').classList.remove('hidden');document.getElementById('login-err').style.display='none';load()}
    else{document.getElementById('login-err').style.display='block';key=''}
  }).catch(()=>{document.getElementById('login-err').style.display='block';key=''});
}

async function load(){
  try{
    let q='?';
    if(filter.s!=='all')q+='status='+encodeURIComponent(filter.s)+'&';
    if(filter.date)q+='date='+encodeURIComponent(filter.date)+'&';
    if(filter.q)q+='q='+encodeURIComponent(filter.q)+'&';
    list=await api('GET','/prospects'+q);
    renderList();
  }catch(e){toast(e.message)}
}

function renderList(){
  const el=document.getElementById('list');
  if(!list.length){el.innerHTML='<div style="padding:20px;color:#94a3b8;text-align:center">No companies</div>';return}
  el.innerHTML=list.map(p=>'<div class="card '+(p.prospect_id===cur?'active':'')+'" data-id="'+p.prospect_id+'"><div class="card-name">'+esc(p.company_legal_name||'Unnamed')+'</div><div class="card-meta">'+esc(p.country||'')+' <span class="badge st-'+(p.review_status||'pending')+'">'+(p.review_status||'pending')+'</span></div><div class="card-meta">'+esc(p.part_name||p.product_name||'')+'</div></div>').join('');
  el.querySelectorAll('.card').forEach(c=>c.onclick=()=>select(c.dataset.id));
}

function select(id){
  cur=id;
  renderList();
  const p=list.find(x=>x.prospect_id===id);
  if(!p){document.getElementById('empty').classList.remove('hidden');document.getElementById('detail-content').classList.add('hidden');return}
  document.getElementById('empty').classList.add('hidden');
  document.getElementById('detail-content').classList.remove('hidden');
  document.getElementById('d-name').textContent=p.company_legal_name||'';
  document.getElementById('d-country').textContent=p.country||'';
  const w=document.getElementById('d-web');
  w.href=p.website||'#';w.textContent=p.website?'Website':'';
  let sc='';
  if(p.scale){if(p.scale.revenue)sc=p.scale.revenue+' '+(p.scale.currency||'')+' ('+(p.scale.year||'')+')';if(p.scale.headcount)sc+=(sc?' / ':'')+'HC '+p.scale.headcount}
  document.getElementById('d-scale').textContent=sc||'';
  document.getElementById('d-summary').textContent=p.company_summary_zh||'-';
  document.getElementById('d-product').textContent=(p.product_name||'')+(p.product_application_zh?' - '+p.product_application_zh:'');
  document.getElementById('d-entry').textContent=(p.part_name?p.part_name+': ':'')+(p.entry_point_zh||'-');
  document.getElementById('d-status').value=p.review_status||'pending';
  document.getElementById('d-note').value=p.review_note||'';
  const cs=p.contacts||[];
  document.getElementById('d-contacts').innerHTML=cs.length?cs.map(c=>'<div style="padding:6px 0;border-bottom:1px solid #f1f5f9"><b>'+esc(c.name)+'</b> <span style="color:#64748b">'+esc(c.title)+'</span><br><a href="mailto:'+esc(c.email)+'" style="color:var(--accent)">'+esc(c.email)+'</a></div>').join(''):'<span style="color:#94a3b8">No contact</span>';
}

function openForm(edit){
  document.getElementById('modal').classList.remove('hidden');
  document.getElementById('form-title').textContent=edit?'Edit Company':'Add Company';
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
  if(edit){
    const p=list.find(x=>x.prospect_id===edit);
    if(!p)return;
    document.getElementById('f-legal').value=p.company_legal_name||'';
    document.getElementById('f-country').value=p.country||'';
    document.getElementById('f-web').value=p.website||'';
    document.getElementById('f-summary').value=p.company_summary_zh||'';
    document.getElementById('f-product').value=p.product_name||'';
    document.getElementById('f-part').value=p.part_name||'';
    document.getElementById('f-app').value=p.product_application_zh||'';
    document.getElementById('f-entry').value=p.entry_point_zh||'';
    const c=(p.contacts||[])[0]||{};
    document.getElementById('f-cname').value=c.name||'';
    document.getElementById('f-ctitle').value=c.title||'';
    document.getElementById('f-cemail').value=c.email||'';
    document.getElementById('f-date').value=p.batch_date||today();
    if(p.scale)document.getElementById('f-scale').value=[p.scale.revenue,p.scale.currency,p.scale.year,p.scale.headcount,p.scale.source].filter(Boolean).join(' / ');
    document.getElementById('f-photos').value=(p.photo_sources||[]).map(x=>typeof x==='string'?x:x.url).join('\\n');
  }
}

async function saveForm(){
  const edit=document.getElementById('modal').dataset.edit;
  const legal=document.getElementById('f-legal').value.trim();
  if(!legal){toast('Legal name required');return}
  const photos=document.getElementById('f-photos').value.split('\\n').map(s=>s.trim()).filter(Boolean);
  const data={
    prospect_id:edit||undefined,
    batch_date:document.getElementById('f-date').value||today(),
    company_legal_name:legal,
    country:document.getElementById('f-country').value,
    website:document.getElementById('f-web').value.trim(),
    company_summary_zh:document.getElementById('f-summary').value.trim(),
    product_name:document.getElementById('f-product').value.trim(),
    part_name:document.getElementById('f-part').value.trim(),
    product_application_zh:document.getElementById('f-app').value.trim(),
    entry_point_zh:document.getElementById('f-entry').value.trim(),
    contacts:[{name:document.getElementById('f-cname').value.trim(),title:document.getElementById('f-ctitle').value.trim(),email:document.getElementById('f-cemail').value.trim(),priority:1}],
    photo_sources:photos.map(u=>({url:u})),
    scale:{source:document.getElementById('f-scale').value.trim()||null},
    review_status:edit?(list.find(x=>x.prospect_id===edit)||{}).review_status||'pending':'pending',
    review_note:edit?(list.find(x=>x.prospect_id===edit)||{}).review_note||'':''
  };
  try{
    if(edit)await api('PUT','/prospects/'+edit,data);
    else await api('POST','/prospects',data);
    document.getElementById('modal').classList.add('hidden');
    await load();
    toast('Saved');
  }catch(e){toast(e.message)}
}

async function saveReview(){
  if(!cur)return;
  const p=list.find(x=>x.prospect_id===cur);
  if(!p)return;
  p.review_status=document.getElementById('d-status').value;
  p.review_note=document.getElementById('d-note').value;
  try{await api('PUT','/prospects/'+cur,p);await load();toast('Review saved')}catch(e){toast(e.message)}
}

document.getElementById('btn-login').onclick=tryLogin;
document.getElementById('pwd').onkeydown=e=>{if(e.key==='Enter')tryLogin()};
document.getElementById('tabs').onclick=e=>{if(e.target.classList.contains('tab')){document.querySelectorAll('.tab').forEach(t=>t.classList.remove('active'));e.target.classList.add('active');filter.s=e.target.dataset.s;load()}};
document.getElementById('filter-date').onchange=e=>{filter.date=e.target.value;load()};
document.getElementById('btn-today').onclick=()=>{document.getElementById('filter-date').value=today();filter.date=today();load()};
document.getElementById('search').oninput=e=>{filter.q=e.target.value;load()};
document.getElementById('btn-add').onclick=()=>openForm();
document.getElementById('btn-edit').onclick=()=>openForm(cur);
document.getElementById('btn-cancel').onclick=()=>document.getElementById('modal').classList.add('hidden');
document.getElementById('btn-save').onclick=saveForm;
document.getElementById('btn-save-review').onclick=saveReview;
document.getElementById('btn-stats').onclick=async()=>{try{const s=await api('GET','/stats');alert('Today '+s.today+'\\nToday batch: '+s.today_count+'\\nApproved: '+s.today_approved+'\\nPending: '+s.today_pending+'\\nTotal: '+s.total)}catch(e){toast(e.message)}};

if(key){
  fetch(API+'/stats',{headers:{'X-Workbench-Key':key}}).then(r=>{
    if(r.ok){document.getElementById('login').style.display='none';document.getElementById('app').classList.remove('hidden');load()}
    else{sessionStorage.removeItem('jk');key=''}
  }).catch(()=>{sessionStorage.removeItem('jk');key=''});
}
</script>
</body>
</html>`;
