'use strict';
// เขียน ZIP แบบไม่บีบอัด (store) ทีละไฟล์ลง stream — PDF ข้างในเป็น JPEG อยู่แล้ว บีบซ้ำไม่ได้อะไร
// ส่งทีละไฟล์ได้ทันทีโดยไม่ต้องถือทั้งก้อนไว้ในแรม (ทั้งชุดหลักพัน MB)
const zlib = require('zlib');

function dosTime(d) {
  return {
    time: ((d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2)) & 0xffff,
    date: (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff,
  };
}

class ZipWriter {
  constructor(out) { this.out = out; this.off = 0; this.list = []; }

  // รอ drain ก่อนเขียนต่อ — ถ้าผู้โหลดตัดการเชื่อมต่อ ('close') ก็ปล่อยให้ไปต่อ ไม่ค้าง
  write(buf) {
    this.off += buf.length;
    if (this.off > 0xffffffff) throw new Error('ZIP ใหญ่เกิน 4GB');
    if (this.out.destroyed || this.out.write(buf)) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => { this.out.off('drain', done); this.out.off('close', done); resolve(); };
      this.out.on('drain', done); this.out.on('close', done);
    });
  }

  async add(name, data, when = new Date()) {
    const nm = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data) >>> 0;
    const { time, date } = dosTime(when);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);          // version needed
    h.writeUInt16LE(0x0800, 6);      // ชื่อไฟล์เป็น UTF-8
    h.writeUInt16LE(0, 8);           // store
    h.writeUInt16LE(time, 10);
    h.writeUInt16LE(date, 12);
    h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(data.length, 18);
    h.writeUInt32LE(data.length, 22);
    h.writeUInt16LE(nm.length, 26);
    h.writeUInt16LE(0, 28);
    const at = this.off;
    await this.write(Buffer.concat([h, nm]));
    await this.write(data);
    this.list.push({ nm, crc, size: data.length, at, time, date });
  }

  async end() {
    const start = this.off;
    for (const e of this.list) {
      const c = Buffer.alloc(46);
      c.writeUInt32LE(0x02014b50, 0);
      c.writeUInt16LE(20, 4);
      c.writeUInt16LE(20, 6);
      c.writeUInt16LE(0x0800, 8);
      c.writeUInt16LE(0, 10);
      c.writeUInt16LE(e.time, 12);
      c.writeUInt16LE(e.date, 14);
      c.writeUInt32LE(e.crc, 16);
      c.writeUInt32LE(e.size, 20);
      c.writeUInt32LE(e.size, 24);
      c.writeUInt16LE(e.nm.length, 28);
      c.writeUInt32LE(e.at, 42);   // ช่องที่เหลือ (extra/comment/disk/attr) เป็น 0
      await this.write(Buffer.concat([c, e.nm]));
    }
    const z = Buffer.alloc(22);
    z.writeUInt32LE(0x06054b50, 0);
    z.writeUInt16LE(this.list.length, 8);
    z.writeUInt16LE(this.list.length, 10);
    z.writeUInt32LE(this.off - start, 12);
    z.writeUInt32LE(start, 16);
    await this.write(z);
    this.out.end();
  }
}

module.exports = { ZipWriter };
