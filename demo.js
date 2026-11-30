'use strict';
// หน้า /demo (16 ต.ค. 2026 · รอบ 3) — เดโมทำแผ่นเองให้ทีมดู: อัปโหลดรูป → จัดกรอบ → ตัวหนังสือพิมพ์เอง (ไม่พิมพ์ก็ได้) → ธีม/กระดาษ → ตัวอย่าง → เซฟ → PDF
//   /demo        เปิดสาธารณะ ไม่ต้องล็อกอิน (ลูกค้าสั่ง)
//   /demo/admin  จัดการธีม/กระดาษ — แอดมินงานหลักเท่านั้น (esid)
// ตาราง demo_* แยกจาก runners ไม่กระทบยอดแอดมิน
//
// ธีม (ตาราง demo_themes): ไฟล์ overlay PNG 1748×2481 โปร่งใสตรงช่องรูป (ไม่มีไฟล์ = overlay_a5.png งานจริง)
//   gold       = วางบล็อกทอง+รอยปะทับ (โปรโมท ไม่ใช่สำหรับพิมพ์ลงกระดาษแสตมป์)
//   erase_ems  = ลบคำว่า EMS ที่พิมพ์อยู่ในเทมเพลตก่อน (ตัวหนังสือพิมพ์เองทั้งก้อน)
//   cells      = JSON [{x,y,w,h}] เรขาคณิตดวงของกระดาษแบบอื่น (ว่าง = 4 ดวง/2 ดวงสูง ตาม assets.json)
//   text_x/text_right/text_top = ตำแหน่งตัวหนังสือ (px บนแผ่น 1748×2481)
// spec ของแผ่น = { theme, layout:'grid'|'tall'|'custom', text, colorKey, cells:[{photo, crop:[x,y,w,h], contain}] }
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const sharp = require('sharp');
const { META } = require('./stamp');

const SHEET_W = 1748, SHEET_H = 2481;
const GOLD_SRC = { left: 306, top: 1592, width: 1134, height: 733 }, GOLD_DST = { x: 307, y: 1594 };
const TEXT_DEF = { x: 1178, right: SHEET_W - 17, top: META.serial.topY };
const SEED = [
  { id: 'print', name: 'Template — พิมพ์จริง', descr: 'เว้นแถบข้างดวงเป็นสีขาว เพราะกระดาษแสตมป์พิมพ์แถบมาแล้ว (ใช้พิมพ์)', file: null, gold: 0, erase_ems: 1, cells: null, sort: 1 },
  { id: 'gold', name: 'Template — โปรโมท (แถบทอง)', descr: 'มีแถบทอง + รอยปะเหมือนของจริง ใช้ส่งดู/โพสต์ ไม่ใช่สำหรับพิมพ์ลงกระดาษแสตมป์', file: null, gold: 1, erase_ems: 1, cells: null, sort: 2 },
];

