'use strict';
// Stamp Sheets — ระบบผลิตแผ่นแสตมป์รูปส่วนตัวให้นักวิ่งทุกคนในงาน (นำเข้า → ดึงรูป → ประกอบแผ่น → ลูกค้าตรวจ → export PDF)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { parseXlsx } = require('./xlsx');
const { makeSheet } = require('./stamp');
const { buildPDF } = require('./pdf');
const { ZipWriter } = require('./zip');
const demoRoutes = require('./demo');   // หน้า /demo ทำแผ่นเอง (16 ต.ค. 2026)

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const PHOTOS = path.join(DATA, 'photos');
const SHEETS = path.join(DATA, 'sheets');
const THUMBS = path.join(path.dirname(SHEETS), 'thumbs');
if (!fs.existsSync(THUMBS)) fs.mkdirSync(THUMBS, { recursive: true });
const TMP = path.join(DATA, 'tmp');
// รูปแก้จาก Google Drive: fix/ = รูป, fixsheets/ = แผ่นตัวอย่าง (ยังไม่ทับของจริงจนกว่าจะกดยืนยัน)
const FIX = path.join(DATA, 'fix');
const FIXSHEETS = path.join(DATA, 'fixsheets');
const PHOTOS_OLD = path.join(DATA, 'photos_old');   // รูปเดิมก่อนถูกแทนที่
for (const d of [DATA, PHOTOS, SHEETS, TMP, FIX, FIXSHEETS, PHOTOS_OLD]) fs.mkdirSync(d, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadEnv(p) {
  const e = {};
  try { for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/); if (m) e[m[1]] = m[2];
  } } catch {}
  return e;
}
const ENV = loadEnv(path.join(ROOT, '.env'));
const PORT = parseInt(ENV.PORT || '3030', 10);
const SECRET = ENV.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const PASS_HASH = ENV.ADMIN_PASS_HASH || '';
const RESET_PASS = ENV.RESET_PASS || '';   // ไม่ตั้ง = ปิดปุ่มล้างข้อมูล
const EVENT_NAME = ENV.EVENT_NAME || 'City Fun Run 2026';
const PRINT_WIDTH = parseInt(ENV.PRINT_WIDTH || '2400', 10);
const PRINT_QUALITY = parseInt(ENV.PRINT_QUALITY || '82', 10);
const DRIVE_FOLDER = ENV.DRIVE_FOLDER_ID || '';
const PER_FILE = 20;   // export ทีละกี่แผ่นต่อ PDF

// ---------- db ----------
const db = new DatabaseSync(path.join(DATA, 'ems.db'));
db.exec('PRAGMA journal_mode = WAL');
db.exec(`CREATE TABLE IF NOT EXISTS runners (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  row_no INTEGER,
  first_name TEXT, last_name TEXT, name_key TEXT,
  email TEXT, phone TEXT,
  race TEXT, ticket_type TEXT, shirt TEXT,
  image_url TEXT, image_errors TEXT,
  serial TEXT UNIQUE,
  photo_state TEXT NOT NULL DEFAULT 'pending',   -- pending | ok | error
  photo_err TEXT,
  sheet_state TEXT NOT NULL DEFAULT 'pending',   -- pending | ok | error
  sheet_err TEXT,
  flagged INTEGER NOT NULL DEFAULT 0,
  reviewed INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
)`);
// migration: ข้อมูลขนาด/แนวรูป (เติมภายหลังได้ ไม่กระทบข้อมูลเดิม)
{
  const have = new Set(db.prepare(`PRAGMA table_info(runners)`).all().map((c) => c.name));
  for (const [col, type] of Object.entries({ photo_w: 'INTEGER', photo_h: 'INTEGER', orient: 'TEXT',
    nid_hash: 'TEXT', photo_replaced: 'INTEGER', replaced_at: 'TEXT',
    emergency_phone: 'TEXT', reviewed_at: 'TEXT', verdict: 'TEXT',
    export_count: 'INTEGER NOT NULL DEFAULT 0', last_export_at: 'TEXT', sheet_at: 'TEXT',
    fix_file_id: 'TEXT', fix_name: 'TEXT', fix_state: 'TEXT', fix_err: 'TEXT', fix_at: 'TEXT',
    render_fit: 'TEXT', fix_fit: 'TEXT', serial_color: 'TEXT', bib_name: 'TEXT',
    contact_note: 'TEXT', contact_at: 'TEXT' })) {
    // serial_color = สั่งสีเลขรันรายคน ('10K' แดง · '5K' น้ำเงิน · '2.5K' เทา) ทับสีตามระยะ — ว่าง = ตามระยะ
    // contact_note = บันทึกการติดต่อผู้สมัคร (แยกจาก note ที่เป็นเหตุผลไม่ผ่าน)
    // render_fit = 'contain' แก้รายแผ่นที่ครอปแล้วซูมเกิน (ผูกกับรูปปัจจุบัน)
    // fix_fit = วิธีวางรูปของแผ่นที่รอตรวจ — กดผ่านแล้วค่อยย้ายไปเป็น render_fit
    if (!have.has(col)) db.exec(`ALTER TABLE runners ADD COLUMN ${col} ${type}`);
  }
}
// ประวัติการแก้กรอบ (เก็บรูปก่อนแก้ไว้ที่ data/before/<id>.jpg) — ใช้ในแท็บเทียบก่อน/หลังของหน้า /check
db.exec(`CREATE TABLE IF NOT EXISTS fix_log (serial TEXT PRIMARY KEY, kind TEXT, fit TEXT, at TEXT, seen INTEGER NOT NULL DEFAULT 0)`);
db.exec(`CREATE TABLE IF NOT EXISTS check_flags (
  serial TEXT PRIMARY KEY, kind TEXT, note TEXT, at TEXT
)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_serial ON runners(serial)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_orient ON runners(orient)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_nid ON runners(nid_hash)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_namekey ON runners(name_key)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_state ON runners(photo_state, sheet_state)`);
// ประวัติการกด export — ใช้ดูว่าโหลดอะไรไปพิมพ์แล้วบ้าง
db.exec(`CREATE TABLE IF NOT EXISTS export_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT, kind TEXT, scope TEXT, sheets INTEGER, files INTEGER,
  serial_from TEXT, serial_to TEXT, note TEXT
)`);
// sheet_at = เวลาที่ประกอบแผ่นล่าสุด (ISO) — แผ่นที่เกิดก่อนมีคอลัมน์นี้ ใช้เวลาแก้ไขไฟล์แทน
{
  const miss = db.prepare(`SELECT id FROM runners WHERE sheet_state='ok' AND sheet_at IS NULL`).all();
  const up = db.prepare('UPDATE runners SET sheet_at=? WHERE id=?');
  for (const r of miss) {
    try { up.run(fs.statSync(path.join(SHEETS, r.id + '.jpg')).mtime.toISOString(), r.id); } catch {}
  }
}

