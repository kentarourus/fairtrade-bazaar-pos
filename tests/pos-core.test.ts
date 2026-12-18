import fs from 'node:fs';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import QRCode from 'qrcode';
import { PNG } from 'pngjs';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { usePosStore } from '../src/hooks/usePosStore';
import { describe, expect, it, vi } from 'vitest';
import type { Product, SaleRecord } from '../src/types';
import {
  dbCancelSaleAtomic,
  dbCommitSaleAtomic,
  dbGetSettings,
  dbGetAllProducts,
  dbGetAllSales,
  dbPutProducts,
  dbPutSale,
  dbRestoreBackupAtomic,
  dbSaveSettings,
  dbSetMeta,
  getPreRestoreSnapshot,
} from '../src/utils/db';
import { isLowStock, isStockAlert } from '../src/utils/stock';
import {
  createSampleProducts,
  DEFAULT_IMPACT_TIERS,
  DEFAULT_SETTINGS,
  LEGACY_DEFAULT_IMPACT_TITLES,
  LEGACY_DEFAULT_SUBTITLE,
  LEGACY_DEFAULT_WELCOME,
  resolveImpact,
} from '../src/data/presets';
import { PROJECT_CONFIG } from '../src/data/projectConfig';
import { createBazaarCatalogProducts } from '../src/utils/catalogImages';
import {
  parseProductsCsvWithReport,
  validateBackupJson,
  validateProductInput,
} from '../src/utils/csv';
import {
  computeSessionPassHash,
  decryptSessionPayload,
  deriveRelayTopicNamespace,
  encryptSessionPayload,
} from '../src/utils/sessionCrypto';
import { buildChangeBreakdown } from '../src/views/RegisterView';
import {
  buildCloudReceiptUrl,
  decodeCloudReceipt,
  encodeCloudReceipt,
  saleToCloudReceipt,
} from '../src/utils/cloudReceipt';

function makeProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: overrides.id ?? 'p-matcha',
    jan: overrides.jan ?? '4524295004032',
    company: 'People Tree',
    group: 'チョコ・板チョコ',
    variant: '抹茶',
    name: '板チョコ（抹茶）',
    price: 534,
    costPrice: 360,
    initialStock: 10,
    stock: 10,
    category: 'チョコレート',
    countryCode: 'BO',
    countryName: 'ボリビア',
    story: 'テストストーリー',
    badges: ['fairtrade'],
    updatedAt: Date.now(),
    ...overrides,
  };
}

