import bazaarCatalog from '../data/bazaar.json';
import type { CertificationBadgeId, Product } from '../types';

export interface CatalogEntry {
  company: string;
  group: string;
  name: string;
  variant?: string;
  code: string;
  jan?: string;
  price: number;
  cost: number;
  stock: number;
  lot?: string;
  countryCode?: string;
  countryName?: string;
  region?: string;
  badges?: CertificationBadgeId[];
  story?: string;
  image?: string;
}

const CATALOG_ENTRIES = bazaarCatalog as CatalogEntry[];

const LEGACY_SAMPLE_IDS = new Set<string>([
  'pt-bar-milk',
  'pt-bar-hazelnut',
  'pt-bar-orange',
  'pt-bar-matcha',
  'pt-fill-praline',
  'pt-fill-rum',
  'pt-set-standard',
  'pt-set-fruit',
  'pt-coffee-laos',
  'pt-mango-ph',
  'sn-8303',
  'sn-39141',
  'sn-15123',
]);

function normalizeCodeKey(code?: string): string {
  const trimmed = String(code ?? '').trim();
  if (!trimmed) return '';
  return trimmed.replace(/^0+/, '') || trimmed;
}

const ENTRY_BY_NORM_CODE = new Map<string, CatalogEntry>();
const ENTRY_BY_ID = new Map<string, CatalogEntry>();
const ENTRY_BY_NAME = new Map<string, CatalogEntry>();

for (const item of CATALOG_ENTRIES) {
  const normCode = normalizeCodeKey(item.code);
  if (normCode) {
    ENTRY_BY_NORM_CODE.set(normCode, item);
  }
  const prefix = item.company === 'People Tree' ? 'pt' : 'sn';
  ENTRY_BY_ID.set(`${prefix}-${item.code}`, item);
  if (normCode) {
    ENTRY_BY_ID.set(`${prefix}-${normCode}`, item);
  }
  ENTRY_BY_NAME.set(item.name.trim(), item);
}

export function resolveCatalogImagePath(relativePath: string): string {
  const base = ((import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL || '/').replace(/\/+$/, '');
  return `${base}/${relativePath.replace(/^\/+/, '')}`;
}

export function findCatalogEntry(product: {
  id?: string;
  productCode?: string;
  name?: string;
}): CatalogEntry | undefined {
  const normCode = normalizeCodeKey(product.productCode);
  if (normCode) {
    const byCode = ENTRY_BY_NORM_CODE.get(normCode);
    if (byCode) return byCode;
  }

  const id = String(product.id ?? '').trim();
  if (id) {
    const byExactId = ENTRY_BY_ID.get(id);
    if (byExactId) return byExactId;

    const idMatch = /^(?:pt|sn)-0*(\d+)$/i.exec(id);
    if (idMatch) {
      const byIdSuffix = ENTRY_BY_NORM_CODE.get(idMatch[1]);
      if (byIdSuffix) return byIdSuffix;
    }
  }

  const name = String(product.name ?? '').trim();
  if (name) {
    const byName = ENTRY_BY_NAME.get(name);
    if (byName) return byName;
  }

  return undefined;
}

export function resolveCatalogProductImage(product: {
  id?: string;
  productCode?: string;
  name?: string;
}): string | undefined {
  const entry = findCatalogEntry(product);
  return entry?.image ? resolveCatalogImagePath(entry.image) : undefined;
}

export function isLegacySampleCatalog(products: Product[]): boolean {
  return products.length > 0 && products.every((p) => LEGACY_SAMPLE_IDS.has(p.id));
}

function isPlaceholderStory(story?: string): boolean {
  const s = (story ?? '').trim();
  return (
    !s ||
    /^(People Tree|シャプラニール|その他)のフェアトレード商品です。$/.test(s) ||
    /^世界の生産地/.test(s)
  );
}

export function hydrateProductWithCatalog(product: Product): Product {
  const entry = findCatalogEntry(product);
  if (!entry) return product;

  const nextImage =
    product.imageDataUrl || (entry.image ? resolveCatalogImagePath(entry.image) : undefined);
  const nextJan = product.jan?.trim() || entry.jan || '';
  const nextVariant = product.variant?.trim() || entry.variant || '';
  const hasRealCountry =
    Boolean(product.countryName?.trim()) &&
    product.countryName !== '世界の生産地' &&
    product.countryCode !== 'OTHER';
  const nextCountryCode = hasRealCountry ? product.countryCode : entry.countryCode || product.countryCode || 'OTHER';
  const nextCountryName = hasRealCountry ? product.countryName : entry.countryName || product.countryName || '世界の生産地';
  const nextRegion = hasRealCountry ? product.region : entry.region || product.region || 'グローバル';
  const nextStory = isPlaceholderStory(product.story)
    ? entry.story || `${entry.company}のフェアトレード商品です。`
    : product.story;
  const nextBadges =
    product.badges.length > 1 || (product.badges.length === 1 && product.badges[0] !== 'fairtrade')
      ? product.badges
      : entry.badges && entry.badges.length > 0
      ? entry.badges
      : product.badges;

  if (
    nextImage === product.imageDataUrl &&
    nextJan === product.jan &&
    nextVariant === product.variant &&
    nextCountryCode === product.countryCode &&
    nextCountryName === product.countryName &&
    nextRegion === product.region &&
    nextStory === product.story &&
    nextBadges === product.badges
  ) {
    return product;
  }

  return {
    ...product,
    imageDataUrl: nextImage,
    jan: nextJan,
    variant: nextVariant,
    countryCode: nextCountryCode,
    countryName: nextCountryName,
    region: nextRegion,
    story: nextStory,
    badges: nextBadges,
  };
}

export function createBazaarCatalogProducts(): Product[] {
  const now = Date.now();
  return CATALOG_ENTRIES.map((item) => {
    const prefix = item.company === 'People Tree' ? 'pt' : 'sn';
    return {
      id: `${prefix}-${item.code}`,
      jan: item.jan || '',
      productCode: item.code,
      company: item.company,
      group: item.group,
      variant: item.variant || '',
      name: item.name,
      price: item.price,
      costPrice: item.cost,
      initialStock: item.stock,
      stock: item.stock,
      category: item.group.includes('チョコ') ? 'チョコレート' : item.group,
      countryCode: item.countryCode || 'OTHER',
      countryName: item.countryName || '世界の生産地',
      region: item.region || 'グローバル',
      story: item.story || `${item.company}のフェアトレード商品です。`,
      badges: item.badges && item.badges.length > 0 ? item.badges : ['fairtrade'],
      imageDataUrl: item.image ? resolveCatalogImagePath(item.image) : undefined,
      updatedAt: now,
    };
  });
}
