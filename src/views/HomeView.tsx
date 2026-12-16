import {
  Activity,
  ArrowRight,
  ClipboardCheck,
  ExternalLink,
  FileSpreadsheet,
  Lock,
  Monitor,
  Package,
  QrCode,
  ScanBarcode,
  ShieldCheck,
  ShoppingCart,
  Smartphone,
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
  const totalStockUnits = store.products.reduce((sum, p) => sum + Math.max(0, p.stock), 0);
  const outOfStockCount = store.products.filter((p) => p.stock <= 0).length;
  const lowStockCount = store.products.filter(
    (p) => p.stock > 0 && p.stock <= store.settings.lowStockThreshold
  ).length;
  const pendingTotal = Math.max(store.pendingOutboxCount, store.unsyncedSalesCount);

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900">
      {/* System Top Bar */}
      <header className="border-b border-slate-800 bg-slate-900 text-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-3 py-3 sm:px-6 lg:flex-nowrap">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-emerald-600 text-white">
              <ScanBarcode className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="truncate text-lg font-black tracking-tight sm:text-xl">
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
              <p className="truncate text-xs text-slate-300">
                担当: {store.settings.currentOperator}<span className="hidden xl:inline"> ／ {store.settings.subtitle}</span>
              </p>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2 text-xs font-bold">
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
                <span className="sm:hidden">シート</span><span className="hidden sm:inline">{store.settings.spreadsheet.spreadsheetTitle || PROJECT_CONFIG.spreadsheetTitle}</span>
                <ExternalLink className="h-3 w-3 text-emerald-400" />
              </a>
            )}
            {hostSync.enabled && (
              <span className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-950/70 px-2.5 py-1.5 text-sky-200">
                <Wifi className="h-3.5 w-3.5 text-sky-400" />
                親機・{hostSync.devices.length}台接続
              </span>
            )}
            <span className="rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-slate-200">
              コード {' '}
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

      <main className="mx-auto max-w-6xl space-y-5 px-4 py-4 sm:px-6">
        <section aria-labelledby="role-heading">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 id="role-heading" className="text-xl font-black">この端末の使い方</h2>
            <button type="button" onClick={() => onSelectMode('preopen')}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-emerald-700 bg-white px-3 text-sm font-bold text-emerald-800 hover:bg-emerald-50">
              <ClipboardCheck className="size-5" /> 開店前チェック
            </button>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="flex flex-col justify-center rounded-2xl bg-slate-900 p-5 text-white sm:p-6">
              <h3 className="flex items-center gap-3 text-xl font-black">
                <ShoppingCart className="size-6 text-emerald-300" /> レジで会計
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-300">
                {hostSync.enabled ? '親機は稼働中です。接続を維持してレジに戻れます。' : 'スマホで商品を読み取る場合や、お客様用画面を使う場合は、先に親機を起動します。'}
              </p>
              <div className="mt-5 grid gap-2">
                <button type="button" onClick={() => onSelectMode('register', { autoStartHost: true })}
                  className="flex min-h-13 items-center justify-center gap-2 rounded-xl bg-emerald-300 px-3 font-black text-emerald-950 hover:bg-emerald-200">
                  <QrCode className="size-5" />{hostSync.enabled ? '親機レジを開く' : '親機としてレジを開く'}
                  <ArrowRight className="size-5" />
                </button>
                {!hostSync.enabled && (
                  <button type="button" onClick={() => onSelectMode('register', { autoStartHost: false })}
                    className="min-h-11 rounded-xl border border-slate-500 text-sm font-bold hover:bg-slate-800">
                    この端末だけで会計する
                  </button>
                )}
              </div>
            </div>
            <div className="grid gap-3">
              {([
                ['scanner', Smartphone, 'スマホでスキャン', 'バーコードを読み取り、親機に送信', 'bg-sky-100 text-sky-800'],
                ['customer', Monitor, 'お客様用画面', 'Chromebook・iPadで明細やレシートQRを表示', 'bg-violet-100 text-violet-800'],
              ] as const).map(([mode, Icon, title, hint, color]) => (
                <button key={mode} type="button" onClick={() => onSelectMode(mode)}
                  className="flex items-center gap-3 rounded-2xl border border-slate-300 bg-white p-4 text-left shadow-xs hover:border-emerald-700 sm:p-5">
                  <span className={`grid size-12 shrink-0 place-items-center rounded-xl ${color}`}><Icon /></span>
                  <span className="flex-1"><span className="block text-lg font-black">{title}</span>
                    <span className="mt-1 block text-sm text-slate-600">{hint}</span></span>
                  <ArrowRight className="size-5 shrink-0 text-slate-500" />
                </button>
              ))}
            </div>
          </div>
        </section>
        <section>
          <h2 className="mb-3 text-base font-black">売上と管理</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {([
              ['dashboard', Activity, '販売状況', '売れ筋・目標達成率・活動報告書'],
              ['admin', Package, '管理画面', '商品・在庫・レジ締め・シート連携'],
            ] as const).map(([mode, Icon, title, hint]) => (
              <button key={mode} type="button" onClick={() => onSelectMode(mode)}
                className="flex items-center gap-3 rounded-xl border border-slate-300 bg-white p-4 text-left hover:border-emerald-700">
                <Icon className="shrink-0 text-emerald-700" />
                <span className="flex-1"><span className="block font-black">{title}</span>
                  <span className="text-sm text-slate-600">{hint}</span></span>
                <ArrowRight className="size-5 text-slate-500" />
              </button>
            ))}
          </div>
        </section>
        {/* Live Operational Summary Strip */}
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-slate-300 bg-white px-4 py-3">
            <div className="text-xs font-bold text-slate-500">累計売上</div>
            <div className="tabular-nums mt-1 text-xl font-black sm:text-2xl text-slate-900">
              ¥{totalRevenue.toLocaleString()}
            </div>
          </div>
          <div className="rounded-xl border border-slate-300 bg-white px-4 py-3">
            <div className="text-xs font-bold text-slate-500">会計件数</div>
            <div className="tabular-nums mt-1 text-xl font-black sm:text-2xl text-slate-900">
              {completedSales.length}
              <span className="ml-1 text-sm font-bold text-slate-500">件</span>
            </div>
          </div>
          <div className="rounded-xl border border-slate-300 bg-white px-4 py-3">
            <div className="text-xs font-bold text-slate-500">登録商品</div>
            <div className="tabular-nums mt-1 text-xl font-black sm:text-2xl text-slate-900">
              {store.products.length}
              <span className="ml-1 text-sm font-bold text-slate-500">種類</span>
            </div>
          </div>
          <div className="rounded-xl border border-slate-300 bg-white px-4 py-3">
            <div className="text-xs font-bold text-slate-500">残り総在庫</div>
            <div className="mt-1 flex flex-wrap items-baseline justify-between gap-1.5">
              <div className="tabular-nums text-xl font-black text-slate-900 sm:text-2xl">
                {totalStockUnits.toLocaleString()}
                <span className="ml-1 text-sm font-bold text-slate-500">個</span>
              </div>
              <div className="flex items-center gap-1">
                {outOfStockCount > 0 ? (
                  <span className="rounded bg-red-100 px-1.5 py-0.5 text-[11px] font-black text-red-700">
                    売切 {outOfStockCount}
                  </span>
                ) : (
                  <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-bold text-emerald-800">
                    売切なし
                  </span>
                )}
                {lowStockCount > 0 && (
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-bold text-slate-600">
                    残少 {lowStockCount}
                  </span>
                )}
              </div>
            </div>
          </div>
        </section>

      </main>
    </div>
  );
}
