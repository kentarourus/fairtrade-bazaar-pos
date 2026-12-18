import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import bazaarCatalog from '../src/data/bazaar.json';
import { resolveCatalogProductImage } from '../src/utils/catalogImages';
import { parseProductsCsvWithReport, validateProductInput } from '../src/utils/csv';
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

function createGasTestHarness(busy = false) {
  class MockSheet {
    name: string;
    rows: unknown[][] = [];
    constructor(name: string) {
      this.name = name;
    }
    getParent(): unknown { return ss; }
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
        getSheet: () => this,
        getRow: () => r,
        getLastRow: () => r + h - 1,
        getColumn: () => c,
        getNumRows: () => h,
        getNumColumns: () => w,
        setFormulaR1C1(formula: string) {
          return rangeApi.setValue(formula);
        },
        getFormula() {
          const value = rows[r - 1]?.[c - 1];
          return typeof value === 'string' && value.startsWith('=') ? value : '';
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
        tryLock: () => !busy,
        hasLock: () => !busy,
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

  return { post, get, props, sheets, ss, onEdit: cx.onEdit as (e: unknown) => void };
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
      'バーコード一覧',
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

    // Check 商品マスタ・在庫 (22 cols & blank entry rows free of formulas)
    const pSheet = wb.getWorksheet('商品マスタ・在庫')!;
    expect(pSheet.getRow(1).getCell(10).value).toBe('予定総額');
    expect(pSheet.getCell('E2').value).toBe('08316');
    expect(wb.getWorksheet('バーコード一覧')!.getImages()).toHaveLength(114); // 57 barcodes + 57 photos
    const inventory = pSheet.getRows(2, 57)!;
    expect(new Set(inventory.map(row => row.getCell(5).value)).size).toBe(57);
    for (const row of inventory) {
      expect(row.getCell(6).value).toBe('');
      expect(String(row.getCell(4).value ?? '').trim().length).toBeGreaterThan(0);
      expect(String(row.getCell(14).value ?? '').trim().length).toBeGreaterThan(0);
      expect(String(row.getCell(16).value ?? '').trim().length).toBeGreaterThan(0);
    }
    const sum = (col: number) => inventory.reduce((total, row) =>
      total + Number(row.getCell(9).value) * Number(row.getCell(col).value), 0);
    expect(sum(7)).toBe(170944);
    expect(sum(8)).toBe(136754);
    expect(inventory.reduce((n, row) => n + Number(row.getCell(9).value), 0)).toBe(272);
    const j2 = pSheet.getRow(2).getCell(10).value as { formula?: string };
    expect(j2.formula).toBe('G2*I2');
    const k2 = pSheet.getRow(2).getCell(11).value as { formula?: string };
    expect(k2.formula).toContain('SUMIFS');
    const m2 = pSheet.getRow(2).getCell(13).value as { formula?: string };
    expect(m2.formula).toContain('SUMIFS');
    expect(pSheet.getRow(59).getCell(11).value).toBeNull();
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
    expect(mSheet.getCell('D4').value).toBe('078751');
    expect(mSheet.getCell('I5').value).toBe('品番・数量');
    expect(mSheet.getCell('M6').formula).toContain('R6=');
    expect(mSheet.getCell('O6').formula).toContain('N6-M6');
  });

  it('予備レジの複数品番と数量を照合し、未登録と預り不足を保留する', () => {
    const { post, ss, onEdit } = createGasTestHarness();
    const writeKey = 'secret-write-key';
    const products = ['08303', '39147', '15123', '39100', '078751'].map((code, i) => ({
      id: `item-${code}`, name: `商品${code}`, productCode: code, stock: 5, initialStock: 5,
      price: [1300, 850, 1200, 1200, 555][i],
    }));
    post({ action: 'syncAll', writeKey, products, sales: [] });
    const sheet = ss.insertSheet('手入力レジ（予備・PC用）');
    sheet.getRange(5, 9).setValue('品番・数量');
    sheet.getRange(4, 4).setValue('078751');
    sheet.getRange(6, 4).setValue(1);
    const range = sheet.getRange(6, 9);
    const run = () => post({ action: 'importManualRegister', writeKey });
    for (const invalid of ['99999', '39147*0', '39147*1.5']) {
      range.setValue(invalid);
      onEdit({ range });
      expect(sheet.getRange(6, 10).getValue()).toContain('⚠');
      expect(run().importedCount).toBe(0);
    }
    range.setValue('８３０３，39147 × ２、15123 39100,078751');
    onEdit({ range });
    expect(sheet.getRange(6, 10).getValue()).toContain('商品078751 ×2');
    expect(sheet.getRange(6, 11).getValue()).toBe(7);
    expect(sheet.getRange(6, 16).getValue()).toBe(6510);
    sheet.getRange(6, 14).setValue(6500);
    expect(run().importedCount).toBe(0);
    sheet.getRange(6, 14).setValue(7000);
    const result = run();
    expect(result.importedCount).toBe(1);
    expect(result.products).toContainEqual(expect.objectContaining({ productCode: '39147', stock: 3 }));
    expect(run().importedCount).toBe(0);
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

    manualSheet.getRange(7, 4).setValue(1);
    manualSheet.getRange(7, 9).setValue('99999');
    // Import manual register sales via GAS action
    const imp1 = post({ action: 'importManualRegister', writeKey: 'secret-write-key' });
    expect(imp1.ok).toBe(true);
    expect(imp1.importedCount).toBe(1);
    expect(imp1.skippedCount).toBe(1);
    expect(manualSheet.getRange(7, 17).getValue()).toContain('未登録');
    const groups = ss.getSheetByName('グループ別集計')!;
    expect(groups.rows.at(-1)?.[6]).toBe(2368);
    expect(groups.rows.find((row) => row[0] === 'People Tree')?.[4]).toBe(2);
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

  it('保留した会計を修正後に一度だけ取り込み、同名の種類別に在庫を更新する', () => {
    const { post, ss, onEdit } = createGasTestHarness();
    const writeKey = 'secret-write-key';
    const products = ['ビター', 'ホワイト'].map((variant, i) => ({
      id: `bar-${i}`, name: '板チョコ', variant, stock: 5, initialStock: 5, price: 534,
    }));
    expect(post({ action: 'syncAll', writeKey, products, sales: [] }).ok).toBe(true);
    const master = ss.getSheetByName('商品マスタ・在庫')!;
    expect(master.getLastRow()).toBe(3);
    expect(master.getRange(3, 10).getFormula()).toBe('=RC7*RC9');
    expect(master.getRange(3, 11).getFormula()).toContain('RC4');
    const sale = { id: 'sale-x', status: 'completed', totalAmount: 534,
      items: [{ name: '板チョコ', variant: 'ホワイト', quantity: 1, subtotal: 534, price: 534 }] };
    expect(post({ action: 'recordSale', writeKey, sale }).ok).toBe(true);
    expect(master.getRange(2, 12, 2).getValues()).toEqual([[5], [4]]);
    const range = master.getRange(4, 3, 2, 7);
    range.setValues([['バッグ', '', '123', '', 500, 200, 3], ['紅茶', '', '456', '', 600, 300, 2]]);
    onEdit({ range });
    expect(master.getRange(5, 10).getFormula()).toBe('=RC7*RC9');
    expect(master.getRange(4, 13).getFormula()).toContain('SUMIFS');
    const manual = ss.insertSheet('手入力レジ（予備・PC用）');
    manual.getRange(6, 2).setValue('2026/12/8');
    manual.getRange(6, 9).setValue('999');
    const request = { action: 'importManualRegister', writeKey };
    expect(post(request).skippedCount).toBe(1);
    manual.getRange(6, 9).setValue('123');
    expect(post(request).importedCount).toBe(1);
    expect(post(request).importedCount).toBe(0);
    expect(master.getRange(4, 12).getValue()).toBe(2);
    expect(ss.getSheetByName('売上履歴')!.getRange(3, 4).getValue()).toBe('2026-12-08');
    expect(ss.getSheetByName('日別売上サマリー')!.rows.some(row => row[0] === '2026-12-08' && row[3] === 500)).toBe(true);
    const dates = ss.insertSheet('全体収支・精算まとめ').getRange(15, 1, 3);
    dates.setValues([['2026/12/8'], ['2026-1-2'], ['=TODAY()']]);
    onEdit({ range: dates });
    expect(dates.getValues()).toEqual([['2026-12-08'], ['2026-01-02'], ['=TODAY()']]);
  });

  it('配布用22列マスタを列の並べ替え後も原価と初期・残り在庫を分けて読み込む', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile('public/templates/fairtrade-bazaar-pos-template.xlsx');
    const master = wb.getWorksheet('商品マスタ・在庫')!;
    const rows = master.getSheetValues().slice(1, 59) as unknown[][];
    rows[1][12] = 3;
    rows[1][14] = 'ネパール';
    const csv = rows.map((row) => row.slice(1).reverse().map((value) =>
      typeof value === 'object' ? '' : `"${value ?? ''}"`).join(',')).join('\n');
    const report = parseProductsCsvWithReport(csv);
    expect(report.products).toHaveLength(57);
    expect(report.products[0]).toMatchObject({ stock: 3, initialStock: rows[1][9], costPrice: rows[1][8], countryName: rows[1][14] });
    expect(report.products[0].imageDataUrl).toContain('product-images/08316.jpg');
    expect(master.getCell('W1').value).toBe('商品画像');
    expect(master.getCell('W2').formula).toContain('IMAGE("https://kentarourus.github.io/fairtrade-bazaar-pos/product-images/');
    for (const product of report.products) expect(validateProductInput(product).ok).toBe(true);
    expect(master.getCell('K2').formula).toContain('$J$2:$J$5000,D2');
    const summary = wb.getWorksheet('全体収支・精算まとめ')!;
    expect(summary.getCell('H27').formula).toContain("'売上履歴'!$G");
    expect(summary.getCell('A15').numFmt).toBe('@');
    expect(wb.getWorksheet('売上履歴')!.getCell('D2').numFmt).toBe('@');
    expect(wb.getWorksheet('手入力レジ（予備・PC用）')!.getCell('B105').numFmt).toBe('@');
  });

  it('公式商品写真のカタログ紐付けと高解像度・原文ストーリー整合性を満たす', () => {
    const readJpegSize = (buf: Buffer): { width: number; height: number } => {
      let i = 2;
      while (i + 8 < buf.length) {
        if (buf[i] !== 0xff) break;
        const marker = buf[i + 1];
        if (marker === 0xc0 || marker === 0xc2) {
          return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
        }
        const len = buf.readUInt16BE(i + 2);
        i += 2 + len;
      }
      throw new Error('Could not parse JPEG SOF marker');
    };

    const entries = bazaarCatalog as Array<{
      company: string;
      code: string;
      name: string;
      jan?: string;
      story?: string;
      image?: string;
    }>;
    expect(entries).toHaveLength(57);

    const withImages = entries.filter((item) => Boolean(item.image));
    const withoutImages = entries.filter((item) => !item.image).map((item) => item.code).sort();
    expect(withImages).toHaveLength(57);
    expect(withoutImages).toEqual([]);

    for (const item of entries) {
      expect(item.jan ?? '').toBe('');
      expect((item.story ?? '').length, `Short story for ${item.code}`).toBeGreaterThanOrEqual(100);
      const imgFile = path.resolve('public', item.image!);
      expect(fs.existsSync(imgFile), `Missing image file for ${item.code}: ${imgFile}`).toBe(true);
      const buf = fs.readFileSync(imgFile);
      expect(buf.length).toBeGreaterThan(10000);
      const { width, height } = readJpegSize(buf);
      const maxDim = Math.max(width, height);
      if (item.company === 'People Tree') {
        expect(maxDim, `Low-res People Tree image ${item.code}`).toBeGreaterThanOrEqual(800);
      } else {
        expect(maxDim, `Low-res Shapla Neer image ${item.code}`).toBeGreaterThanOrEqual(600);
      }
    }

    expect(resolveCatalogProductImage({ productCode: '8316' })).toContain('product-images/08316.jpg');
    expect(resolveCatalogProductImage({ productCode: '78751' })).toContain('product-images/078751.jpg');
    expect(resolveCatalogProductImage({ id: 'pt-078751' })).toContain('product-images/078751.jpg');
    expect(resolveCatalogProductImage({ id: 'sn-08316' })).toContain('product-images/08316.jpg');
    expect(resolveCatalogProductImage({ name: '板チョコ ミルク' })).toContain('product-images/078751.jpg');
    expect(resolveCatalogProductImage({ productCode: '39720', name: 'ジュートミニバッグ うし柄' })).toContain('product-images/39720.jpg');
    expect(resolveCatalogProductImage({ productCode: '43124' })).toContain('product-images/43124.jpg');
    expect(resolveCatalogProductImage({ productCode: '43125' })).toContain('product-images/43125.jpg');
  });
});

it('refuses a busy write before registering a session', () => {
  const { post, props } = createGasTestHarness(true);
  expect(post({action:'registerSession', writeKey:'secret-write-key', code4:'1234', passHash:'hash'}))
    .toEqual({ok:false,error:'LOCK_BUSY'});
  expect(props.has('POS_SESSION_CODE')).toBe(false);
});
