import gasScriptRaw from '../../google-apps-script/Code.gs?raw';
import type {
  CashCountRecord,
  CertificationBadgeId,
  OversoldWarning,
  Product,
  SaleRecord,
  SessionRole,
} from '../types';
import { CERTIFICATION_BADGES, getCountryPreset } from '../data/presets';
import { hydrateProductWithCatalog, resolveCatalogProductImage } from './catalogImages';
import { normalizeJan } from './jan';

export const GAS_SCRIPT_SOURCE: string = gasScriptRaw;

export interface SheetPingResult {
  ok: boolean;
  spreadsheetName?: string;
  spreadsheetUrl?: string;
  sheets?: string[];
  supportsDirectEdit?: boolean;
  requiresWriteKey?: boolean;
  requiresReadAuth?: boolean;
  sessionCode?: string;
  hasSessionPassword?: boolean;
  bazaarName?: string;
  authToken?: string;
  error?: string;
}

export interface SheetActionResult {
  ok: boolean;
  spreadsheetName?: string;
  products?: Product[];
  shiftOperators?: string[];
  oversoldWarnings?: OversoldWarning[];
  conflict?: boolean;
  remoteProduct?: Product;
  authToken?: string;
  expiresAt?: number;
  error?: string;
}

export interface SheetReadAuth {
  authToken?: string;
  code4?: string;
  passHash?: string;
  role?: SessionRole;
  writeKey?: string;
}

const VALID_BADGES = new Set<CertificationBadgeId>(
  CERTIFICATION_BADGES.map((b) => b.id)
);

function normalizeWebAppUrl(url: string): string {
  return url.trim();
}

function stripImage(product: Product): Omit<Product, 'imageDataUrl'> {
  const { imageDataUrl: _img, janSource: _source, noBarcode: _noBarcode, ...rest } = product;
  return rest;
}

function stripLargeImages(products: Product[]): Omit<Product, 'imageDataUrl'>[] {
  return products.map(stripImage);
}

export function normalizeSheetProducts(rawList: Array<Partial<Product>>): Product[] {
  const now = Date.now();
  return rawList.map((raw, idx) => {
    const countryName = raw.countryName || '世界の生産地';
    const preset = getCountryPreset(raw.countryCode || '', countryName);
    const group = raw.group || 'その他';
    const badges = (raw.badges || []).filter((b): b is CertificationBadgeId =>
      VALID_BADGES.has(b)
    );
    return hydrateProductWithCatalog({
      id: raw.id || `sheet-${Date.now()}-${idx}`,
      jan: normalizeJan(raw.jan || ''),
      productCode: raw.productCode ? String(raw.productCode).trim() : undefined,
      company: raw.company || 'その他',
      group,
      variant: raw.variant || '',
      name: raw.name || '名称未設定',
      price: Math.max(0, Math.round(Number(raw.price) || 0)),
      costPrice:
        raw.costPrice !== undefined
          ? Math.max(0, Math.round(Number(raw.costPrice) || 0))
          : undefined,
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
      imageDataUrl:
        raw.imageDataUrl ||
        resolveCatalogProductImage({
          id: raw.id,
          productCode: raw.productCode ? String(raw.productCode).trim() : undefined,
          name: raw.name,
        }),
      updatedAt: Number(raw.updatedAt) || now,
    });
  });
}

// Keep the writer credential on the register, outside backups and pairing data.
export function getSheetWriteKey(url: string): string {
  try {
    return typeof localStorage !== 'undefined'
      ? localStorage.getItem('pos.sheet.writeKey:' + url.trim()) ?? ''
      : '';
  } catch {
    return '';
  }
}

export function saveSheetWriteKey(url: string, key: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const name = 'pos.sheet.writeKey:' + url.trim();
    if (key.trim()) localStorage.setItem(name, key.trim());
    else localStorage.removeItem(name);
  } catch {
    // ignore
  }
}

