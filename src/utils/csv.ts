import type {
  BazaarSettings,
  CashCountRecord,
  CertificationBadgeId,
  Product,
  SaleRecord,
} from '../types';
import { CERTIFICATION_BADGES, getCountryPreset } from '../data/presets';
import { resolveCatalogProductImage } from './catalogImages';
import { isSupplierCode, isSupportedBarcode, normalizeJan } from './jan';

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
 * Shared validation rule across Product form, CSV import, and Spreadsheet sync.
 * Enforces price >= 1 so app and Google Apps Script never disagree on 0-yen rows.
 */
export function validateProductInput(
  input: {
    id?: string;
    name: string;
    jan?: string;
    productCode?: string;
    price: number;
    stock: number;
    costPrice?: number;
  },
  existingProducts: Product[] = []
): { ok: boolean; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];

  const name = (input.name || '').trim();
  const jan = normalizeJan(input.jan || '');
  const code = (input.productCode || '').trim();

  if (!name) {
    errors.push('商品名を入力してください。');
  }
  if (!jan && !code) {
    errors.push('JANコードまたは商品番号のどちらかを入力してください。');
  }
  if (!Number.isFinite(input.price) || input.price < 1) {
    errors.push('価格は1円以上の整数で入力してください（0円商品はスプレッドシート連携対象外です）。');
  }
  if (!Number.isFinite(input.stock) || input.stock < 0) {
    errors.push('在庫数は0以上の整数で入力してください。');
  }
  if (input.costPrice !== undefined && (!Number.isFinite(input.costPrice) || input.costPrice < 0)) {
    errors.push('仕入原価は0以上の整数で入力してください。');
  }
  if (jan) {
    if (!isSupplierCode(jan) && jan.length !== 8 && jan.length !== 13) {
      warnings.push(`JANコード「${jan}」は8桁または13桁ではありません（読み取れない場合があります）。`);
    } else if (!isSupportedBarcode(jan)) {
      warnings.push(`JANコード「${jan}」のチェックデジットが標準と異なります。入力ミスがないか確認してください。`);
    }
    const dupJan = existingProducts.find(
      (p) => normalizeJan(p.jan) === jan && p.id !== input.id
    );
    if (dupJan) {
      errors.push(`JANコード「${jan}」は既に「${dupJan.name}」で登録されています。`);
    }
  }
  if (code) {
    const dupCode = existingProducts.find(
      (p) => (p.productCode || '').trim() === code && p.id !== input.id
    );
    if (dupCode) {
      warnings.push(`商品番号「${code}」は「${dupCode.name}」と重複しています。`);
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

/**
 * 1) Excel-friendly sales line-item CSV (UTF-8 with BOM)
 */
export function exportSalesDetailCsv(sales: SaleRecord[]): void {
  const headers = [
    '取引番号',
    'レジ番号',
    '担当者',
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
        sale.registerId || 'R1',
        sale.operatorName || '',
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
    '仕入原価(円)',
    '初期在庫',
    '販売数',
    '現在在庫',
    '売上金額(円)',
    '粗利(円)',
    '消化率(%)',
  ];

  const rows: string[][] = [headers];
  let totalInitial = 0;
  let totalSold = 0;
  let totalRemaining = 0;
  let totalRevenue = 0;
  let totalProfit = 0;

  for (const p of products) {
    const sold = soldQtyByProduct.get(p.id) ?? 0;
    const rev = revenueByProduct.get(p.id) ?? 0;
    const cost = (p.costPrice ?? 0) * sold;
    const profit = rev - cost;
    const rate = p.initialStock > 0 ? Math.round((sold / p.initialStock) * 100) : 0;

    totalInitial += p.initialStock;
    totalSold += sold;
    totalRemaining += p.stock;
    totalRevenue += rev;
    totalProfit += profit;

    rows.push([
      p.company || '',
      p.group || '',
      p.name,
      p.variant || '',
      p.productCode || '',
      p.jan ? `="${p.jan}"` : '',
      p.countryName,
      String(p.price),
      String(p.costPrice ?? 0),
      String(p.initialStock),
      String(sold),
      String(p.stock),
      String(rev),
      String(profit),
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
    '',
    String(totalInitial),
    String(totalSold),
    String(totalRemaining),
    String(totalRevenue),
    String(totalProfit),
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
    '仕入原価',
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
      String(p.costPrice ?? 0),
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

export interface CsvImportIssue {
  rowNumber: number;
  level: 'error' | 'warning';
  message: string;
  hint: string;
}

export interface CsvImportReport {
  products: Product[];
  skipped: number;
  issues: CsvImportIssue[];
  duplicateJans: string[];
  formatLabel: string;
}

/**
 * Parses CSV with detailed line-by-line validation, duplicate JAN detection, and fix hints.
 * Supports both the standard 12/13-column POS format and last year's Google Sheet "商品表" format.
 */
export function parseProductsCsvWithReport(
  csvText: string,
  existingProducts: Product[] = []
): CsvImportReport {
  const rows = parseCsvRows(csvText);
  if (rows.length === 0) {
    return {
      products: [],
      skipped: 0,
      issues: [{ rowNumber: 1, level: 'error', message: 'CSVが空です。', hint: '商品データが入ったCSVファイルを選択してください。' }],
      duplicateJans: [],
      formatLabel: '不明',
    };
  }

  const header = rows[0].map((c) => c.trim());
  const isLegacySheet =
    header[0] === '会社' && header[1] === '商品名' && header[2] === '商品番号';
  const columns = [
    ['会社', '仕入れ先', 'ブランド', 'メーカー'], ['商品グループ', 'グループ', '分類', 'カテゴリ'],
    ['商品名', '品名', '名称'], ['種類(フレーバー・柄)', '種類', 'フレーバー', 'バリエーション', '色・柄', '柄'],
    ['商品番号', '品番', 'コード'], ['JANコード', 'JAN', 'バーコード'],
    ['単価', '単価(円)', '価格', '価格(円)', '販売価格'], ['残り在庫', '残り数量', '現在在庫', '在庫', '在庫数'],
    ['生産国', '原産国', '産地'], ['地域', 'エリア'], ['ストーリー', '説明', 'フェアトレードストーリー'],
    ['認証ラベル', 'ラベル', '認証'], ['仕入原価', '原価', '仕入単価', '仕入れ単価'],
    ['初期在庫', '数量', '仕入数', '仕入れ数'], ['商品ID', 'ID'],
  ].map((aliases) => header.findIndex((cell) => aliases.includes(cell.normalize('NFKC'))));
  const named = columns[2] >= 0 && columns[6] >= 0;
  const isMaster = named && columns[13] >= 0 &&
    (!isLegacySheet || columns[14] >= 0 || columns[1] >= 0 || header.includes('初期在庫'));
  const hasHeader = isLegacySheet || named || header[0]?.includes('JAN');
  const dataRows = hasHeader ? rows.slice(1) : rows;
  const startRowNumber = hasHeader ? 2 : 1;

  const products: Product[] = [];
  const issues: CsvImportIssue[] = [];
  const seenIds = new Set<string>();
  const seenJans = new Map<string, number>();
  const duplicateJans = new Set<string>();
  const existingJanMap = new Map<string, string>();
  for (const p of existingProducts) {
    const j = normalizeJan(p.jan);
    if (j) existingJanMap.set(j, p.name);
  }

  let skipped = 0;
  let lastCompany = 'その他';
  const now = Date.now();

  dataRows.forEach((raw, index) => {
    const cols = named && (!isLegacySheet || isMaster)
      ? columns.map((col) => raw[col] ?? '')
      : raw;
    const rowNumber = startRowNumber + index;

    if (isLegacySheet && !isMaster) {
      const comp = (cols[0] ?? '').trim();
      if (comp) lastCompany = comp;
      const name = (cols[1] ?? '').trim();
      const productCode = (cols[2] ?? '').trim();
      const initialStock = Math.max(0, Math.round(Number((cols[3] ?? '0').replace(/[^\d.-]/g, '')) || 0));
      const price = Math.max(0, Math.round(Number((cols[4] ?? '0').replace(/[^\d.-]/g, '')) || 0));
      const remainingRaw = (cols[6] ?? '').trim();
      const stock =
        remainingRaw !== ''
          ? Math.max(0, Math.round(Number(remainingRaw.replace(/[^\d.-]/g, '')) || 0))
          : initialStock;

      if (!name || /円玉|円札|^(合計|総合計|小計)$/.test(name)) {
        skipped++;
        return;
      }
      if (price <= 0) {
        skipped++;
        issues.push({
          rowNumber,
          level: 'error',
          message: `「${name}」の単価が0円以下です。`,
          hint: '単価列に1円以上の金額を入力してください。',
        });
        return;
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

      const legacyId = `legacy-${productCode || products.length}-${Math.random().toString(36).slice(2, 6)}`;
      products.push({
        id: legacyId,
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
        imageDataUrl: resolveCatalogProductImage({
          id: legacyId,
          productCode: productCode || undefined,
          name,
        }),
        updatedAt: now,
      });
      return;
    }

    const company = (cols[0] ?? '').trim() || 'その他';
    const group = (cols[1] ?? '').trim() || 'その他';
    const name = (cols[2] ?? '').trim();
    const variant = (cols[3] ?? '').trim();
    const productCode = (cols[4] ?? '').trim();
    const rawJan = (cols[5] ?? '').replace(/^="|"$/g, '');
    const jan = normalizeJan(rawJan);
    const priceRaw = (cols[6] ?? '').replace(/[^\d.-]/g, '');
    const price = Math.round(Number(priceRaw) || 0);
    const initialRaw = isMaster ? cols[13].replace(/[^\d.-]/g, '') : '';
    const stockRaw = (cols[7]?.trim() || initialRaw).replace(/[^\d.-]/g, '');
    const stock = Math.max(0, Math.round(Number(stockRaw) || 0));
    const countryInput = (cols[8] ?? '').trim() || '世界の生産地';
    const regionInput = (cols[9] ?? '').trim();
    const story = (cols[10] ?? '').trim();
    const rawBadges = (cols[11] ?? '').trim();
    const costPriceRaw = (cols[12] ?? '').replace(/[^\d.-]/g, '');
    const costPrice = costPriceRaw ? Math.max(0, Math.round(Number(costPriceRaw) || 0)) : undefined;

    if (!name) {
      skipped++;
      issues.push({
        rowNumber,
        level: 'error',
        message: '商品名が空欄です。',
        hint: '商品名を入力してください。',
      });
      return;
    }
    if (!jan && !productCode) {
      skipped++;
      issues.push({
        rowNumber,
        level: 'error',
        message: `「${name}」にJANコードも商品番号もありません。`,
        hint: '商品番号またはJANコードを入力してください。',
      });
      return;
    }
    if (price < 1) {
      skipped++;
      issues.push({
        rowNumber,
        level: 'error',
        message: `「${name}」の価格が1円未満（${price}円）です。`,
        hint: '価格または単価の列に1円以上の数値を入力してください。',
      });
      return;
    }

    const id = isMaster ? cols[14].trim() : '';
    if ((id && seenIds.has(id)) || !Number.isFinite(Number(initialRaw))) {
      skipped++;
      issues.push({
        rowNumber,
        level: 'error',
        message: !Number.isFinite(Number(initialRaw)) ? '初期在庫が不正です。' : `商品ID「${id}」が重複しています。`,
        hint: '初期在庫には数値を、商品IDには商品ごとに異なる値を入力してください。',
      });
      return;
    }
    if (jan) {
      if (seenJans.has(jan)) {
        duplicateJans.add(jan);
        skipped++;
        issues.push({
          rowNumber,
          level: 'error',
          message: `JANコード「${jan}」がCSV内の ${seenJans.get(jan)}行目と重複しています。`,
          hint: '重複行を1つにまとめるか、正しいJANコードへ修正してください。',
        });
        return;
      }
      seenJans.set(jan, rowNumber);

      if (!isSupplierCode(jan) && jan.length !== 8 && jan.length !== 13) {
        issues.push({
          rowNumber,
          level: 'warning',
          message: `「${name}」のJANコード（${jan}）が8桁/13桁ではありません。`,
          hint: 'Excelで指数表記（4.52E+12等）になっていないか確認してください。',
        });
      } else if (!isSupportedBarcode(jan)) {
        issues.push({
          rowNumber,
          level: 'warning',
          message: `「${name}」のJANコード（${jan}）のチェックデジットが一致しません。`,
          hint: 'バーコードの数字に打ち間違いがないか確認してください。',
        });
      }

      if (existingJanMap.has(jan)) {
        issues.push({
          rowNumber,
          level: 'warning',
          message: `JAN「${jan}」は既存商品「${existingJanMap.get(jan)}」を上書き更新します。`,
          hint: '意図した更新であればそのまま取り込めます。',
        });
      }
    }

    if (id) seenIds.add(id);
    const preset = getCountryPreset('', countryInput);
    const badges = rawBadges
      ? (rawBadges
          .split(/[|;、,]/)
          .map((b) => b.trim() as CertificationBadgeId)
          .filter((b) => VALID_BADGE_IDS.has(b)) as CertificationBadgeId[])
      : (['fairtrade'] as CertificationBadgeId[]);

    const resolvedId = id || `csv-${jan || productCode}-${Math.random().toString(36).slice(2, 6)}`;
    products.push({
      id: resolvedId,
      jan,
      productCode: productCode || undefined,
      company,
      group,
      variant,
      name,
      price,
      costPrice,
      initialStock: initialRaw ? Math.max(0, Math.round(Number(initialRaw))) : stock,
      stock,
      category: group.includes('チョコ') ? 'チョコレート' : group,
      countryCode: preset.code,
      countryName: countryInput,
      region: regionInput || preset.region,
      story:
        story ||
        `${countryInput}の生産者さんが心を込めて作ったフェアトレード商品です。`,
      badges: badges.length > 0 ? badges : ['fairtrade'],
      imageDataUrl: resolveCatalogProductImage({
        id: resolvedId,
        productCode: productCode || undefined,
        name,
      }),
      updatedAt: now,
    });
  });

  return {
    products,
    skipped,
    issues,
    duplicateJans: Array.from(duplicateJans),
    formatLabel: isMaster ? '商品マスタ・在庫' : isLegacySheet ? '昨年の商品表形式' : '標準POS形式',
  };
}

export function parseProductsCsv(csvText: string): {
  products: Product[];
  skipped: number;
} {
  const report = parseProductsCsvWithReport(csvText);
  return { products: report.products, skipped: report.skipped };
}

export interface BackupBundle {
  version: 1 | 2;
  exportedAt: number;
  settings: BazaarSettings;
  products: Product[];
  sales: SaleRecord[];
  cashCounts?: CashCountRecord[];
}

export interface BackupValidationResult {
  ok: boolean;
  bundle?: BackupBundle;
  errors: string[];
  summary?: {
    exportedAt: number;
    bazaarName: string;
    productCount: number;
    salesCount: number;
    completedSalesCount: number;
    totalRevenue: number;
    cashCountRecords: number;
  };
}

export function exportBackupJson(
  settings: BazaarSettings,
  products: Product[],
  sales: SaleRecord[],
  cashCounts: CashCountRecord[] = []
): void {
  const bundle: BackupBundle = {
    version: 2,
    exportedAt: Date.now(),
    settings,
    products,
    sales,
    cashCounts,
  };
  downloadBlob(
    JSON.stringify(bundle, null, 2),
    `fairtrade_bazaar_backup_${formatDateStamp()}.json`,
    'application/json;charset=utf-8'
  );
}

export function validateBackupJson(jsonText: string): BackupValidationResult {
  const errors: string[] = [];
  let parsed: Partial<BackupBundle>;
  try {
    parsed = JSON.parse(jsonText) as Partial<BackupBundle>;
  } catch {
    return {
      ok: false,
      errors: ['JSONファイルとして読み込めませんでした。ファイルが破損していないか確認してください。'],
    };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, errors: ['バックアップJSONの形式が正しくありません。'] };
  }
  if (!Array.isArray(parsed.products)) {
    errors.push('商品データ（products）が見つかりません。');
  }
  if (parsed.sales !== undefined && !Array.isArray(parsed.sales)) {
    errors.push('売上データ（sales）の形式が不正です。');
  }

  const products = Array.isArray(parsed.products) ? parsed.products : [];
  const sales = Array.isArray(parsed.sales) ? parsed.sales : [];
  const cashCounts = Array.isArray(parsed.cashCounts) ? parsed.cashCounts : [];

  products.forEach((p, idx) => {
    if (!p || typeof p.id !== 'string' || !p.id.trim() || typeof p.name !== 'string' || !p.name.trim()) {
      errors.push(`商品[${idx + 1}]のIDまたは商品名が欠けています。`);
    }
    if (typeof p?.price !== 'number' || Number.isNaN(p.price) || p.price < 0) {
      errors.push(`商品「${p?.name ?? idx + 1}」の価格が不正です。`);
    }
  });

  sales.forEach((s, idx) => {
    if (!s || typeof s.id !== 'string' || !s.id.trim() || !Array.isArray(s.items)) {
      errors.push(`売上[${idx + 1}]のデータ構造が不正です。`);
    }
  });

  if (errors.length > 0) {
    return { ok: false, errors: errors.slice(0, 10) };
  }

  const completedSales = sales.filter((s) => s.status === 'completed');
  const totalRevenue = completedSales.reduce((sum, s) => sum + (Number(s.totalAmount) || 0), 0);

  const bundle: BackupBundle = {
    version: parsed.version === 2 ? 2 : 1,
    exportedAt: parsed.exportedAt ?? Date.now(),
    settings: parsed.settings as BazaarSettings,
    products,
    sales,
    cashCounts,
  };

  return {
    ok: true,
    bundle,
    errors: [],
    summary: {
      exportedAt: bundle.exportedAt,
      bazaarName: parsed.settings?.bazaarName || 'フェアトレードバザー',
      productCount: products.length,
      salesCount: sales.length,
      completedSalesCount: completedSales.length,
      totalRevenue,
      cashCountRecords: cashCounts.length,
    },
  };
}

export function parseBackupJson(jsonText: string): BackupBundle {
  const res = validateBackupJson(jsonText);
  if (!res.ok || !res.bundle) {
    throw new Error(res.errors[0] || 'バックアップJSONの形式が正しくありません。');
  }
  return res.bundle;
}

/**
 * Exports a clean printable HTML / Markdown Activity Report for school bazaar presentations.
 */
export function exportActivityReportHtml(params: {
  bazaarName: string;
  subtitle: string;
  targetRevenue: number;
  products: Product[];
  sales: SaleRecord[];
}): void {
  const completed = params.sales.filter((s) => s.status === 'completed');
  const totalRevenue = completed.reduce((s, r) => s + r.totalAmount, 0);
  const totalItems = completed.reduce(
    (s, r) => s + r.items.reduce((a, i) => a + i.quantity, 0),
    0
  );
  const totalCost = completed.reduce(
    (s, r) =>
      s +
      r.items.reduce((a, i) => {
        const prod = params.products.find((p) => p.id === i.productId);
        return a + (i.costPrice ?? prod?.costPrice ?? 0) * i.quantity;
      }, 0),
    0
  );
  const grossProfit = totalRevenue - totalCost;
  const targetPct =
    params.targetRevenue > 0 ? Math.round((totalRevenue / params.targetRevenue) * 100) : 0;

  const byCountry = new Map<string, { qty: number; revenue: number }>();
  const byProduct = new Map<string, { name: string; company: string; qty: number; revenue: number }>();

  for (const sale of completed) {
    for (const item of sale.items) {
      const country = item.countryName || '世界の生産地';
      const c = byCountry.get(country) ?? { qty: 0, revenue: 0 };
      c.qty += item.quantity;
      c.revenue += item.subtotal;
      byCountry.set(country, c);

      const p = byProduct.get(item.productId) ?? {
        name: item.name,
        company: item.company || '',
        qty: 0,
        revenue: 0,
      };
      p.qty += item.quantity;
      p.revenue += item.subtotal;
      byProduct.set(item.productId, p);
    }
  }

  const countryRows = Array.from(byCountry.entries())
    .sort((a, b) => b[1].revenue - a[1].revenue)
    .map(
      ([country, v]) =>
        `<tr><td>${country}</td><td style="text-align:right">${v.qty}点</td><td style="text-align:right">¥${v.revenue.toLocaleString()}</td></tr>`
    )
    .join('');

  const topRows = Array.from(byProduct.values())
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, 15)
    .map(
      (p, i) =>
        `<tr><td>${i + 1}位</td><td>${p.company}</td><td>${p.name}</td><td style="text-align:right">${p.qty}点</td><td style="text-align:right">¥${p.revenue.toLocaleString()}</td></tr>`
    )
    .join('');

  const html = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8" />
<title>${params.bazaarName} 活動報告書</title>
<style>
  body { font-family: system-ui, -apple-system, "Hiragino Kaku Gothic ProN", "Yu Gothic", sans-serif; max-width: 860px; margin: 32px auto; padding: 0 20px; color: #0f172a; line-height: 1.6; }
  h1 { border-bottom: 3px solid #047857; padding-bottom: 8px; margin-bottom: 4px; }
  .sub { color: #475569; margin-bottom: 24px; }
  .kpi { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 24px; }
  .card { border: 1px solid #cbd5e1; border-radius: 10px; padding: 14px; background: #f8fafc; }
  .card .label { font-size: 12px; color: #64748b; font-weight: 700; }
  .card .val { font-size: 24px; font-weight: 900; color: #0f172a; margin-top: 4px; }
  table { width: 100%; border-collapse: collapse; margin: 12px 0 28px; font-size: 13px; }
  th, td { border: 1px solid #cbd5e1; padding: 8px 10px; text-align: left; }
  th { background: #0f172a; color: #ffffff; }
  @media print { body { margin: 12px; } }
</style>
</head>
<body>
  <h1>${params.bazaarName} 活動報告書</h1>
  <div class="sub">${params.subtitle} ／ 出力日時：${formatDateTimeJa(Date.now())}</div>

  <div class="kpi">
    <div class="card"><div class="label">売上合計（税込）</div><div class="val">¥${totalRevenue.toLocaleString()}</div></div>
    <div class="card"><div class="label">目標達成率</div><div class="val">${targetPct}%</div></div>
    <div class="card"><div class="label">会計件数 / 販売点数</div><div class="val">${completed.length}件 / ${totalItems}点</div></div>
    <div class="card"><div class="label">粗利合計（原価入力分）</div><div class="val">¥${grossProfit.toLocaleString()}</div></div>
  </div>

  <h2>生産国別の応援実績（${byCountry.size}か国・地域）</h2>
  <table>
    <thead><tr><th>生産国・地域</th><th style="text-align:right">販売点数</th><th style="text-align:right">売上金額</th></tr></thead>
    <tbody>${countryRows || '<tr><td colspan="3">データなし</td></tr>'}</tbody>
  </table>

  <h2>人気商品ランキング TOP15</h2>
  <table>
    <thead><tr><th>順位</th><th>仕入れ先</th><th>商品名</th><th style="text-align:right">販売数</th><th style="text-align:right">売上金額</th></tr></thead>
    <tbody>${topRows || '<tr><td colspan="5">データなし</td></tr>'}</tbody>
  </table>
</body>
</html>`;

  downloadBlob(html, `bazaar_activity_report_${formatDateStamp()}.html`, 'text/html;charset=utf-8');
}
