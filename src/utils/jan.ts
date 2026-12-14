/**
 * JAN / EAN barcode normalization and check-digit utilities.
 * Supports JAN-13 (EAN-13) and JAN-8 (EAN-8).
 */

export function normalizeJan(raw: string): string {
  // Convert full-width digits to half-width and strip non-digits
  const half = raw.replace(/[０-９]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
  );
  return half.replace(/\D/g, '');
}

export function computeEanCheckDigit(digitsWithoutCheck: string): number {
  const digits = digitsWithoutCheck.split('').map(Number);
  const len = digits.length;
  // Standard EAN-13 (12 base digits) or EAN-8 (7 base digits)
  let sum = 0;
  for (let i = 0; i < len; i++) {
    // From right to left of base digits, rightmost has weight 3, alternating 1, 3...
    const fromRight = len - 1 - i;
    const weight = fromRight % 2 === 0 ? 3 : 1;
    sum += digits[i] * weight;
  }
  return (10 - (sum % 10)) % 10;
}

export function isValidJan(code: string): boolean {
  const clean = normalizeJan(code);
  if (clean.length !== 13 && clean.length !== 8) return false;
  const base = clean.slice(0, -1);
  const check = Number(clean.slice(-1));
  return computeEanCheckDigit(base) === check;
}

export function makeValidJan13(base12: string): string {
  const digits = normalizeJan(base12).padEnd(12, '0').slice(0, 12);
  return `${digits}${computeEanCheckDigit(digits)}`;
}

export function formatJanDisplay(code: string): string {
  const clean = normalizeJan(code);
  if (clean.length === 13) {
    return `${clean.slice(0, 1)} ${clean.slice(1, 7)} ${clean.slice(7)}`;
  }
  if (clean.length === 8) {
    return `${clean.slice(0, 4)} ${clean.slice(4)}`;
  }
  return clean;
}

export function findScannedProduct<T extends { jan: string; productCode?: string }>(products: T[], raw: string): T | undefined {
  const digits = normalizeJan(raw);
  const exact = products.find(p =>
    (digits && normalizeJan(p.jan) === digits) ||
    (p.productCode && (p.productCode.trim() === raw || (digits && normalizeJan(p.productCode) === digits)))
  );
  if (exact || !/^\d+$/.test(raw.normalize('NFKC'))) return exact;
  const aliases = products.filter(p => p.productCode && /^\d+$/.test(p.productCode) &&
    p.productCode.replace(/^0+(?=\d)/, '') === digits.replace(/^0+(?=\d)/, ''));
  return aliases.length === 1 ? aliases[0] : undefined;
}
