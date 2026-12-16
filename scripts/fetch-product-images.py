#!/usr/bin/env python3
"""
Fetch and extract product photos for all items in src/data/bazaar.json
from primary official sources (People Tree Shopify catalog & Shapla Neer PDFs).

Usage:
  uv run --with pymupdf --with pillow python scripts/fetch-product-images.py
"""

from __future__ import annotations

import io
import json
import os
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

import pymupdf
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
CATALOG_PATH = ROOT / "src" / "data" / "bazaar.json"
OUT_DIR = ROOT / "public" / "product-images"

MAX_SIZE = 1200
MIN_SIZE = 640
JPEG_QUALITY = 90
USER_UPLOADED_CODES = {
    "39720", "43124", "43125", "14089", "14090", "39091", "06487", "39147",
    "36100", "06498", "39708", "39707", "39140", "15123", "39149", "30120", "39118",
}

PDF_SOURCES = {
    "2025winter": "https://shaplaneer.org/wp/wp-content/uploads/2025/11/craftlink_2025winter_catalogue.pdf",
    "2025summer": "https://shaplaneer.org/wp/wp-content/uploads/2025/05/craftlink_2025summer_catalogue.pdf",
    "2024winter": "https://shaplaneer.org/wp/wp-content/uploads/2024/11/craftlink_2024winter_catalogue.pdf",
    "2024summer": "https://shaplaneer.org/wp/wp-content/uploads/2024/05/craftlink_2024summer_catalogue.pdf",
    "2022winter": "https://shaplaneer.org/wp/wp-content/uploads/2022/11/craftlink_2022winter_catalogue.pdf",
    "2021winter": "https://www.shaplaneer.org/wp/wp-content/uploads/2021/11/craftlink_2021win_cataglogue.pdf",
}

# Verified official People Tree Shopify CDN image URLs for all 23 items (0 requests to rate-limited products.json)
PT_CDN_URLS = {
    "407011": "https://cdn.shopify.com/s/files/1/0867/6212/7658/files/407001-0_45ec5ded-3ac8-43c4-8776-b31810650525.jpg?v=1753427386",
    "407210": "https://cdn.shopify.com/s/files/1/0867/6212/7658/files/407201-0_54359b1a-6303-4732-a58c-e173aa2766bc.jpg?v=1753427386",
    "407410": "https://cdn.shopify.com/s/files/1/0867/6212/7658/files/407401-0_14aa0adf-162d-42a1-aa63-ef055a3682ad.jpg?v=1753427386",
    "407612": "https://cdn.shopify.com/s/files/1/0867/6212/7658/files/yokan_coffee_2.jpg?v=1782446321",
    "402729": "https://cdn.shopify.com/s/files/1/0867/6212/7658/files/402706.jpg?v=1738893432",
    "402820": "https://cdn.shopify.com/s/files/1/0867/6212/7658/files/402605.jpg?v=1738893588",
    "403234": "https://cdn.shopify.com/s/files/1/0867/6212/7658/files/403216_b270232f-0336-406c-9c43-4e5f4ec9f9bb.jpg?v=1757331500",
    "400189": "https://cdn.shopify.com/s/files/1/0867/6212/7658/files/400153_08293d38-2d25-4849-a7c2-0b74e4f8f94f.jpg?v=1717504203",
    "406058": "https://cdn.shopify.com/s/files/1/0867/6212/7658/files/400077.jpg?v=1717504203",
    "400291": "https://cdn.shopify.com/s/files/1/0867/6212/7658/files/400249.jpg?v=1717504203",
    "078751": "https://cdn.shopify.com/s/files/1/0867/6212/7658/files/78651-0.jpg?v=1796006742",
    "078752": "https://cdn.shopify.com/s/files/1/0867/6212/7658/files/78752-0.jpg?v=1796006492",
    "078753": "https://cdn.shopify.com/s/files/1/0867/6212/7658/files/78652-0.jpg?v=1796005969",
    "078754": "https://cdn.shopify.com/s/files/1/0867/6212/7658/files/78653-0.jpg?v=1796007241",
    "078755": "https://cdn.shopify.com/s/files/1/0867/6212/7658/files/78654-0.jpg?v=1796007355",
    "078756": "https://cdn.shopify.com/s/files/1/0867/6212/7658/files/78655-0.jpg?v=1796007568",
    "078757": "https://cdn.shopify.com/s/files/1/0867/6212/7658/files/78656-0.jpg?v=1796007651",
    "078758": "https://cdn.shopify.com/s/files/1/0867/6212/7658/files/78657-0.jpg?v=1796007839",
    "078760": "https://cdn.shopify.com/s/files/1/0867/6212/7658/files/78659-0.jpg?v=1796008012",
    "078761": "https://cdn.shopify.com/s/files/1/0867/6212/7658/files/78660-0.jpg?v=1796009398",
    "078763": "https://cdn.shopify.com/s/files/1/0867/6212/7658/files/78662-0_26adf70a-4897-4e8b-87a2-b462462d0110.jpg?v=1766710455",
    "078764": "https://cdn.shopify.com/s/files/1/0867/6212/7658/files/78663-0_64bf6308-da84-4dcf-8869-8f196eecce3d.jpg?v=1766710455",
    "078773": "https://cdn.shopify.com/s/files/1/0867/6212/7658/files/78673-0_0f146401-3719-4c89-bfd0-abec410c2edb.jpg?v=1759991515",
}

