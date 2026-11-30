// หลังนำเข้ารายชื่อ: สั่งงานในเซิร์ฟเวอร์ที่กำลังรัน "ดาวน์โหลดรูป (+ตรวจแนวรูป)" -> รอจบ -> "ประกอบแสตมป์" -> รอจบ
// ออก token แอดมินอายุสั้นเองจาก SESSION_SECRET (รูปแบบเดียวกับ makeToken ใน server.js) — ไม่ต้องใช้รหัสผ่าน
// ใช้: setsid nohup node run_pipeline.js > /tmp/pipeline.log 2>&1 &     รันในโฟลเดอร์แอป (~/ems-run)
const fs = require('fs');
const crypto = require('crypto');

const ENV = {};
for (const l of fs.readFileSync('.env', 'utf8').split('\n')) {
  const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (m) ENV[m[1]] = m[2];
}
if (!ENV.SESSION_SECRET) { console.error('ไม่มี SESSION_SECRET ใน .env — ออก token ไม่ได้'); process.exit(1); }
const BASE = `http://127.0.0.1:${ENV.PORT || 3030}`;
const b64url = (b) => Buffer.from(b).toString('base64url');
const p = b64url(JSON.stringify({ exp: Date.now() + 3 * 3600e3 }));
const TOKEN = p + '.' + b64url(crypto.createHmac('sha256', ENV.SESSION_SECRET).update(p).digest());
const H = { cookie: `esid=${TOKEN}`, 'content-type': 'application/json' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ts = () => new Date().toLocaleTimeString('th-TH');

async function stats() {
  const r = await fetch(BASE + '/admin/api/stats', { headers: H });
  if (!r.ok) throw new Error('stats HTTP ' + r.status);
  return r.json();
}
async function runKind(kind, label) {
  // รอให้งานอื่นที่อาจค้างอยู่จบก่อน
  for (let s = await stats(); s.job.running; s = await stats()) { console.log(ts(), 'รองานเดิมจบ:', s.job.running); await sleep(5000); }
  const r = await fetch(BASE + '/admin/api/job', { method: 'POST', headers: H, body: JSON.stringify({ kind }) });
  const j = await r.json();
  if (!r.ok) throw new Error(`${label}: ${j.error || r.status}`);
  console.log(ts(), `เริ่ม${label} ${j.queued} รายการ`);
  if (!j.queued) return { done: 0, failed: 0, log: [] };
  await sleep(2000);
  let last = -1, s;
  while ((s = await stats()).job.running) {
    if (s.job.done !== last && (s.job.done - last >= 50 || s.job.done === s.job.total)) {
      console.log(ts(), `  ${label} ${s.job.done}/${s.job.total} · ล้มเหลว ${s.job.failed}`);
      last = s.job.done;
    }
    await sleep(4000);
  }
  console.log(ts(), `จบ${label} ${s.job.done}/${s.job.total} · ล้มเหลว ${s.job.failed}`);
  for (const l of s.job.log.filter((x) => x.includes('❌'))) console.log('   ', l);
  return s.job;
}

(async () => {
  const s0 = await stats();
  console.log(ts(), 'เริ่มต้น counts:', JSON.stringify(s0.counts));
  await runKind('fetch', 'ดาวน์โหลดรูป');
  await runKind('render', 'ประกอบแสตมป์');
  const s1 = await stats();
  console.log(ts(), 'เสร็จ counts:', JSON.stringify(s1.counts));
  console.log('PIPELINE-DONE');
})().catch((e) => { console.error(ts(), 'ล้มเหลว:', e.message); console.log('PIPELINE-DONE'); process.exit(1); });
