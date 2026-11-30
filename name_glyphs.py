# -*- coding: utf-8 -*-
"""สร้างภาพ "ชื่อบนบิบ" (ต่อท้ายคำว่า EMS) แทนเลขรัน — กลุ่ม Influencer (17 ก.ย. 2026)
วิธีเดียวกับ dg_build.py: ฟอนต์ Kanit-Medium ขนาดเดียวกับชุดตัวเลขของสีนั้น · ความสูงตัวพิมพ์ใหญ่ชิดเส้นบนของ E ในเทมเพลต
เว้นวรรค 1 ช่องหลัง EMS · ถ้ายาวเกินขอบขวา (เหลือน้อยกว่า MARGIN) ย่อขนาดลงจนพอดี
รัน: python3 name_glyphs.py <list.json> <assets_dir>     list = [{"serial":"11561","name":"RUN CLUB","key":"10K"}, ...]
เขียน <assets_dir>/names/<serial>.png + .json  (stamp.js อ่านเมื่อแผ่นมี bib_name)
"""
import json, math, os, sys
from PIL import Image, ImageDraw, ImageFont

APP = os.environ.get('APP_DIR', os.path.dirname(os.path.abspath(__file__)))
FONT = os.environ.get('NAME_FONT', APP + '/assets/fonts/Kanit-Medium.ttf')
PAD = 3
COLOR = (236, 33, 42, 255)      # แดงฐานเดียวกับ digits — stamp.js ย้อมสีต่อตามระยะ
SHEET_W = 1748
MARGIN = 17                     # เหลือห่างขอบกระดาษขั้นต่ำ ~1.4 มม. (เท่า BIB ตัวเลขที่ยาวสุดตอนนี้)

items = json.load(open(sys.argv[1], encoding='utf-8'))
assets = sys.argv[2]
meta = json.load(open(os.path.join(APP, 'assets', 'assets.json'), encoding='utf-8'))
ser = meta['serial']
SETS = {'red': ser['fontSize'], 'big': ser['big']['fontSize']}
os.makedirs(os.path.join(assets, 'names'), exist_ok=True)
report = []
for it in items:
    text = it['name']
    base = SETS['red'] if it['key'] in ('10K', '10K (Team)') else SETS['big']
    size = base
    shift = 0
    while True:
        font = ImageFont.truetype(FONT, size)
        space = font.getlength(' ')
        width = font.getlength(text)
        start_x = it.get('startX', ser['startX'])   # หน้า /demo พิมพ์ตัวหนังสือเองเริ่มที่ตำแหน่งคำว่า EMS (ไม่มี EMS นำ)
        space = 0 if it.get('noSpace') else space
        end = start_x + space + width
        if end <= SHEET_W - MARGIN:
            break
        if it.get('shiftEms'):
            # คงขนาดปกติ แล้วเลื่อนคำว่า EMS + ชื่อ ไปทางซ้ายแทนการย่อ (stamp.js อ่าน emsShift)
            shift = int(math.floor((SHEET_W - MARGIN) - end))
            end += shift
            break
        if size <= base * 0.6:
            break
        size = round(size - 0.5, 1)
    bb = font.getbbox(text)
    H_top = font.getbbox('H')[1]
    top = min(bb[1], H_top)
    bot = max(bb[3], font.getbbox('Hg')[3])
    w = int(math.ceil(max(width, bb[2]))) + PAD * 2
    h = bot - top + PAD * 2
    img = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    ImageDraw.Draw(img).text((PAD, PAD - top), text, font=font, fill=COLOR)
    img.save(os.path.join(assets, 'names', it['serial'] + '.png'))
    info = {'text': text, 'size': size, 'baseSize': base, 'dx': round(space, 1), 'inkTop': PAD + (H_top - top), 'padX': PAD,
            'w': w, 'h': h, 'end': round(end, 1)}
    if shift:
        info['emsShift'] = shift
    json.dump(info, open(os.path.join(assets, 'names', it['serial'] + '.json'), 'w', encoding='utf-8'), ensure_ascii=False)
    report.append((it['serial'], text, it['key'], size, base, round(SHEET_W - end), round((SHEET_W - end) / SHEET_W * 148, 1)))
for r in sorted(report, key=lambda x: x[5]):
    print('%s %-12s %-4s ขนาด %.1f%s · ห่างขอบขวา %d px (%.1f มม.)' % (r[0], r[1], r[2], r[3], '' if r[3] == r[4] else ' (ย่อจาก %.1f)' % r[4], r[5], r[6]))
