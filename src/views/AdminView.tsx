import { useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  BarChart3,
  Calculator,
  Camera,
  Check,
  ClipboardCheck,
  Cloud,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  FileSpreadsheet,
  History,
  Home,
  ImagePlus,
  Layers,
  Minus,
  Package,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  RotateCcw,
  Save,
  ScanBarcode,
  Settings,
  ShoppingCart,
  Trash2,
  Upload,
  User,
  Wifi,
  X,
} from 'lucide-react';
import type {
  CashCountDenomination,
  CashCountRecord,
  CertificationBadgeId,
  ImpactTier,
  Product,
  SaleRecord,
} from '../types';
import type { PosStore } from '../hooks/usePosStore';
import type { HostSyncController } from '../hooks/useHostSync';
import {
  CERTIFICATION_BADGES,
  COMPANY_PRESETS,
  COUNTRY_PRESETS,
  getCountryPreset,
  GROUP_PRESETS,
} from '../data/presets';
import { PROJECT_CONFIG } from '../data/projectConfig';
import { BarcodeScanner } from '../components/BarcodeScanner';
import { CloudReceiptQr } from '../components/CloudReceiptQr';
import { isLowStock } from '../utils/stock';
import { PhotoCaptureCamera } from '../components/PhotoCaptureCamera';
import { JanBarcodeSvg } from '../components/JanBarcodeSvg';
import { CertificationBadgeList, CountryTag } from '../components/ProductBadges';
import { SyncStatusBadge } from '../components/SyncStatusBadge';
import { compressImageFile } from '../utils/image';
import { formatJanDisplay, isSupportedBarcode, normalizeJan } from '../utils/jan';
import {
  exportBackupJson,
  exportProductsMasterCsv,
  exportProductSummaryCsv,
  exportSalesDetailCsv,
  formatDateTimeJa,
  getBusinessDateString,
  parseProductsCsvWithReport,
  validateBackupJson,
  validateProductInput,
  type BackupValidationResult,
  type CsvImportReport,
} from '../utils/csv';
import { GAS_SCRIPT_SOURCE, getSheetWriteKey, saveSheetWriteKey, pingSpreadsheet } from '../utils/sheets';

export type AdminTab = 'products' | 'inventory' | 'sales' | 'sheets' | 'settings';

interface AdminViewProps {
  store: PosStore;
  hostSync: HostSyncController;
  initialTab?: AdminTab;
  prefillJan?: string;
  onClearPrefillJan: () => void;
  onGoHome: () => void;
  onGoRegister: () => void;
  onGoDashboard: () => void;
  onGoPreOpen: () => void;
}

interface ProductFormState {
  id: string;
  jan: string;
  productCode: string;
  company: string;
  group: string;
  variant: string;
  name: string;
  price: string;
  costPrice: string;
  stock: string;
  initialStock: string;
  offlineQuota: string;
  countryCode: string;
  countryName: string;
  region: string;
  story: string;
  badges: CertificationBadgeId[];
  imageDataUrl?: string;
}

function emptyProductForm(prefillJan = ''): ProductFormState {
  const defaultCountry = COUNTRY_PRESETS[0];
  return {
    id: `prod-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    jan: normalizeJan(prefillJan),
    productCode: '',
    company: COMPANY_PRESETS[0],
    group: GROUP_PRESETS[0],
    variant: '',
    name: '',
    price: '',
    costPrice: '',
    stock: '10',
    initialStock: '10',
    offlineQuota: '',
    countryCode: defaultCountry.code,
    countryName: defaultCountry.name,
    region: defaultCountry.region,
    story: '',
    badges: ['fairtrade', 'organic'],
    imageDataUrl: undefined,
  };
}

function productToForm(p: Product): ProductFormState {
  return {
    id: p.id,
    jan: p.jan,
    productCode: p.productCode ?? '',
    company: p.company || 'その他',
    group: p.group || 'その他',
    variant: p.variant || '',
    name: p.name,
    price: String(p.price),
    costPrice: p.costPrice !== undefined ? String(p.costPrice) : '',
    stock: String(p.stock),
    initialStock: String(p.initialStock),
    offlineQuota: p.offlineQuota !== undefined ? String(p.offlineQuota) : '',
    countryCode: p.countryCode,
    countryName: p.countryName,
    region: p.region ?? '',
    story: p.story,
    badges: [...p.badges],
    imageDataUrl: p.imageDataUrl,
  };
}

function cloneForNewVariant(p: Product): ProductFormState {
  return {
    ...productToForm(p),
    id: `prod-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    jan: '',
    productCode: '',
    variant: '',
    name: '',
    stock: '10',
    initialStock: '10',
    imageDataUrl: undefined,
  };
}

const DENOMINATIONS: Array<{ key: keyof CashCountDenomination; label: string; value: number }> = [
  { key: 'coin1', label: '1円玉', value: 1 },
  { key: 'coin5', label: '5円玉', value: 5 },
  { key: 'coin10', label: '10円玉', value: 10 },
  { key: 'coin50', label: '50円玉', value: 50 },
  { key: 'coin100', label: '100円玉', value: 100 },
  { key: 'coin500', label: '500円玉', value: 500 },
  { key: 'bill1000', label: '1,000円札', value: 1000 },
  { key: 'bill5000', label: '5,000円札', value: 5000 },
  { key: 'bill10000', label: '10,000円札', value: 10000 },
];

const EMPTY_COUNTS: CashCountDenomination = {
  coin1: 0,
  coin5: 0,
  coin10: 0,
  coin50: 0,
  coin100: 0,
  coin500: 0,
  bill1000: 0,
  bill5000: 0,
  bill10000: 0,
};

