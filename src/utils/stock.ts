import type { Product } from '../types';

/**
 * 在庫少（残少）警告の判定：
 * 残り在庫が 1 個以上かつ、元の在庫数（初期在庫）の 1/3 以下になったとき true。
 * 例：元在庫 15 → 5以下、元在庫 10 → 3以下、元在庫 9 → 3以下、元在庫 3 → 1以下。
 * 開店前（現在在庫 === 元在庫）は常に false になります。
 */
export function isLowStock(
  product: Pick<Product, 'stock' | 'initialStock'>,
  currentStock: number = product.stock
): boolean {
  if (currentStock <= 0) return false;
  const base = Math.max(product.initialStock || 0, product.stock || 0);
  if (base <= 0) return false;
  return currentStock * 3 <= base;
}

/** 売切（0以下）または残少（元在庫の1/3以下）のアラート対象かどうか */
export function isStockAlert(
  product: Pick<Product, 'stock' | 'initialStock'>,
  currentStock: number = product.stock
): boolean {
  return currentStock <= 0 || isLowStock(product, currentStock);
}
