'use strict';
// ประกอบแผ่นแสตมป์รูปส่วนตัว — A5 148x210 มม. @ 300 ppi (เทมเพลตชุด v27)
//
//   บล็อกแสตมป์  x 307..1441  y 1594..2326  = 96 x 62 มม.
//   1 ดวง 567 x 366 px (48 x 31 มม.)
//     - รูป 390 px (33 มม.) ชิดซ้าย
//     - แถบทอง 177 px (15 มม.) ด้านขวา **เว้นขาวไว้** เพราะกระดาษจริงพิมพ์แถบทองมาแล้ว
//   รูปผอมสูงกว่า 7:10 -> 2 ดวงสูง (คร่อม 2 แถว) | นอกนั้น (รวมแนวตั้งไม่มาก) -> 4 ดวง
//   เลขรัน: เทมเพลตมีคำว่า "EMS" อยู่แล้ว โค้ดพิมพ์ "<bib>TH" ต่อท้ายเอง
const sharp = require('sharp');
const fs = require('fs');
const path = require('path');

const ASSETS = process.env.ASSETS_DIR || path.join(__dirname, 'assets');
const META = JSON.parse(fs.readFileSync(path.join(ASSETS, 'assets.json'), 'utf8'));
const { cells, cellsTall, sheet, serial } = META;

// ชุดตัวเลขตามระยะ — แดง (10K / 10K Team) ใช้ digits/ เดิม (ลูกค้าบอกพอดีแล้ว)
// สีอื่นใช้ digits_big/ ตัวสูงเท่าคำว่า EMS นั่งเส้นฐานเดียวกัน (ลูกค้าเลือกแบบ A 14 ก.ย. 2026)
const DIGIT_SETS = {
  red: { dir: 'digits', glyphs: serial.glyphs, topY: serial.topY },
  big: serial.big ? { dir: serial.big.dir, glyphs: serial.big.glyphs, topY: serial.big.topY } : null,
};
const digitSet = (key) => (key !== '10K' && DIGIT_SETS.big) || DIGIT_SETS.red;

const OVERLAY_FILE = 'overlay_a5.png';

// ผอมกว่า 7:10 (w/h < 0.7) ค่อยใช้ 2 ดวงสูง — แนวตั้งไม่มากยัดลงดวงสูงแล้วโดนตัดข้างจนเหลือแต่หน้าครึ่งเดียว
const TALL_MAX_RATIO = 0.7;

// ---------- สีเลขรันตามระยะ ----------
// ไฟล์ overlay (คำว่า EMS) กับ digits/ เป็นสีแดง — ระยะอื่นย้อมสีใหม่ตอนโหลด แล้วแคชแยกตามสี
// 5K น้ำเงิน #002169 · 2.5K เทา #606161 (ลูกค้าส่งค่าสีจาก Illustrator 14 ก.ย. 2026)
const SERIAL_COLOR = { '10K': null, '5K': [0, 33, 105], '2.5K': [96, 97, 97] };   // null = แดงเดิมในไฟล์
const BASE_RED = [236, 31, 40];
// คีย์สี = ระยะ ('10K'/'5K'/'2.5K') หรือ '#rrggbb' (หน้า /demo เลือกสีเอง 16 ต.ค. 2026) · null = แดงเดิมในไฟล์
const colorOf = (key) => {
  if (Object.prototype.hasOwnProperty.call(SERIAL_COLOR, key)) return SERIAL_COLOR[key];
  const m = /^#([0-9a-f]{6})$/i.exec(String(key || ''));
  if (!m) return null;
  const v = parseInt(m[1], 16), rgb = [v >> 16, (v >> 8) & 255, v & 255];
  return rgb.every((c, i) => Math.abs(c - BASE_RED[i]) < 6) ? null : rgb;
};
const isColorKey = (k) => Object.prototype.hasOwnProperty.call(SERIAL_COLOR, k) || /^#[0-9a-f]{6}$/i.test(String(k || ''));