// Short-lived read auth token stored in sessionStorage per sheet URL
export function getSheetAuthToken(url: string): string {
  try {
    return typeof sessionStorage !== 'undefined'
      ? sessionStorage.getItem('pos.sheet.authToken:' + url.trim()) ?? ''
      : '';
  } catch {
    return '';
  }
}

export function saveSheetAuthToken(url: string, token: string): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    const name = 'pos.sheet.authToken:' + url.trim();
    if (token.trim()) sessionStorage.setItem(name, token.trim());
    else sessionStorage.removeItem(name);
  } catch {
    // ignore
  }
}

// Serialize writes per deployment. Only retry a refusal before the write began.
const writes = new Map<string, Promise<SheetActionResult>>();

async function postToGas(
  webAppUrl: string,
  payload: Record<string, unknown>,
  writeKey = getSheetWriteKey(webAppUrl)
): Promise<SheetActionResult> {
  const url = normalizeWebAppUrl(webAppUrl);
  const previous = writes.get(url);
  const task = (async () => {
    if (previous) await previous.catch(() => undefined);
    for (let attempt = 0; ; attempt++) {
      const result = await sendToGas(url, payload, writeKey);
      if (result.ok || !/^(?:LOCK_BUSY|ロックのタイムアウト|Lock timeout)/i.test(result.error ?? '')) return result;
      if (attempt >= 2) return { ok: false, error: 'シートが処理中のため送信できませんでした。未送信件数を確認してください。' };
      await new Promise(resolve => setTimeout(resolve, 1500 * 2 ** attempt + Math.random() * 1000));
    }
  })();
  writes.set(url, task);
  try {
    return await task;
  } finally {
    if (writes.get(url) === task) writes.delete(url);
  }
}

