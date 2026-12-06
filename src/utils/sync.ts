import Peer, { type DataConnection } from 'peerjs';
import type {
  ConnectedDevice,
  CustomerDisplayState,
  ScanFeedback,
  SyncMessage,
} from '../types';

const ROOM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const PEER_PREFIX = 'ftbpos-';
const RELAY_BASE = 'https://ntfy.sh';
const RELAY_PREFIX = 'ftbpos26';

export type TransportKind = 'relay' | 'peer' | 'local';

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

export function parsePairingInput(
  raw: string
): { room: string; mode?: 'scanner' | 'customer' } | null {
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
    // Plain room code
  }
  const clean = normalizeRoomCode(trimmed);
  if (clean.length >= 4) {
    return { room: clean };
  }
  return null;
}

interface WireEnvelope {
  msgId: string;
  senderId: string;
  target: 'host' | 'clients';
  targetClientId?: string;
  payload: SyncMessage;
}

function makeMsgId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Compact CustomerDisplayState for HTTPS relay (under 3.8KB limit).
 * Strips large base64 images (CustomerView hydrates images from local DB or P2P when available).
 */
function compactStateForRelay(state: CustomerDisplayState): CustomerDisplayState {
  const stripImg = <T extends { imageDataUrl?: string }>(obj: T): T => ({
    ...obj,
    imageDataUrl:
      obj.imageDataUrl && obj.imageDataUrl.length < 220 ? obj.imageDataUrl : undefined,
  });

  return {
    ...state,
    cart: state.cart.slice(0, 20).map((c) => ({
      ...stripImg(c),
      story: c.story.slice(0, 90),
    })),
    spotlightProduct: state.spotlightProduct
      ? {
          ...stripImg(state.spotlightProduct),
          story: state.spotlightProduct.story.slice(0, 180),
        }
      : null,
    showcaseProducts: state.showcaseProducts.slice(0, 6).map((p) => ({
      ...stripImg(p),
      story: p.story.slice(0, 110),
    })),
  };
}

