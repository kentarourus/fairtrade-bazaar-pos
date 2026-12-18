import type { JanRequest, JanResponse, Product } from '../types';
import { findScannedProduct, isSupportedBarcode } from './jan';

export function checkRegistration(products: Product[], request: JanRequest): JanResponse | Product {
  const withoutCode = request.noBarcode === true && request.jan === '';
  if (!withoutCode && (!/^[A-Z0-9]+$/.test(request.jan) || !isSupportedBarcode(request.jan))) {
    return { error: 'JANまたは英字2文字＋数字10桁のコードを読み取ってください。' };
  }
  const existing = !withoutCode && findScannedProduct(products, request.jan, false);
  if (existing) return { error: 'このコードは「' + existing.name + '」で使用中です。' };
  if (request.action === 'search') {
    const query = request.query.normalize('NFKC').trim().toLowerCase();
    const matches = products.filter(p => !p.jan && !p.noBarcode &&
      [p.name, p.productCode, p.company, p.variant].some(value =>
        value?.normalize('NFKC').toLowerCase().includes(query)));
    const start = Math.max(0, Math.trunc(request.offset));
    const items = matches.slice(start, start + 8).map(({id, name, productCode, price}) =>
      ({id, name, productCode, price}));
    return { items, more: start + items.length < matches.length };
  }
  const product = products.find(p => p.id === request.productId);
  if (!product || product.jan || product.noBarcode) return { error: '商品が変更されました。選び直してください。' };
  return product;
}
