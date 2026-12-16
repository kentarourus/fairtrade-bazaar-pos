import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { expect, it, vi } from 'vitest';
import { AdminView } from '../src/views/AdminView';
import { PreOpenCheckView } from '../src/views/PreOpenCheckView';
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
  } as unknown as PosStore;
  const hostSync = { enabled: true, devices: [] } as unknown as HostSyncController;
  const container = document.createElement('div');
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
  } finally {
    root.unmount();
  }
});