// ---------- auth ----------
const b64url = (b) => Buffer.from(b).toString('base64url');
const sign = (d) => b64url(crypto.createHmac('sha256', SECRET).update(d).digest());
// scope ว่าง = แอดมิน · scope 'bib' = หน้า /bib (ดู/โหลดรูป) — แอดมินต้องปฏิเสธ token ที่มี scope เสมอ
function makeToken(scope, ev) {
  const body = { exp: Date.now() + 7 * 864e5 };
  if (scope) body.scope = scope;
  if (ev && ev !== 'EMS') body.ev = ev;              // ev='VR' = เห็นได้เฉพาะงาน VR
  const p = b64url(JSON.stringify(body));
  return p + '.' + sign(p);
}
function verifyToken(t) {
  if (!t || !t.includes('.')) return null;
  const [p, s] = t.split('.'); const e = sign(p);
  if (s.length !== e.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(e))) return null;
  try { const o = JSON.parse(Buffer.from(p, 'base64url').toString()); return o.exp > Date.now() ? o : null; } catch { return null; }
}
function verifyPassword(pw, stored = PASS_HASH) {
  if (!stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const der = crypto.scryptSync(pw, Buffer.from(salt, 'hex'), 64), known = Buffer.from(hash, 'hex');
  return der.length === known.length && crypto.timingSafeEqual(der, known);
}
function cookies(req) { const c = {}; const h = req.headers.cookie;
  if (h) for (const p of h.split(';')) { const i = p.indexOf('='); if (i > 0) c[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); }
  return c; }
const authed = (req) => { const o = verifyToken(cookies(req).esid); return o && !o.scope ? o : null; };
// งานของ session แอดมิน: 'VR' = ล็อกอินจากหน้า /vr (เห็นเฉพาะ VR) · 'EMS' = แอดมินงานหลัก
const sessEv = (req) => { const o = authed(req); return o ? (o.ev === 'VR' ? 'VR' : 'EMS') : null; };
const VR_PASS_HASH = ENV.VR_PASS_HASH || '';
// หน้า /bib: รหัสผ่านแยก (BIB_PASS_HASH) · แอดมินที่ล็อกอินอยู่เข้าได้ด้วย
const BIB_PASS_HASH = ENV.BIB_PASS_HASH || '';
// แผ่นที่พิมพ์ออกมาแล้วไม่ผ่าน (รอยปะโดนหน้า ฯลฯ) -> แก้แล้วรวมไว้ให้โหลดไปพิมพ์ใหม่ที่ /reprint
for (const [c, d] of [['reprint', 'INTEGER NOT NULL DEFAULT 0'], ['reprint_at', 'TEXT'], ['reprint_note', 'TEXT']]) {
  if (!db.prepare("SELECT COUNT(*) n FROM pragma_table_info('runners') WHERE name=?").get(c).n) {
    db.exec(`ALTER TABLE runners ADD COLUMN ${c} ${d}`);
  }
}

const bibAuthed = (req) => { const o = verifyToken(cookies(req).ebib); return (o && o.scope === 'bib') || sessEv(req) === 'EMS'; };

// ---------- รูปเฉพาะภาพ (PNG) สำหรับหน้า /bib ----------
// สร้างจากรูปต้นฉบับ + วิธีวางรูปเดียวกับแผ่น (ขยาย 2 เท่า) · แคชไว้ที่ data/cells/<id>.png
// สร้างใหม่อัตโนมัติเมื่อแผ่นถูกประกอบใหม่ (ไฟล์แผ่นใหม่กว่าแคช)
const CELLS = path.join(DATA, 'cells');
const CHECKTHUMBS = path.join(DATA, 'checkthumbs');
fs.mkdirSync(CHECKTHUMBS, { recursive: true });
fs.mkdirSync(CELLS, { recursive: true });
const cellLocks = new Map();
async function cellPng(r) {
  const fp = path.join(CELLS, r.id + '.png');
  const sheet = path.join(SHEETS, r.id + '.jpg');
  const sm = fs.existsSync(sheet) ? fs.statSync(sheet).mtimeMs : 0;
  if (fs.existsSync(fp) && fs.statSync(fp).mtimeMs >= sm) return fp;
  if (cellLocks.has(r.id)) return cellLocks.get(r.id);
  const job = (async () => {
    const buf = await makeSheet(fs.readFileSync(path.join(PHOTOS, r.id + '.jpg')), r.serial,
      { layout: 'auto', race: r.race, fit: r.render_fit, colorKey: r.serial_color, cellOnly: true, cellScale: 2 });
    fs.writeFileSync(fp + '.tmp', buf);
    fs.renameSync(fp + '.tmp', fp);
    fs.rmSync(path.join(CELLS, r.id + '_t.jpg'), { force: true });
    return fp;
  })().finally(() => cellLocks.delete(r.id));
  cellLocks.set(r.id, job);
  return job;
}
async function cellThumb(r) {
  const png = await cellPng(r);
  const fp = path.join(CELLS, r.id + '_t.jpg');
  if (!fs.existsSync(fp) || fs.statSync(fp).mtimeMs < fs.statSync(png).mtimeMs) {
    await require('sharp')(png).resize({ width: 320 }).jpeg({ quality: 80 }).toFile(fp + '.tmp.jpg');
    fs.renameSync(fp + '.tmp.jpg', fp);
  }
  return fp;
}
// ชื่อไฟล์รูปหน้า /bib: เลขบิบ.png · กลุ่ม Influencer ใช้ "EMS ชื่อบนบิบ.png" (ตัดอักขระที่ใช้ในชื่อไฟล์ไม่ได้)
const cellFileName = (r) => (r.bib_name ? 'EMS ' + String(r.bib_name).replace(/[\/:*?"<>|]+/g, '_').trim() : r.serial) + '.png';
const dispo = (name) => `attachment; filename="${name.replace(/[^ -~]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`;
const GALLERIES = [
  { prefix: '/bib', where: "event='EMS' AND race NOT IN ('Influencer','Race pack')", zipName: 'EMS-photos', title: 'รูปนักวิ่ง' },
  { prefix: '/influ', where: "race = 'Influencer'", zipName: 'EMS-influencer', title: 'รูปอินฟลู' },
  { prefix: '/pack', where: "race = 'Race pack'", zipName: 'EMS-racepack', title: 'รูปกลุ่ม Race pack' },
];
const passedBySerial = (s) => (/^\d{1,6}$/.test(s)
  ? db.prepare(`SELECT id, serial, race, render_fit, serial_color, bib_name FROM runners WHERE serial=? AND photo_state='ok' AND sheet_state='ok' AND race <> 'Influencer'`).get(s)
  : null);

// ---------- ยืนยันตัวตนผู้สมัคร (เลขบัตร) ----------
const ID_SALT = ENV.ID_SALT || SECRET;
// เก็บเป็น HMAC ไม่เก็บเลขบัตรจริง — หลุดออกไปก็ย้อนกลับไม่ได้
const nidHash = (v) => crypto.createHmac('sha256', ID_SALT)
  .update(String(v || '').replace(/[^0-9A-Za-z]/g, '').toUpperCase()).digest('hex');

function runnerToken(id) {
  const p = b64url(JSON.stringify({ r: id, exp: Date.now() + 30 * 60000 }));
  return p + '.' + sign(p);
}
function readRunnerToken(t) {
  if (!t || !t.includes('.')) return null;
  const [p, sg] = String(t).split('.'); const e = sign(p);
  if (sg.length !== e.length || !crypto.timingSafeEqual(Buffer.from(sg), Buffer.from(e))) return null;
  try { const o = JSON.parse(Buffer.from(p, 'base64url').toString()); return o.exp > Date.now() ? o.r : null; } catch { return null; }
}

// จำกัดจำนวนครั้งที่ลองใส่เลขบัตร (กันไล่เดา)
const tries = new Map();
function tooMany(ip) {
  const now = Date.now(), e = tries.get(ip);
  if (!e || now - e.t > 10 * 60000) { tries.set(ip, { n: 1, t: now }); return false; }
  e.n++;
  return e.n > 10;
}
const clientIp = (req) => (req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';

// ---------- helpers ----------
function json(res, code, obj, extra) { res.writeHead(code, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, extra || {})); res.end(JSON.stringify(obj)); }
function rawBody(req, max = 60e6) {
  return new Promise((resolve, reject) => { const c = []; let n = 0;
    req.on('data', (b) => { n += b.length; if (n > max) { req.destroy(); reject(new Error('ไฟล์ใหญ่เกิน 60MB')); return; } c.push(b); });
    req.on('end', () => resolve(Buffer.concat(c))); req.on('error', reject); });
}
async function jsonBody(req) { try { return JSON.parse((await rawBody(req, 1e6)).toString('utf8') || '{}'); } catch { return {}; } }
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webp': 'image/webp' };
function serveFile(res, fp, extra) {
  if (!fs.existsSync(fp)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, Object.assign({ 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' }, extra || {}));
  fs.createReadStream(fp).pipe(res);
}
const nameKeyOf = (f, l) => (String(f || '').trim() + '|' + String(l || '').trim()).toLowerCase().replace(/\s+/g, ' ');
const clean = (s) => String(s == null ? '' : s).trim();
// ผ่านแล้ว แต่ยังไม่เคย export หรือแผ่นถูกประกอบใหม่หลัง export ครั้งล่าสุด (เปลี่ยนรูป)
const NEEDS_EXPORT = `verdict='pass' AND sheet_state='ok' AND (last_export_at IS NULL OR last_export_at < sheet_at
  OR (reprint>0 AND last_export_at < reprint_at))`;   // reprint = ต้องพิมพ์ใหม่นับจากวันที่ถูกเพิ่มเข้ารายการ

// เลขรันตามระยะ
function seriesOf(race, ticket) {
  const s = (race + ' ' + ticket).toLowerCase();
  if (s.includes('2.5') || s.includes('2 k') || /\b2k\b/.test(s)) return 20001;
  if (s.includes('5 k') || /\b5k\b/.test(s)) return 50001;
  return 10001;   // 10K และ 10K (Team)
}

// ---------- import ----------
const COL = {
  first_name: ['first_name', 'firstname', 'ชื่อ'],
  last_name: ['last_name', 'lastname', 'นามสกุล'],
  email: ['email', 'อีเมล'],
  phone: ['participant_telephone', 'phone', 'เบอร์โทร'],
  emergency_phone: ['emergency_contact_phone', 'emergency_telephone', 'participant_emergency_telephone',
    'emergency_phone', 'เบอร์ฉุกเฉิน', 'เบอร์ติดต่อฉุกเฉิน'],
  race: ['race', 'ระยะ'],
  ticket_type: ['ticket_type', 'ประเภท'],
  shirt: ['shirt', 'ไซซ์เสื้อ'],
  image_url: ['image_url', 'image', 'รูป'],
  bib: ['bib', 'bib_no', 'bibno', 'เลขบิบ', 'เลขวิ่ง'],
  national_id: ['nationalid', 'national_id', 'idcard', 'เลขบัตรประชาชน', 'บัตรประชาชน', 'passport'],
  image_errors: ['image_errors', 'image_error'],
};
function detect(header) {
  const norm = (s) => String(s || '').trim().toLowerCase().replace(/[\s_\-.]/g, '');
  const cols = header.map(norm), idx = {};
  for (const [k, aliases] of Object.entries(COL)) {
    for (const a of aliases) { const i = cols.indexOf(norm(a)); if (i >= 0) { idx[k] = i; break; } }
  }
  return idx;
}

function importRows(rows) {
  const out = { inserted: 0, updated: 0, skipped: 0, flagged: 0 };
  if (!rows || rows.length < 2) { out.reason = 'ไม่มีแถวข้อมูล'; return out; }
  let hi = -1, idx = null;
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const c = detect(rows[i]);
    if (c.image_url != null && c.first_name != null) { hi = i; idx = c; break; }
  }
  if (hi < 0) { out.reason = 'ไม่พบคอลัมน์ image_url / first_name'; return out; }
  const g = (r, k) => (idx[k] != null ? clean(r[idx[k]]) : '');
  const header = rows[hi].map((h) => clean(h).toLowerCase());

  // เลขรันถัดไปของแต่ละซีรีส์
  const nextOf = {};
  // เพดานของแต่ละซีรีส์ = ก่อนซีรีส์ถัดไป (10K 10001–20000 · 2.5K 20001–50000 · 5K 50001–99999)
  const TOP = { 10001: 20000, 20001: 50000, 50001: 99999 };
  for (const base of [10001, 20001, 50001]) {
    const row = db.prepare(`SELECT MAX(CAST(serial AS INTEGER)) m FROM runners WHERE CAST(serial AS INTEGER) BETWEEN ? AND ?`).get(base, TOP[base]);
    nextOf[base] = row && row.m ? row.m + 1 : base;
  }

  const ins = db.prepare(`INSERT INTO runners
    (row_no,first_name,last_name,name_key,email,phone,emergency_phone,race,ticket_type,shirt,image_url,image_errors,serial,flagged,nid_hash)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);

  for (let i = hi + 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r || !r.some((c) => clean(c) !== '')) continue;
    const cells = r.map((c) => clean(c).toLowerCase());
    if (cells.filter((c) => c && header.includes(c)).length >= 2) continue;   // แถวหัวตารางซ้ำ

    const fn = g(r, 'first_name'), ln = g(r, 'last_name'), url = g(r, 'image_url');
    if (!fn && !ln) { out.skipped++; continue; }
    const nkey = nameKeyOf(fn, ln);
    // ถ้าไฟล์มี BIB ให้ยึด BIB เป็นตัวชี้ตัวคน (คนเดียวสมัคร 2 ใบ = 2 BIB = 2 แผ่น)
    // ไม่มี BIB ค่อยใช้ ชื่อ+ลิงก์รูป กันนำเข้าซ้ำ
    const bibKey = (idx.bib != null ? clean(r[idx.bib]) : '').replace(/[^0-9]/g, '');
    const exist = bibKey
      ? db.prepare('SELECT id, nid_hash FROM runners WHERE serial=?').get(bibKey)
      : db.prepare('SELECT id, nid_hash FROM runners WHERE name_key=? AND image_url=?').get(nkey, url);
    if (exist) {
      // คนเดิม: เติมเฉพาะเลขบัตรที่ยังว่าง (ไม่แตะเลขแสตมป์/รูป/สถานะ)
      const nid0 = g(r, 'national_id');
      if (nid0 && !exist.nid_hash) {
        db.prepare('UPDATE runners SET nid_hash=? WHERE id=?').run(nidHash(nid0), exist.id);
        out.filledNid = (out.filledNid || 0) + 1;
      }
      out.updated++; continue;
    }

    const race = g(r, 'race'), ticket = g(r, 'ticket_type');
    const base = seriesOf(race, ticket);
    // ถ้าไฟล์มีคอลัมน์ BIB ให้ยึดเลขนั้น (เลขบนแสตมป์ต้องตรงกับ BIB จริง) ไม่งั้นค่อยรันเลขเอง
    const bib = g(r, 'bib').replace(/[^0-9]/g, '');
    let serial;
    if (bib && !db.prepare('SELECT 1 FROM runners WHERE serial=?').get(bib)) serial = bib;
    else {
      while (db.prepare('SELECT 1 FROM runners WHERE serial=?').get(String(nextOf[base]))) nextOf[base]++;
      serial = String(nextOf[base]++);
      if (bib) out.bibTaken = (out.bibTaken || 0) + 1;
    }
    const errs = g(r, 'image_errors');
    const nid = g(r, 'national_id');
    ins.run(i, fn, ln, nkey, g(r, 'email'), g(r, 'phone'), g(r, 'emergency_phone'), race, ticket, g(r, 'shirt'),
      url, errs, serial, errs ? 1 : 0, nid ? nidHash(nid) : null);
    out.inserted++;
    if (errs) out.flagged++;
  }
  return out;
}

// ---------- งานเบื้องหลัง: โหลดรูป + ประกอบแสตมป์ ----------
const JOB = { running: null, total: 0, done: 0, failed: 0, started: 0, log: [] };
const jlog = (m) => { JOB.log.unshift(`${new Date().toLocaleTimeString('th-TH')} ${m}`); JOB.log = JOB.log.slice(0, 40); };

async function fetchPhoto(r) {
  const dest = path.join(PHOTOS, r.id + '.jpg');
  if (fs.existsSync(dest) && fs.statSync(dest).size > 1000) return true;
  const res = await fetch(r.image_url, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1000) throw new Error('ไฟล์เล็กผิดปกติ');
  fs.writeFileSync(dest, buf);
  return true;
}

/** อ่านขนาด/แนวรูป (คิด EXIF rotation ด้วย) แล้วบันทึกลง DB */
async function scanPhoto(id) {
  const fp = path.join(PHOTOS, id + '.jpg');
  if (!fs.existsSync(fp)) throw new Error('ยังไม่มีไฟล์รูป');
  const sharp = require('sharp');
  const m = await sharp(fp).metadata();
  let w = m.width, h = m.height;
  if (m.orientation && m.orientation >= 5) { const t = w; w = h; h = t; }   // EXIF 5-8 สลับด้าน
  const ratio = w / h;
  const orient = ratio > 1.05 ? 'landscape' : ratio < 0.95 ? 'portrait' : 'square';
  db.prepare('UPDATE runners SET photo_w=?, photo_h=?, orient=? WHERE id=?').run(w, h, orient, id);
  return orient;
}

async function runJob(kind, rows, worker, concurrency) {
  if (JOB.running) throw new Error('มีงานกำลังทำอยู่: ' + JOB.running);
  JOB.running = kind; JOB.total = rows.length; JOB.done = 0; JOB.failed = 0; JOB.started = Date.now(); JOB.log = [];
  jlog(`เริ่ม ${kind} ${rows.length} รายการ`);
  let i = 0;
  const next = async () => {
    while (i < rows.length) {
      const r = rows[i++];
      try { await worker(r); } catch (e) { JOB.failed++; jlog(`❌ ${r.serial || r.id}: ${e.message}`); }
      JOB.done++;
    }
  };
  await Promise.all(Array.from({ length: concurrency }, next));
  jlog(`เสร็จ ${kind} — สำเร็จ ${JOB.done - JOB.failed} / ล้มเหลว ${JOB.failed}`);
  JOB.running = null;
}

function startFetch() {
  const rows = db.prepare(`SELECT * FROM runners WHERE photo_state <> 'ok' AND image_url <> ''`).all();
  runJob('ดาวน์โหลดรูป', rows, async (r) => {
    try {
      await fetchPhoto(r);
      db.prepare(`UPDATE runners SET photo_state='ok', photo_err=NULL WHERE id=?`).run(r.id);
      await scanPhoto(r.id).catch(() => {});
    } catch (e) {
      db.prepare(`UPDATE runners SET photo_state='error', photo_err=? WHERE id=?`).run(e.message, r.id);
      throw e;
    }
  }, 6).catch((e) => jlog('งานล้ม: ' + e.message));
  return rows.length;
}

function startScan(force) {
  const q = force ? `SELECT id, serial FROM runners WHERE photo_state='ok'`
                  : `SELECT id, serial FROM runners WHERE photo_state='ok' AND orient IS NULL`;
  const rows = db.prepare(q).all();
  runJob('ตรวจแนวรูป', rows, async (r) => { await scanPhoto(r.id); }, 8)
    .catch((e) => jlog('งานล้ม: ' + e.message));
  return rows.length;
}

function startRender(force) {
  const q = force ? `SELECT * FROM runners WHERE photo_state='ok'`
                  : `SELECT * FROM runners WHERE photo_state='ok' AND sheet_state <> 'ok'`;
  const rows = db.prepare(q).all();
  runJob('ประกอบแสตมป์', rows, async (r) => {
    const src = path.join(PHOTOS, r.id + '.jpg');
    if (!fs.existsSync(src)) throw new Error('ยังไม่มีไฟล์รูป');
    try {
      const buf = await makeSheet(fs.readFileSync(src), r.serial, { layout: 'auto', race: r.race, fit: r.render_fit, colorKey: r.serial_color, width: PRINT_WIDTH, quality: PRINT_QUALITY });
      fs.writeFileSync(path.join(SHEETS, r.id + '.jpg'), buf);
      db.prepare(`UPDATE runners SET sheet_state='ok', sheet_err=NULL, sheet_at=? WHERE id=?`).run(new Date().toISOString(), r.id);
    } catch (e) {
      db.prepare(`UPDATE runners SET sheet_state='error', sheet_err=? WHERE id=?`).run(e.message, r.id);
      throw e;
    }
  }, 2).catch((e) => jlog('งานล้ม: ' + e.message));
  return rows.length;
}

// ---------- export PDF สำหรับพิมพ์ ----------
// ลำดับระยะในหน้าจอ/ไฟล์ export — ระยะอื่นที่ไม่อยู่ในรายการต่อท้ายตามตัวอักษร
// Influencer = กลุ่มแยก (ชื่อบนบิบแทนเลขรัน) อยู่บนสุด · สีเลขยังตามระยะจริงผ่าน serial_color
// ---- แยกงาน (event) : 'EMS' = งานหลัก (ค่าเดิมทุกแถว) · 'VR' = Virtual Run (26 ก.ย. 2026) ----
if (!db.prepare("SELECT COUNT(*) n FROM pragma_table_info('runners') WHERE name='event'").get().n) {
  db.exec("ALTER TABLE runners ADD COLUMN event TEXT NOT NULL DEFAULT 'EMS'");
}
// ---- กลุ่มในหน้าแอดมิน (1 ต.ค. 2026): ชุดเดิม / Reprint / VR — ยอด รายการ และไฟล์ดาวน์โหลดแยกกันทุกอย่าง ----
// EMS = ชุดเดิม (ไม่รวมแผ่นในรายการ reprint) · RP = reprint ของงานหลัก · VR = Virtual Run 40K
// [คีย์, ชื่อแท็บ, เงื่อนไข SQL, ขึ้นต้นชื่อไฟล์ PDF/ZIP] — ลำดับนี้ = ลำดับแท็บในหน้าแอดมิน
// reprint รอบใหม่ = เพิ่มแถว RPn ที่นี่ + REPRINT_ROUND (หน้าเว็บอ่านชื่อแท็บจากเซิร์ฟเวอร์เอง)
const GROUPS_DEF = [
  ['EMS', 'ชุดเดิม', "event='EMS' AND reprint=0", 'EMS'],
  ['RP', 'Reprint', "event='EMS' AND reprint=1", 'EMS-REPRINT'],
  ['RP2', 'Reprint 2', "event='EMS' AND reprint=2", 'EMS-REPRINT2'],
  ['VR', 'VR 40K', "event='VR'", 'EMS-VR'],
];
const GROUP_SQL = Object.fromEntries(GROUPS_DEF.map((d) => [d[0], d[2]]));
const GROUP_FILE = Object.fromEntries(GROUPS_DEF.map((d) => [d[0], d[3]]));
const GROUP_LABEL = Object.fromEntries(GROUPS_DEF.map((d) => [d[0], d[1]]));
const REPRINT_ROUND = { RP: 1, RP2: 2 };   // แท็บไหน "เพิ่มเลขบิบ" แล้วเข้ารอบไหน
const grpKey = (g) => { const k = String(g || '').toUpperCase(); return GROUP_SQL[k] ? k : 'EMS'; };

const RACE_ORDER = ['Influencer', 'Race pack', '10K', '10K (Team)', '5K', '2.5K'];
const raceRank = (r) => { const i = RACE_ORDER.indexOf(r); return i < 0 ? RACE_ORDER.length : i; };
const raceSort = (a, b) => raceRank(a) - raceRank(b) || String(a).localeCompare(String(b));
/** ชื่อระยะสำหรับชื่อไฟล์: '10K (Team)' -> '10K-Team' */
const raceSlug = (r) => String(r || 'NA').replace(/\s*\(\s*/g, '-').replace(/\s*\)\s*/g, '').replace(/[^0-9A-Za-z.\-]+/g, '');

function exportRows(scope, race, ev) {
  const cond = scope === 'all' ? `verdict='pass' AND sheet_state='ok'` : NEEDS_EXPORT;
  const args = [];
  let extra = '';
  if (race) { extra = ' AND race = ?'; args.push(race); }
  extra += ' AND ' + GROUP_SQL[grpKey(ev)];
  return db.prepare(`SELECT id, serial, race, export_count FROM runners WHERE ${cond}${extra} ORDER BY CAST(serial AS INTEGER)`).all(...args);
}

/** แบ่งแผ่นที่จะ export เป็นไฟล์ละ PER_FILE แผ่น — แยกระยะก่อน (ไฟล์ไม่ปนระยะ) แล้วเรียงตาม BIB · เลขไฟล์นับใหม่ทุกระยะ */
function exportPlan(scope, race, ev) {
  const rows = exportRows(scope, race, ev);
  const byRace = new Map();
  for (const r of rows) {
    const k = r.race || '';
    if (!byRace.has(k)) byRace.set(k, []);
    byRace.get(k).push(r);
  }
  const files = [], races = [];
  for (const k of [...byRace.keys()].sort(raceSort)) {
    const list = byRace.get(k), mine = [];
    for (let i = 0; i < list.length; i += PER_FILE) {
      const part = list.slice(i, i + PER_FILE);
      let bytes = 0;
      for (const r of part) { try { bytes += fs.statSync(path.join(SHEETS, r.id + '.jpg')).size; } catch {} }
      mine.push({ race: k, slug: raceSlug(k), no: mine.length + 1, ids: part.map((r) => r.id),
        from: part[0].serial, to: part[part.length - 1].serial, n: part.length, bytes,
        exported: part.filter((r) => r.export_count > 0).length,
        minExp: Math.min(...part.map((r) => r.export_count)), maxExp: Math.max(...part.map((r) => r.export_count)) });
    }
    for (const f of mine) f.of = mine.length;
    races.push({ race: k, slug: raceSlug(k), sheets: list.length, files: mine.length });
    files.push(...mine);
  }
  return { scope, race: race || '', sheets: rows.length, perFile: PER_FILE, files, races };
}
const exportName = (f, total, pre = 'EMS') =>
  `${pre}-${f.slug}-${String(f.no).padStart(String(total).length, '0')}of${total}-${f.from}-${f.to}.pdf`;

function markExported(ids) {
  const now = new Date().toISOString();
  const up = db.prepare('UPDATE runners SET export_count = export_count + 1, last_export_at = ? WHERE id = ?');
  db.exec('BEGIN');
  try { for (const id of ids) up.run(now, id); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// ประวัติ export แยกกลุ่ม (1 ต.ค. 2026) — ของเก่า: เลข 00xxx / หมายเหตุ VR = VR นอกนั้นชุดเดิม
if (!db.prepare("SELECT COUNT(*) n FROM pragma_table_info('export_log') WHERE name='grp'").get().n) {
  db.exec("ALTER TABLE export_log ADD COLUMN grp TEXT");
  db.exec("UPDATE export_log SET grp = CASE WHEN serial_from LIKE '00%' OR note LIKE 'VR%' THEN 'VR' ELSE 'EMS' END");
}
function logExport(kind, scope, sheets, files, from, to, note, grp) {
  db.prepare('INSERT INTO export_log (at, kind, scope, sheets, files, serial_from, serial_to, note, grp) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(new Date().toISOString(), kind, scope || null, sheets, files, from || null, to || null, note || null, grpKey(grp));
}

/** PDF หน้าละแผ่น เต็มหน้า A5 (margin 0 — แผ่นออกแบบมาเป็น A5 พอดีอยู่แล้ว) */
function sheetsPdf(ids) {
  const rows = ids.map((id) => db.prepare('SELECT id, serial, verdict, sheet_state FROM runners WHERE id=?').get(id)).filter(Boolean);
  if (rows.length !== ids.length) throw new Error('ไม่พบบางรายการ กรุณาเปิดหน้าต่าง export ใหม่');
  const bad = rows.filter((r) => r.verdict !== 'pass' || r.sheet_state !== 'ok');
  if (bad.length) throw new Error('export ได้เฉพาะแผ่นที่ผ่านแล้ว: ' + bad.map((r) => r.serial).join(', '));
  rows.sort((a, b) => Number(a.serial) - Number(b.serial));
  const pdf = buildPDF(rows.map((r) => ({ jpeg: fs.readFileSync(path.join(SHEETS, r.id + '.jpg')) })),
    { paper: ENV.PAPER || 'A5', margin: 0 });
  return { pdf, rows };
}
const pdfHead = (name, len) => ({ 'Content-Type': 'application/pdf', 'Content-Length': len,
  'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });

// ---------- รูปแก้จาก Google Drive ----------
// โฟลเดอร์ต้องแชร์แบบ "ทุกคนที่มีลิงก์" · ชื่อไฟล์ = เลข BIB · อ่านรายการจากหน้า embeddedfolderview (ไม่ต้องใช้ API key)
const unent = (t) => String(t).replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
async function driveList(folderId) {
  const r = await fetch('https://drive.google.com/embeddedfolderview?id=' + encodeURIComponent(folderId),
    { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error('เปิดโฟลเดอร์ Drive ไม่ได้ (HTTP ' + r.status + ') — ต้องแชร์แบบทุกคนที่มีลิงก์');
  const html = await r.text();
  if (!html.includes('flip-entries')) throw new Error('อ่านรายการไฟล์ใน Drive ไม่ได้ — โฟลเดอร์อาจไม่ได้แชร์สาธารณะ');
  const out = [], re = /id="entry-([^"]+)"[\s\S]*?href="([^"]+)"[\s\S]*?flip-entry-title">([\s\S]*?)<\/div>/g;
  let m;
  while ((m = re.exec(html))) out.push({ id: m[1], folder: m[2].includes('/folders/'), name: unent(m[3]).trim() });
  return out;
}

async function fixSync() {
  if (!DRIVE_FOLDER) throw new Error('ยังไม่ได้ตั้ง DRIVE_FOLDER_ID ใน .env');
  if (JOB.running) throw new Error('มีงานกำลังทำอยู่: ' + JOB.running);
  const entries = await driveList(DRIVE_FOLDER);
  const rep = { files: entries.length, queued: 0, done: 0, skipped: [] };
  const seen = new Set(), todo = [];
  for (const e of entries) {
    if (e.folder) { rep.skipped.push(`${e.name}: เป็นโฟลเดอร์ย่อย (ยังไม่รองรับ)`); continue; }
    const bib = (e.name.match(/\d{5}/) || [])[0];
    if (!bib) { rep.skipped.push(`${e.name}: ชื่อไฟล์ไม่มีเลข BIB`); continue; }
    if (seen.has(bib)) { rep.skipped.push(`${e.name}: BIB ${bib} ซ้ำในโฟลเดอร์ ใช้ไฟล์แรก`); continue; }
    seen.add(bib);
    const r = db.prepare('SELECT * FROM runners WHERE serial=?').get(bib);
    if (!r) { rep.skipped.push(`${e.name}: ไม่มี BIB นี้ในระบบ`); continue; }
    // ไฟล์เดิมที่ดึงมาแล้ว (รอตรวจ / ใช้ไปแล้ว / ตีกลับ) ไม่ต้องโหลดซ้ำ — อัปไฟล์ใหม่ใน Drive จะได้ id ใหม่
    if (r.fix_file_id === e.id && ['ready', 'applied', 'rejected'].includes(r.fix_state)) { rep.done++; continue; }
    if (r.verdict !== 'fail') { rep.skipped.push(`${bib}: ${r.verdict === 'pass' ? 'ผ่านไปแล้ว' : 'ยังไม่ได้ตรวจ'} — ไม่ได้ใช้รูปนี้`); continue; }
    todo.push({ ...r, drive: e });
  }
  rep.queued = todo.length;
  runJob('ดึงรูปใหม่จาก Drive', todo, async (r) => {
    const e = r.drive, now = new Date().toISOString();
    try {
      const res = await fetch(`https://drive.usercontent.google.com/download?id=${encodeURIComponent(e.id)}&export=download`,
        { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(60000) });
      if (!res.ok) throw new Error('โหลดจาก Drive ไม่ได้ HTTP ' + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      const sharp = require('sharp');
      let meta;
      try { meta = await sharp(buf).metadata(); } catch { throw new Error('อ่านไฟล์รูปไม่ได้ (ถ้าเป็น HEIC ต้องแปลงเป็น JPG ก่อน)'); }
      if (!meta.width || meta.width < 300 || meta.height < 300) throw new Error('รูปเล็กเกินไป');
      const norm = await sharp(buf).rotate().jpeg({ quality: 92 }).toBuffer();
      fs.writeFileSync(path.join(FIX, r.id + '.jpg'), norm);
      fs.writeFileSync(path.join(FIXSHEETS, r.id + '.jpg'),
        await makeSheet(norm, r.serial, { layout: 'auto', race: r.race, colorKey: r.serial_color, width: PRINT_WIDTH, quality: PRINT_QUALITY }));
      fs.rmSync(path.join(FIXSHEETS, r.id + '_t.jpg'), { force: true });
      db.prepare(`UPDATE runners SET fix_file_id=?, fix_name=?, fix_state='ready', fix_err=NULL, fix_at=?, render_fit=NULL, fix_fit=NULL WHERE id=?`)
        .run(e.id, e.name, now, r.id);
    } catch (err) {
      db.prepare(`UPDATE runners SET fix_file_id=?, fix_name=?, fix_state='error', fix_err=?, fix_at=? WHERE id=?`)
        .run(e.id, e.name, err.message, now, r.id);
      throw err;
    }
  }, 3).catch((e) => jlog('งานล้ม: ' + e.message));
  for (const t of rep.skipped.slice(0, 10)) jlog('ข้าม ' + t);
  return rep;
}

// ---------- สถิติ ----------
function counts(ev) {
  const g = grpKey(ev), T = `(SELECT * FROM runners WHERE ${GROUP_SQL[g]})`;
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const c = {
    total: one(`SELECT COUNT(*) n FROM ${T}`).n,
    photoOk: one(`SELECT COUNT(*) n FROM ${T} WHERE photo_state='ok'`).n,
    photoErr: one(`SELECT COUNT(*) n FROM ${T} WHERE photo_state='error'`).n,
    sheetOk: one(`SELECT COUNT(*) n FROM ${T} WHERE sheet_state='ok'`).n,
    sheetErr: one(`SELECT COUNT(*) n FROM ${T} WHERE sheet_state='error'`).n,
    flagged: one(`SELECT COUNT(*) n FROM ${T} WHERE flagged=1`).n,
    unreviewed: one(`SELECT COUNT(*) n FROM ${T} WHERE flagged=1 AND reviewed=0`).n,
    reviewed: one(`SELECT COUNT(*) n FROM ${T} WHERE reviewed=1`).n,
    notReviewed: one(`SELECT COUNT(*) n FROM ${T} WHERE reviewed=0`).n,
    passed: one(`SELECT COUNT(*) n FROM ${T} WHERE verdict='pass'`).n,
    failed: one(`SELECT COUNT(*) n FROM ${T} WHERE verdict='fail'`).n,
    pending: one(`SELECT COUNT(*) n FROM ${T} WHERE verdict IS NULL`).n,
    portrait: one(`SELECT COUNT(*) n FROM ${T} WHERE orient='portrait'`).n,
    landscape: one(`SELECT COUNT(*) n FROM ${T} WHERE orient='landscape'`).n,
    square: one(`SELECT COUNT(*) n FROM ${T} WHERE orient='square'`).n,
    unscanned: one(`SELECT COUNT(*) n FROM ${T} WHERE photo_state='ok' AND orient IS NULL`).n,
    replaced: one(`SELECT COUNT(*) n FROM ${T} WHERE photo_replaced=1`).n,
    noNid: one(`SELECT COUNT(*) n FROM ${T} WHERE nid_hash IS NULL`).n,
    fixReady: one(`SELECT COUNT(*) n FROM ${T} WHERE verdict='fail' AND fix_state='ready'`).n,
    fixError: one(`SELECT COUNT(*) n FROM ${T} WHERE verdict='fail' AND fix_state='error'`).n,
    toExport: one(`SELECT COUNT(*) n FROM ${T} WHERE ${NEEDS_EXPORT}`).n,
    exported: one(`SELECT COUNT(*) n FROM ${T} WHERE export_count > 0`).n,
    exportTimes: one(`SELECT COUNT(*) n FROM export_log WHERE grp = ?`, g).n,
  };
  c.byRace = db.prepare(`SELECT race, COUNT(*) total, SUM(sheet_state='ok') done, SUM(verdict='pass') passed FROM ${T} GROUP BY race`).all()
    .map((r) => ({ race: r.race || '—', total: r.total, done: r.done || 0, passed: r.passed || 0 }))
    .sort((a, b) => raceSort(a.race, b.race));
  c.byError = db.prepare(`SELECT image_errors k, COUNT(*) n FROM ${T} WHERE image_errors <> '' GROUP BY k ORDER BY n DESC LIMIT 8`).all();
  return c;
}
const pub = (r) => ({ id: r.id, serial: r.serial, first_name: r.first_name, last_name: r.last_name,
  race: r.race, ticket_type: r.ticket_type, sheet_state: r.sheet_state });

// ---------- หน้า /demo (16 ต.ค. 2026) — อัปโหลดรูป/จัดกรอบ/ตัวหนังสือ/ธีม → PDF · ตาราง demo_* ไม่แตะ runners ----------
const demo = demoRoutes({ db, authed, sessEv, json, jsonBody, rawBody, serveFile, buildPDF, makeSheet, ENV, DATA, PUBLIC, ROOT, dispo });

// ---------- http ----------
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const url = u.pathname, q = u.searchParams;
  const secure = (req.headers['x-forwarded-proto'] || '').includes('https');

  try {
    // ---- public ----
    if (url === '/' || url === '/index.html') return serveFile(res, path.join(PUBLIC, 'index.html'));
    if (url === '/config') return json(res, 200, { event: EVENT_NAME });

    // ---- หน้า /check: ไล่ตรวจแผ่นหน้าละ 100 กดแจ้ง "หัวขาด/คางหาย/พิมพ์เอง" (18 ก.ย. 2026) ----
    if (url === '/check' || url === '/check/') return serveFile(res, path.join(PUBLIC, 'check.html'), { 'Cache-Control': 'no-store' });
    if (url === '/check/api/login' && req.method === 'POST') {
      const b = await jsonBody(req), ip = clientIp(req);
      if (tooMany(ip)) { await sleep(1500); return json(res, 429, { error: 'ลองผิดหลายครั้งเกินไป กรุณารอสัก 10 นาที' }); }
      await sleep(300);
      if (!BIB_PASS_HASH) return json(res, 503, { error: 'ยังไม่ได้ตั้งรหัสผ่าน' });
      if (!verifyPassword(String(b.password || ''), BIB_PASS_HASH)) return json(res, 401, { error: 'รหัสผ่านไม่ถูกต้อง' });
      tries.delete(ip);
      return json(res, 200, { ok: true }, { 'Set-Cookie': `ebib=${makeToken('bib')}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${7 * 86400}${secure ? '; Secure' : ''}` });
    }
    if (url.startsWith('/check/api/')) {
      if (!bibAuthed(req)) return json(res, 401, { error: 'unauthorized' });
      const CHECK_BASE = `FROM runners r LEFT JOIN check_flags f ON f.serial = r.serial
        WHERE r.event='EMS' AND r.photo_state='ok' AND r.sheet_state='ok'`;
      const checkCounts = () => ({
        total: db.prepare(`SELECT COUNT(*) n ${CHECK_BASE}`).get().n,
        flag: db.prepare(`SELECT COUNT(*) n ${CHECK_BASE} AND f.kind IS NOT NULL AND f.kind <> '' AND f.kind <> 'ok'`).get().n,
        ok: db.prepare(`SELECT COUNT(*) n ${CHECK_BASE} AND f.kind = 'ok'`).get().n,
        races: db.prepare(`SELECT DISTINCT race FROM runners WHERE race IS NOT NULL AND event='EMS'`).all().map((x) => x.race).sort(raceSort),
        fixed: db.prepare('SELECT COUNT(*) n FROM fix_log').get().n,
        unseen: db.prepare('SELECT COUNT(*) n FROM fix_log WHERE seen = 0').get().n,
      });
      if (url === '/check/api/counts') return json(res, 200, checkCounts());
      if (url === '/check/api/list') {
        const per = Math.min(200, Math.max(20, parseInt(q.get('per') || '100', 10)));
        const page = Math.max(0, parseInt(q.get('page') || '0', 10));
        const race = clean(q.get('race')), f = clean(q.get('filter'));
        const w = [], a = [];
        if (race) { w.push('r.race = ?'); a.push(race); }
        if (f === 'todo') w.push("(f.kind IS NULL OR f.kind = '')");
        if (f === 'flag') w.push("(f.kind IS NOT NULL AND f.kind <> '' AND f.kind <> 'ok')");
        if (f === 'fixed') {
          // แท็บเทียบก่อน/หลัง — แผ่นที่แก้ไปแล้ว เรียงแผ่นที่ยังไม่ได้ดูขึ้นก่อน
          const rowsF = db.prepare(`SELECT r.serial, r.race, r.verdict, r.sheet_at, l.kind AS fixkind, l.at AS fixat, l.seen, f.kind, f.note
            FROM fix_log l JOIN runners r ON r.serial = l.serial LEFT JOIN check_flags f ON f.serial = r.serial
            ${race ? 'WHERE r.race = ?' : ''} ORDER BY l.seen, CAST(r.serial AS INTEGER) LIMIT ? OFFSET ?`)
            .all(...(race ? [race] : []), per, page * per);
          const matchedF = db.prepare(`SELECT COUNT(*) n FROM fix_log l JOIN runners r ON r.serial = l.serial
            ${race ? 'WHERE r.race = ?' : ''}`).get(...(race ? [race] : [])).n;
          return json(res, 200, { matched: matchedF, page, fixed: true, counts: checkCounts(),
            rows: rowsF.map((x) => ({ ...x, note: x.note || '', kind: x.kind || '' })) });
        }
        const cond = w.length ? ' AND ' + w.join(' AND ') : '';
        const matched = db.prepare(`SELECT COUNT(*) n ${CHECK_BASE}${cond}`).get(...a).n;
        const rows = db.prepare(`SELECT r.serial, r.race, r.verdict, r.sheet_at, f.kind, f.note ${CHECK_BASE}${cond}
          ORDER BY CAST(r.serial AS INTEGER) LIMIT ? OFFSET ?`).all(...a, per, page * per);
        return json(res, 200, { matched, page, rows: rows.map((x) => ({ ...x, note: x.note || '', kind: x.kind || '' })), counts: checkCounts() });
      }
      if (url === '/check/api/flag' && req.method === 'POST') {
        const b = await jsonBody(req), serial = clean(b.serial), kind = clean(b.kind), note = clean(b.note).slice(0, 300);
        if (!/^\d{1,6}$/.test(serial)) return json(res, 400, { error: 'BIB ไม่ถูกต้อง' });
        if (!['', 'head', 'chin', 'other', 'ok'].includes(kind)) return json(res, 400, { error: 'ชนิดไม่ถูกต้อง' });
        if (!kind) db.prepare('DELETE FROM check_flags WHERE serial=?').run(serial);
        else db.prepare(`INSERT INTO check_flags (serial, kind, note, at) VALUES (?,?,?,?)
          ON CONFLICT(serial) DO UPDATE SET kind=excluded.kind, note=excluded.note, at=excluded.at`)
          .run(serial, kind, note, new Date().toISOString());
        return json(res, 200, { saved: true, counts: checkCounts() });
      }
      if (url === '/check/api/seen' && req.method === 'POST') {
        const b = await jsonBody(req), serial = clean(b.serial);
        db.prepare('UPDATE fix_log SET seen=1 WHERE serial=?').run(serial);
        return json(res, 200, { saved: true, counts: checkCounts() });
      }
      const m = url.match(/^\/check\/api\/(thumb|sheet|before)\/(\d{1,6})(?:\.jpg)?$/);
      if (m) {
        const r = db.prepare(`SELECT id FROM runners WHERE serial=? AND sheet_state='ok'`).get(m[2]);
        if (!r) return json(res, 404, { error: 'ไม่พบ' });
        const isBefore = m[1] === 'before';                       // แผ่นก่อนแก้ (data/before/<id>.jpg)
        const src = isBefore ? path.join(DATA, 'before', r.id + '.jpg') : path.join(SHEETS, r.id + '.jpg');
        if (!fs.existsSync(src)) return json(res, 404, { error: 'ไม่มีไฟล์แผ่น' });
        if (m[1] === 'sheet') return serveFile(res, src, { 'Cache-Control': 'private, max-age=60' });
        // ภาพย่อ: เฉพาะบล็อกแสตมป์ (เหมือนที่ลูกค้าดูในหน้าแอดมิน)
        const dst = path.join(CHECKTHUMBS, r.id + (isBefore ? '_b' : '') + '.jpg');
        if (!fs.existsSync(dst) || fs.statSync(dst).mtimeMs < fs.statSync(src).mtimeMs) {
          const sharp = require('sharp');
          const k = (await sharp(src).metadata()).width / 1748;
          await sharp(src).extract({ left: Math.round(300 * k), top: Math.round(1600 * k), width: Math.round(1160 * k), height: Math.round(760 * k) })
            .resize(640).jpeg({ quality: 78 }).toFile(dst + '.tmp.jpg');
          fs.renameSync(dst + '.tmp.jpg', dst);
        }
        return serveFile(res, dst, { 'Cache-Control': 'private, max-age=300' });
      }
      return json(res, 404, { error: 'not found' });
    }

    if (url === '/demo' || url.startsWith('/demo/')) { const r = await demo(req, res, url, q, secure); if (r !== false) return; }
    // ---- กลุ่มปริ้นใหม่ (25 ก.ย. 2026) — ลูกค้าพิมพ์แล้วไม่ผ่าน แก้เสร็จแล้วโหลดจากที่นี่ไปพิมพ์ซ้ำ ----
    if (url === '/reprint' || url === '/reprint/') {
      const f = bibAuthed(req) ? 'reprint.html' : 'login.html';
      return serveFile(res, path.join(PUBLIC, f), { 'Cache-Control': 'no-store' });
    }
    if (url.startsWith('/reprint/api/')) {
      if (!bibAuthed(req)) return json(res, 401, { error: 'unauthorized' });
      const rpRows = () => db.prepare(`SELECT id, serial, first_name, last_name, race, ticket_type, reprint_at, reprint_note
        FROM runners WHERE reprint=1 AND sheet_state='ok' ORDER BY CAST(serial AS INTEGER)`).all();
      if (url === '/reprint/api/list') {
        return json(res, 200, { rows: rpRows().map((r) => ({ serial: r.serial, race: r.race === 'Race pack' ? r.ticket_type : r.race,
          name: ((r.first_name || '') + ' ' + (r.last_name || '')).trim(), at: r.reprint_at, note: r.reprint_note })) });
      }
      if (url === '/reprint/api/add' && req.method === 'POST') {
        const b = await jsonBody(req);
        const bibs = String(b.bibs || '').split(/[^0-9]+/).filter(Boolean);
        const now = new Date().toISOString();
        const up = db.prepare("UPDATE runners SET reprint=1, reprint_at=?, reprint_note=? WHERE serial=? AND sheet_state='ok'");
        const added = [], miss = [];
        for (const x of bibs) (up.run(now, String(b.note || '').slice(0, 200) || null, x).changes ? added : miss).push(x);
        return json(res, 200, { added, miss });
      }
      if (url === '/reprint/api/remove' && req.method === 'POST') {
        const b = await jsonBody(req);
        db.prepare('UPDATE runners SET reprint=0 WHERE serial=?').run(String(b.serial || ''));
        return json(res, 200, { ok: true });
      }
      const m = url.slice('/reprint/api/'.length).match(/^(thumb|sheet)\/(\d{1,6})(?:\.jpg)?$/);
      if (m) {
        const r = db.prepare("SELECT id, serial FROM runners WHERE serial=? AND reprint=1 AND sheet_state='ok'").get(m[2]);
        if (!r) return json(res, 404, { error: 'ไม่พบ' });
        const full = path.join(SHEETS, r.id + '.jpg');
        if (m[1] === 'sheet') return serveFile(res, full, { 'Cache-Control': 'no-store', 'Content-Disposition': dispo(r.serial + '.jpg') });
        const small = path.join(SHEETS, r.id + '_s.jpg');
        if (!fs.existsSync(small) || fs.statSync(small).mtimeMs < fs.statSync(full).mtimeMs) {
          fs.writeFileSync(small, await require('sharp')(full).resize(900).jpeg({ quality: 78 }).toBuffer());
        }
        return serveFile(res, small, { 'Cache-Control': 'no-store' });
      }
      if (url === '/reprint/api/pdf') {
        const rows = rpRows();
        if (!rows.length) return json(res, 404, { error: 'ยังไม่มีแผ่นในรายการ' });
        const pdf = buildPDF(rows.map((r) => ({ jpeg: fs.readFileSync(path.join(SHEETS, r.id + '.jpg')) })),
          { paper: ENV.PAPER || 'A5', margin: 0 });
        const day = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
        markExported(rows.map((r) => r.id));
        logExport('reprint', 'all', rows.length, 1, rows[0].serial, rows[rows.length - 1].serial, 'หน้า /reprint', 'RP');
        res.writeHead(200, pdfHead(`EMS-reprint-${rows.length}-${day}.pdf`, pdf.length));
        return res.end(pdf);
      }
      return json(res, 404, { error: 'not found' });
    }

    // ---- หน้าดู + ดาวน์โหลดรูปเฉพาะภาพ (PNG) · รหัสผ่านเดียวกัน (BIB_PASS_HASH) ----
    //   /bib   = นักวิ่งทั่วไป (ไม่รวมอินฟลู) ไฟล์ชื่อ เลขบิบ.png
    //   /influ = กลุ่ม Influencer 18 คน ไฟล์ชื่อ "EMS ชื่อบนบิบ.png" (ลูกค้าขอแยกลิงก์ 18 ก.ย. 2026)
    for (const G of GALLERIES) {
      if (url === G.prefix || url === G.prefix + '/') return serveFile(res, path.join(PUBLIC, 'bib.html'), { 'Cache-Control': 'no-store' });
      if (!url.startsWith(G.prefix + '/api/')) continue;
      const A = G.prefix + '/api/';
      if (url === A + 'login' && req.method === 'POST') {
        const b = await jsonBody(req);
        const ip = clientIp(req);
        if (tooMany(ip)) { await sleep(1500); return json(res, 429, { error: 'ลองผิดหลายครั้งเกินไป กรุณารอสัก 10 นาทีแล้วลองใหม่' }); }
        await sleep(300);
        if (!BIB_PASS_HASH) return json(res, 503, { error: 'ยังไม่ได้ตั้งรหัสผ่าน' });
        if (!verifyPassword(String(b.password || ''), BIB_PASS_HASH)) return json(res, 401, { error: 'รหัสผ่านไม่ถูกต้อง' });
        tries.delete(ip);
        return json(res, 200, { ok: true }, { 'Set-Cookie': `ebib=${makeToken('bib')}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${7 * 86400}${secure ? '; Secure' : ''}` });
      }
      if (url === A + 'logout' && req.method === 'POST') return json(res, 200, { ok: true }, { 'Set-Cookie': 'ebib=; HttpOnly; Path=/; Max-Age=0' });
      if (!bibAuthed(req)) return json(res, 401, { error: 'unauthorized' });
      if (url === A + 'list') {
        const rows = db.prepare(`SELECT serial, CASE WHEN race='Race pack' THEN ticket_type ELSE race END AS race, bib_name, verdict
          FROM runners WHERE photo_state='ok' AND sheet_state='ok' AND ${G.where}
          ORDER BY CAST(serial AS INTEGER)`).all();
        return json(res, 200, { total: rows.length, title: G.title, rows: rows.map((r) => [r.serial, r.race, cellFileName(r), r.verdict || '']) });
      }
      const m = url.slice(A.length).match(/^(thumb|png)\/(\d{1,6})(?:\.png|\.jpg)?$/);
      if (m) {
        const r = db.prepare(`SELECT id, serial, race, render_fit, serial_color, bib_name FROM runners
          WHERE serial=? AND photo_state='ok' AND sheet_state='ok' AND ${G.where}`).get(m[2]);
        if (!r) return json(res, 404, { error: 'ไม่พบ BIB นี้' });
        if (m[1] === 'thumb') return serveFile(res, await cellThumb(r), { 'Cache-Control': 'private, max-age=300' });
        return serveFile(res, await cellPng(r), { 'Cache-Control': 'no-store', 'Content-Disposition': dispo(cellFileName(r)) });
      }
      // ZIP เดียวทั้งหมด (store ไม่บีบซ้ำ) ส่งแบบ stream ทีละไฟล์
      if (url === A + 'zip') {
        const rows = db.prepare(`SELECT id, serial, race, render_fit, serial_color, bib_name FROM runners
          WHERE photo_state='ok' AND sheet_state='ok' AND ${G.where} ORDER BY CAST(serial AS INTEGER)`).all();
        if (!rows.length) return json(res, 404, { error: 'ยังไม่มีแผ่น' });
        const th = new Date(Date.now() + 7 * 3600e3).toISOString();
        const stamp = th.slice(0, 10).replace(/-/g, '') + '-' + th.slice(11, 16).replace(':', '');
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Cache-Control': 'no-store',
          'Content-Disposition': `attachment; filename="${G.zipName}-${rows.length}-${stamp}.zip"` });
        const zip = new ZipWriter(res);
        try {
          for (const r of rows) {
            if (res.destroyed) break;
            await zip.add(cellFileName(r), fs.readFileSync(await cellPng(r)));
          }
          if (!res.destroyed) await zip.end();
        } catch (e) { console.error(G.prefix + ' zip:', e); res.destroy(); }
        return;
      }
      return json(res, 404, { error: 'not found' });
    }
    // ---- ยืนยันด้วยเลขบัตรประชาชน / พาสปอร์ต ----
    if (url === '/api/verify' && req.method === 'POST') {
      const b = await jsonBody(req);
      const ip = clientIp(req);
      if (tooMany(ip)) { await sleep(1500); return json(res, 429, { code: 'rate_limited', error: 'ลองผิดหลายครั้งเกินไป กรุณารอสัก 10 นาทีแล้วลองใหม่' }); }
      await sleep(400);
      const raw = clean(b.nationalId);
      if (raw.replace(/[^0-9A-Za-z]/g, '').length < 6) return json(res, 400, { code: 'id_short', error: 'กรุณากรอกเลขบัตรประชาชน 13 หลัก (ชาวต่างชาติใช้เลขพาสปอร์ต)' });
      let rows = db.prepare('SELECT * FROM runners WHERE nid_hash = ?').all(nidHash(raw));
      if (!rows.length) return json(res, 404, { code: 'not_found', error: 'ไม่พบข้อมูลผู้สมัครจากเลขนี้ กรุณาตรวจสอบอีกครั้ง' });
      if (rows.length > 1) {
        const ln = clean(b.lastName).toLowerCase();
        if (!ln) return json(res, 200, { needLastName: true });
        rows = rows.filter((r) => String(r.last_name || '').toLowerCase().includes(ln));
        if (!rows.length) return json(res, 404, { code: 'lastname_bad', error: 'นามสกุลไม่ตรงกับข้อมูลผู้สมัคร' });
      }
      const r = rows[0];
      tries.delete(ip);
      return json(res, 200, { token: runnerToken(r.id), runner: {
        id: r.id, serial: r.serial, first_name: r.first_name, last_name: r.last_name,
        race: r.race, ticket_type: r.ticket_type, sheet_state: r.sheet_state,
        orient: r.orient, image_errors: r.image_errors,
        replaced: !!r.photo_replaced, canReplace: !r.photo_replaced,
      } });
    }

    // ---- ตัวอย่างแสตมป์ (ต้องมี token) ----
    if (url === '/api/sheet') {
      const id = readRunnerToken(q.get('token'));
      if (!id) return json(res, 401, { code: 'expired', error: 'หมดเวลา กรุณายืนยันเลขบัตรใหม่' });
      const r = db.prepare('SELECT sheet_state FROM runners WHERE id=?').get(id);
      if (!r || r.sheet_state !== 'ok') { res.writeHead(404); return res.end('not ready'); }
      const small = path.join(SHEETS, id + '_s.jpg');
      if (!fs.existsSync(small)) {
        const sharp = require('sharp');
        fs.writeFileSync(small, await sharp(path.join(SHEETS, id + '.jpg')).resize(900).jpeg({ quality: 78 }).toBuffer());
      }
      return serveFile(res, small, { 'Cache-Control': 'no-store' });
    }

    // ---- อัปโหลดรูปใหม่ -> สร้างตัวอย่าง (ยังไม่บันทึก) ----
    if (url === '/api/upload-preview' && req.method === 'POST') {
      const id = readRunnerToken(q.get('token'));
      if (!id) return json(res, 401, { code: 'expired', error: 'หมดเวลา กรุณายืนยันเลขบัตรใหม่' });
      const r = db.prepare('SELECT * FROM runners WHERE id=?').get(id);
      if (!r) return json(res, 404, { code: 'not_found', error: 'ไม่พบข้อมูล' });
      if (r.photo_replaced) return json(res, 409, { code: 'used', error: 'เปลี่ยนรูปได้ครั้งเดียวเท่านั้น และคุณใช้สิทธิ์ไปแล้ว' });
      let buf; try { buf = await rawBody(req, 25e6); } catch (e) { return json(res, 413, { code: 'too_big', error: 'ไฟล์ใหญ่เกิน 25MB' }); }
      if (buf.length < 2000) return json(res, 400, { code: 'too_small', error: 'ไฟล์เล็กผิดปกติ' });
      const sharp = require('sharp');
      let meta;
      try { meta = await sharp(buf).metadata(); } catch { return json(res, 400, { code: 'bad_image', error: 'อ่านไฟล์รูปไม่ได้ — รองรับ JPG / PNG / WEBP (ถ้าเป็น HEIC จากไอโฟน ให้แปลงเป็น JPG ก่อน)' }); }
      if (!meta.width || meta.width < 300 || meta.height < 300) return json(res, 400, { code: 'img_small', error: 'รูปเล็กเกินไป ควรกว้างอย่างน้อย 300 พิกเซล' });
      // เก็บไฟล์ชั่วคราวไว้รอยืนยัน
      const norm = await sharp(buf).rotate().jpeg({ quality: 92 }).toBuffer();
      fs.writeFileSync(path.join(TMP, id + '.jpg'), norm);
      const prev = await makeSheet(norm, r.serial, { layout: 'auto', race: r.race, colorKey: r.serial_color, width: 900, quality: 80 });
      fs.writeFileSync(path.join(TMP, id + '_prev.jpg'), prev);
      let w = meta.width, h = meta.height;
      if (meta.orientation && meta.orientation >= 5) { const t = w; w = h; h = t; }
      return json(res, 200, { ok: true, w, h,
        orient: w / h > 1.05 ? 'landscape' : w / h < 0.95 ? 'portrait' : 'square' });
    }
    if (url === '/api/upload-preview-image') {
      const id = readRunnerToken(q.get('token'));
      if (!id) { res.writeHead(401); return res.end('unauthorized'); }
      return serveFile(res, path.join(TMP, id + '_prev.jpg'), { 'Cache-Control': 'no-store' });
    }

    // ---- ยืนยันบันทึกรูปใหม่ ----
    if (url === '/api/upload-commit' && req.method === 'POST') {
      const id = readRunnerToken(q.get('token'));
      if (!id) return json(res, 401, { code: 'expired', error: 'หมดเวลา กรุณายืนยันเลขบัตรใหม่' });
      const r = db.prepare('SELECT * FROM runners WHERE id=?').get(id);
      if (!r) return json(res, 404, { code: 'not_found', error: 'ไม่พบข้อมูล' });
      if (r.photo_replaced) return json(res, 409, { code: 'used', error: 'เปลี่ยนรูปได้ครั้งเดียวเท่านั้น' });
      const tmpPhoto = path.join(TMP, id + '.jpg');
      if (!fs.existsSync(tmpPhoto)) return json(res, 400, { code: 'no_upload', error: 'ยังไม่ได้อัปโหลดรูป' });
      fs.copyFileSync(tmpPhoto, path.join(PHOTOS, id + '.jpg'));
      // แผ่นเปลี่ยน = ต้องตรวจใหม่ก่อนพิมพ์ (แม้เคยผ่าน/เคย export ไปแล้ว)
      db.prepare(`UPDATE runners SET photo_replaced=1, replaced_at=datetime('now','localtime'),
        image_errors='', flagged=0, reviewed=0, verdict=NULL, reviewed_at=NULL, render_fit=NULL,
        note=COALESCE(note,'') || ' [ผู้สมัครเปลี่ยนรูปเอง]' WHERE id=?`).run(id);
      await scanPhoto(id).catch(() => {});
      try {
        const buf = await makeSheet(fs.readFileSync(path.join(PHOTOS, id + '.jpg')), r.serial,
          { layout: 'auto', race: r.race, colorKey: r.serial_color, width: PRINT_WIDTH, quality: PRINT_QUALITY });
        fs.writeFileSync(path.join(SHEETS, id + '.jpg'), buf);
        fs.rmSync(path.join(SHEETS, id + '_s.jpg'), { force: true });
        db.prepare(`UPDATE runners SET sheet_state='ok', sheet_err=NULL, sheet_at=? WHERE id=?`).run(new Date().toISOString(), id);
      } catch (e) {
        db.prepare(`UPDATE runners SET sheet_state='error', sheet_err=? WHERE id=?`).run(e.message, id);
        return json(res, 500, { code: 'render_fail', error: 'บันทึกรูปแล้วแต่สร้างแสตมป์ไม่สำเร็จ กรุณาแจ้งเจ้าหน้าที่' });
      }
      for (const f of [tmpPhoto, path.join(TMP, id + '_prev.jpg')]) fs.rmSync(f, { force: true });
      return json(res, 200, { ok: true });
    }
    // ---- auth ----
    if (url === '/admin/api/login' && req.method === 'POST') {
      const b = await jsonBody(req);
      await sleep(300);
      if (!PASS_HASH) return json(res, 503, { error: 'ยังไม่ได้ตั้งรหัสผ่าน' });
      const wantVR = String(b.event || '').toUpperCase() === 'VR';
      if (wantVR) {
        if (!VR_PASS_HASH) return json(res, 503, { error: 'ยังไม่ได้ตั้งรหัสผ่านของงาน VR' });
        if (!verifyPassword(String(b.password || ''), VR_PASS_HASH)) return json(res, 401, { error: 'รหัสผ่านไม่ถูกต้อง' });
      } else if (!verifyPassword(String(b.password || ''))) return json(res, 401, { error: 'รหัสผ่านไม่ถูกต้อง' });
      return json(res, 200, { ok: true, event: wantVR ? 'VR' : 'EMS' }, { 'Set-Cookie': `esid=${makeToken(null, wantVR ? 'VR' : 'EMS')}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${7 * 86400}${secure ? '; Secure' : ''}` });
    }
    if (url === '/admin/api/logout' && req.method === 'POST') return json(res, 200, { ok: true }, { 'Set-Cookie': 'esid=; HttpOnly; Path=/; Max-Age=0' });
    if (url === '/admin/api/me') { const e = sessEv(req); return e ? json(res, 200, { ok: true, event: e }) : json(res, 401, { error: 'unauthorized' }); }

    if (url === '/admin' || url === '/admin/') {
      if (sessEv(req) === 'VR') { res.writeHead(302, { Location: '/vr' }); return res.end(); }
      return serveFile(res, path.join(PUBLIC, 'admin.html'));
    }
    // งาน VR 40K ใช้หน้าแอดมินตัวเดียวกัน แต่หน้าเว็บจะส่ง event=VR ไปทุก API (ยอดแยกกัน)
    if (url === '/vr' || url === '/vr/') {
      // ล็อกอินเป็นแอดมินงานหลักอยู่ -> เห็นข้อมูล VR ไม่ได้ (คนละรหัส) เด้งกลับหน้าเดิมกันสับสน
      if (sessEv(req) === 'EMS') { res.writeHead(302, { Location: '/admin?g=VR' }); return res.end(); }
      return serveFile(res, path.join(PUBLIC, 'admin.html'));
    }

    if (url.startsWith('/admin/')) {
      const SEV = sessEv(req);
      if (!SEV) return json(res, 401, { error: 'unauthorized' });
      // รหัส VR = เห็นเฉพาะ VR (ไม่ฟัง query) · แอดมินหลัก = เลือกกลุ่มได้ทุกกลุ่มด้วย ?group= (1 ต.ค. 2026)
      // ประกาศในบล็อกนี้ (เดิมเขียนทับตัวแปรนอก) — คำขอที่ทำงานซ้อนกันจะไม่หยิบสิทธิ์ของอีก session ไปใช้
      const evOf = (qq) => (SEV === 'VR' ? 'VR' : grpKey(qq && (qq.get('group') || qq.get('event'))));

      // ยอดย่อของทุกกลุ่ม ไว้ขึ้นบนแท็บ — เฉพาะแอดมินหลัก
      if (url === '/admin/api/groups') {
        if (SEV === 'VR') return json(res, 200, { groups: null });
        const n = (w) => db.prepare(`SELECT COUNT(*) n FROM runners WHERE ${w}`).get().n;
        return json(res, 200, { groups: Object.fromEntries(Object.entries(GROUP_SQL).map(([k, w]) => [k, {
          label: GROUP_LABEL[k], total: n(w), toExport: n(`${w} AND ${NEEDS_EXPORT}`), fixReady: n(`${w} AND verdict='fail' AND fix_state='ready'`) }])) });
      }
      // จัดการรายการ Reprint จากแท็บ Reprint (แทนหน้า /reprint) — เฉพาะแอดมินหลัก · งานหลักเท่านั้น
      if (url === '/admin/api/reprint/add' && req.method === 'POST') {
        if (SEV === 'VR') return json(res, 403, { error: 'forbidden' });
        const b = await jsonBody(req);
        const bibs = [...new Set(String(b.bibs || '').split(/[^0-9]+/).filter(Boolean))];
        const now = new Date().toISOString(), note = String(b.note || '').slice(0, 200) || null;
        const round = REPRINT_ROUND[evOf(q)] || 1;   // เพิ่มจากแท็บไหน เข้ารอบนั้น
        const up = db.prepare("UPDATE runners SET reprint=?, reprint_at=?, reprint_note=? WHERE serial=? AND event='EMS' AND sheet_state='ok'");
        const added = [], miss = [];
        for (const x of bibs) (up.run(round, now, note, x).changes ? added : miss).push(x);
        return json(res, 200, { added, miss, round });
      }
      if (url === '/admin/api/reprint/remove' && req.method === 'POST') {
        if (SEV === 'VR') return json(res, 403, { error: 'forbidden' });
        const b = await jsonBody(req);
        const n = db.prepare("UPDATE runners SET reprint=0 WHERE serial=? AND event='EMS'").run(String(b.serial || '')).changes;
        return json(res, 200, { ok: !!n });
      }

      if (url === '/admin/api/stats') return json(res, 200, { counts: counts(evOf(q)), job: JOB });

      if (url === '/admin/api/list') {
        const s = clean(q.get('q')), f = clean(q.get('filter')), race = clean(q.get('race'));
        const ev = evOf(q);
        const page = Math.max(0, parseInt(q.get('page') || '0', 10));
        const LIMIT = 20;
        const where = [GROUP_SQL[grpKey(ev)]], args = [];
        if (s) { where.push(`(serial LIKE ? OR first_name LIKE ? OR last_name LIKE ? OR email LIKE ? OR bib_name LIKE ?)`);
          args.push(s + '%', '%' + s + '%', '%' + s + '%', '%' + s + '%', '%' + s + '%'); }
        if (race) { where.push('race = ?'); args.push(race); }
        if (f === 'flagged') where.push('flagged=1');
        if (f === 'unreviewed') where.push('verdict IS NULL');
        if (f === 'pass') where.push(`verdict='pass'`);
        if (f === 'fail') where.push(`verdict='fail'`);
        if (f === 'error') where.push(`(photo_state='error' OR sheet_state='error')`);
        if (f === 'ready') where.push(`sheet_state='ok'`);
        if (f === 'portrait') where.push(`orient='portrait'`);
        if (f === 'needphoto') where.push(`(orient='portrait' OR (image_errors IS NOT NULL AND image_errors <> ''))`);
        if (f === 'replaced') where.push('photo_replaced=1');
        if (f === 'fixready') where.push(`verdict='fail' AND fix_state='ready'`);
        if (f === 'toexport') where.push(NEEDS_EXPORT);
        if (f === 'exported') where.push('export_count > 0');
        const cond = where.length ? 'WHERE ' + where.join(' AND ') : '';
        const matched = db.prepare(`SELECT COUNT(*) n FROM runners ${cond}`).get(...args).n;
        const rows = db.prepare(`SELECT * FROM runners ${cond} ORDER BY CAST(serial AS INTEGER) LIMIT ? OFFSET ?`)
          .all(...args, LIMIT, page * LIMIT);
        return json(res, 200, {
          items: rows.map((r) => ({ ...pub(r), email: r.email, phone: r.phone,
            emergency_phone: r.emergency_phone, verdict: r.verdict, reviewed_at: r.reviewed_at, image_errors: r.image_errors,
            photo_state: r.photo_state, flagged: r.flagged, reviewed: r.reviewed, note: r.note,
            orient: r.orient, photo_w: r.photo_w, photo_h: r.photo_h,
            replaced: r.photo_replaced, replaced_at: r.replaced_at,
            sheet_at: r.sheet_at, export_count: r.export_count, last_export_at: r.last_export_at, bib_name: r.bib_name,
            needs_export: r.verdict === 'pass' && r.sheet_state === 'ok' && (!r.last_export_at || r.last_export_at < r.sheet_at
              || (r.reprint > 0 && r.last_export_at < r.reprint_at)),
            fix_state: r.fix_state, fix_name: r.fix_name, fix_err: r.fix_err, fix_at: r.fix_at,
            fix_kind: r.fix_file_id === 'recrop' ? 'recrop' : 'drive',
            contact_note: r.contact_note, contact_at: r.contact_at })),
          matched, page, pages: Math.max(1, Math.ceil(matched / LIMIT)), counts: counts(ev),
        });
      }

      if (url === '/admin/api/import' && req.method === 'POST') {
        let buf; try { buf = await rawBody(req); } catch (e) { return json(res, 413, { error: e.message }); }
        if (!buf.length) return json(res, 400, { error: 'ไม่มีข้อมูล' });
        if (!(buf[0] === 0x50 && buf[1] === 0x4b)) return json(res, 400, { error: 'ต้องเป็นไฟล์ .xlsx' });
        // ?sheet=ชื่อแท็บ (คั่นด้วย ,) — เว้นว่าง = ทุกแท็บ · ระบุแล้วแกะเฉพาะแท็บนั้น (บางแท็บในไฟล์ใหญ่หลายสิบ MB)
        const want = clean(q.get('sheet')).split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
        let sheetsIn;
        try { sheetsIn = parseXlsx(buf, want.length ? { only: want } : {}); }
        catch (e) { return json(res, 400, { error: 'อ่าน Excel ไม่ได้: ' + e.message }); }
        if (want.length) {
          const got = sheetsIn.map((s) => s.name.trim().toLowerCase());
          const miss = want.filter((w) => !got.includes(w));
          if (miss.length) return json(res, 400, { error: 'ไม่พบแท็บ: ' + miss.join(', ') + ' — ในไฟล์มี: ' + sheetsIn.allNames.join(' · ') });
        }
        const rep = [];
        let ins = 0, upd = 0, flg = 0;
        for (const sh of sheetsIn) {
          const r = importRows(sh.rows);
          ins += r.inserted; upd += r.updated; flg += r.flagged;
          rep.push({ sheet: sh.name, ...r });
        }
        if (!ins && !upd) return json(res, 400, { error: 'ไม่พบข้อมูลที่นำเข้าได้ — ' + rep.map((r) => `${r.sheet}: ${r.reason || '-'}`).join(' · ') });
        return json(res, 200, { ok: true, inserted: ins, updated: upd, flagged: flg, sheets: rep, counts: counts(evOf(q)) });
      }

      if (url === '/admin/api/job' && req.method === 'POST') {
        const b = await jsonBody(req);
        try {
          if (b.kind === 'fetch') return json(res, 200, { ok: true, queued: startFetch() });
          if (b.kind === 'render') return json(res, 200, { ok: true, queued: startRender(!!b.force) });
          if (b.kind === 'scan') return json(res, 200, { ok: true, queued: startScan(!!b.force) });
        } catch (e) { return json(res, 409, { error: e.message }); }
        return json(res, 400, { error: 'ไม่รู้จักงานนี้' });
      }

      if (url.startsWith('/admin/api/sheet/')) {
        const id = parseInt(url.split('/').pop(), 10);
        return serveFile(res, path.join(SHEETS, id + '.jpg'));
      }
      // ภาพย่อสำหรับหน้ารายการ — แผ่นเต็มไฟล์ละ ~1 MB ถ้าโหลด 50 แผ่นพร้อมกันจะอืดมาก
      if (url.startsWith('/admin/api/thumb/')) {
        const id = parseInt(url.split('/').pop(), 10);
        const src = path.join(SHEETS, id + '.jpg');
        if (!fs.existsSync(src)) { res.writeHead(404); return res.end('not found'); }
        const dst = path.join(THUMBS, id + '.jpg');
        if (!fs.existsSync(dst) || fs.statSync(dst).mtimeMs < fs.statSync(src).mtimeMs) {
          const sharp = require('sharp');
          await sharp(src).resize(520).jpeg({ quality: 78 }).toFile(dst);
        }
        return serveFile(res, dst);
      }
      if (url.startsWith('/admin/api/photo/')) {
        const id = parseInt(url.split('/').pop(), 10);
        return serveFile(res, path.join(PHOTOS, id + '.jpg'));
      }

      if (url === '/admin/api/review' && req.method === 'POST') {
        const b = await jsonBody(req);
        const v = b.verdict === 'pass' || b.verdict === 'fail' ? b.verdict : null;
        const note = clean(b.note);
        // "ไม่ผ่าน" ต้องบอกเหตุผลเสมอ — คนที่มาแก้ทีหลังจะได้รู้ว่าติดอะไร
        if (v === 'fail' && !note) return json(res, 400, { code: 'need_reason', error: 'กรุณาระบุเหตุผลที่ไม่ผ่าน' });
        // ผ่านแล้ว = ล็อก (อาจ export ไปพิมพ์แล้ว) แก้กลับไม่ได้
        const cur = db.prepare('SELECT verdict FROM runners WHERE id=?').get(b.id | 0);
        if (cur && cur.verdict === 'pass') return json(res, 409, { code: 'locked', error: 'แผ่นนี้ผ่านแล้ว แก้ผลไม่ได้' });
        db.prepare('UPDATE runners SET verdict=?, reviewed=?, reviewed_at=?, note=? WHERE id=?')
          .run(v, v ? 1 : 0, v ? new Date().toISOString() : null,
               v === 'fail' ? note : (v === 'pass' ? (note || null) : null), b.id | 0);
        return json(res, 200, { ok: true, counts: counts(evOf(q)) });
      }

      // ผ่านทั้งหน้า — ส่ง id มาเป็นชุด (ใช้กับปุ่ม "ผ่านทั้งหมดในหน้านี้")
      if (url === '/admin/api/review-bulk' && req.method === 'POST') {
        const b = await jsonBody(req);
        const ids = Array.isArray(b.ids) ? b.ids.map((x) => x | 0).filter(Boolean).slice(0, 100) : [];
        if (b.verdict !== 'pass') return json(res, 400, { error: 'ปุ่มนี้ใช้ได้เฉพาะผลผ่าน' });
        if (!ids.length) return json(res, 400, { error: 'ไม่มีรายการ' });
        const now = new Date().toISOString();
        // เฉพาะที่ยังไม่ตรวจ — ไม่ทับแผ่นที่กดไม่ผ่านไว้ (เหตุผลจะหาย)
        const up = db.prepare(`UPDATE runners SET verdict='pass', reviewed=1, reviewed_at=?, note=NULL WHERE id=? AND verdict IS NULL`);
        let n = 0;
        for (const id of ids) n += up.run(now, id).changes;
        return json(res, 200, { ok: true, updated: n, counts: counts(evOf(q)) });
      }

      // ---- บันทึกการติดต่อผู้สมัคร (ไม่ยุ่งกับผลตรวจ/เหตุผลไม่ผ่าน) ----
      if (url === '/admin/api/contact' && req.method === 'POST') {
        const b = await jsonBody(req), id = b.id | 0;
        const text = clean(b.text).slice(0, 2000);
        if (!db.prepare('SELECT 1 FROM runners WHERE id=?').get(id)) return json(res, 404, { error: 'ไม่พบข้อมูล' });
        const at = text ? new Date().toISOString() : null;
        db.prepare('UPDATE runners SET contact_note=?, contact_at=? WHERE id=?').run(text || null, at, id);
        return json(res, 200, { ok: true, contact_note: text || null, contact_at: at });
      }

      // ---- export PDF ----
      if (url === '/admin/api/export/plan') {
        const scope = q.get('scope') === 'new' ? 'new' : 'all';
        const history = db.prepare('SELECT * FROM export_log WHERE grp = ? ORDER BY id DESC LIMIT 12').all(evOf(q));
        return json(res, 200, { ...exportPlan(scope, clean(q.get('race')), evOf(q)), history, counts: counts(evOf(q)) });
      }
      if (url === '/admin/api/export/one') {
        const id = parseInt(q.get('id'), 10);
        let out; try { out = sheetsPdf([id]); } catch (e) { return json(res, 409, { error: e.message }); }
        const sr = out.rows[0].serial;
        markExported([id]); logExport('one', null, 1, 1, sr, sr, null, evOf(q));
        res.writeHead(200, pdfHead(`${GROUP_FILE[evOf(q)]}-${sr}.pdf`, out.pdf.length));
        return res.end(out.pdf);
      }
      if (url === '/admin/api/export/file') {
        const ids = String(q.get('ids') || '').split(',').map((x) => parseInt(x, 10)).filter(Boolean);
        if (!ids.length || ids.length > PER_FILE) return json(res, 400, { error: `ต้องมี 1–${PER_FILE} แผ่นต่อไฟล์` });
        let out; try { out = sheetsPdf(ids); } catch (e) { return json(res, 409, { error: e.message }); }
        const no = parseInt(q.get('no') || '1', 10), of = parseInt(q.get('of') || '1', 10);
        const races = [...new Set(ids.map((id) => (db.prepare('SELECT race FROM runners WHERE id=?').get(id) || {}).race))];
        if (races.length > 1) return json(res, 400, { error: 'ไฟล์เดียวมีหลายระยะปนกัน กรุณาเปิดหน้าต่าง export ใหม่' });
        const from = out.rows[0].serial, to = out.rows[out.rows.length - 1].serial;
        markExported(ids);
        logExport('file', q.get('scope') === 'new' ? 'new' : 'all', ids.length, 1, from, to, `${races[0] || '-'} · ไฟล์ ${no}/${of}`, evOf(q));
        res.writeHead(200, pdfHead(exportName({ slug: raceSlug(races[0]), no, from, to }, of, GROUP_FILE[evOf(q)]), out.pdf.length));
        return res.end(out.pdf);
      }
      // ZIP รวมทุกไฟล์ (ไฟล์ละ 20) — ส่งแบบ stream นับ export ทีละไฟล์ที่ส่งออกไปจริง
      if (url === '/admin/api/export/zip') {
        const scope = q.get('scope') === 'new' ? 'new' : 'all';
        const race = clean(q.get('race'));
        const plan = exportPlan(scope, race, evOf(q)), total = plan.files.length;
        if (!total) return json(res, 404, { error: 'ไม่มีแผ่นที่ต้อง export' });
        const multi = plan.races.length > 1;   // หลายระยะ -> แยกโฟลเดอร์ตามระยะใน ZIP
        const th = new Date(Date.now() + 7 * 3600e3).toISOString();   // เวลาไทยในชื่อไฟล์
        const stamp = th.slice(0, 10).replace(/-/g, '') + '-' + th.slice(11, 16).replace(':', '');
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Cache-Control': 'no-store',
          'Content-Disposition': `attachment; filename="${GROUP_FILE[evOf(q)]}-${race ? raceSlug(race) : 'all'}-${stamp}.zip"` });
        const zip = new ZipWriter(res);
        let sent = 0, sheets = 0, err = null;
        try {
          for (const f of plan.files) {
            if (res.destroyed) break;
            await zip.add((multi ? f.slug + '/' : '') + exportName(f, f.of, GROUP_FILE[evOf(q)]), sheetsPdf(f.ids).pdf);
            if (res.destroyed) break;
            markExported(f.ids); sent++; sheets += f.n;
          }
          if (sent === total) await zip.end();
        } catch (e) { err = e; console.error(e); res.destroy(); }
        const which = race || 'ทุกระยะ';
        logExport('zip', scope, sheets, sent, plan.files[0].from, sent ? plan.files[sent - 1].to : null,
          sent === total && !err ? which : `${which} · ไม่ครบ — ส่งได้ ${sent}/${total} ไฟล์${err ? ' (' + err.message + ')' : ' (ยกเลิกกลางทาง)'}`, evOf(q));
        return;
      }

      // ---- รูปแก้จาก Google Drive ----
      if (url === '/admin/api/fix/sync' && req.method === 'POST') {
        try { return json(res, 200, { ok: true, ...(await fixSync()) }); }
        catch (e) { return json(res, 409, { error: e.message }); }
      }
      if (url.startsWith('/admin/api/fixsheet/')) {
        const id = parseInt(url.split('/').pop(), 10);
        return serveFile(res, path.join(FIXSHEETS, id + '.jpg'));
      }
      if (url.startsWith('/admin/api/fixthumb/')) {
        const id = parseInt(url.split('/').pop(), 10);
        const src = path.join(FIXSHEETS, id + '.jpg');
        if (!fs.existsSync(src)) { res.writeHead(404); return res.end('not found'); }
        const dst = path.join(FIXSHEETS, id + '_t.jpg');
        if (!fs.existsSync(dst) || fs.statSync(dst).mtimeMs < fs.statSync(src).mtimeMs) {
          await require('sharp')(src).resize(520).jpeg({ quality: 78 }).toFile(dst);
        }
        return serveFile(res, dst);
      }
      if (url === '/admin/api/fix/approve' && req.method === 'POST') {
        const b = await jsonBody(req), id = b.id | 0;
        const r = db.prepare('SELECT * FROM runners WHERE id=?').get(id);
        if (!r) return json(res, 404, { error: 'ไม่พบข้อมูล' });
        if (r.verdict !== 'fail' || r.fix_state !== 'ready') return json(res, 409, { error: 'ไม่มีรูปใหม่ที่รอตรวจ' });
        const fixPhoto = path.join(FIX, id + '.jpg'), fixSheet = path.join(FIXSHEETS, id + '.jpg');
        if (!fs.existsSync(fixPhoto) || !fs.existsSync(fixSheet)) return json(res, 409, { error: 'ไฟล์รูปใหม่หาย กรุณากดดึงรูปจาก Drive อีกครั้ง' });
        const recrop = r.fix_file_id === 'recrop';   // ครอปใหม่จากรูปเดิม — รูปไม่เปลี่ยน ไม่ต้องสำรอง
        const photo = path.join(PHOTOS, id + '.jpg');
        if (!recrop && fs.existsSync(photo)) fs.copyFileSync(photo, path.join(PHOTOS_OLD, `${id}-${Date.now()}.jpg`));   // เก็บรูปเดิมไว้ก่อนทับ
        fs.copyFileSync(fixPhoto, photo);
        fs.copyFileSync(fixSheet, path.join(SHEETS, id + '.jpg'));
        for (const f of [fixPhoto, fixSheet, path.join(FIXSHEETS, id + '_t.jpg'), path.join(SHEETS, id + '_s.jpg'), path.join(THUMBS, id + '.jpg')]) {
          fs.rmSync(f, { force: true });
        }
        const now = new Date().toISOString();
        // วิธีวางรูปตามแผ่นที่อนุมัติ (ครอปใหม่ = contain) — ไม่มีก็คงค่าที่ตั้งไว้กับรูปนี้ เรนเดอร์ใหม่จะได้หน้าตาเดิม
        db.prepare(`UPDATE runners SET verdict='pass', reviewed=1, reviewed_at=?, note=?, sheet_state='ok', sheet_err=NULL,
          sheet_at=?, fix_state='applied', fix_err=NULL, render_fit=COALESCE(fix_fit, render_fit) WHERE id=?`)
          .run(now, (r.note ? `เดิมไม่ผ่าน: ${r.note} → ` : '') + (recrop ? 'ครอปใหม่ เห็นทั้งรูป' : 'ใช้รูปใหม่จาก Drive'), now, id);
        await scanPhoto(id).catch(() => {});
        return json(res, 200, { ok: true, counts: counts(evOf(q)) });
      }
      if (url === '/admin/api/fix/reject' && req.method === 'POST') {
        const b = await jsonBody(req), id = b.id | 0, note = clean(b.note);
        if (!note) return json(res, 400, { code: 'need_reason', error: 'กรุณาระบุเหตุผลที่รูปใหม่ยังไม่ผ่าน' });
        const r = db.prepare('SELECT verdict, fix_state FROM runners WHERE id=?').get(id);
        if (!r || r.verdict !== 'fail' || r.fix_state !== 'ready') return json(res, 409, { error: 'ไม่มีรูปใหม่ที่รอตรวจ' });
        for (const f of [path.join(FIX, id + '.jpg'), path.join(FIXSHEETS, id + '.jpg'), path.join(FIXSHEETS, id + '_t.jpg')]) {
          fs.rmSync(f, { force: true });
        }
        db.prepare(`UPDATE runners SET fix_state='rejected', note=? WHERE id=?`).run(note, id);
        return json(res, 200, { ok: true, counts: counts(evOf(q)) });
      }

      if (url === '/admin/api/pdf') {
        const scope = clean(q.get('scope')) || 'batch';
        const race = clean(q.get('race'));
        const from = parseInt(q.get('from') || '0', 10), size = Math.min(parseInt(q.get('size') || '100', 10), 300);
        let rows;
        if (scope === 'one') rows = db.prepare(`SELECT * FROM runners WHERE id=? AND sheet_state='ok'`).all(parseInt(q.get('id'), 10));
        else if (scope === 'race') rows = db.prepare(`SELECT * FROM runners WHERE race=? AND sheet_state='ok' ORDER BY CAST(serial AS INTEGER)`).all(race);
        else rows = db.prepare(`SELECT * FROM runners WHERE sheet_state='ok' ORDER BY CAST(serial AS INTEGER) LIMIT ? OFFSET ?`).all(size, from);
        if (!rows.length) return json(res, 404, { error: 'ไม่มีแผ่นที่พร้อมพิมพ์ในช่วงนี้' });
        const pages = rows.map((r) => ({ jpeg: fs.readFileSync(path.join(SHEETS, r.id + '.jpg')) }));
        const pdf = buildPDF(pages, { paper: ENV.PAPER || 'A5' });
        const fname = scope === 'one' ? `EMS-${rows[0].serial}.pdf`
          : scope === 'race' ? `EMS-${(race || 'all').replace(/\W+/g, '')}.pdf`
          : `EMS-${from + 1}-${from + rows.length}.pdf`;
        res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${fname}"`, 'Content-Length': pdf.length });
        return res.end(pdf);
      }

      if (url === '/admin/api/clear' && req.method === 'POST') {
        const b = await jsonBody(req);
        if (!RESET_PASS) return json(res, 503, { error: 'ยังไม่ได้ตั้ง RESET_PASS' });
        const g = Buffer.from(String(b.password || '')), w = Buffer.from(RESET_PASS);
        if (g.length !== w.length || !crypto.timingSafeEqual(g, w)) { await sleep(600); return json(res, 403, { error: 'รหัสผ่านล้างข้อมูลไม่ถูกต้อง' }); }
        const n = counts('EMS').total;
        db.prepare('DELETE FROM runners').run();
        db.prepare('DELETE FROM export_log').run();
        // ต้องล้าง thumbs/tmp ด้วย ไม่งั้น id ที่วนกลับมาซ้ำจะไปเจอภาพย่อของคนเก่า
        for (const d of [PHOTOS, SHEETS, THUMBS, TMP, FIX, FIXSHEETS, PHOTOS_OLD]) for (const f of fs.readdirSync(d)) fs.unlinkSync(path.join(d, f));
        return json(res, 200, { ok: true, deleted: n, counts: counts(evOf(q)) });
      }
      return json(res, 404, { error: 'not found' });
    }

    // static
    const fp = path.join(PUBLIC, path.normalize(decodeURIComponent(url)).replace(/^(\.\.[/\\])+/, ''));
    if (fp.startsWith(PUBLIC) && fs.existsSync(fp) && fs.statSync(fp).isFile()) return serveFile(res, fp);
    res.writeHead(404); res.end('not found');
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: String(e && e.message || e) });
  }
});
server.listen(PORT, '127.0.0.1', () => console.log(`ems-run listening on 127.0.0.1:${PORT}`));