export function AdminView({
  store,
  hostSync,
  initialTab = 'products',
  prefillJan,
  onClearPrefillJan,
  onGoHome,
  onGoRegister,
  onGoDashboard,
  onGoPreOpen,
}: AdminViewProps) {
  const [tab, setTab] = useState<AdminTab>(prefillJan ? 'products' : initialTab);
  const [productCompanyFilter, setProductCompanyFilter] = useState<string>('すべて');
  const [catalogQuery, setCatalogQuery] = useState('');
  const [productGroupFilter, setProductGroupFilter] = useState<string>('すべて');
  const [editingForm, setEditingForm] = useState<ProductFormState | null>(null);
  const [isNewProduct, setIsNewProduct] = useState<boolean>(false);
  const [janScannerOpen, setJanScannerOpen] = useState(false);
  const [photoCameraOpen, setPhotoCameraOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Fast barcode registration / binding modal (supports continuous scan-and-bind & prefillJan from Register)
  const [barcodeRegOpen, setBarcodeRegOpen] = useState<boolean>(Boolean(prefillJan));
  const [barcodeRegJan, setBarcodeRegJan] = useState<string>(() => normalizeJan(prefillJan || ''));
  const [barcodeRegTargetId, setBarcodeRegTargetId] = useState<string>('');
  const [barcodeRegCameraOpen, setBarcodeRegCameraOpen] = useState<boolean>(false);
  const [barcodeRegQuery, setBarcodeRegQuery] = useState<string>('');
  const [barcodeRegCompany, setBarcodeRegCompany] = useState<string>('すべて');
  const [barcodeOptions, setBarcodeOptions] = useState(false);
  const [savingFlag, setSavingFlag] = useState(false);
  const withoutCodes = store.products.filter(p => p.noBarcode && !p.jan);
  const registeredCount = store.products.filter(p => p.jan).length;
  const [barcodeRegOnlyUnregistered, setBarcodeRegOnlyUnregistered] = useState<boolean>(true);
  const [barcodeRegError, setBarcodeRegError] = useState<string | null>(null);
  const [barcodeRegSuccess, setBarcodeRegSuccess] = useState<string | null>(null);

  // Item 16: CSV Import Preview Modal state
  const [csvPreviewReport, setCsvPreviewReport] = useState<CsvImportReport | null>(null);

  // Item 14: Safe Backup Restore Preview Modal state
  const [backupPreview, setBackupPreview] = useState<BackupValidationResult | null>(null);

  // Item 17: New operator input
  const [newOperatorDraft, setNewOperatorDraft] = useState('');

  // Complete transaction reset confirmation modal
  const [resetTxModalOpen, setResetTxModalOpen] = useState(false);
  const [resetTxRestoreStock, setResetTxRestoreStock] = useState(true);
  const [resetTxClearCashLogs, setResetTxClearCashLogs] = useState(true);
  const [resetTxSyncSheet, setResetTxSyncSheet] = useState(true);
  const [resetTxConfirmText, setResetTxConfirmText] = useState('');
  const [resetTxBusy, setResetTxBusy] = useState(false);

  // Settings & Sheets drafts
  const [settingsDraft, setSettingsDraft] = useState(store.settings);
  const [sheetKeyDraft, setSheetKeyDraft] = useState(() =>
    getSheetWriteKey(store.settings.spreadsheet.webAppUrl)
  );
  const [sheetUrlDraft, setSheetUrlDraft] = useState(store.settings.spreadsheet.webAppUrl);
  const [sheetDocUrlDraft, setSheetDocUrlDraft] = useState(
    () => store.settings.spreadsheet.spreadsheetDocUrl || PROJECT_CONFIG.spreadsheetDocUrl
  );
  const [sheetTitleDraft, setSheetTitleDraft] = useState(
    () => store.settings.spreadsheet.spreadsheetTitle || PROJECT_CONFIG.spreadsheetTitle
  );
  const [sheetEnabledDraft, setSheetEnabledDraft] = useState(store.settings.spreadsheet.enabled);
  const [sheetAutoDraft, setSheetAutoDraft] = useState(store.settings.spreadsheet.autoSyncOnSale);
  const [sheetAutoPullDraft, setSheetAutoPullDraft] = useState(
    store.settings.spreadsheet.autoPullFromSheet !== false
  );
  const [sheetBusy, setSheetBusy] = useState(false);
  const [sheetTestMsg, setSheetTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [gasCopied, setGasCopied] = useState(false);
  const [showGasPreview, setShowGasPreview] = useState(false);

  // Item 5: Business-date, Register & Operator-scoped Cash Close Counter
  const todayStr = getBusinessDateString();
  const [closeDate, setCloseDate] = useState<string>(todayStr);
  const [closeRegisterFilter, setCloseRegisterFilter] = useState<string>(
    store.settings.registerId || 'R1'
  );
  const [closeOperatorFilter, setCloseOperatorFilter] = useState<string>('ALL');
  const [cashCounts, setCashCounts] = useState<CashCountDenomination>(EMPTY_COUNTS);
  const [startingFloat, setStartingFloat] = useState<string>(() =>
    String(store.settings.dailyFloats[todayStr] ?? 20000)
  );
  const [cashNote, setCashNote] = useState<string>('');
  const [cashSending, setCashSending] = useState(false);

  const [showBarcodeSheet, setShowBarcodeSheet] = useState(false);
  const [receiptModalSale, setReceiptModalSale] = useState<SaleRecord | null>(null);

  const csvFileRef = useRef<HTMLInputElement | null>(null);
  const backupFileRef = useRef<HTMLInputElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const templateDownloadUrl = `${import.meta.env.BASE_URL}templates/fairtrade-bazaar-pos-template.xlsx`;

  const showToast = (msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => setToastMsg(null), 3000);
  };

  const openNewForm = (jan = '') => {
    setFormError(null);
    setJanScannerOpen(false);
    setPhotoCameraOpen(false);
    setIsNewProduct(true);
    setEditingForm(emptyProductForm(jan));
  };

  const openEditForm = (p: Product) => {
    setFormError(null);
    setJanScannerOpen(false);
    setPhotoCameraOpen(false);
    setIsNewProduct(false);
    setEditingForm(productToForm(p));
  };

  const openDuplicateVariantForm = (p: Product) => {
    setFormError(null);
    setJanScannerOpen(false);
    setPhotoCameraOpen(false);
    setIsNewProduct(true);
    setEditingForm(cloneForNewVariant(p));
  };

  const closeForm = () => {
    setEditingForm(null);
    setJanScannerOpen(false);
    setPhotoCameraOpen(false);
    setFormError(null);
    if (prefillJan) onClearPrefillJan();
  };

  const openBarcodeRegModal = (targetProductId?: string, initialJan = '') => {
    const cleanInit = normalizeJan(initialJan);
    setBarcodeOptions(false);
    const firstUnreg = store.products.find((p) => !p.jan && !p.noBarcode);
    setBarcodeRegError(null);
    setBarcodeRegSuccess(null);
    setBarcodeRegQuery('');
    setBarcodeRegCompany('すべて');
    setBarcodeRegOnlyUnregistered(!targetProductId);
    setBarcodeRegJan(cleanInit);
    setBarcodeRegTargetId(targetProductId || (cleanInit ? '' : firstUnreg?.id || ''));
    setBarcodeRegCameraOpen(!cleanInit);
    setBarcodeRegOpen(true);
  };

  const closeBarcodeRegModal = () => {
    setBarcodeRegOpen(false);
    setBarcodeRegCameraOpen(false);
    setBarcodeRegError(null);
    setBarcodeRegSuccess(null);
    if (prefillJan) onClearPrefillJan();
  };

  const bindJanToProduct = async (product: Product, rawCode: string) => {
    const cleanJan = normalizeJan(rawCode);
    if (!cleanJan) {
      setBarcodeRegError('登録するJANバーコードを入力またはスキャンしてください。');
      return;
    }
    if (!isSupportedBarcode(cleanJan)) {
      setBarcodeRegError(`JAN（8桁・13桁）または英字2文字＋数字10桁のコードを入力してください。`);
      return;
    }
    const conflict = store.products.find(
      (p) => p.id !== product.id && p.jan && normalizeJan(p.jan) === cleanJan
    );
    if (conflict) {
      setBarcodeRegError(
        `このJANコード（${formatJanDisplay(cleanJan)}）は既に「${conflict.name}」に登録されています。`
      );
      return;
    }

    const updated: Product = {
      ...product,
      jan: cleanJan,
      updatedAt: Date.now(),
    };
    await store.saveProduct(updated);
    setBarcodeRegError(null);
    setBarcodeRegSuccess(`「${product.name}」に ${formatJanDisplay(cleanJan)} を登録しました`);
    showToast(`バーコード登録：「${product.name}」→ ${formatJanDisplay(cleanJan)}`);
    setBarcodeRegJan('');
    if (prefillJan) onClearPrefillJan();

    // Auto-advance to the next unregistered product for continuous scanning
    const remainingUnreg = store.products.filter((p) => p.id !== product.id && !p.jan && !p.noBarcode);
    if (remainingUnreg.length > 0) {
      const sameCo = remainingUnreg.find((p) => p.company === product.company);
      setBarcodeRegTargetId((sameCo || remainingUnreg[0]).id);
    } else {
      setBarcodeRegTargetId('');
    }
  };

  const [clearingJans, setClearingJans] = useState(false);
  const clearAllJans = async () => {
    const count = store.products.filter(p => p.jan).length;
    const syncNote = store.settings.spreadsheet.enabled ? '連携シートにも反映します。' : '';
    if (!count || clearingJans || !window.confirm(
      `登録済みのJAN ${count}件をすべて空欄にしますか？${syncNote}\n品番・在庫・売上履歴は残ります。この操作は元に戻せません。`
    )) return;
    setClearingJans(true);
    try {
      const cleared = await store.clearProductJans();
      openBarcodeRegModal();
      setBarcodeRegCameraOpen(false);
      setBarcodeRegTargetId('');
      setBarcodeRegSuccess(`JANを${cleared}件解除しました。登録する商品を選んでください。`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'JANの一括解除に失敗しました。');
    } finally {
      setClearingJans(false);
    }
  };

  const toggleNoBarcode = async (product: Product) => {
    if (savingFlag || product.jan) return;
    setSavingFlag(true);
    try {
      await store.saveProduct({ ...product, noBarcode: !product.noBarcode });
      setBarcodeRegTargetId('');
      setBarcodeRegError(null);
      setBarcodeRegSuccess('「' + product.name + '」を' + (product.noBarcode ? '未登録に戻しました' : 'バーコードなしにしました'));
    } catch {
      setBarcodeRegError('保存できませんでした。もう一度お試しください。');
    } finally {
      setSavingFlag(false);
    }
  };

  const clearProductJan = async (product: Product) => {
    await store.saveProduct({ ...product, jan: '', updatedAt: Date.now() });
    setBarcodeRegError(null);
    setBarcodeRegSuccess(`「${product.name}」のJAN登録を解除しました`);
    showToast(`「${product.name}」のJANを未登録に戻しました`);
  };

  const handlePhotoUpload = async (file: File | undefined) => {
    if (!file || !editingForm) return;
    try {
      const compressed = await compressImageFile(file, 480, 0.78);
      setEditingForm({ ...editingForm, imageDataUrl: compressed });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '画像の処理に失敗しました');
    }
  };

  const handleToggleBadge = (badgeId: CertificationBadgeId) => {
    if (!editingForm) return;
    const exists = editingForm.badges.includes(badgeId);
    setEditingForm({
      ...editingForm,
      badges: exists
        ? editingForm.badges.filter((b) => b !== badgeId)
        : [...editingForm.badges, badgeId],
    });
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingForm) return;
    const cleanJan = normalizeJan(editingForm.jan);
    const cleanCode = editingForm.productCode.trim();
    const group = editingForm.group.trim() || 'その他';
    const variant = editingForm.variant.trim();
    const autoName =
      editingForm.name.trim() ||
      (variant ? `${group.replace(/^チョコ・/, '')}（${variant}）` : group);

    const price = Math.round(Number(editingForm.price) || 0);
    const costPrice = editingForm.costPrice.trim()
      ? Math.max(0, Math.round(Number(editingForm.costPrice) || 0))
      : undefined;
    const stock = Math.max(0, Math.round(Number(editingForm.stock) || 0));
    const offlineQuota = editingForm.offlineQuota.trim()
      ? Math.max(0, Math.round(Number(editingForm.offlineQuota) || 0))
      : undefined;
    const initialStock = isNewProduct
      ? stock
      : Math.max(stock, Math.round(Number(editingForm.initialStock) || stock));

    // Item 16: Unified validation (consistent with GAS: price >= 1, duplicate JAN check)
    const validation = validateProductInput(
      {
        id: editingForm.id,
        name: autoName,
        jan: cleanJan,
        productCode: cleanCode,
        price,
        stock,
        costPrice,
      },
      store.products
    );
    if (!validation.ok) {
      setFormError(validation.errors[0]);
      return;
    }

    const product: Product = {
      id: editingForm.id,
      jan: cleanJan,
      productCode: cleanCode || undefined,
      company: editingForm.company.trim() || 'その他',
      group,
      variant,
      name: autoName,
      price,
      costPrice,
      initialStock,
      stock,
      offlineQuota,
      category: group.includes('チョコ') ? 'チョコレート' : group,
      countryCode: editingForm.countryCode || 'OTHER',
      countryName: editingForm.countryName.trim() || '世界の生産地',
      region: editingForm.region.trim(),
      story:
        editingForm.story.trim() ||
        `${editingForm.countryName || '世界'}の生産者さんが丁寧に作ったフェアトレード商品です。`,
      badges: editingForm.badges,
      imageDataUrl: editingForm.imageDataUrl,
      updatedAt: Date.now(),
    };

    await store.saveProduct(product);
    showToast(isNewProduct ? `「${product.name}」を登録しました` : `「${product.name}」を更新しました`);
    closeForm();
  };

  const handleCsvImport = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      const report = parseProductsCsvWithReport(text, store.products);
      setCsvPreviewReport(report);
    } catch {
      showToast('CSVファイルの読み込みに失敗しました');
    } finally {
      if (csvFileRef.current) csvFileRef.current.value = '';
    }
  };

  const confirmCsvImport = async () => {
    if (!csvPreviewReport || csvPreviewReport.products.length === 0) return;
    const count = await store.importProducts(csvPreviewReport.products, 'merge');
    showToast(`${count}件の商品をCSVから取り込みました`);
    setCsvPreviewReport(null);
  };

  const handleBackupImport = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      const validation = validateBackupJson(text);
      setBackupPreview(validation);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'バックアップ読込に失敗しました');
    } finally {
      if (backupFileRef.current) backupFileRef.current.value = '';
    }
  };

  const confirmBackupRestore = async () => {
    if (!backupPreview?.ok || !backupPreview.bundle) return;
    try {
      await store.restoreBackup(backupPreview.bundle);
      if (backupPreview.bundle.settings) setSettingsDraft(backupPreview.bundle.settings);
      setBackupPreview(null);
      showToast('バックアップデータを安全に復元しました（直前データも自動退避済）');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '復元に失敗しました（元データは保護されています）');
    }
  };

  const unregisteredJanCount = useMemo(
    () => store.products.filter((p) => !p.jan && !p.noBarcode).length,
    [store.products]
  );

  const productCompanies = useMemo(() => {
    const counts = new Map<string, number>();
    store.products.forEach((p) => {
      const co = p.company || 'その他';
      counts.set(co, (counts.get(co) ?? 0) + 1);
    });
    const ordered: string[] = [];
    for (const preferred of ['シャプラニール', 'People Tree']) {
      if (counts.has(preferred)) ordered.push(preferred);
    }
    for (const co of counts.keys()) {
      if (!ordered.includes(co)) ordered.push(co);
    }
    return [
      { name: 'すべて', count: store.products.length },
      ...ordered.map((name) => ({ name, count: counts.get(name) ?? 0 })),
    ];
  }, [store.products]);

  const productGroups = useMemo(() => {
    const set = new Set<string>(['すべて', 'JAN未登録のみ', 'バーコードなし']);
    store.products.forEach((p) => {
      if (productCompanyFilter !== 'すべて' && (p.company || 'その他') !== productCompanyFilter) return;
      set.add(p.group || 'その他');
    });
    return Array.from(set);
  }, [store.products, productCompanyFilter]);

  const filteredProductList = useMemo(() => {
    const normalize = (value: string) => value.normalize('NFKC').toLowerCase().trim();
    const query = normalize(catalogQuery);
    return store.products.filter(p => {
      if (productCompanyFilter !== 'すべて' && (p.company || 'その他') !== productCompanyFilter) return false;
      if (productGroupFilter === 'JAN未登録のみ') {
        if (p.jan || p.noBarcode) return false;
      } else if (productGroupFilter === 'バーコードなし') {
        if (!p.noBarcode) return false;
      } else if (productGroupFilter !== 'すべて' && (p.group || 'その他') !== productGroupFilter) return false;
      return !query || normalize([p.name, p.variant, p.productCode, p.jan, p.company, p.group].join(' ')).includes(query);
    });
  }, [store.products, productCompanyFilter, productGroupFilter, catalogQuery]);

  const barcodeRegTargetProduct = useMemo(
    () => store.products.find((p) => p.id === barcodeRegTargetId) ?? null,
    [store.products, barcodeRegTargetId]
  );

  const barcodeRegCandidates = useMemo(() => {
    const q = barcodeRegQuery.trim().toLowerCase();
    return store.products.filter((p) => {
      if (barcodeRegOnlyUnregistered && (p.jan || p.noBarcode)) return false;
      if (barcodeRegCompany !== 'すべて' && p.company !== barcodeRegCompany) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.variant || '').toLowerCase().includes(q) ||
        (p.productCode || '').toLowerCase().includes(q) ||
        p.group.toLowerCase().includes(q) ||
        p.company.toLowerCase().includes(q)
      );
    });
  }, [store.products, barcodeRegOnlyUnregistered, barcodeRegCompany, barcodeRegQuery]);

  const salesStats = useMemo(() => {
    const completed = store.sales.filter((s) => s.status === 'completed');
    const totalRevenue = completed.reduce((sum, s) => sum + s.totalAmount, 0);
    const totalItemsSold = completed.reduce(
      (sum, s) => sum + s.items.reduce((a, i) => a + i.quantity, 0),
      0
    );
    const avgBasket = completed.length > 0 ? Math.round(totalRevenue / completed.length) : 0;

    const byProduct = new Map<string, { qty: number; revenue: number }>();
    for (const sale of completed) {
      for (const item of sale.items) {
        const cur = byProduct.get(item.productId) ?? { qty: 0, revenue: 0 };
        cur.qty += item.quantity;
        cur.revenue += item.subtotal;
        byProduct.set(item.productId, cur);
      }
    }

    const ranking = store.products
      .map((p) => {
        const stat = byProduct.get(p.id) ?? { qty: 0, revenue: 0 };
        return { product: p, soldQty: stat.qty, revenue: stat.revenue };
      })
      .sort((a, b) => b.revenue - a.revenue || b.soldQty - a.soldQty);

    // Group-level rollup (板チョコ合計・フィリング合計・ミニチョコセット合計 etc.)
    const groupRollupMap = new Map<
      string,
      {
        company: string;
        group: string;
        variants: number;
        initialStock: number;
        soldQty: number;
        remaining: number;
        revenue: number;
      }
    >();
    for (const p of store.products) {
      const key = `${p.company}||${p.group}`;
      const stat = byProduct.get(p.id) ?? { qty: 0, revenue: 0 };
      const cur = groupRollupMap.get(key) ?? {
        company: p.company || 'その他',
        group: p.group || 'その他',
        variants: 0,
        initialStock: 0,
        soldQty: 0,
        remaining: 0,
        revenue: 0,
      };
      cur.variants += 1;
      cur.initialStock += p.initialStock;
      cur.soldQty += stat.qty;
      cur.remaining += p.stock;
      cur.revenue += stat.revenue;
      groupRollupMap.set(key, cur);
    }

    const groupRollup = Array.from(groupRollupMap.values()).sort(
      (a, b) => b.revenue - a.revenue || a.group.localeCompare(b.group, 'ja')
    );

    return {
      completedCount: completed.length,
      cancelledCount: store.sales.length - completed.length,
      totalRevenue,
      totalItemsSold,
      avgBasket,
      ranking,
      groupRollup,
    };
  }, [store.products, store.sales]);

  const inventoryStats = useMemo(() => {
    const totalStock = store.products.reduce((s, p) => s + p.stock, 0);
    const soldOut = store.products.filter((p) => p.stock <= 0).length;
    const lowStock = store.products.filter((p) => isLowStock(p)).length;
    return { totalStock, soldOut, lowStock };
  }, [store.products]);

  // Item 5: Accurate business-date, register, and operator-scoped cash close calculation
  const availableCloseDates = useMemo(() => {
    const set = new Set<string>([todayStr]);
    store.sales.forEach((s) => {
      if (s.businessDate) set.add(s.businessDate);
    });
    return Array.from(set).sort().reverse();
  }, [store.sales, todayStr]);

  const availableRegisters = useMemo(() => {
    const set = new Set<string>([store.settings.registerId || 'R1']);
    store.sales.forEach((s) => {
      if (s.registerId) set.add(s.registerId);
    });
    return Array.from(set).sort();
  }, [store.sales, store.settings.registerId]);

  const availableOperatorsInSales = useMemo(() => {
    const set = new Set<string>(store.settings.operators || []);
    store.sales.forEach((s) => {
      if (s.operatorName) set.add(s.operatorName);
    });
    return Array.from(set);
  }, [store.sales, store.settings.operators]);

  const operatorBreakdown = useMemo(() => {
    const map = new Map<string, { count: number; revenue: number }>();
    for (const s of store.sales) {
      if (s.status !== 'completed') continue;
      const op = s.operatorName || '未設定';
      const cur = map.get(op) ?? { count: 0, revenue: 0 };
      cur.count += 1;
      cur.revenue += s.totalAmount;
      map.set(op, cur);
    }
    return Array.from(map.entries())
      .map(([name, v]) => ({ name, ...v }))
      .sort((a, b) => b.revenue - a.revenue);
  }, [store.sales]);

  const scopedCloseSalesRevenue = useMemo(() => {
    return store.sales
      .filter((s) => {
        if (s.status !== 'completed') return false;
        if (s.businessDate !== closeDate) return false;
        if (closeRegisterFilter !== 'ALL' && (s.registerId || 'R1') !== closeRegisterFilter) {
          return false;
        }
        if (closeOperatorFilter !== 'ALL' && (s.operatorName || '') !== closeOperatorFilter) {
          return false;
        }
        return true;
      })
      .reduce((sum, s) => sum + s.totalAmount, 0);
  }, [store.sales, closeDate, closeRegisterFilter, closeOperatorFilter]);

  const cashCountTotal = useMemo(
    () => DENOMINATIONS.reduce((sum, d) => sum + (cashCounts[d.key] || 0) * d.value, 0),
    [cashCounts]
  );
  const floatNum = Math.max(0, Math.round(Number(startingFloat) || 0));
  const netCashIncrease = cashCountTotal - floatNum;
  const cashDiscrepancy = netCashIncrease - scopedCloseSalesRevenue;

  const handleSaveSheetConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    saveSheetWriteKey(sheetUrlDraft, sheetKeyDraft);
    await store.updateSettings({
      spreadsheet: {
        ...store.settings.spreadsheet,
        enabled: sheetEnabledDraft,
        webAppUrl: sheetUrlDraft.trim(),
        spreadsheetDocUrl: sheetDocUrlDraft.trim() || PROJECT_CONFIG.spreadsheetDocUrl,
        spreadsheetTitle: sheetTitleDraft.trim() || PROJECT_CONFIG.spreadsheetTitle,
        autoSyncOnSale: sheetAutoDraft,
        autoPullFromSheet: sheetAutoPullDraft,
      },
    });
    showToast('スプレッドシート連携設定を保存しました');
  };

  // Item 11: Connection test is strictly read-only — does NOT silently save or enable settings!
  const handleTestSheetConnection = async () => {
    setSheetBusy(true);
    setSheetTestMsg(null);
    const url = sheetUrlDraft.trim();
    const res = await pingSpreadsheet(url, sheetKeyDraft.trim());
    if (res.ok) {
      if (res.spreadsheetName) setSheetTitleDraft(res.spreadsheetName);
      if (res.spreadsheetUrl) setSheetDocUrlDraft(res.spreadsheetUrl);
      setSheetTestMsg({
        ok: true,
        text: `接続テスト成功：「${res.spreadsheetName}」${
          sheetKeyDraft.trim() ? '（書込キー確認済）' : '（閲覧のみ）'
        }。反映するには下の「連携設定を保存」を押してください。`,
      });
    } else {
      setSheetTestMsg({ ok: false, text: res.error ?? '接続テストに失敗しました。' });
    }
    setSheetBusy(false);
  };

  const handleSendCashCount = async () => {
    setCashSending(true);
    const now = Date.now();
    await store.setDailyFloat(closeDate, floatNum);
    const record: CashCountRecord = {
      id: `cash-${closeDate}-${now}`,
      timestamp: now,
      businessDate: closeDate,
      registerId: closeRegisterFilter === 'ALL' ? 'ALL' : closeRegisterFilter,
      operatorName:
        closeOperatorFilter === 'ALL' ? store.settings.currentOperator : closeOperatorFilter,
      counts: cashCounts,
      startingFloat: floatNum,
      countedTotal: cashCountTotal,
      netCashIncrease,
      expectedSalesTotal: scopedCloseSalesRevenue,
      discrepancy: cashDiscrepancy,
      note: cashNote.trim(),
    };
    const res = await store.saveAndSendCashCount(record);
    setCashSending(false);
    if (res.ok) {
      showToast(`${closeDate} のレジ締め結果を保存・同期しました！`);
    } else if (res.savedLocally) {
      showToast(res.error ?? '端末へレジ締め結果を保存しました（未送信キューに入りました）');
    } else {
      showToast(res.error ?? '保存に失敗しました');
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedTiers: ImpactTier[] = settingsDraft.impactTiers
      .map((t) => ({
        minAmount: Math.max(0, Math.round(Number(t.minAmount) || 0)),
        title: t.title.trim() || '応援ありがとうございます！',
        message: t.message.trim() || '生産者さんの支えになります。',
      }))
      .sort((a, b) => a.minAmount - b.minAmount);

    await store.updateSettings({
      ...settingsDraft,
      impactMessageEnabled: settingsDraft.impactMessageEnabled !== false,
      cloudReceiptEnabled: settingsDraft.cloudReceiptEnabled !== false,
      impactTiers: cleanedTiers,
    });
    showToast('バザー設定を保存しました');
  };

  const copyGasCode = async () => {
    try {
      await navigator.clipboard.writeText(GAS_SCRIPT_SOURCE);
      setGasCopied(true);
      showToast('Google Apps Script コードをコピーしました');
      setTimeout(() => setGasCopied(false), 2200);
    } catch {
      setShowGasPreview(true);
    }
  };

  return (
    <div className="market market-admin min-h-screen">
      {/* System Top Bar */}
      <header className="no-print sm:sticky sm:top-0 z-30 border-b border-slate-800 bg-slate-900 text-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-2.5">
          <div className="contents sm:flex sm:items-center sm:gap-2.5">
            <button
              type="button"
              onClick={onGoHome}
              className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-bold text-slate-200 hover:bg-slate-700"
            >
              <Home className="h-4 w-4" />
              メニュー
            </button>
            <div className="hidden h-5 w-px bg-slate-700 sm:block" />
            <h1 className="text-sm font-black tracking-tight sm:text-base">
              管理画面
            </h1>
          </div>

          <div className="contents sm:flex sm:flex-wrap sm:items-center sm:gap-2">
            {hostSync.enabled && (
              <span className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-950/70 px-2.5 py-1 text-[11px] font-bold text-sky-200">
                <Wifi className="h-3.5 w-3.5 text-sky-400" />
                親機・{hostSync.devices.length}台接続
              </span>
            )}
            <SyncStatusBadge
              state={store.sheetSyncState}
              pendingCount={Math.max(store.pendingOutboxCount, store.unsyncedSalesCount)}
              lastSyncedAt={store.settings.spreadsheet.lastSyncedAt}
              lastError={store.sheetSyncError}
              conflictCount={store.syncConflicts.length}
              compact
              onClick={() => setTab('sheets')}
            />
            <button
              type="button"
              onClick={onGoPreOpen}
              className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-bold text-slate-100 hover:bg-slate-700"
            >
              <ClipboardCheck className="h-4 w-4 text-emerald-400" />
              開店前チェック
            </button>
            <button
              type="button"
              onClick={onGoDashboard}
              className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-bold text-emerald-300 hover:bg-slate-700"
            >
              <Activity className="h-4 w-4" />
              販売状況
            </button>
            <button
              type="button"
              onClick={onGoRegister}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-bold text-white hover:bg-emerald-500"
            >
              <ShoppingCart className="h-4 w-4" />
              レジへ
            </button>
          </div>
        </div>

        {/* Sub-Navigation Tabs */}
        <div className="border-t border-slate-800 bg-white text-slate-700 shadow-2xs">
          <div className="mx-auto grid max-w-6xl grid-cols-5 px-1 sm:px-4">
            {(
              [
                { id: 'products', label: '商品', icon: Package },
                {
                  id: 'inventory',
                  label: '在庫',
                  icon: AlertCircle,
                },
                {
                  id: 'sales',
                  label: '売上・締め',
                  icon: BarChart3,
                },
                {
                  id: 'sheets',
                  label: `同期${
                    store.settings.spreadsheet.enabled && store.settings.spreadsheet.webAppUrl
                      ? ' ●'
                      : ''
                  }`,
                  icon: FileSpreadsheet,
                },
                { id: 'settings', label: '設定', icon: Settings },
              ] as const
            ).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                aria-current={tab === id ? "page" : undefined}
                onClick={() => {
                  window.scrollTo(0, 0);
                  setTab(id);
                  if (id === 'settings') setSettingsDraft(store.settings);
                }}
                className={`flex min-h-12 flex-col items-center justify-center gap-1 border-b-2 py-2 text-xs font-bold transition sm:flex-row sm:gap-2 sm:text-sm ${
                  tab === id
                    ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                <Icon className="h-4 w-4" />
                {label}
              </button>
            ))}
          </div>
        </div>
      </header>

      {/* Toast */}
      {toastMsg && (
        <div role="status" className="no-print fixed bottom-5 right-5 max-w-[90vw] z-50 animate-pop-in flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm font-bold text-white shadow-xl">
          <Check className="h-4 w-4 text-emerald-400" />
          {toastMsg}
        </div>
      )}

      <main className="mx-auto max-w-6xl p-4 sm:p-6">
        {/* ================= TAB 1: PRODUCTS ================= */}
        {tab === 'products' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-300 bg-white p-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => openBarcodeRegModal()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-black text-white hover:bg-slate-800"
                >
                  <ScanBarcode className="h-4 w-4 text-emerald-400" />
                  バーコード登録（未登録 {unregisteredJanCount}件）
                </button>
                {store.isAdminAuthorized && registeredCount > 0 && (
                  <button type="button" onClick={clearAllJans} disabled={clearingJans}
                    className="rounded-lg border border-red-200 bg-white px-3 py-2 text-xs font-bold text-red-800 disabled:opacity-50">
                    {clearingJans ? '解除中…' : '全JANを解除して再登録'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openNewForm()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-800"
                >
                  <Plus className="h-4 w-4" />
                  新規商品登録
                </button>
                <button
                  type="button"
                  onClick={() => csvFileRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  <Upload className="h-3.5 w-3.5" />
                  CSV一括登録
                </button>
                <input
                  ref={csvFileRef}
                  type="file"
                  accept=".csv,text/csv"
                  className="hidden"
                  onChange={(e) => handleCsvImport(e.target.files?.[0])}
                />
                <button
                  type="button"
                  onClick={() => exportProductsMasterCsv(store.products)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  商品一覧CSV出力
                </button>
              </div>

              <button
                type="button"
                onClick={async () => {
                  await store.loadBazaarCatalogProducts();
                  showToast('2026バザー商品57件（写真付き）を読み込みました');
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-100"
              >
                <Package className="h-3.5 w-3.5 text-emerald-700" />
                2026バザー商品57件を再読込
              </button>
            </div>

            <div className="catalog-tools">
              <input type="search" aria-label="商品検索" placeholder="商品名・品番・JANで検索"
                value={catalogQuery} onChange={e => setCatalogQuery(e.target.value)}/>
              <strong role="status">{filteredProductList.length} / {store.products.length} 商品</strong>
              <button type="button" onClick={() => {
                setCatalogQuery('');
                setProductCompanyFilter('すべて');
                setProductGroupFilter('すべて');
              }}>条件をクリア</button>
            </div>
            {/* Company Filter Strip (シャプラニール / People Tree) */}
            <div className="flex flex-wrap gap-1.5">
              {productCompanies.map((co) => (
                <button
                  key={co.name}
                  aria-pressed={productCompanyFilter === co.name}
                  type="button"
                  onClick={() => {
                    setProductCompanyFilter(co.name);
                    setProductGroupFilter('すべて');
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-black transition ${
                    productCompanyFilter === co.name
                      ? co.name === 'シャプラニール'
                        ? 'bg-emerald-700 text-white'
                        : 'bg-slate-900 text-white'
                      : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span>{co.name}</span>
                  <span
                    className={`tabular-nums rounded px-1.5 py-0.5 text-[10px] ${
                      productCompanyFilter === co.name
                        ? 'bg-white/20 text-white'
                        : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    {co.count}
                  </span>
                </button>
              ))}
            </div>

            {/* Group Filter Strip */}
            <div className="no-scrollbar flex gap-1.5 overflow-x-auto pb-1 sm:flex-wrap">
              {productGroups.map((g) => (
                <button
                  key={g}
                  aria-pressed={productGroupFilter === g}
                  type="button"
                  onClick={() => setProductGroupFilter(g)}
                  className={`shrink-0 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                    productGroupFilter === g
                      ? 'bg-slate-900 text-white'
                      : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {g}
                </button>
              ))}
            </div>

            {filteredProductList.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center">
                <Package className="mx-auto h-10 w-10 text-slate-300" />
                <p className="mt-2 text-sm font-bold text-slate-600">商品がありません</p>
              </div>
            ) : (
              <div className="admin-products grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {filteredProductList.map((p) => (
                  <div
                    key={p.id}
                    className="flex flex-col overflow-hidden rounded-xl border border-slate-300 bg-white"
                  >
                    <div className="admin-photo relative border-b border-slate-200">
                      {p.imageDataUrl ? (
                        <img
                          src={p.imageDataUrl}
                          alt={p.name}
                          className="h-full w-full bg-white object-contain p-1"
                        />
                      ) : (
                        <div className="flex h-full items-center justify-center text-xs font-bold text-slate-400">
                          写真なし
                        </div>
                      )}
                      <div className="absolute left-2 top-2 flex gap-1">
                        <span className="rounded bg-slate-900/85 px-2 py-0.5 text-[10px] font-bold text-white">
                          {p.company}
                        </span>
                        <span className="rounded bg-white/90 px-2 py-0.5 text-[10px] font-bold text-slate-800">
                          {p.group}
                        </span>
                      </div>
                      <div className="absolute right-2 top-2">
                        {p.stock <= 0 ? (
                          <span className="rounded bg-red-600 px-2 py-0.5 text-[11px] font-black text-white">
                            売切 (0)
                          </span>
                        ) : (
                          <span className="tabular-nums rounded bg-slate-900/85 px-2 py-0.5 text-[11px] font-bold text-white">
                            在庫 {p.stock}/{p.initialStock}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-1 flex-col justify-between p-4">
                      <div>
                        <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-500">
                          <span className="font-mono">
                            {p.productCode ? `#${p.productCode} ` : ''}
                            {p.jan ? formatJanDisplay(p.jan) : p.noBarcode ? 'バーコードなし' : 'JAN未設定'}
                          </span>
                        </div>
                        <h3 className="mt-1 text-sm font-black text-slate-900 sm:text-base">
                          {p.name}
                        </h3>
                        {p.variant && (
                          <div className="mt-0.5 text-xs font-bold text-emerald-700">
                            種類：{p.variant}
                          </div>
                        )}
                        <div className="mt-2 flex items-center justify-between">
                          <CountryTag
                            countryCode={p.countryCode}
                            countryName={p.countryName}
                            size="xs"
                          />
                          <span className="tabular-nums text-lg font-black text-slate-900">
                            ¥{p.price.toLocaleString()}
                          </span>
                        </div>
                        <div className="mt-2">
                          <CertificationBadgeList badges={p.badges} compact />
                        </div>
                      </div>

                      <div className="mt-4 flex gap-1.5 border-t border-slate-100 pt-3">
                        <button
                          type="button"
                          onClick={() => openBarcodeRegModal(p.id)}
                          className={`inline-flex items-center justify-center gap-1 rounded-lg border px-2.5 py-2 text-xs font-bold ${
                            p.jan
                              ? 'border-sky-300 bg-sky-50 text-sky-900 hover:bg-sky-100'
                              : 'border-amber-400 bg-amber-50 text-amber-950 hover:bg-amber-100'
                          }`}
                          title="この商品にJANバーコードをスキャン登録"
                        >
                          <ScanBarcode className="h-3.5 w-3.5" />
                          {p.jan ? 'JAN変更' : 'JAN登録'}
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditForm(p)}
                          className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg border border-slate-300 bg-slate-50 py-2 text-xs font-bold text-slate-800 hover:bg-slate-100"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                          編集
                        </button>
                        <button
                          type="button"
                          onClick={() => openDuplicateVariantForm(p)}
                          className="inline-flex items-center justify-center gap-1 rounded-lg border border-emerald-600 bg-emerald-50 px-2.5 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-100"
                          title="同じグループ・単価で別の種類（フレーバー・柄）を連続登録"
                        >
                          <Layers className="h-3.5 w-3.5" />
                          別種類を追加
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            if (window.confirm(`「${p.name}」を削除しますか？`)) {
                              await store.deleteProduct(p.id);
                              showToast(`「${p.name}」を削除しました`);
                            }
                          }}
                          className="inline-flex items-center justify-center rounded-lg border border-red-200 bg-red-50 px-2.5 py-2 text-xs font-bold text-red-700 hover:bg-red-100"
                          aria-label="削除"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ================= TAB 2: INVENTORY ================= */}
        {tab === 'inventory' && (
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-3">
              <div className="rounded-xl border border-slate-300 bg-white p-4">
                <div className="text-xs font-bold text-slate-500">総残在庫数</div>
                <div className="tabular-nums mt-1 text-2xl font-black text-slate-900">
                  {inventoryStats.totalStock}個
                </div>
              </div>
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-4">
                <div className="text-xs font-bold text-amber-900">
                  残りわずか（元在庫の1/3以下）
                </div>
                <div className="tabular-nums mt-1 text-2xl font-black text-amber-900">
                  {inventoryStats.lowStock}品
                </div>
              </div>
              <div className="rounded-xl border border-red-300 bg-red-50 p-4">
                <div className="text-xs font-bold text-red-800">売り切れ（販売ブロック中）</div>
                <div className="tabular-nums mt-1 text-2xl font-black text-red-700">
                  {inventoryStats.soldOut}品
                </div>
              </div>
            </div>

            <div className="overflow-hidden rounded-xl border border-slate-300 bg-white">
              <div className="border-b border-slate-200 bg-slate-50 px-4 py-3 text-xs font-bold text-slate-600">
                在庫の変更は、スプレッドシート連携がONの場合は即座にスプレッドシートの「商品マスタ・在庫」へ反映されます。
              </div>
              <div className="divide-y divide-slate-200">
                {store.products.map((p) => {
                  const pct =
                    p.initialStock > 0
                      ? Math.min(100, Math.round((p.stock / p.initialStock) * 100))
                      : 0;
                  return (
                    <div
                      key={p.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                    >
                      <div className="min-w-[220px] flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-bold text-white">
                            {p.company}
                          </span>
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                            {p.group}
                          </span>
                          <span className="text-sm font-black text-slate-900">{p.name}</span>
                          {p.stock <= 0 ? (
                            <span className="rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-black text-white">
                              売切・ブロック中
                            </span>
                          ) : isLowStock(p) ? (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                              残りわずか
                            </span>
                          ) : null}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-slate-500">
                          {p.productCode && <span className="font-mono">#{p.productCode}</span>}
                          {p.jan && <span className="font-mono">{p.jan}</span>}
                          <span className="tabular-nums">¥{p.price.toLocaleString()}</span>
                          <span>初期在庫: {p.initialStock}</span>
                        </div>
                        <div className="mt-2 h-1.5 w-full max-w-xs overflow-hidden rounded-full bg-slate-200">
                          <div
                            className={`h-full transition-all ${
                              p.stock <= 0
                                ? 'bg-red-600'
                                : isLowStock(p)
                                ? 'bg-amber-500'
                                : 'bg-emerald-600'
                            }`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => store.adjustStock(p.id, p.stock - 1)}
                          disabled={p.stock <= 0}
                          className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-35"
                        >
                          <Minus className="h-4 w-4" />
                        </button>
                        <input
                          type="number"
                          min={0}
                          value={p.stock}
                          onChange={(e) =>
                            store.adjustStock(p.id, Math.max(0, Number(e.target.value) || 0))
                          }
                          className="tabular-nums h-9 w-16 rounded-lg border border-slate-300 bg-white text-center text-sm font-black text-slate-900"
                        />
                        <button
                          type="button"
                          onClick={() => store.adjustStock(p.id, p.stock + 1)}
                          className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                        >
                          <Plus className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => store.adjustStock(p.id, p.stock + 5)}
                          className="rounded-lg border border-emerald-600 bg-emerald-50 px-2.5 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-100"
                        >
                          +5補充
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* ================= TAB 3: SALES, CASH COUNT & CSV ================= */}
        {tab === 'sales' && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl bg-slate-900 p-4 text-white">
                <div className="text-xs font-bold text-slate-400">累計総売上</div>
                <div className="tabular-nums mt-1 text-2xl font-black text-emerald-400 sm:text-3xl">
                  ¥{salesStats.totalRevenue.toLocaleString()}
                </div>
              </div>
              <div className="rounded-xl border border-slate-300 bg-white p-4">
                <div className="text-xs font-bold text-slate-500">会計件数（完了）</div>
                <div className="tabular-nums mt-1 text-2xl font-black text-slate-900">
                  {salesStats.completedCount}件
                </div>
              </div>
              <div className="rounded-xl border border-slate-300 bg-white p-4">
                <div className="text-xs font-bold text-slate-500">販売点数</div>
                <div className="tabular-nums mt-1 text-2xl font-black text-slate-900">
                  {salesStats.totalItemsSold}点
                </div>
              </div>
              <div className="rounded-xl border border-slate-300 bg-white p-4">
                <div className="text-xs font-bold text-slate-500">平均客単価</div>
                <div className="tabular-nums mt-1 text-2xl font-black text-slate-900">
                  ¥{salesStats.avgBasket.toLocaleString()}
                </div>
              </div>
            </div>

            {/* CSV Export Panel */}
            <div className="flex flex-col gap-3 rounded-xl border border-emerald-300 bg-emerald-50 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="flex items-center gap-2 text-sm font-black text-emerald-950">
                  <FileSpreadsheet className="h-5 w-5 text-emerald-700" />
                  会計報告用 CSV ダウンロード（会社・グループ・種類別対応）
                </h2>
                <p className="mt-0.5 text-xs text-emerald-900">
                  UTF-8（BOM付き）形式で出力されるため、WindowsのExcelでも文字化けせずそのまま集計できます。
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => exportSalesDetailCsv(store.sales)}
                  disabled={store.sales.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2.5 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-40"
                >
                  <Download className="h-4 w-4" />
                  会計明細CSV
                </button>
                <button
                  type="button"
                  onClick={() => exportProductSummaryCsv(store.products, store.sales)}
                  disabled={store.products.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-40"
                >
                  <Download className="h-4 w-4" />
                  商品・種類別集計CSV
                </button>
              </div>
            </div>

            {/* Group Rollup Summary Table */}
            <div className="overflow-hidden rounded-xl border border-slate-300 bg-white">
              <div className="border-b border-slate-200 bg-slate-50 px-4 py-3">
                <h3 className="text-xs font-black tracking-wide text-slate-700">
                  グループ別 売上サマリー（板チョコ計・フィリング計・ミニチョコセット計 等）
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50/70 text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5 font-bold">会社</th>
                      <th className="px-4 py-2.5 font-bold">商品グループ</th>
                      <th className="px-4 py-2.5 text-right font-bold">種類数</th>
                      <th className="px-4 py-2.5 text-right font-bold">販売数計</th>
                      <th className="px-4 py-2.5 text-right font-bold">残在庫計</th>
                      <th className="px-4 py-2.5 text-right font-bold">売上金額計</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {salesStats.groupRollup.map((g) => (
                      <tr key={`${g.company}-${g.group}`} className="hover:bg-slate-50">
                        <td className="px-4 py-2.5 font-bold text-slate-600">{g.company}</td>
                        <td className="px-4 py-2.5 font-black text-slate-900">{g.group}</td>
                        <td className="tabular-nums px-4 py-2.5 text-right">{g.variants}種</td>
                        <td className="tabular-nums px-4 py-2.5 text-right font-bold text-emerald-700">
                          {g.soldQty}点
                        </td>
                        <td className="tabular-nums px-4 py-2.5 text-right">
                          {g.remaining} / {g.initialStock}
                        </td>
                        <td className="tabular-nums px-4 py-2.5 text-right font-black text-slate-900">
                          ¥{g.revenue.toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Item 5: Accurate Business-Date / Register / Operator Cash Close Counter */}
            <div className="overflow-hidden rounded-xl border border-slate-300 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3">
                <h3 className="flex items-center gap-1.5 text-xs font-black tracking-wide text-slate-800">
                  <Calculator className="h-4 w-4 text-emerald-700" />
                  レジ締め・金種別現金カウント（営業日・レジ・担当者別に正確に照合）
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={closeDate}
                    onChange={(e) => {
                      const d = e.target.value;
                      setCloseDate(d);
                      setStartingFloat(String(store.settings.dailyFloats[d] ?? 20000));
                    }}
                    className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-bold text-slate-800"
                  >
                    {availableCloseDates.map((d) => (
                      <option key={d} value={d}>
                        営業日: {d}
                      </option>
                    ))}
                  </select>
                  <select
                    value={closeRegisterFilter}
                    onChange={(e) => setCloseRegisterFilter(e.target.value)}
                    className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-bold text-slate-800"
                  >
                    <option value="ALL">レジ: 全端末</option>
                    {availableRegisters.map((r) => (
                      <option key={r} value={r}>
                        レジ: {r}
                      </option>
                    ))}
                  </select>
                  <select
                    value={closeOperatorFilter}
                    onChange={(e) => setCloseOperatorFilter(e.target.value)}
                    className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-bold text-slate-800"
                  >
                    <option value="ALL">担当: 全員</option>
                    {availableOperatorsInSales.map((op) => (
                      <option key={op} value={op}>
                        担当: {op}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => setCashCounts(EMPTY_COUNTS)}
                    className="text-xs font-bold text-slate-500 hover:text-slate-800"
                  >
                    枚数リセット
                  </button>
                </div>
              </div>

              {(store.unsyncedSalesCount > 0 || store.pendingOutboxCount > 0) && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-300 bg-amber-50 px-4 py-2.5 text-xs font-bold text-amber-950">
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 text-amber-600" />
                    <span>
                      未送信のデータが {Math.max(store.unsyncedSalesCount, store.pendingOutboxCount)}件 あります。レジ締め前に同期することを推奨します。
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => store.flushOutbox()}
                    className="rounded-md bg-amber-600 px-3 py-1 text-[11px] font-black text-white hover:bg-amber-700"
                  >
                    今すぐ再送
                  </button>
                </div>
              )}

              <div className="grid gap-4 p-4 lg:grid-cols-12">
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-3 lg:col-span-7">
                  {DENOMINATIONS.map((d) => (
                    <div
                      key={d.key}
                      className="rounded-lg border border-slate-200 bg-slate-50 p-2.5"
                    >
                      <div className="flex items-center justify-between text-[11px] font-bold text-slate-600">
                        <span>{d.label}</span>
                        <span className="tabular-nums text-slate-400">
                          ¥{((cashCounts[d.key] || 0) * d.value).toLocaleString()}
                        </span>
                      </div>
                      <input
                        type="number"
                        min={0}
                        value={cashCounts[d.key] || ''}
                        placeholder="0枚"
                        onChange={(e) =>
                          setCashCounts({
                            ...cashCounts,
                            [d.key]: Math.max(0, Math.round(Number(e.target.value) || 0)),
                          })
                        }
                        className="tabular-nums mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-right text-sm font-black text-slate-900"
                      />
                    </div>
                  ))}
                </div>

                <div className="flex flex-col justify-between rounded-xl border border-slate-200 bg-slate-50 p-4 lg:col-span-5">
                  <div className="space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-600">レジ内現金合計</span>
                      <span className="tabular-nums text-lg font-black text-slate-900">
                        ¥{cashCountTotal.toLocaleString()}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-600">釣銭準備金（{closeDate}）</span>
                      <input
                        type="number"
                        min={0}
                        value={startingFloat}
                        onChange={(e) => setStartingFloat(e.target.value)}
                        className="tabular-nums w-28 rounded-md border border-slate-300 bg-white px-2 py-1 text-right text-sm font-bold"
                      />
                    </div>
                    <div className="flex items-center justify-between border-t border-slate-200 pt-2">
                      <span className="font-bold text-slate-700">純現金増加額（現金 − 準備金）</span>
                      <span className="tabular-nums text-base font-black text-slate-900">
                        ¥{netCashIncrease.toLocaleString()}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-600">
                        対象売上（{closeDate} / {closeRegisterFilter}）
                      </span>
                      <span className="tabular-nums font-bold text-slate-800">
                        ¥{scopedCloseSalesRevenue.toLocaleString()}
                      </span>
                    </div>
                    <div
                      className={`flex items-center justify-between rounded-lg border px-3 py-2 ${
                        cashDiscrepancy === 0
                          ? 'border-emerald-400 bg-emerald-50 text-emerald-900'
                          : 'border-amber-400 bg-amber-50 text-amber-950'
                      }`}
                    >
                      <span className="font-black">過不足額</span>
                      <span className="tabular-nums text-lg font-black">
                        {cashDiscrepancy === 0
                          ? '±¥0（一致）'
                          : `${cashDiscrepancy > 0 ? '+' : ''}¥${cashDiscrepancy.toLocaleString()}`}
                      </span>
                    </div>
                    <input
                      type="text"
                      value={cashNote}
                      onChange={(e) => setCashNote(e.target.value)}
                      placeholder="メモ（例: 閉店締め・担当交代確認）"
                      className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                  </div>

                  <button
                    type="button"
                    disabled={cashSending}
                    onClick={handleSendCashCount}
                    className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-slate-900 py-2.5 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    <Cloud className="h-4 w-4 text-emerald-400" />
                    {cashSending
                      ? '締め結果を保存・同期中...'
                      : 'レジ締め結果を確定・保存（シートにも記録）'}
                  </button>
                </div>
              </div>

              {/* Saved Cash Close History */}
              {store.cashCounts.length > 0 && (
                <div className="border-t border-slate-200 bg-slate-50/70 px-4 py-3">
                  <div className="text-[11px] font-black text-slate-600">
                    保存済みのレジ締め履歴（直近5件）
                  </div>
                  <div className="mt-1.5 divide-y divide-slate-200 text-xs">
                    {store.cashCounts.slice(0, 5).map((rec) => (
                      <div key={rec.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                        <div>
                          <span className="font-mono font-bold text-slate-800">{rec.businessDate}</span>
                          <span className="ml-2 text-slate-500">
                            {rec.registerId} / {rec.operatorName}
                          </span>
                          {rec.note && <span className="ml-2 text-slate-600">（{rec.note}）</span>}
                        </div>
                        <div className="tabular-nums flex items-center gap-3 font-bold">
                          <span>現金 ¥{rec.countedTotal.toLocaleString()}</span>
                          <span
                            className={
                              rec.discrepancy === 0 ? 'text-emerald-700' : 'text-amber-700'
                            }
                          >
                            過不足 {rec.discrepancy >= 0 ? '+' : ''}¥{rec.discrepancy.toLocaleString()}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Item 17: Operator Sales Breakdown & Audit Log */}
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="rounded-xl border border-slate-300 bg-white p-4">
                <h3 className="flex items-center gap-1.5 border-b border-slate-200 pb-2 text-xs font-black text-slate-800">
                  <User className="h-4 w-4 text-emerald-700" />
                  担当者別の会計実績
                </h3>
                {operatorBreakdown.length === 0 ? (
                  <p className="py-4 text-center text-xs text-slate-400">まだ会計記録がありません</p>
                ) : (
                  <div className="mt-2 divide-y divide-slate-100 text-xs">
                    {operatorBreakdown.map((op) => (
                      <div key={op.name} className="flex items-center justify-between py-2">
                        <span className="font-bold text-slate-900">{op.name}</span>
                        <span className="tabular-nums font-bold text-slate-700">
                          {op.count}件 ／ ¥{op.revenue.toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-slate-300 bg-white p-4">
                <h3 className="flex items-center gap-1.5 border-b border-slate-200 pb-2 text-xs font-black text-slate-800">
                  <History className="h-4 w-4 text-slate-700" />
                  操作履歴・監査ログ（直近15件）
                </h3>
                {store.auditLogs.length === 0 ? (
                  <p className="py-4 text-center text-xs text-slate-400">操作履歴はまだありません</p>
                ) : (
                  <div className="mt-2 max-h-52 divide-y divide-slate-100 overflow-y-auto text-[11px]">
                    {store.auditLogs.slice(0, 15).map((log) => (
                      <div key={log.id} className="py-1.5">
                        <div className="flex items-center justify-between text-slate-400">
                          <span className="font-bold text-slate-700">
                            {log.operatorName} ({log.registerId})
                          </span>
                          <span className="font-mono">{formatDateTimeJa(log.timestamp)}</span>
                        </div>
                        <div className="text-slate-600">{log.detail}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Transaction History */}
            <div className="overflow-hidden rounded-xl border border-slate-300 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3">
                <div className="flex items-center gap-2">
                  <h3 className="text-xs font-black tracking-wide text-slate-700">
                    取引履歴（全{store.sales.length}件）
                  </h3>
                  {salesStats.cancelledCount > 0 && (
                    <span className="text-xs text-slate-500">
                      取消済 {salesStats.cancelledCount}件を含む
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setResetTxConfirmText('');
                    setResetTxRestoreStock(true);
                    setResetTxClearCashLogs(true);
                    setResetTxSyncSheet(true);
                    setResetTxModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-red-300 bg-red-50 px-3 py-1.5 text-xs font-black text-red-700 hover:bg-red-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  現在の取引状況を完全削除
                </button>
              </div>

              {store.sales.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-400">
                  会計履歴はまだありません。
                </div>
              ) : (
                <div className="divide-y divide-slate-200">
                  {store.sales.map((sale) => (
                    <div
                      key={sale.id}
                      className={`flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 ${
                        sale.status === 'cancelled' ? 'bg-slate-50 opacity-60' : ''
                      }`}
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-black text-slate-900">
                            {sale.receiptNo}
                          </span>
                          <span className="font-mono text-xs text-slate-500">
                            {formatDateTimeJa(sale.timestamp)}
                          </span>
                          {sale.status === 'cancelled' ? (
                            <span className="rounded bg-red-100 px-2 py-0.5 text-[10px] font-bold text-red-700">
                              取消済（在庫復元）
                            </span>
                          ) : (
                            <span className="rounded bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                              完了
                            </span>
                          )}
                          {sale.sheetSynced ? (
                            <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-bold text-sky-800">
                              シート同期済
                            </span>
                          ) : store.settings.spreadsheet.enabled ? (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                              未送信
                            </span>
                          ) : null}
                        </div>
                        <div className="text-xs text-slate-700">
                          {sale.items.map((i) => `${i.name} ×${i.quantity}`).join(' ／ ')}
                        </div>
                      </div>

                      <div className="flex items-center gap-3">
                        <div className="text-right">
                          <div
                            className={`tabular-nums text-base font-black ${
                              sale.status === 'cancelled'
                                ? 'line-through text-slate-400'
                                : 'text-slate-900'
                            }`}
                          >
                            ¥{sale.totalAmount.toLocaleString()}
                          </div>
                          <div className="tabular-nums text-[11px] text-slate-500">
                            預 ¥{sale.receivedAmount.toLocaleString()} ／ 釣 ¥
                            {sale.changeAmount.toLocaleString()}
                          </div>
                        </div>

                        {sale.status === 'completed' && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setReceiptModalSale(sale)}
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 text-xs font-bold text-emerald-900 hover:bg-emerald-100"
                              title="クラウドレシートQRを再表示"
                            >
                              <Receipt className="h-3.5 w-3.5" />
                              レシートQR
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                if (
                                  window.confirm(
                                    `取引 ${sale.receiptNo}（¥${sale.totalAmount.toLocaleString()}）を取り消して在庫を元に戻しますか？`
                                  )
                                ) {
                                  await store.cancelSale(sale.id);
                                  showToast(`${sale.receiptNo} を取り消し、在庫を復元しました`);
                                }
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-100"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              取消
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ================= TAB 4: GOOGLE SPREADSHEET SYNC ================= */}
        {tab === 'sheets' && (
          <div className="space-y-4">
            {/* Step-by-Step Setup Card */}
            <div className="rounded-xl border border-slate-300 bg-white p-5">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
                <div>
                  <h2 className="flex items-center gap-2 text-base font-black text-slate-900">
                    <FileSpreadsheet className="h-5 w-5 text-emerald-700" />
                    Googleスプレッドシート リアルタイム連携（無料・インストール不要）
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    Google Apps Script（GAS）をスプレッドシートに貼り付けるだけで、会計確定・取消・在庫変更のたびにリアルタイム自動更新されます。
                    <strong>
                      昨年の実績シート（シフト表・全体収支＆金種突合・手入力予備レジ）と統合されており、「シフト表」の氏名欄はPOS担当者リストへ自動連携、商品追加や価格/在庫修正も15秒ごとにPOS側へ反映されます。
                    </strong>
                  </p>
                </div>
                <span
                  className={`rounded-md px-3 py-1 text-xs font-black ${
                    store.settings.spreadsheet.enabled && store.settings.spreadsheet.webAppUrl
                      ? 'bg-emerald-100 text-emerald-900'
                      : 'bg-slate-200 text-slate-700'
                  }`}
                >
                  {store.settings.spreadsheet.enabled && store.settings.spreadsheet.webAppUrl
                    ? `連携中：${store.settings.spreadsheet.spreadsheetTitle || '設定済'}`
                    : '未連携'}
                </span>
              </div>

              {/* 8 Functional Sheets preview (plus 導入ガイド) */}
              <div className="mt-4 grid gap-2 sm:grid-cols-4">
                {[
                  { name: 'シフト表', desc: '4桁番号＋氏名・人数自動計＆POS担当者自動連携' },
                  { name: '全体収支・精算まとめ', desc: '予定総額・達成率・団体別精算・1円〜1万円金種突合' },
                  { name: '商品マスタ・在庫', desc: '種類別・品番/JAN・予定総額・残在庫と売上' },
                  { name: 'グループ別集計', desc: '板チョコ計・フィリング計等の自動集計' },
                  { name: '売上履歴', desc: '全会計明細と取消ステータスを自動追記' },
                  { name: '日別売上サマリー', desc: '複数日開催の売上推移と会社別内訳' },
                  { name: '現金点検（金種表）', desc: 'POSレジ締め金種カウントと過不足履歴ログ' },
                  { name: '手入力レジ（予備・PC用）', desc: '品番をカンマ区切りで入力。数量は *2 などで指定（GAS保存後）' },
                  { name: 'バーコード一覧', desc: '商品番号の店内用バーコード（CODE128）' },
                ].map((s) => (
                  <div
                    key={s.name}
                    className="rounded-lg border border-slate-200 bg-slate-50 p-2.5"
                  >
                    <div className="text-xs font-black text-slate-900">{s.name}</div>
                    <div className="mt-0.5 text-[11px] leading-snug text-slate-600">{s.desc}</div>
                  </div>
                ))}
              </div>

                <div className="mt-5 space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-black text-slate-800">
                      かんたん連携手順（初回のみ・約2分）
                    </div>
                    <a
                      href={templateDownloadUrl}
                      download="fairtrade-bazaar-pos-template.xlsx"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800"
                    >
                      <Download className="h-3.5 w-3.5 text-emerald-400" />
                      スプレッドシート雛形(.xlsx)をダウンロード
                    </a>
                    <a
                      href={sheetDocUrlDraft.trim() || PROJECT_CONFIG.spreadsheetDocUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-700 bg-white px-3 py-1.5 text-xs font-bold text-emerald-900 hover:bg-emerald-50"
                    >
                      <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-700" />
                      連携先シートを開く（{sheetTitleDraft || PROJECT_CONFIG.spreadsheetTitle}）
                      <ExternalLink className="h-3 w-3 text-emerald-700" />
                    </a>
                  </div>
                <ol className="space-y-2 text-xs leading-relaxed text-slate-700">
                  <li className="flex flex-wrap items-center gap-2">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[11px] font-black text-white">
                      1
                    </span>
                    <span>
                      連携用のGoogle Apps Scriptコードをコピーします：
                    </span>
                    <button
                      type="button"
                      onClick={copyGasCode}
                      className="inline-flex items-center gap-1 rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-800"
                    >
                      {gasCopied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      {gasCopied ? 'コピー完了！' : 'GASコードをコピー'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowGasPreview((v) => !v)}
                      className="text-xs font-bold text-slate-600 underline"
                    >
                      {showGasPreview ? 'コードを隠す' : 'コードを表示'}
                    </button>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[11px] font-black text-white">
                      2
                    </span>
                    <span>
                      連携したいGoogleスプレッドシートを開き、メニューの
                      <strong>「拡張機能」→「Apps Script」</strong>
                      を開いて、元のコードを消して貼り付け・保存します。
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[11px] font-black text-white">
                      3
                    </span>
                    <span>
                      右上の<strong>「デプロイ」→「新しいデプロイ」</strong>から、種類を
                      <strong>「ウェブアプリ」</strong>、アクセスできるユーザーを
                      <strong>「全員」</strong>にしてデプロイし、発行されたURL（
                      <code className="rounded bg-white px-1">.../exec</code>）を下に貼り付けます。
                    </span>
                  </li>
                </ol>

                {showGasPreview && (
                  <pre className="mt-2 max-h-60 overflow-auto rounded-lg border border-slate-300 bg-slate-950 p-3 font-mono text-[11px] text-emerald-200">
                    {GAS_SCRIPT_SOURCE}
                  </pre>
                )}
              </div>

              {/* URL Form */}
              <form onSubmit={handleSaveSheetConfig} className="mt-5 space-y-3">
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-xs font-bold text-emerald-950">
                      連携先GoogleスプレッドシートURL（いつでも別シートへ置き換え可能）
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setSheetDocUrlDraft(PROJECT_CONFIG.spreadsheetDocUrl);
                        setSheetTitleDraft(PROJECT_CONFIG.spreadsheetTitle);
                      }}
                      className="text-[11px] font-bold text-emerald-800 underline hover:text-emerald-950"
                    >
                      既定（{PROJECT_CONFIG.spreadsheetTitle}）に戻す
                    </button>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-12">
                    <input
                      type="text"
                      value={sheetTitleDraft}
                      onChange={(e) => setSheetTitleDraft(e.target.value)}
                      placeholder={PROJECT_CONFIG.spreadsheetTitle}
                      className="sm:col-span-4 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-900"
                    />
                    <input
                      type="url"
                      value={sheetDocUrlDraft}
                      onChange={(e) => setSheetDocUrlDraft(e.target.value)}
                      placeholder={PROJECT_CONFIG.spreadsheetDocUrl}
                      className="sm:col-span-8 rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-700">
                    Google Apps Script ウェブアプリURL
                  </label>
                  <div className="mt-1 flex flex-col gap-2 sm:flex-row">
                    <input
                      type="url"
                      value={sheetUrlDraft}
                      onChange={(e) => {
                        setSheetUrlDraft(e.target.value);
                        setSheetKeyDraft(getSheetWriteKey(e.target.value));
                      }}
                      placeholder="https://script.google.com/macros/s/AKfycb.../exec"
                      className="flex-1 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-xs text-slate-900"
                    />
                    <button
                      type="button"
                      disabled={sheetBusy || !sheetUrlDraft.trim()}
                      onClick={handleTestSheetConnection}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-40"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${sheetBusy ? 'animate-spin' : ''}`} />
                      接続テスト
                    </button>
                  </div>
                </div>

                <label className="block text-xs font-bold text-slate-700">
                  レジ端末の書き込みキー（閲覧専用端末は空欄）
                  <input type="password" autoComplete="off" value={sheetKeyDraft}
                    onChange={(e) => setSheetKeyDraft(e.target.value)}
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2" />
                  <span className="mt-1 block font-normal">Apps Script の「プロジェクトの設定」→「スクリプト プロパティ」に POS_WRITE_KEY を追加し、同じ値を入力してください。既存のデプロイは新しいバージョンに更新してください。</span>
                </label>

                {sheetTestMsg && (
                  <div
                    className={`rounded-lg border px-3.5 py-2.5 text-xs font-bold ${
                      sheetTestMsg.ok
                        ? 'border-emerald-400 bg-emerald-50 text-emerald-950'
                        : 'border-red-300 bg-red-50 text-red-800'
                    }`}
                  >
                    {sheetTestMsg.text}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-5 pt-1 text-xs font-bold text-slate-700">
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={sheetEnabledDraft}
                      onChange={(e) => setSheetEnabledDraft(e.target.checked)}
                      className="h-4 w-4 accent-emerald-700"
                    />
                    スプレッドシート連携を有効にする
                  </label>
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={sheetAutoDraft}
                      onChange={(e) => setSheetAutoDraft(e.target.checked)}
                      className="h-4 w-4 accent-emerald-700"
                    />
                    会計確定・取消・在庫変更時にリアルタイム自動同期する
                  </label>
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={sheetAutoPullDraft}
                      onChange={(e) => setSheetAutoPullDraft(e.target.checked)}
                      className="h-4 w-4 accent-emerald-700"
                    />
                    スプレッドシートの直接編集を15秒ごとにPOSへ自動反映する
                  </label>
                </div>

                <div className="pt-2">
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-5 py-2.5 text-xs font-bold text-white hover:bg-emerald-800"
                  >
                    <Save className="h-4 w-4" />
                    連携設定を保存
                  </button>
                </div>
              </form>
            </div>

            {/* Item 4: Outbox Queue Status & Sync Conflict Resolution */}
            {(store.outbox.length > 0 || store.syncConflicts.length > 0) && (
              <div className="space-y-3 rounded-xl border-2 border-amber-400 bg-amber-50 p-4">
                {store.outbox.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-black text-amber-950">
                        オフライン送信待ちキュー（{store.outbox.length}件）
                      </div>
                      <p className="text-[11px] text-amber-900">
                        通信復旧時に自動で順次再送されます。最後のエラー：
                        {store.outbox[0]?.lastError || '送信待機中'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        const r = await store.flushOutbox();
                        showToast(
                          r.ok
                            ? `${r.processed}件の未送信データを同期しました`
                            : r.error ?? '再送に失敗しました'
                        );
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-amber-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-amber-800"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      今すぐ再送する
                    </button>
                  </div>
                )}

                {store.syncConflicts.length > 0 && (
                  <div className="space-y-2 border-t border-amber-300 pt-3">
                    <div className="text-xs font-black text-red-800">
                      編集の競合を検出しました（{store.syncConflicts.length}件）
                    </div>
                    {store.syncConflicts.map((conf) => (
                      <div
                        key={conf.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-white p-3 text-xs"
                      >
                        <div>
                          <div className="font-black text-slate-900">{conf.productName}</div>
                          <div className="text-[11px] text-slate-600">
                            この端末: ¥{conf.localProduct.price} / 在庫{conf.localProduct.stock} ⇔
                            シート側: ¥{conf.remoteProduct.price} / 在庫{conf.remoteProduct.stock}
                          </div>
                        </div>
                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            onClick={() => store.resolveSyncConflict(conf.id, 'use_remote')}
                            className="rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-[11px] font-bold text-slate-800"
                          >
                            シート側を採用
                          </button>
                          <button
                            type="button"
                            onClick={() => store.resolveSyncConflict(conf.id, 'force_local')}
                            className="rounded-md bg-slate-900 px-2.5 py-1.5 text-[11px] font-bold text-white"
                          >
                            端末側で上書き
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Manual Push / Pull Controls */}
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="rounded-xl border border-slate-300 bg-white p-5">
                <h3 className="text-sm font-black text-slate-900">
                  POS → スプレッドシートへ一括同期（Push）
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  現在の全商品マスタ（種類別在庫）・全売上履歴・グループ別集計・日別サマリーをスプレッドシートへ即時反映します。初回のシート作成や、未送信データ（現在 {store.unsyncedSalesCount}件）の一括送信に使います。
                </p>
                {store.settings.spreadsheet.lastSyncedAt && (
                  <p className="mt-2 font-mono text-[11px] text-slate-500">
                    最終同期：{formatDateTimeJa(store.settings.spreadsheet.lastSyncedAt)}
                  </p>
                )}
                {store.sheetSyncError && (
                  <p className="mt-2 text-xs font-bold text-red-600">{store.sheetSyncError}</p>
                )}
                <div className="mt-4 flex flex-col gap-2">
                  <button
                    type="button"
                    disabled={
                      store.sheetSyncState === 'syncing' || !store.settings.spreadsheet.webAppUrl
                    }
                    onClick={async () => {
                      const res = await store.syncAllToSheet();
                      showToast(
                        res.ok
                          ? '全データをGoogleスプレッドシートへ同期しました！'
                          : res.error ?? '同期に失敗しました'
                      );
                    }}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-700 py-2.5 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-40"
                  >
                    <Cloud className="h-4 w-4" />
                    {store.sheetSyncState === 'syncing'
                      ? '同期中...'
                      : '今すぐスプレッドシートへ全同期する'}
                  </button>
                  <button
                    type="button"
                    disabled={
                      store.sheetSyncState === 'syncing' || !store.settings.spreadsheet.webAppUrl
                    }
                    onClick={async () => {
                      const res = await store.reconcileSheetStock();
                      showToast(
                        res.ok
                          ? '売上履歴からシートの残り在庫を整合リカバリしました'
                          : res.error ?? 'リカバリに失敗しました'
                      );
                    }}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    売上履歴から残り在庫を整合リカバリ
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-slate-300 bg-white p-5">
                <h3 className="text-sm font-black text-slate-900">
                  スプレッドシート → POSへ商品を取り込む（Pull）
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  事前にみんなでスプレッドシートの「商品マスタ・在庫」シートに入力した商品・種類・JANコード・在庫数を、このレジ端末へ一括読み込みします。
                </p>
                <div className="mt-4 flex gap-2">
                  <button
                    type="button"
                    disabled={
                      store.sheetSyncState === 'syncing' || !store.settings.spreadsheet.webAppUrl
                    }
                    onClick={async () => {
                      const res = await store.pullProductsFromSheet('merge');
                      showToast(
                        res.ok
                          ? `スプレッドシートから${res.count}件の商品を取り込みました`
                          : res.error ?? '読み込みに失敗しました'
                      );
                    }}
                    className="flex-1 rounded-lg bg-slate-900 py-2.5 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-40"
                  >
                    追加・更新取込
                  </button>
                  <button
                    type="button"
                    disabled={
                      store.sheetSyncState === 'syncing' || !store.settings.spreadsheet.webAppUrl
                    }
                    onClick={async () => {
                      if (
                        !window.confirm(
                          'この端末の登録・解除済みJANと未送信の編集を保持し、その他の商品情報をシートで置き換えます。よろしいですか？'
                        )
                      ) {
                        return;
                      }
                      const res = await store.pullProductsFromSheet('replace');
                      showToast(
                        res.ok
                          ? `${res.count}件の商品でマスタを置き換えました`
                          : res.error ?? '読み込みに失敗しました'
                      );
                    }}
                    className="flex-1 rounded-lg border border-slate-300 bg-white py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  >
                    全置換で取込
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ================= TAB 5: SETTINGS & BARCODE PRINT ================= */}
        {tab === 'settings' && (
          <div className="space-y-4">
            <form
              onSubmit={handleSaveSettings}
              className="no-print space-y-5 rounded-xl border border-slate-300 bg-white p-5"
            >
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <h2 className="text-sm font-black text-slate-900">
                  バザー基本情報・お客さん画面メッセージ設定
                </h2>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-800"
                >
                  <Save className="h-4 w-4" />
                  設定を保存
                </button>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="text-xs font-bold text-slate-600">店舗・バザー名</label>
                  <input
                    type="text"
                    value={settingsDraft.bazaarName}
                    onChange={(e) =>
                      setSettingsDraft({ ...settingsDraft, bazaarName: e.target.value })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold"
                  />
                </div>
                <div>
                  <label className="text-xs font-bold text-slate-600">サブタイトル</label>
                  <input
                    type="text"
                    value={settingsDraft.subtitle}
                    onChange={(e) =>
                      setSettingsDraft({ ...settingsDraft, subtitle: e.target.value })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="text-xs font-bold text-slate-600">目標売上（円）</label>
                  <input
                    type="number"
                    min={0}
                    value={settingsDraft.targetRevenue ?? 50000}
                    onChange={(e) =>
                      setSettingsDraft({
                        ...settingsDraft,
                        targetRevenue: Math.max(0, Math.round(Number(e.target.value) || 0)),
                      })
                    }
                    className="tabular-nums mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold"
                  />
                </div>
                <div>
                  <label className="text-xs font-bold text-slate-600">この端末のレジ番号（伝票接頭辞）</label>
                  <input
                    type="text"
                    maxLength={6}
                    value={settingsDraft.registerId ?? 'R1'}
                    onChange={(e) =>
                      setSettingsDraft({
                        ...settingsDraft,
                        registerId: e.target.value.toUpperCase(),
                      })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm font-bold"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="text-xs font-bold text-slate-600">
                    担当者リスト（交代ドロップダウンの候補）
                  </label>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {(settingsDraft.operators || []).map((op) => (
                      <span
                        key={op}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1 text-xs font-bold text-slate-800"
                      >
                        {op}
                        {(settingsDraft.operators || []).length > 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              setSettingsDraft({
                                ...settingsDraft,
                                operators: settingsDraft.operators.filter((x) => x !== op),
                              })
                            }
                            className="text-slate-400 hover:text-red-600"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </span>
                    ))}
                    <div className="flex items-center gap-1">
                      <input
                        type="text"
                        value={newOperatorDraft}
                        onChange={(e) => setNewOperatorDraft(e.target.value)}
                        placeholder="担当者名を追加..."
                        className="w-36 rounded-md border border-slate-300 px-2 py-1 text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const clean = newOperatorDraft.trim();
                          if (!clean) return;
                          setSettingsDraft({
                            ...settingsDraft,
                            operators: Array.from(
                              new Set([...(settingsDraft.operators || []), clean])
                            ),
                          });
                          setNewOperatorDraft('');
                        }}
                        className="rounded-md bg-slate-900 px-2.5 py-1 text-xs font-bold text-white"
                      >
                        追加
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Cloud Receipt ON/OFF Toggle */}
              <div className="border-t border-slate-200 pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-black text-slate-800">
                      クラウドレシート機能（会計完了時にQRコードを発行）
                    </h3>
                    <p className="text-xs text-slate-500">
                      お客さんがスマホのカメラでQRを読み取ると、ログイン不要でお買い上げ明細を表示・画像保存できます。
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settingsDraft.cloudReceiptEnabled !== false}
                    onClick={() =>
                      setSettingsDraft({
                        ...settingsDraft,
                        cloudReceiptEnabled: settingsDraft.cloudReceiptEnabled === false,
                      })
                    }
                    className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-black transition ${
                      settingsDraft.cloudReceiptEnabled !== false
                        ? 'bg-emerald-700 text-white hover:bg-emerald-800'
                        : 'bg-slate-200 text-slate-700 hover:bg-slate-300'
                    }`}
                  >
                    <span
                      className={`inline-block h-2.5 w-2.5 rounded-full ${
                        settingsDraft.cloudReceiptEnabled !== false ? 'bg-emerald-300' : 'bg-slate-400'
                      }`}
                    />
                    {settingsDraft.cloudReceiptEnabled !== false ? 'ON（発行する）' : 'OFF（非表示）'}
                  </button>
                </div>
              </div>

              {/* Impact Message Tiers */}
              <div className="border-t border-slate-200 pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-black text-slate-800">
                      お買い物合計に応じた応援メッセージ（お客さん画面に表示）
                    </h3>
                    <p className="text-xs text-slate-500">
                      購入商品の生産国名と組み合わせて自動表示されます。不要な場合はOFFにできます。
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={settingsDraft.impactMessageEnabled !== false}
                      onClick={() =>
                        setSettingsDraft({
                          ...settingsDraft,
                          impactMessageEnabled: settingsDraft.impactMessageEnabled === false,
                        })
                      }
                      className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-black transition ${
                        settingsDraft.impactMessageEnabled !== false
                          ? 'bg-emerald-700 text-white hover:bg-emerald-800'
                          : 'bg-slate-200 text-slate-700 hover:bg-slate-300'
                      }`}
                    >
                      <span
                        className={`inline-block h-2.5 w-2.5 rounded-full ${
                          settingsDraft.impactMessageEnabled !== false ? 'bg-emerald-300' : 'bg-slate-400'
                        }`}
                      />
                      {settingsDraft.impactMessageEnabled !== false ? 'ON（表示する）' : 'OFF（非表示）'}
                    </button>
                    {settingsDraft.impactMessageEnabled !== false && (
                      <button
                        type="button"
                        onClick={() =>
                          setSettingsDraft({
                            ...settingsDraft,
                            impactTiers: [
                              ...settingsDraft.impactTiers,
                              { minAmount: 1500, title: 'あたたかいご支援をありがとう！', message: '' },
                            ],
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        段階を追加
                      </button>
                    )}
                  </div>
                </div>

                {settingsDraft.impactMessageEnabled === false ? (
                  <div className="mt-3 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-3.5 py-3 text-xs font-bold text-slate-500">
                    応援メッセージは現在 OFF です（お客さん画面の会計中・会計完了画面で非表示になります）。再度 ON にすると設定済みメッセージが復元されます。
                  </div>
                ) : (
                  <div className="mt-3 space-y-2">
                    {settingsDraft.impactTiers.map((tier, idx) => (
                      <div
                        key={idx}
                        className="grid gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:grid-cols-12"
                      >
                        <div className="sm:col-span-2">
                          <label className="text-[11px] font-bold text-slate-500">金額以上(円)</label>
                          <input
                            type="number"
                            min={0}
                            value={tier.minAmount}
                            onChange={(e) => {
                              const next = [...settingsDraft.impactTiers];
                              next[idx] = { ...tier, minAmount: Number(e.target.value) || 0 };
                              setSettingsDraft({ ...settingsDraft, impactTiers: next });
                            }}
                            className="tabular-nums mt-0.5 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold"
                          />
                        </div>
                        <div className="sm:col-span-4">
                          <label className="text-[11px] font-bold text-slate-500">見出しタイトル</label>
                          <input
                            type="text"
                            value={tier.title}
                            onChange={(e) => {
                              const next = [...settingsDraft.impactTiers];
                              next[idx] = { ...tier, title: e.target.value };
                              setSettingsDraft({ ...settingsDraft, impactTiers: next });
                            }}
                            className="mt-0.5 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold"
                          />
                        </div>
                        <div className="sm:col-span-5">
                          <label className="text-[11px] font-bold text-slate-500">メッセージ本文</label>
                          <input
                            type="text"
                            value={tier.message}
                            onChange={(e) => {
                              const next = [...settingsDraft.impactTiers];
                              next[idx] = { ...tier, message: e.target.value };
                              setSettingsDraft({ ...settingsDraft, impactTiers: next });
                            }}
                            className="mt-0.5 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                          />
                        </div>
                        <div className="flex items-end justify-end sm:col-span-1">
                          {settingsDraft.impactTiers.length > 1 && (
                            <button
                              type="button"
                              onClick={() => {
                                setSettingsDraft({
                                  ...settingsDraft,
                                  impactTiers: settingsDraft.impactTiers.filter((_, i) => i !== idx),
                                });
                              }}
                              className="rounded-md p-2 text-slate-400 hover:bg-red-50 hover:text-red-600"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </form>

            {/* Backup & Transfer */}
            <div className="no-print rounded-xl border border-slate-300 bg-white p-5">
              <h2 className="text-sm font-black text-slate-900">
                バックアップ・端末間のデータ移行（写真含むフルバックアップ）
              </h2>
              <p className="mt-1 text-xs text-slate-600">
                商品写真も含めて丸ごと別端末（Chromebook → Windowsタブレット等）へ移行したい場合はJSONバックアップを使えます。
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() =>
                    exportBackupJson(store.settings, store.products, store.sales, store.cashCounts)
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800"
                >
                  <Download className="h-4 w-4" />
                  全データJSON保存
                </button>
                <button
                  type="button"
                  onClick={() => backupFileRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  <Upload className="h-4 w-4" />
                  JSON検証＆安全復元
                </button>
                {store.hasPreRestoreSnapshot && (
                  <button
                    type="button"
                    onClick={async () => {
                      if (window.confirm('直前の復元前自動退避データへ戻しますか？')) {
                        const res = await store.restorePreRestoreSnapshot();
                        showToast(res.ok ? '復元前のデータに戻しました' : res.error ?? '失敗しました');
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400 bg-amber-50 px-3.5 py-2 text-xs font-bold text-amber-950 hover:bg-amber-100"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    直前の自動退避から戻す
                  </button>
                )}
                <input
                  ref={backupFileRef}
                  type="file"
                  accept="application/json,.json"
                  className="hidden"
                  onChange={(e) => handleBackupImport(e.target.files?.[0])}
                />
                <button
                  type="button"
                  onClick={() => {
                    setResetTxConfirmText('');
                    setResetTxRestoreStock(true);
                    setResetTxClearCashLogs(true);
                    setResetTxSyncSheet(true);
                    setResetTxModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 bg-red-600 px-3.5 py-2 text-xs font-black text-white hover:bg-red-700"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  現在の取引状況を完全削除
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (window.confirm('売上履歴だけをすべて消去しますか？（在庫やレジ締め履歴は残ります）')) {
                      await store.clearAllSales();
                      showToast('売上履歴のみをリセットしました');
                    }
                  }}
                  className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-bold text-red-700 hover:bg-red-100"
                >
                  売上履歴のみ消去
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (window.confirm('登録商品をすべて削除しますか？')) {
                      await store.clearAllProducts();
                      showToast('全商品を削除しました');
                    }
                  }}
                  className="rounded-lg border border-red-200 bg-white px-3.5 py-2 text-xs font-bold text-red-700 hover:bg-red-50"
                >
                  全商品削除
                </button>
              </div>
            </div>

            {/* Test JAN Barcode Sheet */}
            <div className="rounded-xl border border-slate-300 bg-white p-5">
              <div className="no-print flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-black text-slate-900">
                    テスト用 JANバーコードシート（画面読取・印刷対応）
                  </h2>
                  <p className="mt-1 text-xs text-slate-600">
                    手元のチョコ（4524295004032 / 4524295002205）だけでなく、他の登録商品のバーコードもここで表示・印刷してテストできます。
                  </p>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setShowBarcodeSheet((v) => !v)}
                    className="rounded-lg border border-slate-300 bg-slate-50 px-3.5 py-2 text-xs font-bold text-slate-800 hover:bg-slate-100"
                  >
                    {showBarcodeSheet ? '一覧を閉じる' : 'バーコード一覧を表示'}
                  </button>
                  {showBarcodeSheet && (
                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-bold text-white hover:bg-slate-800"
                    >
                      <Printer className="h-4 w-4" />
                      印刷
                    </button>
                  )}
                </div>
              </div>

              {showBarcodeSheet && (
                <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {store.products
                    .filter((p) => p.jan)
                    .map((p) => (
                      <div
                        key={p.id}
                        className="flex flex-col items-center rounded-xl border border-slate-300 bg-white p-3 text-center"
                      >
                        <div className="text-xs font-black text-slate-900">{p.name}</div>
                        <div className="text-[11px] text-slate-500">
                          {p.company} ・ ¥{p.price.toLocaleString()} ・ 在庫{p.stock}
                        </div>
                        <JanBarcodeSvg
                          jan={p.jan}
                          height={52}
                          width={1.7}
                          className="mt-1 max-w-full"
                        />
                      </div>
                    ))}
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {/* ================= PRODUCT FORM MODAL ================= */}
      {editingForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-xs sm:p-5">
          <form
            onSubmit={handleSaveProduct}
            className="animate-pop-in max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-300 bg-slate-50 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900 px-5 py-3.5 text-white">
              <h2 className="text-base font-black">
                {isNewProduct ? '商品を新規登録（種類別管理）' : '商品情報を編集'}
              </h2>
              <button
                type="button"
                onClick={closeForm}
                className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-4 p-5">
              {formError && (
                <div className="rounded-lg border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-700">
                  {formError}
                </div>
              )}

              {/* JAN & Supplier Product Code */}
              <div className="rounded-xl border border-slate-300 bg-white p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-bold text-slate-700">
                    JANコード（市販バーコード）＆ 商品番号（シャプラニール雑貨等）
                  </label>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setJanScannerOpen((v) => {
                          const next = !v;
                          if (next) setPhotoCameraOpen(false);
                          return next;
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-slate-800"
                    >
                      <Camera className="h-3.5 w-3.5" />
                      {janScannerOpen ? 'カメラ停止' : 'カメラでJAN読取'}
                    </button>
                  </div>
                </div>

                {janScannerOpen && (
                  <div className="mt-2.5">
                    <BarcodeScanner
                      mode="jan"
                      active={janScannerOpen}
                      onDetected={(code) => {
                        setEditingForm((prev) => (prev ? { ...prev, jan: code } : prev));
                        setJanScannerOpen(false);
                        setTimeout(() => nameInputRef.current?.focus(), 80);
                      }}
                      overlayMessage="パッケージ裏のJANバーコードをかざしてください"
                    />
                  </div>
                )}

                <div className="mt-2 grid gap-2 sm:grid-cols-3">
                  <div className="sm:col-span-2">
                    <input
                      type="text"
                      autoCapitalize="characters"
                      value={editingForm.jan}
                      onChange={(e) =>
                        setEditingForm({ ...editingForm, jan: normalizeJan(e.target.value) })
                      }
                      placeholder="JAN / 例: BD0105039707"
                      className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-sm font-bold tracking-wider"
                    />
                  </div>
                  <div>
                    <input
                      type="text"
                      value={editingForm.productCode}
                      onChange={(e) =>
                        setEditingForm({ ...editingForm, productCode: e.target.value })
                      }
                      placeholder="商品番号(例: 39141)"
                      className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-sm font-bold"
                    />
                  </div>
                </div>
                {editingForm.jan.length >= 8 && (
                  <div className="mt-1 text-[11px]">
                    {isSupportedBarcode(editingForm.jan) ? (
                      <span className="font-bold text-emerald-700">
                        ✓ 対応するバーコード形式です
                      </span>
                    ) : (
                      <span className="text-amber-700">
                        ※ 標準JAN桁数/チェックディジットと異なりますが登録は可能です
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* Hierarchy: Company -> Group -> Variant -> Display Name */}
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="text-xs font-bold text-slate-700">会社・仕入れ先 *</label>
                  <input
                    list="company-presets"
                    value={editingForm.company}
                    onChange={(e) => setEditingForm({ ...editingForm, company: e.target.value })}
                    placeholder="例: People Tree / シャプラニール"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold"
                  />
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {COMPANY_PRESETS.map((co) => (
                      <button
                        key={co}
                        type="button"
                        onClick={() => setEditingForm({ ...editingForm, company: co })}
                        className={`rounded-md px-2 py-0.5 text-[11px] font-bold transition ${
                          editingForm.company === co
                            ? 'bg-emerald-700 text-white'
                            : 'border border-slate-300 bg-slate-50 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {co}
                      </button>
                    ))}
                  </div>
                  <datalist id="company-presets">
                    {COMPANY_PRESETS.map((c) => (
                      <option key={c} value={c} />
                    ))}
                  </datalist>
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-700">
                    商品グループ（親分類）*
                  </label>
                  <input
                    list="group-presets"
                    value={editingForm.group}
                    onChange={(e) => setEditingForm({ ...editingForm, group: e.target.value })}
                    placeholder="例: チョコ・板チョコ / チョコ・フィリング"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold"
                  />
                  <datalist id="group-presets">
                    {GROUP_PRESETS.map((g) => (
                      <option key={g} value={g} />
                    ))}
                  </datalist>
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-700">
                    種類・フレーバー・柄（細かい分類）
                  </label>
                  <input
                    type="text"
                    value={editingForm.variant}
                    onChange={(e) => {
                      const v = e.target.value;
                      setEditingForm((prev) => {
                        if (!prev) return prev;
                        const suggested = v
                          ? `${prev.group.replace(/^チョコ・/, '')}（${v}）`
                          : prev.name;
                        const shouldAutoFill =
                          isNewProduct &&
                          (!prev.name ||
                            prev.name ===
                              `${prev.group.replace(/^チョコ・/, '')}（${prev.variant}）`);
                        return {
                          ...prev,
                          variant: v,
                          name: shouldAutoFill ? suggested : prev.name,
                        };
                      });
                    }}
                    placeholder="例: オーガニック オレンジ / プラリネ / イエティ 白"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-700">表示用の正式商品名 *</label>
                  <input
                    ref={nameInputRef}
                    type="text"
                    required
                    value={editingForm.name}
                    onChange={(e) => setEditingForm({ ...editingForm, name: e.target.value })}
                    placeholder="例: 板チョコ（オーガニック オレンジ）"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-700">販売価格（税込・手入力・1円以上）*</label>
                  <div className="relative mt-1">
                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm font-black text-slate-500">
                      ¥
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      required
                      value={editingForm.price}
                      onChange={(e) => {
                        const normalized = e.target.value
                          .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
                          .replace(/[^0-9]/g, '');
                        setEditingForm({ ...editingForm, price: normalized });
                      }}
                      placeholder="例: 550"
                      className="tabular-nums w-full rounded-lg border border-slate-300 bg-white py-2 pl-7 pr-3 text-sm font-bold"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-700">現在在庫数（個）*</label>
                  <input
                    type="number"
                    min={0}
                    required
                    value={editingForm.stock}
                    onChange={(e) => setEditingForm({ ...editingForm, stock: e.target.value })}
                    className="tabular-nums mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-700">仕入原価（円・任意・粗利分析用）</label>
                  <input
                    type="number"
                    min={0}
                    value={editingForm.costPrice}
                    onChange={(e) => setEditingForm({ ...editingForm, costPrice: e.target.value })}
                    placeholder="例: 350"
                    className="tabular-nums mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-700">オフライン割当上限（複数レジ用・任意）</label>
                  <input
                    type="number"
                    min={0}
                    value={editingForm.offlineQuota}
                    onChange={(e) => setEditingForm({ ...editingForm, offlineQuota: e.target.value })}
                    placeholder="空欄で制限なし"
                    className="tabular-nums mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-700">生産国プリセット</label>
                  <select
                    value={editingForm.countryCode}
                    onChange={(e) => {
                      const preset = getCountryPreset(e.target.value);
                      setEditingForm({
                        ...editingForm,
                        countryCode: preset.code,
                        countryName: preset.name,
                        region: preset.region,
                      });
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    {COUNTRY_PRESETS.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.flag} {c.name}（{c.region}）
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-700">生産国表示名</label>
                  <input
                    type="text"
                    value={editingForm.countryName}
                    onChange={(e) =>
                      setEditingForm({ ...editingForm, countryName: e.target.value })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  />
                </div>
              </div>

              {/* Photo Upload & Live Camera Capture */}
              <div className="rounded-xl border border-slate-300 bg-white p-3.5">
                <label className="text-xs font-bold text-slate-700">
                  商品写真（お客さん画面に表示・自動で軽量圧縮されます）
                </label>
                <div className="mt-2 flex flex-wrap items-center gap-2.5">
                  {editingForm.imageDataUrl ? (
                    <img
                      src={editingForm.imageDataUrl}
                      alt="プレビュー"
                      className="h-20 w-28 rounded-lg border border-slate-200 bg-white object-contain p-0.5"
                    />
                  ) : (
                    <div className="flex h-20 w-28 items-center justify-center rounded-lg border border-dashed border-slate-300 bg-slate-50 text-xs text-slate-400">
                      画像なし
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setPhotoCameraOpen((v) => {
                          const next = !v;
                          if (next) setJanScannerOpen(false);
                          return next;
                        })
                      }
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold text-white ${
                        photoCameraOpen
                          ? 'bg-red-600 hover:bg-red-700'
                          : 'bg-slate-900 hover:bg-slate-800'
                      }`}
                    >
                      <Camera className="h-4 w-4" />
                      {photoCameraOpen ? 'カメラを閉じる' : 'カメラで撮影'}
                    </button>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-emerald-600 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-100">
                      <Camera className="h-4 w-4" />
                      端末カメラで撮影
                      <input
                        type="file"
                        accept="image/*"
                        capture="environment"
                        className="hidden"
                        onChange={(e) => {
                          void handlePhotoUpload(e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100">
                      <ImagePlus className="h-4 w-4" />
                      画像ファイルを選択
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          void handlePhotoUpload(e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                    </label>
                    {editingForm.imageDataUrl && (
                      <button
                        type="button"
                        onClick={() => setEditingForm({ ...editingForm, imageDataUrl: undefined })}
                        className="text-xs font-bold text-red-600 hover:underline"
                      >
                        写真を削除
                      </button>
                    )}
                  </div>
                </div>

                <PhotoCaptureCamera
                  active={photoCameraOpen}
                  onCapture={(dataUrl) => {
                    setEditingForm((prev) => (prev ? { ...prev, imageDataUrl: dataUrl } : prev));
                    setPhotoCameraOpen(false);
                    showToast('商品写真を撮影しました（「保存」で確定）');
                  }}
                  onClose={() => setPhotoCameraOpen(false)}
                />
              </div>

              {/* Certification / Feature Badges */}
              <div className="rounded-xl border border-slate-300 bg-white p-3.5">
                <label className="text-xs font-bold text-slate-700">
                  認証・特徴ラベル（複数選択可）
                </label>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {CERTIFICATION_BADGES.map((b) => {
                    const selected = editingForm.badges.includes(b.id);
                    return (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => handleToggleBadge(b.id)}
                        className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-bold transition ${
                          selected
                            ? `${b.bgClass} ${b.textClass} ${b.borderClass} ring-2 ring-slate-900/25`
                            : 'border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100'
                        }`}
                      >
                        <span>{b.symbol}</span>
                        <span>{b.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Story */}
              <div>
                <label className="text-xs font-bold text-slate-700">
                  フェアトレード・ストーリー（お客さん画面で紹介する説明文）
                </label>
                <textarea
                  rows={3}
                  value={editingForm.story}
                  onChange={(e) => setEditingForm({ ...editingForm, story: e.target.value })}
                  placeholder="例: 九州産抹茶を練りこんだホワイトチョコに、香ばしいサクサクパフのアクセント。"
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm leading-relaxed"
                />
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={closeForm}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  キャンセル
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-6 py-2.5 text-xs font-bold text-white hover:bg-emerald-800"
                >
                  <Save className="h-4 w-4" />
                  {isNewProduct ? '登録する' : '変更を保存'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Item 16: CSV Import Preview & Row-Level Validation Modal */}
      {csvPreviewReport && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-xs">
          <div className="animate-pop-in max-h-[88vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-300 bg-white p-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-base font-black text-slate-900">
                  CSV取り込みプレビュー（{csvPreviewReport.formatLabel}）
                </h2>
                <p className="text-xs text-slate-500">
                  取り込み可能: <strong className="text-emerald-700">{csvPreviewReport.products.length}件</strong> ／ スキップ: {csvPreviewReport.skipped}件 ／ 指摘: {csvPreviewReport.issues.length}件
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCsvPreviewReport(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {csvPreviewReport.issues.length > 0 && (
              <div className="mt-3 max-h-48 space-y-1.5 overflow-y-auto rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs">
                <div className="font-black text-amber-950">確認が必要な行（エラー・警告）</div>
                {csvPreviewReport.issues.map((iss, idx) => (
                  <div
                    key={idx}
                    className={`rounded-md px-2.5 py-1.5 ${
                      iss.level === 'error'
                        ? 'bg-red-100 text-red-900'
                        : 'bg-white text-amber-950'
                    }`}
                  >
                    <span className="font-mono font-black">{iss.rowNumber}行目:</span> {iss.message}
                    <span className="block text-[11px] opacity-80">対処: {iss.hint}</span>
                  </div>
                ))}
              </div>
            )}

            {csvPreviewReport.products.length > 0 && (
              <div className="mt-3 max-h-56 overflow-auto rounded-xl border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-[11px] text-slate-500">
                    <tr>
                      <th className="px-3 py-2 font-bold">商品名</th>
                      <th className="px-3 py-2 font-bold">JAN / 品番</th>
                      <th className="px-3 py-2 text-right font-bold">価格</th>
                      <th className="px-3 py-2 text-right font-bold">在庫</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {csvPreviewReport.products.slice(0, 30).map((p) => (
                      <tr key={p.id}>
                        <td className="px-3 py-1.5 font-bold text-slate-900">{p.name}</td>
                        <td className="px-3 py-1.5 font-mono text-[11px] text-slate-500">
                          {p.jan || p.productCode || '-'}
                        </td>
                        <td className="tabular-nums px-3 py-1.5 text-right">¥{p.price.toLocaleString()}</td>
                        <td className="tabular-nums px-3 py-1.5 text-right">{p.stock}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCsvPreviewReport(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-bold text-slate-700"
              >
                キャンセル
              </button>
              <button
                type="button"
                disabled={csvPreviewReport.products.length === 0}
                onClick={confirmCsvImport}
                className="rounded-lg bg-emerald-700 px-5 py-2 text-xs font-black text-white hover:bg-emerald-800 disabled:opacity-40"
              >
                {csvPreviewReport.products.length}件を取り込む
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Item 14: Safe Backup Restore Validation & Preview Modal */}
      {backupPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-xs">
          <div className="animate-pop-in w-full max-w-md rounded-2xl border border-slate-300 bg-white p-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h2 className="text-base font-black text-slate-900">バックアップ復元の確認</h2>
              <button
                type="button"
                onClick={() => setBackupPreview(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {!backupPreview.ok ? (
              <div className="mt-3 space-y-1.5 rounded-xl border border-red-300 bg-red-50 p-3 text-xs font-bold text-red-800">
                <div>ファイル検証に失敗したため復元を中止しました（現在のデータは安全です）：</div>
                {backupPreview.errors.map((err, i) => (
                  <div key={i}>・{err}</div>
                ))}
              </div>
            ) : (
              backupPreview.summary && (
                <div className="mt-3 space-y-3 text-xs">
                  <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-3.5 space-y-1.5">
                    <div className="font-black text-emerald-950">
                      {backupPreview.summary.bazaarName}
                    </div>
                    <div className="text-emerald-900">
                      作成日時：{formatDateTimeJa(backupPreview.summary.exportedAt)}
                    </div>
                    <div className="grid grid-cols-3 gap-2 pt-2 text-center">
                      <div className="rounded-lg bg-white p-2">
                        <div className="text-[10px] text-slate-500">商品数</div>
                        <div className="tabular-nums text-base font-black text-slate-900">
                          {backupPreview.summary.productCount}
                        </div>
                      </div>
                      <div className="rounded-lg bg-white p-2">
                        <div className="text-[10px] text-slate-500">売上件数</div>
                        <div className="tabular-nums text-base font-black text-slate-900">
                          {backupPreview.summary.salesCount}
                        </div>
                      </div>
                      <div className="rounded-lg bg-white p-2">
                        <div className="text-[10px] text-slate-500">売上合計</div>
                        <div className="tabular-nums text-base font-black text-emerald-700">
                          ¥{backupPreview.summary.totalRevenue.toLocaleString()}
                        </div>
                      </div>
                    </div>
                  </div>
                  <p className="text-[11px] leading-relaxed text-slate-600">
                    復元前に現在のデータは自動退避され、一括トランザクションで安全に反映されます（途中でエラーが起きた場合は自動で元に戻ります）。
                  </p>
                </div>
              )
            )}

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setBackupPreview(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-bold text-slate-700"
              >
                閉じる
              </button>
              {backupPreview.ok && (
                <button
                  type="button"
                  onClick={confirmBackupRestore}
                  className="rounded-lg bg-emerald-700 px-5 py-2 text-xs font-black text-white hover:bg-emerald-800"
                >
                  検証済みデータを復元する
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ================= BARCODE CONTINUOUS REGISTRATION / LINKING MODAL ================= */}
      {barcodeRegOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 backdrop-blur-sm">
          <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-300 bg-white shadow-2xl">
            <div className="flex items-center justify-between gap-2 bg-slate-900 px-5 py-3.5 text-white">
              <div className="flex items-center gap-2">
                <ScanBarcode className="h-5 w-5 text-emerald-400" />
                <div>
                  <h2 className="text-sm font-black sm:text-base">
                    バーコード連続登録（登録済みの商品へ紐付け）
                  </h2>
                  <p className="text-[11px] text-slate-300">
                    JAN登録済 {registeredCount} / {store.products.length}件（未登録 {unregisteredJanCount}件・バーコードなし {withoutCodes.length}件）
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeBarcodeRegModal}
                className="rounded-lg p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
                aria-label="閉じる"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto p-4 sm:p-5">
              {/* Step Banner: selected product OR scanned JAN waiting to be linked */}
              <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[11px] font-bold text-emerald-900">
                      {barcodeRegTargetProduct
                        ? '① 登録先の商品（選択中）'
                        : '① 下の一覧からバーコードを紐付ける商品を選択してください'}
                    </div>
                    {barcodeRegTargetProduct ? (
                      <div className="mt-1 flex items-center gap-2">
                        {barcodeRegTargetProduct.imageDataUrl && (
                          <img
                            src={barcodeRegTargetProduct.imageDataUrl}
                            alt={barcodeRegTargetProduct.name}
                            className="h-10 w-10 rounded-lg border border-emerald-200 bg-white object-contain p-0.5"
                          />
                        )}
                        <div>
                          <div className="text-sm font-black text-slate-900">
                            {barcodeRegTargetProduct.name}
                          </div>
                          <div className="text-[11px] text-slate-600">
                            {barcodeRegTargetProduct.company} / #{barcodeRegTargetProduct.productCode || '---'} / ¥{barcodeRegTargetProduct.price.toLocaleString()}
                            {barcodeRegTargetProduct.jan
                              ? ` / 現在JAN: ${formatJanDisplay(barcodeRegTargetProduct.jan)}`
                              : barcodeRegTargetProduct.noBarcode ? ' / バーコードなし' : ' / JAN未登録'}
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-0.5 text-xs text-emerald-900">
                        商品をタップすると、その商品にバーコードを登録できます（先にバーコードを読み取ってから商品を選んでもOKです）。
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => setBarcodeRegCameraOpen((v) => !v)}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-black ${
                      barcodeRegCameraOpen
                        ? 'bg-red-600 text-white hover:bg-red-700'
                        : 'bg-slate-900 text-white hover:bg-slate-800'
                    }`}
                  >
                    <Camera className="h-4 w-4" />
                    {barcodeRegCameraOpen ? 'カメラ停止' : 'カメラで連続スキャン'}
                  </button>
                </div>

                {barcodeRegCameraOpen && (
                  <div className="mt-3">
                    <BarcodeScanner
                      mode="jan"
                      active={barcodeRegCameraOpen}
                      onDetected={(code) => {
                        const clean = normalizeJan(code);
                        if (barcodeRegTargetProduct) {
                          void bindJanToProduct(barcodeRegTargetProduct, clean);
                        } else {
                          setBarcodeRegJan(clean);
                          setBarcodeRegError(null);
                          setBarcodeRegSuccess(
                            `バーコード ${formatJanDisplay(clean)} を読み取りました。下の一覧から紐付ける商品をタップしてください。`
                          );
                        }
                      }}
                      overlayMessage={
                        barcodeRegTargetProduct
                          ? `「${barcodeRegTargetProduct.name}」のバーコードをかざしてください`
                          : '商品のバーコードをかざしてください'
                      }
                    />
                  </div>
                )}

                {/* Manual / USB-scanner input */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (barcodeRegTargetProduct) {
                      void bindJanToProduct(barcodeRegTargetProduct, barcodeRegJan);
                    } else if (normalizeJan(barcodeRegJan)) {
                      setBarcodeRegError('先に下の一覧から紐付ける商品を1つタップしてください。');
                    }
                  }}
                  className="mt-3 flex flex-wrap gap-2"
                >
                  <input
                    type="text"
                    autoCapitalize="characters"
                    value={barcodeRegJan}
                    onChange={(e) => {
                      setBarcodeRegJan(normalizeJan(e.target.value));
                      setBarcodeRegError(null);
                    }}
                    placeholder="バーコードリーダーでスキャン または 英数字を手入力（Enterで登録）"
                    className="min-w-[220px] flex-1 rounded-lg border border-emerald-400 bg-white px-3 py-2 font-mono text-sm font-bold tracking-wider"
                  />
                  <button
                    type="submit"
                    disabled={!barcodeRegTargetProduct || !barcodeRegJan.trim()}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-black text-white hover:bg-emerald-800 disabled:opacity-40"
                  >
                    <Check className="h-4 w-4" />
                    選択商品に登録
                  </button>
                  {barcodeRegJan.trim() && (
                    <button
                      type="button"
                      onClick={() => {
                        const janToCreate = normalizeJan(barcodeRegJan);
                        setBarcodeRegOpen(false);
                        setBarcodeRegCameraOpen(false);
                        openNewForm(janToCreate);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      新規商品として登録
                    </button>
                  )}
                </form>
              </div>

              {barcodeRegError && (
                <div className="flex items-center gap-2 rounded-lg border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-800">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{barcodeRegError}</span>
                </div>
              )}

              {barcodeRegSuccess && (
                <div className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-100 px-3.5 py-2.5 text-xs font-bold text-emerald-950">
                  <Check className="h-4 w-4 shrink-0 text-emerald-700" />
                  <span>{barcodeRegSuccess}</span>
                </div>
              )}

              {/* Search & Filter controls */}
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={barcodeRegQuery}
                  onChange={(e) => setBarcodeRegQuery(e.target.value)}
                  placeholder="商品名・種類・品番で検索（例: オレンジ, 抹茶, 8316）"
                  className="min-w-[200px] flex-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-bold"
                />
                <div className="flex gap-1">
                  {(['すべて', 'People Tree', 'シャプラニール'] as const).map((co) => (
                    <button
                      key={co}
                      type="button"
                      onClick={() => setBarcodeRegCompany(co)}
                      className={`rounded-lg px-2.5 py-1.5 text-[11px] font-bold ${
                        barcodeRegCompany === co
                          ? 'bg-slate-900 text-white'
                          : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {co}
                    </button>
                  ))}
                </div>
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700">
                  <input
                    type="checkbox"
                    checked={barcodeRegOnlyUnregistered}
                    onChange={(e) => setBarcodeRegOnlyUnregistered(e.target.checked)}
                    className="h-3.5 w-3.5 accent-emerald-700"
                  />
                  未登録のみ
                </label>
              </div>

              {/* Product List for 1-tap selection / instant binding */}
              <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                {barcodeRegCandidates.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-xs font-bold text-slate-500">
                    {barcodeRegOnlyUnregistered && unregisteredJanCount === 0
                      ? '未登録の商品はありません。'
                      : '条件に一致する商品がありません。'}
                  </div>
                ) : (
                  barcodeRegCandidates.map((p) => {
                    const isSelected = p.id === barcodeRegTargetId;
                    return (
                      <div
                        key={p.id}
                        className={`flex items-center justify-between gap-2 rounded-xl border p-2.5 transition ${
                          isSelected
                            ? 'border-emerald-600 bg-emerald-50 ring-2 ring-emerald-200'
                            : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            if (barcodeRegJan.trim() && !isSelected) {
                              void bindJanToProduct(p, barcodeRegJan);
                            } else {
                              setBarcodeRegTargetId(p.id);
                              setBarcodeRegError(null);
                            }
                          }}
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                        >
                          <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-white">
                            {p.imageDataUrl ? (
                              <img
                                src={p.imageDataUrl}
                                alt={p.name}
                                className="h-full w-full object-contain p-0.5"
                              />
                            ) : (
                              <div className="flex h-full items-center justify-center text-[9px] font-bold text-slate-400">
                                NO IMG
                              </div>
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-black text-slate-900">
                              {p.name}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500">
                              <span>{p.company}</span>
                              {p.productCode && <span className="font-mono">#{p.productCode}</span>}
                              <span className="font-bold text-slate-700">¥{p.price.toLocaleString()}</span>
                              {p.jan ? (
                                <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-mono font-bold text-emerald-900">
                                  {formatJanDisplay(p.jan)}
                                </span>
                              ) : (
                                <span className="rounded bg-amber-100 px-1.5 py-0.5 font-bold text-amber-900">
                                  {p.noBarcode ? 'バーコードなし' : '未登録'}
                                </span>
                              )}
                            </div>
                          </div>
                        </button>

                        <div className="flex shrink-0 items-center gap-1">
                          {barcodeRegJan.trim() ? (
                            <button
                              type="button"
                              onClick={() => void bindJanToProduct(p, barcodeRegJan)}
                              className="rounded-lg bg-emerald-700 px-2.5 py-1.5 text-[11px] font-black text-white hover:bg-emerald-800"
                            >
                              ここに登録
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setBarcodeRegTargetId(p.id)}
                              className={`rounded-lg px-2.5 py-1.5 text-[11px] font-bold ${
                                isSelected
                                  ? 'bg-emerald-700 text-white'
                                  : 'border border-slate-300 bg-slate-50 text-slate-700 hover:bg-slate-100'
                              }`}
                            >
                              {isSelected ? '選択中' : '選択'}
                            </button>
                          )}
                          {p.jan && (
                            <button
                              type="button"
                              onClick={() => void clearProductJan(p)}
                              className="rounded-lg border border-red-200 bg-red-50 px-2 py-1.5 text-[11px] font-bold text-red-700 hover:bg-red-100"
                              title="JAN登録を解除"
                            >
                              解除
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {barcodeOptions && (
              <div className="max-h-[32vh] shrink-0 overflow-y-auto border-t border-slate-200 px-4 py-3 text-sm">
                {barcodeRegTargetProduct && !barcodeRegTargetProduct.jan && !barcodeRegTargetProduct.noBarcode && (
                  <button type="button" disabled={savingFlag} className="mb-3 min-h-11 w-full rounded-xl bg-emerald-800 px-3 font-bold text-white"
                    onClick={() => void toggleNoBarcode(barcodeRegTargetProduct)}>
                    「{barcodeRegTargetProduct.name}」をバーコードなしにする
                  </button>
                )}
                <h3 className="font-bold">バーコードなし（{withoutCodes.length}件）</h3>
                {!withoutCodes.length && <p className="py-2 text-slate-600">上の一覧から未登録の商品を選んでください。</p>}
                {withoutCodes.map(p => (
                  <div key={p.id} className="flex items-center justify-between gap-2 border-b py-2">
                    <span>{p.name}<small className="block text-slate-600">{p.productCode}　¥{p.price.toLocaleString()}</small></span>
                    <button type="button" disabled={savingFlag} className="min-h-11 shrink-0 rounded-lg border px-3 font-bold text-emerald-800"
                      onClick={() => void toggleNoBarcode(p)}>未登録に戻す</button>
                  </div>
                ))}
              </div>
            )}
            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3">
              <button type="button" aria-expanded={barcodeOptions}
                onClick={() => { setBarcodeOptions(!barcodeOptions); setBarcodeRegCameraOpen(false); setBarcodeRegJan(''); }}
                className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm font-bold">
                オプション
              </button>
              <button
                type="button"
                onClick={closeBarcodeRegModal}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800"
              >
                完了して閉じる
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================= CLOUD RECEIPT RE-ISSUE MODAL ================= */}
      {receiptModalSale && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-300 bg-white shadow-2xl">
            <div className="flex items-center justify-between bg-slate-900 px-5 py-3.5 text-white">
              <div className="flex items-center gap-2">
                <Receipt className="h-4 w-4 text-emerald-400" />
                <span className="text-sm font-black">
                  クラウドレシート（{receiptModalSale.receiptNo}）
                </span>
              </div>
              <button
                type="button"
                onClick={() => setReceiptModalSale(null)}
                className="rounded-lg p-1 text-slate-300 hover:bg-slate-800 hover:text-white"
                aria-label="閉じる"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4">
              <CloudReceiptQr
                sale={receiptModalSale}
                bazaarName={store.settings.bazaarName}
                subtitle={store.settings.subtitle}
                size={200}
              />
            </div>
          </div>
        </div>
      )}
      {resetTxModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-xs"
          onClick={() => !resetTxBusy && setResetTxModalOpen(false)}
        >
          <div
            className="animate-pop-in w-full max-w-md overflow-hidden rounded-2xl border-2 border-red-600 bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between bg-red-700 px-4 py-3 text-white">
              <div className="flex items-center gap-2">
                <Trash2 className="h-4 w-4" />
                <span className="text-sm font-black">現在の取引状況を完全に削除</span>
              </div>
              <button
                type="button"
                disabled={resetTxBusy}
                onClick={() => setResetTxModalOpen(false)}
                className="rounded-lg p-1 text-red-100 hover:bg-red-800 hover:text-white"
                aria-label="閉じる"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-4 p-5">
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs leading-relaxed text-red-950">
                売上履歴（<strong>{store.sales.length}件</strong>）・会計中カート・伝票番号カウンタ・未送信キュー（
                <strong>{store.pendingOutboxCount}件</strong>）を完全に消去します。
                <br />
                ※ 商品マスタ・登録済みJANコード・商品写真・設定はそのまま残ります。
              </div>

              <div className="space-y-2 text-xs font-bold text-slate-800">
                <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                  <input
                    type="checkbox"
                    checked={resetTxRestoreStock}
                    onChange={(e) => setResetTxRestoreStock(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-red-600"
                  />
                  <span>全商品の残り在庫を「初期在庫」へ戻す</span>
                </label>

                <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                  <input
                    type="checkbox"
                    checked={resetTxClearCashLogs}
                    onChange={(e) => setResetTxClearCashLogs(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-red-600"
                  />
                  <span>
                    レジ締め（現金点検）履歴（{store.cashCounts.length}件）・操作ログ（
                    {store.auditLogs.length}件）も消去する
                  </span>
                </label>

                {store.settings.spreadsheet.enabled && store.settings.spreadsheet.webAppUrl && (
                  <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-2.5">
                    <input
                      type="checkbox"
                      checked={resetTxSyncSheet}
                      onChange={(e) => setResetTxSyncSheet(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-emerald-700"
                    />
                    <span>連携中のGoogleスプレッドシートの売上履歴・残り在庫も空へ同期する</span>
                  </label>
                )}
              </div>

              <div>
                <label className="text-xs font-bold text-slate-700">
                  誤操作防止のため <code className="rounded bg-slate-200 px-1.5 py-0.5 text-red-700">削除</code> と入力してください
                </label>
                <input
                  type="text"
                  value={resetTxConfirmText}
                  onChange={(e) => setResetTxConfirmText(e.target.value)}
                  placeholder="削除"
                  className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-900 outline-none focus:border-red-600"
                />
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={resetTxBusy}
                  onClick={() => setResetTxModalOpen(false)}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  キャンセル
                </button>
                <button
                  type="button"
                  disabled={resetTxBusy || resetTxConfirmText.trim() !== '削除'}
                  onClick={async () => {
                    setResetTxBusy(true);
                    try {
                      const res = await store.resetAllTransactions({
                        restoreStock: resetTxRestoreStock,
                        clearCashAndLogs: resetTxClearCashLogs,
                        syncToSheet: resetTxSyncSheet,
                      });
                      setResetTxModalOpen(false);
                      showToast(
                        res.sheetError
                          ? `端末の取引状況を完全削除しました（シート同期注意: ${res.sheetError}）`
                          : res.sheetSynced
                          ? '端末とスプレッドシートの取引状況を完全削除しました'
                          : '現在の取引状況を完全に削除しました'
                      );
                    } finally {
                      setResetTxBusy(false);
                    }
                  }}
                  className="rounded-lg bg-red-600 px-4 py-2 text-xs font-black text-white hover:bg-red-700 disabled:opacity-40"
                >
                  {resetTxBusy ? '削除中...' : '取引状況を完全削除する'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
