# -*- coding: utf-8 -*-
"""เสนอกรอบครอปจากตำแหน่งหน้า (OpenCV Haar) — ใช้กับแผ่นไม่ผ่านที่ลูกค้าคอมเมนต์ "หัวขาด/หน้าไม่เต็ม/ขยับภาพขึ้น" ฯลฯ
ไม่เขียน DB · ออกไฟล์ /tmp/id/ff/proposals.json + หน้าเทียบ p*.jpg (ต้นฉบับ+กรอบ | ดวงตอนนี้ | ดวงที่เสนอ)
รัน: PYTHONPATH=~/ems-tools/py python3 face_frame.py <serials.json>   ({"framing":[...], "idcard":[...]})
"""
import json, os, sqlite3, sys
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

APP = os.environ.get('APP_DIR', '.')
OUT = '/tmp/id/ff'
R = 390 / 354                       # สัดส่วนดวงกริด (4 ดวงสูงเท่ากันแล้ว)
os.makedirs(OUT, exist_ok=True)
lists = json.load(open(sys.argv[1]))
db = sqlite3.connect(APP + '/data/ems.db')
casc = [cv2.CascadeClassifier(cv2.data.haarcascades + n) for n in
        ('haarcascade_frontalface_alt2.xml', 'haarcascade_frontalface_default.xml', 'haarcascade_profileface.xml')]
try:
    F = ImageFont.truetype('/tmp/calib/Kanit-Medium.ttf', 15)
except Exception:
    F = ImageFont.load_default()


def detect(img):
    g = cv2.cvtColor(np.array(img), cv2.COLOR_RGB2GRAY)
    g = cv2.equalizeHist(g)
    mn = max(24, int(min(img.size) * 0.06))
    for c in casc:
        f = c.detectMultiScale(g, scaleFactor=1.08, minNeighbors=6, minSize=(mn, mn))
        if len(f):
            return max(f, key=lambda b: b[2] * b[3])      # หน้าที่ใหญ่สุด
    return None


def clamp(v, lo, hi):
    return max(lo, min(hi, v))


def propose(img, face, idcard):
    W, H = img.size
    fx, fy, fw, fh = [float(v) for v in face]
    cx, cy = fx + fw / 2, fy + fh / 2
    head_top = fy - 0.55 * fh               # ผม/หมวกเหนือกรอบหน้า
    chin = fy + fh * 1.12
    if idcard:
        # รูปบนบัตร: ลูกค้าสั่ง (17 ก.ย.) "ครอปเอาแต่หน้าคน" — ชิดหน้า เหลือขอบนิดเดียว ไม่เห็นไม้วัด/เลขบัตร
        wh = min(H, fh * 1.75)
        ww = wh * R
        if ww > W:
            ww = W; wh = W / R
        x0 = clamp(cx - ww / 2, 0, W - ww)
        y0 = clamp(cy - 0.52 * wh, 0, H - wh)
        return x0, y0, ww, wh, False
    # ปกติ: กรอบเต็มกว้าง/เต็มสูงตามสัดส่วนดวง (ซูมเท่าเดิม) แล้วเลื่อนให้หน้าอยู่ ~42% จากบน
    if W / H < R:
        ww, wh = W, W / R
    else:
        ww, wh = H * R, H
    need = (chin - head_top) * 1.15
    if need > wh:                           # หัวสูงกว่ากรอบ -> ขยายกรอบ แล้ววางแบบ contain (ข้างเบลอ)
        wh = min(H, need)
        ww = min(W, max(ww, wh * R)) if W / H >= R else W
        y0 = clamp(head_top - (wh - (chin - head_top)) * 0.35, 0, H - wh)
        x0 = clamp(cx - ww / 2, 0, W - ww)
        return x0, y0, ww, wh, True
    y0 = clamp(cy - 0.42 * wh, 0, H - wh)
    # ให้หัวไม่ขาด คางไม่หาย
    if head_top - y0 < wh * 0.04:
        y0 = clamp(head_top - wh * 0.06, 0, H - wh)
    if chin > y0 + wh:
        y0 = clamp(chin - wh + wh * 0.04, 0, H - wh)
    x0 = clamp(cx - ww / 2, 0, W - ww)
    return x0, y0, ww, wh, False


