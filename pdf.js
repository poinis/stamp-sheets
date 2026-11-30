'use strict';
// เขียน PDF แบบง่าย: หน้าละ 1 รูป JPEG จัดกึ่งกลางกระดาษ (ฝัง JPEG ตรง ๆ ด้วย DCTDecode)
const PAPER = { A5: [419.53, 595.28], A4: [595.28, 841.89] };

function jpegSize(buf) {
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const m = buf[i + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7), ch: buf[i + 9] };
    }
    i += 2 + buf.readUInt16BE(i + 2);
  }
  throw new Error('อ่านขนาด JPEG ไม่ได้');
}

/**
 * @param {Array<{jpeg:Buffer,label?:string}>} pages
 * @param {object} opt { paper:'A5'|'A4', margin:number }
 */
function buildPDF(pages, opt = {}) {
  const [PW, PH] = PAPER[opt.paper || 'A5'];
  const margin = opt.margin != null ? opt.margin : 14;
  const chunks = [];
  const offsets = [];
  let pos = 0;
  const push = (s) => { const b = Buffer.isBuffer(s) ? s : Buffer.from(s, 'latin1'); chunks.push(b); pos += b.length; };
  const obj = (n, body) => { offsets[n] = pos; push(`${n} 0 obj\n`); push(body); push('\nendobj\n'); };

  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

  const nPages = pages.length;
  const kidIds = [];
  let next = 3;
  const pageObjs = [];
  for (let i = 0; i < nPages; i++) {
    const pageId = next++, contentId = next++, imgId = next++;
    kidIds.push(pageId);
    pageObjs.push({ pageId, contentId, imgId, ...pages[i] });
  }

  obj(1, `<< /Type /Catalog /Pages 2 0 R >>`);
  obj(2, `<< /Type /Pages /Count ${nPages} /Kids [${kidIds.map((k) => `${k} 0 R`).join(' ')}] >>`);

  for (const p of pageObjs) {
    const { w, h, ch } = jpegSize(p.jpeg);
    const availW = PW - margin * 2, availH = PH - margin * 2;
    const s = Math.min(availW / w, availH / h);
    const dw = w * s, dh = h * s;
    const dx = (PW - dw) / 2, dy = (PH - dh) / 2;

    obj(p.pageId, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW.toFixed(2)} ${PH.toFixed(2)}] ` +
      `/Resources << /XObject << /Im0 ${p.imgId} 0 R >> >> /Contents ${p.contentId} 0 R >>`);

    const content = `q\n${dw.toFixed(2)} 0 0 ${dh.toFixed(2)} ${dx.toFixed(2)} ${dy.toFixed(2)} cm\n/Im0 Do\nQ\n`;
    obj(p.contentId, `<< /Length ${content.length} >>\nstream\n${content}endstream`);

    offsets[p.imgId] = pos;
    push(`${p.imgId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} ` +
      `/ColorSpace ${ch === 1 ? '/DeviceGray' : '/DeviceRGB'} /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`);
    push(p.jpeg);
    push('\nendstream\nendobj\n');
  }

  const maxId = next - 1;
  const xrefPos = pos;
  let xref = `xref\n0 ${maxId + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= maxId; i++) {
    xref += String(offsets[i] || 0).padStart(10, '0') + ' 00000 n \n';
  }
  push(xref);
  push(`trailer\n<< /Size ${maxId + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);
  return Buffer.concat(chunks);
}

module.exports = { buildPDF, PAPER };