async function sendToGas(
  webAppUrl: string,
  payload: Record<string, unknown>,
  writeKey = getSheetWriteKey(webAppUrl)
): Promise<SheetActionResult> {
  const url = normalizeWebAppUrl(webAppUrl);
  if (!url) {
    return { ok: false, error: 'ウェブアプリURLが設定されていません。' };
  }

  if (!writeKey) return { ok: false, error: 'この端末には書き込みキーが設定されていません。' };
  try {
    const res = await fetch(url, {
      method: 'POST',
      redirect: 'follow',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify({ ...payload, writeKey }),
    });

    const text = await res.text();
    try {
      const json = JSON.parse(text) as {
        ok: boolean;
        spreadsheetName?: string;
        products?: Array<Partial<Product>>;
        shiftOperators?: string[];
        oversoldWarnings?: OversoldWarning[];
        conflict?: boolean;
        remoteProduct?: Partial<Product>;
        authToken?: string;
        expiresAt?: number;
        error?: string;
      };
      if (json.authToken) {
        saveSheetAuthToken(url, json.authToken);
      }
      return {
        ok: json.ok,
        spreadsheetName: json.spreadsheetName,
        products: Array.isArray(json.products)
          ? normalizeSheetProducts(json.products)
          : undefined,
        shiftOperators: Array.isArray(json.shiftOperators)
          ? json.shiftOperators.map((n) => String(n).trim()).filter(Boolean)
          : undefined,
        oversoldWarnings: Array.isArray(json.oversoldWarnings)
          ? json.oversoldWarnings
          : undefined,
        conflict: Boolean(json.conflict),
        remoteProduct: json.remoteProduct
          ? normalizeSheetProducts([json.remoteProduct])[0]
          : undefined,
        authToken: json.authToken,
        expiresAt: json.expiresAt,
        error: json.error,
      };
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

export async function pingSpreadsheet(webAppUrl: string, writeKey = ''): Promise<SheetPingResult> {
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
    const result = JSON.parse(text) as SheetPingResult;
    if (!result.ok) return result;
    if (!result.requiresWriteKey) {
      return { ok: false, error: 'Apps Scriptを最新版に更新し、再デプロイしてください。' };
    }
    if (writeKey) {
      const check = await postToGas(webAppUrl, { action: 'checkWriteKey' }, writeKey);
      if (!check.ok) return check;
      result.authToken = check.authToken;
    }
    return result;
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

/**
 * Lean delta sale recording: sends ONLY the single sale + ONLY the involved products
 * (massive bandwidth reduction compared to sending the full catalog & full sales log).
 */
export async function recordSaleToSpreadsheet(
  webAppUrl: string,
  sale: SaleRecord,
  involvedProducts: Product[]
): Promise<SheetActionResult> {
  const involvedIds = new Set(sale.items.map((i) => i.productId));
  const subset = involvedProducts.filter((p) => involvedIds.has(p.id));
  return postToGas(webAppUrl, {
    action: 'recordSale',
    sale,
    products: stripLargeImages(subset),
  });
}

export async function cancelSaleToSpreadsheet(
  webAppUrl: string,
  sale: SaleRecord,
  involvedProducts: Product[]
): Promise<SheetActionResult> {
  const involvedIds = new Set(sale.items.map((i) => i.productId));
  const subset = involvedProducts.filter((p) => involvedIds.has(p.id));
  return postToGas(webAppUrl, {
    action: 'cancelSale',
    saleId: sale.id,
    sale,
    products: stripLargeImages(subset),
  });
}

export async function upsertProductToSpreadsheet(
  webAppUrl: string,
  product: Product,
  opts?: { baseUpdatedAt?: number; force?: boolean }
): Promise<SheetActionResult> {
  return postToGas(webAppUrl, {
    action: 'upsertProduct',
    product: stripImage(product),
    baseUpdatedAt: opts?.baseUpdatedAt,
    force: opts?.force,
  });
}

export async function deleteProductFromSpreadsheet(
  webAppUrl: string,
  product: Pick<Product, 'id' | 'jan' | 'productCode'>
): Promise<SheetActionResult> {
  return postToGas(webAppUrl, {
    action: 'deleteProduct',
    productId: product.id,
    jan: product.jan,
    productCode: product.productCode,
  });
}

export async function syncProductsToSpreadsheet(
  webAppUrl: string,
  products: Product[]
): Promise<SheetActionResult> {
  return postToGas(webAppUrl, {
    action: 'syncProducts',
    products: stripLargeImages(products),
  });
}

export async function reconcileStockOnSpreadsheet(
  webAppUrl: string
): Promise<SheetActionResult> {
  return postToGas(webAppUrl, { action: 'reconcileStock' });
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

export async function registerSessionToSpreadsheet(
  webAppUrl: string,
  session: { code4: string; passHash: string; bazaarName?: string },
  writeKey = getSheetWriteKey(webAppUrl)
): Promise<SheetActionResult & { sessionCode?: string }> {
  return postToGas(
    webAppUrl,
    {
      action: 'registerSession',
      code4: session.code4,
      passHash: session.passHash,
      bazaarName: session.bazaarName ?? '',
    },
    writeKey
  );
}

export async function verifySessionWithSpreadsheet(
  webAppUrl: string,
  credentials: { code4: string; passHash: string; role?: SessionRole }
): Promise<{
  ok: boolean;
  spreadsheetName?: string;
  sessionCode?: string;
  bazaarName?: string;
  authToken?: string;
  expiresAt?: number;
  products?: Product[];
  shiftOperators?: string[];
  error?: string;
}> {
  const url = normalizeWebAppUrl(webAppUrl);
  if (!url) {
    return { ok: false, error: 'ウェブアプリURLを入力してください。' };
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      redirect: 'follow',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify({
        action: 'verifySession',
        code4: credentials.code4,
        passHash: credentials.passHash,
        role: credentials.role ?? 'dashboard',
      }),
    });
    const text = await res.text();
    const json = JSON.parse(text) as {
      ok: boolean;
      spreadsheetName?: string;
      sessionCode?: string;
      bazaarName?: string;
      authToken?: string;
      expiresAt?: number;
      products?: Array<Partial<Product>>;
      shiftOperators?: string[];
      error?: string;
    };
    if (!json.ok) {
      return { ok: false, error: json.error || 'スプレッドシートでの認証に失敗しました。' };
    }
    if (json.authToken) {
      saveSheetAuthToken(url, json.authToken);
    }
    return {
      ok: true,
      spreadsheetName: json.spreadsheetName,
      sessionCode: json.sessionCode,
      bazaarName: json.bazaarName,
      authToken: json.authToken,
      expiresAt: json.expiresAt,
      products: Array.isArray(json.products)
        ? normalizeSheetProducts(json.products)
        : undefined,
      shiftOperators: Array.isArray(json.shiftOperators)
        ? json.shiftOperators.map((n) => String(n).trim()).filter(Boolean)
        : undefined,
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `通信エラー: ${err.message}`
          : 'スプレッドシートとの照合に失敗しました。',
    };
  }
}

function buildReadAuthPayload(webAppUrl: string, auth?: SheetReadAuth): Record<string, unknown> {
  const token = auth?.authToken || getSheetAuthToken(webAppUrl);
  const wk = auth?.writeKey || getSheetWriteKey(webAppUrl);
  return {
    ...(token ? { authToken: token } : {}),
    ...(wk ? { writeKey: wk } : {}),
    ...(auth?.code4 ? { code4: auth.code4 } : {}),
    ...(auth?.passHash ? { passHash: auth.passHash } : {}),
    ...(auth?.role ? { role: auth.role } : {}),
  };
}

export async function pullProductsFromSpreadsheet(
  webAppUrl: string,
  auth?: SheetReadAuth
): Promise<{
  ok: boolean;
  products: Product[];
  shiftOperators?: string[];
  spreadsheetName?: string;
  error?: string;
}> {
  const baseUrl = normalizeWebAppUrl(webAppUrl);
  if (!baseUrl) {
    return { ok: false, products: [], error: 'ウェブアプリURLが設定されていません。' };
  }
  try {
    // Use POST so authToken/passHash never leak into URL query logs
    const res = await fetch(baseUrl, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'pullProducts',
        ...buildReadAuthPayload(baseUrl, auth),
      }),
    });
    const text = await res.text();
    const json = JSON.parse(text) as {
      ok: boolean;
      spreadsheetName?: string;
      products?: Array<Partial<Product>>;
      shiftOperators?: string[];
      error?: string;
    };

    if (!json.ok || !Array.isArray(json.products)) {
      return {
        ok: false,
        products: [],
        error: json.error || 'スプレッドシートから商品データを取得できませんでした。',
      };
    }

    return {
      ok: true,
      products: normalizeSheetProducts(json.products),
      shiftOperators: Array.isArray(json.shiftOperators)
        ? json.shiftOperators.map((n) => String(n).trim()).filter(Boolean)
        : undefined,
      spreadsheetName: json.spreadsheetName,
    };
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

export async function fetchDashboardFromSpreadsheet(
  webAppUrl: string,
  auth?: SheetReadAuth,
  since?: number
): Promise<{
  ok: boolean;
  spreadsheetName?: string;
  products: Product[];
  sales: SaleRecord[];
  shiftOperators?: string[];
  isDelta?: boolean;
  timestamp?: number;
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
    const res = await fetch(baseUrl, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'getDashboard',
        ...(since ? { since } : {}),
        ...buildReadAuthPayload(baseUrl, auth),
      }),
    });
    const text = await res.text();
    const json = JSON.parse(text) as {
      ok: boolean;
      spreadsheetName?: string;
      products?: Array<Partial<Product>>;
      sales?: SaleRecord[];
      shiftOperators?: string[];
      isDelta?: boolean;
      timestamp?: number;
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

    const products = normalizeSheetProducts(json.products ?? []);
    const sales: SaleRecord[] = Array.isArray(json.sales) ? json.sales : [];
    return {
      ok: true,
      spreadsheetName: json.spreadsheetName,
      products,
      sales,
      shiftOperators: Array.isArray(json.shiftOperators)
        ? json.shiftOperators.map((n) => String(n).trim()).filter(Boolean)
        : undefined,
      isDelta: Boolean(json.isDelta),
      timestamp: json.timestamp,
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
