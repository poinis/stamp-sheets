# -*- coding: utf-8 -*-
"""Build a neutral demo template so the renderer runs without the client's artwork.

    python3 tools/make_demo_assets.py            (from the repo root, needs Pillow)

Writes assets/:
  overlay_a5.png       A5 @ 300 ppi (1748x2481), transparent photo windows, translucent bottom bar with a red "EMS" word
  digits/, digits_big/ serial glyphs (red) + their metrics in assets.json
  themes/gold.png      same block with filled side bands (the "promo" look)
  bands/band_*.png     177x354 side-band patterns for the /demo page
  assets.json          sheet + cell geometry, serial position, glyph metrics

The geometry is the production one (two 48x31 mm stamps per row, 4-up grid or 2 tall cells);
only the artwork is new. stamp.js expects exactly this layout.
"""
import json, os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
A = os.path.join(ROOT, 'assets')
FONT = os.path.join(A, 'fonts', 'Kanit-Medium.ttf')
W, H = 1748, 2481
RED = (236, 31, 40, 255)
GRAY = (167, 168, 171)

# ---- geometry (pixels at 300 ppi) ----
X0, X1, Y0, YM, Y1 = 307, 1441, 1618, 1972, 2326
STAMP_W, PHOTO_W, BAND_W = 567, 390, 177
cells = [{'x': X0 + c * STAMP_W, 'y': y, 'w': PHOTO_W, 'h': YM - Y0} for y in (Y0, YM) for c in (0, 1)]
cells_tall = [{'x': X0 + c * STAMP_W, 'y': Y0, 'w': PHOTO_W, 'h': Y1 - Y0} for c in (0, 1)]
SERIAL_TOP, START_X = 2372, 1349
BAR = (2345, 2466)


def font(size):
    return ImageFont.truetype(FONT, size)


def cap_box(f):
    """top/bottom of the ink of '0' relative to the draw origin"""
    l, t, r, b = f.getbbox('0')
    return t, b


def glyph_set(size, folder):
    f = font(size)
    top, bot = cap_box(f)
    os.makedirs(os.path.join(A, folder), exist_ok=True)
    meta, pad = {}, 3
    for ch in list('0123456789') + ['TH']:
        l, t, r, b = f.getbbox(ch)
        w, h = (r - l) + pad * 2, (bot - top) + pad * 2
        im = Image.new('RGBA', (w, h), (0, 0, 0, 0))
        ImageDraw.Draw(im).text((pad - l, pad - top), ch, font=f, fill=RED)
        im.save(os.path.join(A, folder, ch + '.png'))
        meta[ch] = {'w': w, 'h': h, 'adv': round(f.getlength(ch) + 4, 1), 'inkTop': pad, 'padX': pad}
    return meta


def perforate(d, x0, y0, x1, y1, r=5, step=17):
    for x in range(x0, x1 + 1, step):
        for y in (y0, y1):
            d.ellipse((x - r, y - r, x + r, y + r), fill=(255, 255, 255, 255))
    for y in range(y0, y1 + 1, step):
        for x in (x0, x1):
            d.ellipse((x - r, y - r, x + r, y + r), fill=(255, 255, 255, 255))


