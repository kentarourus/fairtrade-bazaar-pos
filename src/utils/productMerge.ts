import type { OutboxEntry, Product } from '../types';
import { normalizeJan } from './jan';

// Older installations have no source marker. Preserve their non-empty registrations.
function protectedJan(p: Product) {
  return p.janSource === 'pages' || (!p.janSource && !!p.jan);
}

function code(p: Product) {
  return p.productCode?.normalize('NFKC').trim().replace(/^0+(?=\d+$)/, '');
}

export function reconcileProducts(
  current: Product[], incoming: Product[], mode: 'merge' | 'replace' | 'catalog',
  pending: OutboxEntry[] = []
): Product[] {
  const edits = new Set(pending.filter(e => e.action === 'upsertProduct').map(e => e.entityId));
  const deleted = new Set(pending.filter(e => e.action === 'deleteProduct').map(e => e.entityId));
  const result = new Map<string, Product>();
  const byId = new Map(current.map(p => [p.id, p]));
  const reserved = new Map<string, string>();
  for (const p of current) {
    if (deleted.has(p.id)) continue;
    const keep = protectedJan(p) || edits.has(p.id);
    if (keep || mode !== 'replace') result.set(p.id, p);
    if (keep && p.jan) reserved.set(normalizeJan(p.jan), p.id);
  }
  for (const item of incoming) {
    if (deleted.has(item.id)) continue;
    let local = byId.get(item.id);
    if (!local) {
      const key = code(item);
      const matches = current.filter(p => {
        if (key && code(p)) return key === code(p);
        if (item.jan && item.jan === p.jan && !protectedJan(p)) return true;
        return p.name === item.name && p.variant === item.variant && p.company === item.company;
      });
      if (matches.length === 1) local = matches[0];
    }
    const id = local?.id ?? item.id;
    if (deleted.has(id) || edits.has(id) || (local && mode === 'catalog')) continue;
    const keep = local && protectedJan(local);
    const jan = normalizeJan(local && keep ? local.jan : item.jan);
    result.set(id, {
      ...local, ...item, id,
      jan: reserved.has(jan) && reserved.get(jan) !== id ? '' : jan,
      noBarcode: !!local?.noBarcode && !jan,
      janSource: keep ? 'pages' : 'external',
      imageDataUrl: item.imageDataUrl ?? local?.imageDataUrl,
    });
  }
  return [...result.values()];
}
