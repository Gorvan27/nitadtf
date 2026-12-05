// NITA print relay: phone app -> (this) -> NitaDTF on the shop laptop.
// No dependencies. Storage on a Railway volume (DATA_DIR). Auth: header X-Key == APP_KEY.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const PORT = process.env.PORT || 8080, KEY = process.env.APP_KEY || '';
const DIR = path.join(process.env.DATA_DIR || '/data', 'orders');
fs.mkdirSync(DIR, { recursive: true });
const MAX = 40 * 1024 * 1024, KEEP_DAYS = 7;

function send(res, code, obj, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type, 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, X-Key', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Cache-Control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(obj) : obj);
}
function body(req) {
  return new Promise((ok, bad) => {
    const parts = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > MAX) { bad(new Error('too_big')); req.destroy(); } else parts.push(c); });
    req.on('end', () => { try { ok(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')); } catch (e) { bad(e); } });
    req.on('error', bad);
  });
}
const safe = k => typeof k === 'string' && KEY.length >= 8 && k.length === KEY.length && crypto.timingSafeEqual(Buffer.from(k), Buffer.from(KEY));
const meta = id => JSON.parse(fs.readFileSync(path.join(DIR, id, 'order.json'), 'utf8'));
const save = (id, m) => fs.writeFileSync(path.join(DIR, id, 'order.json'), JSON.stringify(m));
const ids = () => fs.readdirSync(DIR).filter(d => /^[0-9a-z-]+$/.test(d) && fs.existsSync(path.join(DIR, d, 'order.json'))).sort();
function cleanup() {
  const lim = Date.now() - KEEP_DAYS * 864e5;
  for (const id of ids()) { try { if (meta(id).created < lim) fs.rmSync(path.join(DIR, id), { recursive: true, force: true }); } catch {} }
}
setInterval(cleanup, 3600e3); cleanup();

http.createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') return send(res, 204, '');
    const u = new URL(req.url, 'http://x'), p = u.pathname;
    if (p === '/' || p === '/health') return send(res, 200, { ok: true, service: 'nita-print-relay' });
    if (!safe(req.headers['x-key'] || u.searchParams.get('k'))) return send(res, 401, { error: 'bad_key' });

    if (req.method === 'POST' && p === '/api/orders') {          // phone: new order
      const b = await body(req);
      if (!b.png || !b.spec || !Array.isArray(b.spec.rows)) return send(res, 400, { error: 'bad_order' });
      const id = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14) + '-' + crypto.randomBytes(3).toString('hex');
      fs.mkdirSync(path.join(DIR, id));
      fs.writeFileSync(path.join(DIR, id, 'design.png'), Buffer.from(b.png, 'base64'));
      save(id, { id, name: String(b.name || 'order').slice(0, 80), spec: b.spec, status: 'new', msg: '', created: Date.now(), updated: Date.now(), by: String(b.by || '').slice(0, 40) });
      return send(res, 200, { id });
    }
    if (req.method === 'GET' && p === '/api/orders') {           // list (newest first)
      return send(res, 200, ids().reverse().slice(0, 50).map(id => { const m = meta(id); delete m.spec; m.hasPreview = fs.existsSync(path.join(DIR, id, 'preview.jpg')); return m; }));
    }
    if (req.method === 'GET' && p === '/api/next') {              // laptop: take the oldest new order
      const stale = Date.now() - 10 * 60e3;
      for (const id of ids()) {
        const m = meta(id);
        if (m.status === 'new' || (m.status === 'taken' && m.updated < stale)) {
          m.status = 'taken'; m.updated = Date.now(); save(id, m);
          return send(res, 200, { ...m, png: fs.readFileSync(path.join(DIR, id, 'design.png')).toString('base64') });
        }
      }
      return send(res, 204, '');
    }
    let mm = p.match(/^\/api\/orders\/([0-9a-z-]+)\/(status|preview)$/);
    if (mm && fs.existsSync(path.join(DIR, mm[1], 'order.json'))) {
      const id = mm[1];
      if (mm[2] === 'status' && req.method === 'POST') {         // laptop: report
        const b = await body(req), m = meta(id);
        m.status = String(b.status || m.status).slice(0, 20); m.msg = String(b.msg || '').slice(0, 500); m.updated = Date.now();
        if (b.preview) fs.writeFileSync(path.join(DIR, id, 'preview.jpg'), Buffer.from(b.preview, 'base64'));
        save(id, m); return send(res, 200, { ok: true });
      }
      if (mm[2] === 'preview' && req.method === 'GET') {
        const f = path.join(DIR, id, 'preview.jpg');
        if (!fs.existsSync(f)) return send(res, 404, { error: 'no_preview' });
        return send(res, 200, fs.readFileSync(f), 'image/jpeg');
      }
    }
    send(res, 404, { error: 'not_found' });
  } catch (e) { send(res, e.message === 'too_big' ? 413 : 500, { error: String(e.message || e) }); }
}).listen(PORT, () => console.log('relay on', PORT));
