import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FileSpreadsheet,
  FileText,
  Globe2,
  Home,
  Package,
  RefreshCw,
  ShoppingCart,
  Target,
  TrendingUp,
  Trophy,
} from 'lucide-react';
import type { Product, SaleRecord } from '../types';
import type { PosStore } from '../hooks/usePosStore';
import { fetchDashboardFromSpreadsheet } from '../utils/sheets';
import { exportActivityReportHtml, formatDateTimeJa } from '../utils/csv';
import { SyncStatusBadge } from '../components/SyncStatusBadge';

interface DashboardViewProps {
  store: PosStore;
  defaultSourceMode?: 'local' | 'sheet';
  readOnlyTerminal?: boolean;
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
    profit: number;
  }>;
}

export function DashboardView({
  store,
  defaultSourceMode = 'local',
  readOnlyTerminal = false,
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
  const lastRemoteTsRef = useRef<number>(0);

  const [selectedDate, setSelectedDate] = useState<string>('ALL');
  const [companyFilter, setCompanyFilter] = useState<string>('ALL');
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [allExpanded, setAllExpanded] = useState<boolean>(true);

  const fetchRemote = useCallback(
    async (fullRefresh = false) => {
      const url = store.settings.spreadsheet.webAppUrl.trim();
      if (!url) return;
      setRemoteLoading(true);
      setRemoteError(null);
      const since = !fullRefresh && lastRemoteTsRef.current > 0 ? lastRemoteTsRef.current - 5000 : undefined;
      const res = await fetchDashboardFromSpreadsheet(url, store.getSheetReadAuth(), since);
      if (res.ok) {
        setRemoteProducts(res.products);
        if (res.isDelta && since) {
          setRemoteSales((prev) => {
            const byId = new Map(prev.map((s) => [s.id, s]));
            for (const s of res.sales) byId.set(s.id, s);
            return Array.from(byId.values()).sort((a, b) => b.timestamp - a.timestamp);
          });
        } else {
          setRemoteSales(res.sales);
        }
        setRemoteSheetName(res.spreadsheetName ?? null);
        const now = res.timestamp ?? Date.now();
        lastRemoteTsRef.current = now;
        setRemoteUpdatedAt(now);
      } else {
        setRemoteError(res.error ?? 'スプレッドシートからの取得に失敗しました');
      }
      setRemoteLoading(false);
    },
    [store]
  );

  useEffect(() => {
    if (sourceMode !== 'sheet' || !hasSheetUrl) return;
    void fetchRemote(true);
    if (!autoRefresh) return;
    const timer = window.setInterval(() => {
      void fetchRemote(false);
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

    const soldByProductId = new Map<string, number>();
    const revByProductId = new Map<string, number>();
    const revByCompany = new Map<string, { revenue: number; qty: number }>();
    const revByCountry = new Map<string, { revenue: number; qty: number }>();
    const byHour = new Map<number, { revenue: number; count: number; items: number }>();

    let totalRevenue = 0;
    let totalCost = 0;
    let totalItemsSold = 0;
    let earliestTs = Infinity;
    let latestTs = 0;

    for (const sale of completed) {
      if (sale.timestamp < earliestTs) earliestTs = sale.timestamp;
      if (sale.timestamp > latestTs) latestTs = sale.timestamp;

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

        const matchedProd = activeProducts.find(
          (p) =>
            p.id === item.productId ||
            (item.jan && p.jan === item.jan) ||
            (item.productCode && p.productCode === item.productCode) ||
            p.name === item.name
        );
        const key = matchedProd ? matchedProd.id : item.productId;
        const unitCost = item.costPrice ?? matchedProd?.costPrice ?? 0;
        totalCost += unitCost * item.quantity;

        soldByProductId.set(key, (soldByProductId.get(key) ?? 0) + item.quantity);
        revByProductId.set(key, (revByProductId.get(key) ?? 0) + item.subtotal);

        const cRec = revByCompany.get(comp) ?? { revenue: 0, qty: 0 };
        cRec.revenue += item.subtotal;
        cRec.qty += item.quantity;
        revByCompany.set(comp, cRec);

        const country = item.countryName || matchedProd?.countryName || '世界の生産地';
        const cntRec = revByCountry.get(country) ?? { revenue: 0, qty: 0 };
        cntRec.revenue += item.subtotal;
        cntRec.qty += item.quantity;
        revByCountry.set(country, cntRec);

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

    // Elapsed active sales hours for sell-out forecast (minimum 0.5h to avoid noisy estimates)
    const elapsedHours =
      completed.length >= 2 && latestTs > earliestTs
        ? Math.max(0.5, (Date.now() - earliestTs) / 3600000)
        : 1;

    const groupMap = new Map<string, GroupBucket>();
    let totalInitialStock = 0;
    let totalRemainingStock = 0;
    let soldOutCount = 0;
    let lowStockCount = 0;

    const rankingList: Array<{
      product: Product;
      soldQty: number;
      revenue: number;
      profit: number;
      estHoursLeft: number | null;
    }> = [];

    for (const p of scopedProducts) {
      const company = p.company || 'その他';
      const group = p.group || 'その他';
      const key = `${company}||${group}`;
      const soldQty = soldByProductId.get(p.id) ?? 0;
      const revenue = revByProductId.get(p.id) ?? 0;
      const profit = revenue - (p.costPrice ?? 0) * soldQty;
      const velocityPerHour = soldQty / elapsedHours;
      const estHoursLeft =
        p.stock > 0 && velocityPerHour > 0 ? p.stock / velocityPerHour : null;

      totalInitialStock += p.initialStock;
      totalRemainingStock += p.stock;
      if (p.stock <= 0) soldOutCount++;
      else if (p.stock <= store.settings.lowStockThreshold) lowStockCount++;

      rankingList.push({ product: p, soldQty, revenue, profit, estHoursLeft });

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
      bucket.items.push({ product: p, soldQty, revenue, profit });
    }

    const groups = Array.from(groupMap.values()).sort(
      (a, b) =>
        b.revenue - a.revenue || b.soldQty - a.soldQty || a.group.localeCompare(b.group, 'ja')
    );

    const topProducts = [...rankingList]
      .filter((r) => r.soldQty > 0)
      .sort((a, b) => b.revenue - a.revenue || b.soldQty - a.soldQty)
      .slice(0, 10);

    const selloutForecast = [...rankingList]
      .filter((r) => r.estHoursLeft !== null && r.product.stock > 0)
      .sort((a, b) => (a.estHoursLeft ?? 999) - (b.estHoursLeft ?? 999))
      .slice(0, 6);

    const hourlyEntries = Array.from(byHour.entries())
      .map(([hour, v]) => ({ hour, ...v }))
      .sort((a, b) => a.hour - b.hour);
    const maxHourRevenue = Math.max(1, ...hourlyEntries.map((h) => h.revenue));

    const companyEntries = Array.from(revByCompany.entries())
      .map(([company, v]) => ({ company, ...v }))
      .sort((a, b) => b.revenue - a.revenue);

    const countryEntries = Array.from(revByCountry.entries())
      .map(([country, v]) => ({ country, ...v }))
      .sort((a, b) => b.revenue - a.revenue);

    const alertProducts = scopedProducts
      .filter((p) => p.stock <= store.settings.lowStockThreshold)
      .sort((a, b) => a.stock - b.stock);

    const sellThroughPct =
      totalInitialStock > 0
        ? Math.min(
            100,
            Math.round(((totalInitialStock - totalRemainingStock) / totalInitialStock) * 100)
          )
        : 0;

    const targetRevenue = store.settings.targetRevenue || 50000;
    const targetPct = targetRevenue > 0 ? Math.min(100, Math.round((totalRevenue / targetRevenue) * 100)) : 0;

    return {
      totalRevenue,
      totalCost,
      grossProfit: totalRevenue - totalCost,
      targetRevenue,
      targetPct,
      completedCount: completed.length,
      totalItemsSold,
      avgBasket: completed.length > 0 ? Math.round(totalRevenue / completed.length) : 0,
      totalInitialStock,
      totalRemainingStock,
      sellThroughPct,
      soldOutCount,
      lowStockCount,
      groups,
      topProducts,
      selloutForecast,
      hourlyEntries,
      maxHourRevenue,
      companyEntries,
      countryEntries,
      alertProducts,
      recentSales: filteredSales.slice(0, 12),
    };
  }, [
    filteredSales,
    activeProducts,
    companyFilter,
    store.settings.lowStockThreshold,
    store.settings.targetRevenue,
  ]);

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

  const pendingTotal = Math.max(store.pendingOutboxCount, store.unsyncedSalesCount);

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900">
      {/* Top Bar */}
      <header className="sm:sticky sm:top-0 z-30 border-b border-slate-800 bg-slate-900 text-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-2.5">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onGoHome}
              className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-bold text-slate-200 hover:bg-slate-700"
            >
              <Home className="h-4 w-4" />
              {readOnlyTerminal ? 'ロック' : 'メニュー'}
            </button>
            <div className="h-5 w-px bg-slate-700" />
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-emerald-400" />
              <h1 className="text-sm font-black tracking-tight sm:text-base">
                販売状況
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
                aria-pressed={sourceMode === 'local'} onClick={() => setSourceMode('local')}
                className={`rounded-md px-2.5 py-1 transition ${
                  sourceMode === 'local'
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                この端末データ
              </button>
              <button
                type="button"
                aria-pressed={sourceMode === 'sheet'}
                onClick={() => {
                  if (!hasSheetUrl) {
                    if (!readOnlyTerminal) onGoAdminSheetSetup();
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
              onClick={() =>
                exportActivityReportHtml({
                  bazaarName: store.settings.bazaarName,
                  subtitle: store.settings.subtitle,
                  targetRevenue: store.settings.targetRevenue || 50000,
                  products: activeProducts,
                  sales: filteredSales,
                })
              }
              className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-bold text-emerald-300 hover:bg-slate-700"
            >
              <FileText className="h-3.5 w-3.5" />
              活動報告書出力
            </button>

            {!readOnlyTerminal && (
              <button
                type="button"
                onClick={onGoRegister}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-500"
              >
                <ShoppingCart className="h-3.5 w-3.5" />
                レジへ
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-4 p-4 sm:p-5">
        {/* Sync Status & Filters Strip */}
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-300 bg-white px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            {sourceMode === 'local' ? (
              <SyncStatusBadge
                state={store.sheetSyncState}
                pendingCount={pendingTotal}
                lastSyncedAt={store.settings.spreadsheet.lastSyncedAt}
                lastError={store.sheetSyncError}
                conflictCount={store.syncConflicts.length}
                onClick={() => {
                  if (pendingTotal > 0) void store.flushOutbox();
                  else if (!readOnlyTerminal) onGoAdminSheetSetup();
                }}
              />
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-md bg-sky-100 px-2.5 py-1 text-xs font-bold text-sky-950">
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  {remoteSheetName || 'Googleスプレッドシート'} 差分監視中
                  {remoteUpdatedAt &&
                    `（更新 ${new Date(remoteUpdatedAt).toLocaleTimeString('ja-JP')}）`}
                </span>
                <button
                  type="button"
                  onClick={() => fetchRemote(true)}
                  disabled={remoteLoading}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${remoteLoading ? 'animate-spin' : ''}`} />
                  全件再読込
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

        {/* Item 18: Target Revenue Progress Bar + 4 Main KPI Cards */}
        <section className="rounded-xl border border-slate-300 bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Target className="h-4 w-4 text-emerald-700" />
              <span className="text-xs font-black text-slate-800">
                目標売上達成率（目標 ¥{analytics.targetRevenue.toLocaleString()}）
              </span>
            </div>
            <div className="tabular-nums text-xs font-black text-emerald-800">
              {analytics.targetPct}% 達成
              {analytics.totalRevenue < analytics.targetRevenue
                ? `（目標まであと ¥${(analytics.targetRevenue - analytics.totalRevenue).toLocaleString()}）`
                : '（目標達成おめでとうございます！）'}
            </div>
          </div>
          <div className="mt-2 h-3 w-full overflow-hidden rounded-full bg-slate-200">
            <div
              className="h-full rounded-full bg-emerald-600 transition-all"
              style={{ width: `${analytics.targetPct}%` }}
            />
          </div>
        </section>

        <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-xl bg-slate-900 p-4 text-white">
            <div className="text-xs font-bold text-slate-400">売上合計 / 粗利</div>
            <div className="tabular-nums mt-1 text-3xl font-black text-emerald-400">
              ¥{analytics.totalRevenue.toLocaleString()}
            </div>
            <div className="tabular-nums mt-1 text-[11px] text-slate-300">
              粗利見込: ¥{analytics.grossProfit.toLocaleString()}
              {analytics.totalCost > 0 ? `（原価 ¥${analytics.totalCost.toLocaleString()}）` : ''}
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
            <div className="text-xs font-bold text-slate-500">
              在庫状況（残{analytics.totalRemainingStock}個）
            </div>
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

        {/* Charts Row: Hourly Sales + Country Impact */}
        <section className="grid gap-4 lg:grid-cols-12">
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

          {/* Item 18: Country Sales Breakdown */}
          <div className="rounded-xl border border-slate-300 bg-white p-4 lg:col-span-5">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
              <h2 className="flex items-center gap-1.5 text-sm font-black text-slate-900">
                <Globe2 className="h-4 w-4 text-emerald-700" />
                生産国別の応援・販売実績
              </h2>
            </div>

            {analytics.countryEntries.length === 0 ? (
              <div className="flex h-40 items-center justify-center text-xs text-slate-400">
                まだ売上データがありません
              </div>
            ) : (
              <div className="mt-4 space-y-3">
                {analytics.countryEntries.slice(0, 7).map((c, idx) => {
                  const share =
                    analytics.totalRevenue > 0
                      ? Math.round((c.revenue / analytics.totalRevenue) * 100)
                      : 0;
                  return (
                    <div key={c.country} className="space-y-1">
                      <div className="flex items-baseline justify-between text-xs">
                        <span className="font-black text-slate-900">{c.country}</span>
                        <span className="tabular-nums font-bold text-slate-700">
                          ¥{c.revenue.toLocaleString()}（{c.qty}点 / {share}%）
                        </span>
                      </div>
                      <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className={`h-full rounded-full ${
                            idx % 2 === 0 ? 'bg-emerald-600' : 'bg-slate-800'
                          }`}
                          style={{ width: `${Math.max(3, share)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Item 18: Popular Product Ranking TOP10 & Sell-out Forecast */}
        <section className="grid gap-4 lg:grid-cols-12">
          <div className="rounded-xl border border-slate-300 bg-white p-4 lg:col-span-7">
            <h2 className="flex items-center gap-1.5 border-b border-slate-200 pb-2.5 text-sm font-black text-slate-900">
              <Trophy className="h-4 w-4 text-amber-500" />
              人気商品ランキング TOP10
            </h2>
            {analytics.topProducts.length === 0 ? (
              <div className="flex h-36 items-center justify-center text-xs text-slate-400">
                販売が記録されるとランキングが表示されます
              </div>
            ) : (
              <div className="mt-2 divide-y divide-slate-100">
                {analytics.topProducts.map((r, idx) => (
                  <div
                    key={r.product.id}
                    className="flex items-center justify-between gap-2 py-2 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-[11px] font-black ${
                          idx === 0
                            ? 'bg-amber-400 text-slate-950'
                            : idx === 1
                            ? 'bg-slate-300 text-slate-900'
                            : idx === 2
                            ? 'bg-orange-300 text-slate-900'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {idx + 1}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate font-bold text-slate-900">{r.product.name}</div>
                        <div className="text-[10px] text-slate-500">
                          {r.product.company} ・ 残在庫 {r.product.stock}
                        </div>
                      </div>
                    </div>
                    <div className="tabular-nums shrink-0 text-right">
                      <div className="font-black text-slate-900">
                        ¥{r.revenue.toLocaleString()}
                      </div>
                      <div className="text-[10px] font-bold text-emerald-700">
                        {r.soldQty}点販売
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-300 bg-white p-4 lg:col-span-5">
            <h2 className="flex items-center gap-1.5 border-b border-slate-200 pb-2.5 text-sm font-black text-slate-900">
              <TrendingUp className="h-4 w-4 text-rose-600" />
              売り切れ予測（現在のペース）
            </h2>
            {analytics.selloutForecast.length === 0 ? (
              <div className="flex h-36 items-center justify-center text-xs text-slate-400">
                販売が進むとペースから売り切れ目安を表示します
              </div>
            ) : (
              <div className="mt-2 divide-y divide-slate-100">
                {analytics.selloutForecast.map((r) => {
                  const mins = Math.round((r.estHoursLeft ?? 0) * 60);
                  const etaLabel =
                    mins < 60
                      ? `約${Math.max(5, mins)}分で完売見込`
                      : `約${(mins / 60).toFixed(1)}時間で完売見込`;
                  return (
                    <div
                      key={r.product.id}
                      className="flex items-center justify-between gap-2 py-2.5 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-bold text-slate-900">{r.product.name}</div>
                        <div className="text-[10px] text-slate-500">
                          販売済 {r.soldQty}個 ／ 残 {r.product.stock}個
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded-md px-2 py-1 text-[11px] font-black ${
                          mins <= 60
                            ? 'bg-red-100 text-red-700'
                            : 'bg-amber-100 text-amber-900'
                        }`}
                      >
                        {etaLabel}
                      </span>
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
                商品グループ別・種類別 販売＆在庫＆粗利状況
              </h2>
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

                  {open && (
                    <div className="overflow-x-auto bg-white">
                      <table className="w-full text-left text-xs">
                        <thead className="border-y border-slate-200 bg-white text-[11px] text-slate-500">
                          <tr>
                            <th className="py-2 pl-10 pr-3 font-bold">種類 / 商品名</th>
                            <th className="px-3 py-2 text-right font-bold">単価</th>
                            <th className="px-3 py-2 text-right font-bold">販売数</th>
                            <th className="px-3 py-2 text-right font-bold">残在庫</th>
                            <th className="px-3 py-2 text-right font-bold">粗利</th>
                            <th className="px-4 py-2 text-right font-bold">売上金額</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {g.items.map(({ product, soldQty, revenue, profit }) => (
                            <tr key={product.id} className="hover:bg-slate-50">
                              <td className="py-2.5 pl-10 pr-3">
                                <div className="flex items-center gap-2">
                                  <span className="font-bold text-slate-900">
                                    {product.variant || product.name}
                                  </span>
                                  {product.stock <= 0 && (
                                    <span className="rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-black text-white">
                                      売切
                                    </span>
                                  )}
                                </div>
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
                              <td className="tabular-nums px-3 py-2.5 text-right text-slate-700">
                                ¥{profit.toLocaleString()}
                              </td>
                              <td className="tabular-nums px-4 py-2.5 text-right font-black text-slate-900">
                                ¥{revenue.toLocaleString()}
                              </td>
                            </tr>
                          ))}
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
              <div className="mt-2 max-h-72 divide-y divide-slate-100 overflow-y-auto">
                {analytics.alertProducts.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between gap-2 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-bold text-slate-900">{p.name}</div>
                      <div className="text-[11px] text-slate-500">
                        {p.company} ・ {p.group}
                      </div>
                    </div>
                    <span
                      className={`tabular-nums shrink-0 rounded px-2 py-1 text-xs font-black ${
                        p.stock <= 0
                          ? 'bg-red-600 text-white'
                          : 'bg-amber-100 text-amber-900'
                      }`}
                    >
                      {p.stock <= 0 ? '売切 (0)' : `残り ${p.stock}`}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-300 bg-white p-4 lg:col-span-7">
            <h2 className="flex items-center gap-1.5 border-b border-slate-200 pb-2.5 text-sm font-black text-slate-900">
              <BarChart3 className="h-4 w-4 text-slate-700" />
              直近のリアルタイム会計フィード
            </h2>

            {analytics.recentSales.length === 0 ? (
              <div className="flex h-36 items-center justify-center text-xs text-slate-400">
                会計が確定するとここにリアルタイム表示されます
              </div>
            ) : (
              <div className="mt-2 max-h-72 divide-y divide-slate-100 overflow-y-auto">
                {analytics.recentSales.map((sale) => (
                  <div
                    key={sale.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-black text-slate-900">
                          {sale.receiptNo}
                        </span>
                        {sale.operatorName && (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
                            {sale.operatorName}
                          </span>
                        )}
                        <span className="font-mono text-[11px] text-slate-500">
                          {formatDateTimeJa(sale.timestamp)}
                        </span>
                        {sale.status === 'cancelled' && (
                          <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-red-700">
                            取消済
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 truncate text-slate-600">
                        {sale.items.map((i) => `${i.name} ×${i.quantity}`).join(' ／ ')}
                      </div>
                    </div>
                    <div
                      className={`tabular-nums text-sm font-black ${
                        sale.status === 'cancelled'
                          ? 'text-slate-400 line-through'
                          : 'text-slate-900'
                      }`}
                    >
                      ¥{sale.totalAmount.toLocaleString()}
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
