import type { SaleRecord } from '../types';
import bazaarCatalog from '../data/bazaar.json';
import { COUNTRY_PRESETS, DEFAULT_IMPACT_TIERS, resolveImpact } from '../data/presets';
import { PROJECT_CONFIG } from '../data/projectConfig';

interface CatalogReceiptRef {
  code: string;
  name: string;
  variant?: string;
  price: number;
  countryName?: string;
}

const catalogByCode = new Map<string, CatalogReceiptRef>();
const catalogByName = new Map<string, CatalogReceiptRef>();
for (const entry of bazaarCatalog as CatalogReceiptRef[]) {
  if (entry.code) catalogByCode.set(entry.code, entry);
  if (entry.name) catalogByName.set(entry.name, entry);
}

const presetByCode = new Map<string, string>();
const codeByExactCountryName = new Map<string, string>();
for (const p of COUNTRY_PRESETS) {
  if (p.code && p.code !== 'OTHER') {
    presetByCode.set(p.code, p.name);
    codeByExactCountryName.set(p.name, p.code);
  }
}

export interface CloudReceiptItem {
  name: string;
  variant?: string;
  price: number;
  quantity: number;
  subtotal: number;
}

export interface CloudReceiptData {
  v: 1;
  bazaarName: string;
  subtitle?: string;
  receiptNo: string;
  registerId?: string;
  operatorName?: string;
  timestamp: number;
  items: CloudReceiptItem[];
  totalAmount: number;
  receivedAmount: number;
  changeAmount: number;
  countries: string[];
  impactMessage?: string;
}

interface CompactReceiptPayloadV1 {
  v: 1;
  b: string;
  s?: string;
  n: string;
  r?: string;
  o?: string;
  t: number; // unix seconds
  i: Array<[string, number, number]>; // [name, price, qty]
  tot: number;
  rcv: number;
  chg: number;
  c?: string[];
  m?: string;
}

type CompactItemV2 = [string, number] | [string, number, number];