describe('POS Core: Checkout, Cancellation, Workspace Isolation, Backup & Cash Close', () => {
  it('1. 複数バザーのワークスペースを完全に分離し、過去売上が新規バザーに混入しない', async () => {
    const wsOld = `ws-old-${Date.now()}`;
    const wsNew = `ws-new-${Date.now()}`;
    await dbPutProducts([makeProduct({ stock: 10 })], true, wsOld);
    await dbCommitSaleAtomic(
      {
        items: [
          {
            productId: 'p-matcha',
            jan: '4524295004032',
            company: 'People Tree',
            group: 'チョコ・板チョコ',
            variant: '抹茶',
            name: '板チョコ（抹茶）',
            price: 534,
            quantity: 2,
            subtotal: 1068,
            countryName: 'ボリビア',
            category: 'チョコレート',
          },
        ],
        totalAmount: 1068,
        receivedAmount: 2000,
        changeAmount: 932,
        countries: ['ボリビア'],
        impactMessage: '応援ありがとう',
        timestamp: Date.now(),
        businessDate: '2026-12-18',
        registerId: 'R1',
        operatorName: '担当A',
      },
      wsOld
    );

    expect((await dbGetAllSales(wsOld)).length).toBe(1);
    expect((await dbGetAllSales(wsNew)).length).toBe(0);
    expect((await dbGetAllProducts(wsNew)).length).toBe(0);
  });

  it('2. 会計確定の在庫チェック・レジ番号付き採番・二重取消防止が原子的に機能する', async () => {
    const ws = `ws-atomic-${Date.now()}`;
    await dbPutProducts([makeProduct({ stock: 1 })], true, ws);

    // Concurrent checkout of last 1 item -> only 1 succeeds, second throws insufficient stock!
    const attempt = () =>
      dbCommitSaleAtomic(
        {
          items: [
            {
              productId: 'p-matcha',
              jan: '4524295004032',
              company: 'People Tree',
              group: 'チョコ・板チョコ',
              variant: '抹茶',
              name: '板チョコ（抹茶）',
              price: 534,
              quantity: 1,
              subtotal: 534,
              countryName: 'ボリビア',
              category: 'チョコレート',
            },
          ],
          totalAmount: 534,
          receivedAmount: 1000,
          changeAmount: 466,
          countries: ['ボリビア'],
          impactMessage: 'OK',
          timestamp: Date.now(),
          businessDate: '2026-12-18',
          registerId: 'R2',
          operatorName: '担当B',
        },
        ws
      );

    const results = await Promise.allSettled([attempt(), attempt()]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    expect(fulfilled.length).toBe(1);
    const sale = (fulfilled[0] as PromiseFulfilledResult<{ sale: SaleRecord; products: Product[] }>)
      .value.sale;
    expect(sale.receiptNo).toBe('R2-0001');
    expect((await dbGetAllProducts(ws))[0].stock).toBe(0);

    // Double cancellation restores stock exactly once (0 -> 1, not 2!)
    const [c1, c2] = await Promise.all([
      dbCancelSaleAtomic(sale.id, Date.now(), '管理者', ws),
      dbCancelSaleAtomic(sale.id, Date.now(), '管理者', ws),
    ]);
    expect([c1, c2].filter(Boolean).length).toBe(1);
    expect((await dbGetAllProducts(ws))[0].stock).toBe(1);
  });

  it('3. バックアップ復元は破損データで失敗しても既存データを保護し、正常時は事前退避を作成する', async () => {
    const ws = `ws-backup-${Date.now()}`;
    await dbPutProducts([makeProduct({ id: 'keep-me', name: '既存商品', stock: 7 })], true, ws);

    // Corrupted backup validation fails before touching DB
    const badCheck = validateBackupJson('{"products":[{"id":"","name":""}]}');
    expect(badCheck.ok).toBe(false);

    // Invalid price throws inside atomic restore and preserves existing data
    await expect(
      dbRestoreBackupAtomic(
        {
          products: [makeProduct({ id: 'bad', price: -100 })],
          sales: [],
        },
        ws
      )
    ).rejects.toThrow();
    expect((await dbGetAllProducts(ws))[0].id).toBe('keep-me');

    // Valid restore succeeds and leaves pre-restore snapshot
    await dbRestoreBackupAtomic(
      {
        products: [makeProduct({ id: 'restored-1', name: '復元商品', stock: 12 })],
        sales: [],
      },
      ws
    );
    expect((await dbGetAllProducts(ws))[0].id).toBe('restored-1');
    const snap = getPreRestoreSnapshot();
    expect(snap).not.toBeNull();
    expect(snap?.products[0].id).toBe('keep-me');
  });

  it('4. 営業日別レジ締め計算は前日売上を混入させない', () => {
    const sales: SaleRecord[] = [
      {
        id: 's-yesterday',
        receiptNo: 'R1-0001',
        registerId: 'R1',
        operatorName: '担当A',
        timestamp: Date.now() - 86400000,
        businessDate: '2026-12-18',
        items: [],
        totalAmount: 10000,
        receivedAmount: 10000,
        changeAmount: 0,
        status: 'completed',
        countries: [],
        impactMessage: '',
      },
      {
        id: 's-today',
        receiptNo: 'R1-0002',
        registerId: 'R1',
        operatorName: '担当A',
        timestamp: Date.now(),
        businessDate: '2026-12-19',
        items: [],
        totalAmount: 5000,
        receivedAmount: 5000,
        changeAmount: 0,
        status: 'completed',
        countries: [],
        impactMessage: '',
      },
    ];

    const todayExpected = sales
      .filter((s) => s.status === 'completed' && s.businessDate === '2026-12-19')
      .reduce((sum, s) => sum + s.totalAmount, 0);
    const startingFloat = 20000;
    const countedCash = 25000;
    const discrepancy = countedCash - startingFloat - todayExpected;
    expect(todayExpected).toBe(5000);
    expect(discrepancy).toBe(0);
  });

  it('5. CSV取り込み検証が0円商品・重複JANを行番号付きで検出し、お釣り金種内訳を正確に算出する', () => {
    const csv = [
      '会社,商品グループ,商品名,種類,商品番号,JANコード,価格,在庫数,生産国,地域,ストーリー,認証ラベル',
      'People Tree,板チョコ,抹茶,抹茶,,4524295004032,534,10,ボリビア,南米,,fairtrade',
      'People Tree,板チョコ,重複商品,抹茶,,4524295004032,534,5,ボリビア,南米,,fairtrade',
      'People Tree,板チョコ,無料エラー,テスト,999,,0,5,ボリビア,南米,,fairtrade',
    ].join('\n');

    const report = parseProductsCsvWithReport(csv);
    expect(report.products.length).toBe(1);
    expect(report.duplicateJans).toContain('4524295004032');
    expect(report.issues.some((i) => i.rowNumber === 3 && i.level === 'error')).toBe(true);
    expect(report.issues.some((i) => i.rowNumber === 4 && i.level === 'error')).toBe(true);

    const priceZeroCheck = validateProductInput({
      name: 'テスト',
      jan: '4524295002205',
      price: 0,
      stock: 1,
    });
    expect(priceZeroCheck.ok).toBe(false);

    // Change breakdown for ¥466 -> 100x4, 50x1, 10x1, 5x1, 1x1
    expect(buildChangeBreakdown(466)).toEqual([
      { label: '100円', count: 4 },
      { label: '50円', count: 1 },
      { label: '10円', count: 1 },
      { label: '5円', count: 1 },
      { label: '1円', count: 1 },
    ]);
  });

  it('6. 参加パスワードと管理者パスワードのハッシュ分離およびAES-GCM暗号化が正常に動作する', async () => {
    const joinHash = await computeSessionPassHash('2026', 'pass1234', 'join');
    const adminHash = await computeSessionPassHash('2026', 'pass1234', 'admin');
    expect(joinHash).not.toBe(adminHash);

    const blob = await encryptSessionPayload('2026', 'pass1234', { secret: 'KEY-XYZ' });
    expect(blob).not.toBeNull();
    const ok = await decryptSessionPayload<{ secret: string }>('2026', 'pass1234', blob!);
    expect(ok?.secret).toBe('KEY-XYZ');
    const wrong = await decryptSessionPayload('2026', 'wrong', blob!);
    expect(wrong).toBeNull();
  });
});


it('旧商品表の会社名を引き継ぎ、商品マスタの重複ID・不正な初期在庫を除外する', () => {
  const legacy = parseProductsCsvWithReport('会社,商品名,商品番号,数量,単価,販売数,残数\nA,紅茶,T1,10,500,3,7\n,コーヒー,T2,8,600,2,6');
  expect(legacy.products[1]).toMatchObject({ company: 'A', stock: 6, initialStock: 8 });
  const master = parseProductsCsvWithReport('商品ID,商品名,商品番号,初期在庫,単価\n1,紅茶,T1,10,500\n1,コーヒー,T2,5,600\n2,バッグ,B1,1.2.3,800');
  expect(master.products).toHaveLength(1);
  expect(master.issues.map(issue => issue.rowNumber)).toEqual([3, 4]);
});

it('商品と一緒に受信した担当者をレジ参加直後に保存する', async () => {
  const root = createRoot(document.createElement('div'));
  let store: ReturnType<typeof usePosStore>;
  function Register() {
    store = usePosStore();
    return null;
  }
  root.render(createElement(Register));
  try {
    await vi.waitFor(() => expect(store?.loaded).toBe(true));
    const workspaceId = `register-${Date.now()}`;
    const result = await store!.joinSyncedSession({
      code4: '0123', password: 'test-pass', role: 'register', initialProducts: [makeProduct()],
      syncedPayload: {
        workspaceId, mode: 'production', channelId: 'test', code4: '0123', bazaarName: 'テスト',
        subtitle: '', welcomeMessage: '', spreadsheetUrl: '', spreadsheetEnabled: false,
        operators: [' 佐藤 ', '鈴木', '佐藤', ''],
      },
    });
    expect(result.ok).toBe(true);
    const saved = await dbGetSettings(workspaceId);
    expect(saved.operators.filter(name => name === '佐藤' || name === '鈴木')).toEqual(['佐藤', '鈴木']);
    await vi.waitFor(() => expect(store.settings.operators).toEqual(saved.operators));
  } finally {
    root.unmount();
  }
});

it('単一データ運用：初回起動で2026バザー57商品を読み込み、ログイン設定後も単一ワークスペースを維持する', async () => {
  const root = createRoot(document.createElement('div'));
  let store: ReturnType<typeof usePosStore>;
  function Harness() {
    store = usePosStore();
    return null;
  }
  root.render(createElement(Harness));
  try {
    await vi.waitFor(() => expect(store?.loaded).toBe(true));
    expect(store!.workspaceId).toBe('default');
    expect(store!.isPracticeMode).toBe(false);
    expect(store!.products).toHaveLength(57);
    expect(store!.settings.bazaarName).toBe('R8 フェアトレードバザー');
    expect(store!.settings.spreadsheet.spreadsheetDocUrl).toContain('1VQB1clyMYHOP62dL1xoI3T6GPwXaWLI4E9lhgDy0oAU');
    expect(store!.settings.spreadsheet.spreadsheetTitle).toBe('R8_フェアトレードバザー');

    const res = await store!.startNewSession({
      code4: '2026',
      password: 'bazaar-pass',
      bazaarName: 'R8 フェアトレードバザー',
      mode: 'practice',
      linkSpreadsheet: false,
    });
    expect(res.ok).toBe(true);
    await vi.waitFor(() => expect(store!.sessionUnlocked).toBe(true));
    expect(store!.workspaceId).toBe('default');
    expect(store!.session?.mode).toBe('production');
    expect(store!.session?.channelId).toBe(store!.session?.passHash.slice(0, 12));
    // Manual code+password join (without QR channelId) derives the exact same relay topic as Host
    expect(
      deriveRelayTopicNamespace('2026', store!.session!.passHash, store!.session!.channelId)
    ).toBe(deriveRelayTopicNamespace('2026', store!.session!.passHash, undefined));
    expect(store!.isPracticeMode).toBe(false);
    expect(store!.products).toHaveLength(57);
    expect(store!.savedWorkspaces).toHaveLength(1);
    expect(store!.savedWorkspaces[0].id).toBe('default');

    // Internal setting can replace the linked spreadsheet URL anytime
    await store!.updateSettings({
      spreadsheet: {
        ...store!.settings.spreadsheet,
        spreadsheetDocUrl: 'https://docs.google.com/spreadsheets/d/custom-sheet-id/edit',
        spreadsheetTitle: '差し替え用シート',
      },
    });
    await vi.waitFor(() =>
      expect(store!.settings.spreadsheet.spreadsheetDocUrl).toBe(
        'https://docs.google.com/spreadsheets/d/custom-sheet-id/edit'
      )
    );
    expect(store!.settings.spreadsheet.spreadsheetTitle).toBe('差し替え用シート');

    store!.lockSession();
    await vi.waitFor(() => expect(store!.sessionUnlocked).toBe(false));
    const unlock = await store!.unlockSavedSession('bazaar-pass');
    expect(unlock.ok).toBe(true);
    await vi.waitFor(() => expect(store!.sessionUnlocked).toBe(true));
    expect(store!.workspaceId).toBe('default');
  } finally {
    root.unmount();
  }
});

it('10. 旧サンプル商品が残るブラウザも自動でR8の全57商品（JAN未登録・産地・写真付）へ移行され、バーコード登録後にスキャンできる', async () => {
  const legacySamples = createSampleProducts();
  await dbPutProducts(legacySamples, true, 'default');
  await dbSetMeta('initialized', true, 'default');
  await dbSetMeta('r8CatalogVersion', '', 'default');

  const root = createRoot(document.createElement('div'));
  let store: ReturnType<typeof usePosStore> | null = null;
  function Harness() {
    store = usePosStore();
    return null;
  }
  root.render(createElement(Harness));
  try {
    await vi.waitFor(() => expect(store?.loaded).toBe(true));
    expect(store!.products).toHaveLength(57);
    // All 57 products start with unregistered (empty) JAN
    expect(store!.products.every((p) => p.jan === '')).toBe(true);
    const orange = store!.products.find((p) => p.productCode === '078755')!;
    expect(orange.countryName).toBe('スイス（加工）');
    expect(orange.variant).toBe('オレンジ');
    expect(store!.products.every((p) => p.variant.length > 0 && p.countryName !== '世界の生産地')).toBe(true);
    expect(store!.products.filter((p) => Boolean(p.imageDataUrl))).toHaveLength(57);

    // Before registering JAN, scanning the barcode reports not_found
    const beforeScan = store!.addProductByJan('4524295002205', { playSound: false });
    expect(beforeScan.status).toBe('not_found');

    // Register JAN onto the existing product, then scan succeeds
    await store!.saveProduct({ ...orange, jan: '4524295002205', updatedAt: Date.now() });
    await vi.waitFor(() =>
      expect(store!.products.find((p) => p.id === orange.id)?.jan).toBe('4524295002205')
    );
    await store!.loadBazaarCatalogProducts();
    expect((await dbGetAllProducts('default')).find(p => p.id === orange.id)?.jan).toBe('4524295002205');
    await store!.importProducts([{ ...orange, id: 'csv-orange', jan: '' }], 'merge');
    const stored = await dbGetAllProducts('default');
    expect(stored).toHaveLength(57);
    expect(stored.find(p => p.id === orange.id)?.jan).toBe('4524295002205');
    const afterScan = store!.addProductByJan('4524295002205', { playSound: false });
    expect(afterScan.status).toBe('added');
    expect(afterScan.productName).toBe(orange.name);
    await vi.waitFor(() => expect(store!.cart[0]?.productId).toBe(orange.id));

    // Toggle impact message OFF -> customerDisplayState clears impact message/title
    expect(store!.customerDisplayState.impactMessageEnabled).toBe(true);
    expect(store!.customerDisplayState.impactMessage.length).toBeGreaterThan(0);
    await store!.updateSettings({ impactMessageEnabled: false });
    await vi.waitFor(() => expect(store!.customerDisplayState.impactMessageEnabled).toBe(false));
    expect(store!.customerDisplayState.impactTitle).toBe('');
    expect(store!.customerDisplayState.impactMessage).toBe('');

    // Toggle back ON -> impact message returns
    await store!.updateSettings({ impactMessageEnabled: true });
    await vi.waitFor(() => expect(store!.customerDisplayState.impactMessageEnabled).toBe(true));
    expect(store!.customerDisplayState.impactMessage.length).toBeGreaterThan(0);
  } finally {
    root.unmount();
  }
});

it('11. クラウドレシートのURL生成・復号と不正トークン拒否が正常に動作する', () => {
  const sampleSale: SaleRecord = {
    id: 'sale-cr-1',
    receiptNo: 'R1-0042',
    registerId: 'R1',
    operatorName: '担当A',
    timestamp: 1765800000000,
    businessDate: '2026-12-18',
    items: [
      {
        productId: 'pt-078751',
        jan: '',
        productCode: '078751',
        company: 'People Tree',
        group: '板チョコ',
        variant: 'ミルク',
        name: '板チョコ ミルク',
        price: 555,
        quantity: 2,
        subtotal: 1110,
        countryName: 'スイス（加工）',
        category: 'チョコレート',
      },
      {
        productId: 'sn-08316',
        jan: '',
        productCode: '08316',
        company: 'シャプラニール',
        group: 'ジュートバッグ',
        variant: 'ミニ・ねこ',
        name: 'ジュートミニバッグ ねこ',
        price: 980,
        quantity: 1,
        subtotal: 980,
        countryName: 'バングラデシュ',
        category: 'ジュートバッグ',
      },
    ],
    totalAmount: 2090,
    receivedAmount: 3000,
    changeAmount: 910,
    status: 'completed',
    countries: ['スイス（加工）', 'バングラデシュ'],
    impactMessage: '応援ありがとうございます！',
  };

  const url = buildCloudReceiptUrl(
    sampleSale,
    'R8 フェアトレードバザー',
    '国際理解委員会',
    'https://kentarourus.github.io/fairtrade-bazaar-pos/'
  );
  const parsedUrl = new URL(url);
  const token = parsedUrl.searchParams.get('receipt');
  expect(token).toBeTruthy();

  const decoded = decodeCloudReceipt(token!);
  expect(decoded).not.toBeNull();
  expect(decoded!.bazaarName).toBe('R8 フェアトレードバザー');
  expect(decoded!.receiptNo).toBe('R1-0042');
  expect(decoded!.totalAmount).toBe(2090);
  expect(decoded!.receivedAmount).toBe(3000);
  expect(decoded!.changeAmount).toBe(910);
  expect(decoded!.items).toHaveLength(2);
  expect(decoded!.items[0]).toMatchObject({ name: '板チョコ ミルク', price: 555, quantity: 2, subtotal: 1110 });
  expect(decoded!.countries).toEqual(['スイス（加工）', 'バングラデシュ']);
  expect(decoded!.impactMessage).toBe('応援ありがとうございます！');

  // Round-trip via encodeCloudReceipt directly & malformed input returns null
  const direct = decodeCloudReceipt(encodeCloudReceipt(saleToCloudReceipt(sampleSale, 'R8 フェアトレードバザー')));
  expect(direct?.receiptNo).toBe('R1-0042');
  expect(decodeCloudReceipt('not-valid-base64!!!')).toBeNull();
  expect(decodeCloudReceipt('')).toBeNull();
});

it('12. r8-2026-v2 から v3 移行で旧ストーリー・旧既定文言・生産国のみを最新化しカスタム編集とJANは保持する', async () => {
  const seeded = createBazaarCatalogProducts().map((p) => {
    if (p.productCode === '08316') {
      return {
        ...p,
        story: 'バングラデシュ特産の天然素材ジュート（黄麻）を使い、女性職人が一つひとつ手仕事で仕立てたバッグ。女性の自立と収入向上を支えます。',
      };
    }
    if (p.productCode === '39091') {
      return {
        ...p,
        countryCode: 'NP',
        countryName: 'ネパール',
        story: 'ネパールの職人が羊毛フェルトや手編みで一つひとつ表情豊かに仕上げたクラフト雑貨。手仕事への公正な対価が地域の暮らしを守ります。',
      };
    }
    if (p.productCode === '078751') {
      return {
        ...p,
        jan: '4524295001116',
        stock: 5,
        story: '店舗スタッフ独自の紹介メモです',
      };
    }
    return p;
  });

  await dbPutProducts(seeded, true, 'default');
  await dbSaveSettings(
    {
      ...DEFAULT_SETTINGS,
      subtitle: LEGACY_DEFAULT_SUBTITLE,
      welcomeMessage: LEGACY_DEFAULT_WELCOME,
      impactTiers: LEGACY_DEFAULT_IMPACT_TITLES.map((title, idx) => ({
        minAmount: idx * 500,
        title,
        message: '旧応援メッセージ',
      })),
    },
    'default'
  );
  await dbSetMeta('initialized', true, 'default');
  await dbSetMeta('r8CatalogVersion', 'r8-2026-v2', 'default');

  const root = createRoot(document.createElement('div'));
  let store: ReturnType<typeof usePosStore> | null = null;
  function Harness() {
    store = usePosStore();
    return null;
  }
  root.render(createElement(Harness));
  try {
    await vi.waitFor(() => expect(store?.loaded).toBe(true));

    const bag = store!.products.find((p) => p.productCode === '08316')!;
    expect(bag.story).toContain('ジュート・ワークス');
    expect(bag.story).toContain('マチがしっかりあり');

    const coaster = store!.products.find((p) => p.productCode === '39091')!;
    expect(coaster.countryCode).toBe('BD');
    expect(coaster.countryName).toBe('バングラデシュ');

    // User-edited story, JAN, and stock remain untouched
    const milk = store!.products.find((p) => p.productCode === '078751')!;
    expect(milk.story).toBe('店舗スタッフ独自の紹介メモです');
    expect(milk.jan).toBe('4524295001116');
    expect(milk.stock).toBe(5);

    // Legacy untouched settings upgrade cleanly to official verbatim copy
    expect(store!.settings.subtitle).toBe(PROJECT_CONFIG.subtitle);
    expect(store!.settings.welcomeMessage).toBe(DEFAULT_SETTINGS.welcomeMessage);
    expect(store!.settings.impactTiers).toEqual(DEFAULT_IMPACT_TIERS);

    // Showcase includes both Shapla Neer and People Tree
    const companies = new Set(store!.customerDisplayState.showcaseProducts.map((p) => p.company));
    expect(companies.has('シャプラニール')).toBe(true);
    expect(companies.has('People Tree')).toBe(true);
  } finally {
    root.unmount();
  }
});

it('13. クラウドレシートv2コンパクトQRと端末連携QRをzxing-wasmで実際に読み取れる（v1後方互換含む）', async () => {
  expect(PROJECT_CONFIG.subtitle.length).toBeLessThanOrEqual(40);

  const countries = ['スイス（加工）', 'バングラデシュ'];
  const totalAmount = 1535;
  const imp = resolveImpact(totalAmount, countries, DEFAULT_IMPACT_TIERS);
  const impactMessage = `${imp.countryLine} ${imp.message}`;

  const sale: SaleRecord = {
    id: 'sale-qr-v2',
    receiptNo: 'R1-0105',
    registerId: 'R1',
    operatorName: '担当A',
    timestamp: 1765843200000,
    businessDate: '2026-12-16',
    items: [
      {
        productId: 'pt-078751',
        jan: '',
        productCode: '078751',
        company: 'People Tree',
        group: '板チョコ',
        variant: 'ミルク',
        name: '板チョコ ミルク',
        price: 555,
        quantity: 1,
        subtotal: 555,
        countryName: 'スイス（加工）',
        category: '板チョコ',
      },
      {
        productId: 'sn-08316',
        jan: '',
        productCode: '08316',
        company: 'シャプラニール',
        group: 'ジュートバッグ',
        variant: 'ミニ・ねこ',
        name: 'ジュートミニバッグ ねこ',
        price: 980,
        quantity: 1,
        subtotal: 980,
        countryName: 'バングラデシュ',
        category: 'ジュートバッグ',
      },
    ],
    totalAmount,
    receivedAmount: 2000,
    changeAmount: 465,
    status: 'completed',
    countries,
    impactMessage,
  };

  const receiptUrl = buildCloudReceiptUrl(
    sale,
    PROJECT_CONFIG.projectName,
    PROJECT_CONFIG.subtitle,
    'https://kentarourus.github.io/fairtrade-bazaar-pos/'
  );
  const token = new URL(receiptUrl).searchParams.get('receipt')!;
  expect(token.length).toBeLessThanOrEqual(240);

  const decodedReceipt = decodeCloudReceipt(token)!;
  expect(decodedReceipt.bazaarName).toBe(PROJECT_CONFIG.projectName);
  expect(decodedReceipt.subtitle).toBe(PROJECT_CONFIG.subtitle);
  expect(decodedReceipt.items).toHaveLength(2);
  expect(decodedReceipt.changeAmount).toBe(465);
  expect(decodedReceipt.countries).toEqual(countries);
  expect(decodedReceipt.impactMessage).toBe(impactMessage);

  // Legacy v1 receipt token must continue to decode cleanly
  const v1Payload = {
    v: 1,
    b: '旧バザー',
    n: 'R1-0001',
    t: 1765800000,
    i: [['板チョコ ミルク', 555, 1]],
    tot: 555,
    rcv: 1000,
    chg: 445,
    c: ['スイス（加工）'],
    m: 'legacy message',
  };
  const v1Token = Buffer.from(JSON.stringify(v1Payload), 'utf-8').toString('base64url');
  expect(decodeCloudReceipt(v1Token)).toMatchObject({
    bazaarName: '旧バザー',
    receiptNo: 'R1-0001',
    totalAmount: 555,
    impactMessage: 'legacy message',
  });

  // Decode generated QR images with real zxing-wasm reader
  const wasmBinary = fs.readFileSync('node_modules/zxing-wasm/dist/reader/zxing_reader.wasm');
  await prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });

  const pairingUrl =
    'https://kentarourus.github.io/fairtrade-bazaar-pos/?mode=scanner&room=2026&ch=abcdef123456';

  for (const [targetUrl, level] of [
    [receiptUrl, 'L'] as const,
    [pairingUrl, 'M'] as const,
  ]) {
    const pngBuf = await QRCode.toBuffer(targetUrl, {
      width: 220,
      margin: 4,
      errorCorrectionLevel: level,
      color: { dark: '#000000', light: '#ffffff' },
    });
    const png = PNG.sync.read(pngBuf);
    const imgData = {
      data: new Uint8ClampedArray(png.data),
      width: png.width,
      height: png.height,
      colorSpace: 'srgb' as const,
    };
    const results = await readBarcodes(imgData as unknown as ImageData, {
      formats: ['QRCode'],
      binarizer: 'LocalAverage',
      tryHarder: true,
      tryRotate: true,
      tryInvert: true,
      tryDownscale: true,
      maxNumberOfSymbols: 1,
    });
    expect(results).toHaveLength(1);
    expect(results[0].isValid).toBe(true);
    expect(results[0].text).toBe(targetUrl);
  }
});

