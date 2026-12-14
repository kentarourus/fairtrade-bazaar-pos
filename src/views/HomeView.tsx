import {
  Activity,
  ArrowRight,
  BarChart3,
  ClipboardCheck,
  ExternalLink,
  FileSpreadsheet,
  Globe2,
  Laptop,
  Lock,
  Monitor,
  Package,
  QrCode,
  ScanBarcode,
  ShieldCheck,
  ShoppingCart,
  Smartphone,
  Tablet,
  Wifi,
} from 'lucide-react';
import type { AppMode } from '../types';
import type { PosStore } from '../hooks/usePosStore';
import type { HostSyncController } from '../hooks/useHostSync';
import { SyncStatusBadge } from '../components/SyncStatusBadge';
import { PROJECT_CONFIG } from '../data/projectConfig';

interface HomeViewProps {
  store: PosStore;
  hostSync: HostSyncController;
  onSelectMode: (mode: AppMode, opts?: { autoStartHost?: boolean }) => void;
  onLockSession?: () => void;
}

export function HomeView({ store, hostSync, onSelectMode, onLockSession }: HomeViewProps) {
  const completedSales = store.sales.filter((s) => s.status === 'completed');
  const totalRevenue = completedSales.reduce((sum, s) => sum + s.totalAmount, 0);
  const outOfStockCount = store.products.filter((p) => p.stock <= 0).length;
  const lowStockCount = store.products.filter(
    (p) => p.stock > 0 && p.stock <= store.settings.lowStockThreshold
  ).length;
  const pendingTotal = Math.max(store.pendingOutboxCount, store.unsyncedSalesCount);

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900">
      {/* System Top Bar */}
      <header className="border-b border-slate-800 bg-slate-900 text-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-600 text-white">
              <ScanBarcode className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-lg font-black tracking-tight sm:text-xl">
                  {store.settings.bazaarName}
                </h1>
                <span className="rounded bg-emerald-500/20 px-2 py-0.5 text-[11px] font-bold text-emerald-300">
                  {store.settings.registerId}
                </span>
                {store.isAdminAuthorized && (
                  <span className="inline-flex items-center gap-1 rounded bg-sky-500/20 px-2 py-0.5 text-[10px] font-bold text-sky-300">
                    <ShieldCheck className="h-3 w-3" />
                    管理者
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400">
                担当: {store.settings.currentOperator} ／ {store.settings.subtitle}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
            <SyncStatusBadge
              state={store.sheetSyncState}
              pendingCount={pendingTotal}
              lastSyncedAt={store.settings.spreadsheet.lastSyncedAt}
              lastError={store.sheetSyncError}
              conflictCount={store.syncConflicts.length}
              onClick={() => onSelectMode('admin')}
            />
            {(store.settings.spreadsheet.spreadsheetDocUrl || PROJECT_CONFIG.spreadsheetDocUrl) && (
              <a
                href={store.settings.spreadsheet.spreadsheetDocUrl || PROJECT_CONFIG.spreadsheetDocUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-950/70 px-2.5 py-1.5 text-emerald-200 hover:bg-emerald-900"
                title="連携中のGoogleスプレッドシートを開く"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-400" />
                <span>{store.settings.spreadsheet.spreadsheetTitle || PROJECT_CONFIG.spreadsheetTitle}</span>
                <ExternalLink className="h-3 w-3 text-emerald-400" />
              </a>
            )}
            {hostSync.enabled && (
              <span className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-950/70 px-2.5 py-1.5 text-sky-200">
                <Wifi className="h-3.5 w-3.5 text-sky-400" />
                親機稼働中（{hostSync.devices.length}台）
              </span>
            )}
            <span className="rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-slate-200">
              4桁コード:{' '}
              <span className="font-mono text-emerald-400">{store.roomCode}</span>
            </span>
            {onLockSession && (
              <button
                type="button"
                onClick={onLockSession}
                className="inline-flex items-center gap-1 rounded-md border border-slate-600 bg-slate-800 px-3 py-1.5 text-slate-100 hover:bg-slate-700"
                title="ロックしてログイン画面に戻る"
              >
                <Lock className="h-3.5 w-3.5 text-amber-400" />
                ロック
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6">
        {/* Live Operational Summary Strip */}
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-slate-300 bg-white px-4 py-3">
            <div className="text-xs font-bold text-slate-500">累計売上</div>
            <div className="tabular-nums mt-1 text-2xl font-black text-slate-900">
              ¥{totalRevenue.toLocaleString()}
            </div>
          </div>
          <div className="rounded-xl border border-slate-300 bg-white px-4 py-3">
            <div className="text-xs font-bold text-slate-500">完了会計件数</div>
            <div className="tabular-nums mt-1 text-2xl font-black text-slate-900">
              {completedSales.length}
              <span className="ml-1 text-sm font-bold text-slate-500">件</span>
            </div>
          </div>
          <div className="rounded-xl border border-slate-300 bg-white px-4 py-3">
            <div className="text-xs font-bold text-slate-500">登録商品（種類別）</div>
            <div className="tabular-nums mt-1 text-2xl font-black text-slate-900">
              {store.products.length}
              <span className="ml-1 text-sm font-bold text-slate-500">種類</span>
            </div>
          </div>
          <div className="rounded-xl border border-slate-300 bg-white px-4 py-3">
            <div className="text-xs font-bold text-slate-500">在庫ステータス</div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-base font-black">
              {outOfStockCount > 0 && (
                <span className="rounded bg-red-100 px-2 py-0.5 text-xs text-red-700">
                  売切 {outOfStockCount}
                </span>
              )}
              {lowStockCount > 0 && (
                <span className="rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-800">
                  残少 {lowStockCount}
                </span>
              )}
              {outOfStockCount === 0 && lowStockCount === 0 && (
                <span className="rounded bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800">
                  全品在庫あり
                </span>
              )}
            </div>
          </div>
        </section>

        {/* Pre-Open Quick Check Banner */}
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-300 bg-emerald-50/70 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <ClipboardCheck className="h-5 w-5 text-emerald-700" />
            <div>
              <div className="text-xs font-black text-emerald-950">
                バザー当日の朝：開店前の一括動作チェック
              </div>
              <div className="text-[11px] text-emerald-800">
                商品登録・JAN読取・スマホ/Chromebook接続・シート書込・釣り銭準備金・バックアップを8項目でまとめて点検できます
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onSelectMode('preopen')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-black text-white hover:bg-emerald-800"
          >
            開店前チェックを開く
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </section>

        {/* Terminal Role Selection */}
        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-black tracking-wide text-slate-700">
              端末モード選択（この端末の役割を選んでください）
            </h2>
            <span className="text-xs font-semibold text-slate-500">
              親機連携は画面を切り替えても維持されます
            </span>
          </div>

          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {/* 1. POS Register */}
            <div className="flex flex-col justify-between rounded-xl border-2 border-slate-900 bg-white p-5 shadow-xs md:col-span-2 lg:col-span-2">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-900 text-white">
                      <ShoppingCart className="h-5 w-5" />
                    </div>
                    <div>
                      <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                        MODE 01 / MAIN POS
                      </div>
                      <h3 className="text-lg font-black text-slate-900">レジ会計画面</h3>
                    </div>
                  </div>
                  <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-bold text-slate-700">
                    <Tablet className="h-3.5 w-3.5" />
                    Windowsタブレット / スマホ
                  </span>
                </div>
                <p className="mt-3 text-sm leading-relaxed text-slate-600">
                  JANバーコード読取・売れ筋ショートカット・2段階支払い＆お釣り金種内訳・オフライン耐性キューで確実に会計します。
                </p>
              </div>
              <div className="mt-5 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => onSelectMode('register', { autoStartHost: false })}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-3 text-sm font-bold text-white transition hover:bg-emerald-800"
                >
                  単独レジで起動
                  <ArrowRight className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onSelectMode('register', { autoStartHost: true })}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border-2 border-slate-900 bg-white px-4 py-3 text-sm font-bold text-slate-900 transition hover:bg-slate-100"
                >
                  <QrCode className="h-4 w-4" />
                  連携親機で起動
                </button>
              </div>
            </div>

            {/* 2. Live Sales Dashboard */}
            <button
              type="button"
              onClick={() => onSelectMode('dashboard')}
              className="group flex flex-col justify-between rounded-xl border-2 border-emerald-700/40 bg-white p-5 text-left shadow-xs transition hover:border-emerald-700 hover:shadow-sm"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-700 text-white">
                    <Activity className="h-5 w-5" />
                  </div>
                  <span className="rounded-md bg-emerald-50 px-2 py-1 text-[11px] font-bold text-emerald-900">
                    分析・活動報告書
                  </span>
                </div>
                <div className="mt-3 text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                  MODE 02 / LIVE MONITOR
                </div>
                <h3 className="text-lg font-black text-slate-900">販売状況ライブモニター</h3>
                <p className="mt-2 text-xs leading-relaxed text-slate-600">
                  目標達成率・時間帯推移・人気ランキング・売り切れ予測・粗利・生産国別実績・活動報告書出力まで一元確認。
                </p>
              </div>
              <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-sm font-bold text-emerald-700">
                <span>モニターを開く</span>
                <ArrowRight className="h-4 w-4 transition group-hover:translate-x-1" />
              </div>
            </button>

            {/* 3. Handheld Scanner */}
            <button
              type="button"
              onClick={() => onSelectMode('scanner')}
              className="group flex flex-col justify-between rounded-xl border border-slate-300 bg-white p-5 text-left shadow-xs transition hover:border-slate-900 hover:shadow-sm"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-sky-700 text-white">
                    <Smartphone className="h-5 w-5" />
                  </div>
                  <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-bold text-slate-700">
                    iPhone / Android
                  </span>
                </div>
                <div className="mt-3 text-[11px] font-bold uppercase tracking-wider text-sky-700">
                  MODE 03 / SCANNER
                </div>
                <h3 className="text-lg font-black text-slate-900">ハンドスキャナー</h3>
                <p className="mt-2 text-xs leading-relaxed text-slate-600">
                  数量指定・もう1個・直前取消・受領ACK自動再送に対応したスマホ専用バーコードスキャナー。
                </p>
              </div>
              <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-sm font-bold text-sky-700">
                <span>スキャナー起動</span>
                <ArrowRight className="h-4 w-4 transition group-hover:translate-x-1" />
              </div>
            </button>

            {/* 4. Customer Display */}
            <button
              type="button"
              onClick={() => onSelectMode('customer')}
              className="group flex flex-col justify-between rounded-xl border border-slate-300 bg-white p-5 text-left shadow-xs transition hover:border-slate-900 hover:shadow-sm"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-900 text-emerald-400">
                    <Monitor className="h-5 w-5" />
                  </div>
                  <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-bold text-slate-700">
                    <Laptop className="h-3.5 w-3.5" />
                    Chromebook
                  </span>
                </div>
                <div className="mt-3 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                  MODE 04 / CUSTOMER
                </div>
                <h3 className="text-lg font-black text-slate-900">お客さん向け表示画面</h3>
                <p className="mt-2 text-xs leading-relaxed text-slate-600">
                  全明細自動スクロール・大きなお釣り・フェアトレードストーリーと応援メッセージを表示。
                </p>
              </div>
              <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-sm font-bold text-slate-900">
                <span>表示画面を開く</span>
                <ArrowRight className="h-4 w-4 transition group-hover:translate-x-1" />
              </div>
            </button>

            {/* 5. Backoffice / Admin */}
            <button
              type="button"
              onClick={() => onSelectMode('admin')}
              className="group flex flex-col justify-between rounded-xl border border-slate-300 bg-white p-5 text-left shadow-xs transition hover:border-slate-900 hover:shadow-sm"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-700 text-white">
                    <Package className="h-5 w-5" />
                  </div>
                  <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-bold text-slate-700">
                    <BarChart3 className="h-3.5 w-3.5" />
                    {store.isAdminAuthorized ? '管理者権限あり' : '管理者パスワード保護'}
                  </span>
                </div>
                <div className="mt-3 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                  MODE 05 / ADMIN
                </div>
                <h3 className="text-lg font-black text-slate-900">管理・レジ締め・シート連携</h3>
                <p className="mt-2 text-xs leading-relaxed text-slate-600">
                  商品マスタ・CSVプレビュー取込・営業日別レジ締め・監査ログ・スプレッドシート連携＆雛形DL。
                </p>
              </div>
              <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-sm font-bold text-slate-800">
                <span>管理画面を開く</span>
                <ArrowRight className="h-4 w-4 transition group-hover:translate-x-1" />
              </div>
            </button>
          </div>
        </section>

        {/* System Configuration Reference Table */}
        <section className="overflow-hidden rounded-xl border border-slate-300 bg-white">
          <div className="flex items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3">
            <Globe2 className="h-4 w-4 text-emerald-700" />
            <h3 className="text-xs font-black tracking-wide text-slate-700">
              推奨構成（Windowsタブレット + スマホ + Chromebook）
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50/60 text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 font-bold">機材</th>
                  <th className="px-4 py-2.5 font-bold">推奨ロール</th>
                  <th className="px-4 py-2.5 font-bold">主な役割</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-slate-700">
                <tr>
                  <td className="px-4 py-2.5 font-black text-slate-900">Windowsタブレット</td>
                  <td className="px-4 py-2.5">メインレジ・親機（管理者）</td>
                  <td className="px-4 py-2.5">会計確定・現金管理・端末承認・スプレッドシート自動同期</td>
                </tr>
                <tr>
                  <td className="px-4 py-2.5 font-black text-slate-900">スマートフォン</td>
                  <td className="px-4 py-2.5">ハンドスキャナー</td>
                  <td className="px-4 py-2.5">JANバーコード読取・数量指定・直前取消</td>
                </tr>
                <tr>
                  <td className="px-4 py-2.5 font-black text-slate-900">Chromebook</td>
                  <td className="px-4 py-2.5">お客さん画面 / ライブモニター</td>
                  <td className="px-4 py-2.5">お会計＆生産者ストーリー表示、または販売状況のリアルタイム監視</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </main>
    </div>
  );
}