/** ระยะจากข้อความในคอลัมน์ race: '2.5K' | '5K' | '10K' */
function raceKey(race) {
  const s = String(race || '').toLowerCase().replace(/\s+/g, '');
  if (s.includes('2.5')) return '2.5K';
  if (/(^|[^0-9.])5k/.test(s)) return '5K';
  return '10K';
}

/**
 * ย้อมคำว่า EMS ใน overlay — ขอบตัวอักษรเป็นแดงผสมกับแถบเทาโปร่งแสงด้านหลัง (ไม่มีขอบขาว)
 * แยกส่วนแดงออกจากพื้นด้วย alpha: t = (a − a_พื้น) / (1 − a_พื้น) แล้วเปลี่ยนเฉพาะส่วนแดง
 * แบบ premultiplied: P' = P + t × (สีใหม่ − แดง) — สีพื้นเทาที่ผสมอยู่ในขอบไม่เพี้ยน
 */
function recolorEms(raw, info, to) {
  const W = info.width, H = info.height;
  const at = (x, y) => (y * W + x) * 4;
  // หากรอบคำว่า EMS จากพิกเซลแดงทึบ ช่วงก่อนตำแหน่งเลขรัน
  const sx0 = Math.max(0, serial.emsRight - 320), sx1 = Math.min(W - 1, serial.emsRight + 2);
  const sy0 = Math.max(0, serial.topY - 30), sy1 = Math.min(H - 1, serial.topY + 130);
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = sy0; y <= sy1; y++) {
    for (let x = sx0; x <= sx1; x++) {
      const i = at(x, y);
      if (raw[i + 3] > 200 && raw[i] > 170 && raw[i + 1] < 90 && raw[i + 2] < 90) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) throw new Error('หาคำว่า EMS สีแดงใน overlay ไม่เจอ');
  const PAD = 3, BG = 6;   // ขยายกรอบรับขอบ anti-alias · อ่านค่า alpha ของพื้นห่างออกไป 6 px
  const ya = y0 - BG, yb = y1 + BG;
  const out = Buffer.from(raw);
  let bgSum = 0, bgN = 0;
  for (let x = x0 - PAD; x <= x1 + PAD; x++) {
    const aTop = raw[at(x, ya) + 3] / 255, aBot = raw[at(x, yb) + 3] / 255;
    bgSum += aTop + aBot; bgN += 2;
    for (let y = y0 - PAD; y <= y1 + PAD; y++) {
      const i = at(x, y), a = raw[i + 3] / 255;
      if (!a) continue;
      const abg = aTop + (aBot - aTop) * (y - ya) / (yb - ya);
      const t = abg >= 1 ? 0 : Math.min(1, (a - abg) / (1 - abg));
      if (t <= 0.02) continue;
      for (let c = 0; c < 3; c++) {
        out[i + c] = Math.max(0, Math.min(255, Math.round(raw[i + c] + t * (to[c] - BASE_RED[c]) / a)));
      }
    }
  }
  // วิธีนี้ใช้ได้เพราะพื้นหลังคำว่า EMS โปร่งแสง ถ้าวันหนึ่งเทมเพลตเปลี่ยนเป็นพื้นทึบ ต้องเขียนวิธีแยกสีใหม่
  if (bgSum / bgN > 0.95) throw new Error('พื้นหลังคำว่า EMS ทึบ ย้อมสีด้วยวิธีแยก alpha ไม่ได้');
  return out;
}

/** ตัวเลขใน digits/ เป็นสีทึบ + ขอบโปร่ง (straight alpha) — เปลี่ยน RGB ทั้งตัว เก็บ alpha ไว้ */
function recolorGlyph(raw, to) {
  const out = Buffer.from(raw);
  for (let i = 0; i < out.length; i += 4) {
    if (out[i + 3]) { out[i] = to[0]; out[i + 1] = to[1]; out[i + 2] = to[2]; }
  }
  return out;
}

