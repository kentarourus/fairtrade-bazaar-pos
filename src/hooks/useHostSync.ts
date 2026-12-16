import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConnectedDevice, PendingRegisterRequest, ScanFeedback } from '../types';
import type { PosStore } from './usePosStore';
import { PosSyncHost, type HostStatus } from '../utils/sync';
import { getActiveSessionPassword } from '../utils/sessionCrypto';

export interface HostSyncController {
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
    const host = new PosSyncHost(store.roomCode, {
      onStatusChange: (st, err) => {
        setStatus(st);
        setError(err);
      },
      onDevicesChange: (list) => setDevices(list),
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
