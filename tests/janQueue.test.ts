import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { expect, it, vi } from 'vitest';
import { useHostSync, type HostSyncController } from '../src/hooks/useHostSync';
import type { PosStore } from '../src/hooks/usePosStore';
import type { SyncHostCallbacks } from '../src/utils/sync';
import type { ConnectedDevice, Product } from '../src/types';

let callbacks: SyncHostCallbacks;
vi.mock('../src/utils/sync', () => ({
  PosSyncHost: class {
    constructor(_room: string, options: SyncHostCallbacks) { callbacks = options; }
    start() {}
    stop() {}
    broadcastCustomerState() {}
  },
}));

it('複数台の申請を順に処理し、競合・重複承認・切断後の登録を防ぐ', async () => {
  const a = { peerId: 'a', role: 'scanner', deviceName: 'スマホ' } as ConnectedDevice;
  const b = { ...a, peerId: 'b' };
  const c = { ...a, peerId: 'c' };
  const products = ['a','b','c'].map(id => ({ id, name: id, jan: '', stock: 5 } as Product));
  const saveProduct = vi.fn(async (p: Product) => { Object.assign(products.find(v => v.id === p.id)!, p); });
  const store = {
    products, saveProduct, roomCode: '1234', sessionUnlocked: true, isAdminAuthorized: true,
    session: { role: 'admin' }, customerDisplayState: { phase: 'idle' },
  } as unknown as PosStore;
  let controller!: HostSyncController;
  function Host() { controller = useHostSync(store); return null; }
  const root = createRoot(document.createElement('div'));
  const render = () => flushSync(() => root.render(createElement(Host)));
  const submit = (device: ConnectedDevice, productId: string, jan: string) =>
    callbacks.onJanRequest!({ action: 'bind', jan, productId }, device);
  try {
    render();
    flushSync(() => controller.setEnabled(true));
    callbacks.onDevicesChange([a,b,c]);
    const one = submit(a, 'a', '4901234567894');
    const two = submit(b, 'b', '12345670');
    await expect(submit(c, 'c', '12345670')).resolves.toHaveProperty('error');
    await expect(submit(c, 'a', '4006381333931')).resolves.toHaveProperty('error');
    await vi.waitFor(() => expect(controller.janQueueSize).toBe(2));
    const first = controller.janApproval!;
    expect(first.name).toBe('a');
    first.decide(true);
    first.decide(true);
    await expect(one).resolves.toEqual({ saved: 'a' });
    await vi.waitFor(() => expect(controller.janApproval?.name).toBe('b'));
    products[1].stock = 3;
    controller.janApproval!.decide(true);
    await expect(two).resolves.toEqual({ saved: 'b' });
    expect(products[1].stock).toBe(3);
    const three = submit(c, 'c', '4006381333931');
    callbacks.onDevicesChange([a,b]);
    await expect(three).resolves.toHaveProperty('error');
    expect(saveProduct).toHaveBeenCalledTimes(2);
  } finally { root.unmount(); }
});
