import Peer, { type DataConnection } from 'peerjs';
import type {
  ConnectedDevice,
  JanRequest,
  JanResponse,
  CustomerDisplayState,
  PendingRegisterRequest,
  ScanFeedback,
  SyncMessage,
} from '../types';
import {
  decryptSessionPayload,
  deriveRelayTopicNamespace,
  encryptSessionPayload,
  generatePin4,
  normalizePin4,
  type EncryptedBlob,
} from './sessionCrypto';

const PEER_PREFIX = 'ftbpos-v3-';
const RELAY_BASE = 'https://ntfy.sh';
const RELAY_PREFIX = 'ftbpos-v3';

export type TransportKind = 'local' | 'peer' | 'relay';
export type ClientRole = 'scanner' | 'customer' | 'register' | 'dashboard';

export function generateRoomCode(length = 4): string {
  if (length === 4) return generatePin4();
  let code = '';
  for (let i = 0; i < length; i++) {
    code += String(Math.floor(Math.random() * 10));
  }
  return code;
}

export function normalizeRoomCode(raw: string): string {
  const digits = normalizePin4(raw);
  if (digits.length > 0) return digits;
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
}

export function buildPairingUrl(
  mode: ClientRole,
  roomCode: string,
  channelId?: string
): string {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('mode', mode);
  url.searchParams.set('room', normalizeRoomCode(roomCode));
  if (channelId) {
    url.searchParams.set('ch', channelId);
  }
  return url.toString();
}

export function parsePairingInput(
  raw: string
): { room: string; mode?: ClientRole; channelId?: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    const room = normalizeRoomCode(url.searchParams.get('room') ?? '');
    const mode = url.searchParams.get('mode') as ClientRole | null;
    const channelId = url.searchParams.get('ch') || undefined;
    if (room.length >= 4) {
      return {
        room,
        mode:
          mode === 'scanner' || mode === 'customer' || mode === 'dashboard' || mode === 'register'
            ? mode
            : undefined,
        channelId,
      };
    }
  } catch {
    // plain code input
  }
  const code = normalizeRoomCode(trimmed);
  if (code.length >= 4) {
    return { room: code };
  }
  return null;
}

interface WireEnvelope {
  msgId: string;
  senderId: string;
  target: 'host' | 'clients';
  targetClientId?: string;
  payload?: SyncMessage;
  encrypted?: EncryptedBlob;
}

interface NtfyEventPayload {
  id?: string;
  event?: string;
  message?: string;
  attachment?: {
    url?: string;
  };
}

function makeMsgId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const utf8Encoder = new TextEncoder();
function utf8ByteLength(str: string): number {
  return utf8Encoder.encode(str).length;
}

/**
 * Strips heavy base64 product images for relay transport while keeping ALL cart line items intact
 * (CustomerView hydrates photos locally from its synced product catalog — zero truncation!).
 */
function stripImagesForRelay(state: CustomerDisplayState): CustomerDisplayState {
  const keepLightImage = (img?: string) =>
    img && !img.startsWith('data:') && img.length < 200 ? img : undefined;
  return {
    ...state,
    cart: state.cart.map((c) => ({
      ...c,
      imageDataUrl: keepLightImage(c.imageDataUrl),
      story: c.story.slice(0, 120),
    })),
    spotlightProduct: state.spotlightProduct
      ? {
          ...state.spotlightProduct,
          imageDataUrl: keepLightImage(state.spotlightProduct.imageDataUrl),
          story: state.spotlightProduct.story.slice(0, 220),
        }
      : null,
    showcaseProducts: state.showcaseProducts.slice(0, 6).map((p) => ({
      ...p,
      imageDataUrl: keepLightImage(p.imageDataUrl),
      story: p.story.slice(0, 160),
    })),
  };
}

const RELAY_MAX_UTF8_BYTES = 3400;

async function encodeEnvelopeForRelay(
  env: WireEnvelope,
  code4: string,
  relaySecret?: string
): Promise<string> {
  let prepared: WireEnvelope = env;
  if (env.payload?.type === 'CUSTOMER_STATE') {
    prepared = {
      ...env,
      payload: {
        type: 'CUSTOMER_STATE',
        state: stripImagesForRelay(env.payload.state),
      },
    };
  }

  // Encrypt non-HELLO / non-AUTH_FAILED payloads over public relay when secret is available
  if (
    relaySecret &&
    prepared.payload &&
    prepared.payload.type !== 'HELLO' &&
    prepared.payload.type !== 'AUTH_FAILED' &&
    prepared.payload.type !== 'APPROVAL_PENDING'
  ) {
    const blob = await encryptSessionPayload(code4, relaySecret, prepared.payload);
    if (blob) {
      prepared = {
        msgId: prepared.msgId,
        senderId: prepared.senderId,
        target: prepared.target,
        targetClientId: prepared.targetClientId,
        encrypted: blob,
      };
    }
  }

  let body = JSON.stringify(prepared);
  if (utf8ByteLength(body) > RELAY_MAX_UTF8_BYTES && env.payload?.type === 'CUSTOMER_STATE') {
    // Keep ALL cart items (never truncate items!) — only drop showcaseProducts first
    const compactState: CustomerDisplayState = {
      ...stripImagesForRelay(env.payload.state),
      showcaseProducts: [],
    };
    const fallback: WireEnvelope = {
      ...env,
      payload: { type: 'CUSTOMER_STATE', state: compactState },
    };
    if (relaySecret) {
      const blob = await encryptSessionPayload(code4, relaySecret, fallback.payload);
      if (blob) {
        body = JSON.stringify({
          msgId: fallback.msgId,
          senderId: fallback.senderId,
          target: fallback.target,
          targetClientId: fallback.targetClientId,
          encrypted: blob,
        } satisfies WireEnvelope);
        return body;
      }
    }
    body = JSON.stringify(fallback);
  }
  return body;
}