interface CompactReceiptPayloadV2 {
  v: 2;
  b?: string;
  s?: string;
  n: string;
  r?: string;
  o?: string;
  t: number; // unix seconds
  k: CompactItemV2[]; // [catalogCode, qty] | [catalogCode | "*name", qty, price]
  tot: number;
  rcv: number;
  chg?: number;
  c?: string[];
  im?: 1;
  m?: string;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(b64url: string): Uint8Array {
  const normalized = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(padLen);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function saleToCloudReceipt(
  sale: SaleRecord,
  bazaarName: string,
  subtitle?: string
): CloudReceiptData {
  return {
    v: 1,
    bazaarName: bazaarName || 'フェアトレードバザー',
    subtitle: subtitle || undefined,
    receiptNo: sale.receiptNo,
    registerId: sale.registerId,
    operatorName: sale.operatorName,
    timestamp: sale.timestamp,
    items: sale.items.map((it) => ({
      name: it.name,
      variant: it.variant || undefined,
      price: it.price,
      quantity: it.quantity,
      subtotal: it.subtotal,
    })),
    totalAmount: sale.totalAmount,
    receivedAmount: sale.receivedAmount,
    changeAmount: sale.changeAmount,
    countries: Array.from(new Set((sale.countries ?? []).filter(Boolean))),
    impactMessage: sale.impactMessage?.trim() || undefined,
  };
}

export function encodeCloudReceipt(data: CloudReceiptData): string {
  const encodeCountries = (countries: string[]) =>
    countries.slice(0, 8).map((c) => codeByExactCountryName.get(c) ?? c);

  const buildPayloadV2 = (
    includeMessage: boolean,
    includeMeta: boolean,
    maxItems: number
  ): CompactReceiptPayloadV2 => {
    const sliced = data.items.slice(0, maxItems);
    const inferredCountries: string[] = [];
    const seenInferred = new Set<string>();
    const k: CompactItemV2[] = sliced.map((it) => {
      const qty = Math.max(1, Math.round(it.quantity));
      const price = Math.max(0, Math.round(it.price));
      const match = catalogByName.get(it.name);
      if (match) {
        if (match.countryName && !seenInferred.has(match.countryName)) {
          seenInferred.add(match.countryName);
          inferredCountries.push(match.countryName);
        }
        return price === match.price ? [match.code, qty] : [match.code, qty, price];
      }
      return [`*${it.name.slice(0, 32)}`, qty, price];
    });
    if (data.items.length > maxItems) {
      const rest = data.items.slice(maxItems);
      const restQty = rest.reduce((s, x) => s + x.quantity, 0);
      const restSub = rest.reduce((s, x) => s + x.subtotal, 0);
      k.push([`*ほか${rest.length}品`, restQty, restSub]);
    }

    const tot = Math.round(data.totalAmount);
    const rcv = Math.round(data.receivedAmount);
    const chg = Math.round(data.changeAmount);
    const payload: CompactReceiptPayloadV2 = {
      v: 2,
      n: data.receiptNo.slice(0, 24),
      t: Math.floor(data.timestamp / 1000),
      k,
      tot,
      rcv,
    };

    if (chg !== Math.max(0, rcv - tot)) {
      payload.chg = chg;
    }
    if (data.bazaarName !== PROJECT_CONFIG.projectName) {
      payload.b = data.bazaarName.slice(0, 40);
    }
    if (includeMeta) {
      if (data.subtitle === undefined) {
        payload.s = '';
      } else if (data.subtitle !== PROJECT_CONFIG.subtitle) {
        payload.s = data.subtitle.slice(0, 40);
      }
      if (data.registerId) payload.r = data.registerId.slice(0, 12);
      if (data.operatorName) payload.o = data.operatorName.slice(0, 20);
    }

    const sameCountries =
      inferredCountries.length === data.countries.length &&
      inferredCountries.every((c, idx) => c === data.countries[idx]);
    if (!sameCountries && (data.countries.length > 0 || inferredCountries.length > 0)) {
      payload.c = encodeCountries(data.countries);
    }

    if (includeMessage && data.impactMessage) {
      const def = resolveImpact(tot, data.countries, DEFAULT_IMPACT_TIERS);
      const defaultMsg = `${def.countryLine} ${def.message}`;
      if (data.impactMessage === defaultMsg) {
        payload.im = 1;
      } else {
        payload.m = data.impactMessage.slice(0, 140);
      }
    }
    return payload;
  };

  const encoder = new TextEncoder();
  const toToken = (p: CompactReceiptPayloadV2) =>
    bytesToBase64Url(encoder.encode(JSON.stringify(p)));

  let token = toToken(buildPayloadV2(true, true, 20));
  if (token.length > 420) {
    token = toToken(buildPayloadV2(true, false, 15));
  }
  if (token.length > 420) {
    token = toToken(buildPayloadV2(false, false, 12));
  }
  return token;
}

export function decodeCloudReceipt(token: string): CloudReceiptData | null {
  try {
    const trimmed = token.trim();
    if (!trimmed || trimmed.length > 4000) return null;
    const bytes = base64UrlToBytes(trimmed);
    const text = new TextDecoder().decode(bytes);
    const raw = JSON.parse(text) as
      | Partial<CompactReceiptPayloadV1>
      | Partial<CompactReceiptPayloadV2>;
    if (!raw || typeof raw.tot !== 'number') {
      return null;
    }

    if (raw.v === 2 && Array.isArray(raw.k)) {
      const inferredCountries: string[] = [];
      const seenInferred = new Set<string>();
      const items: CloudReceiptItem[] = [];

      for (const row of raw.k) {
        if (!Array.isArray(row) || row.length < 2) continue;
        const key = String(row[0] ?? '');
        const quantity = Math.max(1, Math.round(Number(row[1]) || 1));
        if (key.startsWith('*')) {
          const price = Math.max(0, Math.round(Number(row[2]) || 0));
          items.push({
            name: key.slice(1) || '商品',
            price,
            quantity,
            subtotal: price * quantity,
          });
          continue;
        }
        const entry = catalogByCode.get(key);
        const name = entry?.name ?? `商品(${key})`;
        const price =
          row.length >= 3
            ? Math.max(0, Math.round(Number(row[2]) || 0))
            : entry?.price ?? 0;
        if (entry?.countryName && !seenInferred.has(entry.countryName)) {
          seenInferred.add(entry.countryName);
          inferredCountries.push(entry.countryName);
        }
        items.push({
          name,
          variant: entry?.variant || undefined,
          price,
          quantity,
          subtotal: price * quantity,
        });
      }

      const totalAmount = Math.max(0, Math.round(Number(raw.tot) || 0));
      const receivedAmount = Math.max(0, Math.round(Number(raw.rcv) || 0));
      const changeAmount =
        typeof raw.chg === 'number'
          ? Math.max(0, Math.round(raw.chg))
          : Math.max(0, receivedAmount - totalAmount);
      const countries = Array.isArray(raw.c)
        ? raw.c
            .map((x) => {
              const s = String(x);
              return presetByCode.get(s) ?? s;
            })
            .filter(Boolean)
        : inferredCountries;

      let impactMessage: string | undefined;
      if (raw.m) {
        impactMessage = String(raw.m);
      } else if (raw.im === 1) {
        const imp = resolveImpact(totalAmount, countries, DEFAULT_IMPACT_TIERS);
        impactMessage = `${imp.countryLine} ${imp.message}`;
      }

      return {
        v: 1,
        bazaarName: raw.b ? String(raw.b) : PROJECT_CONFIG.projectName,
        subtitle:
          raw.s === undefined
            ? PROJECT_CONFIG.subtitle
            : raw.s
            ? String(raw.s)
            : undefined,
        receiptNo: String(raw.n || '---'),
        registerId: raw.r ? String(raw.r) : undefined,
        operatorName: raw.o ? String(raw.o) : undefined,
        timestamp: Math.round((Number(raw.t) || 0) * 1000) || Date.now(),
        items,
        totalAmount,
        receivedAmount,
        changeAmount,
        countries,
        impactMessage,
      };
    }

    if (raw.v === 1 && Array.isArray(raw.i)) {
      const items: CloudReceiptItem[] = raw.i
        .filter((row): row is [string, number, number] => Array.isArray(row) && row.length >= 3)
        .map(([name, price, quantity]) => {
          const p = Math.max(0, Math.round(Number(price) || 0));
          const q = Math.max(1, Math.round(Number(quantity) || 1));
          return {
            name: String(name || '商品'),
            price: p,
            quantity: q,
            subtotal: p * q,
          };
        });

      return {
        v: 1,
        bazaarName: String(raw.b || 'フェアトレードバザー'),
        subtitle: raw.s ? String(raw.s) : undefined,
        receiptNo: String(raw.n || '---'),
        registerId: raw.r ? String(raw.r) : undefined,
        operatorName: raw.o ? String(raw.o) : undefined,
        timestamp: Math.round((Number(raw.t) || 0) * 1000) || Date.now(),
        items,
        totalAmount: Math.max(0, Math.round(Number(raw.tot) || 0)),
        receivedAmount: Math.max(0, Math.round(Number(raw.rcv) || 0)),
        changeAmount: Math.max(0, Math.round(Number(raw.chg) || 0)),
        countries: Array.isArray(raw.c) ? raw.c.map((x) => String(x)).filter(Boolean) : [],
        impactMessage: raw.m ? String(raw.m) : undefined,
      };
    }

    return null;
  } catch {
    return null;
  }
}

export function buildCloudReceiptUrl(
  sale: SaleRecord,
  bazaarName: string,
  subtitle?: string,
  baseUrl?: string
): string {
  const token = encodeCloudReceipt(saleToCloudReceipt(sale, bazaarName, subtitle));
  const originAndPath =
    baseUrl ||
    (typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}`
      : 'https://kentarourus.github.io/fairtrade-bazaar-pos/');
  const url = new URL(originAndPath);
  url.search = '';
  url.hash = '';
  url.searchParams.set('receipt', token);
  return url.toString();
}

export function readCloudReceiptFromLocation(): CloudReceiptData | null {
  if (typeof window === 'undefined') return null;
  const searchToken = new URLSearchParams(window.location.search).get('receipt');
  if (searchToken) return decodeCloudReceipt(searchToken);
  if (window.location.hash.startsWith('#receipt=')) {
    return decodeCloudReceipt(decodeURIComponent(window.location.hash.slice('#receipt='.length)));
  }
  return null;
}

export function formatReceiptText(receipt: CloudReceiptData): string {
  const dt = new Date(receipt.timestamp).toLocaleString('ja-JP', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  const lines = [
    `【${receipt.bazaarName}】お買い上げ明細`,
    `取引番号: ${receipt.receiptNo}${receipt.registerId ? ` / レジ ${receipt.registerId}` : ''}`,
    `日時: ${dt}`,
    '------------------------------',
    ...receipt.items.map(
      (it) => `${it.name} ×${it.quantity}  ¥${it.subtotal.toLocaleString()}`
    ),
    '------------------------------',
    `合計（税込）: ¥${receipt.totalAmount.toLocaleString()}`,
    `お預かり: ¥${receipt.receivedAmount.toLocaleString()}`,
    `お釣り: ¥${receipt.changeAmount.toLocaleString()}`,
  ];
  if (receipt.countries.length > 0) {
    lines.push(`応援した生産国: ${receipt.countries.join('・')}`);
  }
  if (receipt.impactMessage) {
    lines.push('', receipt.impactMessage);
  }
  return lines.join('\n');
}

export function renderReceiptToPngDataUrl(receipt: CloudReceiptData): string {
  const width = 680;
  const lineHeight = 32;
  const headerH = 170;
  const itemsH = Math.max(1, receipt.items.length) * 44 + 40;
  const totalsH = 165;
  const extraH =
    (receipt.countries.length > 0 ? 54 : 0) + (receipt.impactMessage ? 156 : 0) + 70;
  const height = headerH + itemsH + totalsH + extraH;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('レシート画像の生成に失敗しました');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  // Top emerald bar
  ctx.fillStyle = '#047857';
  ctx.fillRect(0, 0, width, 16);

  let y = 58;
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 28px "Yu Gothic", "Hiragino Sans", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(receipt.bazaarName, width / 2, y);

  y += 32;
  ctx.fillStyle = '#475569';
  ctx.font = 'bold 16px "Yu Gothic", "Hiragino Sans", sans-serif';
  ctx.fillText('お買い上げ明細（クラウドレシート）', width / 2, y);

  y += 30;
  const dt = new Date(receipt.timestamp).toLocaleString('ja-JP');
  ctx.font = '15px monospace';
  ctx.fillText(`No.${receipt.receiptNo}   ${dt}`, width / 2, y);

  y += 28;
  ctx.strokeStyle = '#cbd5e1';
  ctx.setLineDash([6, 4]);
  ctx.beginPath();
  ctx.moveTo(36, y);
  ctx.lineTo(width - 36, y);
  ctx.stroke();
  ctx.setLineDash([]);

  y += 38;
  for (const it of receipt.items) {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 18px "Yu Gothic", "Hiragino Sans", sans-serif';
    const label = it.name.length > 22 ? `${it.name.slice(0, 22)}…` : it.name;
    ctx.fillText(label, 40, y);

    ctx.textAlign = 'right';
    ctx.font = 'bold 18px monospace';
    ctx.fillText(`¥${it.subtotal.toLocaleString()}`, width - 40, y);

    y += 20;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#64748b';
    ctx.font = '14px monospace';
    ctx.fillText(`@¥${it.price.toLocaleString()} × ${it.quantity}`, 48, y);
    y += 24;
  }

  y += 8;
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(36, y);
  ctx.lineTo(width - 36, y);
  ctx.stroke();

  y += 42;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 24px "Yu Gothic", "Hiragino Sans", sans-serif';
  ctx.fillText('合計（税込）', 40, y);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#047857';
  ctx.font = 'bold 30px monospace';
  ctx.fillText(`¥${receipt.totalAmount.toLocaleString()}`, width - 40, y);

  y += lineHeight + 6;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#475569';
  ctx.font = '18px "Yu Gothic", "Hiragino Sans", sans-serif';
  ctx.fillText('お預かり', 40, y);
  ctx.textAlign = 'right';
  ctx.font = '18px monospace';
  ctx.fillText(`¥${receipt.receivedAmount.toLocaleString()}`, width - 40, y);

  y += lineHeight;
  ctx.textAlign = 'left';
  ctx.fillText('お釣り', 40, y);
  ctx.textAlign = 'right';
  ctx.fillText(`¥${receipt.changeAmount.toLocaleString()}`, width - 40, y);

  if (receipt.countries.length > 0) {
    y += 46;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#047857';
    ctx.font = 'bold 16px "Yu Gothic", "Hiragino Sans", sans-serif';
    ctx.fillText(`応援した生産国：${receipt.countries.join('・')}`, width / 2, y);
  }

  if (receipt.impactMessage) {
    y += 38;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#334155';
    ctx.font = '15px "Yu Gothic", "Hiragino Sans", sans-serif';
    const msg = receipt.impactMessage;
    for (let start = 0; start < msg.length && start < 152; start += 38) {
      ctx.fillText(msg.slice(start, start + 38), width / 2, y);
      y += 24;
    }
  }

  y += 28;
  ctx.textAlign = 'center';
  ctx.fillStyle = '#94a3b8';
  ctx.font = '13px "Yu Gothic", "Hiragino Sans", sans-serif';
  ctx.fillText('お買い上げありがとうございました！', width / 2, y);

  return canvas.toDataURL('image/png');
}
