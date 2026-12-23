export type AppMode =
  | 'home'
  | 'register'
  | 'scanner'
  | 'customer'
  | 'dashboard'
  | 'admin'
  | 'preopen';

export type CertificationBadgeId =
  | 'fairtrade'
  | 'organic'
  | 'direct_trade'
  | 'no_child_labor'
  | 'women_empowerment'
  | 'handmade'
  | 'eco_friendly'
  | 'additive_free';

export interface Product {
  noBarcode?: boolean;
  janSource?: 'pages' | 'external';
  id: string;
  jan: string; // Commercial JAN-13 / JAN-8 (may be empty for craft items using productCode)
  productCode?: string; // Supplier item number (e.g. Shapla Neer 39141, 8303)
  company: string; // Supplier/brand (e.g. 'People Tree', 'シャプラニール')
  group: string; // Product group (e.g. 'チョコ・板チョコ', 'チョコ・フィリング', 'チョコ・ミニチョコセット')
  variant: string; // Flavor / color / pattern (e.g. 'ミルク', 'ヘーゼルナッツ', 'イエティ 白')
  name: string; // Full display name (e.g. '板チョコ ミルク')
  price: number;
  costPrice?: number; // Optional wholesale/unit cost for profit analytics
  initialStock: number;
  stock: number;
  offlineQuota?: number; // Optional per-register offline allocation cap
  category: string;
  countryCode: string;
  countryName: string;
  region?: string;
  story: string;
  badges: CertificationBadgeId[];
  imageDataUrl?: string;
  pinned?: boolean; // Pin frequently sold products to top of register
  updatedAt: number;
}

export interface CartItem {
  productId: string;
  jan: string;
  productCode?: string;
  company: string;
  group: string;
  variant: string;
  name: string;
  price: number;
  quantity: number;
  countryCode: string;
  countryName: string;
  region?: string;
  story: string;
  badges: CertificationBadgeId[];
  imageDataUrl?: string;
}

export interface SaleItem {
  productId: string;
  jan: string;
  productCode?: string;
  company: string;
  group: string;
  variant: string;
  name: string;
  price: number;
  costPrice?: number;
  quantity: number;
  subtotal: number;
  countryName: string;
  category: string;
}

export interface SaleRecord {
  id: string;
  receiptNo: string;
  registerId?: string; // e.g. 'R1', 'R2'
  operatorName?: string; // 担当者名
  timestamp: number;
  businessDate: string; // YYYY-MM-DD for multi-day bazaar tracking
  items: SaleItem[];
  totalAmount: number;
  receivedAmount: number;
  changeAmount: number;
  status: 'completed' | 'cancelled';
  cancelledAt?: number;
  cancelledBy?: string;
  countries: string[];
  impactMessage: string;
  sheetSynced?: boolean;
  sheetSyncedAt?: number;
}

export interface CashCountDenomination {
  coin1: number;
  coin5: number;
  coin10: number;
  coin50: number;
  coin100: number;
  coin500: number;
  bill1000: number;
  bill5000: number;
  bill10000: number;
}

export interface CashCountRecord {
  id: string;
  timestamp: number;
  businessDate: string;
  registerId?: string;
  operatorName?: string;
  counts: CashCountDenomination;
  startingFloat: number; // 釣銭準備金
  countedTotal: number;
  netCashIncrease: number;
  expectedSalesTotal: number;
  discrepancy: number;
  note: string;
  sheetSynced?: boolean;
}

export type AuditActionType =
  | 'session_start'
  | 'sale_complete'
  | 'sale_cancel'
  | 'product_edit'
  | 'product_delete'
  | 'stock_adjust'
  | 'shift_handover'
  | 'cash_close'
  | 'backup_restore'
  | 'device_approve'
  | 'device_kick';

export interface AuditLogEntry {
  id: string;
  timestamp: number;
  operatorName: string;
  registerId: string;
  action: AuditActionType;
  detail: string;
}

export interface ImpactTier {
  minAmount: number;
  title: string;
  message: string;
}

export interface SpreadsheetConfig {
  enabled: boolean;
  webAppUrl: string;
  spreadsheetDocUrl?: string;
  autoSyncOnSale: boolean;
  autoPullFromSheet?: boolean;
  spreadsheetTitle?: string;
  lastSyncedAt?: number;
  lastSyncError?: string;
}

export type SessionRole = 'admin' | 'host' | 'register' | 'scanner' | 'customer' | 'dashboard';
export type BazaarWorkspaceMode = 'production' | 'practice';

export interface BazaarWorkspaceSummary {
  id: string;
  name: string;
  code4: string;
  mode: BazaarWorkspaceMode;
  role: SessionRole;
  createdAt: number;
  lastOpenedAt: number;
  spreadsheetLinked: boolean;
  spreadsheetTitle?: string;
}

export interface BazaarSession {
  workspaceId: string;
  mode: BazaarWorkspaceMode;
  channelId: string; // Unique per-bazaar relay channel ID to prevent cross-venue collisions
  code4: string; // 4-digit numeric code (e.g. '2026')
  passHash: string; // SHA-256 salted hash of (code4, joinPassword)
  adminPassHash?: string; // Separate admin password hash (defaults to passHash if unified)
  role: SessionRole;
  registerId: string; // e.g. 'R1', 'R2'
  unlockedAt: number;
  spreadsheetLinked: boolean;
  spreadsheetTitle?: string;
  readOnly?: boolean;
}