it('14. resetAllTransactions で売上・カート・現金点検・ログを完全削除し、初期在庫と登録済みJANを保持する', async () => {
  const root = createRoot(document.createElement('div'));
  let store: ReturnType<typeof usePosStore> | null = null;
  function Harness() {
    store = usePosStore();
    return null;
  }
  root.render(createElement(Harness));
  try {
    await vi.waitFor(() => expect(store?.loaded).toBe(true));
    const milk = store!.products.find((p) => p.productCode === '078751')!;
    const origInitialStock = milk.initialStock;
    const stockBeforeSale = milk.stock;

    // Register a custom JAN and complete a sale so stock decrements
    await store!.saveProduct({ ...milk, jan: '4524295001116', updatedAt: Date.now() });
    await vi.waitFor(() =>
      expect(store!.products.find((p) => p.id === milk.id)?.jan).toBe('4524295001116')
    );
    store!.addProductById(milk.id, { playSound: false, quantity: 2 });
    await vi.waitFor(() => expect(store!.cart).toHaveLength(1));
    await store!.completeSale(2000);
    await vi.waitFor(() => expect(store!.sales).toHaveLength(1));
    expect(store!.products.find((p) => p.id === milk.id)?.stock).toBe(stockBeforeSale - 2);

    // Put another item into cart and record a cash count
    store!.addProductById(milk.id, { playSound: false, quantity: 1 });
    await store!.saveAndSendCashCount({
      id: 'cc-test-1',
      timestamp: Date.now(),
      businessDate: '2026-12-16',
      registerId: 'R1',
      operatorName: '担当A',
      denominations: {
        yen1: 0, yen5: 0, yen10: 0, yen50: 0, yen100: 0, yen500: 0,
        yen1000: 1, yen5000: 0, yen10000: 0,
      },
      countedTotal: 1000,
      floatAmount: 0,
      expectedCashSales: 1110,
      discrepancy: -110,
    });
    await vi.waitFor(() => expect(store!.cashCounts).toHaveLength(1));

    // Completely reset all transactions
    const res = await store!.resetAllTransactions({
      restoreStock: true,
      clearCashAndLogs: true,
      syncToSheet: false,
    });
    expect(res.ok).toBe(true);
    await vi.waitFor(() => {
      expect(store!.sales).toHaveLength(0);
      expect(store!.products.find((p) => p.id === milk.id)?.stock).toBe(origInitialStock);
    });
    expect(store!.cart).toHaveLength(0);
    expect(store!.cashCounts).toHaveLength(0);
    expect(store!.auditLogs).toHaveLength(0);
    expect(store!.lastCompletedSale).toBeNull();
    // Product stock restored to initialStock & registered JAN preserved
    const afterMilk = store!.products.find((p) => p.id === milk.id)!;
    expect(afterMilk.stock).toBe(origInitialStock);
    expect(afterMilk.jan).toBe('4524295001116');
  } finally {
    root.unmount();
  }
});

