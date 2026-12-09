import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Cloud,
  CloudOff,
  FileSpreadsheet,
  Home,
  Package,
  RefreshCw,
  ShoppingCart,
} from 'lucide-react';
import type { Product, SaleRecord } from '../types';
import type { PosStore } from '../hooks/usePosStore';
import { fetchDashboardFromSpreadsheet } from '../utils/sheets';
import { formatDateTimeJa } from '../utils/csv';

interface DashboardViewProps {
  store: PosStore;
  defaultSourceMode?: 'local' | 'sheet';
  onGoHome: () => void;
  onGoRegister: () => void;
  onGoAdminSheetSetup: () => void;
}

interface GroupBucket {
  key: string;
  company: string;
  group: string;
  initialStock: number;
  remainingStock: number;
  soldQty: number;
  revenue: number;
  items: Array<{
    product: Product;
    soldQty: number;
    revenue: number;
  }>;
}

export function DashboardView({
  store,
  defaultSourceMode = 'local',
  onGoHome,
  onGoRegister,
  onGoAdminSheetSetup,
}: DashboardViewProps) {
  const hasSheetUrl = Boolean(store.settings.spreadsheet.webAppUrl.trim());
  const [sourceMode, setSourceMode] = useState<'local' | 'sheet'>(() =>
    defaultSourceMode === 'sheet' && hasSheetUrl ? 'sheet' : 'local'
  );
  const [autoRefresh, setAutoRefresh] = useState<boolean>(true);
  const [remoteLoading, setRemoteLoading] = useState<boolean>(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [remoteUpdatedAt, setRemoteUpdatedAt] = useState<number | null>(null);
  const [remoteSheetName, setRemoteSheetName] = useState<string | null>(null);
  const [remoteProducts, setRemoteProducts] = useState<Product[]>([]);
  const [remoteSales, setRemoteSales] = useState<SaleRecord[]>([]);

  const [selectedDate, setSelectedDate] = useState<string>('ALL');
  const [companyFilter, setCompanyFilter] = useState<string>('ALL');
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [allExpanded, setAllExpanded] = useState<boolean>(true);

  const fetchRemote = useCallback(async () => {
    const url = store.settings.spreadsheet.webAppUrl.trim();
    if (!url) return;
    setRemoteLoading(true);
    setRemoteError(null);
    const res = await fetchDashboardFromSpreadsheet(url);
    if (res.ok) {
      setRemoteProducts(res.products);
      setRemoteSales(res.sales);
      setRemoteSheetName(res.spreadsheetName ?? null);
      setRemoteUpdatedAt(Date.now());
    } else {
      setRemoteError(res.error ?? 'スプレッドシートからの取得に失敗しました');
    }
    setRemoteLoading(false);
  }, [store.settings.spreadsheet.webAppUrl]);

  useEffect(() => {
    if (sourceMode !== 'sheet' || !hasSheetUrl) return;
    fetchRemote();
    if (!autoRefresh) return;
    const timer = window.setInterval(() => {
      fetchRemote();
    }, 10000);
    return () => clearInterval(timer);
  }, [sourceMode, hasSheetUrl, autoRefresh, fetchRemote]);

  const activeProducts = sourceMode === 'sheet' ? remoteProducts : store.products;
  const activeSales = sourceMode === 'sheet' ? remoteSales : store.sales;

  const availableDates = useMemo(() => {
    const set = new Set<string>();
    activeSales.forEach((s) => {
      if (s.businessDate) set.add(s.businessDate);
    });
    return Array.from(set).sort().reverse();
  }, [activeSales]);

  const availableCompanies = useMemo(() => {
    const set = new Set<string>();
    activeProducts.forEach((p) => set.add(p.company || 'その他'));
    return Array.from(set);
  }, [activeProducts]);

  const filteredSales = useMemo(() => {
    return activeSales.filter((s) => {
      if (selectedDate !== 'ALL' && s.businessDate !== selectedDate) return false;
      return true;
    });
  }, [activeSales, selectedDate]);

  const analytics = useMemo(() => {
    const completed = filteredSales.filter((s) => s.status === 'completed');

    // Per-product sales maps (keyed by id, jan, productCode, or name fallback)
    const soldByProductId = new Map<string, number>();
    const revByProductId = new Map<string, number>();
    const revByCompany = new Map<string, { revenue: number; qty: number }>();
    const byHour = new Map<number, { revenue: number; count: number; items: number }>();

    let totalRevenue = 0;
    let totalItemsSold = 0;

    for (const sale of completed) {
      const hour = new Date(sale.timestamp).getHours();
      const hRec = byHour.get(hour) ?? { revenue: 0, count: 0, items: 0 };
      let saleMatchesCompany = false;
      let saleAmountForFilter = 0;

      for (const item of sale.items) {
        const comp = item.company || 'その他';
        if (companyFilter !== 'ALL' && comp !== companyFilter) continue;
        saleMatchesCompany = true;
        saleAmountForFilter += item.subtotal;
        totalItemsSold += item.quantity;

        // Match product robustly (supports both local IDs and sheet-pulled rows)
        const matchedProd = activeProducts.find(
          (p) =>
            p.id === item.productId ||
            (item.jan && p.jan === item.jan) ||
            (item.productCode && p.productCode === item.productCode) ||
            p.name === item.name
        );
        const key = matchedProd ? matchedProd.id : item.productId;
        soldByProductId.set(key, (soldByProductId.get(key) ?? 0) + item.quantity);
        revByProductId.set(key, (revByProductId.get(key) ?? 0) + item.subtotal);

        const cRec = revByCompany.get(comp) ?? { revenue: 0, qty: 0 };
        cRec.revenue += item.subtotal;
        cRec.qty += item.quantity;
        revByCompany.set(comp, cRec);

        hRec.items += item.quantity;
      }

      if (saleMatchesCompany) {
        totalRevenue += saleAmountForFilter;
        hRec.revenue += saleAmountForFilter;
        hRec.count += 1;
        byHour.set(hour, hRec);
      }
    }

    const scopedProducts = activeProducts.filter(
      (p) => companyFilter === 'ALL' || (p.company || 'その他') === companyFilter
    );

    const groupMap = new Map<string, GroupBucket>();
    let totalInitialStock = 0;
    let totalRemainingStock = 0;
    let soldOutCount = 0;
    let lowStockCount = 0;

    for (const p of scopedProducts) {
      const company = p.company || 'その他';
      const group = p.group || 'その他';
      const key = `${company}||${group}`;
      const soldQty = soldByProductId.get(p.id) ?? 0;
      const revenue = revByProductId.get(p.id) ?? 0;

      totalInitialStock += p.initialStock;
      totalRemainingStock += p.stock;
      if (p.stock <= 0) soldOutCount++;
      else if (p.stock <= store.settings.lowStockThreshold) lowStockCount++;

      let bucket = groupMap.get(key);
      if (!bucket) {
        bucket = {
          key,
          company,
          group,
          initialStock: 0,
          remainingStock: 0,
          soldQty: 0,
          revenue: 0,
          items: [],
        };
        groupMap.set(key, bucket);
      }
      bucket.initialStock += p.initialStock;
      bucket.remainingStock += p.stock;
      bucket.soldQty += soldQty;
      bucket.revenue += revenue;
      bucket.items.push({ product: p, soldQty, revenue });
    }

    const groups = Array.from(groupMap.values()).sort(
      (a, b) => b.revenue - a.revenue || b.soldQty - a.soldQty || a.group.localeCompare(b.group, 'ja')
    );

    const hourlyEntries = Array.from(byHour.entries())
      .map(([hour, v]) => ({ hour, ...v }))
      .sort((a, b) => a.hour - b.hour);
    const maxHourRevenue = Math.max(1, ...hourlyEntries.map((h) => h.revenue));

    const companyEntries = Array.from(revByCompany.entries())
      .map(([company, v]) => ({ company, ...v }))
      .sort((a, b) => b.revenue - a.revenue);

    const alertProducts = scopedProducts
      .filter((p) => p.stock <= store.settings.lowStockThreshold)
      .sort((a, b) => a.stock - b.stock);

    const sellThroughPct =
      totalInitialStock > 0
        ? Math.min(100, Math.round(((totalInitialStock - totalRemainingStock) / totalInitialStock) * 100))
        : 0;

    return {
      totalRevenue,
      completedCount: completed.length,
      totalItemsSold,
      avgBasket: completed.length > 0 ? Math.round(totalRevenue / completed.length) : 0,
      totalInitialStock,
      totalRemainingStock,
      sellThroughPct,
      soldOutCount,
      lowStockCount,
      groups,
      hourlyEntries,
      maxHourRevenue,
      companyEntries,
      alertProducts,
      recentSales: filteredSales.slice(0, 12),
    };
  }, [filteredSales, activeProducts, companyFilter, store.settings.lowStockThreshold]);

  const isGroupOpen = (key: string) => {
    if (key in expandedGroups) return expandedGroups[key];
    return allExpanded;
  };

  const toggleGroup = (key: string) => {
    setExpandedGroups((prev) => ({ ...prev, [key]: !isGroupOpen(key) }));
  };

  const toggleAllGroups = () => {
    const next = !allExpanded;
    setAllExpanded(next);
    setExpandedGroups({});
  };

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-800 bg-slate-900 text-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-2.5">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onGoHome}
              className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-bold text-slate-200 hover:bg-slate-700"
            >
              <Home className="h-4 w-4" />
              メニュー
            </button>
            <div className="h-5 w-px bg-slate-700" />
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-emerald-400" />
              <h1 className="text-sm font-black tracking-tight sm:text-base">
                販売状況ライブモニター
              </h1>
              <span className="inline-flex items-center gap-1 rounded bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                LIVE
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Data Source Switcher */}
            <div className="inline-flex rounded-lg bg-slate-800 p-0.5 text-xs font-bold">
              <button
                type="button"
                onClick={() => setSourceMode('local')}
                className={`rounded-md px-2.5 py-1 transition ${
                  sourceMode === 'local'
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                この端末の即時データ
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!hasSheetUrl) {
                    onGoAdminSheetSetup();
                    return;
                  }
                  setSourceMode('sheet');
                }}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition ${
                  sourceMode === 'sheet'
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                スプレッドシート共有
              </button>
            </div>

            <button
              type="button"
              onClick={onGoRegister}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-500"
            >
              <ShoppingCart className="h-3.5 w-3.5" />
              レジへ
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-4 p-4 sm:p-5">
        {/* Sync Status & Filters Strip */}
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-300 bg-white px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            {sourceMode === 'local' ? (
              <>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-bold ${
                    store.sheetSyncState === 'synced'
                      ? 'bg-emerald-100 text-emerald-900'
                      : store.sheetSyncState === 'syncing'
                      ? 'bg-sky-100 text-sky-900'
                      : store.sheetSyncState === 'error'
                      ? 'bg-red-100 text-red-800'
                      : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {store.settings.spreadsheet.enabled && hasSheetUrl ? (
                    <Cloud className="h-3.5 w-3.5" />
                  ) : (
                    <CloudOff className="h-3.5 w-3.5" />
                  )}
                  {store.sheetSyncState === 'syncing'
                    ? 'スプレッドシートへ同期中...'
                    : store.sheetSyncState === 'synced'
                    ? `スプレッドシート自動同期済${
                        store.settings.spreadsheet.lastSyncedAt
                          ? ` (${new Date(
                              store.settings.spreadsheet.lastSyncedAt
                            ).toLocaleTimeString('ja-JP')})`
                          : ''
                      }`
                    : store.sheetSyncState === 'error'
                    ? '同期エラー（再送可能）'
                    : hasSheetUrl
                    ? 'スプレッドシート設定済'
                    : 'スプレッドシート未連携'}
                </span>

                {store.unsyncedSalesCount > 0 && hasSheetUrl && (
                  <button
                    type="button"
                    onClick={() => store.syncAllToSheet()}
                    className="inline-flex items-center gap-1 rounded-md bg-amber-600 px-2.5 py-1 text-xs font-bold text-white hover:bg-amber-700"
                  >
                    <RefreshCw className="h-3 w-3" />
                    未送信 {store.unsyncedSalesCount}件を今すぐ同期
                  </button>
                )}

                {!hasSheetUrl && (
                  <button
                    type="button"
                    onClick={onGoAdminSheetSetup}
                    className="text-xs font-bold text-emerald-700 underline"
                  >
                    スプレッドシート連携を設定する
                  </button>
                )}
              </>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-md bg-sky-100 px-2.5 py-1 text-xs font-bold text-sky-950">
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  {remoteSheetName || 'Googleスプレッドシート'} から読込中
                  {remoteUpdatedAt &&
                    `（更新 ${new Date(remoteUpdatedAt).toLocaleTimeString('ja-JP')}）`}
                </span>
                <button
                  type="button"
                  onClick={fetchRemote}
                  disabled={remoteLoading}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${remoteLoading ? 'animate-spin' : ''}`} />
                  今すぐ更新
                </button>
                <label className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600">
                  <input
                    type="checkbox"
                    checked={autoRefresh}
                    onChange={(e) => setAutoRefresh(e.target.checked)}
                    className="h-3.5 w-3.5 accent-emerald-700"
                  />
                  10秒自動更新
                </label>
              </div>
            )}
          </div>

          {/* Date & Company Filters */}
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-bold text-slate-800"
            >
              <option value="ALL">開催日：全日程</option>
              {availableDates.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>

            <select
              value={companyFilter}
              onChange={(e) => setCompanyFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-bold text-slate-800"
            >
              <option value="ALL">仕入れ先：すべて</option>
              {availableCompanies.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
        </section>

        {remoteError && sourceMode === 'sheet' && (
          <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-xs font-bold text-red-800">
            {remoteError}
          </div>
        )}

        {/* 4 Main KPI Cards */}
        <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-xl bg-slate-900 p-4 text-white">
            <div className="text-xs font-bold text-slate-400">売上合計（税込）</div>
            <div className="tabular-nums mt-1 text-3xl font-black text-emerald-400">
              ¥{analytics.totalRevenue.toLocaleString()}
            </div>
            <div className="mt-1 text-[11px] text-slate-400">
              {selectedDate === 'ALL' ? '全日程合計' : `${selectedDate} の売上`}
            </div>
          </div>

          <div className="rounded-xl border border-slate-300 bg-white p-4">
            <div className="text-xs font-bold text-slate-500">完了会計件数 / 客単価</div>
            <div className="tabular-nums mt-1 text-3xl font-black text-slate-900">
              {analytics.completedCount}
              <span className="ml-1 text-sm font-bold text-slate-500">件</span>
            </div>
            <div className="tabular-nums mt-1 text-xs font-bold text-slate-600">
              平均客単価 ¥{analytics.avgBasket.toLocaleString()}
            </div>
          </div>

          <div className="rounded-xl border border-slate-300 bg-white p-4">
            <div className="text-xs font-bold text-slate-500">販売点数 / 消化率</div>
            <div className="tabular-nums mt-1 flex items-baseline gap-2">
              <span className="text-3xl font-black text-slate-900">
                {analytics.totalItemsSold}
                <span className="ml-1 text-sm font-bold text-slate-500">点</span>
              </span>
              <span className="text-sm font-black text-emerald-700">
                {analytics.sellThroughPct}%
              </span>
            </div>
            <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-200">
              <div
                className="h-full bg-emerald-600 transition-all"
                style={{ width: `${analytics.sellThroughPct}%` }}
              />
            </div>
          </div>

          <div className="rounded-xl border border-slate-300 bg-white p-4">
            <div className="text-xs font-bold text-slate-500">在庫状況（残{analytics.totalRemainingStock}個）</div>
            <div className="mt-2 flex flex-wrap gap-2">
              <span className="rounded-md bg-red-100 px-2.5 py-1 text-xs font-black text-red-700">
                売切 {analytics.soldOutCount}品
              </span>
              <span className="rounded-md bg-amber-100 px-2.5 py-1 text-xs font-black text-amber-900">
                残少 {analytics.lowStockCount}品
              </span>
            </div>
            <div className="mt-1.5 text-[11px] text-slate-500">
              初期在庫 {analytics.totalInitialStock}個 → 残 {analytics.totalRemainingStock}個
            </div>
          </div>
        </section>

        {/* Charts Row: Hourly Sales + Company Share */}
        <section className="grid gap-4 lg:grid-cols-12">
          {/* Hourly Sales Bar Chart */}
          <div className="rounded-xl border border-slate-300 bg-white p-4 lg:col-span-7">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
              <h2 className="flex items-center gap-1.5 text-sm font-black text-slate-900">
                <Clock className="h-4 w-4 text-emerald-700" />
                時間帯別の売上推移
              </h2>
              <span className="text-[11px] font-bold text-slate-500">完了取引ベース</span>
            </div>

            {analytics.hourlyEntries.length === 0 ? (
              <div className="flex h-40 items-center justify-center text-xs text-slate-400">
                会計が確定すると時間帯ごとの売上グラフが表示されます
              </div>
            ) : (
              <div className="mt-4 space-y-2.5">
                {analytics.hourlyEntries.map((h) => {
                  const pct = Math.max(4, Math.round((h.revenue / analytics.maxHourRevenue) * 100));
                  return (
                    <div key={h.hour} className="grid grid-cols-12 items-center gap-2 text-xs">
                      <div className="col-span-2 font-mono font-bold text-slate-700">
                        {String(h.hour).padStart(2, '0')}:00台
                      </div>
                      <div className="col-span-6">
                        <div className="h-6 w-full overflow-hidden rounded-md bg-slate-100">
                          <div
                            className="flex h-full items-center rounded-md bg-emerald-600 px-2 text-[10px] font-bold text-white transition-all"
                            style={{ width: `${pct}%` }}
                          >
                            {pct >= 28 ? `${h.count}件` : ''}
                          </div>
                        </div>
                      </div>
                      <div className="tabular-nums col-span-4 text-right font-black text-slate-900">
                        ¥{h.revenue.toLocaleString()}
                        <span className="ml-1 text-[11px] font-medium text-slate-500">
                          ({h.items}点)
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Company Breakdown */}
          <div className="rounded-xl border border-slate-300 bg-white p-4 lg:col-span-5">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
              <h2 className="flex items-center gap-1.5 text-sm font-black text-slate-900">
                <BarChart3 className="h-4 w-4 text-slate-700" />
                会社（仕入れ先）別の売上構成
              </h2>
            </div>

            {analytics.companyEntries.length === 0 ? (
              <div className="flex h-40 items-center justify-center text-xs text-slate-400">
                まだ売上データがありません
              </div>
            ) : (
              <div className="mt-4 space-y-3">
                {analytics.companyEntries.map((c, idx) => {
                  const share =
                    analytics.totalRevenue > 0
                      ? Math.round((c.revenue / analytics.totalRevenue) * 100)
                      : 0;
                  return (
                    <div key={c.company} className="space-y-1">
                      <div className="flex items-baseline justify-between text-xs">
                        <span className="font-black text-slate-900">{c.company}</span>
                        <span className="tabular-nums font-bold text-slate-700">
                          ¥{c.revenue.toLocaleString()}（{c.qty}点 / {share}%）
                        </span>
                      </div>
                      <div className="h-3 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className={`h-full rounded-full ${
                            idx % 2 === 0 ? 'bg-slate-900' : 'bg-emerald-600'
                          }`}
                          style={{ width: `${Math.max(2, share)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Hierarchical Group & Variant Sales/Stock Breakdown */}
        <section className="overflow-hidden rounded-xl border border-slate-300 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3">
            <div>
              <h2 className="flex items-center gap-1.5 text-sm font-black text-slate-900">
                <Package className="h-4 w-4 text-emerald-700" />
                商品グループ別・種類（フレーバー・柄）別 販売＆在庫状況
              </h2>
              <p className="text-[11px] text-slate-500">
                板チョコ・フィリング・ミニチョコセット等の親グループ合計と、中の種類ごとの売れ行き・残在庫を一覧できます
              </p>
            </div>
            <button
              type="button"
              onClick={toggleAllGroups}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
            >
              {allExpanded ? 'すべて折りたたむ' : '種類別をすべて展開'}
            </button>
          </div>

          <div className="divide-y divide-slate-200">
            {analytics.groups.map((g) => {
              const open = isGroupOpen(g.key);
              const rate =
                g.initialStock > 0 ? Math.round((g.soldQty / g.initialStock) * 100) : 0;
              return (
                <div key={g.key}>
                  {/* Group Summary Row */}
                  <button
                    type="button"
                    onClick={() => toggleGroup(g.key)}
                    className="flex w-full flex-wrap items-center justify-between gap-3 bg-slate-50/70 px-4 py-3 text-left hover:bg-slate-100/80"
                  >
                    <div className="flex items-center gap-2">
                      {open ? (
                        <ChevronDown className="h-4 w-4 text-slate-500" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-slate-500" />
                      )}
                      <span className="rounded bg-slate-900 px-2 py-0.5 text-[10px] font-bold text-white">
                        {g.company}
                      </span>
                      <span className="text-sm font-black text-slate-900">{g.group}</span>
                      <span className="text-xs font-semibold text-slate-500">
                        （{g.items.length}種類）
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-4 text-xs">
                      <span className="tabular-nums font-bold text-emerald-700">
                        販売 {g.soldQty}点
                      </span>
                      <span className="tabular-nums font-bold text-slate-700">
                        残在庫 {g.remainingStock} / {g.initialStock}
                      </span>
                      <span className="tabular-nums rounded bg-slate-200 px-2 py-0.5 font-bold text-slate-800">
                        消化 {rate}%
                      </span>
                      <span className="tabular-nums min-w-[90px] text-right text-sm font-black text-slate-900">
                        ¥{g.revenue.toLocaleString()}
                      </span>
                    </div>
                  </button>

                  {/* Variant Detail Rows */}
                  {open && (
                    <div className="overflow-x-auto bg-white">
                      <table className="w-full text-left text-xs">
                        <thead className="border-y border-slate-200 bg-white text-[11px] text-slate-500">
                          <tr>
                            <th className="py-2 pl-10 pr-3 font-bold">種類 / 商品名</th>
                            <th className="px-3 py-2 font-bold">コード</th>
                            <th className="px-3 py-2 text-right font-bold">単価</th>
                            <th className="px-3 py-2 text-right font-bold">販売数</th>
                            <th className="px-3 py-2 text-right font-bold">残在庫</th>
                            <th className="px-3 py-2 font-bold">残量ゲージ</th>
                            <th className="px-4 py-2 text-right font-bold">売上金額</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {g.items.map(({ product, soldQty, revenue }) => {
                            const remPct =
                              product.initialStock > 0
                                ? Math.min(100, Math.round((product.stock / product.initialStock) * 100))
                                : 0;
                            return (
                              <tr key={product.id} className="hover:bg-slate-50">
                                <td className="py-2.5 pl-10 pr-3">
                                  <div className="flex items-center gap-2">
                                    <span className="font-bold text-slate-900">
                                      {product.variant || product.name}
                                    </span>
                                    {product.variant && product.variant !== product.name && (
                                      <span className="text-[11px] text-slate-500">
                                        {product.name}
                                      </span>
                                    )}
                                    {product.stock <= 0 ? (
                                      <span className="rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-black text-white">
                                        売切
                                      </span>
                                    ) : product.stock <= store.settings.lowStockThreshold ? (
                                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                                        残少
                                      </span>
                                    ) : null}
                                  </div>
                                </td>
                                <td className="px-3 py-2.5 font-mono text-[11px] text-slate-500">
                                  {product.productCode ? `#${product.productCode}` : ''}
                                  {product.productCode && product.jan ? ' / ' : ''}
                                  {product.jan ? `…${product.jan.slice(-6)}` : ''}
                                </td>
                                <td className="tabular-nums px-3 py-2.5 text-right text-slate-700">
                                  ¥{product.price.toLocaleString()}
                                </td>
                                <td className="tabular-nums px-3 py-2.5 text-right font-bold text-emerald-700">
                                  {soldQty}
                                </td>
                                <td className="tabular-nums px-3 py-2.5 text-right font-black">
                                  <span
                                    className={
                                      product.stock <= 0
                                        ? 'text-red-600'
                                        : product.stock <= store.settings.lowStockThreshold
                                        ? 'text-amber-700'
                                        : 'text-slate-900'
                                    }
                                  >
                                    {product.stock}
                                  </span>
                                  <span className="font-normal text-slate-400">
                                    /{product.initialStock}
                                  </span>
                                </td>
                                <td className="w-28 px-3 py-2.5">
                                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                                    <div
                                      className={`h-full ${
                                        product.stock <= 0
                                          ? 'bg-red-600'
                                          : product.stock <= store.settings.lowStockThreshold
                                          ? 'bg-amber-500'
                                          : 'bg-emerald-600'
                                      }`}
                                      style={{ width: `${remPct}%` }}
                                    />
                                  </div>
                                </td>
                                <td className="tabular-nums px-4 py-2.5 text-right font-black text-slate-900">
                                  ¥{revenue.toLocaleString()}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Bottom 2-Column: Low Stock Alerts + Live Sales Feed */}
        <section className="grid gap-4 lg:grid-cols-12">
          {/* Stock Alerts */}
          <div className="rounded-xl border border-slate-300 bg-white p-4 lg:col-span-5">
            <h2 className="flex items-center gap-1.5 border-b border-slate-200 pb-2.5 text-sm font-black text-slate-900">
              <AlertTriangle className="h-4 w-4 text-amber-600" />
              売り切れ・残りわずか一覧（{analytics.alertProducts.length}品）
            </h2>

            {analytics.alertProducts.length === 0 ? (
              <div className="flex h-36 flex-col items-center justify-center text-xs text-slate-500">
                <CheckCircle2 className="h-6 w-6 text-emerald-600" />
                <span className="mt-1 font-bold">現在、売り切れや在庫僅少の商品はありません</span>
              </div>
            ) : (
              <div className="mt-2 divide-y divide-slate-100 max-h-72 overflow-y-auto">
                {analytics.alertProducts.map((p) => (
                  <div key={p.id} className="flex items-center justify-between gap-2 py-2.5 text-xs">
                    <div className="min-w-0">
                      <div className="truncate font-bold text-slate-900">{p.name}</div>
                      <div className="text-[11px] text-slate-500">
                        {p.company} ／ {p.group}
                        {p.productCode ? ` (#${p.productCode})` : ''}
                      </div>
                    </div>
                    <span
                      className={`tabular-nums shrink-0 rounded px-2 py-1 font-black ${
                        p.stock <= 0
                          ? 'bg-red-600 text-white'
                          : 'bg-amber-100 text-amber-900'
                      }`}
                    >
                      {p.stock <= 0 ? '売切 (0)' : `残 ${p.stock}個`}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Live Sales Feed */}
          <div className="rounded-xl border border-slate-300 bg-white p-4 lg:col-span-7">
            <h2 className="flex items-center gap-1.5 border-b border-slate-200 pb-2.5 text-sm font-black text-slate-900">
              <Activity className="h-4 w-4 text-emerald-700" />
              直近の会計タイムライン
            </h2>

            {analytics.recentSales.length === 0 ? (
              <div className="flex h-36 items-center justify-center text-xs text-slate-400">
                まだ会計データがありません
              </div>
            ) : (
              <div className="mt-2 divide-y divide-slate-100 max-h-72 overflow-y-auto">
                {analytics.recentSales.map((s) => (
                  <div
                    key={s.id}
                    className={`flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs ${
                      s.status === 'cancelled' ? 'opacity-50' : ''
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-black text-slate-900">{s.receiptNo}</span>
                        <span className="font-mono text-[11px] text-slate-500">
                          {formatDateTimeJa(s.timestamp)}
                        </span>
                        {s.status === 'cancelled' ? (
                          <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-red-700">
                            取消済
                          </span>
                        ) : s.sheetSynced ? (
                          <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                            シート同期済
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-0.5 truncate text-slate-700">
                        {s.items.map((i) => `${i.name} ×${i.quantity}`).join(' ／ ')}
                      </div>
                    </div>
                    <div
                      className={`tabular-nums text-sm font-black ${
                        s.status === 'cancelled'
                          ? 'line-through text-slate-400'
                          : 'text-slate-900'
                      }`}
                    >
                      ¥{s.totalAmount.toLocaleString()}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