# Shapla Neer exact extraction recipes from official PDFs
# mode "xref": extract embedded image + smask (optional sub-crop (left, top, right, bottom) in pixels, rotate degrees)
# mode "clip": render page clip rect (x0, y0, x1, y1) at 300 DPI
SN_RECIPES = {
    "08316": {"pdf": "2025winter", "pno": 5, "mode": "xref", "idx": 15},
    "08303": {"pdf": "2025winter", "pno": 5, "mode": "xref", "idx": 2},
    "08369": {"pdf": "2025winter", "pno": 5, "mode": "xref", "idx": 0},
    "39127": {
        "pdf": "2025summer",
        "pno": 3,
        "mode": "xref",
        "idx": 6,
        "erase_polys": [[(0.0, 0.0), (0.51, 0.0), (0.51, 0.39), (0.50, 0.56), (0.46, 0.86), (0.45, 1.0), (0.0, 1.0)]],
        "auto_trim_pad": 0.08,
    },
    "39129": {
        "pdf": "2025summer",
        "pno": 3,
        "mode": "xref",
        "idx": 7,
        "erase_polys": [[(0.52, 0.0), (1.0, 0.0), (1.0, 1.0), (0.465, 1.0), (0.470, 0.85), (0.485, 0.40), (0.52, 0.36)]],
        "auto_trim_pad": 0.08,
    },
    "39037": {"pdf": "2025summer", "pno": 3, "mode": "xref", "idx": 27},
    "39038": {"pdf": "2025summer", "pno": 3, "mode": "xref", "idx": 26},
    "39091": {"pdf": "2024winter", "pno": 4, "mode": "xref", "idx": 151, "crop_frac": (0.08, 0.25, 0.54, 0.84)},
    "06487": {"pdf": "2024winter", "pno": 4, "mode": "xref", "idx": 151, "crop_frac": (0.43, 0.26, 0.90, 0.80)},
    "06498": {"pdf": "2025winter", "pno": 3, "mode": "xref", "idx": 18},
    "36100": {"pdf": "2025winter", "pno": 3, "mode": "xref", "idx": 7},
    "39147": {"pdf": "2025winter", "pno": 2, "mode": "xref", "idx": 14},
    "09320": {"pdf": "2022winter", "pno": 1, "mode": "xref", "idx": 9},
    "09322": {"pdf": "2022winter", "pno": 1, "mode": "xref", "idx": 11},
    "09323": {"pdf": "2022winter", "pno": 1, "mode": "xref", "idx": 13},
    "39112": {"pdf": "2025winter", "pno": 3, "mode": "xref", "idx": 13, "smask_component": (0.60, 0.55), "auto_trim_pad": 0.08},
    "39113": {"pdf": "2025winter", "pno": 3, "mode": "xref", "idx": 13, "smask_component": (0.45, 0.35), "auto_trim_pad": 0.08},
    "14089": {"pdf": "2024winter", "pno": 4, "mode": "xref", "idx": 64, "crop_frac": (0.64, 0.55, 0.96, 0.96)},
    "14090": {"pdf": "2021winter", "pno": 4, "mode": "xref", "idx": 31, "crop_frac": (0.0, 0.44, 1.0, 1.0), "pad_white": 0.08},
    "15123": {"pdf": "2025summer", "pno": 5, "mode": "xref", "idx": 10, "crop_frac": (0.33, 0.18, 0.65, 0.90)},
    "39140": {"pdf": "2025summer", "pno": 5, "mode": "xref", "idx": 10, "crop_frac": (0.03, 0.20, 0.36, 0.92)},
    "39149": {"pdf": "2025summer", "pno": 5, "mode": "xref", "idx": 10, "crop_frac": (0.62, 0.18, 0.95, 0.90)},
    "39100": {"pdf": "2025summer", "pno": 4, "mode": "xref", "idx": 7},
    "30120": {"pdf": "2025winter", "pno": 2, "mode": "xref", "idx": 1, "crop_frac": (0.01, 0.20, 0.49, 0.88)},
    "39118": {"pdf": "2025winter", "pno": 2, "mode": "xref", "idx": 1, "crop_frac": (0.40, 0.20, 0.69, 0.90)},
    "39708": {"pdf": "2025winter", "pno": 4, "mode": "xref", "idx": 42, "crop_frac": (0.02, 0.22, 0.36, 0.92)},
    "39707": {"pdf": "2025winter", "pno": 4, "mode": "xref", "idx": 42, "crop_frac": (0.60, 0.24, 0.98, 0.94)},
    "17114": {"pdf": "2025summer", "pno": 4, "mode": "xref", "idx": 16},
    "17115": {"pdf": "2025summer", "pno": 4, "mode": "xref", "idx": 15},
    "17158": {"pdf": "2022winter", "pno": 2, "mode": "xref", "idx": 23, "crop_frac": (0.26, 0.20, 0.58, 0.62)},
    "17159": {"pdf": "2022winter", "pno": 2, "mode": "xref", "idx": 23, "crop_frac": (0.45, 0.16, 0.77, 0.54)},
}


