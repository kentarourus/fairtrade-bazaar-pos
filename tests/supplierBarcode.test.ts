import { expect, it } from 'vitest';
import { createBazaarCatalogProducts } from '../src/utils/catalogImages';
import { findScannedProduct, isSupportedBarcode, isValidJan, normalizeJan } from '../src/utils/jan';
import { checkRegistration } from '../src/utils/janRegistration';
import { normalizeSheetProducts } from '../src/utils/sheets';

it('preserves the photographed Code 128 label in registration, scans and sheet imports', () => {
  const jan = 'BD0105039707';
  const products = createBazaarCatalogProducts();
  const santa = findScannedProduct(products, jan)!;
  expect(santa).toMatchObject({productCode:'39707', price:600});
  expect(normalizeJan('ｂｄ０１０５０３９７０７')).toBe(jan);
  expect(isSupportedBarcode(jan)).toBe(true);
  expect(isValidJan(jan)).toBe(false);
  expect(isSupportedBarcode('BD010503970')).toBe(false);
  expect(findScannedProduct(products, 'ZZ0105039707')).toBeUndefined();
  expect(findScannedProduct([{...santa,janSource:'pages'}], jan)).toBeUndefined();
  const request = {action:'bind', productId:santa.id, jan} as const;
  expect(checkRegistration(products,request)).toBe(santa);
  const saved = normalizeSheetProducts([{...santa,jan}]);
  expect(saved[0].jan).toBe(jan);
  expect(checkRegistration(saved,request)).toHaveProperty('error');
  expect(findScannedProduct(saved, '0105039707')).toBeUndefined();
  expect(findScannedProduct(saved, jan)).toBe(saved[0]);
});
