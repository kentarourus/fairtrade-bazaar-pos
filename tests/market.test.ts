import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { expect, it, vi } from 'vitest';
import { AdminView } from '../src/views/AdminView';
import { PreOpenCheckView } from '../src/views/PreOpenCheckView';
import { RegisterView } from '../src/views/RegisterView';
import { DEFAULT_SETTINGS } from '../src/data/presets';
import { createBazaarCatalogProducts } from '../src/utils/catalogImages';
import type { PosStore } from '../src/hooks/usePosStore';
import type { HostSyncController } from '../src/hooks/useHostSync';

function fixture() {
  const store = {
    settings: DEFAULT_SETTINGS,
    products: createBazaarCatalogProducts(),
    sales: [],
    cashCounts: [],
    auditLogs: [],
    syncConflicts: [],
    sheetSyncState: 'local_only',
    isAdminAuthorized: true,
    pendingOutboxCount: 0,
    unsyncedSalesCount: 0,
    roomCode: '2026',
    cart: [],
    totalAmount: 0,
    totalCount: 0,
    lastCompletedSale: null,
    lastFeedback: null,
    setTenderPreview: vi.fn(),
  } as unknown as PosStore;
  const hostSync = {
    enabled: true,
    status: 'ready',
    devices: [],
    pendingApprovals: [],
    lastRemoteFlash: 'idle',
    setEnabled: vi.fn(),
    approveRegister: vi.fn(),
    rejectRegister: vi.fn(),
    kickDevice: vi.fn(),
  } as unknown as HostSyncController;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const click = (text: string) => {
    const button = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.trim().startsWith(text),
    );
    expect(button).toBeDefined();
    flushSync(() => button!.click());
  };
  return { store, hostSync, container, root, click };
}

it('管理の商品検索は全角品番と仕入先・分類の組み合わせに対応し、クリアで全件に戻る', () => {
  const { store, hostSync, container, root, click } = fixture();
  try {
    flushSync(() =>
      root.render(
        createElement(AdminView, {
          store,
          hostSync,
          onGoHome: vi.fn(),
          onGoRegister: vi.fn(),
          onGoDashboard: vi.fn(),
          onGoPreOpen: vi.fn(),
        }),
      ),
    );
    const field = container.querySelector<HTMLInputElement>('input[type=search]')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    flushSync(() => {
      setValue.call(field, '０７８７５１');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const cards = () => container.querySelectorAll('.admin-products>div');
    expect(cards()).toHaveLength(1);
    expect(cards()[0].textContent).toContain('ミルク');
    click('シャプラニール');
    expect(cards()).toHaveLength(0);
    click('People Tree');
    click('板チョコ');
    expect(cards()).toHaveLength(1);
    click('条件をクリア');
    expect(cards()).toHaveLength(store.products.length);
  } finally {
    root.unmount();
    container.remove();
  }
});

it('開店前チェックで未確認だけを表示し、すべてに戻しても進捗を維持する', () => {
  const { store, hostSync, container, root, click } = fixture();
  try {
    flushSync(() =>
      root.render(
        createElement(PreOpenCheckView, {
          store,
          hostSync,
          onGoHome: vi.fn(),
          onGoRegister: vi.fn(),
          onGoAdmin: vi.fn(),
        }),
      ),
    );
    const bar = container.querySelector('progress')!;
    const passed = bar.value;
    expect(bar.max).toBe(8);
    click('未確認');
    expect(container.querySelectorAll('.check-list>div')).toHaveLength(8 - passed);
    click('すべて');
    expect(bar.value).toBe(passed);
    expect(container.querySelectorAll('.check-list>div')).toHaveLength(8);

    // 開店前チェックの照合テストも全角品番入力に対応する
    const scanInput = container.querySelector<HTMLInputElement>('input[aria-label="照合するJANまたは品番"]')!;
    const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    flushSync(() => {
      setVal.call(scanInput, '０７８７５１');
      scanInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    click('照合テスト');
    expect(container.textContent).toContain('照合OK：「板チョコ ミルク」');
  } finally {
    root.unmount();
    container.remove();
  }
});

it('レジ画面の商品検索も全角品番・全角英字に対応して対象商品を絞り込める', () => {
  const { store, hostSync, container, root } = fixture();
  try {
    flushSync(() =>
      root.render(
        createElement(RegisterView, {
          store,
          hostSync,
          onGoHome: vi.fn(),
          onLock: vi.fn(),
          onOpenDashboard: vi.fn(),
          onOpenAdminWithJan: vi.fn(),
        }),
      ),
    );
    const search = container.querySelector<HTMLInputElement>('input[aria-label="商品検索"]')!;
    const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    flushSync(() => {
      setVal.call(search, '０７８７５１');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const tiles = container.querySelectorAll('.pos-products article');
    expect(tiles).toHaveLength(1);
    expect(tiles[0].textContent).toContain('板チョコ ミルク');
  } finally {
    root.unmount();
    container.remove();
  }
});

it('在庫ありのみは売切・割当ゼロを除外し、解除すると全商品に戻る', () => {
  const { store, hostSync, container, root, click } = fixture();
  try {
    store.products[0].stock = 0;
    store.products[1].offlineQuota = 0;
    flushSync(() => root.render(createElement(RegisterView, {
      store, hostSync, onGoHome: vi.fn(), onLock: vi.fn(),
      onOpenDashboard: vi.fn(), onOpenAdminWithJan: vi.fn(),
    })));
    flushSync(() => container.querySelector<HTMLButtonElement>('[aria-label="絞り込みと商品管理"]')!.click());
    const toggle = container.querySelector<HTMLInputElement>('.pos-filters input[type=checkbox]')!;
    flushSync(() => toggle.click());
    expect(container.querySelectorAll('.pos-product')).toHaveLength(store.products.filter(p=>p.stock>0 && p.offlineQuota!==0).length);
    expect(container.querySelectorAll('.pos-product:disabled')).toHaveLength(0);
    click('絞り込みを解除');
    expect(toggle.checked).toBe(false);
    expect(container.querySelectorAll('.pos-product')).toHaveLength(store.products.length);
  } finally {
    root.unmount();
    container.remove();
  }
});
