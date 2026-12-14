import fs from 'node:fs';
import path from 'node:path';
import JsBarcode from 'jsbarcode';
import { PNG } from 'pngjs';

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function makeCode128PngDataUri(code) {
  const barcode = {};
  JsBarcode(barcode, code, { format: 'CODE128' });
  const bars = barcode.encodings[0].data;
  const image = new PNG({ width: (bars.length + 24) * 3, height: 90 });
  image.data.fill(255);
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (bars[Math.floor(x / 3) - 12] !== '1') continue;
      const offset = (y * image.width + x) * 4;
      image.data.fill(0, offset, offset + 3);
    }
  }
  return `data:image/png;base64,${PNG.sync.write(image).toString('base64')}`;
}

function loadPhotoDataUri(relativeImagePath) {
  if (!relativeImagePath) return null;
  const absPath = path.resolve('public', relativeImagePath);
  if (!fs.existsSync(absPath)) return null;
  const buf = fs.readFileSync(absPath);
  return `data:image/jpeg;base64,${buf.toString('base64')}`;
}

const catalogPath = path.resolve('src/data/bazaar.json');
const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));

const cardsPerPage = 18; // A4 3 cols x 6 rows
const pages = [];
for (let i = 0; i < catalog.length; i += cardsPerPage) {
  pages.push(catalog.slice(i, i + cardsPerPage));
}

const sectionsHtml = pages
  .map((pageItems) => {
    const cardsHtml = pageItems
      .map((item) => {
        const photoUri = loadPhotoDataUri(item.image);
        const barcodeUri = makeCode128PngDataUri(item.code);
        const thumbHtml = photoUri
          ? `<img class="thumb" src="${photoUri}" alt="${escapeHtml(item.name)}">`
          : `<div class="thumb-empty">写真なし</div>`;
        return (
          `<article>` +
          `<div class="top">${thumbHtml}<div class="meta"><div class="name">${escapeHtml(item.name)}</div><div class="price">¥${Number(item.price).toLocaleString()}</div></div></div>` +
          `<img class="barcode" src="${barcodeUri}" alt="${escapeHtml(item.code)}">` +
          `<b>${escapeHtml(item.code)}</b>` +
          `</article>`
        );
      })
      .join('');
    return `<section>${cardsHtml}</section>`;
  })
  .join('');

const html =
  `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>店内用バーコード一覧（写真付き）</title>` +
  `<style>` +
  `@page{size:A4;margin:10mm}` +
  `body{margin:0;font:9pt/1.25 "Yu Gothic UI","Meiryo",sans-serif;color:#0f172a}` +
  `section{display:grid;grid-template-columns:repeat(3,1fr);gap:0;break-after:page;max-width:190mm;margin:auto}` +
  `section:last-child{break-after:auto}` +
  `article{border:1px dashed #94a3b8;height:44.5mm;box-sizing:border-box;padding:2mm;display:flex;flex-direction:column;justify-content:space-between;align-items:center;break-inside:avoid;background:#fff}` +
  `.top{display:flex;align-items:center;gap:2mm;width:100%;height:16mm}` +
  `.thumb{width:15mm;height:15mm;object-fit:contain;background:#fff;border:1px solid #e2e8f0;border-radius:1.5mm;flex-shrink:0}` +
  `.thumb-empty{width:15mm;height:15mm;border:1px dashed #cbd5e1;border-radius:1.5mm;display:flex;align-items:center;justify-content:center;font-size:6.5pt;color:#94a3b8;flex-shrink:0}` +
  `.meta{flex:1;min-width:0;text-align:left}` +
  `.name{font-size:8pt;font-weight:700;line-height:1.18;max-height:11.5mm;overflow:hidden}` +
  `.price{font-size:8.5pt;font-weight:700;color:#047857;margin-top:.5mm}` +
  `.barcode{display:block;width:54mm;height:16mm;object-fit:fill;margin:.5mm auto}` +
  `b{font-size:9pt;letter-spacing:.15em}` +
  `</style></head><body>${sectionsHtml}</body></html>\n`;

const outPath = path.resolve('output/barcodes.html');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, html, 'utf8');
console.log('Generated printable barcodes HTML:', outPath, `(${catalog.length} items, ${Buffer.byteLength(html)} bytes)`);
