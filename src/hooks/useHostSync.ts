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
export function useHostSync(store: PosStore): HostSyncController {
  const [enabled, setEnabled] = useState(false);
  const [status, setStatus] = useState<HostStatus>('offline');
  const [error, setError] = useState<string | undefined>(undefined);
  const [devices, setDevices] = useState<ConnectedDevice[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<PendingRegisterRequest[]>([]);
  const [recentRemoteScan, setRecentRemoteScan] = useState<string | null>(null);
  const [lastRemoteFlash, setLastRemoteFlash] = useState<'idle' | 'ok' | 'error'>('idle');

  const hostRef = useRef<PosSyncHost | null>(null);
  const customerStateRef = useRef(store.customerDisplayState);
  customerStateRef.current = store.customerDisplayState;

  const triggerRemoteFlash = useCallback((fbStatus: ScanFeedback['status']) => {
    setLastRemoteFlash(fbStatus === 'added' || fbStatus === 'undone' ? 'ok' : 'error');
    window.setTimeout(() => setLastRemoteFlash('idle'), 500);
  }, []);

  // Automatically stop host when session locks
  useEffect(() => {
    if (!store.sessionUnlocked && enabled) {
      setEnabled(false);
    }
  }, [store.sessionUnlocked, enabled]);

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
    const host = new PosSyncHost(store.roomCode, {
      onStatusChange: (st, err) => {
        setStatus(st);
        setError(err);
      },
      onDevicesChange: (list) => setDevices(list),
      onPendingApprovalsChange: (list) => setPendingApprovals(list),
      onRemoteScan: (jan, _reqId, deviceName, reply, quantity) => {
        const fb = store.addProductByJan(jan, { playSound: true, quantity });
        triggerRemoteFlash(fb.status);
        setRecentRemoteScan(`${deviceName} から受信`);
        window.setTimeout(() => setRecentRemoteScan(null), 2200);
        reply(fb);
      },
      onRemoteUndo: (productId, jan, _reqId, deviceName, reply) => {
        const fb = store.undoScannedProduct({ productId, jan });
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
      getEncryptedSessionForClient: store.buildEncryptedSessionForClient,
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
    store.buildEncryptedSessionForClient,
    store.addProductByJan,
    store.undoScannedProduct,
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
