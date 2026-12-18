import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConnectedDevice, PendingRegisterRequest, ScanFeedback } from '../types';
import type { PosStore } from './usePosStore';
import { PosSyncHost, type HostStatus } from '../utils/sync';
import { getActiveSessionPassword } from '../utils/sessionCrypto';
import { checkRegistration } from '../utils/janRegistration';

interface JanApproval {
  id: string;
  productId: string;
  productCode?: string;
  company?: string;
  price?: number;
  name: string;
  jan: string;
  device: string;
  decide: (allow: boolean) => void;
}

export interface HostSyncController {
  janApproval: JanApproval | null;
  janQueueSize: number;
  enabled: boolean;
  setEnabled: (next: boolean) => void;
  status: HostStatus;
  error?: string;
  devices: ConnectedDevice[];
  pendingApprovals: PendingRegisterRequest[];
  recentRemoteScan: string | null;
  lastRemoteFlash: 'idle' | 'ok' | 'error';
  approveRegister: (clientId: string, grantWriteKey?: boolean) => Promise<void>;
  rejectRegister: (clientId: string) => void;
  kickDevice: (clientId: string) => void;
}

/**
 * Lifted host sync controller mounted at App level so switching to Admin,
 * Dashboard, or Home on the host device NEVER drops connected phones or Chromebook displays!
 */
