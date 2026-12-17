import type { JanRequest, JanResponse, Product } from '../types';
import { findScannedProduct, isValidJan } from './jan';

export function checkRegistration(products: Product[], request: JanRequest): JanResponse | Product {
  if (!/^([0-9]{8}|[0-9]{13})$/.test(request.jan) || !isValidJan(request.jan)) {
    return { error: '正しい8桁または13桁のJANを読み取ってください。' };
  }
  const existing = findScannedProduct(products, request.jan);
  if (existing) return { error: 'このコードは「' + existing.name + '」で使用中です。' };
  if (request.action === 'search') {
    const query = request.query.normalize('NFKC').trim().toLowerCase();
    const matches = products.filter(p => !p.jan &&
      [p.name, p.productCode, p.company, p.variant].some(value =>
        value?.normalize('NFKC').toLowerCase().includes(query)));
    const start = Math.max(0, Math.trunc(request.offset));
    const items = matches.slice(start, start + 8).map(({id, name, productCode, price}) =>
      ({id, name, productCode, price}));
    return { items, more: start + items.length < matches.length };
  }
  const product = products.find(p => p.id === request.productId);
  if (!product || product.jan) return { error: '商品が変更されました。選び直してください。' };
  return product;
}
