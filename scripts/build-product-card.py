#!/usr/bin/env python3
"""Build the outreach product card from the JoySky capabilities PDF.

Usage:
  python3 scripts/build-product-card.py
"""
from pathlib import Path
import subprocess
import tempfile

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
PDF = ROOT / "public" / "mail-assets" / "JoySky_Capabilities.pdf"
OUT = ROOT / "public" / "mail-assets" / "joysky-selected-components.jpg"

# pdfimages order after the hero photo: SELECTED COMPONENTS, left to right, top to bottom.
LABELS = [
    "Grooved rings",
    "Threaded fittings",
    "Milled housings",
    "Sleeves & bushings",
    "Mounting plates",
    "Multi-port blocks",
    "Plastic components",
    "Threaded parts in section",
]

WIDTH = 600
SCALE = 2
BG = (248, 249, 253)
BLUE = (27, 112, 164)
INK = (16, 28, 46)
LABEL = (28, 36, 48)
FONT_REG = "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"
FONT_BOLD = "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"


def extract_component_photos(tmpdir: Path):
    prefix = tmpdir / "img"
    subprocess.run(["pdfimages", "-j", str(PDF), str(prefix)], check=True)
    photos = []
    for index in range(1, 9):
        path = tmpdir / f"img-{index:03d}.jpg"
        if not path.exists():
            raise SystemExit(f"missing PDF image {path.name}")
        photos.append(Image.open(path).convert("RGB"))
    return photos


def fit_cover(image: Image.Image, width: int, height: int) -> Image.Image:
    scale = max(width / image.width, height / image.height)
    resized = image.resize((max(1, round(image.width * scale)), max(1, round(image.height * scale))), Image.Resampling.LANCZOS)
    left = max(0, (resized.width - width) // 2)
    top = max(0, (resized.height - height) // 2)
    return resized.crop((left, top, left + width, top + height))


def draw_spaced(draw: ImageDraw.ImageDraw, text: str, xy, font, fill, tracking: int):
    x, y = xy
    for char in text:
        draw.text((x, y), char, font=font, fill=fill)
        x += draw.textlength(char, font=font) + tracking
    return x


def build_card(photos):
    width = WIDTH * SCALE
    pad = 28 * SCALE
    gap = 10 * SCALE
    cols = 4
    photo_w = (width - pad * 2 - gap * (cols - 1)) // cols
    photo_h = round(photo_w * 0.72)
    label_h = 28 * SCALE
    row_gap = 16 * SCALE
    header_h = 108 * SCALE
    height = header_h + (photo_h + label_h) * 2 + row_gap + pad
    card = Image.new("RGB", (width, height), BG)
    draw = ImageDraw.Draw(card)

    eyebrow = ImageFont.truetype(FONT_REG, 11 * SCALE)
    heading = ImageFont.truetype(FONT_BOLD, 28 * SCALE)
    label_font = ImageFont.truetype(FONT_REG, 12 * SCALE)

    rule_y = 34 * SCALE
    draw.line((pad, rule_y, pad + 28 * SCALE, rule_y), fill=BLUE, width=2 * SCALE)
    draw_spaced(draw, "JOYSKY PRECISION", (pad + 36 * SCALE, 26 * SCALE), eyebrow, BLUE, 1.4 * SCALE)
    right = "KAOHSIUNG, TAIWAN"
    right_w = sum(draw.textlength(ch, font=eyebrow) + 1.4 * SCALE for ch in right) - 1.4 * SCALE
    draw_spaced(draw, right, (width - pad - right_w, 26 * SCALE), eyebrow, BLUE, 1.4 * SCALE)
    draw.text((pad, 54 * SCALE), "Looking for a second source?", font=heading, fill=INK)

    for index, (photo, label) in enumerate(zip(photos, LABELS)):
        col = index % cols
        row = index // cols
        x = pad + col * (photo_w + gap)
        y = header_h + row * (photo_h + label_h + row_gap)
        card.paste(fit_cover(photo, photo_w, photo_h), (x, y))
        label_w = draw.textlength(label, font=label_font)
        draw.text((x + (photo_w - label_w) / 2, y + photo_h + 8 * SCALE), label, font=label_font, fill=LABEL)

    return card.resize((WIDTH, round(height / SCALE)), Image.Resampling.LANCZOS)


def main():
    if not PDF.exists():
        raise SystemExit(f"missing {PDF}")
    with tempfile.TemporaryDirectory() as tmp:
        photos = extract_component_photos(Path(tmp))
        card = build_card(photos)
        OUT.parent.mkdir(parents=True, exist_ok=True)
        quality = 86
        card.save(OUT, "JPEG", quality=quality, optimize=True, progressive=True)
        while OUT.stat().st_size > 300 * 1024 and quality > 70:
            quality -= 4
            card.save(OUT, "JPEG", quality=quality, optimize=True, progressive=True)
    print(f"{OUT} {card.size[0]}x{card.size[1]} {OUT.stat().st_size} bytes")


if __name__ == "__main__":
    main()
