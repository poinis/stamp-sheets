// สร้างแคชรูปเฉพาะภาพ (PNG) + ภาพย่อ ของแผ่นที่ผ่านแล้วทั้งหมด ให้หน้า /bib โหลด/ZIP ได้เร็ว
// กติกาเดียวกับ cellPng/cellThumb ใน server.js: data/cells/<id>.png ใหม่กว่าไฟล์แผ่น = ใช้ได้ ไม่สร้างซ้ำ
// ใช้: setsid nohup node make_cells.js > /tmp/make_cells.log 2>&1 &     รันในโฟลเดอร์แอป (~/ems-run)
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { DatabaseSync } = require('node:sqlite');
const { makeSheet } = require('../stamp');

const CELLS = path.join('data', 'cells');
fs.mkdirSync(CELLS, { recursive: true });

(async () => {
  const db = new DatabaseSync('data/ems.db');
  const ids = db.prepare(`SELECT id FROM runners WHERE verdict='pass' AND photo_state='ok' AND sheet_state='ok' ORDER BY id`).all().map((r) => r.id);
  let made = 0, skipped = 0, i = 0;
  const bad = [];
  const t0 = Date.now();
  const work = async () => {
    while (i < ids.length) {
      // อ่านแถวใหม่ก่อนทำ — ลูกค้าอาจแก้ครอป/อนุมัติระหว่างงานวิ่ง
      const r = db.prepare('SELECT id, serial, race, render_fit, serial_color, verdict FROM runners WHERE id=?').get(ids[i++]);
      if (!r || r.verdict !== 'pass') continue;
      try {
        const png = path.join(CELLS, r.id + '.png'), thumb = path.join(CELLS, r.id + '_t.jpg');
        const sheet = path.join('data', 'sheets', r.id + '.jpg');
        const sm = fs.existsSync(sheet) ? fs.statSync(sheet).mtimeMs : 0;
        if (fs.existsSync(png) && fs.statSync(png).mtimeMs >= sm) skipped++;
        else {
          const buf = await makeSheet(fs.readFileSync(path.join('data', 'photos', r.id + '.jpg')), r.serial,
            { layout: 'auto', race: r.race, fit: r.render_fit, colorKey: r.serial_color, cellOnly: true, cellScale: 2 });
          fs.writeFileSync(png + '.tmp', buf);
          fs.renameSync(png + '.tmp', png);
          made++;
        }
        if (!fs.existsSync(thumb) || fs.statSync(thumb).mtimeMs < fs.statSync(png).mtimeMs) {
          await sharp(png).resize({ width: 320 }).jpeg({ quality: 80 }).toFile(thumb + '.tmp.jpg');
          fs.renameSync(thumb + '.tmp.jpg', thumb);
        }
        const n = made + skipped;
        if (n % 250 === 0) console.log(`... ${n} / ${ids.length} (${((Date.now() - t0) / 1000).toFixed(0)} วิ)`);
      } catch (e) { bad.push(`${r.serial}: ${e.message}`); }
    }
  };
  await Promise.all([work(), work(), work()]);
  const du = fs.readdirSync(CELLS).filter((f) => f.endsWith('.png')).reduce((s, f) => s + fs.statSync(path.join(CELLS, f)).size, 0);
  console.log(`เสร็จ: สร้างใหม่ ${made} · มีอยู่แล้ว ${skipped} · ล้มเหลว ${bad.length} · PNG รวม ${(du / 1e9).toFixed(2)} GB · ${((Date.now() - t0) / 1000).toFixed(0)} วิ`);
  for (const b of bad) console.log('  ❌', b);
  console.log('CELLS-DONE');
})().catch((e) => { console.error('ล้มเหลว:', e.message); console.log('CELLS-DONE'); process.exit(1); });