def band(color_a, color_b, label):
    im = Image.new('RGBA', (BAND_W, YM - Y0))
    px = im.load()
    for y in range(im.height):
        t = y / (im.height - 1)
        c = tuple(round(color_a[i] + (color_b[i] - color_a[i]) * t) for i in range(3)) + (255,)
        for x in range(im.width):
            px[x, y] = c
    txt = Image.new('RGBA', (im.height, im.width), (0, 0, 0, 0))
    ImageDraw.Draw(txt).text((im.height // 2, im.width // 2), label, font=font(54), fill=(255, 255, 255, 210), anchor='mm')
    im.alpha_composite(txt.rotate(90, expand=True))
    return im


def base_sheet(fill_bands):
    im = Image.new('RGBA', (W, H), (0, 0, 0, 0))   # stamp.js lays a white sheet underneath
    d = ImageDraw.Draw(im)
    # header
    d.rounded_rectangle((120, 150, W - 120, 1420), radius=48, fill=(244, 247, 250, 255))
    import math   # a stylised route line with start / finish markers
    pts = [(240 + i * 6.4, 1150 + 95 * math.sin(i / 32) - 40 * math.sin(i / 11)) for i in range(201)]
    d.line(pts, fill=(0, 150, 136, 255), width=16, joint='curve')
    for (x, y), c in ((pts[0], (20, 33, 61, 255)), (pts[-1], (236, 31, 40, 255))):
        d.ellipse((x - 26, y - 26, x + 26, y + 26), fill=c, outline=(255, 255, 255, 255), width=8)
    d.text((W // 2, 420), 'CITY FUN RUN', font=font(170), fill=(20, 33, 61, 255), anchor='mm')
    d.text((W // 2, 610), '2026', font=font(210), fill=(0, 150, 136, 255), anchor='mm')
    d.text((W // 2, 800), 'personal stamp sheet · demo template', font=font(62), fill=(90, 100, 115, 255), anchor='mm')
    # stamp block: windows + bands + perforation
    gold = band((214, 175, 84), (176, 132, 48), '2026')
    for c in cells:
        bx = c['x'] + PHOTO_W
        if fill_bands:
            im.alpha_composite(gold, (bx, c['y']))
        else:
            d.rectangle((bx, c['y'], bx + BAND_W - 1, c['y'] + c['h'] - 1), outline=(220, 222, 226, 255), width=2)
    for c in cells_tall:
        d.rectangle((c['x'], c['y'], c['x'] + c['w'] - 1, c['y'] + c['h'] - 1), fill=(0, 0, 0, 0))
    for y in (Y0, YM):
        for col in (0, 1):
            perforate(d, X0 + col * STAMP_W, y, X0 + (col + 1) * STAMP_W, y + (YM - Y0))
    for c in cells_tall:   # windows stay clear after the dots
        d.rectangle((c['x'] + 6, c['y'] + 6, c['x'] + c['w'] - 7, c['y'] + c['h'] - 7), fill=(0, 0, 0, 0))
    # bottom bar: same alpha in every row (stamp.js relies on that to erase/move the word)
    bar = Image.new('RGBA', (W, BAR[1] - BAR[0]))
    for x in range(W):
        a = 0 if x < 700 else round(150 * (x - 700) / (W - 700))
        for y in range(bar.height):
            bar.putpixel((x, y), GRAY + (a,))
    im.alpha_composite(bar, (0, BAR[0]))
    return im


def main():
    os.makedirs(os.path.join(A, 'themes'), exist_ok=True)
    os.makedirs(os.path.join(A, 'bands'), exist_ok=True)
    red = glyph_set(83, 'digits')
    big = glyph_set(88, 'digits_big')
    # the word "EMS", ink ends a few px before the first digit
    f = font(83)
    top, _ = cap_box(f)
    l, t, r, b = f.getbbox('EMS')
    ems_right = START_X - 7
    for name, bands in (('overlay_a5.png', False), (os.path.join('themes', 'gold.png'), True)):
        im = base_sheet(bands)
        ImageDraw.Draw(im).text((ems_right - r, SERIAL_TOP - top), 'EMS', font=f, fill=RED)
        im.save(os.path.join(A, name))
    for key, a, b in (('gold', (214, 175, 84), (176, 132, 48)), ('green', (98, 170, 120), (52, 120, 80)), ('blue', (96, 160, 220), (40, 100, 170))):
        band(a, b, '2026').save(os.path.join(A, 'bands', f'band_{key}.png'))
    meta = {
        'sheet': {'w': W, 'h': H},
        'block': {'x0': X0, 'y0': Y0, 'x1': X1, 'y1': Y1},
        'cells': cells, 'cellsTall': cells_tall,
        'serial': {'startX': START_X, 'topY': SERIAL_TOP, 'emsRight': ems_right, 'fontSize': 83, 'suffix': 'TH', 'glyphs': red,
                   'big': {'dir': 'digits_big', 'topY': SERIAL_TOP, 'fontSize': 88, 'glyphs': big}},
        'print': {'paper': 'A5'},
    }
    json.dump(meta, open(os.path.join(A, 'assets.json'), 'w'), indent=1)
    print('ok', A, 'EMS ink x', ems_right - (r - l), '..', ems_right)


if __name__ == '__main__':
    main()