def save_optimized_jpeg(img: Image.Image, dest: Path) -> None:
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        bg = Image.new("RGB", img.size, (255, 255, 255))
        rgba = img.convert("RGBA")
        bg.paste(rgba, mask=rgba.split()[3])
        rgb = bg
    else:
        rgb = img.convert("RGB")

    # High-resolution output: upscale smaller catalog cutouts cleanly with gentle unsharp mask,
    # and preserve sharp detail up to MAX_SIZE (1200px) with 4:4:4 chroma subsampling=0.
    w, h = rgb.size
    if max(w, h) < MIN_SIZE:
        scale = MIN_SIZE / max(w, h)
        rgb = rgb.resize((round(w * scale), round(h * scale)), Image.Resampling.LANCZOS)
        if scale > 1.15:
            rgb = rgb.filter(ImageFilter.UnsharpMask(radius=1.0, percent=70, threshold=3))
    elif max(w, h) > MAX_SIZE:
        rgb.thumbnail((MAX_SIZE, MAX_SIZE), Image.Resampling.LANCZOS)

    dest.parent.mkdir(parents=True, exist_ok=True)
    rgb.save(dest, format="JPEG", quality=JPEG_QUALITY, subsampling=0, optimize=True)


def extract_pdf_image(doc: pymupdf.Document, pno: int, recipe: dict) -> Image.Image:
    page = doc[pno - 1]
    if recipe.get("mode") == "clip":
        pix = page.get_pixmap(clip=pymupdf.Rect(*recipe["rect"]), dpi=300)
        return Image.frombytes("RGB", (pix.width, pix.height), pix.samples)

    infos = page.get_image_info(xrefs=True)
    info = infos[recipe["idx"]]
    xref = info["xref"]
    raw_info = doc.extract_image(xref)
    smask = raw_info.get("smask", 0) or 0

    pix = pymupdf.Pixmap(doc, xref)
    if pix.colorspace and pix.colorspace.n != 3:
        pix = pymupdf.Pixmap(pymupdf.csRGB, pix)
    if pix.alpha:
        pix = pymupdf.Pixmap(pymupdf.csRGB, pix)

    pil_img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
    if smask:
        m_pix = pymupdf.Pixmap(doc, smask)
        if m_pix.colorspace and m_pix.colorspace.n != 1:
            m_pix = pymupdf.Pixmap(pymupdf.csGRAY, m_pix)
        m_img = Image.frombytes("L", (m_pix.width, m_pix.height), m_pix.samples)
        if m_img.size != pil_img.size:
            m_img = m_img.resize(pil_img.size, Image.Resampling.BILINEAR)
        pil_img = pil_img.convert("RGBA")
        pil_img.putalpha(m_img)

    if "erase_polys" in recipe:
        pil_img = pil_img.convert("RGBA")
        w, h = pil_img.size
        alpha = pil_img.split()[3]
        draw = ImageDraw.Draw(alpha)
        for poly in recipe["erase_polys"]:
            pts = [(round(px * w), round(py * h)) for px, py in poly]
            draw.polygon(pts, fill=0)
        pil_img.putalpha(alpha)

    if "smask_component" in recipe:
        pil_img = pil_img.convert("RGBA")
        w, h = pil_img.size
        alpha = pil_img.split()[3]
        apix = alpha.load()
        tx, ty = round(recipe["smask_component"][0] * w), round(recipe["smask_component"][1] * h)
        # Find nearest opaque pixel to seed BFS
        seed = None
        best_d2 = 10**12
        for y in range(h):
            for x in range(w):
                if apix[x, y] > 15:
                    d2 = (x - tx) ** 2 + (y - ty) ** 2
                    if d2 < best_d2:
                        best_d2 = d2
                        seed = (x, y)
        if seed is not None:
            visited = bytearray(w * h)
            stack = [seed]
            visited[seed[1] * w + seed[0]] = 1
            while stack:
                cx, cy = stack.pop()
                for ny in (cy - 1, cy, cy + 1):
                    if ny < 0 or ny >= h:
                        continue
                    row_off = ny * w
                    for nx in (cx - 1, cx, cx + 1):
                        if nx < 0 or nx >= w:
                            continue
                        idx_px = row_off + nx
                        if not visited[idx_px] and apix[nx, ny] > 15:
                            visited[idx_px] = 1
                            stack.append((nx, ny))
            new_alpha = Image.new("L", (w, h), 0)
            napix = new_alpha.load()
            for y in range(h):
                row_off = y * w
                for x in range(w):
                    if visited[row_off + x]:
                        napix[x, y] = apix[x, y]
            pil_img.putalpha(new_alpha)

    if "auto_trim_pad" in recipe:
        pil_img = pil_img.convert("RGBA")
        bbox = pil_img.split()[3].getbbox()
        if bbox:
            cropped = pil_img.crop(bbox)
            cw, ch = cropped.size
            pad = max(6, round(max(cw, ch) * float(recipe["auto_trim_pad"])))
            canvas = Image.new("RGBA", (cw + pad * 2, ch + pad * 2), (255, 255, 255, 0))
            canvas.paste(cropped, (pad, pad))
            pil_img = canvas

    if "crop_frac" in recipe:
        lx, ty, rx, by = recipe["crop_frac"]
        w, h = pil_img.size
        pil_img = pil_img.crop((round(lx * w), round(ty * h), round(rx * w), round(by * h)))

    if "pad_white" in recipe:
        if pil_img.mode in ("RGBA", "LA") or (pil_img.mode == "P" and "transparency" in pil_img.info):
            bg = Image.new("RGB", pil_img.size, (255, 255, 255))
            rgba = pil_img.convert("RGBA")
            bg.paste(rgba, mask=rgba.split()[3])
            rgb = bg
        else:
            rgb = pil_img.convert("RGB")
        cw, ch = rgb.size
        pad = max(6, round(max(cw, ch) * float(recipe["pad_white"])))
        canvas = Image.new("RGB", (cw + pad * 2, ch + pad * 2), (255, 255, 255))
        canvas.paste(rgb, (pad, pad))
        pil_img = canvas

    return pil_img


