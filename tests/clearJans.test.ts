import { it, expect } from 'vitest';
import { dbClearProductJans, dbGetAllProducts, dbPutProducts, dbGetAllOutbox } from '../src/utils/db';
import { createBazaarCatalogProducts } from '../src/utils/catalogImages';

it('全JAN解除は品番・在庫を保持し、再登録後に自動で消去しない', async () => {
  const ws = 'clear-product-jans';
  const products = createBazaarCatalogProducts();
  expect(products).toHaveLength(57);
  expect(products.every(p => p.jan === '')).toBe(true);
  products[0].jan = '4524295004032';
  products[1].jan = '4524295002205';
  await dbPutProducts(products, true, ws);
  const {changed} = await dbClearProductJans(true, ws);
  expect(changed).toHaveLength(2);
  const saved = await dbGetAllProducts(ws);
  for (const p of products) {
    expect(saved.find(v => v.id === p.id)).toEqual({...p, ...(p.jan ? {janSource: 'pages'} : {}), jan: '', updatedAt: expect.any(Number)});
  }
  expect(await dbGetAllOutbox(ws)).toHaveLength(2);
  expect((await dbClearProductJans(true, ws)).changed).toHaveLength(0);
  await dbPutProducts([products[0]], false, ws);
  expect((await dbGetAllProducts(ws)).find(p => p.id === products[0].id)?.jan).toBe(products[0].jan);
});
import { reconcileProducts } from '../src/utils/productMerge';

it('PagesのJANを優先し、別IDの品番でも在庫・価格を同期する', () => {
  const [a,b,c] = createBazaarCatalogProducts();
  a.jan = '4524295004032';
  b.janSource = 'pages';
  c.janSource = 'external';
  const next = reconcileProducts([a,b,c], [
    {...a, id: 'remote', jan: '4524295002205', stock: 3, price: 444},
    {...b, jan: '4524295002205'},
    {...c, jan: a.jan},
  ], 'replace');
  expect(next).toHaveLength(3);
  expect(next.find(p => p.id === a.id)).toMatchObject({jan:a.jan,stock:3,price:444});
  expect(next.filter(p => p.jan)).toHaveLength(1);
  expect(reconcileProducts(next, [], 'replace').map(p => p.id)).toEqual([a.id,b.id]);
});

it('keeps a barcode-free classification while syncing stock', () => {
  const [item] = createBazaarCatalogProducts();
  const local = {...item, noBarcode:true, janSource:'pages' as const};
  const [result] = reconcileProducts([local], [{...item,jan:'4524295004032',stock:5}], 'replace');
  expect(result).toMatchObject({noBarcode:true,jan:'',stock:5});
});