it('15. 在庫少警告は元在庫の1/3以下になったときのみ true になる', () => {
  // 開店前（現在在庫 === 元在庫）はどの個数でも残少にならない
  expect(isLowStock({ initialStock: 1, stock: 1 })).toBe(false);
  expect(isLowStock({ initialStock: 2, stock: 2 })).toBe(false);
  expect(isLowStock({ initialStock: 3, stock: 3 })).toBe(false);
  expect(isLowStock({ initialStock: 9, stock: 9 })).toBe(false);

  // 元在庫9 → 4は通常、3以下は残少、0は売切（isLowStockはfalse、isStockAlertはtrue）
  expect(isLowStock({ initialStock: 9, stock: 4 })).toBe(false);
  expect(isLowStock({ initialStock: 9, stock: 3 })).toBe(true);
  expect(isLowStock({ initialStock: 9, stock: 1 })).toBe(true);
  expect(isLowStock({ initialStock: 9, stock: 0 })).toBe(false);
  expect(isStockAlert({ initialStock: 9, stock: 0 })).toBe(true);

  // 元在庫10 → 4は通常、3以下は残少
  expect(isLowStock({ initialStock: 10, stock: 4 })).toBe(false);
  expect(isLowStock({ initialStock: 10, stock: 3 })).toBe(true);

  // 元在庫3 → 2は通常、1は残少 / 元在庫2 → 1は半分(50%)なので残少ではない
  expect(isLowStock({ initialStock: 3, stock: 2 })).toBe(false);
  expect(isLowStock({ initialStock: 3, stock: 1 })).toBe(true);
  expect(isLowStock({ initialStock: 2, stock: 1 })).toBe(false);

  // カート投入後の残り可能数（第2引数）でも正しく判定
  expect(isLowStock({ initialStock: 12, stock: 6 }, 4)).toBe(true);
  expect(isLowStock({ initialStock: 12, stock: 6 }, 5)).toBe(false);
});

