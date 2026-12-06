import Peer, { type DataConnection } from 'peerjs';
import type {
  ConnectedDevice,
  CustomerDisplayState,
  ScanFeedback,
  SyncMessage,
} from '../types';

const ROOM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const PEER_PREFIX = 'ftbpos-';

export function generateRoomCode(length = 6): string {
  let code = '';
  for (let i = 0; i < length; i++) {
    code += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
  }
  return code;
}

export function normalizeRoomCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 10);
}

export function buildPairingUrl(role: 'scanner' | 'customer', roomCode: string): string {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('mode', role);
  url.searchParams.set('room', normalizeRoomCode(roomCode));
  return url.toString();
}

export function parsePairingInput(raw: string): { room: string; mode?: 'scanner' | 'customer' } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    const room = url.searchParams.get('room');
    const mode = url.searchParams.get('mode');
    if (room) {
      return {
        room: normalizeRoomCode(room),
        mode: mode === 'scanner' || mode === 'customer' ? mode : undefined,
      };
    }
  } catch {
    // Plain room code string
  }
  const clean = normalizeRoomCode(trimmed);
  if (clean.length >= 4) {
    return { room: clean };
  }
  return null;
}

export type HostStatus = 'offline' | 'starting' | 'ready' | 'error';

export interface SyncHostCallbacks {
  onStatusChange: (status: HostStatus, error?: string) => void;
  onDevicesChange: (devices: ConnectedDevice[]) => void;
  onRemoteScan: (
    jan: string,
    requestId: string,
    deviceName: string,
    reply: (feedback: ScanFeedback) => void
  ) => void;
  getLatestCustomerState: () => CustomerDisplayState;
}

interface BroadcastEnvelope {
  senderId: string;
  target: 'host' | 'clients';
  targetClientId?: string;
  payload: SyncMessage;
}

/**
 * Host controller running on the Main Register.
 * Supports BOTH:
 *  - WebRTC P2P (PeerJS) for cross-device sync (Phone + Windows Tablet + Chromebook)
 *  - BroadcastChannel for zero-latency same-browser multi-tab testing / dual-monitor setup
 */
export class PosSyncHost {
  private roomCode: string;
  private callbacks: SyncHostCallbacks;
  private peer: Peer | null = null;
  private connections = new Map<string, DataConnection>();
  private devices = new Map<string, ConnectedDevice>();
  private channel: BroadcastChannel | null = null;
  private hostInstanceId = `host-${Math.random().toString(36).slice(2, 9)}`;
  private destroyed = false;

  constructor(roomCode: string, callbacks: SyncHostCallbacks) {
    this.roomCode = normalizeRoomCode(roomCode);
    this.callbacks = callbacks;
  }

  start(): void {
    if (this.destroyed) return;
    this.callbacks.onStatusChange('starting');

    // 1. Always start local BroadcastChannel for instant same-browser multi-tab sync
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(`ftbpos-room-${this.roomCode}`);
      this.channel.onmessage = (ev: MessageEvent<BroadcastEnvelope>) => {
        const env = ev.data;
        if (!env || env.senderId === this.hostInstanceId || env.target !== 'host') return;
        this.handleIncomingMessage(env.senderId, env.payload, 'local');
      };
    }