def cell_preview(img, box, contain, tw=210):
    x0, y0, ww, wh = box
    th = int(tw / R)
    c = img.crop((int(x0), int(y0), int(x0 + ww), int(y0 + wh)))
    if contain:
        bg = img.resize((tw, th)).convert('RGB')
        c.thumbnail((tw, th))
        bg.paste(c, ((tw - c.width) // 2, (th - c.height) // 2))
        return bg
    return c.resize((tw, th))


props, tiles = {}, []
for group in ('framing', 'idcard'):
    for sr in lists.get(group, []):
        row = db.execute('select id, note, render_fit from runners where serial=?', (sr,)).fetchone()
        if not row:
            continue
        rid, note, rfit = row
        img = ImageOps.exif_transpose(Image.open('%s/data/photos/%d.jpg' % (APP, rid))).convert('RGB')
        W, H = img.size
        face = detect(img)
        tw, th = 210, int(210 / R)
        # ดวงตอนนี้ (ซ้ายบนของแผ่นจริง)
        s = Image.open('%s/data/sheets/%d.jpg' % (APP, rid)).convert('RGB')
        k = s.width / 1748
        cur = s.crop((int(307 * k), int(1618 * k), int(697 * k), int(1972 * k))).resize((tw, th))
        src = img.copy()
        d = ImageDraw.Draw(src)
        if face is None:
            props[sr] = {'fit': None, 'note': note, 'why': 'ไม่เจอหน้า'}
            prop = Image.new('RGB', (tw, th), (230, 230, 230))
            ImageDraw.Draw(prop).text((10, 80), 'ไม่เจอหน้า — ต้องดูเอง', fill=(200, 0, 0), font=F)
        else:
            x0, y0, ww, wh, contain = propose(img, face, group == 'idcard')
            fit = 'crop:%.4f,%.4f,%.4f,%.4f' % (x0 / W, y0 / H, ww / W, wh / H)
            if group == 'idcard' or contain:
                fit += ';contain;grid'          # วางทั้งกรอบ ไม่ตัดซ้ำ + คง 4 ดวงไว้
            props[sr] = {'fit': fit, 'note': note, 'group': group}
            fx, fy, fw, fh = face
            d.rectangle((fx, fy, fx + fw, fy + fh), outline=(0, 255, 0), width=max(2, W // 200))
            d.rectangle((x0, y0, x0 + ww, y0 + wh), outline=(255, 0, 180), width=max(3, W // 150))
            prop = cell_preview(img, (x0, y0, ww, wh), contain or group == 'idcard')
        src.thumbnail((th * 2, th))
        t = Image.new('RGB', (src.width + tw * 2 + 20, th + 22), 'white')
        t.paste(src, (0, 0)); t.paste(cur, (src.width + 6, 0)); t.paste(prop, (src.width + tw + 14, 0))
        ImageDraw.Draw(t).text((2, th + 3), '%s · %s%s' % (sr, (note or '')[:28], ' · ID' if group == 'idcard' else ''), fill=(0, 0, 0), font=F)
        tiles.append(t)

json.dump(props, open(OUT + '/proposals.json', 'w'), ensure_ascii=False, indent=1)
PER, TWID = 12, 700
for p in range(0, len(tiles), PER):
    chunk = tiles[p:p + PER]
    rows = (len(chunk) + 1) // 2
    pg = Image.new('RGB', (TWID * 2 + 10, rows * (chunk[0].height + 8)), (200, 200, 200))
    for i, t in enumerate(chunk):
        tt = t if t.width <= TWID else t.resize((TWID, int(t.height * TWID / t.width)))
        pg.paste(tt, ((i % 2) * (TWID + 10), (i // 2) * (chunk[0].height + 8)))
    pg.save('%s/p%d.jpg' % (OUT, p // PER + 1), quality=82)
nf = [k for k, v in props.items() if not v['fit']]
print('เสนอ', len(props), 'แผ่น · ไม่เจอหน้า', len(nf), nf, '· หน้า', (len(tiles) + PER - 1) // PER)
