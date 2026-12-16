import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileSpreadsheet,
  Home,
  Laptop,
  Package,
  RefreshCw,
  ScanBarcode,
  ShoppingCart,
  Smartphone,
  Wallet,
} from 'lucide-react';
import type { PosStore } from '../hooks/usePosStore';
import type { HostSyncController } from '../hooks/useHostSync';
import type { AdminTab } from './AdminView';
import { exportBackupJson, getBusinessDateString } from '../utils/csv';
import { getSheetWriteKey, pingSpreadsheet } from '../utils/sheets';

interface PreOpenCheckViewProps {
  store: PosStore;
  hostSync: HostSyncController;
  onGoHome: () => void;
  onGoRegister: () => void;
  onGoAdmin: (tab: AdminTab) => void;
}

export function PreOpenCheckView({
  store,
  hostSync,
  onGoHome,
  onGoRegister,
  onGoAdmin,
}: PreOpenCheckViewProps) {
  const today = getBusinessDateString();
  const savedFloat = store.settings.dailyFloats[today];

  const [floatInput, setFloatInput] = useState<string>(
    savedFloat !== undefined ? String(savedFloat) : '20000'
  );
  const [scanTestInput, setScanTestInput] = useState('');
  const [scanTestedOk, setScanTestedOk] = useState(false);
  const [scanTestMsg, setScanTestMsg] = useState<string | null>(null);

  const [sheetCheckBusy, setSheetCheckBusy] = useState(false);
  const [sheetCheckedOk, setSheetCheckedOk] = useState(false);
  const [sheetCheckMsg, setSheetCheckMsg] = useState<string | null>(null);

  const [backupCheckedOk, setBackupCheckedOk] = useState(false);

  const scannerCount = hostSync.devices.filter((d) => d.role === 'scanner').length;
  const customerCount = hostSync.devices.filter((d) => d.role === 'customer').length;
  const hasProducts = store.products.length > 0;
  const invalidPriceCount = store.products.filter((p) => p.price < 1).length;
  const hasTodayFloat = savedFloat !== undefined && savedFloat >= 0;
  const cleanProductionData =
    store.sales.filter((s) => s.businessDate === today).length === 0;

  const handleRunScanTest = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = scanTestInput.trim();
    const hit = store.products.find(
      (p) =>
        (p.jan && p.jan === raw) ||
        (p.productCode && p.productCode === raw) ||
        (raw === '' && Boolean(p.jan))
    );
    if (hit) {
      setScanTestedOk(true);
      setScanTestMsg(`照合OK：「${hit.name}」（¥${hit.price.toLocaleString()} / 在庫${hit.stock}）`);
    } else {
      setScanTestedOk(false);
      setScanTestMsg(`コード「${raw}」は商品マスタに見つかりませんでした`);
    }
  };

  const handleRunSheetCheck = async () => {
    const url = store.settings.spreadsheet.webAppUrl.trim();
    if (!url) {
      setSheetCheckMsg('スプレッドシートURLが未設定です（ローカル運用なら問題ありません）');
      return;
    }
    setSheetCheckBusy(true);
    const wk = getSheetWriteKey(url);
    const res = await pingSpreadsheet(url, wk);
    setSheetCheckBusy(false);
    if (res.ok && wk) {
      setSheetCheckedOk(true);
      setSheetCheckMsg(`書き込み確認OK：「${res.spreadsheetName}」`);
    } else if (res.ok) {
      setSheetCheckedOk(false);
      setSheetCheckMsg(`接続OKですが書き込みキー（POS_WRITE_KEY）が未設定です`);
    } else {
      setSheetCheckedOk(false);
      setSheetCheckMsg(res.error ?? '接続に失敗しました');
    }
  };

  const checks = [
    {
      id: 'products',
      title: '1. 商品データ登録済み',
      ok: hasProducts && invalidPriceCount === 0,
      summary: hasProducts
        ? `${store.products.length}種類の商品が登録済${
            invalidPriceCount > 0 ? `（価格0円が${invalidPriceCount}件あります）` : '（異常なし）'
          }`
        : '商品がまだ1件も登録されていません',
      icon: Package,
      action: (
        <button
          type="button"
          onClick={() => onGoAdmin('products')}
          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
        >
          商品マスタを開く
        </button>
      ),
    },
    {
      id: 'barcode',
      title: '2. バーコード読み取り確認',
      ok: scanTestedOk,
      summary: scanTestMsg ?? 'JANか品番を入力。空欄なら最初のJAN登録商品で照合します。',
      icon: ScanBarcode,
      action: (
        <form onSubmit={handleRunScanTest} className="flex items-center gap-1.5">
          <input
            type="text"
            value={scanTestInput}
            onChange={(e) => setScanTestInput(e.target.value)}
            aria-label="照合するJANまたは品番" placeholder="JANまたは品番"
            className="w-44 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
          />
          <button
            type="submit"
            className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800"
          >
            照合テスト
          </button>
        </form>
      ),
    },
    {
      id: 'scanner',
      title: '3. スマホ接続確認（ハンドスキャナー）',
      ok: scannerCount > 0,
      summary: hostSync.enabled
        ? scannerCount > 0
          ? `${scannerCount}台のスマホスキャナーが接続中です`
          : '親機は待機中ですが、まだスマホが接続されていません（1台完結なら不要）'
        : '親機連携がOFFです',
      icon: Smartphone,
      action: !hostSync.enabled ? (
        <button
          type="button"
          onClick={() => hostSync.setEnabled(true)}
          className="rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-sky-800"
        >
          親機連携をONにする
        </button>
      ) : null,
    },
    {
      id: 'customer',
      title: '4. お客様用画面の接続（Chromebook・iPad）',
      ok: customerCount > 0,
      summary: hostSync.enabled
        ? customerCount > 0
          ? `${customerCount}台のお客様向け画面が接続中です`
          : 'お客様用画面で親機の4桁コードを入力してください。'
        : '親機連携がOFFです',
      icon: Laptop,
      action: null,
    },
    {
      id: 'sheet',
      title: '5. スプレッドシート書き込み確認',
      ok:
        sheetCheckedOk ||
        (!store.settings.spreadsheet.enabled && !store.settings.spreadsheet.webAppUrl),
      summary:
        sheetCheckMsg ??
        (store.settings.spreadsheet.webAppUrl
          ? `連携先: ${store.settings.spreadsheet.spreadsheetTitle || '設定済'}`
          : '未連携（端末ローカルのみで運用）'),
      icon: FileSpreadsheet,
      action: (
        <div className="flex gap-1.5">
          <button
            type="button"
            disabled={sheetCheckBusy}
            onClick={handleRunSheetCheck}
            className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-40"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${sheetCheckBusy ? 'animate-spin' : ''}`} />
            書込テスト
          </button>
          <button
            type="button"
            onClick={() => onGoAdmin('sheets')}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700"
          >
            設定
          </button>
        </div>
      ),
    },
    {
      id: 'float',
      title: `6. 釣り銭準備金登録済み（${today}）`,
      ok: hasTodayFloat,
      summary: hasTodayFloat
        ? `本日の釣り銭準備金：¥${savedFloat.toLocaleString()} を登録済み`
        : '開店時の釣り銭準備金を登録しておくと、閉店時のレジ締めが自動計算されます',
      icon: Wallet,
      action: (
        <div className="flex items-center gap-1.5">
          <input
            type="number"
            min={0}
            value={floatInput}
            onChange={(e) => setFloatInput(e.target.value)}
            className="tabular-nums w-28 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-right text-xs font-bold"
          />
          <button
            type="button"
            onClick={async () => {
              await store.setDailyFloat(today, Number(floatInput) || 0);
            }}
            className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-800"
          >
            登録
          </button>
        </div>
      ),
    },
    {
      id: 'backup',
      title: '7. 開店前バックアップ確認',
      ok: backupCheckedOk,
      summary: backupCheckedOk
        ? '開店前のJSONバックアップを保存しました'
        : '万が一の端末トラブルに備え、開店前に商品マスタのJSONを保存しておくと安心です',
      icon: Download,
      action: (
        <button
          type="button"
          onClick={() => {
            exportBackupJson(store.settings, store.products, store.sales, store.cashCounts);
            setBackupCheckedOk(true);
          }}
          className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800"
        >
          <Download className="h-3.5 w-3.5" />
          JSON保存
        </button>
      ),
    },
    {
      id: 'practice',
      title: '8. テスト売上混入チェック',
      ok: cleanProductionData,
      summary:
        store.sales.filter((s) => s.businessDate === today).length > 0
          ? `本日の売上が既に ${store.sales.filter((s) => s.businessDate === today).length}件 あります（テスト売上が混ざっていないか確認）`
          : '本日売上0件のクリーンな状態です',
      icon: ClipboardCheck,
      action:
        store.sales.length > 0 ? (
          <button
            type="button"
            onClick={() => onGoAdmin('sales')}
            className="rounded-lg border border-amber-400 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-950"
          >
            売上履歴を確認
          </button>
        ) : null,
    },
  ];

  const [pendingOnly, setPendingOnly] = useState(false);
  const passedCount = checks.filter((c) => c.ok).length;

  return (
    <div className="market market-check min-h-screen">
      <header className="sticky top-0 z-30 border-b border-slate-800 bg-slate-900 text-white">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-2 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onGoHome}
              className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-bold text-slate-200 hover:bg-slate-700"
            >
              <Home className="h-4 w-4" />
              メニュー
            </button>
            <div className="flex items-center gap-2">
              <ClipboardCheck className="h-5 w-5 text-emerald-400" />
              <h1 className="text-sm font-black sm:text-base">開店前チェック</h1>
            </div>
          </div>
          <button
            type="button"
            onClick={onGoRegister}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-black text-white hover:bg-emerald-500"
          >
            <ShoppingCart className="h-4 w-4" />
            レジを開く
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-4 p-4 sm:p-6">
        <div className="check-progress">
          <div>
            <p>開店準備</p>
            <h2>{passedCount === checks.length ? '全項目を確認しました' : `あと ${checks.length - passedCount} 項目を確認`}</h2>
          </div>
          <div>
            <strong>{passedCount} / {checks.length} 項目完了</strong>
            <progress value={passedCount} max={checks.length} aria-label="開店準備の進捗"/>
          </div>
        </div>
        <div className="check-switch">
          <button aria-pressed={!pendingOnly} onClick={() => setPendingOnly(false)}>すべて</button>
          <button aria-pressed={pendingOnly} onClick={() => setPendingOnly(true)}>未確認（{checks.length - passedCount}）</button>
        </div>
        <div className="check-list space-y-2.5">
          {pendingOnly && scanTestedOk && <p role="status" className="text-sm text-emerald-700">{scanTestMsg}</p>}
          {pendingOnly && passedCount === checks.length && <p role="status">未確認の項目はありません。</p>}
          {checks.filter(c => !pendingOnly || !c.ok).map((c) => {
            const Icon = c.icon;
            return (
              <div
                key={c.id}
                className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4 ${
                  c.ok
                    ? 'border-emerald-300 bg-white'
                    : 'border-amber-300 bg-amber-50/40'
                }`}
              >
                <div className="flex min-w-0 items-start gap-3">
                  <div
                    className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                      c.ok ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {c.ok ? <CheckCircle2 className="h-5 w-5" /> : <AlertTriangle className="h-5 w-5" />}
                  </div>
                  <div>
                    <div className="flex items-center gap-1.5 text-sm font-black text-slate-900">
                      <Icon className="h-4 w-4 text-slate-500" />
                      {c.title}
                    </div>
                    <p className="mt-1 text-sm text-slate-600">{c.summary}</p>
                  </div>
                </div>
                {c.action && <div>{c.action}</div>}
              </div>
            );
          })}
        </div>
      </main>
    </div>
  );
}
