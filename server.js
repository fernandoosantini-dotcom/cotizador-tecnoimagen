const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');

const PORT = process.env.PORT || 3000;
const DB_PATH = path.join(__dirname, 'storage', 'db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const SECRET = process.env.APP_SECRET || 'cambiar-esta-clave-en-produccion';

function readDb() { return JSON.parse(fs.readFileSync(DB_PATH, 'utf8')); }
function writeDb(db) { fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2)); }
function uid(prefix='id') { return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`; }
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.pbkdf2Sync(password, salt, 120000, 64, 'sha512').toString('hex');
  return `${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  if (!stored) return false;
  const [salt, hash] = stored.split(':');
  return hashPassword(password, salt).split(':')[1] === hash;
}
function signToken(payload) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + 1000*60*60*12 })).toString('base64url');
  const sig = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}
function verifyToken(token) {
  if (!token || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const good = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  if (sig !== good) return null;
  const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  if (payload.exp < Date.now()) return null;
  return payload;
}
function auth(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  return verifyToken(token);
}
function canWrite(user) { return user && ['admin','comercial'].includes(user.role); }
function canAdmin(user) { return user && user.role === 'admin'; }

async function body(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => { data += chunk; if (data.length > 2e6) req.destroy(); });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch(e) { reject(e); }
    });
  });
}
function send(res, status, data, headers={}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(data));
}
function text(res, status, data, type='text/plain') {
  res.writeHead(status, { 'Content-Type': `${type}; charset=utf-8` });
  res.end(data);
}
function notFound(res) { send(res, 404, { error: 'No encontrado' }); }

function getTier(totalQty, rules) {
  return [...rules].sort((a,b)=>b.min-a.min).find(r => totalQty >= r.min) || rules[0];
}
function calcQuote(db, items, tc) {
  const active = db.products.filter(p=>p.active);
  const selected = items.map(i => ({ product: active.find(p=>p.id===i.productId), qty: Number(i.qty||0) }))
    .filter(i => i.product && i.qty > 0);
  const totalQty = selected.reduce((s,i)=>s+i.qty,0);
  const isCombo = selected.length >= 2;
  const rule = getTier(totalQty, isCombo ? db.discountRules.combo : db.discountRules.single);
  const iva = db.settings.ivaRate;
  const rows = selected.map(({product, qty}) => {
    const unitUsd = Number((product.priceUsd * (1 - rule.discount/100)).toFixed(2));
    const listUsd = product.priceUsd;
    const lineUsd = Number((unitUsd * qty).toFixed(2));
    const unitArsFinal = Math.round(unitUsd * tc * (1+iva));
    const lineArsFinal = Math.round(unitArsFinal * qty);
    const savingArsFinal = Math.round((listUsd - unitUsd) * qty * tc * (1+iva));
    return { productId: product.id, name: product.name, qty, unitUsd, lineUsd, unitArsFinal, lineArsFinal, savingArsFinal };
  });
  const totalUsd = Number(rows.reduce((s,r)=>s+r.lineUsd,0).toFixed(2));
  const totalArsFinal = rows.reduce((s,r)=>s+r.lineArsFinal,0);
  const savingArsFinal = rows.reduce((s,r)=>s+r.savingArsFinal,0);
  const nextRules = [...(isCombo ? db.discountRules.combo : db.discountRules.single)].sort((a,b)=>a.min-b.min);
  const nextTier = nextRules.find(r => r.min > totalQty) || null;
  return { totalQty, isCombo, discount: rule.discount, rows, totalUsd, totalArsFinal, savingArsFinal, tc, iva, nextTier };
}
async function getExchangeRate(db) {
  let tc = Number(db.settings.tcDefault || 1420);
  if (db.settings.tcUrl) {
    try {
      const r = await Promise.race([
        fetch(db.settings.tcUrl + '?action=tc&v=' + Date.now()),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout tc')), 1000))
      ]);
      const j = await r.json();
      const parsed = Number(String(j.tc || j.value || '').replace(',', '.'));
      if (!isNaN(parsed) && parsed > 0) tc = parsed;
    } catch(e) {}
  }
  return tc;
}
async function forwardLead(db, lead) {
  if (!db.settings.leadWebhookUrl) return;
  try {
    const params = new URLSearchParams();
    Object.keys(lead).forEach(k => params.append(k, typeof lead[k] === 'object' ? JSON.stringify(lead[k]) : String(lead[k] ?? '')));
    await fetch(db.settings.leadWebhookUrl, { method: 'POST', body: params });
  } catch(e) {}
}

function ensureAdminPassword() {
  const db = readDb();
  const admin = db.users.find(u => u.email === 'admin@tecnoimagen.local');
  if (admin && !admin.passwordHash) {
    admin.passwordHash = hashPassword('admin123');
    writeDb(db);
    console.log('Usuario admin creado: admin@tecnoimagen.local / admin123');
  }
}
ensureAdminPassword();

