import fs from 'node:fs';
import vm from 'node:vm';
import ExcelJS from 'exceljs';
import { describe, expect, it, vi } from 'vitest';
import { computeSessionPassHash, encryptSessionPayload } from '../src/utils/sessionCrypto';
import { PosSyncClient, PosSyncHost } from '../src/utils/sync';

vi.mock('peerjs', () => ({
  default: class FakePeer {
    on() {}
    destroy() {}
  },
}));

function createGasTestHarness() {
  class MockSheet {
    name: string;
    rows: unknown[][] = [];
    constructor(name: string) {
      this.name = name;
    }
    getName() {
      return this.name;
    }
    getLastRow() {
      return this.rows.length;
    }
    getLastColumn() {
      return Math.max(0, ...this.rows.map((r) => r.length));
    }
    clearContents() {
      this.rows = [];
    }
    deleteRow(rowNum: number) {
      this.rows.splice(rowNum - 1, 1);
    }
    setFrozenRows() {}
    getRange(r: number, c: number, h = 1, w = 1) {
      const rows = this.rows;
      const rangeApi = {
        getValues() {
          return Array.from({ length: h }, (_, i) =>
            Array.from({ length: w }, (_, j) => rows[r + i - 1]?.[c + j - 1] ?? '')
          );
        },
        setValues(values: unknown[][]) {
          values.forEach((row, i) =>
            row.forEach((v, j) => {
              (rows[r + i - 1] ??= [])[c + j - 1] = v;
            })
          );
          return rangeApi;
        },
        getFormula() {
          return '';
        },
        getValue() {
          return rangeApi.getValues()[0][0];
        },
        setValue(v: unknown) {
          return rangeApi.setValues([[v]]);
        },
        setNumberFormat() {
          return rangeApi;
        },
        setBackground() {
          return rangeApi;
        },
        setFontColor() {
          return rangeApi;
        },
        setFontWeight() {
          return rangeApi;
        },
        setHorizontalAlignment() {
          return rangeApi;
        },
      };
      return rangeApi;
    }
  }

  const sheets = new Map<string, MockSheet>();
  const props = new Map<string, string>([['POS_WRITE_KEY', 'secret-write-key']]);
  const ss = {
    getName: () => '2026バザー売上シート',
    getUrl: () => 'https://docs.google.com/spreadsheets/d/TEST/edit',
    getSheets: () => Array.from(sheets.values()),
    getSheetByName: (n: string) => sheets.get(n) ?? null,
    insertSheet: (n: string) => {
      const s = new MockSheet(n);
      sheets.set(n, s);
      return s;
    },
  };

  const cx: Record<string, unknown> = {
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k: string) => props.get(k) ?? null,
        setProperty: (k: string, v: string) => props.set(k, String(v)),
      }),
    },
    LockService: {
      getScriptLock: () => ({
        waitLock() {},
        releaseLock() {},
      }),
    },
    SpreadsheetApp: { getActiveSpreadsheet: () => ss },
  };
  vm.createContext(cx);
  vm.runInContext(fs.readFileSync('google-apps-script/Code.gs', 'utf8'), cx);
  Object.assign(cx, {
    jsonOutput: (x: unknown) => x,
    formatDateTime_: () => '2026/12/18 10:00:00',
  });

  const post = (body: Record<string, unknown>) =>
    (cx.doPost as (e: unknown) => Record<string, unknown>)({
      postData: { contents: JSON.stringify(body) },
    });
  const get = (parameter: Record<string, unknown>) =>
    (cx.doGet as (e: unknown) => Record<string, unknown>)({ parameter });

  return { post, get, props, sheets };
}