const _overlay = new Map();   // สี -> raw RGBA · แคชไว้ ถอดรหัส PNG ใหม่ทุกครั้งจะช้ามาก
const ovPath = (file) => (file ? (path.isAbsolute(file) ? file : path.join(ASSETS, file)) : path.join(ASSETS, OVERLAY_FILE));
async function overlay(key, file) {
  const k = key + '|' + (file || '');
  if (!_overlay.has(k)) {
    const base = await sharp(ovPath(file)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const to = colorOf(key);
    let out = base;
    if (to) {
      try { out = { data: recolorEms(base.data, base.info, to), info: base.info }; }
      catch (e) { if (!file) throw e; }   // ธีมกำหนดเองที่หาคำว่า EMS ไม่เจอ = ใช้สีตามไฟล์
    }
    _overlay.set(k, out);
  }
  return _overlay.get(k);
}
// เลื่อนคำว่า EMS ในเทมเพลตไปทางซ้าย dx px (ชื่อบนบิบยาว ลูกค้าขอฟอนต์ขนาดปกติ 17 ก.ย. 2026)
// พื้นแถบล่างเป็นสีเทาคงที่ (167,168,171) ความทึบไล่ตามแนวนอนเท่ากันทุกแถว -> ลบ EMS เดิมด้วยแถวเหนือตัวอักษร
// แล้ววางตัวอักษรใหม่ โดยแยกความเข้มจากช่อง G (พื้น 168 · แดง 31) ผสมกับพื้นที่ตำแหน่งใหม่
const EMS_BOX = { x0: 1178, x1: 1348, y0: 2366, y1: 2437, clean: 2362 };
const _ovShift = new Map();
async function overlayShifted(key, dx, file) {
  const k = key + ':' + dx + '|' + (file || '');
  if (!_ovShift.has(k)) {
    const base = await sharp(ovPath(file)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const W = base.info.width, d = Buffer.from(base.data), src = base.data;
    const at = (x, y) => (y * W + x) * 4;
    const B = EMS_BOX;
    // ลบ EMS เดิม
    for (let y = B.y0; y <= B.y1; y++) for (let x = B.x0; x <= B.x1; x++) src.copy(d, at(x, y), at(x, B.clean), at(x, B.clean) + 4);
    // วาดที่ใหม่
    for (let y = B.y0; y <= B.y1; y++) for (let x = B.x0; x <= B.x1; x++) {
      const i = at(x, y), t = Math.max(0, Math.min(1, (168 - src[i + 1]) / 137));
      if (t <= 0) continue;
      const j = at(x + dx, y), a0 = d[j + 3];
      d[j] = Math.round(t * 236 + (1 - t) * d[j]); d[j + 1] = Math.round(t * 31 + (1 - t) * d[j + 1]);
      d[j + 2] = Math.round(t * 40 + (1 - t) * d[j + 2]); d[j + 3] = Math.round(t * 255 + (1 - t) * a0);
    }
    const to = colorOf(key);
    _ovShift.set(k, { data: to ? recolorEms(d, base.info, to) : d, info: base.info });
  }
  return _ovShift.get(k);
}

// ลบคำว่า EMS ออกจากเทมเพลต (หน้า /demo ให้พิมพ์ตัวหนังสือเองทั้งก้อน 16 ต.ค. 2026) — วิธีเดียวกับ overlayShifted แต่ไม่วาดกลับ
const _ovNo = new Map();
async function overlayNoEms(key, file) {
  const k = key + '|' + (file || '');
  if (!_ovNo.has(k)) {
    const base = await sharp(ovPath(file)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const W = base.info.width, d = Buffer.from(base.data), src = base.data, at = (x, y) => (y * W + x) * 4, B = EMS_BOX;
    for (let y = B.y0; y <= B.y1; y++) for (let x = B.x0; x <= B.x1; x++) src.copy(d, at(x, y), at(x, B.clean), at(x, B.clean) + 4);
    _ovNo.set(k, { data: d, info: base.info });
  }
  return _ovNo.get(k);
}

const _glyph = new Map();
async function glyph(ch, key) {
  const k = key + ':' + ch;
  if (!_glyph.has(k)) {
    const g = await sharp(path.join(ASSETS, digitSet(key).dir, ch + '.png')).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const to = colorOf(key);
    _glyph.set(k, to ? { data: recolorGlyph(g.data, to), info: g.info } : g);
  }
  return _glyph.get(k);
}

// ดวงสูง: รูปผอมกว่ากรอบเกินเท่านี้ ให้ใส่พื้นหลังเบลอแทนการครอป (0.04 = ยอมตัดได้ไม่เกิน 4%)
const BLUR_FILL_MIN_LOSS = 0.04;

/** ขนาดจริงของรูปหลังหมุนตาม EXIF */
async function realSize(photoBuf) {
  const m = await sharp(photoBuf).metadata();
  const rot = m.orientation >= 5 && m.orientation <= 8;
  return { w: rot ? m.height : m.width, h: rot ? m.width : m.height };
}

/**
 * ครอปรูปให้เต็มกรอบดวง (ตัดส่วนเกิน)
 * ใช้ smart crop ของ sharp หาจุดที่คนอยู่เอง — ของเดิมยึดขอบบน (north) พอเป็นรูปแนวตั้ง
 * ที่ต้องตัดความสูงทิ้งครึ่งหนึ่ง มันเก็บแต่เพดาน/ท้องฟ้า แล้วตัดหัวคนขาด
 */
async function buildCell(photoBuf, w, h, allowBlur, contain) {
  const src = await realSize(photoBuf);
  // รูปผอมกว่ากรอบ = ครอปแล้วต้องเฉือนบน-ล่าง ซึ่งคือด้านที่หัวอยู่ -> ย่อให้เห็นทั้งใบแล้วเติมข้างด้วยรูปเดิมเบลอ
  // ทำเฉพาะดวงสูง (2 ดวง) เท่านั้น — ดวงกริดเกือบจัตุรัส ครอปด้วย smart crop แล้วได้หน้าเต็มอยู่แล้ว
  const loss = 1 - (src.w / src.h) / (w / h);
  // contain = สั่งเองรายแผ่น: ไม่ครอปเลย เห็นทั้งรูป (พื้นหลังไม่หรี่ รูปพื้นขาวจะต่อกันเนียน)
  if (contain || (allowBlur && loss > BLUR_FILL_MIN_LOSS)) {
    const tone = contain ? { brightness: 1, saturation: 1 } : { brightness: 0.92, saturation: 0.9 };
    const [bg, fg] = await Promise.all([
      sharp(photoBuf).rotate().resize(w, h, { fit: 'cover', position: 'centre' })
        .blur(20).modulate(tone).toBuffer(),
      sharp(photoBuf).rotate().resize(w, h, { fit: 'inside' }).toBuffer(),
    ]);
    return sharp(bg).composite([{ input: fg, gravity: 'centre' }]).toBuffer();
  }
  return sharp(photoBuf).rotate()
    .resize(w, h, { fit: 'cover', position: sharp.strategy.attention })
    .toBuffer();
}

/** วางเลขรัน "10201TH" ต่อจากคำว่า EMS ที่เทมเพลตมีอยู่แล้ว */
function serialLayers(text, set) {
  const g = set.glyphs;
  const chars = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === 'T' && text[i + 1] === 'H') { chars.push('TH'); i++; }
    else if (g[text[i]]) chars.push(text[i]);
  }
  let x = Math.round(serial.startX);
  const top = Math.round(set.topY - (g['0'].inkTop || 0));
  return chars.map((c) => {
    const item = { ch: c, left: Math.round(x - (g[c].padX || 0)), top };
    x += g[c].adv;
    return item;
  });
}

/**
 * สร้างแผ่นแสตมป์ 1 แผ่น
 * @param {Buffer} photoBuf  รูปผู้สมัคร
 * @param {string} serialText เช่น '10201'
 * @param {object} opt { quality, width, layout: 'grid'|'tall'|'auto', race: ข้อความระยะ ใช้เลือกสีเลขรัน,
 *                      fit: 'contain' = ไม่ครอป เห็นทั้งรูป
 *                           'crop:x,y,w,h' = ครอปเองก่อน (สัดส่วน 0–1 ของรูปหลังหมุน EXIF) แล้ววางแบบปกติ
 *                           ค่าว่าง = smart crop ตามปกติ }
 */
async function makeSheet(photoBuf, serialText, opt = {}) {
  // ครอปเองรายแผ่น — ทำก่อนเลือกเลย์เอาต์ เพราะสัดส่วนรูปเปลี่ยน
  // ต่อท้าย ';contain' = ครอปแล้ววางทั้งกรอบลงดวงไม่ตัดซ้ำ (ใช้ย่อหน้าให้เล็กลง / เปลี่ยนเป็น 4 ดวงโดยไม่เฉือน)
  // ต่อท้าย ';grid' = บังคับ 4 ดวงแม้กรอบครอปจะผอม (รูปบนพาสปอร์ตแคบ — ใช้คู่กับ ;contain ข้างเบลอ)
  // cells:<fit>|<fit>|... = กำหนดกรอบครอปแยกรายดวง (จำนวนต้องเท่ากับจำนวนดวง: 2 ดวงสูง / 4 กริด)
  const multi = /^cells:(.+)$/.test(opt.fit || '') ? String(opt.fit).slice(6).split('|') : null;
  if (multi) opt = { ...opt, layout: opt.cells ? 'custom' : (multi.length === 2 ? 'tall' : 'grid'), fit: null };
  if (opt.cells && !multi) throw new Error('กระดาษแบบกำหนดเอง (opt.cells) ต้องใช้ fit แบบ cells: เท่านั้น');
  const manual = /^crop:([\d.]+),([\d.]+),([\d.]+),([\d.]+)(;contain)?(;grid)?$/.exec(opt.fit || '');
  if (manual) {
    const src = await realSize(photoBuf);
    const [fx, fy, fw, fh] = manual.slice(1, 5).map(Number);
    const left = Math.max(0, Math.round(fx * src.w)), top = Math.max(0, Math.round(fy * src.h));
    const width = Math.min(src.w - left, Math.round(fw * src.w)), height = Math.min(src.h - top, Math.round(fh * src.h));
    if (width < 50 || height < 50) throw new Error('กรอบครอปเล็กเกินไป: ' + opt.fit);
    photoBuf = await sharp(photoBuf).rotate().extract({ left, top, width, height }).jpeg({ quality: 95 }).toBuffer();
    opt = { ...opt, fit: manual[5] ? 'contain' : null, layout: manual[6] ? 'grid' : opt.layout };
  }
  let name = opt.layout || 'auto';
  if (name === 'auto') {
    const meta = await sharp(photoBuf).metadata();
    const rot = meta.orientation >= 5 && meta.orientation <= 8;   // EXIF หมุน 90°
    const w = rot ? meta.height : meta.width;
    const h = rot ? meta.width : meta.height;
    name = w / h < TALL_MAX_RATIO ? 'tall' : 'grid';
  }
  const cs = opt.cells || (name === 'tall' ? cellsTall : cells);   // opt.cells = [{x,y,w,h}] กระดาษแบบอื่น (16 ต.ค. 2026)

  // opt.cellOnly = คืนเฉพาะรูปในดวง (ไม่มีเทมเพลต/เลขรัน) เป็น PNG — ไฟล์ "เฉพาะรูป" ให้ลูกค้าโหลด (17 ก.ย. 2026)
  // opt.cellScale = กี่เท่าของขนาดดวงจริง สร้างจากรูปต้นฉบับตรง ๆ (ไม่ได้ขยายจากแผ่น JPEG) · ไม่แตะทางสร้างแผ่นปกติ
  if (opt.cellOnly) {
    const k = opt.cellScale || 1;
    const hMin = Math.min(...cs.map((c) => c.h));
    return sharp(await buildCell(photoBuf, cs[0].w * k, hMin * k, name === 'tall', opt.fit === 'contain')).png().toBuffer();
  }

  // opt.colorKey = สั่งสีเลขรันรายแผ่น (ลูกค้าขอเป็นรายคน เช่น 82497 อยู่ 5K แต่ขอสีเทา)
  // รับเฉพาะคีย์ที่มีใน SERIAL_COLOR — ค่าอื่น/ไม่ใส่ = ใช้สีตามระยะเหมือนเดิม
  const key = isColorKey(opt.colorKey) ? opt.colorKey : raceKey(opt.race);
  // ชื่อบนบิบ (ถ้ามีไฟล์) — อ่านก่อน เพราะบางชื่อยาวต้องเลื่อนคำว่า EMS ในเทมเพลตไปทางซ้าย (nm.emsShift)
  // opt.nameGlyph = { png: Buffer, meta: {...} } ส่งมาตรง ๆ ไม่ต้องมีไฟล์ใน assets/names (หน้า /demo)
  const nameBase = path.join(ASSETS, 'names', String(serialText).replace(/[^0-9]/g, ''));
  // opt.textGlyph = { png, meta, x } พิมพ์ตัวหนังสือเองทั้งก้อน (ไม่มีคำว่า EMS นำ) · opt.eraseEms = ลบ EMS ที่อยู่ในเทมเพลต
  const tg = opt.textGlyph || null;
  const nm = tg ? tg.meta : opt.nameGlyph ? opt.nameGlyph.meta
    : (fs.existsSync(nameBase + '.json') ? JSON.parse(fs.readFileSync(nameBase + '.json', 'utf8')) : null);
  const namePng = tg ? tg.png : opt.nameGlyph ? opt.nameGlyph.png : nameBase + '.png';
  const ov = opt.eraseEms ? await overlayNoEms(key, opt.overlayFile)
    : nm && nm.emsShift ? await overlayShifted(key, nm.emsShift, opt.overlayFile) : await overlay(key, opt.overlayFile);
  // ทุกดวงใช้รูปเดียวกัน — สร้างที่ความสูงของดวงที่สูงสุด แล้วดวงที่เตี้ยกว่าตัดส่วนล่างทิ้ง
  // (แถวบนเตี้ยกว่า 2 มม. เพราะรอยปะบนกระดาษจริงต่ำกว่า — ตัดล่างให้หัวยังตรงกับแถวล่าง)
  const minH = Math.min(...cs.map((c) => c.h)), maxH = Math.max(...cs.map((c) => c.h));
  const layers = [];
  if (multi) {
    // ทุกดวงคนละกรอบ — สร้างที่ 2 เท่าแล้วย่อลง ให้คมเท่าทางปกติ
    const SS = 2;
    for (let i = 0; i < cs.length; i++) {
      const c = cs[i], spec = multi[i % multi.length];
      const mm = /^crop:([\d.]+),([\d.]+),([\d.]+),([\d.]+)(;contain)?$/.exec(spec);
      let buf = photoBuf, containCell = spec === 'contain';
      if (mm) {
        const src = await realSize(photoBuf);
        const left = Math.max(0, Math.round(+mm[1] * src.w)), top = Math.max(0, Math.round(+mm[2] * src.h));
        const width = Math.min(src.w - left, Math.round(+mm[3] * src.w)), height = Math.min(src.h - top, Math.round(+mm[4] * src.h));
        if (width < 50 || height < 50) throw new Error('กรอบครอปเล็กเกินไป: ' + spec);
        buf = await sharp(photoBuf).rotate().extract({ left, top, width, height }).jpeg({ quality: 95 }).toBuffer();
        containCell = !!mm[5];
      } else if (!containCell) throw new Error('รูปแบบ cells ไม่ถูกต้อง: ' + spec);
      const big = await buildCell(buf, c.w * SS, c.h * SS, name === 'tall', containCell);
      layers.push({ input: await sharp(big).resize(c.w, c.h).png().toBuffer(), left: c.x, top: c.y });
    }
  } else if (minH === maxH) {
    // ดวงสูงเท่ากันหมด (2 ดวงสูง) — ทางเดิม ไฟล์เหมือนเดิมทุกไบต์
    const cell0 = await buildCell(photoBuf, cs[0].w, maxH, name === 'tall', opt.fit === 'contain');
    for (const c of cs) layers.push({ input: cell0, left: c.x, top: c.y });
  } else {
    // 4 ดวง: แถวบนเตี้ยกว่า 2 มม. (รอยปะบนกระดาษจริง) — เดิมตัดล่างดวงบนทิ้ง ดวงบนเลยเห็นน้อยกว่าดวงล่าง
    // ใหม่ (ลูกค้าขอ 17 ก.ย.): ทุกดวงเห็นภาพเดียวกัน — สร้างที่สัดส่วนดวงที่เตี้ยสุด (ความละเอียด x2)
    // แล้วดวงที่สูงกว่าขยายเต็มความสูง ตัดข้างซ้าย-ขวาเท่ากัน (~13 px ต่อข้าง)
    const SS = 2;
    const big = await buildCell(photoBuf, cs[0].w * SS, minH * SS, name === 'tall', opt.fit === 'contain');
    const byH = {};
    for (const c of cs) {
      if (!byH[c.h]) {
        const sw = Math.round(c.w * c.h / minH);
        byH[c.h] = await sharp(await sharp(big).resize(sw, c.h).toBuffer())
          .extract({ left: Math.floor((sw - c.w) / 2), top: 0, width: c.w, height: c.h }).png().toBuffer();
      }
      layers.push({ input: byH[c.h], left: c.x, top: c.y });
    }
  }
  layers.push({ input: ov.data, raw: { width: ov.info.width, height: ov.info.height, channels: 4 }, left: 0, top: 0 });

  // "ชื่อบนบิบ" ต่อท้าย EMS แทนเลขรัน (กลุ่ม Influencer 17 ก.ย. 2026)
  // มีไฟล์ assets/names/<serial>.json/.png (สร้างด้วย tools/name_glyphs.py) = ใช้ชื่อแทนตัวเลขอัตโนมัติ
  // ไม่ต้องส่ง opt ทุกที่ที่เรนเดอร์ (งานเบื้องหลัง/เครื่องมือ/หน้าผู้สมัคร) — กันลืมแล้วกลับไปพิมพ์ตัวเลข
  if (nm) {
    const g = await sharp(namePng).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const to = colorOf(key);
    const data = to ? recolorGlyph(g.data, to) : g.data;
    layers.push({ input: data, raw: { width: g.info.width, height: g.info.height, channels: 4 },
      left: Math.round(tg ? (tg.x - nm.padX) : (serial.startX + (nm.emsShift || 0) + nm.dx - nm.padX)),
      top: Math.round((tg && tg.top ? tg.top : digitSet(key).topY) - nm.inkTop) });
  } else {
    const full = String(serialText).replace(/TH$/i, '') + (serial.suffix || 'TH');
    for (const it of serialLayers(full, digitSet(key))) {
      const gm = await glyph(it.ch, key);
      layers.push({ input: gm.data, raw: { width: gm.info.width, height: gm.info.height, channels: 4 }, left: it.left, top: it.top });
    }
  }

  let img = sharp({ create: { width: sheet.w, height: sheet.h, channels: 3, background: '#ffffff' } })
    .composite(layers);
  if (opt.width && opt.width !== sheet.w) img = sharp(await img.png().toBuffer()).resize(opt.width);
  return img.jpeg({ quality: opt.quality || 92, chromaSubsampling: '4:4:4' }).toBuffer();
}

module.exports = { makeSheet, raceKey, META, colorOf, EMS_BOX };

if (require.main === module) {
  (async () => {
    const src = process.argv[2];
    const out = process.argv[3] || 'test_sheet.jpg';
    const t = Date.now();
    const buf = await makeSheet(fs.readFileSync(src), process.argv[4] || '10201',
      { layout: process.argv[5] || 'auto', race: process.argv[6], fit: process.argv[7] });
    fs.writeFileSync(out, buf);
    console.log(`ok -> ${out}  ${(buf.length / 1e6).toFixed(1)} MB  ${Date.now() - t} ms`);
  })().catch((e) => { console.error(e); process.exit(1); });
}