    // 2. Start PeerJS WebRTC Host for cross-device sync
    const peerId = `${PEER_PREFIX}${this.roomCode}`;
    try {
      const peer = new Peer(peerId, {
        debug: 0,
      });
      this.peer = peer;

      peer.on('open', () => {
        if (this.destroyed) return;
        this.callbacks.onStatusChange('ready');
      });

      peer.on('connection', (conn) => {
        if (this.destroyed) {
          conn.close();
          return;
        }
        this.attachPeerConnection(conn);
      });

      peer.on('disconnected', () => {
        if (this.destroyed) return;
        // Attempt gentle reconnect to signaling server
        try {
          peer.reconnect();
        } catch {
          // ignore
        }
      });

      peer.on('error', (err) => {
        if (this.destroyed) return;
        const type = (err as { type?: string })?.type;
        if (type === 'unavailable-id') {
          this.callbacks.onStatusChange(
            'error',
            'このルームコードは別の端末で使用中です。「コード再発行」を押してください。'
          );
        } else if (type === 'network' || type === 'server-error') {
          // Even if cloud signaling fails, local BroadcastChannel still works!
          this.callbacks.onStatusChange(
            'error',
            'インターネット連携サーバーに接続できません（単独レジ・同一PC別タブ連携は引き続き利用可能です）。'
          );
        } else {
          this.callbacks.onStatusChange('error', `連携エラー: ${err.message || type || '不明'}`);
        }
      });
    } catch (err) {
      this.callbacks.onStatusChange(
        'error',
        err instanceof Error ? err.message : '連携機能の起動に失敗しました'
      );
    }
  }

  private attachPeerConnection(conn: DataConnection): void {
    this.connections.set(conn.peer, conn);

    conn.on('open', () => {
      // Send initial state right away
      this.sendToPeer(conn.peer, {
        type: 'CUSTOMER_STATE',
        state: this.callbacks.getLatestCustomerState(),
      });
    });

    conn.on('data', (raw) => {
      if (!raw || typeof raw !== 'object') return;
      this.handleIncomingMessage(conn.peer, raw as SyncMessage, 'peer');
    });

    const cleanup = () => {
      this.connections.delete(conn.peer);
      if (this.devices.delete(conn.peer)) {
        this.emitDevices();
      }
    };

    conn.on('close', cleanup);
    conn.on('error', cleanup);
  }

  private handleIncomingMessage(
    senderId: string,
    msg: SyncMessage,
    transport: 'peer' | 'local'
  ): void {
    switch (msg.type) {
      case 'HELLO': {
        this.devices.set(senderId, {
          peerId: senderId,
          role: msg.role,
          deviceName: msg.deviceName,
          connectedAt: Date.now(),
          transport,
        });
        this.emitDevices();
        this.sendToClient(senderId, transport, {
          type: 'CUSTOMER_STATE',
          state: this.callbacks.getLatestCustomerState(),
        });
        break;
      }
      case 'REQUEST_STATE': {
        this.sendToClient(senderId, transport, {
          type: 'CUSTOMER_STATE',
          state: this.callbacks.getLatestCustomerState(),
        });
        break;
      }
      case 'SCAN_BARCODE': {
        this.callbacks.onRemoteScan(msg.jan, msg.requestId, msg.deviceName, (feedback) => {
          this.sendToClient(senderId, transport, {
            type: 'SCAN_RESULT',
            requestId: msg.requestId,
            feedback,
          });
        });
        break;
      }
      case 'PING': {
        this.sendToClient(senderId, transport, { type: 'PONG', ts: msg.ts });
        break;
      }
    }
  }

  private sendToPeer(peerId: string, msg: SyncMessage): void {
    const conn = this.connections.get(peerId);
    if (conn && conn.open) {
      try {
        conn.send(msg);
      } catch {
        // ignore broken pipe
      }
    }
  }

  private sendToClient(clientId: string, transport: 'peer' | 'local', msg: SyncMessage): void {
    if (transport === 'local') {
      this.channel?.postMessage({
        senderId: this.hostInstanceId,
        target: 'clients',
        targetClientId: clientId,
        payload: msg,
      } satisfies BroadcastEnvelope);
    } else {
      this.sendToPeer(clientId, msg);
    }
  }

  broadcastCustomerState(state: CustomerDisplayState): void {
    const msg: SyncMessage = { type: 'CUSTOMER_STATE', state };
    for (const conn of this.connections.values()) {
      if (conn.open) {
        try {
          conn.send(msg);
        } catch {
          // ignore
        }
      }
    }
    this.channel?.postMessage({
      senderId: this.hostInstanceId,
      target: 'clients',
      payload: msg,
    } satisfies BroadcastEnvelope);
  }

  private emitDevices(): void {
    this.callbacks.onDevicesChange(Array.from(this.devices.values()));
  }

  stop(): void {
    this.destroyed = true;
    for (const conn of this.connections.values()) {
      try {
        conn.close();
      } catch {
        // ignore
      }
    }
    this.connections.clear();
    this.devices.clear();
    this.emitDevices();

    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // ignore
      }
      this.peer = null;
    }
    if (this.channel) {
      this.channel.close();
      this.channel = null;
    }
    this.callbacks.onStatusChange('offline');
  }
}

export type ClientStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface SyncClientCallbacks {
  onStatusChange: (
    status: ClientStatus,
    transport?: 'peer' | 'local',
    error?: string
  ) => void;
  onCustomerState?: (state: CustomerDisplayState) => void;
  onScanResult?: (feedback: ScanFeedback) => void;
}

/**
 * Client controller running on Handheld Scanner (Phone) or Customer Display (Chromebook).
 * Automatically attempts BOTH local BroadcastChannel (for same-browser tab sync)
 * and PeerJS WebRTC P2P (for cross-device sync over Wi-Fi/internet).
 */
export class PosSyncClient {
  private roomCode: string;
  private role: 'scanner' | 'customer';
  private deviceName: string;
  private callbacks: SyncClientCallbacks;

  private peer: Peer | null = null;
  private conn: DataConnection | null = null;
  private channel: BroadcastChannel | null = null;
  private clientId = `client-${Math.random().toString(36).slice(2, 9)}`;
  private activeTransport: 'peer' | 'local' | null = null;
  private destroyed = false;
  private reconnectTimer: number | null = null;

  constructor(
    roomCode: string,
    role: 'scanner' | 'customer',
    deviceName: string,
    callbacks: SyncClientCallbacks
  ) {
    this.roomCode = normalizeRoomCode(roomCode);
    this.role = role;
    this.deviceName = deviceName;
    this.callbacks = callbacks;
  }