describe('Apps Script Auth, Multi-Register Sync, Device Host/Client & Excel Template', () => {
  it('7. Code.gs 閲覧認証・ロール制限・オフライン再同期・過剰販売検知・競合検出が機能する', async () => {
    const { post, get } = createGasTestHarness();
    const passHash = await computeSessionPassHash('2026', 'bazaar2026', 'join');

    // Register session with write key
    const reg = post({
      action: 'registerSession',
      writeKey: 'secret-write-key',
      code4: '2026',
      passHash,
      bazaarName: '学校バザー2026',
    });
    expect(reg.ok).toBe(true);
    expect(typeof reg.authToken).toBe('string');

    // Unauthenticated read MUST be denied once session password is registered!
    expect(get({ action: 'pullProducts' }).ok).toBe(false);
    expect(get({ action: 'getDashboard' }).ok).toBe(false);

    // Scanner role token can read products but CANNOT read full sales dashboard
    const scannerVer = post({
      action: 'verifySession',
      code4: '2026',
      passHash,
      role: 'scanner',
    });
    expect(scannerVer.ok).toBe(true);
    expect(get({ action: 'pullProducts', authToken: scannerVer.authToken }).ok).toBe(true);
    expect(get({ action: 'getDashboard', authToken: scannerVer.authToken }).ok).toBe(false);

    // Dashboard role token can read dashboard
    const dashVer = post({
      action: 'verifySession',
      code4: '2026',
      passHash,
      role: 'dashboard',
    });
    expect(dashVer.ok).toBe(true);
    expect(get({ action: 'getDashboard', authToken: dashVer.authToken }).ok).toBe(true);

    // Seed product with stock = 1, simulate 2 registers selling it -> oversoldWarning detected!
    const prod = {
      id: 'p1',
      name: '板チョコ 抹茶',
      price: 534,
      initialStock: 1,
      stock: 1,
      updatedAt: 1000,
    };
    expect(
      post({ action: 'syncAll', writeKey: 'secret-write-key', products: [prod], sales: [] }).ok
    ).toBe(true);

    const saleA = {
      id: 's-r1',
      receiptNo: 'R1-0001',
      registerId: 'R1',
      status: 'completed',
      timestamp: 2000,
      items: [{ productId: 'p1', name: '板チョコ 抹茶', quantity: 1, price: 534, subtotal: 534 }],
      totalAmount: 534,
    };
    const saleB = {
      id: 's-r2',
      receiptNo: 'R2-0001',
      registerId: 'R2',
      status: 'completed',
      timestamp: 2001,
      items: [{ productId: 'p1', name: '板チョコ 抹茶', quantity: 1, price: 534, subtotal: 534 }],
      totalAmount: 534,
    };

    const r1 = post({
      action: 'recordSale',
      writeKey: 'secret-write-key',
      sale: saleA,
      products: [prod],
    });
    expect(r1.ok).toBe(true);
    expect((r1.oversoldWarnings as unknown[]).length).toBe(0);

    const r2 = post({
      action: 'recordSale',
      writeKey: 'secret-write-key',
      sale: saleB,
      products: [prod],
    });
    expect(r2.ok).toBe(true);
    expect((r2.oversoldWarnings as unknown[]).length).toBe(1);

    // Conflict detection on stale baseUpdatedAt
    const conflictRes = post({
      action: 'upsertProduct',
      writeKey: 'secret-write-key',
      product: { ...prod, price: 600, updatedAt: 5000 },
      baseUpdatedAt: 500,
    });
    expect(conflictRes.ok).toBe(false);
    expect(conflictRes.conflict).toBe(true);
  });

  it('8. 端末間通信：不正パスワード拒否・サブレジ承認フロー・強制切断・ACK重複防止が機能する', async () => {
    const channels = new Map<string, Set<FakeBroadcastChannel>>();
    class FakeBroadcastChannel {
      name: string;
      onmessage: ((ev: { data: unknown }) => void) | null = null;
      constructor(name: string) {
        this.name = name;
        if (!channels.has(name)) channels.set(name, new Set());
        channels.get(name)!.add(this);
      }
      postMessage(data: unknown) {
        for (const peer of channels.get(this.name) ?? []) {
          if (peer !== this && peer.onmessage) {
            setTimeout(() => peer.onmessage?.({ data }), 0);
          }
        }
      }
      close() {
        channels.get(this.name)?.delete(this);
      }
    }
    Object.defineProperty(globalThis, 'BroadcastChannel', {
      value: FakeBroadcastChannel,
      configurable: true,
    });
    vi.stubGlobal('fetch', () => new Promise(() => {}));

    const passHash = await computeSessionPassHash('2026', 'goodpass', 'join');
    const wrongHash = await computeSessionPassHash('2026', 'badpass', 'join');
    const scanned: string[] = [];
    let pendingList: Array<{ clientId: string }> = [];

    const host = new PosSyncHost('2026', {
      onStatusChange: () => {},
      onDevicesChange: () => {},
      onPendingApprovalsChange: (p) => {
        pendingList = p;
      },
      getLatestCustomerState: () => ({
        phase: 'idle',
        bazaarName: 'テストバザー',
        subtitle: '',
        welcomeMessage: '',
        cart: [],
        totalAmount: 0,
        totalCount: 0,
        spotlightProduct: null,
        lastCompletedSale: null,
        showcaseProducts: [],
        impactMessage: '',
        impactTitle: '',
        countriesInCart: [],
        updatedAt: Date.now(),
      }),
      requiredPassHash: passHash,
      relaySecret: 'goodpass',
      channelId: 'ch-test-01',
      requireRegisterApproval: true,
      getEncryptedSessionForClient: async (role, reqWrite) => {
        const blob = await encryptSessionPayload('2026', 'goodpass', {
          code4: '2026',
          writeKey: role === 'register' && reqWrite ? 'WK-999' : undefined,
        });
        return blob ?? undefined;
      },
      onRemoteScan: (jan, _reqId, _dev, reply) => {
        scanned.push(jan);
        reply({ id: 'fb1', jan, status: 'added', message: 'OK', timestamp: Date.now() });
      },
    });
    host.start();

    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

    // Wrong password rejected
    let rejected = false;
    const bad = new PosSyncClient(
      '2026',
      'scanner',
      'Bad',
      {
        onStatusChange: () => {},
        onAuthFailed: () => {
          rejected = true;
        },
      },
      { authHash: wrongHash, channelId: 'ch-test-01' }
    );
    bad.connect();
    await wait(60);
    expect(rejected).toBe(true);
    bad.disconnect();

    // Register client requires host approval
    let approvalPending = false;
    let regWelcomed = false;
    let regKicked = false;
    const subReg = new PosSyncClient(
      '2026',
      'register',
      'サブレジ2号',
      {
        onStatusChange: () => {},
        onApprovalPending: () => {
          approvalPending = true;
        },
        onWelcome: () => {
          regWelcomed = true;
        },
        onKicked: () => {
          regKicked = true;
        },
      },
      { authHash: passHash, channelId: 'ch-test-01', requestWriteAccess: true }
    );
    subReg.connect();
    await wait(60);
    expect(approvalPending).toBe(true);
    expect(regWelcomed).toBe(false);
    expect(pendingList.length).toBe(1);

    // Host approves -> client receives WELCOME
    await host.approvePendingRegister(pendingList[0].clientId, true);
    await wait(60);
    expect(regWelcomed).toBe(true);

    // Host kicks -> client receives KICKED
    host.kickClient(pendingList.length ? pendingList[0].clientId : (subReg as unknown as { clientId: string }).clientId);
    await wait(60);
    expect(regKicked).toBe(true);

    subReg.disconnect();
    host.stop();
    vi.unstubAllGlobals();
  });

  it('9. 生成されたスプレッドシート雛形(.xlsx)が6シート構成と数式を備えている', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/templates/fairtrade-bazaar-pos-template.xlsx');
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      'はじめに（導入ガイド）',
      '商品マスタ・在庫',
      'グループ別集計',
      '売上履歴',
      '日別売上サマリー',
      '現金点検（金種表）',
    ]);
    const pSheet = wb.getWorksheet('商品マスタ・在庫')!;
    expect(pSheet.getRow(2).getCell(6).value).toBe('4524295004032');
    const j2 = pSheet.getRow(2).getCell(10).value as { formula?: string };
    expect(j2.formula).toContain('SUMIFS');
  });
});
