// นำเข้ารายชื่อเฉพาะแท็บที่ระบุ — ตรรกะเดียวกับ importRows ใน server.js (คัดลอกมาตรงๆ ห้ามแก้ให้ต่างกัน)
// เพิ่ม: ข้ามแถวที่ช่อง BIB เป็นข้อความ (เช่น "3 คนนี้ไปอยู่ในอีกชีทแล้ว") ไม่งั้นจะได้เลขแสตมป์ "3"
// ใช้: node import_tabs.js <file.xlsx> "<แท็บ1>" "<แท็บ2>" ... [--dry]    รันในโฟลเดอร์แอป (~/ems-run)
const fs = require('fs');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { parseXlsx } = require('../xlsx');

const args = process.argv.slice(2);
const DRY = args.includes('--dry');
const [file, ...tabs] = args.filter((a) => a !== '--dry');
const ENV = {};
for (const l of fs.readFileSync('.env', 'utf8').split('\n')) {
  const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (m) ENV[m[1]] = m[2];
}
const ID_SALT = ENV.ID_SALT || ENV.SESSION_SECRET;
if (!ID_SALT) { console.error('ไม่มี ID_SALT / SESSION_SECRET ใน .env — หยุด (hash เลขบัตรจะไม่ตรงกับของเดิม)'); process.exit(1); }

const clean = (s) => String(s == null ? '' : s).trim();
const nameKeyOf = (f, l) => (String(f || '').trim() + '|' + String(l || '').trim()).toLowerCase().replace(/\s+/g, ' ');
const nidHash = (v) => crypto.createHmac('sha256', ID_SALT)
  .update(String(v || '').replace(/[^0-9A-Za-z]/g, '').toUpperCase()).digest('hex');
function seriesOf(race, ticket) {
  const s = (race + ' ' + ticket).toLowerCase();
  if (s.includes('2.5') || s.includes('2 k') || /\b2k\b/.test(s)) return 20001;
  if (s.includes('5 k') || /\b5k\b/.test(s)) return 50001;
  return 10001;   // 10K และ 10K (Team)
}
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

const db = new DatabaseSync('data/ems.db');

function importRows(rows) {
  const out = { inserted: 0, updated: 0, skipped: 0, flagged: 0, notes: [] };
  if (!rows || rows.length < 2) { out.reason = 'ไม่มีแถวข้อมูล'; return out; }
  let hi = -1, idx = null;
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const c = detect(rows[i]);
    if (c.image_url != null && c.first_name != null) { hi = i; idx = c; break; }
  }
  if (hi < 0) { out.reason = 'ไม่พบคอลัมน์ image_url / first_name'; return out; }
  const g = (r, k) => (idx[k] != null ? clean(r[idx[k]]) : '');
  const header = rows[hi].map((h) => clean(h).toLowerCase());

  const nextOf = {};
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
    // ช่อง BIB เป็นข้อความหมายเหตุ ไม่ใช่เลข -> ข้าม (ตัวเดิมจะดึงตัวเลขออกมาใช้เป็นเลขแสตมป์ผิดๆ)
    const bibCell = idx.bib != null ? clean(r[idx.bib]) : '';
    if (bibCell && /[^\d\s]/.test(bibCell)) {
      out.skipped++;
      out.notes.push(`ข้ามแถว ${i + 1} ${fn} ${ln}: ช่อง BIB = "${bibCell}"`);
      continue;
    }
    const nkey = nameKeyOf(fn, ln);
    const bibKey = bibCell.replace(/[^0-9]/g, '');
    const exist = bibKey
      ? db.prepare('SELECT id, nid_hash FROM runners WHERE serial=?').get(bibKey)
      : db.prepare('SELECT id, nid_hash FROM runners WHERE name_key=? AND image_url=?').get(nkey, url);
    if (exist) {
      const nid0 = g(r, 'national_id');
      if (nid0 && !exist.nid_hash) {
        if (!DRY) db.prepare('UPDATE runners SET nid_hash=? WHERE id=?').run(nidHash(nid0), exist.id);
        out.filledNid = (out.filledNid || 0) + 1;
      }
      out.updated++;
      out.notes.push(`มีอยู่แล้ว BIB ${bibKey} ${fn} ${ln}`);
      continue;
    }

    const race = g(r, 'race'), ticket = g(r, 'ticket_type');
    const base = seriesOf(race, ticket);
    const bib = g(r, 'bib').replace(/[^0-9]/g, '');
    let serial;
    if (bib && !db.prepare('SELECT 1 FROM runners WHERE serial=?').get(bib)) serial = bib;
    else {
      while (db.prepare('SELECT 1 FROM runners WHERE serial=?').get(String(nextOf[base]))) nextOf[base]++;
      serial = String(nextOf[base]++);
      if (bib) { out.bibTaken = (out.bibTaken || 0) + 1; out.notes.push(`⚠️ BIB ${bib} ถูกใช้แล้ว ได้เลขใหม่ ${serial}: ${fn} ${ln}`); }
      else out.notes.push(`⚠️ ไม่มี BIB ได้เลขรัน ${serial}: ${fn} ${ln}`);
    }
    const errs = g(r, 'image_errors');
    const nid = g(r, 'national_id');
    if (!DRY) {
      ins.run(i, fn, ln, nkey, g(r, 'email'), g(r, 'phone'), g(r, 'emergency_phone'), race, ticket, g(r, 'shirt'),
        url, errs, serial, errs ? 1 : 0, nid ? nidHash(nid) : null);
    }
    out.inserted++;
    if (errs) out.flagged++;
  }
  return out;
}

const sheets = parseXlsx(fs.readFileSync(file), { only: tabs });
const got = sheets.map((s) => s.name.trim().toLowerCase());
const miss = tabs.filter((t) => !got.includes(t.trim().toLowerCase()));
if (miss.length) { console.error('ไม่พบแท็บ:', miss.join(', '), '— ในไฟล์มี:', sheets.allNames.join(' · ')); process.exit(1); }

const before = db.prepare('SELECT COUNT(*) n FROM runners').get().n;
let ins = 0, upd = 0, skip = 0;
if (!DRY) db.exec('BEGIN');
try {
  for (const sh of sheets) {
    const r = importRows(sh.rows);
    ins += r.inserted; upd += r.updated; skip += r.skipped;
    console.log(`${sh.name}: เพิ่ม ${r.inserted} · มีแล้ว ${r.updated} · ข้าม ${r.skipped}${r.reason ? ' · ' + r.reason : ''}`);
    for (const n of r.notes) console.log('   ', n);
  }
  if (!DRY) db.exec('COMMIT');
} catch (e) {
  if (!DRY) db.exec('ROLLBACK');
  throw e;
}
const after = db.prepare('SELECT COUNT(*) n FROM runners').get().n;
console.log(`${DRY ? '[ทดลอง ไม่ได้เขียน] ' : ''}รวมเพิ่ม ${ins} · มีแล้ว ${upd} · ข้าม ${skip} · ในระบบ ${before} → ${DRY ? (before + ins) + ' (ถ้ารันจริง)' : after}`);