export interface SessionSyncPayload {
  operators?: string[];
  workspaceId: string;
  mode: BazaarWorkspaceMode;
  channelId: string;
  code4: string;
  bazaarName: string;
  subtitle: string;
  welcomeMessage: string;
  spreadsheetUrl: string;
  spreadsheetDocUrl?: string;
  spreadsheetTitle?: string;
  spreadsheetEnabled: boolean;
  registerId?: string;
  sheetAuthToken?: string;
  writeKey?: string; // Only included when host explicitly approves a trusted register terminal
}

export type OutboxActionType =
  | 'recordSale'
  | 'cancelSale'
  | 'upsertProduct'
  | 'deleteProduct'
  | 'recordCashCount';

export interface OutboxEntry {
  id: string;
  action: OutboxActionType;
  entityId: string;
  payload: unknown;
  baseUpdatedAt?: number;
  createdAt: number;
  retryCount: number;
  nextRetryAt: number;
  lastError?: string;
}

export interface SyncConflict {
  id: string;
  productId: string;
  productName: string;
  localProduct: Product;
  remoteProduct: Product;
  detectedAt: number;
}

export interface OversoldWarning {
  productId: string;
  name: string;
  stockBefore: number;
  requested: number;
  stockAfter: number;
  timestamp: number;
}

export interface BazaarSettings {
  bazaarName: string;
  subtitle: string;
  welcomeMessage: string;
  soundEnabled: boolean;
  scanCooldownMs: number;
  lowStockThreshold: number;
  targetRevenue: number; // 目標売上（円）
  registerId: string; // この端末のレジ番号（R1, R2など）
  currentOperator: string; // 現在の担当者名
  operators: string[]; // 担当者リスト
  dailyFloats: Record<string, number>; // businessDate -> 釣銭準備金
  impactMessageEnabled?: boolean; // 応援メッセージ表示ON/OFF（既定true）
  cloudReceiptEnabled?: boolean; // クラウドレシートQR発行ON/OFF（既定true）
  impactTiers: ImpactTier[];
  spreadsheet: SpreadsheetConfig;
}

export interface CustomerDisplayState {
  tenderPreview?: number;
  registerId?: string;
  phase: 'idle' | 'scanning' | 'completed';
  bazaarName: string;
  subtitle: string;
  welcomeMessage: string;
  cart: CartItem[];
  totalAmount: number;
  totalCount: number;
  spotlightProduct: Product | null;
  lastCompletedSale: SaleRecord | null;
  showcaseProducts: Product[];
  impactMessageEnabled?: boolean;
  cloudReceiptEnabled?: boolean;
  impactMessage: string;
  impactTitle: string;
  countriesInCart: { code: string; name: string }[];
  updatedAt: number;
}

export type ScanFeedbackStatus =
  | 'added'
  | 'undone'
  | 'checkout_busy'
  | 'change_handoff'
  | 'out_of_stock'
  | 'stock_limit'
  | 'not_found';

export interface ScanFeedback {
  id: string;
  jan: string;
  status: ScanFeedbackStatus;
  message: string;
  productId?: string;
  productName?: string;
  price?: number;
  remainingStock?: number;
  cartQuantity?: number;
  quantityDelta?: number;
  timestamp: number;
}

export interface PendingRegisterRequest {
  clientId: string;
  deviceName: string;
  role: 'register';
  requestedAt: number;
  transport: 'peer' | 'local' | 'relay';
}

export type JanCandidate = Pick<Product, 'id' | 'name' | 'productCode' | 'price'>;
export type JanRequest =
  | { action: 'search'; noBarcode?: boolean; jan: string; query: string; offset: number }
  | { action: 'bind'; noBarcode?: boolean; jan: string; productId: string };
export type JanResponse =
  | { error: string }
  | { items: JanCandidate[]; more: boolean }
  | { saved: string };

export type SyncMessage =
  | { type: 'JAN_REQUEST'; requestId: string; request: JanRequest }
  | { type: 'JAN_RESPONSE'; requestId: string; result: JanResponse }
  | {
      type: 'HELLO';
      role: 'scanner' | 'customer' | 'register' | 'dashboard';
      deviceName: string;
      authHash?: string;
      requestWriteAccess?: boolean;
    }
  | {
      type: 'AUTH_FAILED';
      reason: string;
    }
  | {
      type: 'APPROVAL_PENDING';
      message: string;
    }
  | {
      type: 'KICKED';
      reason: string;
    }
  | {
      type: 'WELCOME';
      bazaarName: string;
      totalAmount: number;
      totalCount: number;
      channelId?: string;
      encryptedSession?: {
        alg: 'AES-GCM';
        iv: string;
        ct: string;
      };
    }
  | {
      type: 'SCAN_BARCODE';
      jan: string;
      quantity?: number;
      requestId: string;
      deviceName: string;
    }
  | {
      type: 'SCAN_UNDO';
      productId?: string;
      jan?: string;
      requestId: string;
      deviceName: string;
    }
  | {
      type: 'SCAN_RESULT';
      requestId: string;
      feedback: ScanFeedback;
    }
  | {
      type: 'CUSTOMER_STATE';
      state: CustomerDisplayState;
    }
  | {
      type: 'REQUEST_STATE';
    }
  | {
      type: 'PING';
      ts: number;
    }
  | {
      type: 'PONG';
      scannerState?: Pick<CustomerDisplayState, 'phase' | 'updatedAt' | 'tenderPreview' | 'totalAmount' | 'totalCount' | 'bazaarName'>;
      ts: number;
    }
  | {
      type: 'GOODBYE';
    };

export interface ConnectedDevice {
  peerId: string;
  role: 'scanner' | 'customer' | 'register' | 'dashboard';
  deviceName: string;
  connectedAt: number;
  lastSeenAt: number;
  transport: 'peer' | 'local' | 'relay';
}
