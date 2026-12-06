import gasScriptRaw from '../../google-apps-script/Code.gs?raw';
import type {
  CashCountRecord,
  CertificationBadgeId,
  Product,
  SaleRecord,
} from '../types';
import { CERTIFICATION_BADGES, getCountryPreset } from '../data/presets';
import { normalizeJan } from './jan';

export const GAS_SCRIPT_SOURCE: string = gasScriptRaw;

export interface SheetPingResult {
  ok: boolean;
  spreadsheetName?: string;
  spreadsheetUrl?: string;
  sheets?: string[];
  error?: string;
}

export interface SheetActionResult {
  ok: boolean;
  spreadsheetName?: string;
  error?: string;
}

const VALID_BADGES = new Set<CertificationBadgeId>(
  CERTIFICATION_BADGES.map((b) => b.id)
);

function normalizeWebAppUrl(url: string): string {
  return url.trim();
}

function stripLargeImages(products: Product[]): Omit<Product, 'imageDataUrl'>[] {
  // Exclude base64 images from GAS payload to keep sync instant and lightweight
  return products.map(({ imageDataUrl: _img, ...rest }) => rest);
}

async function postToGas(
  webAppUrl: string,
  payload: Record<string, unknown>
): Promise<SheetActionResult> {
  const url = normalizeWebAppUrl(webAppUrl);
  if (!url) {
    return { ok: false, error: 'ウェブアプリURLが設定されていません。' };
  }

  try {
    // Use text/plain so browsers skip CORS preflight against Apps Script
    const res = await fetch(url, {
      method: 'POST',
      redirect: 'follow',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify(payload),
    });

    const text = await res.text();
    try {
      const json = JSON.parse(text) as SheetActionResult;
      return json;
    } catch {
      if (!res.ok) {
        return { ok: false, error: `HTTP ${res.status}: GASへの送信に失敗しました。` };
      }
      return {
        ok: false,
        error:
          'Google Apps Scriptの公開設定を確認してください（「アクセスできるユーザー：全員」にする必要があります）。',
      };
    }
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `通信エラー: ${err.message}`
          : 'スプレッドシートへの接続に失敗しました。',
    };
  }
}

export async function pingSpreadsheet(webAppUrl: string): Promise<SheetPingResult> {
  const baseUrl = normalizeWebAppUrl(webAppUrl);
  if (!baseUrl) {
    return { ok: false, error: 'ウェブアプリURLを入力してください。' };
  }
  try {
    const sep = baseUrl.includes('?') ? '&' : '?';
    const res = await fetch(`${baseUrl}${sep}action=ping`, {
      method: 'GET',
      redirect: 'follow',
    });
    const text = await res.text();
    const json = JSON.parse(text) as SheetPingResult;
    return json;
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `接続テスト失敗: ${err.message}`
          : '接続テストに失敗しました。URLとデプロイ権限（「全員」）を確認してください。',
    };
  }
}

export async function syncAllToSpreadsheet(
  webAppUrl: string,
  products: Product[],
  sales: SaleRecord[]
): Promise<SheetActionResult> {
  return postToGas(webAppUrl, {
    action: 'syncAll',
    products: stripLargeImages(products),
    sales,
  });
}

export async function recordSaleToSpreadsheet(
  webAppUrl: string,
  sale: SaleRecord,
  products: Product[],
  sales: SaleRecord[]
): Promise<SheetActionResult> {
  return postToGas(webAppUrl, {
    action: 'recordSale',
    sale,
    products: stripLargeImages(products),
    sales,
  });
}

export async function cancelSaleToSpreadsheet(
  webAppUrl: string,
  saleId: string,
  products: Product[],
  sales: SaleRecord[]
): Promise<SheetActionResult> {
  return postToGas(webAppUrl, {
    action: 'cancelSale',
    saleId,
    products: stripLargeImages(products),
    sales,
  });
}

export async function syncProductsToSpreadsheet(
  webAppUrl: string,
  products: Product[],
  sales: SaleRecord[]
): Promise<SheetActionResult> {
  return postToGas(webAppUrl, {
    action: 'syncProducts',
    products: stripLargeImages(products),
    sales,
  });
}

export async function recordCashCountToSpreadsheet(
  webAppUrl: string,
  cashCount: CashCountRecord
): Promise<SheetActionResult> {
  return postToGas(webAppUrl, {
    action: 'recordCashCount',
    cashCount,
  });
}

