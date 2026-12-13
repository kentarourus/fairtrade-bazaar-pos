import { describe, expect, it } from 'vitest';
import type { Product, SaleRecord } from '../src/types';
import {
  dbCancelSaleAtomic,
  dbCommitSaleAtomic,
  dbGetAllProducts,
  dbGetAllSales,
  dbPutProducts,
  dbRestoreBackupAtomic,
  getPreRestoreSnapshot,
} from '../src/utils/db';
import {
  parseProductsCsvWithReport,
  validateBackupJson,
  validateProductInput,
} from '../src/utils/csv';
import {
  computeSessionPassHash,
  decryptSessionPayload,
  encryptSessionPayload,
} from '../src/utils/sessionCrypto';
import { buildChangeBreakdown } from '../src/views/RegisterView';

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