async function api(req, res, url) {
  const db = readDb();
  const user = auth(req);

  if (req.method === 'GET' && url.pathname === '/api/bootstrap') {
    const tc = await getExchangeRate(db);
    return send(res, 200, { products: db.products.filter(p=>p.active), discountRules: db.discountRules, settings: db.settings, tc });
  }
  if (req.method === 'POST' && url.pathname === '/api/quote/calculate') {
    const b = await body(req);
    const tc = Number(b.tc) || await getExchangeRate(db);
    return send(res, 200, calcQuote(db, b.items || [], tc));
  }
  if (req.method === 'POST' && url.pathname === '/api/orders') {
    const b = await body(req);
    const tc = Number(b.tc) || await getExchangeRate(db);
    const quote = calcQuote(db, b.items || [], tc);
    const order = { id: uid('ord'), createdAt: new Date().toISOString(), customer: b.customer || {}, status: 'nuevo', quote };
    db.orders.unshift(order); writeDb(db);
    return send(res, 201, order);
  }
  if (req.method === 'POST' && url.pathname === '/api/leads') {
    const b = await body(req);
    const lead = { id: uid('lead'), createdAt: new Date().toISOString(), status: 'nuevo', ...b };
    db.leads.unshift(lead); writeDb(db); forwardLead(db, lead);
    return send(res, 201, lead);
  }

  if (req.method === 'POST' && url.pathname === '/api/login') {
    const b = await body(req);
    const u = db.users.find(x => x.email.toLowerCase() === String(b.email||'').toLowerCase());
    if (!u || !verifyPassword(b.password || '', u.passwordHash)) return send(res, 401, { error: 'Credenciales inválidas' });
    return send(res, 200, { token: signToken({ id: u.id, email: u.email, role: u.role, name: u.name }), user: { id:u.id,name:u.name,email:u.email,role:u.role }});
  }
  if (req.method === 'POST' && url.pathname === '/api/forgot-password') {
    const b = await body(req);
    const u = db.users.find(x => x.email.toLowerCase() === String(b.email||'').toLowerCase());
    if (u) {
      const token = crypto.randomBytes(16).toString('hex');
      db.passwordResets.push({ email:u.email, token, createdAt:new Date().toISOString() });
      writeDb(db);
      console.log(`RECUPERACION CLAVE ${u.email}: ${token} (configurar SMTP en producción)`);
    }
    return send(res, 200, { ok:true, message:'Si el email existe, se enviará un enlace de recuperación.' });
  }
  if (req.method === 'GET' && url.pathname === '/api/me') {
    if (!user) return send(res, 401, { error:'No autorizado' });
    return send(res, 200, { user });
  }

  if (url.pathname.startsWith('/api/admin/')) {
    if (!user) return send(res, 401, { error:'No autorizado' });
    if (req.method === 'GET' && url.pathname === '/api/admin/dashboard') {
      return send(res, 200, { orders: db.orders.slice(0,50), leads: db.leads.slice(0,50), products: db.products, users: db.users.map(({passwordHash,...u})=>u), settings: db.settings, discountRules: db.discountRules });
    }
    if (req.method === 'PUT' && url.pathname === '/api/admin/settings') {
      if (!canAdmin(user)) return send(res, 403, { error:'Solo admin' });
      db.settings = { ...db.settings, ...(await body(req)) }; writeDb(db); return send(res, 200, db.settings);
    }
    if (req.method === 'PUT' && url.pathname === '/api/admin/discounts') {
      if (!canAdmin(user)) return send(res, 403, { error:'Solo admin' });
      db.discountRules = await body(req); writeDb(db); return send(res, 200, db.discountRules);
    }
    if (req.method === 'POST' && url.pathname === '/api/admin/products') {
      if (!canWrite(user)) return send(res, 403, { error:'Sin permiso' });
      const b = await body(req); const product = { id: b.id || uid('prod'), active:true, ...b };
      db.products.push(product); writeDb(db); return send(res, 201, product);
    }
    const prodMatch = url.pathname.match(/^\/api\/admin\/products\/([^/]+)$/);
    if (prodMatch && req.method === 'PUT') {
      if (!canWrite(user)) return send(res, 403, { error:'Sin permiso' });
      const idx = db.products.findIndex(p=>p.id===prodMatch[1]); if (idx<0) return notFound(res);
      db.products[idx] = { ...db.products[idx], ...(await body(req)) }; writeDb(db); return send(res, 200, db.products[idx]);
    }
    if (prodMatch && req.method === 'DELETE') {
      if (!canAdmin(user)) return send(res, 403, { error:'Solo admin' });
      db.products = db.products.filter(p=>p.id!==prodMatch[1]); writeDb(db); return send(res, 200, { ok:true });
    }
    if (req.method === 'POST' && url.pathname === '/api/admin/users') {
      if (!canAdmin(user)) return send(res, 403, { error:'Solo admin' });
      const b = await body(req); const u = { id:uid('usr'), name:b.name, email:b.email, role:b.role || 'lectura', passwordHash:hashPassword(b.password || 'temp123'), createdAt:new Date().toISOString() };
      db.users.push(u); writeDb(db); const {passwordHash, ...out}=u; return send(res, 201, out);
    }
    if (req.method === 'PUT' && url.pathname === '/api/admin/profile/password') {
      const b = await body(req); const idx = db.users.findIndex(u=>u.id===user.id);
      if (idx<0) return notFound(res);
      if (!verifyPassword(b.currentPassword || '', db.users[idx].passwordHash)) return send(res, 400, { error:'Clave actual incorrecta' });
      db.users[idx].passwordHash = hashPassword(b.newPassword || ''); writeDb(db); return send(res, 200, { ok:true });
    }
    return notFound(res);
  }

  return notFound(res);
}

const mime = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.jfif':'image/jpeg', '.svg':'image/svg+xml' };
const server = http.createServer(async (req,res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname.startsWith('/api/')) return await api(req,res,url);
    let file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const full = path.normalize(path.join(PUBLIC_DIR, file));
    if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) return text(res, 404, 'No encontrado');
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream' });
    fs.createReadStream(full).pipe(res);
  } catch(e) { console.error(e); send(res, 500, { error:'Error interno', detail:e.message }); }
});
server.listen(PORT, () => console.log(`Cotizador TECNOIMAGEN: http://localhost:${PORT} | Admin: http://localhost:${PORT}/admin.html`));