def fetch_bytes(url: str, timeout: int = 25, retries: int = 3) -> bytes:
    ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"
    for attempt in range(retries):
        req = urllib.request.Request(url, headers={"User-Agent": ua})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except urllib.error.HTTPError as exc:
            if exc.code == 429 and attempt < retries - 1:
                ra_raw = exc.headers.get("Retry-After")
                wait_sec = (int(ra_raw) if ra_raw and ra_raw.isdigit() else 62) + 2
                print(f"[RATE LIMIT] 429 from {url}; sleeping {wait_sec}s before retry...")
                time.sleep(wait_sec)
                continue
            if exc.code == 503 and attempt < retries - 1:
                time.sleep(3 * (attempt + 1))
                continue
            raise


def fetch_people_tree_images(pt_items: list[dict], cache_dir: Path) -> dict[str, Path]:
    img_cache_dir = cache_dir / "pt_img_cache"
    img_cache_dir.mkdir(parents=True, exist_ok=True)
    saved: dict[str, Path] = {}
    force_pt = bool(os.environ.get("FTB_FORCE_PT"))

    for item in pt_items:
        code = item["code"]
        img_url = PT_CDN_URLS.get(code)
        if not img_url:
            print(f"[PT MISS] {code} {item['name']}")
            continue

        dest = OUT_DIR / f"{code}.jpg"
        if dest.exists() and not force_pt:
            saved[code] = dest
            print(f"[PT CACHE] {code} -> {dest.name} ({dest.stat().st_size}B)")
            continue

        fetch_url = img_url
        raw_cache = img_cache_dir / f"{code}.full.bin"
        if raw_cache.exists() and not force_pt:
            raw_bytes = raw_cache.read_bytes()
        else:
            raw_bytes = fetch_bytes(fetch_url)
            raw_cache.write_bytes(raw_bytes)
            time.sleep(0.1)

        pil = Image.open(io.BytesIO(raw_bytes))
        save_optimized_jpeg(pil, dest)
        saved[code] = dest
        print(f"[PT OK]   {code} -> {dest.name} ({dest.stat().st_size}B)")

    return saved