module.exports = function demoRoutes(ctx) {
  const { db, authed, sessEv, json, jsonBody, rawBody, serveFile, buildPDF, makeSheet, ENV, DATA, PUBLIC, ROOT, dispo } = ctx;
  const DEMO = path.join(DATA, 'demo'), UP = path.join(DEMO, 'uploads'), TH = path.join(DEMO, 'themes'), SH = path.join(DEMO, 'sheets');
  for (const d of [DEMO, UP, TH, SH]) fs.mkdirSync(d, { recursive: true });
  const cols = db.prepare("SELECT name FROM pragma_table_info('demo_themes')").all().map((r) => r.name);
  if (cols.length && !cols.includes('erase_ems')) db.exec('DROP TABLE demo_themes');
  db.exec(`CREATE TABLE IF NOT EXISTS demo_photos (id TEXT PRIMARY KEY, name TEXT, w INTEGER, h INTEGER, at TEXT);
    CREATE TABLE IF NOT EXISTS demo_themes (id TEXT PRIMARY KEY, name TEXT, descr TEXT, file TEXT, builtin INTEGER NOT NULL DEFAULT 0,
      gold INTEGER NOT NULL DEFAULT 0, erase_ems INTEGER NOT NULL DEFAULT 0, cells TEXT, text_x INTEGER, text_right INTEGER, text_top INTEGER,
      enabled INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 100, at TEXT, updated_at TEXT);
    CREATE TABLE IF NOT EXISTS demo_sheets (id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT, text TEXT, spec TEXT, at TEXT, updated_at TEXT);
    CREATE TABLE IF NOT EXISTS demo_bands (id TEXT PRIMARY KEY, name TEXT, file TEXT, builtin INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 100, at TEXT)`);
  // แถบข้างดวง (177×354 ขวาของรูปแต่ละดวง) — กระดาษจริงพิมพ์ทองมาแล้ว แต่เดโมให้เลือก/อัปโหลดลายได้ (รอบ 4)
  if (!db.prepare("SELECT COUNT(*) n FROM pragma_table_info('demo_themes') WHERE name='band'").get().n) db.exec('ALTER TABLE demo_themes ADD COLUMN band TEXT');
  if (!db.prepare("SELECT COUNT(*) n FROM pragma_table_info('demo_themes') WHERE name='cells_checked'").get().n) db.exec('ALTER TABLE demo_themes ADD COLUMN cells_checked INTEGER NOT NULL DEFAULT 0');
  const now = () => new Date().toISOString();
  for (const t of SEED) {
    const cells = t.cells ? JSON.stringify(JSON.parse(fs.readFileSync(path.join(ROOT, t.cells), 'utf8')).cells) : null;
    db.prepare(`INSERT OR IGNORE INTO demo_themes (id, name, descr, file, builtin, gold, erase_ems, cells, enabled, sort, at, updated_at)
      VALUES (?,?,?,?,1,?,?,?,?,?,?,?)`).run(t.id, t.name, t.descr, t.file, t.gold, t.erase_ems, cells, t.enabled === 0 ? 0 : 1, t.sort, now(), now());
  }
  for (const b of [['gold', 'ทอง', 'assets/bands/band_gold.png', 1], ['green', 'เขียว (ตัวอย่าง — เปลี่ยนโทนจากทอง)', 'assets/bands/band_green.png', 2], ['blue', 'ฟ้า', 'assets/bands/band_blue.png', 3]])
    db.prepare('INSERT OR IGNORE INTO demo_bands (id, name, file, builtin, enabled, sort, at) VALUES (?,?,?,1,1,?,?)').run(b[0], b[1], b[2], b[3], now());
  const BAND_W = 177;   // กว้างแถบบนแผ่น 1748 (ดู stamp.js: ดวง 567 = รูป 390 + แถบ 177)
  const getBand = (id) => db.prepare('SELECT * FROM demo_bands WHERE id=?').get(String(id || ''));
  const bandOut = (b) => ({ id: b.id, name: b.name, builtin: !!b.builtin, enabled: !!b.enabled, sort: b.sort, at: b.at });
  const PRINT_W = parseInt(ENV.PRINT_WIDTH || '2400', 10), PRINT_Q = parseInt(ENV.PRINT_QUALITY || '82', 10);
  const newId = () => crypto.randomBytes(6).toString('hex');
  const safeId = (s) => /^[0-9a-f]{12}$/.test(String(s || ''));
  const themeFile = (t) => (t.file ? path.join(ROOT, t.file) : null);
  const isAdmin = (req) => !!authed(req) && sessEv(req) === 'EMS';

  // ---------- ธีม ----------
  const parseCells = (v) => {
    if (v == null || v === '') return null;
    const arr = typeof v === 'string' ? JSON.parse(v) : v;
    if (!Array.isArray(arr) || arr.length < 1 || arr.length > 8) throw new Error('cells ต้องเป็นรายการ 1–8 ช่อง');
    return arr.map((c) => {
      const o = { x: Math.round(+c.x), y: Math.round(+c.y), w: Math.round(+c.w), h: Math.round(+c.h) };
      if (![o.x, o.y, o.w, o.h].every(Number.isFinite) || o.w < 50 || o.h < 50 || o.x < 0 || o.y < 0 || o.x + o.w > SHEET_W || o.y + o.h > SHEET_H) throw new Error('ช่องเกินขอบแผ่นหรือเล็กเกินไป');
      return o;
    });
  };
  const themeOut = (t) => ({ id: t.id, name: t.name, descr: t.descr || '', builtin: !!t.builtin, gold: !!t.gold, erase_ems: !!t.erase_ems,
    enabled: !!t.enabled, sort: t.sort, hasFile: !!t.file, cells: t.cells ? JSON.parse(t.cells) : null, band: t.band || null,
    text: { x: t.text_x || TEXT_DEF.x, right: t.text_right || TEXT_DEF.right, top: t.text_top || TEXT_DEF.top },
    layouts: t.cells ? { custom: JSON.parse(t.cells) } : { grid: META.cells, tall: META.cellsTall }, updated_at: t.updated_at });
  const getTheme = (id) => db.prepare('SELECT * FROM demo_themes WHERE id=?').get(String(id || ''));

  // ---------- หาช่องรูปจากส่วนโปร่งใสของไฟล์ธีม (16 ต.ค. รอบ 7) ----------
  // คืน null ถ้าช่องตรงกับ 4 ดวงมาตรฐาน (ให้เลือก 4 ดวง/2 ดวงสูงได้ตามเดิม) · ไม่งั้นคืน [{x,y,w,h}] เรียงบน→ล่าง ซ้าย→ขวา
  // ช่อง 4 ดวงบน-ล่างติดกันไม่มีช่องว่าง → connected component รวมเป็น "2 ดวงสูง" จึงต้องเทียบกับ cellsTall ด้วย
  const TOL = 14, near = (c, s) => Math.abs(s.x - c.x) <= TOL && Math.abs(s.y - c.y) <= TOL && Math.abs(s.w - c.w) <= TOL && Math.abs(s.h - c.h) <= TOL;
  const isStd = (cells) => [META.cells, META.cellsTall].some((std) => cells.length === std.length && cells.every((c) => std.some((s) => near(c, s))));
  async function detectCells(file) {
    const Dn = 4;   // ย่อ 4 เท่าก่อนหา connected components ของพิกเซลโปร่ง
    const { data, info } = await sharp(file).ensureAlpha().resize(Math.round(SHEET_W / Dn), Math.round(SHEET_H / Dn), { fit: 'fill', kernel: 'nearest' }).raw().toBuffer({ resolveWithObject: true });
    const w = info.width, h = info.height, seen = new Uint8Array(w * h), out = [];
    const tr = (i) => data[i * 4 + 3] < 16;
    for (let y0 = Math.floor(1400 / Dn); y0 < h; y0++) for (let x0 = 0; x0 < w; x0++) {
      const i0 = y0 * w + x0; if (seen[i0] || !tr(i0)) continue;
      let minx = x0, maxx = x0, miny = y0, maxy = y0, n = 0; const st = [i0]; seen[i0] = 1;
      while (st.length) {
        const i = st.pop(); n++; const x = i % w, y = (i / w) | 0;
        if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y;
        if (x > 0 && !seen[i - 1] && tr(i - 1)) { seen[i - 1] = 1; st.push(i - 1); }
        if (x < w - 1 && !seen[i + 1] && tr(i + 1)) { seen[i + 1] = 1; st.push(i + 1); }
        if (y > 0 && !seen[i - w] && tr(i - w)) { seen[i - w] = 1; st.push(i - w); }
        if (y < h - 1 && !seen[i + w] && tr(i + w)) { seen[i + w] = 1; st.push(i + w); }
      }
      if (n < 400) continue;   // ทิ้งรูโปร่งเล็ก ๆ
      out.push({ x: minx * Dn, y: miny * Dn, w: (maxx - minx + 1) * Dn, h: (maxy - miny + 1) * Dn });
    }
    if (!out.length) return null;
    if (isStd(out)) return null;
    out.sort((a, b) => (b.w * b.h) - (a.w * a.h) || a.y - b.y || a.x - b.x);   // ใหญ่สุดก่อน แล้วบน→ล่าง ซ้าย→ขวา (ชื่อช่องในหน้าเว็บอิงลำดับนี้)
    return out.slice(0, 8);
  }
  // ธีมมีไฟล์แต่ cells ว่างและยังไม่เคยตรวจ → ตรวจจับให้แล้วบันทึก
  async function ensureCells(t) {
    if (!t || t.cells || !t.file || t.cells_checked) return t;
    const cells = await detectCells(themeFile(t)).catch(() => null);
    db.prepare('UPDATE demo_themes SET cells=?, cells_checked=1, updated_at=? WHERE id=?').run(cells ? JSON.stringify(cells) : null, now(), t.id);
    return getTheme(t.id);
  }

  // ---------- ตัวหนังสือพิมพ์เอง ----------
  const EMPTY_GLYPH = { png: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'),
    meta: { text: '', size: 83, dx: 0, inkTop: 0, padX: 0, w: 1, h: 1 } };   // 1×1 โปร่งใส = ไม่มีตัวหนังสือ
  const _text = new Map();
  function textGlyph(text, x, right) {
    if (!text) return { ...EMPTY_GLYPH, x };
    const k = `${text}|${x}|${right}`;
    if (_text.has(k)) return _text.get(k);
    const tmp = fs.mkdtempSync(path.join(DEMO, 'tx-'));
    try {
      const startX = x + (TEXT_DEF.right - right);
      fs.writeFileSync(path.join(tmp, 'list.json'), JSON.stringify([{ serial: '999001', name: text, key: '10K', startX, noSpace: true }]));
      execFileSync('python3', [path.join(ROOT, 'name_glyphs.py'), path.join(tmp, 'list.json'), tmp], { cwd: ROOT, timeout: 20000 });
      const out = { png: fs.readFileSync(path.join(tmp, 'names', '999001.png')), meta: JSON.parse(fs.readFileSync(path.join(tmp, 'names', '999001.json'), 'utf8')), x };
      _text.set(k, out);
      return out;
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }

  // ---------- spec ----------
  async function normSpec(b) {
    const t = await ensureCells(getTheme(b.theme));
    if (!t) throw new Error('ไม่พบธีมที่เลือก');
    const text = String(b.text || '').trim().slice(0, 40);   // ว่างได้ = ไม่มีตัวหนังสือ
    const colorKey = ['10K', '5K', '2.5K'].includes(b.colorKey) || /^#[0-9a-f]{6}$/i.test(b.colorKey) ? b.colorKey : '10K';
    const custom = t.cells ? JSON.parse(t.cells) : null;
    const layout = custom ? 'custom' : (b.layout === 'tall' ? 'tall' : 'grid');
    const geom = custom || (layout === 'tall' ? META.cellsTall : META.cells);
    const src = Array.isArray(b.cells) ? b.cells : [];
    const cells = geom.map((g, i) => {
      const c = src[i] || src[0] || {};
      if (!safeId(c.photo) || !fs.existsSync(path.join(UP, c.photo + '.jpg'))) throw new Error(`ช่องที่ ${i + 1} ยังไม่ได้เลือกรูป`);
      let [x, y, w, h] = (Array.isArray(c.crop) ? c.crop : [0, 0, 1, 1]).map((v) => Math.max(0, Math.min(1, Number(v) || 0)));
      if (w < 0.02 || h < 0.02) { x = 0; y = 0; w = 1; h = 1; }
      if (x + w > 1) w = 1 - x;
      if (y + h > 1) h = 1 - y;
      return { photo: c.photo, crop: [x, y, w, h].map((v) => +v.toFixed(5)), contain: !!c.contain };
    });
    // แถบข้างดวง: ไม่ส่งมา = ใช้ค่าเริ่มต้นของธีม · 'none' = ขาว · ใช้ได้เฉพาะกระดาษ 4 ดวง/2 ดวงสูง และธีมที่ไม่ใช่โปรโมททอง
    let band = b.band === undefined ? (t.band || null) : (b.band && b.band !== 'none' ? String(b.band) : null);
    if (band && (custom || t.gold || !getBand(band))) band = null;
    return { theme: t.id, layout, text, colorKey, cells, band, _t: t, _geom: geom };
  }

  // ---------- ประกอบแผ่น ----------
  const fitOf = (c) => `crop:${c.crop.join(',')}${c.contain ? ';contain' : ''}`;
  async function strip(cells) {
    const H = 1600, parts = [];
    for (const c of cells) {
      const file = path.join(UP, c.photo + '.jpg'), m = await sharp(file).metadata();
      const [x, y, w, h] = c.crop;
      const left = Math.round(x * m.width), top = Math.round(y * m.height);
      const width = Math.max(8, Math.min(m.width - left, Math.round(w * m.width))), height = Math.max(8, Math.min(m.height - top, Math.round(h * m.height)));
      const buf = await sharp(file).extract({ left, top, width, height }).resize({ height: H }).jpeg({ quality: 95 }).toBuffer();
      parts.push({ buf, w: (await sharp(buf).metadata()).width, contain: c.contain });
    }
    const total = parts.reduce((s, p) => s + p.w, 0);
    let x = 0; const comp = [], specs = [];
    for (const p of parts) { comp.push({ input: p.buf, left: x, top: 0 }); specs.push(`crop:${(x / total).toFixed(6)},0,${(p.w / total).toFixed(6)},1${p.contain ? ';contain' : ''}`); x += p.w; }
    return { photo: await sharp({ create: { width: total, height: H, channels: 3, background: '#ffffff' } }).composite(comp).jpeg({ quality: 95 }).toBuffer(), fit: 'cells:' + specs.join('|') };
  }
  const _gold = new Map();
  async function goldBlock(width) {
    if (!_gold.has(width)) {
      const s = width / SHEET_W;
      _gold.set(width, { left: Math.round(GOLD_DST.x * s), top: Math.round(GOLD_DST.y * s),
        input: await sharp(path.join(ROOT, 'assets', 'themes', 'gold.png')).extract(GOLD_SRC).resize(Math.round(GOLD_SRC.width * s), Math.round(GOLD_SRC.height * s)).png().toBuffer() });
    }
    return _gold.get(width);
  }
  async function render(spec, width, quality) {
    const t = spec._t;
    const same = spec.layout !== 'custom' && spec.cells.every((c) => JSON.stringify(c) === JSON.stringify(spec.cells[0]));
    let photo, fit;
    if (same) { photo = fs.readFileSync(path.join(UP, spec.cells[0].photo + '.jpg')); fit = fitOf(spec.cells[0]); }
    else ({ photo, fit } = await strip(spec.cells));
    const tx = { x: t.text_x || TEXT_DEF.x, right: t.text_right || TEXT_DEF.right, top: t.text_top || TEXT_DEF.top };
    const opt = { layout: spec.layout === 'custom' ? 'grid' : spec.layout, fit, colorKey: spec.colorKey, width, quality,
      textGlyph: { ...textGlyph(spec.text, tx.x, tx.right), top: tx.top }, eraseEms: !!t.erase_ems };
    if (spec.layout === 'custom') opt.cells = spec._geom;
    if (t.file) opt.overlayFile = themeFile(t);
    let buf = await makeSheet(photo, '999001', opt);
    if (spec.band) {   // วางลายแถบลงช่องขวาของแต่ละดวง (ย่อ/ขยายให้พอดีช่อง)
      const bd = getBand(spec.band), s = width / SHEET_W, layers = [];
      for (const c of spec._geom) {
        const w = Math.round(BAND_W * s), h = Math.round(c.h * s);
        layers.push({ input: await sharp(path.join(ROOT, bd.file)).resize(w, h, { fit: 'fill' }).png().toBuffer(), left: Math.round((c.x + c.w) * s), top: Math.round(c.y * s) });
      }
      buf = await sharp(buf).composite(layers).jpeg({ quality, chromaSubsampling: '4:4:4' }).toBuffer();
    }
    if (t.gold) { const g = await goldBlock(width); buf = await sharp(buf).composite([{ input: g.input, left: g.left, top: g.top }]).jpeg({ quality, chromaSubsampling: '4:4:4' }).toBuffer(); }
    return buf;
  }

  const thumbOf = async (src, dst, w, flat) => {
    if (!fs.existsSync(dst) || fs.statSync(dst).mtimeMs < fs.statSync(src).mtimeMs) {
      let s = sharp(src).resize({ width: w });
      if (flat) s = s.flatten({ background: '#6b7280' });
      await s.jpeg({ quality: 80 }).toFile(dst);
    }
    return dst;
  };
  const rowOut = (r) => ({ id: r.id, label: r.label, text: r.text, at: r.at, updated_at: r.updated_at, spec: JSON.parse(r.spec) });
  const ADMIN_API = /^\/demo\/api\/((theme|band)\/(upload|update|delete)|theme\/detect|admin\/me)$/;

  return async function handle(req, res, url, q) {
    if (url === '/demo' || url === '/demo/') return serveFile(res, path.join(PUBLIC, 'demo.html'), { 'Cache-Control': 'no-store' });
    if (url === '/demo/admin' || url === '/demo/admin/') return serveFile(res, path.join(PUBLIC, 'demo-admin.html'), { 'Cache-Control': 'no-store' });
    if (!url.startsWith('/demo/api/')) return false;
    if (url === '/demo/api/me') return json(res, 200, { ok: true, admin: isAdmin(req) });
    if (ADMIN_API.test(url) && !isAdmin(req)) return json(res, 401, { error: 'unauthorized' });
    try {
      if (url === '/demo/api/admin/me') return json(res, 200, { ok: true });
      // ---- รูป ----
      if (url === '/demo/api/photos') return json(res, 200, { photos: db.prepare('SELECT * FROM demo_photos ORDER BY at DESC').all() });
      if (url === '/demo/api/upload' && req.method === 'POST') {
        const raw = await rawBody(req, 40e6);
        if (!raw.length) throw new Error('ไม่มีไฟล์');
        const id = newId();
        const norm = await sharp(raw).rotate().flatten({ background: '#ffffff' }).resize({ width: 3200, height: 3200, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 93 }).toBuffer();
        const m = await sharp(norm).metadata();
        fs.writeFileSync(path.join(UP, id + '.jpg'), norm);
        const name = String(q.get('name') || 'รูป').slice(0, 120);
        db.prepare('INSERT INTO demo_photos (id, name, w, h, at) VALUES (?,?,?,?,?)').run(id, name, m.width, m.height, now());
        return json(res, 200, { id, name, w: m.width, h: m.height });
      }
      if (url === '/demo/api/photo/delete' && req.method === 'POST') {
        const b = await jsonBody(req);
        if (!safeId(b.id)) throw new Error('id ไม่ถูกต้อง');
        db.prepare('DELETE FROM demo_photos WHERE id=?').run(b.id);
        for (const f of [b.id + '.jpg', b.id + '_t.jpg']) fs.rmSync(path.join(UP, f), { force: true });
        return json(res, 200, { ok: true });
      }
      let m = /^\/demo\/api\/photo\/([0-9a-f]{12})$/.exec(url);
      if (m) {
        const src = path.join(UP, m[1] + '.jpg');
        if (!fs.existsSync(src)) { res.writeHead(404); return res.end('not found'); }
        return serveFile(res, q.get('t') ? await thumbOf(src, path.join(UP, m[1] + '_t.jpg'), 420) : src, { 'Cache-Control': 'private, max-age=86400' });
      }
      // ---- ธีม (อ่านได้ทุกคน · แก้ได้เฉพาะแอดมิน) ----
      if (url === '/demo/api/themes') {
        const all = q.get('all') && isAdmin(req);
        const rows = [];
        for (const t of db.prepare(`SELECT * FROM demo_themes ${all ? '' : 'WHERE enabled=1'} ORDER BY sort, at`).all()) rows.push(await ensureCells(t));
        return json(res, 200, { themes: rows.map(themeOut), textDefault: TEXT_DEF, sheet: { w: SHEET_W, h: SHEET_H } });
      }
      m = /^\/demo\/api\/theme\/(thumb|file)\/([A-Za-z0-9_]+)$/.exec(url);
      if (m) {
        const t = getTheme(m[2]); if (!t) { res.writeHead(404); return res.end('not found'); }
        const src = themeFile(t) || path.join(ROOT, 'assets', 'overlay_a5.png');
        if (m[1] === 'file') return serveFile(res, src, { 'Cache-Control': 'no-store' });
        return serveFile(res, await thumbOf(src, path.join(TH, 'thumb_' + t.id + '.jpg'), 360, true), { 'Cache-Control': 'no-store' });
      }
      // ---- แถบข้างดวง ----
      if (url === '/demo/api/bands') {
        const all = q.get('all') && isAdmin(req);
        return json(res, 200, { bands: db.prepare(`SELECT * FROM demo_bands ${all ? '' : 'WHERE enabled=1'} ORDER BY sort, at`).all().map(bandOut) });
      }
      m = /^\/demo\/api\/band\/thumb\/([A-Za-z0-9_]+)$/.exec(url);
      if (m) {
        const b = getBand(m[1]); if (!b) { res.writeHead(404); return res.end('not found'); }
        return serveFile(res, await thumbOf(path.join(ROOT, b.file), path.join(TH, 'band_' + b.id + '.jpg'), 120, true), { 'Cache-Control': 'no-store' });
      }
      if (url === '/demo/api/band/upload' && req.method === 'POST') {
        const raw = await rawBody(req, 20e6);
        if (!raw.length) throw new Error('ไม่มีไฟล์');
        const id = newId(), file = `data/demo/themes/band_${id}.png`;
        await sharp(raw).resize(BAND_W * 2, 354 * 2, { fit: 'fill' }).png().toFile(path.join(ROOT, file));   // เก็บ 2 เท่าของช่อง (354×708) ย่อตอนวางอีกที
        db.prepare('INSERT INTO demo_bands (id, name, file, builtin, enabled, sort, at) VALUES (?,?,?,0,1,50,?)').run(id, String(q.get('name') || 'แถบของฉัน').slice(0, 80), file, now());
        return json(res, 200, { id });
      }
      if (url === '/demo/api/band/update' && req.method === 'POST') {
        const b = await jsonBody(req), bd = getBand(b.id);
        if (!bd) throw new Error('ไม่พบแถบ');
        db.prepare('UPDATE demo_bands SET name=?, enabled=?, sort=? WHERE id=?').run(String(b.name ?? bd.name).trim().slice(0, 80) || bd.name,
          b.enabled === undefined ? bd.enabled : (b.enabled ? 1 : 0), Math.round(+b.sort) || bd.sort, bd.id);
        return json(res, 200, { ok: true, band: bandOut(getBand(bd.id)) });
      }
      if (url === '/demo/api/band/delete' && req.method === 'POST') {
        const b = await jsonBody(req), bd = getBand(b.id);
        if (!bd) throw new Error('ไม่พบแถบ');
        if (bd.builtin) throw new Error('แถบที่มากับระบบลบไม่ได้ — ปิดการใช้งานแทน');
        db.prepare('DELETE FROM demo_bands WHERE id=?').run(bd.id);
        if (bd.file.startsWith('data/')) fs.rmSync(path.join(ROOT, bd.file), { force: true });
        fs.rmSync(path.join(TH, 'band_' + bd.id + '.jpg'), { force: true });
        return json(res, 200, { ok: true });
      }
      if (url === '/demo/api/theme/upload' && req.method === 'POST') {
        const raw = await rawBody(req, 40e6);
        const meta = await sharp(raw).metadata();
        if (!meta.hasAlpha) throw new Error('ไฟล์ธีมต้องเป็น PNG พื้นโปร่งใส (ช่องรูปต้องโปร่ง) ขนาด 1748×2481');
        const replace = q.get('id') && getTheme(q.get('id'));
        const id = replace ? replace.id : newId();
        const file = `data/demo/themes/${id}.png`;
        await sharp(raw).resize(SHEET_W, SHEET_H, { fit: 'fill' }).png().toFile(path.join(ROOT, file));
        fs.rmSync(path.join(TH, 'thumb_' + id + '.jpg'), { force: true });
        const cells = await detectCells(path.join(ROOT, file)).catch(() => null);   // อัปโหลดแล้วหาช่องให้เลย ไม่ต้องพิมพ์ JSON
        if (replace) db.prepare('UPDATE demo_themes SET file=?, cells=?, cells_checked=1, updated_at=? WHERE id=?').run(file, cells ? JSON.stringify(cells) : null, now(), id);
        else db.prepare('INSERT INTO demo_themes (id, name, descr, file, builtin, gold, erase_ems, cells, cells_checked, enabled, sort, at, updated_at) VALUES (?,?,?,?,0,0,0,?,1,1,50,?,?)')
          .run(id, String(q.get('name') || 'ธีมของฉัน').slice(0, 80), '', file, cells ? JSON.stringify(cells) : null, now(), now());
        return json(res, 200, { id, cells });
      }
      if (url === '/demo/api/theme/update' && req.method === 'POST') {
        const b = await jsonBody(req), t = getTheme(b.id);
        if (!t) throw new Error('ไม่พบธีม');
        let cells = b.cells === undefined ? t.cells : (parseCells(b.cells) ? JSON.stringify(parseCells(b.cells)) : null);
        if (cells === null && t.file) { const d = await detectCells(themeFile(t)).catch(() => null); cells = d ? JSON.stringify(d) : null; }   // ว่าง = ให้ระบบหาจากไฟล์ (กันล้างทิ้งโดยไม่ตั้งใจ)
        const num = (v, d) => (v === '' || v == null ? d : Math.round(+v) || d);
        const band = b.band === undefined ? t.band : (b.band && b.band !== 'none' && getBand(b.band) ? String(b.band) : null);
        db.prepare(`UPDATE demo_themes SET name=?, descr=?, gold=?, erase_ems=?, cells=?, text_x=?, text_right=?, text_top=?, enabled=?, sort=?, band=?, updated_at=? WHERE id=?`)
          .run(String(b.name ?? t.name).trim().slice(0, 80) || t.name, String(b.descr ?? t.descr ?? '').slice(0, 200),
            b.gold === undefined ? t.gold : (b.gold ? 1 : 0), b.erase_ems === undefined ? t.erase_ems : (b.erase_ems ? 1 : 0), cells,
            num(b.text_x, null), num(b.text_right, null), num(b.text_top, null),
            b.enabled === undefined ? t.enabled : (b.enabled ? 1 : 0), num(b.sort, t.sort), band, now(), t.id);
        return json(res, 200, { ok: true, theme: themeOut(getTheme(t.id)) });
      }
      if (url === '/demo/api/theme/detect' && req.method === 'POST') {
        const b = await jsonBody(req), t = getTheme(b.id);
        if (!t) throw new Error('ไม่พบธีม');
        if (!t.file) return json(res, 200, { cells: null, note: 'ธีมนี้ใช้เทมเพลต EMS มาตรฐาน (4 ดวง / 2 ดวงสูง)' });
        const cells = await detectCells(themeFile(t));
        db.prepare('UPDATE demo_themes SET cells=?, cells_checked=1, updated_at=? WHERE id=?').run(cells ? JSON.stringify(cells) : null, now(), t.id);
        return json(res, 200, { cells, theme: themeOut(getTheme(t.id)) });
      }
      if (url === '/demo/api/theme/delete' && req.method === 'POST') {
        const b = await jsonBody(req), t = getTheme(b.id);
        if (!t) throw new Error('ไม่พบธีม');
        if (t.builtin) throw new Error('ธีมที่มากับระบบลบไม่ได้ — ปิดการใช้งานแทน');
        db.prepare('DELETE FROM demo_themes WHERE id=?').run(t.id);
        if (t.file && t.file.startsWith('data/')) fs.rmSync(path.join(ROOT, t.file), { force: true });
        fs.rmSync(path.join(TH, 'thumb_' + t.id + '.jpg'), { force: true });
        return json(res, 200, { ok: true });
      }
      // ---- ตัวอย่าง / เซฟ ----
      if (url === '/demo/api/preview' && req.method === 'POST') {
        const buf = await render(await normSpec(await jsonBody(req)), 900, 80);
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
        return res.end(buf);
      }
      if (url === '/demo/api/save' && req.method === 'POST') {
        const b = await jsonBody(req), spec = await normSpec(b);
        const buf = await render(spec, PRINT_W, PRINT_Q);
        const label = String(b.label || spec.text || spec._t.name).trim().slice(0, 80);
        const store = { theme: spec.theme, layout: spec.layout, text: spec.text, colorKey: spec.colorKey, band: spec.band, cells: spec.cells };
        let id = parseInt(b.id, 10);
        if (id && db.prepare('SELECT 1 FROM demo_sheets WHERE id=?').get(id)) db.prepare('UPDATE demo_sheets SET label=?, text=?, spec=?, updated_at=? WHERE id=?').run(label, spec.text, JSON.stringify(store), now(), id);
        else id = db.prepare('INSERT INTO demo_sheets (label, text, spec, at, updated_at) VALUES (?,?,?,?,?)').run(label, spec.text, JSON.stringify(store), now(), now()).lastInsertRowid;
        fs.writeFileSync(path.join(SH, id + '.jpg'), buf);
        fs.rmSync(path.join(SH, id + '_t.jpg'), { force: true });
        return json(res, 200, { ok: true, id: Number(id) });
      }
      if (url === '/demo/api/list') return json(res, 200, { sheets: db.prepare('SELECT * FROM demo_sheets ORDER BY id DESC').all().map(rowOut) });
      if (url === '/demo/api/delete' && req.method === 'POST') {
        const b = await jsonBody(req), id = parseInt(b.id, 10);
        db.prepare('DELETE FROM demo_sheets WHERE id=?').run(id);
        for (const f of [id + '.jpg', id + '_t.jpg']) fs.rmSync(path.join(SH, f), { force: true });
        return json(res, 200, { ok: true });
      }
      m = /^\/demo\/api\/sheet\/(\d+)$/.exec(url);
      if (m) {
        const src = path.join(SH, m[1] + '.jpg');
        if (!fs.existsSync(src)) { res.writeHead(404); return res.end('not found'); }
        return serveFile(res, q.get('t') ? await thumbOf(src, path.join(SH, m[1] + '_t.jpg'), 480) : src, { 'Cache-Control': 'no-store' });
      }
      if (url === '/demo/api/pdf') {
        const ids = String(q.get('ids') || '').split(',').map((x) => parseInt(x, 10)).filter(Boolean).slice(0, 200);
        const rows = ids.map((id) => db.prepare('SELECT * FROM demo_sheets WHERE id=?').get(id)).filter((r) => r && fs.existsSync(path.join(SH, r.id + '.jpg')));
        if (!rows.length) throw new Error('ไม่พบแผ่นที่เลือก');
        const pdf = buildPDF(rows.map((r) => ({ jpeg: fs.readFileSync(path.join(SH, r.id + '.jpg')) })), { paper: ENV.PAPER || 'A5', margin: 0 });
        const name = rows.length === 1 ? `EMS-${rows[0].label.replace(/[\\/:*?"<>|]+/g, '_')}.pdf` : `EMS-${rows.length}แผ่น-${new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10)}.pdf`;
        res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': pdf.length, 'Cache-Control': 'no-store', 'Content-Disposition': dispo(name) });
        return res.end(pdf);
      }
      return json(res, 404, { error: 'not found' });
    } catch (e) {
      console.error('demo:', e.message);
      return json(res, 400, { error: e.message || String(e) });
    }
  };
};
