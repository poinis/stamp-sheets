'use strict';
// Minimal .xlsx reader — zero dependencies (node zlib + regex XML).
// parseXlsx(buffer, { only }) -> [{ name, rows: [[string, ...], ...] }]  (+ .allNames = ชื่อทุกแท็บในไฟล์)
const zlib = require('zlib');

// ---------- zip ----------
function unzip(buf) {
  // locate End Of Central Directory (scan back over the max 64KB comment)
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ไม่ใช่ไฟล์ .xlsx ที่ถูกต้อง (ไม่พบ zip directory)');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = {};
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const cmtLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    // jump to local header to find where the data actually starts
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const start = localOff + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(start, start + compSize);
    files[name] = method === 0 ? raw : zlib.inflateRawSync(raw);
    p += 46 + nameLen + extraLen + cmtLen;
  }
  return files;
}

// ---------- xml helpers ----------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };
function unesc(s) {
  return s.replace(/&(#?\w+);/g, (m, e) => {
    if (ENT[e] != null) return ENT[e];
    if (e[0] === '#') return String.fromCodePoint(parseInt(e[1] === 'x' ? '0' + e.slice(1) : e.slice(1), e[1] === 'x' ? 16 : 10));
    return m;
  });
}
const textOf = (xml) => { let out = ''; const re = /<t[^>]*>([\s\S]*?)<\/t>/g; let m;
  while ((m = re.exec(xml))) out += m[1]; return unesc(out); };

// ---------- shared strings ----------
function sharedStrings(files) {
  const f = files['xl/sharedStrings.xml']; if (!f) return [];
  const xml = f.toString('utf8'), out = [];
  const re = /<si>([\s\S]*?)<\/si>/g; let m;
  while ((m = re.exec(xml))) out.push(textOf(m[1]));
  return out;
}

// ---------- number formats (to render dates as dd/MM/yyyy) ----------
function dateStyles(files) {
  const f = files['xl/styles.xml']; if (!f) return new Set();
  const xml = f.toString('utf8');
  const custom = {};
  let m; const reFmt = /<numFmt[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g;
  while ((m = reFmt.exec(xml))) custom[m[1]] = unesc(m[2]);
  const isDateFmt = (id) => {
    const n = +id;
    if ((n >= 14 && n <= 22) || (n >= 45 && n <= 47)) return true;
    const c = custom[id];
    return !!c && /[dmyh]/i.test(c.replace(/\[[^\]]*\]/g, '').replace(/"[^"]*"/g, ''));
  };
  const block = xml.match(/<cellXfs[\s\S]*?<\/cellXfs>/);
  const set = new Set();
  if (block) {
    const re = /<xf[^>]*numFmtId="(\d+)"[^>]*\/?>/g; let i = 0, x;
    while ((x = re.exec(block[0]))) { if (isDateFmt(x[1])) set.add(i); i++; }
  }
  return set;
}
function serialToDate(n) {
  // Excel epoch (with the 1900 leap-year bug) -> dd/MM/yyyy
  const ms = Math.round((n - 25569) * 86400 * 1000);
  const d = new Date(ms);
  if (isNaN(d)) return String(n);
  const p = (v) => String(v).padStart(2, '0');
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
}

// ---------- sheet ----------
const colIndex = (ref) => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };

function parseSheet(xml, strings, dateSet) {
  const rows = [];
  const reRow = /<row[^>]*>([\s\S]*?)<\/row>|<row[^>]*\/>/g;
  let rm;
  while ((rm = reRow.exec(xml))) {
    const inner = rm[1] || '';
    const cells = [];
    const reC = /<c([^>]*)>([\s\S]*?)<\/c>|<c([^>]*)\/>/g;
    let cm;
    while ((cm = reC.exec(inner))) {
      const attrs = cm[1] || cm[3] || '', body = cm[2] || '';
      const ref = (attrs.match(/r="([A-Z]+)\d+"/) || [])[1];
      const type = (attrs.match(/t="([^"]+)"/) || [])[1];
      const style = (attrs.match(/s="(\d+)"/) || [])[1];
      let val = '';
      if (type === 'inlineStr') val = textOf(body);
      else {
        const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        if (v != null) {
          if (type === 's') val = strings[+v] != null ? strings[+v] : '';
          else if (type === 'e') val = '';                       // #VALUE! etc -> blank
          else if (style != null && dateSet.has(+style) && v !== '' && !isNaN(+v)) val = serialToDate(+v);
          else val = unesc(v);
        }
      }
      const i = ref ? colIndex(ref) : cells.length;
      while (cells.length < i) cells.push('');
      cells[i] = String(val).trim();
    }
    rows.push(cells);
  }
  return rows;
}

function parseXlsx(buf, opt = {}) {
  // only = ชื่อแท็บที่ต้องการ (ไม่สนตัวพิมพ์เล็ก/ใหญ่) — แท็บอื่นไม่แกะ XML เลย
  // ไฟล์จริงเคยมีแท็บที่ Excel ลากฟอร์แมตไว้ถึงแถว 1,048,576 (XML 62 MB) แกะทั้งไฟล์ใช้หลายนาทีและบล็อกเซิร์ฟเวอร์
  const only = opt.only ? opt.only.map((x) => String(x).trim().toLowerCase()) : null;
  const files = unzip(buf);
  const strings = sharedStrings(files), dateSet = dateStyles(files);
  // sheet name -> file, via workbook.xml + its rels
  const wb = (files['xl/workbook.xml'] || Buffer.from('')).toString('utf8');
  const rels = (files['xl/_rels/workbook.xml.rels'] || Buffer.from('')).toString('utf8');
  const relMap = {}; let m;
  // attribute order differs between writers (Excel: Id first · openpyxl: Target first)
  const reRel = /<Relationship\b[^>]*>/g;
  while ((m = reRel.exec(rels))) {
    const id = /\bId="([^"]+)"/.exec(m[0]), target = /\bTarget="([^"]+)"/.exec(m[0]);
    if (id && target) relMap[id[1]] = target[1].replace(/^\/?xl\//, '').replace(/^\//, '');
  }
  const out = [];
  out.allNames = [];
  const reSheet = /<sheet[^>]*name="([^"]*)"[^>]*r:id="([^"]+)"[^>]*\/?>/g;
  while ((m = reSheet.exec(wb))) {
    const name = unesc(m[1]), target = relMap[m[2]];
    out.allNames.push(name);
    if (only && !only.includes(name.trim().toLowerCase())) continue;
    const f = target && (files['xl/' + target] || files[target]);
    if (f) out.push({ name, rows: parseSheet(f.toString('utf8'), strings, dateSet) });
  }
  if (!out.allNames.length) { // fallback: any worksheet files present
    for (const k of Object.keys(files)) {
      if (/^xl\/worksheets\/sheet\d+\.xml$/.test(k)) out.push({ name: k, rows: parseSheet(files[k].toString('utf8'), strings, dateSet) });
    }
  }
  return out;
}

module.exports = { parseXlsx };
