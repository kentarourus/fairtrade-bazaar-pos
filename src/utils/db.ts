import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { BazaarSettings, Product, SaleRecord } from '../types';
import { DEFAULT_SETTINGS } from '../data/presets';
import { getBusinessDateString } from './csv';

interface PosDbSchema extends DBSchema {
  products: {
    key: string;
    value: Product;
    indexes: { 'by-jan': string };
  };
  sales: {
    key: string;
    value: SaleRecord;
    indexes: { 'by-timestamp': number };
  };
  meta: {
    key: string;
    value: unknown;
  };
}

const DB_NAME = 'fairtrade-bazaar-pos';
const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase<PosDbSchema>> | null = null;

function getDb(): Promise<IDBPDatabase<PosDbSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<PosDbSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('products')) {
          const pStore = db.createObjectStore('products', { keyPath: 'id' });
          pStore.createIndex('by-jan', 'jan', { unique: false });
        }
        if (!db.objectStoreNames.contains('sales')) {
          const sStore = db.createObjectStore('sales', { keyPath: 'id' });
          sStore.createIndex('by-timestamp', 'timestamp', { unique: false });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta');
        }
      },
    });
  }
  return dbPromise;
}

function hydrateProduct(p: Product): Product {
  return {
    ...p,
    company: p.company || 'その他',
    group: p.group || p.category || 'その他',
    variant: p.variant ?? '',
  };
}

function hydrateSale(s: SaleRecord): SaleRecord {
  return {
    ...s,
    businessDate: s.businessDate || getBusinessDateString(s.timestamp),
    items: (s.items || []).map((i) => ({
      ...i,
      company: i.company || 'その他',
      group: i.group || i.category || 'その他',
      variant: i.variant ?? '',
    })),
  };
}

export async function dbGetAllProducts(): Promise<Product[]> {
  const db = await getDb();
  const list = (await db.getAll('products')).map(hydrateProduct);
  return list.sort((a, b) => {
    const ka = `${a.company}|${a.group}|${a.variant || a.name}`;
    const kb = `${b.company}|${b.group}|${b.variant || b.name}`;
    return ka.localeCompare(kb, 'ja');
  });
}

export async function dbPutProduct(product: Product): Promise<void> {
  const db = await getDb();
  await db.put('products', hydrateProduct(product));
}

export async function dbPutProducts(products: Product[]): Promise<void> {
  const db = await getDb();
  const tx = db.transaction('products', 'readwrite');
  for (const product of products) {
    await tx.store.put(hydrateProduct(product));
  }
  await tx.done;
}

export async function dbDeleteProduct(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('products', id);
}

export async function dbClearProducts(): Promise<void> {
  const db = await getDb();
  await db.clear('products');
}

export async function dbGetAllSales(): Promise<SaleRecord[]> {
  const db = await getDb();
  const list = (await db.getAll('sales')).map(hydrateSale);
  return list.sort((a, b) => b.timestamp - a.timestamp);
}

export async function dbPutSale(sale: SaleRecord): Promise<void> {
  const db = await getDb();
  await db.put('sales', hydrateSale(sale));
}

export async function dbPutSales(sales: SaleRecord[]): Promise<void> {
  const db = await getDb();
  const tx = db.transaction('sales', 'readwrite');
  for (const sale of sales) {
    await tx.store.put(hydrateSale(sale));
  }
  await tx.done;
}

export async function dbClearSales(): Promise<void> {
  const db = await getDb();
  await db.clear('sales');
}

export async function dbGetSettings(): Promise<BazaarSettings> {
  const db = await getDb();
  const stored = (await db.get('meta', 'settings')) as Partial<BazaarSettings> | undefined;
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    impactTiers:
      stored?.impactTiers && stored.impactTiers.length > 0
        ? stored.impactTiers
        : DEFAULT_SETTINGS.impactTiers,
    spreadsheet: {
      ...DEFAULT_SETTINGS.spreadsheet,
      ...(stored?.spreadsheet ?? {}),
    },
  };
}

export async function dbSaveSettings(settings: BazaarSettings): Promise<void> {
  const db = await getDb();
  await db.put('meta', settings, 'settings');
}

export async function dbGetMeta<T>(key: string): Promise<T | undefined> {
  const db = await getDb();
  return (await db.get('meta', key)) as T | undefined;
}

export async function dbSetMeta<T>(key: string, value: T): Promise<void> {
  const db = await getDb();
  await db.put('meta', value, key);
}