export async function pullProductsFromSpreadsheet(webAppUrl: string): Promise<{
  ok: boolean;
  products: Product[];
  spreadsheetName?: string;
  error?: string;
}> {
  const baseUrl = normalizeWebAppUrl(webAppUrl);
  if (!baseUrl) {
    return { ok: false, products: [], error: 'ウェブアプリURLが設定されていません。' };
  }
  try {
    const sep = baseUrl.includes('?') ? '&' : '?';
    const res = await fetch(`${baseUrl}${sep}action=pullProducts`, {
      method: 'GET',
      redirect: 'follow',
    });
    const text = await res.text();
    const json = JSON.parse(text) as {
      ok: boolean;
      spreadsheetName?: string;
      products?: Array<Partial<Product>>;
      error?: string;
    };

    if (!json.ok || !Array.isArray(json.products)) {
      return {
        ok: false,
        products: [],
        error: json.error || 'スプレッドシートから商品データを取得できませんでした。',
      };
    }

    const now = Date.now();
    const products: Product[] = json.products.map((raw, idx) => {
      const countryName = raw.countryName || '世界の生産地';
      const preset = getCountryPreset(raw.countryCode || '', countryName);
      const group = raw.group || 'その他';
      const badges = (raw.badges || []).filter((b): b is CertificationBadgeId =>
        VALID_BADGES.has(b)
      );
      return {
        id: raw.id || `sheet-${Date.now()}-${idx}`,
        jan: normalizeJan(raw.jan || ''),
        productCode: raw.productCode ? String(raw.productCode).trim() : undefined,
        company: raw.company || 'その他',
        group,
        variant: raw.variant || '',
        name: raw.name || '名称未設定',
        price: Math.max(0, Math.round(Number(raw.price) || 0)),
        initialStock: Math.max(0, Math.round(Number(raw.initialStock) || 0)),
        stock: Math.max(0, Math.round(Number(raw.stock) || 0)),
        category: group.includes('チョコ') ? 'チョコレート' : group,
        countryCode: preset.code,
        countryName,
        region: raw.region || preset.region,
        story:
          raw.story ||
          `${countryName}の生産者さんが丁寧に作ったフェアトレード商品です。`,
        badges: badges.length > 0 ? badges : ['fairtrade'],
        updatedAt: now,
      };
    });

    return { ok: true, products, spreadsheetName: json.spreadsheetName };
  } catch (err) {
    return {
      ok: false,
      products: [],
      error:
        err instanceof Error
          ? `読み込みエラー: ${err.message}`
          : 'スプレッドシートからの読み込みに失敗しました。',
    };
  }
}

export async function fetchDashboardFromSpreadsheet(webAppUrl: string): Promise<{
  ok: boolean;
  spreadsheetName?: string;
  products: Product[];
  sales: SaleRecord[];
  error?: string;
}> {
  const baseUrl = normalizeWebAppUrl(webAppUrl);
  if (!baseUrl) {
    return {
      ok: false,
      products: [],
      sales: [],
      error: 'ウェブアプリURLが設定されていません。',
    };
  }
  try {
    const sep = baseUrl.includes('?') ? '&' : '?';
    const res = await fetch(`${baseUrl}${sep}action=getDashboard`, {
      method: 'GET',
      redirect: 'follow',
    });
    const text = await res.text();
    const json = JSON.parse(text) as {
      ok: boolean;
      spreadsheetName?: string;
      products?: Array<Partial<Product>>;
      sales?: SaleRecord[];
      error?: string;
    };

    if (!json.ok) {
      return {
        ok: false,
        products: [],
        sales: [],
        error: json.error || 'スプレッドシートから販売状況を取得できませんでした。',
      };
    }

    const now = Date.now();
    const products: Product[] = (json.products ?? []).map((raw, idx) => {
      const countryName = raw.countryName || '世界の生産地';
      const preset = getCountryPreset(raw.countryCode || '', countryName);
      const group = raw.group || 'その他';
      const badges = (raw.badges || []).filter((b): b is CertificationBadgeId =>
        VALID_BADGES.has(b)
      );
      return {
        id: raw.id || `sheet-${idx}`,
        jan: normalizeJan(raw.jan || ''),
        productCode: raw.productCode ? String(raw.productCode).trim() : undefined,
        company: raw.company || 'その他',
        group,
        variant: raw.variant || '',
        name: raw.name || '名称未設定',
        price: Math.max(0, Math.round(Number(raw.price) || 0)),
        initialStock: Math.max(0, Math.round(Number(raw.initialStock) || 0)),
        stock: Math.max(0, Math.round(Number(raw.stock) || 0)),
        category: group.includes('チョコ') ? 'チョコレート' : group,
        countryCode: preset.code,
        countryName,
        region: raw.region || preset.region,
        story: raw.story || '',
        badges: badges.length > 0 ? badges : ['fairtrade'],
        updatedAt: now,
      };
    });

    const sales: SaleRecord[] = Array.isArray(json.sales) ? json.sales : [];
    return {
      ok: true,
      spreadsheetName: json.spreadsheetName,
      products,
      sales,
    };
  } catch (err) {
    return {
      ok: false,
      products: [],
      sales: [],
      error:
        err instanceof Error
          ? `取得エラー: ${err.message}`
          : 'スプレッドシートから販売状況を取得できませんでした。',
    };
  }
}