export function useHostSync(store: PosStore, clientOnly = false): HostSyncController {
  const [hostRequested, setEnabledState] = useState(false);
  const enabled = hostRequested && !clientOnly;
  const userStoppedRef = useRef(false);
  const [status, setStatus] = useState<HostStatus>('offline');
  const [error, setError] = useState<string | undefined>(undefined);
  const [devices, setDevices] = useState<ConnectedDevice[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<PendingRegisterRequest[]>([]);
  const [recentRemoteScan, setRecentRemoteScan] = useState<string | null>(null);
  const [lastRemoteFlash, setLastRemoteFlash] = useState<'idle' | 'ok' | 'error'>('idle');

  const setEnabled = useCallback((next: boolean) => {
    userStoppedRef.current = !next;
    setEnabledState(next);
  }, []);

  const hostRef = useRef<PosSyncHost | null>(null);
  const live = useRef(store);
  live.current = store;
  const [approvals, setApprovals] = useState<JanApproval[]>([]);
  const customerStateRef = useRef(store.customerDisplayState);
  customerStateRef.current = store.customerDisplayState;
  const addProductByJanRef = useRef(store.addProductByJan);
  addProductByJanRef.current = store.addProductByJan;
  const undoScannedProductRef = useRef(store.undoScannedProduct);
  undoScannedProductRef.current = store.undoScannedProduct;
  const buildEncryptedSessionRef = useRef(store.buildEncryptedSessionForClient);
  buildEncryptedSessionRef.current = store.buildEncryptedSessionForClient;

  const triggerRemoteFlash = useCallback((fbStatus: ScanFeedback['status']) => {
    setLastRemoteFlash(fbStatus === 'added' || fbStatus === 'undone' ? 'ok' : 'error');
    window.setTimeout(() => setLastRemoteFlash('idle'), 500);
  }, []);

  // Automatically start host when admin/host session unlocks (including after page reload),
  // and stop host when session locks.
  useEffect(() => {
    if (!store.sessionUnlocked) {
      userStoppedRef.current = false;
      if (hostRequested) setEnabledState(false);
      return;
    }
    const role = store.session?.role;
    if ((role === 'admin' || role === 'host') && !hostRequested && !userStoppedRef.current) {
      setEnabledState(true);
    }
  }, [store.sessionUnlocked, store.session?.role, hostRequested]);

  useEffect(() => {
    if (!enabled || !store.sessionUnlocked) {
      hostRef.current?.stop();
      hostRef.current = null;
      setStatus('offline');
      setError(undefined);
      setDevices([]);
      setPendingApprovals([]);
      return;
    }

    const activeSecret = getActiveSessionPassword();
    // Reject late scans from older clients as well as scans already in transit.
    const blockedFeedback = (jan: string): ScanFeedback | undefined => {
      const state = customerStateRef.current;
      if (state.tenderPreview === undefined && state.phase !== 'completed') return undefined;
      return {
        id: crypto.randomUUID(), jan, status: 'checkout_busy', timestamp: Date.now(),
        message: '支払い中です。商品選択に戻ってから読み取ってください。',
      };
    };
    // Reserve the product and JAN until persistence finishes. Only the head can be approved.
    const queue = new Map<string, JanApproval>();
    let stopped = false;
    const refresh = () => { if (!stopped) setApprovals(Array.from(queue.values())); };
    let connected: ConnectedDevice[] = [];
    const host = new PosSyncHost(store.roomCode, {
      onJanRequest: async (request, device) => {
        const checkAccessError = (): string | null => {
          if (!live.current.sessionUnlocked) {
            return '親機がロックされています。親機でログインしてから登録してください。';
          }
          if (!live.current.isAdminAuthorized) {
            return '親機で管理者認証を行ってから登録してください。';
          }
          if (blockedFeedback(request.jan)) {
            return '親機が支払い処理中です。会計完了後に登録してください。';
          }
          if (!connected.some((d) => d.peerId === device.peerId && d.role === 'scanner')) {
            return 'スキャナー接続を確認してから登録してください。';
          }
          return null;
        };
        const initialErr = checkAccessError();
        if (initialErr) return { error: initialErr };
        const target = checkRegistration(live.current.products, request);
        if (!('id' in target)) return target;
        if (queue.has(device.peerId)) return { error: 'この端末は承認待ちです。' };
        for (const pending of queue.values()) {
          if ((request.jan && pending.jan === request.jan) || pending.productId === target.id) {
            return { error: '同じ商品またはJANを別の端末が申請中です。' };
          }
        }
        try {
          const approved = await new Promise<boolean>((resolve) => {
            let decided = false;
            const decide = (allow: boolean) => {
              if (decided || (allow && queue.values().next().value !== entry)) return;
              decided = true;
              window.clearTimeout(timer);
              resolve(allow);
            };
            const entry: JanApproval = {
              id: crypto.randomUUID(),
              name: target.name,
              productId: target.id,
              productCode: target.productCode,
              company: target.company,
              price: target.price,
              jan: request.jan,
              device: device.deviceName + '・' + device.peerId.slice(-4),
              decide,
            };
            const timer = window.setTimeout(() => decide(false), 180000);
            queue.set(device.peerId, entry);
            refresh();
          });
          if (!approved || checkAccessError() !== null || hostRef.current !== host) {
            return { error: '登録は承認されませんでした。' };
          }
          const latest = checkRegistration(live.current.products, request);
          if (!('id' in latest)) return latest;
          if (latest.name !== target.name) return { error: '商品名が変更されました。選び直してください。' };
          await live.current.saveProduct({ ...latest, jan: request.jan, noBarcode: request.jan === '' });
          return { saved: latest.name };
        } finally {
          queue.delete(device.peerId);
          refresh();
        }
      },
      onStatusChange: (st, err) => {
        setStatus(st);
        setError(err);
      },
      onDevicesChange: (list) => {
        connected = list;
        for (const [id, pending] of queue) {
          if (!list.some(d => d.peerId === id && d.role === 'scanner')) pending.decide(false);
        }
        setDevices(list);
      },
      onPendingApprovalsChange: (list) => setPendingApprovals(list),
      onRemoteScan: (jan, _reqId, deviceName, reply, quantity) => {
        const fb = blockedFeedback(jan) ?? addProductByJanRef.current(jan, { playSound: true, quantity });
        triggerRemoteFlash(fb.status);
        setRecentRemoteScan(`${deviceName} から受信`);
        window.setTimeout(() => setRecentRemoteScan(null), 2200);
        reply(fb);
      },
      onRemoteUndo: (productId, jan, _reqId, deviceName, reply) => {
        const fb = blockedFeedback(jan ?? '') ?? undoScannedProductRef.current({ productId, jan });
        triggerRemoteFlash(fb.status);
        setRecentRemoteScan(`${deviceName} が直前スキャン取消`);
        window.setTimeout(() => setRecentRemoteScan(null), 2200);
        reply(fb);
      },
      getLatestCustomerState: () => customerStateRef.current,
      requiredPassHash: store.session?.passHash,
      relaySecret: activeSecret || undefined,
      channelId: store.session?.channelId,
      requireRegisterApproval: true,
      getEncryptedSessionForClient: (role, reqWrite) =>
        buildEncryptedSessionRef.current(role, reqWrite),
    });

    hostRef.current = host;
    host.start();

    return () => {
      stopped = true;
      queue.forEach(pending => pending.decide(false));
      setApprovals([]);
      host.stop();
      if (hostRef.current === host) hostRef.current = null;
    };
  }, [
    enabled,
    store.sessionUnlocked,
    store.roomCode,
    store.session?.passHash,
    store.session?.channelId,
    triggerRemoteFlash,
  ]);

  useEffect(() => {
    if (enabled && hostRef.current) {
      hostRef.current.broadcastCustomerState(store.customerDisplayState);
    }
  }, [enabled, store.customerDisplayState]);

  const approveRegister = useCallback(
    async (clientId: string, grantWriteKey = true) => {
      const target = pendingApprovals.find((p) => p.clientId === clientId);
      await hostRef.current?.approvePendingRegister(clientId, grantWriteKey);
      if (target) {
        void store.recordAudit(
          'device_approve',
          `サブレジ参加承認: ${target.deviceName}（書込権限: ${grantWriteKey ? 'あり' : 'なし'}）`
        );
      }
    },
    [pendingApprovals, store]
  );

  const rejectRegister = useCallback((clientId: string) => {
    hostRef.current?.rejectPendingRegister(clientId);
  }, []);

  const kickDevice = useCallback(
    (clientId: string) => {
      const target = devices.find((d) => d.peerId === clientId);
      hostRef.current?.kickClient(clientId);
      if (target) {
        void store.recordAudit('device_kick', `端末強制切断: ${target.deviceName} (${target.role})`);
      }
    },
    [devices, store]
  );

  return {
    janApproval: approvals[0] ?? null,
    janQueueSize: approvals.length,
    enabled,
    setEnabled,
    status,
    error,
    devices,
    pendingApprovals,
    recentRemoteScan,
    lastRemoteFlash,
    approveRegister,
    rejectRegister,
    kickDevice,
  };
}
