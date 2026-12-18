import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { usePosStore } from '../src/hooks/usePosStore';
import { dbGetAllOutbox, dbGetAllSales } from '../src/utils/db';
import { saveSheetWriteKey } from '../src/utils/sheets';

it('accepts a second checkout before the first reply and drains both sales without a periodic pull', async () => {
  const root = createRoot(document.createElement('div'));
  let store!: ReturnType<typeof usePosStore>;
  function Harness() { store = usePosStore(); return null; }
  const url = 'https://example.test/checkout';
  const sent: string[] = [];
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.action === 'recordSale') {
      sent.push(body.sale.id);
      if (sent.length === 1) await blocked;
    }
    return {ok:true, text:async () => JSON.stringify({ok:true})};
  }));
  root.render(createElement(Harness));
  try {
    await vi.waitFor(() => expect(store?.loaded).toBe(true));
    saveSheetWriteKey(url,'test');
    await store.updateSettings({spreadsheet:{...store.settings.spreadsheet, enabled:true,
      webAppUrl:url,autoSyncOnSale:true,autoPullFromSheet:false}});
    const item = store.products.find(p => p.stock >= 2)!;
    const checkout = async () => {
      expect(store.addProductById(item.id,{playSound:false}).status).toBe('added');
      await vi.waitFor(() => expect(store.cart).toHaveLength(1));
      const sale = await store.completeSale(item.price);
      store.dismissCompletedSale();
      await vi.waitFor(() => expect(store.cart).toHaveLength(0));
      return sale.id;
    };
    const first = await checkout();
    const second = await checkout();
    expect(sent).toEqual([first]);
    expect((await dbGetAllOutbox('default')).map(e=>e.entityId)).toEqual([first,second]);
    expect(store.products.find(p=>p.id===item.id)?.stock).toBe(item.stock-2);
    release();
    await vi.waitFor(() => expect(sent).toEqual([first,second]));
    await vi.waitFor(() => expect(store.pendingOutboxCount).toBe(0));
    expect((await dbGetAllSales('default')).filter(s=>s.sheetSynced)).toHaveLength(2);
  } finally {
    release();
    saveSheetWriteKey(url,'');
    root.unmount();
    vi.unstubAllGlobals();
  }
});
