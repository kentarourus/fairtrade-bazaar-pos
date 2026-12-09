export type AppMode = 'home' | 'register' | 'scanner' | 'customer' | 'dashboard' | 'admin';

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
  id: string;
  jan: string; // Commercial JAN-13 / JAN-8 (may be empty for craft items using productCode)
  productCode?: string; // Supplier item number (e.g. Shapla Neer 39141, 8303)
  company: string; // Supplier/brand (e.g. 'People Tree', 'シャプラニール')
  group: string; // Product group (e.g. 'チョコ・板チョコ', 'チョコ・フィリング', 'チョコ・ミニチョコセット')
  variant: string; // Flavor / color / pattern (e.g. 'ミルク', 'ヘーゼルナッツ', 'イエティ 白')
  name: string; // Full display name (e.g. '板チョコ ミルク')
  price: number;
  initialStock: number;
  stock: number;
  category: string;
  countryCode: string;
  countryName: string;
  region?: string;
  story: string;
  badges: CertificationBadgeId[];
  imageDataUrl?: string;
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
  quantity: number;
  subtotal: number;
  countryName: string;
  category: string;
}

export interface SaleRecord {
  id: string;
  receiptNo: string;
  timestamp: number;
  businessDate: string; // YYYY-MM-DD for multi-day bazaar tracking (e.g. 12/18, 12/19, 12/22)
  items: SaleItem[];
  totalAmount: number;
  receivedAmount: number;
  changeAmount: number;
  status: 'completed' | 'cancelled';
  cancelledAt?: number;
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
  counts: CashCountDenomination;
  startingFloat: number; // 釣銭準備金
  countedTotal: number;
  netCashIncrease: number;
  expectedSalesTotal: number;
  discrepancy: number;
  note: string;
}

export interface ImpactTier {
  minAmount: number;
  title: string;
  message: string;
}

export interface SpreadsheetConfig {
  enabled: boolean;
  webAppUrl: string;
  autoSyncOnSale: boolean;
  autoPullFromSheet?: boolean;
  spreadsheetTitle?: string;
  lastSyncedAt?: number;
  lastSyncError?: string;
}

export type SessionRole = 'host' | 'register' | 'scanner' | 'customer' | 'dashboard';

export interface BazaarSession {
  code4: string; // 4-digit numeric code (e.g. '2026')
  passHash: string; // SHA-256 salted hash of (code4, password)
  role: SessionRole;
  unlockedAt: number;
  spreadsheetLinked: boolean;
  spreadsheetTitle?: string;
}

export interface SessionSyncPayload {
  code4: string;
  bazaarName: string;
  subtitle: string;
  welcomeMessage: string;
  spreadsheetUrl: string;
  spreadsheetTitle?: string;
  spreadsheetEnabled: boolean;
  writeKey?: string; // Only included when syncing a trusted register terminal
}

export interface BazaarSettings {
  bazaarName: string;
  subtitle: string;
  welcomeMessage: string;
  soundEnabled: boolean;
  scanCooldownMs: number;
  lowStockThreshold: number;
  impactTiers: ImpactTier[];
  spreadsheet: SpreadsheetConfig;
}

export interface CustomerDisplayState {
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
  impactMessage: string;
  impactTitle: string;
  countriesInCart: { code: string; name: string }[];
  updatedAt: number;
}

export type ScanFeedbackStatus = 'added' | 'checkout_busy' | 'out_of_stock' | 'stock_limit' | 'not_found';

export interface ScanFeedback {
  id: string;
  jan: string;
  status: ScanFeedbackStatus;
  message: string;
  productName?: string;
  price?: number;
  remainingStock?: number;
  cartQuantity?: number;
  timestamp: number;
}

export type SyncMessage =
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
      type: 'WELCOME';
      bazaarName: string;
      totalAmount: number;
      totalCount: number;
      encryptedSession?: {
        alg: 'AES-GCM';
        iv: string;
        ct: string;
      };
    }
  | {
      type: 'SCAN_BARCODE';
      jan: string;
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
      ts: number;
    };

export interface ConnectedDevice {
  peerId: string;
  role: 'scanner' | 'customer' | 'register' | 'dashboard';
  deviceName: string;
  connectedAt: number;
  transport: 'peer' | 'local';
}