async function publishToRelay(
  topic: string,
  env: WireEnvelope,
  code4: string,
  relaySecret?: string,
  keepalive = false
): Promise<boolean> {
  try {
    const body = await encodeEnvelopeForRelay(env, code4, relaySecret);
    const res = await fetch(`${RELAY_BASE}/${topic}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body,
      ...(keepalive ? { keepalive: true } : {}),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function decodeNtfyEnvelope(
  outer: NtfyEventPayload,
  code4: string,
  relaySecret?: string
): Promise<WireEnvelope | null> {
  if (outer.event !== 'message') return null;
  let env: WireEnvelope | null = null;
  if (outer.message && outer.message.trim().startsWith('{')) {
    try {
      env = JSON.parse(outer.message) as WireEnvelope;
    } catch {
      env = null;
    }
  }
  if (!env && outer.attachment?.url) {
    try {
      const res = await fetch(outer.attachment.url);
      if (res.ok) {
        env = JSON.parse(await res.text()) as WireEnvelope;
      }
    } catch {
      return null;
    }
  }
  if (!env) return null;
  if (!env.payload && env.encrypted && relaySecret) {
    const decrypted = await decryptSessionPayload<SyncMessage>(code4, relaySecret, env.encrypted);
    if (!decrypted) return null;
    env = { ...env, payload: decrypted };
  }
  return env.payload ? env : null;
}

function createDeduper() {
  const seen = new Set<string>();
  const queue: string[] = [];
  return (msgId: string | undefined): boolean => {
    if (!msgId) return false;
    if (seen.has(msgId)) return true;
    seen.add(msgId);
    queue.push(msgId);
    if (queue.length > 400) {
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
  onJanRequest?: (request: JanRequest, device: ConnectedDevice) => Promise<JanResponse>;
  onStatusChange: (status: HostStatus, error?: string) => void;
  onDevicesChange: (devices: ConnectedDevice[]) => void;
  onPendingApprovalsChange?: (pending: PendingRegisterRequest[]) => void;
  onRemoteScan: (
    jan: string,
    requestId: string,
    deviceName: string,
    reply: (feedback: ScanFeedback) => void,
    quantity?: number
  ) => void;
  onRemoteUndo?: (
    productId: string | undefined,
    jan: string | undefined,
    requestId: string,
    deviceName: string,
    reply: (feedback: ScanFeedback) => void
  ) => void;
  getLatestCustomerState: () => CustomerDisplayState;
  requiredPassHash?: string;
  relaySecret?: string;
  channelId?: string;
  requireRegisterApproval?: boolean;
  getEncryptedSessionForClient?: (
    role: ClientRole,
    requestWriteAccess: boolean
  ) => Promise<EncryptedBlob | undefined>;
}

interface PendingApprovalInternal {
  req: PendingRegisterRequest;
  requestWriteAccess: boolean;
}

export class PosSyncHost {
  private roomCode: string;
  private callbacks: SyncHostCallbacks;
  private peer: Peer | null = null;
  private connections = new Map<string, DataConnection>();
  private devices = new Map<string, ConnectedDevice>();
  private authenticatedClients = new Set<string>();
  private kickedClients = new Set<string>();
  private pendingApprovals = new Map<string, PendingApprovalInternal>();
  private processedScanAcks = new Map<string, ScanFeedback>(); // Idempotency cache for retried scans
  private channel: BroadcastChannel | null = null;
  private relayEventSource: EventSource | null = null;
  private relayReconnectTimer: number | null = null;
  private pruneTimer: number | null = null;
  private relayReady = false;
  private peerReady = false;
  private hostInstanceId = `host-${Math.random().toString(36).slice(2, 9)}`;
  private isDuplicate = createDeduper();
  private destroyed = false;

  private get topicNs(): string {
    return deriveRelayTopicNamespace(
      this.roomCode,
      this.callbacks.requiredPassHash,
      this.callbacks.channelId
    );
  }

  private get u2hTopic(): string {
    return `${RELAY_PREFIX}-u2h-${this.topicNs}`;
  }

  private get h2uTopic(): string {
    return `${RELAY_PREFIX}-h2u-${this.topicNs}`;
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
      this.channel = new BroadcastChannel(`ftbpos-room-${this.topicNs}`);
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

    // 4. Periodically prune disconnected/stale devices so ghost entries never accumulate
    if (typeof window !== 'undefined' && this.pruneTimer === null) {
      this.pruneTimer = window.setInterval(() => {
        if (this.destroyed) return;
        if (this.relayEventSource?.readyState === 2) this.startRelayListener();
        const cutoff = Date.now() - 120000;
        let removed = false;
        for (const [id, dev] of this.devices.entries()) {
          if (dev.lastSeenAt < cutoff) {
            this.devices.delete(id);
            this.authenticatedClients.delete(id);
            removed = true;
          }
        }
        if (removed) this.emitDevices();
      }, 30000);
    }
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
          const env = await decodeNtfyEnvelope(outer, this.roomCode, this.callbacks.relaySecret);
          if (!env || env.senderId === this.hostInstanceId || env.target !== 'host') return;
          await this.handleEnvelope(env, 'relay');
        } catch {
          // ignore keepalive frames
        }
      };

      es.onerror = () => {
        if (this.destroyed) return;
        if (es.readyState === 2) {
          this.relayReady = false;
          if (!this.peerReady && this.relayReconnectTimer === null && typeof window !== 'undefined') {
            this.callbacks.onStatusChange(
              'starting',
              'HTTPSリレーへ再接続しています...'
            );
          }
          if (this.relayReconnectTimer === null && typeof window !== 'undefined') {
            this.relayReconnectTimer = window.setTimeout(() => {
              this.relayReconnectTimer = null;
              if (!this.destroyed && this.relayEventSource === es) {
                this.startRelayListener();
              }
            }, 3000);
          }
          return;
        }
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
    const peerId = `${PEER_PREFIX}${this.topicNs}`;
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
      for (const [id, value] of this.connections) {
        if (value === conn) this.connections.delete(id);
      }
    };
    conn.on('close', cleanup);
    conn.on('error', cleanup);
  }

  private isAuthorized(senderId: string): boolean {
    if (this.kickedClients.has(senderId)) return false;
    if (!this.callbacks.requiredPassHash) return true;
    return this.authenticatedClients.has(senderId);
  }

  private async admitClient(
    senderId: string,
    role: ClientRole,
    deviceName: string,
    transport: TransportKind,
    grantWriteAccess: boolean
  ): Promise<void> {
    this.kickedClients.delete(senderId);
    this.authenticatedClients.add(senderId);
    const now = Date.now();
    this.devices.set(senderId, {
      peerId: senderId,
      role,
      deviceName,
      connectedAt: now,
      lastSeenAt: now,
      transport,
    });
    this.emitDevices();

    const st = this.callbacks.getLatestCustomerState();
    const encryptedSession = this.callbacks.getEncryptedSessionForClient
      ? await this.callbacks.getEncryptedSessionForClient(role, grantWriteAccess)
      : undefined;

    this.replyToClient(senderId, transport, {
      type: 'WELCOME',
      bazaarName: st.bazaarName,
      totalAmount: st.totalAmount,
      totalCount: st.totalCount,
      channelId: this.callbacks.channelId,
      encryptedSession,
    });

    if (role === 'customer' || role === 'scanner') {
      this.replyToClient(senderId, transport, {
        type: 'CUSTOMER_STATE',
        state: this.callbacks.getLatestCustomerState(),
      });
    }
  }

  async approvePendingRegister(clientId: string, grantWriteKey = true): Promise<void> {
    const entry = this.pendingApprovals.get(clientId);
    if (!entry) return;
    this.pendingApprovals.delete(clientId);
    this.emitPendingApprovals();
    await this.admitClient(
      clientId,
      'register',
      entry.req.deviceName,
      entry.req.transport,
      grantWriteKey && entry.requestWriteAccess
    );
  }

  rejectPendingRegister(clientId: string): void {
    const entry = this.pendingApprovals.get(clientId);
    if (!entry) return;
    this.pendingApprovals.delete(clientId);
    this.emitPendingApprovals();
    this.replyToClient(clientId, entry.req.transport, {
      type: 'AUTH_FAILED',
      reason: '親機の管理者によってレジ端末の参加が拒否されました。',
    });
  }

  /**
   * Forcibly disconnects an authenticated client device from the host.
   */
  kickClient(clientId: string, reason = '親機の管理者によって接続が解除されました。'): void {
    const dev = this.devices.get(clientId);
    this.authenticatedClients.delete(clientId);
    this.kickedClients.add(clientId);
    this.devices.delete(clientId);
    this.emitDevices();

    this.replyToClient(clientId, dev?.transport ?? 'relay', {
      type: 'KICKED',
      reason,
    });

    const conn = this.connections.get(clientId);
    if (conn) {
      try {
        conn.close();
      } catch {
        // ignore
      }
      this.connections.delete(clientId);
    }
  }

  private async handleEnvelope(env: WireEnvelope, transport: TransportKind): Promise<void> {
    if (this.isDuplicate(env.msgId)) return;
    const msg = env.payload;
    if (!msg) return;
    const senderId = env.senderId;

    switch (msg.type) {
      case 'HELLO': {
        if (this.kickedClients.has(senderId)) {
          this.replyToClient(senderId, transport, {
            type: 'KICKED',
            reason: 'この端末は親機によって切断されています。ページを再読み込みして再参加してください。',
          });
          return;
        }
        const expectedHash = this.callbacks.requiredPassHash;
        if (expectedHash && msg.authHash !== expectedHash) {
          this.replyToClient(senderId, transport, {
            type: 'AUTH_FAILED',
            reason: '4桁コードまたはパスワードが正しくありません。',
          });
          return;
        }

        // Require explicit host admin approval for new sub-register terminals
        if (
          msg.role === 'register' &&
          this.callbacks.requireRegisterApproval !== false &&
          !this.authenticatedClients.has(senderId)
        ) {
          if (!this.pendingApprovals.has(senderId)) {
            this.pendingApprovals.set(senderId, {
              req: {
                clientId: senderId,
                deviceName: msg.deviceName,
                role: 'register',
                requestedAt: Date.now(),
                transport,
              },
              requestWriteAccess: Boolean(msg.requestWriteAccess),
            });
            this.emitPendingApprovals();
          }
          this.replyToClient(senderId, transport, {
            type: 'APPROVAL_PENDING',
            message: '親機レジの管理者による承認を待っています...',
          });
          return;
        }

        await this.admitClient(
          senderId,
          msg.role,
          msg.deviceName,
          transport,
          msg.role === 'register' && Boolean(msg.requestWriteAccess)
        );
        break;
      }
      case 'REQUEST_STATE': {
        if (!this.isAuthorized(senderId)) return;
        this.touchDevice(senderId);
        this.replyToClient(senderId, transport, {
          type: 'CUSTOMER_STATE',
          state: this.callbacks.getLatestCustomerState(),
        });
        break;
      }
      case 'JAN_REQUEST': {
        const device = this.devices.get(senderId);
        if (!this.isAuthorized(senderId) || device?.role !== 'scanner' || !this.callbacks.onJanRequest) return;
        this.touchDevice(senderId);
        const result = await this.callbacks.onJanRequest(msg.request, device)
          .catch(() => ({ error: '登録結果を親機の商品管理で確認してください。' }));
        if (this.isAuthorized(senderId) && this.devices.get(senderId)?.role === 'scanner') {
          this.replyToClient(senderId, transport, { type: 'JAN_RESPONSE', requestId: msg.requestId, result });
        }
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
        this.touchDevice(senderId);
        // Idempotent retry protection: if this requestId was already processed, resend cached ACK!
        const cached = this.processedScanAcks.get(msg.requestId);
        if (cached) {
          this.replyToClient(senderId, transport, {
            type: 'SCAN_RESULT',
            requestId: msg.requestId,
            feedback: cached,
          });
          return;
        }
        this.callbacks.onRemoteScan(
          msg.jan,
          msg.requestId,
          msg.deviceName,
          (feedback) => {
            this.cacheScanAck(msg.requestId, feedback);
            this.replyToClient(senderId, transport, {
              type: 'SCAN_RESULT',
              requestId: msg.requestId,
              feedback,
            });
          },
          msg.quantity
        );
        break;
      }
      case 'SCAN_UNDO': {
        if (!this.isAuthorized(senderId)) return;
        this.touchDevice(senderId);
        const cached = this.processedScanAcks.get(msg.requestId);
        if (cached) {
          this.replyToClient(senderId, transport, {
            type: 'SCAN_RESULT',
            requestId: msg.requestId,
            feedback: cached,
          });
          return;
        }
        if (this.callbacks.onRemoteUndo) {
          this.callbacks.onRemoteUndo(
            msg.productId,
            msg.jan,
            msg.requestId,
            msg.deviceName,
            (feedback) => {
              this.cacheScanAck(msg.requestId, feedback);
              this.replyToClient(senderId, transport, {
                type: 'SCAN_RESULT',
                requestId: msg.requestId,
                feedback,
              });
            }
          );
        }
        break;
      }
      case 'PING': {
        if (!this.isAuthorized(senderId)) return;
        this.touchDevice(senderId);
        // Keep the scanner interlock current even if a large cart update was lost.
        if (this.devices.get(senderId)?.role === 'scanner') {
          const { phase, updatedAt, tenderPreview, totalAmount, totalCount, bazaarName } =
            this.callbacks.getLatestCustomerState();
          this.replyToClient(senderId, transport, { type: 'PONG', ts: msg.ts,
            scannerState: { phase, updatedAt, tenderPreview, totalAmount, totalCount, bazaarName } });
        } else {
          this.replyToClient(senderId, transport, { type: 'PONG', ts: msg.ts });
        }
        break;
      }
      case 'GOODBYE': {
        if (this.devices.delete(senderId)) {
          this.authenticatedClients.delete(senderId);
          this.connections.delete(senderId);
          this.emitDevices();
        }
        break;
      }
    }
  }

  private cacheScanAck(requestId: string, feedback: ScanFeedback): void {
    this.processedScanAcks.set(requestId, feedback);
    if (this.processedScanAcks.size > 200) {
      const firstKey = this.processedScanAcks.keys().next().value;
      if (firstKey) this.processedScanAcks.delete(firstKey);
    }
  }

  private touchDevice(clientId: string): void {
    const existing = this.devices.get(clientId);
    if (existing) {
      existing.lastSeenAt = Date.now();
    }
  }

  private sendViaPeer(peerId: string, env: WireEnvelope): boolean {
    const conn = this.connections.get(peerId);
    if (conn && conn.open) {
      try {
        conn.send(env);
        return true;
      } catch {
        // fall back to relay
      }
    }
    return false;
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

    const delivered = this.sendViaPeer(clientId, env);
    if (delivered && preferred === 'peer' && msg.type === 'PONG') return;
    void publishToRelay(this.h2uTopic, env, this.roomCode, this.callbacks.relaySecret);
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
      void publishToRelay(this.h2uTopic, fullEnv, this.roomCode, this.callbacks.relaySecret);
    }
  }

  private emitDevices(): void {
    this.callbacks.onDevicesChange(Array.from(this.devices.values()));
  }

  private emitPendingApprovals(): void {
    this.callbacks.onPendingApprovalsChange?.(
      Array.from(this.pendingApprovals.values()).map((v) => v.req)
    );
  }

  stop(): void {
    this.destroyed = true;
    this.relayReady = false;
    this.peerReady = false;

    if (this.pruneTimer !== null) {
      clearInterval(this.pruneTimer);
      this.pruneTimer = null;
    }
    if (this.relayReconnectTimer !== null) {
      clearTimeout(this.relayReconnectTimer);
      this.relayReconnectTimer = null;
    }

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
    this.pendingApprovals.clear();
    this.emitDevices();
    this.emitPendingApprovals();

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

export type ClientStatus = 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'error';

export interface SyncClientCallbacks {
  onScannerState?: (state: NonNullable<Extract<SyncMessage, {type:'PONG'}>['scannerState']>) => void;
  onStatusChange: (
    status: ClientStatus,
    transport?: TransportKind,
    error?: string
  ) => void;
  onWelcome?: (info: {
    bazaarName: string;
    totalAmount: number;
    totalCount: number;
    channelId?: string;
    encryptedSession?: EncryptedBlob;
  }) => void;
  onApprovalPending?: (message: string) => void;
  onAuthFailed?: (reason: string) => void;
  onKicked?: (reason: string) => void;
  onCustomerState?: (state: CustomerDisplayState) => void;
  onScanResult?: (feedback: ScanFeedback, requestId: string) => void;
  onScanDeliveryState?: (pendingCount: number) => void;
}

export interface SyncClientOptions {
  authHash?: string;
  relaySecret?: string;
  channelId?: string;
  requestWriteAccess?: boolean;
}

interface PendingAck {
  env: WireEnvelope;
  attempts: number;
  timer: number;
}

export class PosSyncClient {
  private janReplies = new Map<string, (result: JanResponse) => void>();
  private roomCode: string;
  private role: ClientRole;
  private deviceName: string;
  private callbacks: SyncClientCallbacks;
  private authHash?: string;
  private relaySecret?: string;
  private channelId?: string;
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
  private heartbeatTimer: number | null = null;
  private relayErrorTimer: number | null = null;
  private lastPongAt = 0;
  private lastPingSentAt = 0;
  private lastCustomerStateAt = 0;
  private handledScanResultIds = createDeduper();
  private isReconnecting = false;
  private lastPolledId = '';
  private helloAttempts = 0;
  private lastRecovery = -Infinity;

  private resume = (ev?: Event) => {
    if (this.destroyed || this.authRejected || document.hidden) return;
    if (this.role !== 'scanner' && this.role !== 'customer') return;
    this.recover(ev?.type === 'online');
  };

  private recover(force = false): void {
    if (this.destroyed || this.authRejected || (!force && Date.now() - this.lastRecovery < 10000)) return;
    this.lastRecovery = Date.now();
    const local = this.activeTransport === 'local';
    if (!local) {
      this.stopHandshakeTimers();
      this.clearRelayErrorTimer();
      this.relayEventSource?.close();
      this.relayEventSource = null;
      this.startRelayClient();
      if (!this.conn?.open || this.isReconnecting) {
        const old = this.peer;
        this.peer = null;
        this.conn = null;
        old?.destroy();
        this.startPeerUpgrade();
      }
    }
    this.dispatchToHost({
      msgId: makeMsgId(), senderId: this.clientId, target: 'host', payload: this.buildHelloPayload(),
    });
  }
  private pendingAcks = new Map<string, PendingAck>();

  private get topicNs(): string {
    return deriveRelayTopicNamespace(this.roomCode, this.authHash, this.channelId);
  }

  private get u2hTopic(): string {
    return `${RELAY_PREFIX}-u2h-${this.topicNs}`;
  }

  private get h2uTopic(): string {
    return `${RELAY_PREFIX}-h2u-${this.topicNs}`;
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
    this.relaySecret = options?.relaySecret;
    this.channelId = options?.channelId;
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
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.resume);
      window.addEventListener('online', this.resume);
      window.addEventListener('pageshow', this.resume);
    }
    this.callbacks.onStatusChange('connecting');

    // 1. Local BroadcastChannel
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(`ftbpos-room-${this.topicNs}`);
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

  private stopHandshakeTimers(keepPolling = false): void {
    if (this.helloRetryTimer !== null) {
      clearInterval(this.helloRetryTimer);
      this.helloRetryTimer = null;
    }
    if (!keepPolling && this.pollFallbackTimer !== null) {
      clearInterval(this.pollFallbackTimer);
      this.pollFallbackTimer = null;
    }
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer !== null || typeof window === 'undefined') return;
    this.lastPongAt = Date.now();
    this.lastPingSentAt = Date.now();
    this.heartbeatTimer = window.setInterval(() => {
      if (this.destroyed || this.authRejected || !this.activeTransport) return;
      const now = Date.now();
      const isRelay = this.activeTransport === 'relay';
      // Avoid ntfy.sh public rate limits on HTTPS relay (ping every 20s, timeout 55s); keep 5s/15s for local/P2P
      const pingIntervalMs = isRelay ? 20000 : 5000;
      const staleTimeoutMs = isRelay ? 55000 : 25000;

      if (this.isReconnecting || now - this.lastPongAt > staleTimeoutMs) {
        if (!this.isReconnecting) this.callbacks.onStatusChange('reconnecting', this.activeTransport, '親機に再接続しています…');
        this.isReconnecting = true;
        this.recover();
        return;
      }
      if (now - this.lastPingSentAt >= pingIntervalMs) {
        this.lastPingSentAt = now;
        this.dispatchToHost({
          msgId: makeMsgId(),
          senderId: this.clientId,
          target: 'host',
          payload: { type: 'PING', ts: now },
        });
      }

    }, 5000);
  }

  private clearRelayErrorTimer(): void {
    if (this.relayErrorTimer !== null) {
      clearTimeout(this.relayErrorTimer);
      this.relayErrorTimer = null;
    }
  }

  private markConnected(transport: TransportKind): void {
    if (this.destroyed || this.authRejected) return;
    this.lastPongAt = Date.now();
    if (this.isReconnecting) this.activeTransport = transport;
    this.isReconnecting = false;
    this.clearRelayErrorTimer();
    this.stopHandshakeTimers(transport === 'relay');
    if (
      !this.activeTransport ||
      transport === 'local' ||
      (transport === 'peer' && this.activeTransport === 'relay')
    ) {
      this.activeTransport = transport;
    }
    this.callbacks.onStatusChange('connected', this.activeTransport);
    this.startHeartbeat();
  }

  private startRelayClient(): void {
    if (this.destroyed) return;

    const sendHelloViaRelay = () => {
      if (this.destroyed || this.authRejected || this.activeTransport === 'local') return;
      this.helloAttempts++;
      void publishToRelay(
        this.u2hTopic,
        {
          msgId: makeMsgId(),
          senderId: this.clientId,
          target: 'host',
          payload: this.buildHelloPayload(),
        },
        this.roomCode,
        this.relaySecret
      );
      if (this.helloAttempts >= 4 && !this.activeTransport && !this.authRejected) {
        this.callbacks.onStatusChange(
          'connecting',
          undefined,
          `コード「${this.roomCode}」の親機レジの応答を待っています。親機側で「連携親機」が起動しているか確認してください。`
        );
      }
    };

    if (typeof EventSource !== 'undefined') {
      try {
        const es = new EventSource(`${RELAY_BASE}/${this.h2uTopic}/sse`);
        this.relayEventSource = es;

        es.addEventListener('open', () => {
          if (this.destroyed || this.authRejected) return;
          this.clearRelayErrorTimer();
          if (!this.activeTransport || this.isReconnecting) {
            sendHelloViaRelay();
          }
        });

        es.onmessage = async (ev) => {
          if (this.destroyed || this.authRejected) return;
          try {
            const outer = JSON.parse(ev.data) as NtfyEventPayload;
            if (outer.id) this.lastPolledId = outer.id;
            if (outer.event === 'open') {
              this.clearRelayErrorTimer();
              if (!this.activeTransport || this.isReconnecting) {
                sendHelloViaRelay();
              }
              return;
            }
            const env = await decodeNtfyEnvelope(outer, this.roomCode, this.relaySecret);
            if (!env || env.senderId === this.clientId || env.target !== 'clients') return;
            if (env.targetClientId && env.targetClientId !== this.clientId) return;

            this.handleEnvelope(env, 'relay');
          } catch {
            // ignore
          }
        };

        es.onerror = () => {
          if (this.destroyed || this.authRejected) return;
          if (this.activeTransport === 'relay') {
            // Wait 4s before showing reconnecting UI so normal brief SSE reconnects don't flash an overlay
            if (this.relayErrorTimer === null && typeof window !== 'undefined') {
              this.relayErrorTimer = window.setTimeout(() => {
                this.relayErrorTimer = null;
                if (this.destroyed || this.authRejected) return;
                if (this.activeTransport === 'relay' && this.relayEventSource?.readyState !== EventSource.OPEN) {
                  this.isReconnecting = true;
                  this.callbacks.onStatusChange(
                    'reconnecting',
                    'relay',
                    'レジと再接続しています...'
                  );
                }
              }, 4000);
            }
          } else if (!this.activeTransport) {
            this.callbacks.onStatusChange(
              'connecting',
              undefined,
              'HTTPSリレーへ接続中...（自動で再試行しています）'
            );
          }
        };
      } catch {
        // fall through to polling
      }
    }

    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        if (!this.destroyed && !this.activeTransport && !this.authRejected) sendHelloViaRelay();
      }, 500);

      this.helloRetryTimer = window.setInterval(() => {
        if ((!this.activeTransport || this.isReconnecting) && !this.destroyed && !this.authRejected) {
          sendHelloViaRelay();
        }
      }, 2500);

      this.pollFallbackTimer = window.setInterval(async () => {
        if (this.destroyed || this.authRejected) return;
        if (this.activeTransport && !this.isReconnecting &&
            (this.activeTransport !== 'relay' || this.relayEventSource?.readyState === 1)) return;
        try {
          const since = this.lastPolledId || '15s';
          const res = await fetch(`${RELAY_BASE}/${this.h2uTopic}/json?poll=1&since=${since}`);
          if (!res.ok) return;
          const text = await res.text();
          const lines = text.split('\n').filter((l) => l.trim());
          for (const line of lines) {
            const outer = JSON.parse(line) as NtfyEventPayload;
            if (outer.id) this.lastPolledId = outer.id;
            const env = await decodeNtfyEnvelope(outer, this.roomCode, this.relaySecret);
            if (!env || env.senderId === this.clientId || env.target !== 'clients') continue;
            if (env.targetClientId && env.targetClientId !== this.clientId) continue;
            this.handleEnvelope(env, 'relay');
          }
        } catch {
          // ignore transient poll error
        }
      }, 2200);
    }
  }

  private startPeerUpgrade(): void {
    if (this.destroyed) return;
    try {
      const peer = new Peer({ debug: 0, config: PEER_ICE_CONFIG });
      this.peer = peer;

      peer.on('open', () => {
        if (this.destroyed || this.authRejected || this.activeTransport === 'local') return;
        if (this.peer !== peer) return;
        const targetPeerId = `${PEER_PREFIX}${this.topicNs}`;
        const conn = peer.connect(targetPeerId, { reliable: true });
        this.conn = conn;

        const lost = () => {
          if (this.conn !== conn || this.destroyed || this.authRejected) return;
          this.conn = null;
          if (this.activeTransport !== 'peer') return;
          this.isReconnecting = true;
          this.callbacks.onStatusChange('reconnecting', 'peer', '親機に再接続しています…');
          this.recover();
        };
        conn.on('close', lost);
        conn.on('error', lost);
        conn.on('open', () => {
          if (this.conn !== conn) return;
          if (this.destroyed || this.authRejected) return;
          conn.send({
            msgId: makeMsgId(),
            senderId: this.clientId,
            target: 'host',
            payload: this.buildHelloPayload(),
          } satisfies WireEnvelope);
        });

        conn.on('data', (raw) => {
          if (this.conn !== conn) return;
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
    if (!msg) return;

    this.lastPongAt = Date.now();

    if (msg.type === 'AUTH_FAILED') {
      this.authRejected = true;
      this.stopHandshakeTimers();
      this.activeTransport = null;
      this.callbacks.onStatusChange('error', undefined, msg.reason);
      this.callbacks.onAuthFailed?.(msg.reason);
      return;
    }

    if (msg.type === 'KICKED') {
      this.authRejected = true;
      this.stopHandshakeTimers();
      this.activeTransport = null;
      this.callbacks.onStatusChange('error', undefined, msg.reason);
      this.callbacks.onKicked?.(msg.reason);
      return;
    }

    if (msg.type === 'APPROVAL_PENDING') {
      this.callbacks.onStatusChange('connecting', transport, msg.message);
      this.callbacks.onApprovalPending?.(msg.message);
      return;
    }

    if (msg.type === 'WELCOME') {
      this.markConnected(transport);
      this.callbacks.onWelcome?.({
        bazaarName: msg.bazaarName,
        totalAmount: msg.totalAmount,
        totalCount: msg.totalCount,
        channelId: msg.channelId,
        encryptedSession: msg.encryptedSession,
      });
    } else if (msg.type === 'CUSTOMER_STATE') {
      if (!this.authHash || this.activeTransport) {
        const ts = Number(msg.state?.updatedAt || 0);
        if (ts > 0 && ts < this.lastCustomerStateAt) return;
        if (ts > 0) this.lastCustomerStateAt = ts;
        this.markConnected(transport);
        this.callbacks.onCustomerState?.(msg.state);
      }
    } else if (msg.type === 'JAN_RESPONSE') {
      this.janReplies.get(msg.requestId)?.(msg.result);
    } else if (msg.type === 'SCAN_RESULT') {
      const pending = this.pendingAcks.get(msg.requestId);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingAcks.delete(msg.requestId);
        this.callbacks.onScanDeliveryState?.(this.pendingAcks.size);
      }
      if (this.handledScanResultIds(msg.requestId)) return;
      this.callbacks.onScanResult?.(msg.feedback, msg.requestId);
    } else if (msg.type === 'PONG') {
      if (this.activeTransport) {
        if (this.role === 'scanner' && msg.scannerState && msg.scannerState.updatedAt > this.lastCustomerStateAt) {
          this.lastCustomerStateAt = msg.scannerState.updatedAt;
          this.callbacks.onScannerState?.(msg.scannerState);
        }
        if (this.isReconnecting) this.activeTransport = transport;
        this.isReconnecting = false;
        this.clearRelayErrorTimer();
        this.callbacks.onStatusChange('connected', this.activeTransport);
      }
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

  private dispatchToHost(env: WireEnvelope): void {
    if (this.activeTransport === 'local') {
      this.channel?.postMessage(env);
      return;
    }
    if (this.conn && this.conn.open) {
      try {
        this.conn.send(env);
        if (env.payload?.type === 'PING' && this.activeTransport === 'peer') return;
      } catch {
        // relay below guarantees delivery
      }
    }
    void publishToRelay(this.u2hTopic, env, this.roomCode, this.relaySecret);
  }

  private sendWithAckRetry(requestId: string, payload: SyncMessage): void {
    const sendAttempt = (attempt: number) => {
      if (this.destroyed || this.authRejected) return;
      const env: WireEnvelope = {
        msgId: makeMsgId(), // new msgId so transport deduper delivers retry, SAME requestId so host dedupes cart add!
        senderId: this.clientId,
        target: 'host',
        payload,
      };
      this.dispatchToHost(env);

      if (typeof window !== 'undefined') {
        if (attempt < 3) {
          const timer = window.setTimeout(() => {
            if (this.pendingAcks.has(requestId)) {
              sendAttempt(attempt + 1);
            }
          }, 3200);
          this.pendingAcks.set(requestId, { env, attempts: attempt, timer });
          this.callbacks.onScanDeliveryState?.(this.pendingAcks.size);
        } else {
          // Final attempt: clear pending spinner and report failure if host still does not ACK
          const timer = window.setTimeout(() => {
            if (!this.pendingAcks.has(requestId)) return;
            this.pendingAcks.delete(requestId);
            this.callbacks.onScanDeliveryState?.(this.pendingAcks.size);
            if (!this.handledScanResultIds(requestId)) {
              this.callbacks.onScanResult?.(
                {
                  id: `timeout-${requestId}`,
                  jan: payload.type === 'SCAN_BARCODE' ? payload.jan : payload.type === 'SCAN_UNDO' ? payload.jan || '' : '',
                  status: 'not_found',
                  message: '親機レジからの応答がタイムアウトしました。接続状態を確認してもう一度スキャンしてください。',
                  timestamp: Date.now(),
                },
                requestId
              );
            }
          }, 4000);
          this.pendingAcks.set(requestId, { env, attempts: attempt, timer });
          this.callbacks.onScanDeliveryState?.(this.pendingAcks.size);
        }
      }
    };
    sendAttempt(1);
  }

  sendBarcode(jan: string, quantity = 1): string | null {
    if (!this.activeTransport || this.authRejected) return null;
    const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    this.sendWithAckRetry(requestId, {
      type: 'SCAN_BARCODE',
      jan,
      quantity: Math.max(1, Math.min(20, Math.round(quantity))),
      requestId,
      deviceName: this.deviceName,
    });
    return requestId;
  }

  requestJan(request: JanRequest): Promise<JanResponse> {
    if (!this.activeTransport || this.authRejected || this.role !== 'scanner') {
      return Promise.resolve({ error: '親機に接続してください。' });
    }
    const requestId = makeMsgId();
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.janReplies.get(requestId)?.({ error: '応答がありません。親機の接続と登録状態を確認してください。' });
      }, request.action === 'bind' ? 190000 : 10000);
      this.janReplies.set(requestId, (result) => {
        clearTimeout(timer);
        this.janReplies.delete(requestId);
        resolve(result);
      });
      this.dispatchToHost({
        msgId: makeMsgId(), senderId: this.clientId, target: 'host',
        payload: { type: 'JAN_REQUEST', requestId, request },
      });
    });
  }

  sendUndoScan(opts: { productId?: string; jan?: string }): string | null {
    if (!this.activeTransport || this.authRejected) return null;
    const requestId = `undo-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    this.sendWithAckRetry(requestId, {
      type: 'SCAN_UNDO',
      productId: opts.productId,
      jan: opts.jan,
      requestId,
      deviceName: this.deviceName,
    });
    return requestId;
  }

  requestState(): void {
    this.dispatchToHost({
      msgId: makeMsgId(),
      senderId: this.clientId,
      target: 'host',
      payload: { type: 'REQUEST_STATE' },
    });
  }

  disconnect(): void {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.resume);
      window.removeEventListener('online', this.resume);
      window.removeEventListener('pageshow', this.resume);
    }
    this.janReplies.forEach((reply) => reply({ error: '親機との接続が終了しました。' }));
    // Notify host immediately on local/peer/relay channels so closed tabs don't remain as ghost devices
    if (!this.destroyed && this.activeTransport) {
      const bye: WireEnvelope = {
        msgId: makeMsgId(),
        senderId: this.clientId,
        target: 'host',
        payload: { type: 'GOODBYE' },
      };
      try {
        if (this.activeTransport === 'local') this.channel?.postMessage(bye);
        else if (this.activeTransport === 'peer' && this.conn?.open) this.conn.send(bye);
        else void publishToRelay(this.u2hTopic, bye, this.roomCode, this.relaySecret, true);
      } catch {
        // ignore
      }
    }
    this.destroyed = true;
    this.stopHandshakeTimers();
    this.clearRelayErrorTimer();
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const [, p] of this.pendingAcks.entries()) {
      clearTimeout(p.timer);
    }
    this.pendingAcks.clear();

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
