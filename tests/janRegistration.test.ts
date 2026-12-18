import { describe, expect, it } from 'vitest';
import { checkRegistration } from '../src/utils/janRegistration';
import { makeValidJan13 } from '../src/utils/jan';
import type { Product } from '../src/types';

const jan = makeValidJan13('490123456789');
const item = { id: 'a', name: 'ミルク', productCode: '078751', price: 555, jan: '', stock: 8, costPrice: 123 } as Product;
const bind = { action: 'bind', productId: item.id, jan } as const;

describe('scanner JAN registration', () => {
  it('searches unassigned products without sharing stock or costs', () => {
    const result = checkRegistration([item, { ...item, id: 'b', jan: '12345670' }],
      { action: 'search', jan, query: '０７８７５１', offset: 0 });
    expect(result).toEqual({ items: [{ id: 'a', name: 'ミルク', productCode: '078751', price: 555 }], more: false });
  });
  it('rejects invalid check digits, unknown items, conflicts and overwrites', () => {
    expect(checkRegistration([item], { ...bind, jan: '4901234567890' })).toHaveProperty('error');
    expect(checkRegistration([], bind)).toHaveProperty('error');
    expect(checkRegistration([{ ...item, jan: '12345670' }], bind)).toHaveProperty('error');
    expect(checkRegistration([item, { ...item, id: 'b', jan }], bind)).toHaveProperty('error');
    expect(checkRegistration([item, { ...item, id: 'b', productCode: jan }], bind)).toHaveProperty('error');
  });
  it('returns the latest product without modifying stock or assigning the code before approval', () => {
    const current = { ...item, stock: 2 };
    expect(checkRegistration([current], bind)).toBe(current);
    expect(current.jan).toBe('');
    expect(checkRegistration([current], { ...bind, jan: '12345670' })).toBe(current);
  });
});

it('keeps confirmed barcode-free items out of both registration queues', () => {
  const request = {...bind, jan: '', noBarcode: true};
  expect(checkRegistration([item], request)).toBe(item);
  expect(checkRegistration([item], {...request, noBarcode: false})).toHaveProperty('error');
  const marked = {...item, noBarcode: true};
  expect(checkRegistration([marked], bind)).toHaveProperty('error');
  expect(checkRegistration([marked], request)).toHaveProperty('error');
  expect(checkRegistration([marked], {action:'search', jan, query:'', offset:0})).toEqual({items:[],more:false});
});
