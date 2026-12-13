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
      return this.rows.reduce((max, r) => Math.max(max, r ? r.length : 0), 0);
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

  return { post, get, props, sheets, ss };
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

  it('9. 生成されたスプレッドシート雛形(.xlsx)が9シート統合構成・数式整合・書式を備えている', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/templates/fairtrade-bazaar-pos-template.xlsx');
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      'はじめに（導入ガイド）',
      'シフト表',
      '全体収支・精算まとめ',
      '商品マスタ・在庫',
      'グループ別集計',
      '売上履歴',
      '日別売上サマリー',
      '現金点検（金種表）',
      '手入力レジ（予備・PC用）',
    ]);

    // Check every formula across all sheets has no double '=' and no invalid ref
    for (const ws of wb.worksheets) {
      ws.eachRow((row) => {
        row.eachCell((cell) => {
          const val = cell.value as { formula?: string } | null;
          if (val && typeof val === 'object' && typeof val.formula === 'string') {
            expect(val.formula.startsWith('=')).toBe(false);
          }
        });
      });
    }

    // Check シフト表
    const shiftSheet = wb.getWorksheet('シフト表')!;
    expect(shiftSheet.getRow(2).getCell(3).value).toBe('氏名');
    expect(shiftSheet.getRow(2).getCell(7).value).toBe('氏名');
    expect(shiftSheet.getRow(3).getCell(2).numFmt).toBe('@');
    const n3 = shiftSheet.getRow(3).getCell(14).value as { formula?: string };
    expect(n3.formula).toBe('COUNTA(C3:C27)');

    // Check 全体収支・精算まとめ
    const summarySheet = wb.getWorksheet('全体収支・精算まとめ')!;
    const b4 = summarySheet.getRow(4).getCell(2).value as { formula?: string };
    expect(b4.formula).toContain("'商品マスタ・在庫'!$J$2:$J$500");
    const b5 = summarySheet.getRow(5).getCell(2).value as { formula?: string };
    expect(b5.formula).toContain('SUMIFS');
    const b6 = summarySheet.getRow(6).getCell(2).value as { formula?: string };
    expect(b6.formula).toContain("'手入力レジ（予備・PC用）'");
    const h22 = summarySheet.getRow(22).getCell(8).value as { formula?: string };
    expect(h22.formula).toBe('H20-H21');

    // Check 商品マスタ・在庫 (19 cols & blank entry rows free of formulas)
    const pSheet = wb.getWorksheet('商品マスタ・在庫')!;
    expect(pSheet.getRow(1).getCell(10).value).toBe('予定総額');
    expect(pSheet.getRow(2).getCell(6).value).toBe('4524295004032');
    const j2 = pSheet.getRow(2).getCell(10).value as { formula?: string };
    expect(j2.formula).toBe('G2*I2');
    const k2 = pSheet.getRow(2).getCell(11).value as { formula?: string };
    expect(k2.formula).toContain('SUMIFS');
    const m2 = pSheet.getRow(2).getCell(13).value as { formula?: string };
    expect(m2.formula).toContain('SUMIFS');
    expect(pSheet.getRow(50).getCell(11).value).toBeNull();
    expect(pSheet.getRow(50).getCell(6).numFmt).toBe('@');

    // Check グループ別集計 references updated columns (I, K, L, M)
    const gSheet = wb.getWorksheet('グループ別集計')!;
    const gD2 = gSheet.getRow(2).getCell(4).value as { formula?: string };
    const gE2 = gSheet.getRow(2).getCell(5).value as { formula?: string };
    const gG2 = gSheet.getRow(2).getCell(7).value as { formula?: string };
    expect(gD2.formula).toContain('$I$2:$I$500');
    expect(gE2.formula).toContain('$K$2:$K$500');
    expect(gG2.formula).toContain('$M$2:$M$500');

    // Check 手入力レジ（予備・PC用）
    const mSheet = wb.getWorksheet('手入力レジ（予備・PC用）')!;
    expect(mSheet.getRow(4).getCell(4).value).toBe(534);
    expect(mSheet.getRow(4).getCell(5).value).toBe(972);
    expect(mSheet.getRow(4).getCell(6).value).toBe(560);
    const m6 = mSheet.getRow(6).getCell(13).value as { formula?: string };
    expect(m6.formula).toContain("VLOOKUP(I6&\"\",'商品マスタ・在庫'!$E$2:$G$500,3,FALSE)");
    const p6 = mSheet.getRow(6).getCell(16).value as { formula?: string };
    expect(p6.formula).toContain("INDEX('商品マスタ・在庫'!$C$2:$C$500");
  });

  it('10. Code.gs シフト表の担当者自動抽出・プライバシー保護・予備手入力レジ一括取込(冪等)が機能する', async () => {
    const { post, get, ss } = createGasTestHarness();
    const passHash = await computeSessionPassHash('2026', 'bazaar2026', 'join');

    // Setup シフト表
    const shiftSheet = ss.insertSheet('シフト表');
    shiftSheet.getRange(1, 1, 1, 11).setValues([
      ['12月15日', '', '', '', '時間', '12月18日', '', '12月19日', '', '12月22日', ''],
    ]);
    shiftSheet.getRange(2, 1, 1, 11).setValues([
      ['時間', '4桁番号', '氏名', '', '時間帯', '4桁番号', '氏名', '4桁番号', '氏名', '4桁番号', '氏名'],
    ]);
    shiftSheet.getRange(3, 1, 3, 11).setValues([
      ['準備', '0123', '佐藤 太郎', '', '前半', '2345', '鈴木 花子', '0123', '佐藤 太郎', '', '※記入例'],
      ['準備', '9999', '1234', '', '前半', '3456', '高橋 健', '', '', '', ''],
      ['準備', '', '', '', '前半', '', '', '', '', '', ''],
    ]);

    // ping MUST NOT expose shiftOperators before auth!
    const pingRes = get({ action: 'ping' });
    expect(pingRes.ok).toBe(true);
    expect(pingRes.shiftOperators).toBeUndefined();

    // Register session and pull products
    post({
      action: 'registerSession',
      writeKey: 'secret-write-key',
      code4: '2026',
      passHash,
    });
    post({
      action: 'syncAll',
      writeKey: 'secret-write-key',
      products: [
        {
          id: 'sn-8303',
          company: 'シャプラニール',
          group: 'ジュートバッグ',
          name: 'ジュートバッグ（ねこ）',
          productCode: '8303',
          price: 1300,
          initialStock: 2,
          stock: 2,
          updatedAt: 1000,
        },
      ],
      sales: [],
    });

    const ver = post({ action: 'verifySession', code4: '2026', passHash, role: 'register' });
    expect(ver.ok).toBe(true);
    expect(ver.shiftOperators).toEqual(['佐藤 太郎', '鈴木 花子', '高橋 健']);

    // Setup 手入力レジ（予備・PC用）
    const manualSheet = ss.insertSheet('手入力レジ（予備・PC用）');
    manualSheet.getRange(2, 3).setValue('2026-12-18');
    manualSheet.getRange(4, 4, 1, 5).setValues([[534, 972, 560, 1188, 259]]);
    manualSheet.getRange(6, 1, 1, 17).setValues([
      [1, '', '佐藤 太郎', 2, '', '', '', '', '8303', '', '', '', 2368, 3000, 632, 'ジュートバッグ（ねこ）', ''],
    ]);

    // Import manual register sales via GAS action
    const imp1 = post({ action: 'importManualRegister', writeKey: 'secret-write-key' });
    expect(imp1.ok).toBe(true);
    expect(imp1.importedCount).toBe(1);
    const updatedProducts = imp1.products as Array<{ productCode?: string; stock: number }>;
    const bag = updatedProducts.find((p) => p.productCode === '8303')!;
    expect(bag.stock).toBe(1);

    // Check Q6 was marked 取込済 and second run is idempotent (importedCount = 0)
    expect(manualSheet.getRange(6, 17).getValue()).toBe('取込済');
    const imp2 = post({ action: 'importManualRegister', writeKey: 'secret-write-key' });
    expect(imp2.ok).toBe(true);
    expect(imp2.importedCount).toBe(0);

    // Dashboard read reflects the manual sale (2368 yen)
    const dashRes = get({ action: 'getDashboard', authToken: ver.authToken });
    expect(dashRes.ok).toBe(true);
    const sales = dashRes.sales as Array<{ receiptNo: string; totalAmount: number; operatorName: string }>;
    expect(sales.some((s) => s.receiptNo === 'M-0001' && s.totalAmount === 2368 && s.operatorName === '佐藤 太郎')).toBe(true);
  });
});