async function publishToRelay(topic: string, envelope: WireEnvelope): Promise<boolean> {
  try {
    let body = JSON.stringify(envelope);
    // Keep safely under ntfy.sh 4KB message cap
    if (body.length > 3700 && envelope.payload.type === 'CUSTOMER_STATE') {
      const ultraCompact: WireEnvelope = {
        ...envelope,
        payload: {
          type: 'CUSTOMER_STATE',
          state: {
            ...compactStateForRelay(envelope.payload.state),
            showcaseProducts: [],
          },
        },
      };
      body = JSON.stringify(ultraCompact);
    }
    const res = await fetch(`${RELAY_BASE}/${topic}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body,
    });
    return res.ok;
  } catch {
    return false;
  }
}

function createDeduper() {
  const seen = new Set<string>();
  const queue: string[] = [];
  return (msgId: string | undefined): boolean => {
    if (!msgId) return false;
    if (seen.has(msgId)) return true;
    seen.add(msgId);
    queue.push(msgId);
    if (queue.length > 250) {
      const oldest = queue.shift();
      if (oldest) seen.delete(oldest);
    }
    return false;
  };
}

const PEER_ICE_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
};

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

/**
 * Host controller running on the Main Register.
 * Runs 3 transports simultaneously for 100% reliability on phones, tablets & Chromebooks:
 *  1. HTTPS 443 Real-time Relay (ntfy.sh SSE + POST) — works across 4G/5G & restricted school Wi-Fi
 *  2. WebRTC P2P (PeerJS) — carries full product photos directly when LAN/NAT allows
 *  3. BroadcastChannel — zero-latency same-browser multi-tab testing
 */
export class PosSyncHost {
  private roomCode: string;
  private callbacks: SyncHostCallbacks;
  private peer: Peer | null = null;
  private connections = new Map<string, DataConnection>();
  private devices = new Map<string, ConnectedDevice>();
  private channel: BroadcastChannel | null = null;
  private relayEventSource: EventSource | null = null;
  private relayReady = false;
  private peerReady = false;
  private hostInstanceId = `host-${Math.random().toString(36).slice(2, 9)}`;
  private isDuplicate = createDeduper();
  private destroyed = false;

  private get u2hTopic(): string {
    return `${RELAY_PREFIX}-u2h-${this.roomCode.toLowerCase()}`;
  }

  private get h2uTopic(): string {
    return `${RELAY_PREFIX}-h2u-${this.roomCode.toLowerCase()}`;
  }

  constructor(roomCode: string, callbacks: SyncHostCallbacks) {
    this.roomCode = normalizeRoomCode(roomCode);
    this.callbacks = callbacks;
  }

  start(): void {
    if (this.destroyed) return;
    this.callbacks.onStatusChange('starting');

    // 1. Local BroadcastChannel (instant same-browser sync)
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(`ftbpos-room-${this.roomCode}`);
      this.channel.onmessage = (ev: MessageEvent<WireEnvelope>) => {
        const env = ev.data;
        if (!env || env.senderId === this.hostInstanceId || env.target !== 'host') return;
        this.handleEnvelope(env, 'local');
      };
    }

    // 2. Primary Cross-Device Transport: HTTPS 443 SSE Relay (works on all mobile & school networks!)
    this.startRelayListener();

    // 3. Secondary P2P Transport: PeerJS WebRTC (optional upgrade for full photo sync)
    this.startPeerHost();
  }

  private updateCombinedStatus(err?: string): void {
    if (this.destroyed) return;
    if (this.relayReady || this.peerReady) {
      this.callbacks.onStatusChange('ready');
    } else if (err) {
      this.callbacks.onStatusChange('error', err);
    }
  }

  private startRelayListener(): void {
    if (this.destroyed || typeof EventSource === 'undefined') return;
    try {
      const es = new EventSource(`${RELAY_BASE}/${this.u2hTopic}/sse`);
      this.relayEventSource = es;

      es.addEventListener('open', () => {
        if (this.destroyed) return;
        this.relayReady = true;
        this.updateCombinedStatus();
      });

      es.onmessage = (ev) => {
        if (this.destroyed) return;
        try {
          const outer = JSON.parse(ev.data) as { event?: string; message?: string };
          if (outer.event === 'open') {
            this.relayReady = true;
            this.updateCombinedStatus();
            return;
          }
          if (outer.event !== 'message' || !outer.message) return;
          const env = JSON.parse(outer.message) as WireEnvelope;
          if (!env || env.senderId === this.hostInstanceId || env.target !== 'host') return;
          this.handleEnvelope(env, 'relay');
        } catch {
          // ignore keepalive or malformed frame
        }
      };

      es.onerror = () => {
        if (this.destroyed) return;
        // EventSource auto-reconnects; only surface warning if peer isn't ready either
        if (!this.relayReady && !this.peerReady) {
          this.callbacks.onStatusChange(
            'starting',
            'HTTPSリレーへ再接続中...（単独レジ・同一PC別タブはそのまま利用可能）'
          );
        }
      };
    } catch {
      // fallback to peer/local
    }
  }

  private startPeerHost(): void {
    if (this.destroyed) return;
    const peerId = `${PEER_PREFIX}${this.roomCode}`;
    try {
      const peer = new Peer(peerId, {
        debug: 0,
        config: PEER_ICE_CONFIG,
      });
      this.peer = peer;

      peer.on('open', () => {
        if (this.destroyed) return;
        this.peerReady = true;
        this.updateCombinedStatus();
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
        try {
          peer.reconnect();
        } catch {
          // ignore
        }
      });

      peer.on('error', () => {
        // Silently tolerate PeerJS errors when HTTPS relay is already active!
        if (!this.relayReady && !this.destroyed) {
          this.updateCombinedStatus();
        }
      });
    } catch {
      // Relay still handles connectivity
    }
  }

  private attachPeerConnection(conn: DataConnection): void {
    this.connections.set(conn.peer, conn);

    conn.on('open', () => {
      this.sendViaPeer(conn.peer, {
        msgId: makeMsgId(),
        senderId: this.hostInstanceId,
        target: 'clients',
        targetClientId: conn.peer,
        payload: {
          type: 'CUSTOMER_STATE',
          state: this.callbacks.getLatestCustomerState(),
        },
      });
    });

    conn.on('data', (raw) => {
      if (!raw || typeof raw !== 'object') return;
      const maybeEnv = raw as Partial<WireEnvelope>;
      if (maybeEnv.payload && maybeEnv.senderId) {
        this.handleEnvelope(maybeEnv as WireEnvelope, 'peer');
      } else {
        this.handleEnvelope(
          {
            msgId: makeMsgId(),
            senderId: conn.peer,
            target: 'host',
            payload: raw as SyncMessage,
          },
          'peer'
        );
      }
    });

    const cleanup = () => {
      this.connections.delete(conn.peer);
    };
    conn.on('close', cleanup);
    conn.on('error', cleanup);
  }

  private handleEnvelope(env: WireEnvelope, transport: TransportKind): void {
    if (this.isDuplicate(env.msgId)) return;
    const msg = env.payload;
    const senderId = env.senderId;

    switch (msg.type) {
      case 'HELLO': {
        this.devices.set(senderId, {
          peerId: senderId,
          role: msg.role,
          deviceName: msg.deviceName,
          connectedAt: Date.now(),
          transport: transport === 'local' ? 'local' : 'peer',
        });
        this.emitDevices();
        this.replyToClient(senderId, transport, {
          type: 'CUSTOMER_STATE',
          state: this.callbacks.getLatestCustomerState(),
        });
        break;
      }
      case 'REQUEST_STATE': {
        this.replyToClient(senderId, transport, {
          type: 'CUSTOMER_STATE',
          state: this.callbacks.getLatestCustomerState(),
        });
        break;
      }
      case 'SCAN_BARCODE': {
        this.callbacks.onRemoteScan(msg.jan, msg.requestId, msg.deviceName, (feedback) => {
          this.replyToClient(senderId, transport, {
            type: 'SCAN_RESULT',
            requestId: msg.requestId,
            feedback,
          });
        });
        break;
      }
      case 'PING': {
        this.replyToClient(senderId, transport, { type: 'PONG', ts: msg.ts });
        break;
      }
    }
  }

  private sendViaPeer(peerId: string, env: WireEnvelope): void {
    const conn = this.connections.get(peerId);
    if (conn && conn.open) {
      try {
        conn.send(env);
      } catch {
        // ignore
      }
    }
  }

  private replyToClient(clientId: string, preferred: TransportKind, msg: SyncMessage): void {
    const env: WireEnvelope = {
      msgId: makeMsgId(),
      senderId: this.hostInstanceId,
      target: 'clients',
      targetClientId: clientId,
      payload: msg,
    };

    if (preferred === 'local') {
      this.channel?.postMessage(env);
      return;
    }

    // Send via peer if open, and always send via HTTPS relay as guaranteed delivery
    this.sendViaPeer(clientId, env);

    const relayEnv: WireEnvelope =
      msg.type === 'CUSTOMER_STATE'
        ? { ...env, payload: { type: 'CUSTOMER_STATE', state: compactStateForRelay(msg.state) } }
        : env;
    publishToRelay(this.h2uTopic, relayEnv);
  }

  broadcastCustomerState(state: CustomerDisplayState): void {
    const msgId = makeMsgId();
    const fullEnv: WireEnvelope = {
      msgId,
      senderId: this.hostInstanceId,
      target: 'clients',
      payload: { type: 'CUSTOMER_STATE', state },
    };

    // 1. Local BroadcastChannel (full state incl. images)
    this.channel?.postMessage(fullEnv);

    // 2. PeerJS P2P connections (full state incl. images)
    for (const conn of this.connections.values()) {
      if (conn.open) {
        try {
          conn.send(fullEnv);
        } catch {
          // ignore
        }
      }
    }

    // 3. HTTPS Relay (compact state for guaranteed cross-network delivery)
    if (this.relayReady) {
      const compactEnv: WireEnvelope = {
        msgId,
        senderId: this.hostInstanceId,
        target: 'clients',
        payload: { type: 'CUSTOMER_STATE', state: compactStateForRelay(state) },
      };
      publishToRelay(this.h2uTopic, compactEnv);
    }
  }

  private emitDevices(): void {
    this.callbacks.onDevicesChange(Array.from(this.devices.values()));
  }

  stop(): void {
    this.destroyed = true;
    this.relayReady = false;
    this.peerReady = false;

    if (this.relayEventSource) {
      this.relayEventSource.close();
      this.relayEventSource = null;
    }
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
    transport?: TransportKind,
    error?: string
  ) => void;
  onCustomerState?: (state: CustomerDisplayState) => void;
  onScanResult?: (feedback: ScanFeedback) => void;
}

/**
 * Client controller running on Handheld Scanner (Phone) or Customer Display (Chromebook).
 * Connects immediately over HTTPS 443 Relay (works on iPhone/Android 4G/5G & school Wi-Fi)
 * while also supporting BroadcastChannel (same-PC tabs) and PeerJS P2P upgrade.
 */
export class PosSyncClient {
  private roomCode: string;
  private role: 'scanner' | 'customer';
  private deviceName: string;
  private callbacks: SyncClientCallbacks;

  private peer: Peer | null = null;
  private conn: DataConnection | null = null;
  private channel: BroadcastChannel | null = null;
  private relayEventSource: EventSource | null = null;
  private clientId = `client-${Math.random().toString(36).slice(2, 9)}`;
  private activeTransport: TransportKind | null = null;
  private isDuplicate = createDeduper();
  private destroyed = false;
  private helloRetryTimer: number | null = null;
  private helloAttempts = 0;

  private get u2hTopic(): string {
    return `${RELAY_PREFIX}-u2h-${this.roomCode.toLowerCase()}`;
  }

  private get h2uTopic(): string {
    return `${RELAY_PREFIX}-h2u-${this.roomCode.toLowerCase()}`;
  }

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

    // 1. Local BroadcastChannel (instant same-browser multi-tab sync)
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(`ftbpos-room-${this.roomCode}`);
      this.channel.onmessage = (ev: MessageEvent<WireEnvelope>) => {
        const env = ev.data;
        if (!env || env.senderId === this.clientId || env.target !== 'clients') return;
        if (env.targetClientId && env.targetClientId !== this.clientId) return;
        this.markConnected('local');
        this.handleEnvelope(env);
      };

      this.postLocal({
        type: 'HELLO',
        role: this.role,
        deviceName: this.deviceName,
      });
    }

    // 2. Primary Cross-Device Transport: HTTPS 443 Relay (instant & firewall-proof!)
    this.startRelayClient();

    // 3. Optional P2P Upgrade (for high-res product photo transfer on LAN)
    this.startPeerUpgrade();
  }

  private markConnected(transport: TransportKind): void {
    if (this.destroyed) return;
    if (this.helloRetryTimer !== null) {
      clearInterval(this.helloRetryTimer);
      this.helloRetryTimer = null;
    }
    // Prefer 'local' > 'peer' > 'relay' label when multiple paths are open
    if (
      !this.activeTransport ||
      transport === 'local' ||
      (transport === 'peer' && this.activeTransport === 'relay')
    ) {
      this.activeTransport = transport;
      this.callbacks.onStatusChange('connected', transport);
    }
  }

  private startRelayClient(): void {
    if (this.destroyed || typeof EventSource === 'undefined') return;
    try {
      const es = new EventSource(`${RELAY_BASE}/${this.h2uTopic}/sse`);
      this.relayEventSource = es;

      const sendHelloViaRelay = () => {
        if (this.destroyed || this.activeTransport === 'local') return;
        this.helloAttempts++;
        publishToRelay(this.u2hTopic, {
          msgId: makeMsgId(),
          senderId: this.clientId,
          target: 'host',
          payload: {
            type: 'HELLO',
            role: this.role,
            deviceName: this.deviceName,
          },
        });
        if (this.helloAttempts >= 4 && !this.activeTransport) {
          this.callbacks.onStatusChange(
            'connecting',
            undefined,
            `ルーム「${this.roomCode}」の親機レジの応答を待っています。親機側で「連携親機（レジ画面）」が開いており、ルームコードが一致しているか確認してください。`
          );
        }
      };

      es.addEventListener('open', () => {
        if (this.destroyed) return;
        sendHelloViaRelay();
        if (this.helloRetryTimer === null) {
          this.helloRetryTimer = window.setInterval(() => {
            if (!this.activeTransport && !this.destroyed) {
              sendHelloViaRelay();
            }
          }, 3000);
        }
      });

      es.onmessage = (ev) => {
        if (this.destroyed) return;
        try {
          const outer = JSON.parse(ev.data) as { event?: string; message?: string };
          if (outer.event === 'open') {
            sendHelloViaRelay();
            return;
          }
          if (outer.event !== 'message' || !outer.message) return;
          const env = JSON.parse(outer.message) as WireEnvelope;
          if (!env || env.senderId === this.clientId || env.target !== 'clients') return;
          if (env.targetClientId && env.targetClientId !== this.clientId) return;

          this.markConnected('relay');
          this.handleEnvelope(env);
        } catch {
          // ignore non-JSON frame
        }
      };

      es.onerror = () => {
        if (this.destroyed || this.activeTransport) return;
        this.callbacks.onStatusChange(
          'connecting',
          undefined,
          'HTTPSリレーへ接続中...（自動で再接続します）'
        );
      };
    } catch {
      // fall through
    }
  }

  private startPeerUpgrade(): void {
    if (this.destroyed) return;
    try {
      const peer = new Peer({ debug: 0, config: PEER_ICE_CONFIG });
      this.peer = peer;

      peer.on('open', () => {
        if (this.destroyed || this.activeTransport === 'local') return;
        const targetPeerId = `${PEER_PREFIX}${this.roomCode}`;
        const conn = peer.connect(targetPeerId, { reliable: true });
        this.conn = conn;

        conn.on('open', () => {
          if (this.destroyed) return;
          this.markConnected('peer');
          conn.send({
            msgId: makeMsgId(),
            senderId: this.clientId,
            target: 'host',
            payload: {
              type: 'HELLO',
              role: this.role,
              deviceName: this.deviceName,
            },
          } satisfies WireEnvelope);
        });

        conn.on('data', (raw) => {
          if (!raw || typeof raw !== 'object') return;
          const maybeEnv = raw as Partial<WireEnvelope>;
          if (maybeEnv.payload) {
            this.handleEnvelope(maybeEnv as WireEnvelope);
          } else {
            this.handleEnvelope({
              msgId: makeMsgId(),
              senderId: targetPeerId,
              target: 'clients',
              payload: raw as SyncMessage,
            });
          }
        });
      });

      peer.on('error', () => {
        // Ignore silent WebRTC failures because HTTPS relay handles mobile & restricted Wi-Fi!
      });
    } catch {
      // ignore
    }
  }

  private handleEnvelope(env: WireEnvelope): void {
    if (this.isDuplicate(env.msgId)) return;
    const msg = env.payload;
    if (msg.type === 'CUSTOMER_STATE') {
      this.callbacks.onCustomerState?.(msg.state);
    } else if (msg.type === 'SCAN_RESULT') {
      this.callbacks.onScanResult?.(msg.feedback);
    }
  }

  private postLocal(msg: SyncMessage): void {
    this.channel?.postMessage({
      msgId: makeMsgId(),
      senderId: this.clientId,
      target: 'host',
      payload: msg,
    } satisfies WireEnvelope);
  }

  sendBarcode(jan: string): string | null {
    if (!this.activeTransport) return null;
    const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const env: WireEnvelope = {
      msgId: makeMsgId(),
      senderId: this.clientId,
      target: 'host',
      payload: {
        type: 'SCAN_BARCODE',
        jan,
        requestId,
        deviceName: this.deviceName,
      },
    };

    if (this.activeTransport === 'local') {
      this.channel?.postMessage(env);
      return requestId;
    }

    if (this.conn && this.conn.open) {
      try {
        this.conn.send(env);
      } catch {
        // fallback to relay below
      }
    }
    // Always publish via HTTPS relay as guaranteed delivery (deduped on host by msgId)
    publishToRelay(this.u2hTopic, env);
    return requestId;
  }

  requestState(): void {
    const env: WireEnvelope = {
      msgId: makeMsgId(),
      senderId: this.clientId,
      target: 'host',
      payload: { type: 'REQUEST_STATE' },
    };
    if (this.activeTransport === 'local') {
      this.channel?.postMessage(env);
      return;
    }
    if (this.conn && this.conn.open) {
      try {
        this.conn.send(env);
      } catch {
        // ignore
      }
    }
    publishToRelay(this.u2hTopic, env);
  }

  disconnect(): void {
    this.destroyed = true;
    if (this.helloRetryTimer !== null) {
      clearInterval(this.helloRetryTimer);
      this.helloRetryTimer = null;
    }
    if (this.relayEventSource) {
      this.relayEventSource.close();
      this.relayEventSource = null;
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
