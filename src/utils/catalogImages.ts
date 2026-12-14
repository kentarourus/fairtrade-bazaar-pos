import bazaarCatalog from '../data/bazaar.json';
import type { Product } from '../types';

export interface CatalogEntry {
  company: string;
  group: string;
  name: string;
  code: string;
  price: number;
  cost: number;
  stock: number;
  lot?: string;
  image?: string;
}

const CATALOG_ENTRIES = bazaarCatalog as CatalogEntry[];

function normalizeCodeKey(code?: string): string {
  const trimmed = String(code ?? '').trim();
  if (!trimmed) return '';
  return trimmed.replace(/^0+/, '') || trimmed;
}

const IMAGE_BY_NORM_CODE = new Map<string, string>();
const IMAGE_BY_ID = new Map<string, string>();
const IMAGE_BY_NAME = new Map<string, string>();

for (const item of CATALOG_ENTRIES) {
  if (!item.image) continue;
  const normCode = normalizeCodeKey(item.code);
  if (normCode) {
    IMAGE_BY_NORM_CODE.set(normCode, item.image);
  }
  const prefix = item.company === 'People Tree' ? 'pt' : 'sn';
  IMAGE_BY_ID.set(`${prefix}-${item.code}`, item.image);
  if (normCode) {
    IMAGE_BY_ID.set(`${prefix}-${normCode}`, item.image);
  }
  IMAGE_BY_NAME.set(item.name.trim(), item.image);
}

export function resolveCatalogImagePath(relativePath: string): string {
  const base = ((import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL || '/').replace(/\/+$/, '');
  return `${base}/${relativePath.replace(/^\/+/, '')}`;
}

export function resolveCatalogProductImage(product: {
  id?: string;
  productCode?: string;
  name?: string;
}): string | undefined {
  const normCode = normalizeCodeKey(product.productCode);
  if (normCode) {
    const byCode = IMAGE_BY_NORM_CODE.get(normCode);
    if (byCode) return resolveCatalogImagePath(byCode);
  }

  const id = String(product.id ?? '').trim();
  if (id) {
    const byExactId = IMAGE_BY_ID.get(id);
    if (byExactId) return resolveCatalogImagePath(byExactId);

    const idMatch = /^(?:pt|sn)-0*(\d+)$/i.exec(id);
    if (idMatch) {
      const byIdSuffix = IMAGE_BY_NORM_CODE.get(idMatch[1]);
      if (byIdSuffix) return resolveCatalogImagePath(byIdSuffix);
    }
  }

  const name = String(product.name ?? '').trim();
  if (name) {
    const byName = IMAGE_BY_NAME.get(name);
    if (byName) return resolveCatalogImagePath(byName);
  }

  return undefined;
}

export function createBazaarCatalogProducts(): Product[] {
  const now = Date.now();
  return CATALOG_ENTRIES.map((item) => {
    const prefix = item.company === 'People Tree' ? 'pt' : 'sn';
    return {
      id: `${prefix}-${item.code}`,
      jan: '',
      productCode: item.code,
      company: item.company,
      group: item.group,
      variant: '',
      name: item.name,
      price: item.price,
      costPrice: item.cost,
      initialStock: item.stock,
      stock: item.stock,
      category: item.group.includes('チョコ') ? 'チョコレート' : item.group,
      countryCode: 'OTHER',
      countryName: '世界の生産地',
      region: 'グローバル',
      story: `${item.company}のフェアトレード商品です。`,
      badges: ['fairtrade'],
      imageDataUrl: item.image ? resolveCatalogImagePath(item.image) : undefined,
      updatedAt: now,
    };
  });
}
