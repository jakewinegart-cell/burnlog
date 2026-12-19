#!/usr/bin/env python3
"""Generate treadmill / Peloton summary screenshots for OCR verification."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parent.parent / 'fixtures'
OUT.mkdir(exist_ok=True)

def font(size, bold=False):
    candidates = [
        '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf' if bold else '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
        '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf' if bold else '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
    ]
    for p in candidates:
        if Path(p).exists():
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()

def card(path, bg, fg, accent, title, rows, subtitle=None):
    w, h = 720, 1100
    im = Image.new('RGB', (w, h), bg)
    d = ImageDraw.Draw(im)
    d.text((40, 40), title, fill=accent, font=font(42, True))
    if subtitle:
        d.text((40, 100), subtitle, fill=fg, font=font(26))
    y = 170
    for label, value in rows:
        d.text((48, y), label, fill=accent, font=font(22, True))
        d.text((48, y + 32), value, fill=fg, font=font(40, True))
        y += 100
    im.save(path)
    print('wrote', path)

card(OUT / 'treadmill_summary.png', '#10141c', '#f4f7fb', '#7dd3fc', 'WORKOUT SUMMARY', [
    ('TIME', '32:15'),
    ('DISTANCE', '3.42 MI'),
    ('CALORIES', '387'),
    ('AVG SPEED', '6.4 MPH'),
    ('AVG PACE', '9:22'),
    ('INCLINE', '1.5%'),
    ('AVG HR', '142'),
], 'Treadmill')

card(OUT / 'peloton_bike_summary.png', '#0b0b0d', '#ffffff', '#ff2d2d', 'Peloton', [
    ('DURATION', '30:00'),
    ('TOTAL OUTPUT', '312 kJ'),
    ('DISTANCE', '8.21 mi'),
    ('CALORIES', '425'),
    ('AVG OUTPUT', '173 watts'),
    ('AVG CADENCE', '82 rpm'),
    ('AVG RESISTANCE', '42%'),
], '30 min Pop Ride')

card(OUT / 'peloton_tread_summary.png', '#111111', '#ffffff', '#ff2d2d', 'Peloton Tread', [
    ('DURATION', '20:00'),
    ('DISTANCE', '2.15 mi'),
    ('CALORIES', '298'),
    ('AVG PACE', '9:18'),
    ('AVG SPEED', '6.5 mph'),
    ('AVG INCLINE', '1.2%'),
    ('ELEVATION', '48 ft'),
], '20 min Run')

# Unreadable: noise / near-blank
noise = Image.new('RGB', (640, 480), '#222')
nd = ImageDraw.Draw(noise)
nd.text((40, 200), '...', fill='#333', font=font(20))
noise.save(OUT / 'unreadable_summary.png')
print('wrote', OUT / 'unreadable_summary.png')