def fetch_shapla_neer_images(sn_items: list[dict], pdf_cache_dir: Path) -> dict[str, Path]:
    docs: dict[str, pymupdf.Document] = {}
    pdf_cache_dir.mkdir(parents=True, exist_ok=True)
    for tag, url in PDF_SOURCES.items():
        local_pdf = pdf_cache_dir / f"{tag}.pdf"
        if not local_pdf.exists():
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            local_pdf.write_bytes(urllib.request.urlopen(req, timeout=30).read())
        docs[tag] = pymupdf.open(local_pdf)

    saved: dict[str, Path] = {}
    for item in sn_items:
        code = item["code"]
        recipe = SN_RECIPES.get(code)
        if not recipe:
            print(f"[SN SKIP] {code} {item['name']} (not in public PDF catalog)")
            continue
        pil = extract_pdf_image(docs[recipe["pdf"]], recipe["pno"], recipe)
        dest = OUT_DIR / f"{code}.jpg"
        save_optimized_jpeg(pil, dest)
        saved[code] = dest
        print(f"[SN OK]   {code} -> {dest.name} ({dest.stat().st_size}B)")

    return saved


def _load_jp_font(size: int = 12) -> ImageFont.ImageFont | ImageFont.FreeTypeFont:
    for fp in [
        r"C:\Windows\Fonts\YuGothM.ttc",
        r"C:\Windows\Fonts\meiryo.ttc",
        r"C:\Windows\Fonts\msgothic.ttc",
    ]:
        if os.path.exists(fp):
            try:
                return ImageFont.truetype(fp, size=size)
            except Exception:
                pass
    return ImageFont.load_default()


