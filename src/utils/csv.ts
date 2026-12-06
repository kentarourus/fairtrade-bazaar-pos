import type {
  BazaarSettings,
  CertificationBadgeId,
  Product,
  SaleRecord,
} from '../types';
import { CERTIFICATION_BADGES, getCountryPreset } from '../data/presets';
import { normalizeJan } from './jan';

function escapeCsvCell(value: string | number | undefined | null): string {
  const s = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function downloadBlob(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function formatDateStamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(
    date.getHours()
  )}${pad(date.getMinutes())}`;
}

export function formatDateTimeJa(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function getBusinessDateString(ts = Date.now()): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 1) Excel-friendly sales line-item CSV (UTF-8 with BOM)
 */
export function exportSalesDetailCsv(sales: SaleRecord[]): void {
  const headers = [
    '取引番号',
    '開催日',
    '会計日時',
    'ステータス',
    '会社',
    '商品グループ',
    '商品名',
    '種類(フレーバー・柄)',
    '商品番号',
    'JANコード',
    '生産国',
    '単価(円)',
    '数量',
    '小計(円)',
    '取引合計(円)',
    'お預かり(円)',
    'お釣り(円)',
  ];

  const rows: string[][] = [headers];
  const chronological = [...sales].sort((a, b) => a.timestamp - b.timestamp);

  for (const sale of chronological) {
    const statusLabel = sale.status === 'completed' ? '売上完了' : '取消済';
    const dt = formatDateTimeJa(sale.timestamp);
    sale.items.forEach((item, idx) => {
      rows.push([
        sale.receiptNo,
        sale.businessDate || getBusinessDateString(sale.timestamp),
        dt,
        statusLabel,
        item.company || '',
        item.group || '',
        item.name,
        item.variant || '',
        item.productCode || '',
        item.jan ? `="${item.jan}"` : '',
        item.countryName,
        String(item.price),
        String(item.quantity),
        String(item.subtotal),
        idx === 0 ? String(sale.totalAmount) : '',
        idx === 0 ? String(sale.receivedAmount) : '',
        idx === 0 ? String(sale.changeAmount) : '',
      ]);
    });
  }

  const csv = '\uFEFF' + rows.map((r) => r.map(escapeCsvCell).join(',')).join('\r\n');
  downloadBlob(csv, `bazaar_sales_detail_${formatDateStamp()}.csv`, 'text/csv;charset=utf-8');
}

/**
 * 2) Excel-friendly product sales & stock summary CSV (UTF-8 with BOM)
 */
export function exportProductSummaryCsv(products: Product[], sales: SaleRecord[]): void {
  const soldQtyByProduct = new Map<string, number>();
  const revenueByProduct = new Map<string, number>();

  for (const sale of sales) {
    if (sale.status !== 'completed') continue;
    for (const item of sale.items) {
      soldQtyByProduct.set(
        item.productId,
        (soldQtyByProduct.get(item.productId) ?? 0) + item.quantity
      );
      revenueByProduct.set(
        item.productId,
        (revenueByProduct.get(item.productId) ?? 0) + item.subtotal
      );
    }
  }

  const headers = [
    '会社',
    '商品グループ',
    '商品名',
    '種類(フレーバー・柄)',
    '商品番号',
    'JANコード',
    '生産国',
    '単価(円)',
    '初期在庫',
    '販売数',
    '現在在庫',
    '売上金額(円)',
    '消化率(%)',
  ];

  const rows: string[][] = [headers];
  let totalInitial = 0;
  let totalSold = 0;
  let totalRemaining = 0;
  let totalRevenue = 0;

  for (const p of products) {
    const sold = soldQtyByProduct.get(p.id) ?? 0;
    const rev = revenueByProduct.get(p.id) ?? 0;
    const rate = p.initialStock > 0 ? Math.round((sold / p.initialStock) * 100) : 0;

    totalInitial += p.initialStock;
    totalSold += sold;
    totalRemaining += p.stock;
    totalRevenue += rev;

    rows.push([
      p.company || '',
      p.group || '',
      p.name,
      p.variant || '',
      p.productCode || '',
      p.jan ? `="${p.jan}"` : '',
      p.countryName,
      String(p.price),
      String(p.initialStock),
      String(sold),
      String(p.stock),
      String(rev),
      String(rate),
    ]);
  }

  rows.push([
    '合計',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    String(totalInitial),
    String(totalSold),
    String(totalRemaining),
    String(totalRevenue),
    totalInitial > 0 ? String(Math.round((totalSold / totalInitial) * 100)) : '0',
  ]);

  const csv = '\uFEFF' + rows.map((r) => r.map(escapeCsvCell).join(',')).join('\r\n');
  downloadBlob(csv, `bazaar_product_summary_${formatDateStamp()}.csv`, 'text/csv;charset=utf-8');
}

/**
 * 3) Export product master CSV template for spreadsheet editing
 */
export function exportProductsMasterCsv(products: Product[]): void {
  const headers = [
    '会社',
    '商品グループ',
    '商品名',
    '種類',
    '商品番号',
    'JANコード',
    '価格',
    '在庫数',
    '生産国',
    '地域',
    'ストーリー',
    '認証ラベル',
  ];
  const rows: string[][] = [headers];
  for (const p of products) {
    rows.push([
      p.company || '',
      p.group || '',
      p.name,
      p.variant || '',
      p.productCode || '',
      p.jan,
      String(p.price),
      String(p.stock),
      p.countryName,
      p.region ?? '',
      p.story,
      p.badges.join('|'),
    ]);
  }
  const csv = '\uFEFF' + rows.map((r) => r.map(escapeCsvCell).join(',')).join('\r\n');
  downloadBlob(csv, `bazaar_products_${formatDateStamp()}.csv`, 'text/csv;charset=utf-8');
}

function parseCsvRows(text: string): string[][] {
  const cleaned = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (cleaned[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

const VALID_BADGE_IDS = new Set<CertificationBadgeId>(
  CERTIFICATION_BADGES.map((b) => b.id)
);

/**
 * Supports BOTH:
 *  - New 12-column format: 会社,商品グループ,商品名,種類,商品番号,JANコード,価格,在庫数,生産国,地域,ストーリー,認証ラベル
 *  - Last year's Google Sheet "商品表" format: 会社,商品名,商品番号,数量,単価,金額,残り数量
 */
export function parseProductsCsv(csvText: string): {
  products: Product[];
  skipped: number;
} {
  const rows = parseCsvRows(csvText);
  if (rows.length === 0) return { products: [], skipped: 0 };

  const header = rows[0].map((c) => c.trim());
  const isLegacySheet =
    header[0] === '会社' && header[1] === '商品名' && header[2] === '商品番号';
  const isNewFormat = header[0] === '会社' && header[1]?.includes('グループ');
  const dataRows = isLegacySheet || isNewFormat || header[0]?.includes('JAN') ? rows.slice(1) : rows;

  const products: Product[] = [];
  let skipped = 0;
  let lastCompany = 'その他';
  const now = Date.now();

  for (const cols of dataRows) {
    if (isLegacySheet) {
      const comp = (cols[0] ?? '').trim();
      if (comp) lastCompany = comp;
      const name = (cols[1] ?? '').trim();
      const productCode = (cols[2] ?? '').trim();
      const initialStock = Math.max(0, Math.round(Number((cols[3] ?? '0').replace(/[^\d.-]/g, '')) || 0));
      const price = Math.max(0, Math.round(Number((cols[4] ?? '0').replace(/[^\d.-]/g, '')) || 0));
      const remainingRaw = (cols[6] ?? '').trim();
      const stock = remainingRaw !== ''
        ? Math.max(0, Math.round(Number(remainingRaw.replace(/[^\d.-]/g, '')) || 0))
        : initialStock;

      // Skip coin count rows or blank totals at bottom of legacy sheet
      if (!name || price <= 0 || /円玉|円札/.test(name)) {
        skipped++;
        continue;
      }

      const group = name.includes('板チョコ')
        ? 'チョコ・板チョコ'
        : name.includes('フィリング')
        ? 'チョコ・フィリング'
        : name.includes('ミニチョコ')
        ? 'チョコ・ミニチョコセット'
        : name.includes('コーヒー')
        ? 'コーヒー・紅茶'
        : name.includes('マンゴー')
        ? 'ドライマンゴー・食品'
        : name.includes('ジュート')
        ? 'ジュートバッグ'
        : name.includes('フェルト')
        ? 'フェルト雑貨'
        : 'その他';

      products.push({
        id: `legacy-${productCode || products.length}-${Math.random().toString(36).slice(2, 6)}`,
        jan: '',
        productCode: productCode || undefined,
        company: lastCompany,
        group,
        variant: '',
        name,
        price,
        initialStock,
        stock,
        category: lastCompany.toLowerCase().includes('people') ? 'チョコレート' : '文具・雑貨',
        countryCode: 'OTHER',
        countryName: '世界の生産地',
        region: 'グローバル',
        story: `${lastCompany}のフェアトレード商品です。`,
        badges: ['fairtrade'],
        updatedAt: now,
      });
      continue;
    }

    const company = (cols[0] ?? '').trim() || 'その他';
    const group = (cols[1] ?? '').trim() || 'その他';
    const name = (cols[2] ?? '').trim();
    const variant = (cols[3] ?? '').trim();
    const productCode = (cols[4] ?? '').trim();
    const rawJan = (cols[5] ?? '').replace(/^="|"$/g, '');
    const jan = normalizeJan(rawJan);
    const price = Math.max(0, Math.round(Number((cols[6] ?? '0').replace(/[^\d.-]/g, '')) || 0));
    const stock = Math.max(0, Math.round(Number((cols[7] ?? '0').replace(/[^\d.-]/g, '')) || 0));
    const countryInput = (cols[8] ?? '').trim() || '世界の生産地';
    const regionInput = (cols[9] ?? '').trim();
    const story = (cols[10] ?? '').trim();
    const rawBadges = (cols[11] ?? '').trim();

    if (!name || (!jan && !productCode)) {
      skipped++;
      continue;
    }

    const preset = getCountryPreset('', countryInput);
    const badges = rawBadges
      ? (rawBadges
          .split(/[|;、,]/)
          .map((b) => b.trim() as CertificationBadgeId)
          .filter((b) => VALID_BADGE_IDS.has(b)) as CertificationBadgeId[])
      : (['fairtrade'] as CertificationBadgeId[]);

    products.push({
      id: `csv-${jan || productCode}-${Math.random().toString(36).slice(2, 6)}`,
      jan,
      productCode: productCode || undefined,
      company,
      group,
      variant,
      name,
      price,
      initialStock: stock,
      stock,
      category: group.includes('チョコ') ? 'チョコレート' : group,
      countryCode: preset.code,
      countryName: countryInput,
      region: regionInput || preset.region,
      story:
        story ||
        `${countryInput}の生産者さんが心を込めて作ったフェアトレード商品です。`,
      badges,
      updatedAt: now,
    });
  }

  return { products, skipped };
}

export interface BackupBundle {
  version: 1;
  exportedAt: number;
  settings: BazaarSettings;
  products: Product[];
  sales: SaleRecord[];
}

export function exportBackupJson(
  settings: BazaarSettings,
  products: Product[],
  sales: SaleRecord[]
): void {
  const bundle: BackupBundle = {
    version: 1,
    exportedAt: Date.now(),
    settings,
    products,
    sales,
  };
  downloadBlob(
    JSON.stringify(bundle, null, 2),
    `fairtrade_bazaar_backup_${formatDateStamp()}.json`,
    'application/json;charset=utf-8'
  );
}

export function parseBackupJson(jsonText: string): BackupBundle {
  const parsed = JSON.parse(jsonText) as Partial<BackupBundle>;
  if (!parsed || !Array.isArray(parsed.products)) {
    throw new Error('バックアップJSONの形式が正しくありません。');
  }
  return {
    version: 1,
    exportedAt: parsed.exportedAt ?? Date.now(),
    settings: parsed.settings as BazaarSettings,
    products: parsed.products,
    sales: Array.isArray(parsed.sales) ? parsed.sales : [],
  };
}
