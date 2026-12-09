import {
  Activity,
  ArrowRight,
  BarChart3,
  Cloud,
  CloudOff,
  Globe2,
  Laptop,
  Lock,
  Monitor,
  Package,
  QrCode,
  ScanBarcode,
  ShoppingCart,
  Smartphone,
  Tablet,
} from 'lucide-react';
import type { AppMode } from '../types';
import type { PosStore } from '../hooks/usePosStore';

interface HomeViewProps {
  store: PosStore;
  onSelectMode: (mode: AppMode, opts?: { autoStartHost?: boolean }) => void;
  onLockSession?: () => void;
}

export function HomeView({ store, onSelectMode, onLockSession }: HomeViewProps) {
  const completedSales = store.sales.filter((s) => s.status === 'completed');
  const totalRevenue = completedSales.reduce((sum, s) => sum + s.totalAmount, 0);
  const outOfStockCount = store.products.filter((p) => p.stock <= 0).length;
  const lowStockCount = store.products.filter(
    (p) => p.stock > 0 && p.stock <= store.settings.lowStockThreshold
  ).length;
  const sheetLinked = Boolean(
    store.settings.spreadsheet.enabled && store.settings.spreadsheet.webAppUrl.trim()
  );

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
                  POS SYSTEM
                </span>
              </div>
              <p className="text-xs text-slate-400">{store.settings.subtitle}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
            <span
              className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 ${
                sheetLinked
                  ? 'border-emerald-600/40 bg-emerald-950/60 text-emerald-300'
                  : 'border-slate-700 bg-slate-800 text-slate-300'
              }`}
            >
              {sheetLinked ? <Cloud className="h-3.5 w-3.5" /> : <CloudOff className="h-3.5 w-3.5" />}
              {sheetLinked ? 'シート自動同期ON' : 'シート未連携'}
            </span>
            <span className="rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-slate-200">
              4桁コード:{' '}
              <span className="font-mono text-emerald-400">{store.roomCode}</span>
            </span>
            {onLockSession && (
              <button
                type="button"
                onClick={onLockSession}
                className="inline-flex items-center gap-1 rounded-md border border-slate-600 bg-slate-800 px-3 py-1.5 text-slate-100 hover:bg-slate-700"
                title="ロックしてコード・パスワード画面に戻る"
              >
                <Lock className="h-3.5 w-3.5 text-amber-400" />
                ロック / 切替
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

        {/* Terminal Role Selection */}
        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-black tracking-wide text-slate-700">
              端末モード選択（この端末の役割を選んでください）
            </h2>
            <span className="text-xs font-semibold text-slate-500">
              インストール不要・ブラウザ完結
            </span>
          </div>

          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {/* 1. POS Register (Wide card on lg) */}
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
                  JANバーコード読取・商品番号検索・種類別タッチ入力・現金お釣り計算・在庫減算・スプレッドシート自動同期を行います。
                  <strong>「1台完結」</strong>と<strong>「3台連携の親機」</strong>をワンタップで切替可能です。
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
                    リアルタイム監視
                  </span>
                </div>
                <div className="mt-3 text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                  MODE 02 / LIVE MONITOR
                </div>
                <h3 className="text-lg font-black text-slate-900">販売状況ライブモニター</h3>
                <p className="mt-2 text-xs leading-relaxed text-slate-600">
                  総売上・時間帯グラフ・グループ別（板チョコ／フィリング／ミニチョコセット等）＆種類別の販売数・残在庫・売切状況をリアルタイムで一覧します。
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
                  スマホをバーコード読取専用機にします。親機レジのQRを読んでJANコードを高速送信。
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
                  大きな合計・お釣り・商品写真・生産国・認証ラベル・フェアトレードストーリーと応援メッセージを表示。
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
                    登録・シート連携
                  </span>
                </div>
                <div className="mt-3 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                  MODE 05 / ADMIN
                </div>
                <h3 className="text-lg font-black text-slate-900">管理・スプレッドシート連携</h3>
                <p className="mt-2 text-xs leading-relaxed text-slate-600">
                  種類別の商品登録、在庫調整、レジ締め金種表、Googleスプレッドシート自動同期設定、CSV出力。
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
              運用パターンの比較（テストして当日の構成を選べます）
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50/60 text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 font-bold">構成パターン</th>
                  <th className="px-4 py-2.5 font-bold">Windowsタブレット</th>
                  <th className="px-4 py-2.5 font-bold">スマートフォン</th>
                  <th className="px-4 py-2.5 font-bold">Chromebook</th>
                  <th className="px-4 py-2.5 font-bold">スプレッドシート連携</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-slate-700">
                <tr>
                  <td className="px-4 py-3 font-black text-slate-900">A. 3台連携（本格レジ）</td>
                  <td className="px-4 py-3">連携親機レジ（会計・同期）</td>
                  <td className="px-4 py-3">ハンドスキャナー専用</td>
                  <td className="px-4 py-3">お客さん画面 / ライブモニター</td>
                  <td className="px-4 py-3">会計ごとに5シート自動更新</td>
                </tr>
                <tr>
                  <td className="px-4 py-3 font-black text-slate-900">B. 1台完結（複数レーン）</td>
                  <td className="px-4 py-3">単独レジ（1レーン目）</td>
                  <td className="px-4 py-3">単独レジ（2レーン目）</td>
                  <td className="px-4 py-3">販売状況ライブモニター</td>
                  <td className="px-4 py-3">各端末からシートへ合算同期</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </main>
    </div>
  );
}