def build_contact_sheet(items: list[dict], out_path: Path, cols: int = 5) -> None:
    cell_w, cell_h = 220, 240
    rows = (len(items) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * cell_w, max(1, rows) * cell_h), (248, 250, 252))
    draw = ImageDraw.Draw(sheet)
    font_bold = _load_jp_font(12)
    font_small = _load_jp_font(11)

    for idx, it in enumerate(items):
        r, c = divmod(idx, cols)
        x0, y0 = c * cell_w, r * cell_h
        draw.rectangle([x0 + 4, y0 + 4, x0 + cell_w - 4, y0 + cell_h - 4], fill=(255, 255, 255), outline=(203, 213, 225))
        img_file = OUT_DIR / f"{it['code']}.jpg"
        if img_file.exists():
            im = Image.open(img_file)
            im.thumbnail((cell_w - 20, cell_h - 68), Image.Resampling.LANCZOS)
            px = x0 + (cell_w - im.width) // 2
            py = y0 + 8 + (cell_h - 68 - im.height) // 2
            sheet.paste(im, (px, py))
        else:
            draw.text((x0 + 60, y0 + 75), "NO IMAGE", fill=(220, 38, 38), font=font_bold)
        label1 = f"{it['code']} ({it.get('price', '')}円)"
        label2 = it["name"][:16]
        label3 = it["name"][16:32]
        draw.text((x0 + 10, y0 + cell_h - 54), label1, fill=(15, 23, 42), font=font_bold)
        draw.text((x0 + 10, y0 + cell_h - 38), label2, fill=(51, 65, 85), font=font_small)
        if label3:
            draw.text((x0 + 10, y0 + cell_h - 22), label3, fill=(51, 65, 85), font=font_small)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path, format="PNG")
    print("Contact sheet saved:", out_path)


def main() -> None:
    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    pt_items = [p for p in catalog if p["company"] == "People Tree"]
    sn_items = [p for p in catalog if p["company"] == "シャプラニール"]

    cache_env = os.environ.get("FTB_PDF_CACHE")
    scratch_pdfs = Path(cache_env) if cache_env else Path(tempfile.gettempdir()) / "ftb-pdfs"
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    sn_saved = fetch_shapla_neer_images(sn_items, scratch_pdfs)
    pt_saved = fetch_people_tree_images(pt_items, scratch_pdfs)

    # Update bazaar.json "image" fields accurately while preserving user-provided high-res photos
    all_saved = {**pt_saved, **sn_saved}
    for code in USER_UPLOADED_CODES:
        up_file = OUT_DIR / f"{code}.jpg"
        if up_file.exists():
            all_saved[code] = up_file
    for item in catalog:
        code = item["code"]
        if code in all_saved:
            item["image"] = f"product-images/{code}.jpg"
        else:
            item.pop("image", None)

    CATALOG_PATH.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Updated {CATALOG_PATH}: {len(all_saved)} / {len(catalog)} items have real photos.")

    if os.environ.get("FTB_CONTACT_DIR"):
        cdir = Path(os.environ["FTB_CONTACT_DIR"])
        build_contact_sheet(pt_items, cdir / "contact_pt.png", cols=5)
        build_contact_sheet(sn_items, cdir / "contact_sn.png", cols=6)


if __name__ == "__main__":
    main()
