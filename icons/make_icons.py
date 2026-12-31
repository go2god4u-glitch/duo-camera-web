"""앱 아이콘 PNG 생성. 실행: python3 icons/make_icons.py (Pillow 필요)"""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent
SS = 4  # 계단 현상 방지용 확대 배율


def draw(size):
    n = size * SS
    img = Image.new("RGB", (n, n), (0, 0, 0))
    d = ImageDraw.Draw(img)
    p = lambda v: v * n / 100

    def circle(cx, cy, r, fill):
        d.ellipse([p(cx - r), p(cy - r), p(cx + r), p(cy + r)], fill=fill)

    # 본체는 가운데 80% 안에 두어 maskable 로도 잘리지 않게 한다
    d.rounded_rectangle([p(37), p(25), p(63), p(42)], p(5), fill=(242, 242, 247))
    d.rounded_rectangle([p(17), p(33), p(83), p(74)], p(9), fill=(242, 242, 247))
    circle(50, 53.5, 16.5, (20, 20, 22))
    circle(50, 53.5, 12.5, (255, 204, 0))
    circle(50, 53.5, 8.5, (20, 20, 22))
    circle(46.5, 50, 2.4, (242, 242, 247))
    circle(74, 42, 2.6, (255, 69, 58))
    return img.resize((size, size), Image.LANCZOS)


for name, size in (("icon-192", 192), ("icon-512", 512), ("apple-touch-icon", 180)):
    draw(size).save(OUT / f"{name}.png", optimize=True)