it('16. 売上取消時、productIdがシート由来の品番/商品名になっていても在庫が正確に復元される', async () => {
  const wsId = `ws-cancel-restore-${Date.now()}`;
  const prod: Product = {
    id: 'r8-078751',
    jan: '4524295001116',
    productCode: '078751',
    company: 'People Tree',
    group: '板チョコ',
    variant: 'ミルク',
    name: '板チョコ ミルク',
    price: 555,
    costPrice: 380,
    stock: 7,
    initialStock: 10,
    countryCode: 'CH',
    countryName: 'スイス（加工）',
    region: 'ヨーロッパ',
    story: '',
    badges: ['fairtrade'],
    updatedAt: Date.now(),
  };
  await dbPutProducts([prod], true, wsId);

  // スプレッドシート経由などで productId が品番 "078751" になっている完了売上
  const sheetPulledSale: SaleRecord = {
    id: 'sale-from-sheet-1',
    receiptNo: 'R1-0099',
    registerId: 'R1',
    operatorName: '担当A',
    timestamp: Date.now(),
    businessDate: '2026-12-16',
    items: [
      {
        productId: '078751',
        jan: '',
        productCode: '078751',
        company: 'People Tree',
        group: '板チョコ',
        variant: 'ミルク',
        name: '板チョコ ミルク',
        price: 555,
        quantity: 3,
        subtotal: 1665,
        countryName: 'スイス（加工）',
        category: '板チョコ',
      },
    ],
    totalAmount: 1665,
    receivedAmount: 2000,
    changeAmount: 335,
    status: 'completed',
    countries: ['スイス（加工）'],
    impactMessage: '',
    sheetSynced: true,
  };
  await dbPutSale(sheetPulledSale, wsId);

  const res = await dbCancelSaleAtomic(sheetPulledSale.id, Date.now(), '管理者', wsId);
  expect(res).not.toBeNull();
  expect(res!.sale.status).toBe('cancelled');
  expect(res!.restoredProductIds).toContain('r8-078751');
  expect(res!.products.find((p) => p.id === 'r8-078751')?.stock).toBe(10);

  // 二重取消では在庫が二重に加算されない
  const second = await dbCancelSaleAtomic(sheetPulledSale.id, Date.now(), '管理者', wsId);
  expect(second).toBeNull();
  const persisted = await dbGetAllProducts(wsId);
  expect(persisted.find((p) => p.id === 'r8-078751')?.stock).toBe(10);
});