  connect(): void {
    if (this.destroyed) return;
    this.callbacks.onStatusChange('connecting');

    // 1. Try local BroadcastChannel first (instant if host is open in another tab)
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(`ftbpos-room-${this.roomCode}`);
      this.channel.onmessage = (ev: MessageEvent<BroadcastEnvelope>) => {
        const env = ev.data;
        if (!env || env.senderId === this.clientId || env.target !== 'clients') return;
        if (env.targetClientId && env.targetClientId !== this.clientId) return;

        if (this.activeTransport !== 'local') {
          this.activeTransport = 'local';
          this.callbacks.onStatusChange('connected', 'local');
        }
        this.handleMessage(env.payload);
      };

      this.postLocal({
        type: 'HELLO',
        role: this.role,
        deviceName: this.deviceName,
      });
    }

    // 2. Also connect via PeerJS WebRTC for cross-device operation
    this.startPeerConnection();
  }

  private startPeerConnection(): void {
    if (this.destroyed) return;
    try {
      const peer = new Peer({ debug: 0 });
      this.peer = peer;

      peer.on('open', () => {
        if (this.destroyed || this.activeTransport === 'local') return;
        this.openDataConnection();
      });

      peer.on('error', (err) => {
        if (this.destroyed || this.activeTransport === 'local') return;
        const type = (err as { type?: string })?.type;
        if (type === 'peer-unavailable') {
          this.callbacks.onStatusChange(
            'error',
            undefined,
            `ルーム「${this.roomCode}」の親機レジが見つかりません。親機で「端末連携」がONになっているか確認してください。`
          );
          this.scheduleReconnect();
        } else {
          this.callbacks.onStatusChange(
            'error',
            undefined,
            `接続エラー (${type || err.message})。自動で再接続します...`
          );
          this.scheduleReconnect();
        }
      });
    } catch (err) {
      if (this.activeTransport !== 'local') {
        this.callbacks.onStatusChange(
          'error',
          undefined,
          err instanceof Error ? err.message : '接続初期化エラー'
        );
      }
    }
  }

  private openDataConnection(): void {
    if (!this.peer || this.destroyed) return;
    const targetPeerId = `${PEER_PREFIX}${this.roomCode}`;
    const conn = this.peer.connect(targetPeerId, { reliable: true });
    this.conn = conn;

    conn.on('open', () => {
      if (this.destroyed) return;
      this.activeTransport = 'peer';
      this.callbacks.onStatusChange('connected', 'peer');
      conn.send({
        type: 'HELLO',
        role: this.role,
        deviceName: this.deviceName,
      } satisfies SyncMessage);
    });

    conn.on('data', (raw) => {
      if (!raw || typeof raw !== 'object') return;
      this.handleMessage(raw as SyncMessage);
    });

    conn.on('close', () => {
      if (this.destroyed) return;
      if (this.activeTransport === 'peer') {
        this.activeTransport = null;
        this.callbacks.onStatusChange('connecting', undefined, '親機との接続が切れました。再接続中...');
        this.scheduleReconnect();
      }
    });

    conn.on('error', () => {
      if (this.destroyed) return;
      if (this.activeTransport !== 'local') {
        this.scheduleReconnect();
      }
    });
  }

  private scheduleReconnect(): void {
    if (this.destroyed || this.reconnectTimer !== null) return;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.destroyed || this.activeTransport) return;
      if (this.peer && !this.peer.destroyed && this.peer.open) {
        this.openDataConnection();
      } else {
        if (this.peer) {
          try {
            this.peer.destroy();
          } catch {
            // ignore
          }
          this.peer = null;
        }
        this.startPeerConnection();
      }
    }, 3000);
  }

  private handleMessage(msg: SyncMessage): void {
    if (msg.type === 'CUSTOMER_STATE') {
      this.callbacks.onCustomerState?.(msg.state);
    } else if (msg.type === 'SCAN_RESULT') {
      this.callbacks.onScanResult?.(msg.feedback);
    }
  }

  private postLocal(msg: SyncMessage): void {
    this.channel?.postMessage({
      senderId: this.clientId,
      target: 'host',
      payload: msg,
    } satisfies BroadcastEnvelope);
  }

  sendBarcode(jan: string): string | null {
    const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const msg: SyncMessage = {
      type: 'SCAN_BARCODE',
      jan,
      requestId,
      deviceName: this.deviceName,
    };

    if (this.activeTransport === 'local') {
      this.postLocal(msg);
      return requestId;
    }
    if (this.conn && this.conn.open) {
      this.conn.send(msg);
      return requestId;
    }
    return null;
  }

  requestState(): void {
    const msg: SyncMessage = { type: 'REQUEST_STATE' };
    if (this.activeTransport === 'local') {
      this.postLocal(msg);
    } else if (this.conn && this.conn.open) {
      this.conn.send(msg);
    }
  }

  disconnect(): void {
    this.destroyed = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.conn) {
      try {
        this.conn.close();
      } catch {
        // ignore
      }
      this.conn = null;
    }
    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // ignore
      }
      this.peer = null;
    }
    if (this.channel) {
      this.channel.close();
      this.channel = null;
    }
    this.activeTransport = null;
    this.callbacks.onStatusChange('disconnected');
  }
}
