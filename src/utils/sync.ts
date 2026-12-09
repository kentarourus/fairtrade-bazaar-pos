import Peer, { type DataConnection } from 'peerjs';
import type {
  ConnectedDevice,
  CustomerDisplayState,
  ScanFeedback,
  SyncMessage,
} from '../types';
import { generatePin4, type EncryptedBlob } from './sessionCrypto';

const PEER_PREFIX = 'ftbpos-';
const RELAY_BASE = 'https://ntfy.sh';
const RELAY_PREFIX = 'ftbpos26';
const RELAY_MAX_UTF8_BYTES = 3500;

export type TransportKind = 'relay' | 'peer' | 'local';
export type ClientRole = ConnectedDevice['role'];

/**
 * Generates a 4-digit numeric room/session code (0000-9999).
 */
export function generateRoomCode(_length = 4): string {
  return generatePin4();
}

export function normalizeRoomCode(input: string): string {
  const half = input.replace(/[０-９]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
  );
  return half
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 10);
}

export function buildPairingUrl(
  role: 'scanner' | 'customer' | 'dashboard' | 'register',
  roomCode: string
): string {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('mode', role);
  url.searchParams.set('room', normalizeRoomCode(roomCode));
  return url.toString();
}

export function parsePairingInput(
  raw: string
): { room: string; mode?: 'scanner' | 'customer' | 'dashboard' | 'register' } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    const room = url.searchParams.get('room');
    const mode = url.searchParams.get('mode');
    if (room) {
      return {
        room: normalizeRoomCode(room),
        mode:
          mode === 'scanner' ||
          mode === 'customer' ||
          mode === 'dashboard' ||
          mode === 'register'
            ? mode
            : undefined,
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

interface NtfyEventPayload {
  id?: string;
  event?: string;
  message?: string;
  attachment?: {
    url?: string;
    size?: number;
  };
}

const utf8Encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

function utf8ByteLength(str: string): number {
  if (utf8Encoder) return utf8Encoder.encode(str).length;
  return unescape(encodeURIComponent(str)).length;
}

function makeMsgId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function compactStateForRelay(
  state: CustomerDisplayState,
  includeShowcase: boolean
): CustomerDisplayState {
  const stripImg = <T extends { imageDataUrl?: string }>(obj: T): T => ({
    ...obj,
    imageDataUrl: undefined,
  });

  return {
    ...state,
    cart: state.cart.slice(0, 15).map((c) => ({
      ...stripImg(c),
      story: '',
      badges: c.badges.slice(0, 4),
    })),
    spotlightProduct: state.spotlightProduct
      ? {
          ...stripImg(state.spotlightProduct),
          story: state.spotlightProduct.story.slice(0, 120),
        }
      : null,
    lastCompletedSale: state.lastCompletedSale
      ? {
          ...state.lastCompletedSale,
          items: state.lastCompletedSale.items.slice(0, 12),
        }
      : null,
    showcaseProducts: includeShowcase
      ? state.showcaseProducts.slice(0, 3).map((p) => ({
          ...stripImg(p),
          story: p.story.slice(0, 70),
        }))
      : [],
  };
}

async function publishToRelay(topic: string, envelope: WireEnvelope): Promise<boolean> {
  try {
    let body = JSON.stringify(envelope);

    if (
      utf8ByteLength(body) > RELAY_MAX_UTF8_BYTES &&
      envelope.payload.type === 'CUSTOMER_STATE'
    ) {
      const medium: WireEnvelope = {
        ...envelope,
        payload: {
          type: 'CUSTOMER_STATE',
          state: compactStateForRelay(envelope.payload.state, true),
        },
      };
      body = JSON.stringify(medium);

      if (utf8ByteLength(body) > RELAY_MAX_UTF8_BYTES) {
        const lean: WireEnvelope = {
          ...envelope,
          payload: {
            type: 'CUSTOMER_STATE',
            state: compactStateForRelay(envelope.payload.state, false),
          },
        };
        body = JSON.stringify(lean);
      }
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

async function decodeNtfyEnvelope(outer: NtfyEventPayload): Promise<WireEnvelope | null> {
  if (outer.event !== 'message') return null;
  if (outer.message && outer.message.trim().startsWith('{')) {
    try {
      return JSON.parse(outer.message) as WireEnvelope;
    } catch {
      // fall through
    }
  }
  if (outer.attachment?.url) {
    try {
      const res = await fetch(outer.attachment.url);
      if (res.ok) {
        const txt = await res.text();
        return JSON.parse(txt) as WireEnvelope;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function createDeduper() {
  const seen = new Set<string>();
  const queue: string[] = [];
  return (msgId: string | undefined): boolean => {
    if (!msgId) return false;
    if (seen.has(msgId)) return true;
    seen.add(msgId);
    queue.push(msgId);
    if (queue.length > 300) {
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
  requiredPassHash?: string;
  getEncryptedSessionForClient?: (
    role: ClientRole,
    requestWriteAccess: boolean
  ) => Promise<EncryptedBlob | undefined>;
}

export class PosSyncHost {
  private roomCode: string;
  private callbacks: SyncHostCallbacks;
  private peer: Peer | null = null;
  private connections = new Map<string, DataConnection>();
  private devices = new Map<string, ConnectedDevice>();
  private authenticatedClients = new Set<string>();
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

    // 1. Local BroadcastChannel (instant same-browser tabs)
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(`ftbpos-room-${this.roomCode}`);
      this.channel.onmessage = (ev: MessageEvent<WireEnvelope>) => {
        const env = ev.data;
        if (!env || env.senderId === this.hostInstanceId || env.target !== 'host') return;
        void this.handleEnvelope(env, 'local');
      };
    }

    // 2. Primary Cross-Device Transport: HTTPS 443 SSE Relay
    this.startRelayListener();

    // 3. Secondary P2P Transport: PeerJS WebRTC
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

      es.onmessage = async (ev) => {
        if (this.destroyed) return;
        try {
          const outer = JSON.parse(ev.data) as NtfyEventPayload;
          if (outer.event === 'open') {
            this.relayReady = true;
            this.updateCombinedStatus();
            return;
          }
          const env = await decodeNtfyEnvelope(outer);
          if (!env || env.senderId === this.hostInstanceId || env.target !== 'host') return;
          await this.handleEnvelope(env, 'relay');
        } catch {
          // ignore keepalive frames
        }
      };

      es.onerror = () => {
        if (this.destroyed) return;
        if (!this.relayReady && !this.peerReady) {
          this.callbacks.onStatusChange(
            'starting',
            'HTTPSリレーへ接続中...（自動再接続します）'
          );
        }
      };
    } catch {
      // fallback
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
        if (!this.relayReady && !this.destroyed) {
          this.updateCombinedStatus();
        }
      });
    } catch {
      // Relay handles connectivity
    }
  }

  private attachPeerConnection(conn: DataConnection): void {
    this.connections.set(conn.peer, conn);

    // Wait for authenticated HELLO before sending WELCOME or state
    conn.on('data', (raw) => {
      if (!raw || typeof raw !== 'object') return;
      const maybeEnv = raw as Partial<WireEnvelope>;
      if (maybeEnv.payload && maybeEnv.senderId) {
        this.connections.set(maybeEnv.senderId, conn);
        void this.handleEnvelope(maybeEnv as WireEnvelope, 'peer');
      } else {
        void this.handleEnvelope(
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

  private isAuthorized(senderId: string): boolean {
    if (!this.callbacks.requiredPassHash) return true;
    return this.authenticatedClients.has(senderId);
  }

  private async handleEnvelope(env: WireEnvelope, transport: TransportKind): Promise<void> {
    if (this.isDuplicate(env.msgId)) return;
    const msg = env.payload;
    const senderId = env.senderId;

    switch (msg.type) {
      case 'HELLO': {
        const expectedHash = this.callbacks.requiredPassHash;
        if (expectedHash && msg.authHash !== expectedHash) {
          this.replyToClient(senderId, transport, {
            type: 'AUTH_FAILED',
            reason: '4桁コードまたはパスワードが正しくありません。',
          });
          return;
        }

        this.authenticatedClients.add(senderId);
        this.devices.set(senderId, {
          peerId: senderId,
          role: msg.role,
          deviceName: msg.deviceName,
          connectedAt: Date.now(),
          transport: transport === 'local' ? 'local' : 'peer',
        });
        this.emitDevices();

        const st = this.callbacks.getLatestCustomerState();
        const encryptedSession = this.callbacks.getEncryptedSessionForClient
          ? await this.callbacks.getEncryptedSessionForClient(
              msg.role,
              Boolean(msg.requestWriteAccess)
            )
          : undefined;

        this.replyToClient(senderId, transport, {
          type: 'WELCOME',
          bazaarName: st.bazaarName,
          totalAmount: st.totalAmount,
          totalCount: st.totalCount,
          encryptedSession,
        });

        if (msg.role === 'customer') {
          this.replyToClient(senderId, transport, {
            type: 'CUSTOMER_STATE',
            state: st,
          });
        }
        break;
      }
      case 'REQUEST_STATE': {
        if (!this.isAuthorized(senderId)) return;
        this.replyToClient(senderId, transport, {
          type: 'CUSTOMER_STATE',
          state: this.callbacks.getLatestCustomerState(),
        });
        break;
      }
      case 'SCAN_BARCODE': {
        if (!this.isAuthorized(senderId)) {
          this.replyToClient(senderId, transport, {
            type: 'AUTH_FAILED',
            reason: 'パスワード認証が必要です。再接続してください。',
          });
          return;
        }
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
        if (!this.isAuthorized(senderId)) return;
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

    this.sendViaPeer(clientId, env);
    publishToRelay(this.h2uTopic, env);
  }

  broadcastCustomerState(state: CustomerDisplayState): void {
    const msgId = makeMsgId();
    const fullEnv: WireEnvelope = {
      msgId,
      senderId: this.hostInstanceId,
      target: 'clients',
      payload: { type: 'CUSTOMER_STATE', state },
    };

    this.channel?.postMessage(fullEnv);

    for (const [peerId, conn] of this.connections.entries()) {
      if (conn.open && this.isAuthorized(peerId)) {
        try {
          conn.send(fullEnv);
        } catch {
          // ignore
        }
      }
    }

    if (this.relayReady && this.devices.size > 0) {
      publishToRelay(this.h2uTopic, fullEnv);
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
    this.authenticatedClients.clear();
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
  onWelcome?: (info: {
    bazaarName: string;
    totalAmount: number;
    totalCount: number;
    encryptedSession?: EncryptedBlob;
  }) => void;
  onAuthFailed?: (reason: string) => void;
  onCustomerState?: (state: CustomerDisplayState) => void;
  onScanResult?: (feedback: ScanFeedback) => void;
}

export interface SyncClientOptions {
  authHash?: string;
  requestWriteAccess?: boolean;
}

export class PosSyncClient {
  private roomCode: string;
  private role: ClientRole;
  private deviceName: string;
  private callbacks: SyncClientCallbacks;
  private authHash?: string;
  private requestWriteAccess: boolean;

  private peer: Peer | null = null;
  private conn: DataConnection | null = null;
  private channel: BroadcastChannel | null = null;
  private relayEventSource: EventSource | null = null;
  private clientId = `client-${Math.random().toString(36).slice(2, 9)}`;
  private activeTransport: TransportKind | null = null;
  private isDuplicate = createDeduper();
  private destroyed = false;
  private authRejected = false;
  private helloRetryTimer: number | null = null;
  private pollFallbackTimer: number | null = null;
  private lastPolledId = '';
  private helloAttempts = 0;

  private get u2hTopic(): string {
    return `${RELAY_PREFIX}-u2h-${this.roomCode.toLowerCase()}`;
  }

  private get h2uTopic(): string {
    return `${RELAY_PREFIX}-h2u-${this.roomCode.toLowerCase()}`;
  }

  constructor(
    roomCode: string,
    role: ClientRole,
    deviceName: string,
    callbacks: SyncClientCallbacks,
    options?: SyncClientOptions
  ) {
    this.roomCode = normalizeRoomCode(roomCode);
    this.role = role;
    this.deviceName = deviceName;
    this.callbacks = callbacks;
    this.authHash = options?.authHash;
    this.requestWriteAccess = Boolean(options?.requestWriteAccess);
  }

  private buildHelloPayload(): SyncMessage {
    return {
      type: 'HELLO',
      role: this.role,
      deviceName: this.deviceName,
      authHash: this.authHash,
      requestWriteAccess: this.requestWriteAccess,
    };
  }

  connect(): void {
    if (this.destroyed) return;
    this.callbacks.onStatusChange('connecting');

    // 1. Local BroadcastChannel
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(`ftbpos-room-${this.roomCode}`);
      this.channel.onmessage = (ev: MessageEvent<WireEnvelope>) => {
        const env = ev.data;
        if (!env || env.senderId === this.clientId || env.target !== 'clients') return;
        if (env.targetClientId && env.targetClientId !== this.clientId) return;
        this.handleEnvelope(env, 'local');
      };

      this.postLocal(this.buildHelloPayload());
    }

    // 2. Primary Cross-Device Transport: HTTPS 443 Relay
    this.startRelayClient();

    // 3. Optional P2P Upgrade
    this.startPeerUpgrade();
  }

  private stopHandshakeTimers(): void {
    if (this.helloRetryTimer !== null) {
      clearInterval(this.helloRetryTimer);
      this.helloRetryTimer = null;
    }
    if (this.pollFallbackTimer !== null) {
      clearInterval(this.pollFallbackTimer);
      this.pollFallbackTimer = null;
    }
  }

  private markConnected(transport: TransportKind): void {
    if (this.destroyed || this.authRejected) return;
    this.stopHandshakeTimers();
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
    if (this.destroyed) return;

    const sendHelloViaRelay = () => {
      if (this.destroyed || this.authRejected || this.activeTransport === 'local') return;
      this.helloAttempts++;
      publishToRelay(this.u2hTopic, {
        msgId: makeMsgId(),
        senderId: this.clientId,
        target: 'host',
        payload: this.buildHelloPayload(),
      });
      if (this.helloAttempts >= 4 && !this.activeTransport && !this.authRejected) {
        this.callbacks.onStatusChange(
          'connecting',
          undefined,
          `コード「${this.roomCode}」の親機レジの応答を待っています。親機側で「連携親機」が開いており、4桁コードが一致しているか確認してください。`
        );
      }
    };

    if (typeof EventSource !== 'undefined') {
      try {
        const es = new EventSource(`${RELAY_BASE}/${this.h2uTopic}/sse`);
        this.relayEventSource = es;

        es.addEventListener('open', () => {
          if (this.destroyed || this.authRejected) return;
          sendHelloViaRelay();
        });

        es.onmessage = async (ev) => {
          if (this.destroyed || this.authRejected) return;
          try {
            const outer = JSON.parse(ev.data) as NtfyEventPayload;
            if (outer.id) this.lastPolledId = outer.id;
            if (outer.event === 'open') {
              sendHelloViaRelay();
              return;
            }
            const env = await decodeNtfyEnvelope(outer);
            if (!env || env.senderId === this.clientId || env.target !== 'clients') return;
            if (env.targetClientId && env.targetClientId !== this.clientId) return;

            this.handleEnvelope(env, 'relay');
          } catch {
            // ignore
          }
        };

        es.onerror = () => {
          if (this.destroyed || this.activeTransport || this.authRejected) return;
          this.callbacks.onStatusChange(
            'connecting',
            undefined,
            'HTTPSリレーへ接続中...（自動で再試行しています）'
          );
        };
      } catch {
        // fall through to polling
      }
    }

    window.setTimeout(() => {
      if (!this.destroyed && !this.activeTransport && !this.authRejected) sendHelloViaRelay();
    }, 500);

    this.helloRetryTimer = window.setInterval(() => {
      if (!this.activeTransport && !this.destroyed && !this.authRejected) {
        sendHelloViaRelay();
      }
    }, 2500);

    this.pollFallbackTimer = window.setInterval(async () => {
      if (this.destroyed || this.activeTransport || this.authRejected) return;
      try {
        const since = this.lastPolledId || '15s';
        const res = await fetch(`${RELAY_BASE}/${this.h2uTopic}/json?poll=1&since=${since}`);
        if (!res.ok) return;
        const text = await res.text();
        const lines = text.split('\n').filter((l) => l.trim());
        for (const line of lines) {
          const outer = JSON.parse(line) as NtfyEventPayload;
          if (outer.id) this.lastPolledId = outer.id;
          const env = await decodeNtfyEnvelope(outer);
          if (!env || env.senderId === this.clientId || env.target !== 'clients') continue;
          if (env.targetClientId && env.targetClientId !== this.clientId) continue;
          this.handleEnvelope(env, 'relay');
        }
      } catch {
        // ignore transient poll error
      }
    }, 2200);
  }

  private startPeerUpgrade(): void {
    if (this.destroyed) return;
    try {
      const peer = new Peer({ debug: 0, config: PEER_ICE_CONFIG });
      this.peer = peer;

      peer.on('open', () => {
        if (this.destroyed || this.authRejected || this.activeTransport === 'local') return;
        const targetPeerId = `${PEER_PREFIX}${this.roomCode}`;
        const conn = peer.connect(targetPeerId, { reliable: true });
        this.conn = conn;

        conn.on('open', () => {
          if (this.destroyed || this.authRejected) return;
          conn.send({
            msgId: makeMsgId(),
            senderId: this.clientId,
            target: 'host',
            payload: this.buildHelloPayload(),
          } satisfies WireEnvelope);
        });

        conn.on('data', (raw) => {
          if (!raw || typeof raw !== 'object') return;
          const maybeEnv = raw as Partial<WireEnvelope>;
          if (maybeEnv.payload) {
            this.handleEnvelope(maybeEnv as WireEnvelope, 'peer');
          } else {
            this.handleEnvelope(
              {
                msgId: makeMsgId(),
                senderId: targetPeerId,
                target: 'clients',
                payload: raw as SyncMessage,
              },
              'peer'
            );
          }
        });
      });

      peer.on('error', () => {
        // Relay handles mobile/restricted Wi-Fi
      });
    } catch {
      // ignore
    }
  }

  private handleEnvelope(env: WireEnvelope, transport: TransportKind): void {
    if (this.isDuplicate(env.msgId)) return;
    const msg = env.payload;

    if (msg.type === 'AUTH_FAILED') {
      this.authRejected = true;
      this.stopHandshakeTimers();
      this.activeTransport = null;
      this.callbacks.onStatusChange('error', undefined, msg.reason);
      this.callbacks.onAuthFailed?.(msg.reason);
      return;
    }

    if (msg.type === 'WELCOME') {
      this.markConnected(transport);
      this.callbacks.onWelcome?.({
        bazaarName: msg.bazaarName,
        totalAmount: msg.totalAmount,
        totalCount: msg.totalCount,
        encryptedSession: msg.encryptedSession,
      });
    } else if (msg.type === 'CUSTOMER_STATE') {
      // Only treat broadcast CUSTOMER_STATE as connected if no auth was required or already connected
      if (!this.authHash || this.activeTransport) {
        this.markConnected(transport);
        this.callbacks.onCustomerState?.(msg.state);
      }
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
    if (!this.activeTransport || this.authRejected) return null;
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
        // relay below guarantees delivery
      }
    }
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
    this.stopHandshakeTimers();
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
