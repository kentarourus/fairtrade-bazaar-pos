/**
 * フェアトレードバザー POS - Googleスプレッドシート双方向リアルタイム連携スクリプト (GAS)
 *
 * 【スプレッドシートの直接編集に対応した安全設計】
 * - 「商品マスタ・在庫」「売上履歴」は全消去（clearContents）しません。
 * - 1行目の見出し名から列位置を自動判別するため、列の並び替えやメモ列の追加をしても壊れません。
 * - セルに数式（=SUM 等）が入っている場合は数式を保護し、上書きしません。
 * - 「会社」列を2行目以降空白（上の行と同じ）にしても自動継承し、商品IDが空の新商品行も自動で認識します。
 * - シートを直接編集すると onEdit が動き、「グループ別集計」「日別売上サマリー」も自動更新されます。
 *
 * 【導入・更新手順】
 * 1. Googleスプレッドシート →「拡張機能」→「Apps Script」に貼り付けて保存
 * 2. 初回は「デプロイ」→「新しいデプロイ」（種類: ウェブアプリ / アクセスできるユーザー: 全員）
 *    ※既にデプロイ済みの場合は「デプロイ」→「デプロイを管理」→ 鉛筆アイコン → バージョン「新バージョン」で更新するとURLを変えずに反映できます。
 */

const SHEET_PRODUCTS = '商品マスタ・在庫';
const SHEET_GROUP_SUMMARY = 'グループ別集計';
const SHEET_SALES = '売上履歴';
const SHEET_DAILY = '日別売上サマリー';
const SHEET_CASH = '現金点検（金種表）';

const PRODUCT_DEFAULT_HEADERS = [
  '会社',
  '商品グループ',
  '商品名',
  '種類(フレーバー・柄)',
  '商品番号',
  'JANコード',
  '単価',
  '初期在庫',
  '販売数',
  '残り在庫',
  '売上金額',
  '生産国',
  '地域',
  'ストーリー',
  '認証ラベル',
  '商品ID',
];

const SALES_DEFAULT_HEADERS = [
  '取引番号',
  '開催日',
  '会計日時',
  'ステータス',
  '会社',
  '商品グループ',
  '商品名',
  '種類',
  '商品番号',
  'JANコード',
  '単価',
  '数量',
  '小計',
  '取引合計',
  'お預かり',
  'お釣り',
  '取引ID',
];

const CASH_DEFAULT_HEADERS = [
  '点検日時',
  '開催日',
  '1円玉',
  '5円玉',
  '10円玉',
  '50円玉',
  '100円玉',
  '500円玉',
  '1000円札',
  '5000円札',
  '10000円札',
  'レジ内現金合計',
  '釣銭準備金',
  '純現金増加額',
  'POS売上合計',
  '過不足額',
  'メモ',
];

// Header alias dictionaries so direct column renames / reordering never break sync
const PRODUCT_COL_ALIASES = {
  company: ['会社', '仕入れ先', 'ブランド', 'メーカー'],
  group: ['商品グループ', 'グループ', '分類', 'カテゴリ'],
  name: ['商品名', '品名', '名称'],
  variant: ['種類(フレーバー・柄)', '種類', 'フレーバー', 'バリエーション', '色・柄', '柄'],
  productCode: ['商品番号', '品番', 'コード'],
  jan: ['JANコード', 'JAN', 'バーコード'],
  price: ['単価', '単価(円)', '価格', '価格(円)', '販売価格'],
  initialStock: ['初期在庫', '数量', '仕入数', '仕入れ数'],
  soldQty: ['販売数', '売上数', '売れた数'],
  stock: ['残り在庫', '残り数量', '現在在庫', '在庫', '在庫数'],
  revenue: ['売上金額', '売上金額(円)', '売上'],
  countryName: ['生産国', '原産国', '産地'],
  region: ['地域', 'エリア'],
  story: ['ストーリー', '説明', 'フェアトレードストーリー'],
  badges: ['認証ラベル', 'ラベル', '認証'],
  id: ['商品ID', 'ID'],
};

const SALES_COL_ALIASES = {
  receiptNo: ['取引番号', '伝票番号', 'レシート番号'],
  businessDate: ['開催日', '日付', '営業日'],
  dateTime: ['会計日時', '日時', '時刻'],
  status: ['ステータス', '状態'],
  company: ['会社', '仕入れ先'],
  group: ['商品グループ', 'グループ'],
  name: ['商品名', '品名'],
  variant: ['種類', '種類(フレーバー・柄)', 'フレーバー'],
  productCode: ['商品番号', '品番'],
  jan: ['JANコード', 'JAN'],
  price: ['単価', '単価(円)', '価格'],
  quantity: ['数量', '個数'],
  subtotal: ['小計', '小計(円)'],
  totalAmount: ['取引合計', '合計', '取引合計(円)'],
  receivedAmount: ['お預かり', '預かり', 'お預かり(円)'],
  changeAmount: ['お釣り', '釣銭', 'お釣り(円)'],
  saleId: ['取引ID', 'ID'],
};

// ============================================================
// Spreadsheet UI Menu & Direct Edit Trigger (onEdit)
// ============================================================

function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu('🛒 フェアトレードPOS')
      .addItem('集計シートを再計算（グループ別・日別・販売数）', 'recalculateAllSummariesFromMenu')
      .addItem('初期シート構成を準備（既存データは維持）', 'ensureAllSheetsFromMenu')
      .addToUi();
  } catch (_) {}
}

function ensureAllSheetsFromMenu() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  getOrCreateSheet_(ss, SHEET_PRODUCTS, PRODUCT_DEFAULT_HEADERS);
  getOrCreateSheet_(ss, SHEET_SALES, SALES_DEFAULT_HEADERS);
  ensureCashSheet_(ss);
  recalculateDerivedViews_(ss);
}

function recalculateAllSummariesFromMenu() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  recalculateProductSalesColsFromHistory_(ss);
  recalculateDerivedViews_(ss);
}

/**
 * Triggered automatically when a human directly edits cells in the spreadsheet.
 * Keeps summaries accurate and fills missing stock/IDs safely without disturbing edits.
 */
function onEdit(e) {
  try {
    if (!e || !e.range) return;
    const sheet = e.range.getSheet();
    const sheetName = sheet.getName();
    const row = e.range.getRow();
    if (row < 2) return;

    const ss = sheet.getParent();

    if (sheetName === SHEET_PRODUCTS) {
      const colMap = resolveColumnMap_(sheet, PRODUCT_COL_ALIASES);
      // If user added a new product row and filled 初期在庫 while 残り在庫 is empty, initialize 残り在庫
      if (colMap.initialStock && colMap.stock && e.range.getColumn() === colMap.initialStock) {
        const stockCell = sheet.getRange(row, colMap.stock);
        if (!stockCell.getFormula()) {
          const curStockVal = stockCell.getValue();
          const newInit = parseNumber_(e.value);
          const oldInit = parseNumber_(e.oldValue);
          if (curStockVal === '' || curStockVal === null) {
            stockCell.setValue(newInit);
          } else if (e.oldValue !== undefined && e.oldValue !== '' && !isNaN(oldInit)) {
            // Adjust remaining stock by the exact replenishment/correction delta
            const delta = newInit - oldInit;
            stockCell.setValue(Math.max(0, parseNumber_(curStockVal) + delta));
          }
        }
      }
      // Auto-assign a stable 商品ID if user typed a product name and 商品ID is empty
      if (colMap.id && colMap.name) {
        const nameVal = String(sheet.getRange(row, colMap.name).getValue() || '').trim();
        const idCell = sheet.getRange(row, colMap.id);
        if (nameVal && !String(idCell.getValue() || '').trim() && !isSummaryOrCoinRow_(nameVal)) {
          idCell.setValue('sheet-' + Date.now() + '-' + row);
        }
      }
      recalculateDerivedViews_(ss);
    } else if (sheetName === SHEET_SALES) {
      recalculateProductSalesColsFromHistory_(ss);
      recalculateDerivedViews_(ss);
    }
  } catch (_) {
    // Simple trigger must never annoy users with errors
  }
}

// ============================================================
// Web App HTTP Endpoints (GET / POST)
// ============================================================

function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) || 'ping';
    const ss = SpreadsheetApp.getActiveSpreadsheet();

    if (action === 'ping') {
      const props = PropertiesService.getScriptProperties();
      return jsonOutput({
        ok: true,
        spreadsheetName: ss.getName(),
        spreadsheetUrl: ss.getUrl(),
        sheets: ss.getSheets().map(function (s) {
          return s.getName();
        }),
        supportsDirectEdit: true,
        requiresWriteKey: true,
        sessionCode: props.getProperty('POS_SESSION_CODE') || '',
        hasSessionPassword: Boolean(props.getProperty('POS_SESSION_PASS_HASH')),
        bazaarName: props.getProperty('POS_BAZAAR_NAME') || '',
        timestamp: Date.now(),
      });
    }

    if (action === 'pullProducts') {
      const products = readProductsFromSheet_(ss);
      return jsonOutput({
        ok: true,
        spreadsheetName: ss.getName(),
        products: products,
        timestamp: Date.now(),
      });
    }

    if (action === 'getDashboard') {
      const products = readProductsFromSheet_(ss);
      const sales = readSalesFromSheet_(ss);
      return jsonOutput({
        ok: true,
        spreadsheetName: ss.getName(),
        products: products,
        sales: sales,
        timestamp: Date.now(),
      });
    }

    return jsonOutput({ ok: false, error: 'Unknown GET action: ' + action });
  } catch (err) {
    return jsonOutput({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    const raw = (e && e.postData && e.postData.contents) || '{}';
    const body = JSON.parse(raw);
    const props = PropertiesService.getScriptProperties();

    // Read-only session verification (no writeKey required; checks 4-digit code + password hash)
    if (body.action === 'verifySession') {
      const storedCode = props.getProperty('POS_SESSION_CODE') || '';
      const storedHash = props.getProperty('POS_SESSION_PASS_HASH') || '';
      const reqCode = String(body.code4 || '').trim();
      const reqHash = String(body.passHash || '').trim();
      if (!storedCode || !storedHash) {
        return jsonOutput({
          ok: false,
          error: 'このスプレッドシートにはまだ4桁コードとパスワードが紐付けられていません。親機から「新しく開始」で紐付けてください。',
        });
      }
      if (reqCode !== storedCode || reqHash !== storedHash) {
        return jsonOutput({
          ok: false,
          error: '4桁コードまたはパスワードが一致しません。',
        });
      }
      const ssRead = SpreadsheetApp.getActiveSpreadsheet();
      return jsonOutput({
        ok: true,
        spreadsheetName: ssRead.getName(),
        sessionCode: storedCode,
        bazaarName: props.getProperty('POS_BAZAAR_NAME') || '',
        products: readProductsFromSheet_(ssRead),
      });
    }

    const expectedKey = props.getProperty('POS_WRITE_KEY');
    if (!expectedKey || body.writeKey !== expectedKey) {
      return jsonOutput({ ok: false, error: '書き込みキーが未設定、または一致しません。' });
    }
    if (body.action === 'checkWriteKey') return jsonOutput({ ok: true });
    lock.waitLock(15000);
    const action = body.action || '';
    const ss = SpreadsheetApp.getActiveSpreadsheet();

    if (action === 'registerSession') {
      const code4 = String(body.code4 || '').replace(/\D/g, '').slice(0, 4);
      const passHash = String(body.passHash || '').trim();
      const bazaarName = String(body.bazaarName || '').trim();
      if (code4.length !== 4 || !passHash) {
        return jsonOutput({ ok: false, error: '4桁の数字コードとパスワードが必要です。' });
      }
      props.setProperty('POS_SESSION_CODE', code4);
      props.setProperty('POS_SESSION_PASS_HASH', passHash);
      if (bazaarName) props.setProperty('POS_BAZAAR_NAME', bazaarName);
      return jsonOutput({
        ok: true,
        spreadsheetName: ss.getName(),
        sessionCode: code4,
      });
    }

    if (action === 'syncAll') {
      // Non-destructive merge: keeps every human-edited row/column intact!
      const incomingProducts = Array.isArray(body.products) ? body.products : [];
      const incomingSales = Array.isArray(body.sales) ? body.sales : [];

      const pSheet = getOrCreateSheet_(ss, SHEET_PRODUCTS, PRODUCT_DEFAULT_HEADERS);
      // Newly appended rows already contain this terminal's post-sale stock.
      const existingLastRow = pSheet.getLastRow();
      incomingProducts.forEach(function (p) {
        upsertSingleProductRow_(ss, p, { onlyIfMissing: true });
      });

      // Append any unsynced sales without overwriting manually edited sales rows
      const orderedSales = incomingSales.slice().sort(function (a, b) {
        return Number(a.timestamp || 0) - Number(b.timestamp || 0);
      });
      orderedSales.forEach(function (sale) {
        mergeSale_(ss, sale, existingLastRow);
      });

      recalculateProductSalesColsFromHistory_(ss);
      recalculateDerivedViews_(ss);
      ensureCashSheet_(ss);

      const latestProducts = readProductsFromSheet_(ss);
      return jsonOutput({
        ok: true,
        spreadsheetName: ss.getName(),
        products: latestProducts,
        syncedProducts: latestProducts.length,
        syncedSales: incomingSales.length,
      });
    }

    if (action === 'recordSale' || action === 'cancelSale') {
      const sale = body.sale;
      if (!sale || !sale.id || !Array.isArray(sale.items) || !sale.items.length) {
        return jsonOutput({ ok: false, error: '売上明細がありません。' });
      }
      const pSheet = getOrCreateSheet_(ss, SHEET_PRODUCTS, PRODUCT_DEFAULT_HEADERS);
      const existingLastRow = pSheet.getLastRow();
      const snapshots = body.products || [];
      sale.items.forEach(function (item) {
        const product = snapshots.find(function (p) { return p.id === item.productId; });
        if (product) upsertSingleProductRow_(ss, product, { onlyIfMissing: true });
      });
      mergeSale_(ss, sale, existingLastRow);
      recalculateProductSalesColsFromHistory_(ss);
      recalculateDerivedViews_(ss);
      return jsonOutput({
        ok: true,
        spreadsheetName: ss.getName(),
        products: readProductsFromSheet_(ss),
      });
    }

    if (action === 'upsertProduct') {
      const product = body.product;
      if (product) {
        upsertSingleProductRow_(ss, product, { onlyIfMissing: false });
      }
      recalculateProductSalesColsFromHistory_(ss);
      recalculateDerivedViews_(ss);
      return jsonOutput({
        ok: true,
        spreadsheetName: ss.getName(),
        products: readProductsFromSheet_(ss),
      });
    }

    if (action === 'deleteProduct') {
      const productId = body.productId || '';
      const jan = normalizeJan_(body.jan || '');
      const productCode = String(body.productCode || '').trim();
      deleteSingleProductRow_(ss, productId, jan, productCode);
      recalculateDerivedViews_(ss);
      return jsonOutput({
        ok: true,
        spreadsheetName: ss.getName(),
        products: readProductsFromSheet_(ss),
      });
    }

    if (action === 'syncProducts') {
      // Safe non-destructive upsert for bulk CSV import from POS
      const incoming = Array.isArray(body.products) ? body.products : [];
      incoming.forEach(function (p) {
        upsertSingleProductRow_(ss, p, { onlyIfMissing: false });
      });
      recalculateProductSalesColsFromHistory_(ss);
      recalculateDerivedViews_(ss);
      return jsonOutput({
        ok: true,
        spreadsheetName: ss.getName(),
        products: readProductsFromSheet_(ss),
      });
    }

    if (action === 'recordCashCount') {
      const cashCount = body.cashCount;
      if (!cashCount) {
        return jsonOutput({ ok: false, error: 'cashCount data is missing' });
      }
      appendCashCount_(ss, cashCount);
      return jsonOutput({ ok: true, spreadsheetName: ss.getName() });
    }

    return jsonOutput({ ok: false, error: 'Unknown POST action: ' + action });
  } catch (err) {
    return jsonOutput({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    try {
      lock.releaseLock();
    } catch (_) {}
  }
}

// ============================================================
// Utilities: Flexible Normalization & Header Resolution
// ============================================================

function jsonOutput(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

function normalizeJan_(raw) {
  if (raw === null || raw === undefined) return '';
  const half = String(raw).replace(/[０-９]/g, function (ch) {
    return String.fromCharCode(ch.charCodeAt(0) - 0xfee0);
  });
  return half.replace(/\D/g, '');
}

function parseNumber_(raw) {
  if (typeof raw === 'number') return isNaN(raw) ? 0 : raw;
  if (raw === null || raw === undefined || raw === '') return 0;
  const half = String(raw).replace(/[０-９]/g, function (ch) {
    return String.fromCharCode(ch.charCodeAt(0) - 0xfee0);
  });
  const cleaned = half.replace(/[^\d.-]/g, '');
  const n = Number(cleaned);
  return isNaN(n) ? 0 : n;
}

function isSummaryOrCoinRow_(name) {
  if (!name) return true;
  const trimmed = String(name).trim();
  return /^(合計|総合計|小計)$/.test(trimmed) || /(円玉|円札)$/.test(trimmed);
}

function getOrCreateSheet_(ss, name, defaultHeaders) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  if (sheet.getLastRow() === 0 && defaultHeaders && defaultHeaders.length > 0) {
    sheet.getRange(1, 1, 1, defaultHeaders.length).setValues([defaultHeaders]);
    styleHeaderRow_(sheet, defaultHeaders.length);
  }
  return sheet;
}

function styleHeaderRow_(sheet, colCount) {
  const headerRange = sheet.getRange(1, 1, 1, colCount);
  headerRange
    .setBackground('#0F172A')
    .setFontColor('#FFFFFF')
    .setFontWeight('bold')
    .setHorizontalAlignment('center');
  sheet.setFrozenRows(1);
}

function formatDateTime_(ts) {
  const d = new Date(ts || Date.now());
  return Utilities.formatDate(d, Session.getScriptTimeZone() || 'Asia/Tokyo', 'yyyy/MM/dd HH:mm:ss');
}

/**
 * Resolves 1-based column indices by reading Row 1 headers against aliases.
 * Allows users to reorder columns, rename slightly, or add custom memo columns freely.
 */
function resolveColumnMap_(sheet, aliasDict) {
  const lastCol = Math.max(1, sheet.getLastColumn());
  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) {
    return String(h || '').trim().toLowerCase();
  });

  const map = {};
  Object.keys(aliasDict).forEach(function (field) {
    const candidates = aliasDict[field].map(function (a) {
      return a.toLowerCase();
    });
    // Exact match first
    for (let c = 0; c < headers.length; c++) {
      if (candidates.indexOf(headers[c]) !== -1) {
        map[field] = c + 1;
        return;
      }
    }
    // Partial contains match fallback
    for (let c = 0; c < headers.length; c++) {
      if (!headers[c]) continue;
      for (let i = 0; i < candidates.length; i++) {
        if (headers[c].indexOf(candidates[i]) !== -1) {
          map[field] = c + 1;
          return;
        }
      }
    }
  });
  return map;
}

/**
 * Writes a value to a cell ONLY if the cell does NOT contain a spreadsheet formula.
 * Protects user-authored formulas (e.g. =H2-I2 or =SUM(...)).
 */
function safeSetCellValue_(sheet, row, col, value, numberFormat) {
  if (!col || col < 1) return;
  const cell = sheet.getRange(row, col);
  if (cell.getFormula()) return; // Respect user's formula!
  if (numberFormat) {
    cell.setNumberFormat(numberFormat);
  }
  cell.setValue(value);
}

// ============================================================
// Non-Destructive Product Row Operations
// ============================================================

function findProductRow_(sheet, colMap, criteria) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return -1;
  const lastCol = Math.max(1, sheet.getLastColumn());
  const rows = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();

  const targetId = String(criteria.id || '').trim();
  const targetJan = normalizeJan_(criteria.jan || '');
  const targetCode = String(criteria.productCode || '').trim();
  const targetName = String(criteria.name || '').trim();

  // Pass 1: Match by 商品ID
  if (targetId && colMap.id) {
    for (let i = 0; i < rows.length; i++) {
      if (String(rows[i][colMap.id - 1] || '').trim() === targetId) return i + 2;
    }
  }
  // Pass 2: Match by JANコード
  if (targetJan && colMap.jan) {
    for (let i = 0; i < rows.length; i++) {
      if (normalizeJan_(rows[i][colMap.jan - 1]) === targetJan) return i + 2;
    }
  }
  // Pass 3: Match by 商品番号
  if (targetCode && colMap.productCode) {
    for (let i = 0; i < rows.length; i++) {
      if (String(rows[i][colMap.productCode - 1] || '').trim() === targetCode) return i + 2;
    }
  }
  // Pass 4: Match by 商品名
  if (targetName && colMap.name) {
    for (let i = 0; i < rows.length; i++) {
      if (String(rows[i][colMap.name - 1] || '').trim() === targetName) return i + 2;
    }
  }
  return -1;
}

function upsertSingleProductRow_(ss, product, options) {
  const sheet = getOrCreateSheet_(ss, SHEET_PRODUCTS, PRODUCT_DEFAULT_HEADERS);
  const colMap = resolveColumnMap_(sheet, PRODUCT_COL_ALIASES);
  const existingRow = findProductRow_(sheet, colMap, {
    id: product.id,
    jan: product.jan,
    productCode: product.productCode,
    name: product.name,
  });

  if (existingRow !== -1) {
    if (options && options.onlyIfMissing) {
      // Preserve human edits on existing row; only fill empty 商品ID if missing
      if (colMap.id && product.id) {
        const idCell = sheet.getRange(existingRow, colMap.id);
        if (!String(idCell.getValue() || '').trim() && !idCell.getFormula()) {
          idCell.setValue(product.id);
        }
      }
      return existingRow;
    }

    // Update only known mapped columns; extra custom memo columns & formatting stay untouched!
    safeSetCellValue_(sheet, existingRow, colMap.company, product.company || '');
    safeSetCellValue_(sheet, existingRow, colMap.group, product.group || '');
    safeSetCellValue_(sheet, existingRow, colMap.name, product.name || '');
    safeSetCellValue_(sheet, existingRow, colMap.variant, product.variant || '');
    safeSetCellValue_(sheet, existingRow, colMap.productCode, product.productCode ? String(product.productCode) : '', '@');
    safeSetCellValue_(sheet, existingRow, colMap.jan, product.jan ? String(product.jan) : '', '@');
    safeSetCellValue_(sheet, existingRow, colMap.price, Number(product.price || 0), '¥#,##0');
    safeSetCellValue_(sheet, existingRow, colMap.initialStock, Number(product.initialStock || 0));
    safeSetCellValue_(sheet, existingRow, colMap.stock, Number(product.stock || 0));
    safeSetCellValue_(sheet, existingRow, colMap.countryName, product.countryName || '');
    safeSetCellValue_(sheet, existingRow, colMap.region, product.region || '');
    safeSetCellValue_(sheet, existingRow, colMap.story, product.story || '');
    safeSetCellValue_(
      sheet,
      existingRow,
      colMap.badges,
      Array.isArray(product.badges) ? product.badges.join('|') : ''
    );
    safeSetCellValue_(sheet, existingRow, colMap.id, product.id || '');
    return existingRow;
  }

  // Append new row cleanly according to the sheet's actual header layout
  const lastCol = Math.max(sheet.getLastColumn(), PRODUCT_DEFAULT_HEADERS.length);
  const newRow = new Array(lastCol).fill('');
  const setAt = function (col, val) {
    if (col && col >= 1 && col <= lastCol) newRow[col - 1] = val;
  };
  setAt(colMap.company, product.company || '');
  setAt(colMap.group, product.group || '');
  setAt(colMap.name, product.name || '');
  setAt(colMap.variant, product.variant || '');
  setAt(colMap.productCode, product.productCode ? String(product.productCode) : '');
  setAt(colMap.jan, product.jan ? String(product.jan) : '');
  setAt(colMap.price, Number(product.price || 0));
  setAt(colMap.initialStock, Number(product.initialStock || 0));
  setAt(colMap.soldQty, 0);
  setAt(colMap.stock, Number(product.stock || 0));
  setAt(colMap.revenue, 0);
  setAt(colMap.countryName, product.countryName || '');
  setAt(colMap.region, product.region || '');
  setAt(colMap.story, product.story || '');
  setAt(colMap.badges, Array.isArray(product.badges) ? product.badges.join('|') : '');
  setAt(colMap.id, product.id || '');

  const nextRow = sheet.getLastRow() + 1;
  if (colMap.productCode) sheet.getRange(nextRow, colMap.productCode).setNumberFormat('@');
  if (colMap.jan) sheet.getRange(nextRow, colMap.jan).setNumberFormat('@');
  sheet.getRange(nextRow, 1, 1, lastCol).setValues([newRow]);
  if (colMap.price) sheet.getRange(nextRow, colMap.price).setNumberFormat('¥#,##0');
  if (colMap.revenue) sheet.getRange(nextRow, colMap.revenue).setNumberFormat('¥#,##0');
  return nextRow;
}

function deleteSingleProductRow_(ss, productId, jan, productCode) {
  const sheet = ss.getSheetByName(SHEET_PRODUCTS);
  if (!sheet || sheet.getLastRow() < 2) return;
  const colMap = resolveColumnMap_(sheet, PRODUCT_COL_ALIASES);
  const row = findProductRow_(sheet, colMap, {
    id: productId,
    jan: jan,
    productCode: productCode,
  });
  if (row !== -1) {
    sheet.deleteRow(row);
  }
}

/**
 * Adjusts remaining stock ONLY for items sold/cancelled in a transaction,
 * without overwriting other columns or formulas on 商品マスタ・在庫.
 */
function mergeSale_(ss, sale, existingLastRow) {
  const inserted = appendSaleIfMissing_(ss, sale);
  if (inserted && sale.status === 'completed') {
    applyStockDeltaForSale_(ss, sale, -1, existingLastRow);
  } else if (!inserted && sale.status === 'cancelled' && markSaleCancelled_(ss, sale.id)) {
    applyStockDeltaForSale_(ss, sale, 1, existingLastRow);
  }
}

function applyStockDeltaForSale_(ss, sale, direction, existingLastRow) {
  if (!sale || !Array.isArray(sale.items)) return;
  const sheet = getOrCreateSheet_(ss, SHEET_PRODUCTS, PRODUCT_DEFAULT_HEADERS);
  const colMap = resolveColumnMap_(sheet, PRODUCT_COL_ALIASES);

  sale.items.forEach(function (item) {
    let row = findProductRow_(sheet, colMap, {
      id: item.productId,
      jan: item.jan,
      productCode: item.productCode,
      name: item.name,
    });

    if (row === -1 || row > existingLastRow) return;

    if (colMap.stock) {
      const cell = sheet.getRange(row, colMap.stock);
      if (!cell.getFormula()) {
        const cur = parseNumber_(cell.getValue());
        const next = Math.max(0, cur + direction * Number(item.quantity || 0));
        cell.setValue(next);
      }
    }
  });
}

// ============================================================
// Non-Destructive Sales History Operations
// ============================================================

function appendSaleIfMissing_(ss, sale) {
  const sheet = getOrCreateSheet_(ss, SHEET_SALES, SALES_DEFAULT_HEADERS);
  const colMap = resolveColumnMap_(sheet, SALES_COL_ALIASES);
  const lastRow = sheet.getLastRow();

  // Duplicate check via 取引ID or 取引番号
  if (lastRow >= 2) {
    if (colMap.saleId && sale.id) {
      const ids = sheet.getRange(2, colMap.saleId, lastRow - 1, 1).getValues();
      for (let i = 0; i < ids.length; i++) {
        if (String(ids[i][0] || '').trim() === String(sale.id)) return false;
      }
    } else if (colMap.receiptNo && sale.receiptNo) {
      const nos = sheet.getRange(2, colMap.receiptNo, lastRow - 1, 1).getValues();
      for (let i = 0; i < nos.length; i++) {
        if (String(nos[i][0] || '').trim() === String(sale.receiptNo)) return false;
      }
    }
  }

  const items = Array.isArray(sale.items) ? sale.items : [];
  if (items.length === 0) return false;

  const lastCol = Math.max(sheet.getLastColumn(), SALES_DEFAULT_HEADERS.length);
  const statusLabel = sale.status === 'cancelled' ? '取消済' : '売上完了';
  const dt = formatDateTime_(sale.timestamp);
  const bDate = sale.businessDate || dt.slice(0, 10).replace(/\//g, '-');

  const rows = items.map(function (item, idx) {
    const row = new Array(lastCol).fill('');
    const setAt = function (col, val) {
      if (col && col >= 1 && col <= lastCol) row[col - 1] = val;
    };
    setAt(colMap.receiptNo, sale.receiptNo || '');
    setAt(colMap.businessDate, bDate);
    setAt(colMap.dateTime, dt);
    setAt(colMap.status, statusLabel);
    setAt(colMap.company, item.company || '');
    setAt(colMap.group, item.group || '');
    setAt(colMap.name, item.name || '');
    setAt(colMap.variant, item.variant || '');
    setAt(colMap.productCode, item.productCode ? String(item.productCode) : '');
    setAt(colMap.jan, item.jan ? String(item.jan) : '');
    setAt(colMap.price, Number(item.price || 0));
    setAt(colMap.quantity, Number(item.quantity || 0));
    setAt(colMap.subtotal, Number(item.subtotal || 0));
    setAt(colMap.totalAmount, idx === 0 ? Number(sale.totalAmount || 0) : '');
    setAt(colMap.receivedAmount, idx === 0 ? Number(sale.receivedAmount || 0) : '');
    setAt(colMap.changeAmount, idx === 0 ? Number(sale.changeAmount || 0) : '');
    setAt(colMap.saleId, sale.id || '');
    return row;
  });

  const startRow = sheet.getLastRow() + 1;
  if (colMap.productCode) sheet.getRange(startRow, colMap.productCode, rows.length, 1).setNumberFormat('@');
  if (colMap.jan) sheet.getRange(startRow, colMap.jan, rows.length, 1).setNumberFormat('@');
  sheet.getRange(startRow, 1, rows.length, lastCol).setValues(rows);
  if (colMap.price) sheet.getRange(startRow, colMap.price, rows.length, 1).setNumberFormat('¥#,##0');
  if (colMap.subtotal) sheet.getRange(startRow, colMap.subtotal, rows.length, 1).setNumberFormat('¥#,##0');
  if (colMap.totalAmount) sheet.getRange(startRow, colMap.totalAmount, rows.length, 1).setNumberFormat('¥#,##0');
  if (colMap.receivedAmount) sheet.getRange(startRow, colMap.receivedAmount, rows.length, 1).setNumberFormat('¥#,##0');
  if (colMap.changeAmount) sheet.getRange(startRow, colMap.changeAmount, rows.length, 1).setNumberFormat('¥#,##0');
  return true;
}

function markSaleCancelled_(ss, saleId) {
  const sheet = ss.getSheetByName(SHEET_SALES);
  if (!sheet || sheet.getLastRow() < 2) return false;
  const colMap = resolveColumnMap_(sheet, SALES_COL_ALIASES);
  if (!colMap.saleId || !colMap.status) return false;

  const lastRow = sheet.getLastRow();
  const idValues = sheet.getRange(2, colMap.saleId, lastRow - 1, 1).getValues();
  const statusValues = sheet.getRange(2, colMap.status, lastRow - 1, 1).getValues();
  let changed = false;

  for (let i = 0; i < idValues.length; i++) {
    if (String(idValues[i][0] || '').trim() === String(saleId)) {
      if (String(statusValues[i][0] || '').indexOf('取消') === -1) {
        safeSetCellValue_(sheet, i + 2, colMap.status, '取消済');
        changed = true;
      }
    }
  }
  return changed;
}

// ============================================================
// Sheet-as-Source-of-Truth Recalculation & Readers
// ============================================================

/**
 * Recalculates 販売数 and 売上金額 on 商品マスタ・在庫 purely from the
 * actual rows in 売上履歴 (including any edits a human made in 売上履歴).
 * Never overwrites cells containing formulas or other columns.
 */
function recalculateProductSalesColsFromHistory_(ss) {
  const pSheet = ss.getSheetByName(SHEET_PRODUCTS);
  if (!pSheet || pSheet.getLastRow() < 2) return;
  const colMap = resolveColumnMap_(pSheet, PRODUCT_COL_ALIASES);
  if (!colMap.soldQty && !colMap.revenue) return;

  const sales = readSalesFromSheet_(ss);
  const soldByJan = {};
  const revByJan = {};
  const soldByCode = {};
  const revByCode = {};
  const soldByName = {};
  const revByName = {};

  sales.forEach(function (sale) {
    if (sale.status !== 'completed') return;
    (sale.items || []).forEach(function (item) {
      const q = Number(item.quantity || 0);
      const sub = Number(item.subtotal || 0);
      if (item.jan) {
        soldByJan[item.jan] = (soldByJan[item.jan] || 0) + q;
        revByJan[item.jan] = (revByJan[item.jan] || 0) + sub;
      }
      if (item.productCode) {
        soldByCode[item.productCode] = (soldByCode[item.productCode] || 0) + q;
        revByCode[item.productCode] = (revByCode[item.productCode] || 0) + sub;
      }
      if (item.name) {
        soldByName[item.name] = (soldByName[item.name] || 0) + q;
        revByName[item.name] = (revByName[item.name] || 0) + sub;
      }
    });
  });

  const lastRow = pSheet.getLastRow();
  const lastCol = Math.max(1, pSheet.getLastColumn());
  const rows = pSheet.getRange(2, 1, lastRow - 1, lastCol).getValues();

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const name = colMap.name ? String(r[colMap.name - 1] || '').trim() : '';
    if (!name || isSummaryOrCoinRow_(name)) continue;

    const jan = colMap.jan ? normalizeJan_(r[colMap.jan - 1]) : '';
    const code = colMap.productCode ? String(r[colMap.productCode - 1] || '').trim() : '';

    let sold = 0;
    let rev = 0;
    if (jan && soldByJan[jan] !== undefined) {
      sold = soldByJan[jan];
      rev = revByJan[jan];
    } else if (code && soldByCode[code] !== undefined) {
      sold = soldByCode[code];
      rev = revByCode[code];
    } else if (soldByName[name] !== undefined) {
      sold = soldByName[name];
      rev = revByName[name];
    }

    safeSetCellValue_(pSheet, i + 2, colMap.soldQty, sold);
    safeSetCellValue_(pSheet, i + 2, colMap.revenue, rev, '¥#,##0');
  }
}

/**
 * Rebuilds the two read-only summary tabs (グループ別集計 & 日別売上サマリー)
 * directly from the current spreadsheet contents so manual edits stay 100% in sync.
 */
function recalculateDerivedViews_(ss) {
  const products = readProductsFromSheet_(ss);
  const sales = readSalesFromSheet_(ss);

  // 1) グループ別集計
  const gHeaders = [
    '会社',
    '商品グループ',
    '登録種類数',
    '初期在庫計',
    '販売数計',
    '残り在庫計',
    '売上金額計',
    '消化率(%)',
  ];
  const gSheet = getOrCreateSheet_(ss, SHEET_GROUP_SUMMARY, gHeaders);
  gSheet.clearContents();
  gSheet.getRange(1, 1, 1, gHeaders.length).setValues([gHeaders]);
  styleHeaderRow_(gSheet, gHeaders.length);

  const soldByProd = {};
  const revByProd = {};
  sales.forEach(function (sale) {
    if (sale.status !== 'completed') return;
    (sale.items || []).forEach(function (item) {
      const matched = products.find(function (p) {
        return (
          (item.jan && p.jan === item.jan) ||
          (item.productCode && p.productCode === item.productCode) ||
          p.name === item.name
        );
      });
      if (!matched) return;
      soldByProd[matched.id] = (soldByProd[matched.id] || 0) + Number(item.quantity || 0);
      revByProd[matched.id] = (revByProd[matched.id] || 0) + Number(item.subtotal || 0);
    });
  });

  const groupMap = {};
  products.forEach(function (p) {
    const company = p.company || 'その他';
    const group = p.group || 'その他';
    const key = company + '||' + group;
    if (!groupMap[key]) {
      groupMap[key] = {
        company: company,
        group: group,
        variants: 0,
        initialStock: 0,
        sold: 0,
        remaining: 0,
        revenue: 0,
      };
    }
    const g = groupMap[key];
    g.variants += 1;
    g.initialStock += Number(p.initialStock || 0);
    g.sold += soldByProd[p.id] || 0;
    g.remaining += Number(p.stock || 0);
    g.revenue += revByProd[p.id] || 0;
  });

  const gRows = [];
  let sumVariants = 0;
  let sumInit = 0;
  let sumSold = 0;
  let sumRem = 0;
  let sumRev = 0;

  Object.keys(groupMap)
    .sort()
    .forEach(function (key) {
      const g = groupMap[key];
      const rate = g.initialStock > 0 ? Math.round((g.sold / g.initialStock) * 100) : 0;
      sumVariants += g.variants;
      sumInit += g.initialStock;
      sumSold += g.sold;
      sumRem += g.remaining;
      sumRev += g.revenue;
      gRows.push([
        g.company,
        g.group,
        g.variants,
        g.initialStock,
        g.sold,
        g.remaining,
        g.revenue,
        rate,
      ]);
    });

  if (gRows.length > 0) {
    gRows.push([
      '総合計',
      '',
      sumVariants,
      sumInit,
      sumSold,
      sumRem,
      sumRev,
      sumInit > 0 ? Math.round((sumSold / sumInit) * 100) : 0,
    ]);
    gSheet.getRange(2, 1, gRows.length, gHeaders.length).setValues(gRows);
    gSheet.getRange(2, 7, gRows.length, 1).setNumberFormat('¥#,##0');
    gSheet
      .getRange(gRows.length + 1, 1, 1, gHeaders.length)
      .setFontWeight('bold')
      .setBackground('#ECFDF5');
  }

  // 2) 日別売上サマリー
  const dHeaders = ['開催日', '完了会計件数', '販売点数', '売上合計', '会社別内訳'];
  const dSheet = getOrCreateSheet_(ss, SHEET_DAILY, dHeaders);
  dSheet.clearContents();
  dSheet.getRange(1, 1, 1, dHeaders.length).setValues([dHeaders]);
  styleHeaderRow_(dSheet, dHeaders.length);

  const byDate = {};
  sales.forEach(function (sale) {
    if (sale.status !== 'completed') return;
    const d = sale.businessDate || formatDateTime_(sale.timestamp).slice(0, 10).replace(/\//g, '-');
    if (!byDate[d]) {
      byDate[d] = { count: 0, items: 0, revenue: 0, byCompany: {} };
    }
    byDate[d].count += 1;
    byDate[d].revenue += Number(sale.totalAmount || 0);
    (sale.items || []).forEach(function (item) {
      byDate[d].items += Number(item.quantity || 0);
      const c = item.company || 'その他';
      byDate[d].byCompany[c] = (byDate[d].byCompany[c] || 0) + Number(item.subtotal || 0);
    });
  });

  const dates = Object.keys(byDate).sort();
  const dRows = [];
  let sumCount = 0;
  let sumItems = 0;
  let sumDailyRev = 0;

  dates.forEach(function (d) {
    const rec = byDate[d];
    sumCount += rec.count;
    sumItems += rec.items;
    sumDailyRev += rec.revenue;
    const breakdown = Object.keys(rec.byCompany)
      .map(function (c) {
        return c + ': ¥' + Number(rec.byCompany[c]).toLocaleString();
      })
      .join(' ／ ');
    dRows.push([d, rec.count, rec.items, rec.revenue, breakdown]);
  });

  if (dRows.length > 0) {
    dRows.push(['全日程合計', sumCount, sumItems, sumDailyRev, '']);
    dSheet.getRange(2, 1, dRows.length, dHeaders.length).setValues(dRows);
    dSheet.getRange(2, 4, dRows.length, 1).setNumberFormat('¥#,##0');
    dSheet
      .getRange(dRows.length + 1, 1, 1, dHeaders.length)
      .setFontWeight('bold')
      .setBackground('#ECFDF5');
  }
}

function ensureCashSheet_(ss) {
  return getOrCreateSheet_(ss, SHEET_CASH, CASH_DEFAULT_HEADERS);
}

function appendCashCount_(ss, rec) {
  const sheet = ensureCashSheet_(ss);
  const c = rec.counts || {};
  const row = [
    formatDateTime_(rec.timestamp),
    rec.businessDate || '',
    Number(c.coin1 || 0),
    Number(c.coin5 || 0),
    Number(c.coin10 || 0),
    Number(c.coin50 || 0),
    Number(c.coin100 || 0),
    Number(c.coin500 || 0),
    Number(c.bill1000 || 0),
    Number(c.bill5000 || 0),
    Number(c.bill10000 || 0),
    Number(rec.countedTotal || 0),
    Number(rec.startingFloat || 0),
    Number(rec.netCashIncrease || 0),
    Number(rec.expectedSalesTotal || 0),
    Number(rec.discrepancy || 0),
    rec.note || '',
  ];
  const nextRow = sheet.getLastRow() + 1;
  sheet.getRange(nextRow, 1, 1, row.length).setValues([row]);
  sheet.getRange(nextRow, 12, 1, 5).setNumberFormat('¥#,##0');
}

function readProductsFromSheet_(ss) {
  const sheet = ss.getSheetByName(SHEET_PRODUCTS);
  if (!sheet || sheet.getLastRow() < 2) return [];
  const colMap = resolveColumnMap_(sheet, PRODUCT_COL_ALIASES);
  const lastRow = sheet.getLastRow();
  const lastCol = Math.max(1, sheet.getLastColumn());
  const rows = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();

  const products = [];
  let lastCompany = 'その他';

  rows.forEach(function (r, idx) {
    const getVal = function (col) {
      return col && col >= 1 && col <= r.length ? r[col - 1] : '';
    };

    const rawCompany = String(getVal(colMap.company) || '').trim();
    if (rawCompany) lastCompany = rawCompany;

    const name = String(getVal(colMap.name) || '').trim();
    if (!name || isSummaryOrCoinRow_(name)) return;

    const price = Math.max(0, Math.round(parseNumber_(getVal(colMap.price))));
    if (price <= 0) return;

    const group = String(getVal(colMap.group) || '').trim() || 'その他';
    const variant = String(getVal(colMap.variant) || '').trim();
    const productCode = String(getVal(colMap.productCode) || '').trim();
    const jan = normalizeJan_(getVal(colMap.jan));
    const initialStock = Math.max(0, Math.round(parseNumber_(getVal(colMap.initialStock))));
    const rawStock = getVal(colMap.stock);
    const stock =
      rawStock !== '' && rawStock !== null && rawStock !== undefined
        ? Math.max(0, Math.round(parseNumber_(rawStock)))
        : initialStock;
    const countryName = String(getVal(colMap.countryName) || '').trim() || '世界の生産地';
    const region = String(getVal(colMap.region) || '').trim();
    const story = String(getVal(colMap.story) || '').trim();
    const badgesRaw = String(getVal(colMap.badges) || '').trim();
    const existingId = String(getVal(colMap.id) || '').trim();

    const stableId = existingId || 'sheet-' + (jan || productCode || 'row-' + (idx + 2));

    products.push({
      id: stableId,
      company: lastCompany,
      group: group,
      name: name,
      variant: variant,
      productCode: productCode || undefined,
      jan: jan,
      price: price,
      initialStock: initialStock || stock,
      stock: stock,
      countryName: countryName,
      region: region,
      story: story,
      badges: badgesRaw ? badgesRaw.split(/[|;、,]/).map(function (b) { return b.trim(); }).filter(Boolean) : ['fairtrade'],
    });
  });

  return products;
}

function readSalesFromSheet_(ss) {
  const sheet = ss.getSheetByName(SHEET_SALES);
  if (!sheet || sheet.getLastRow() < 2) return [];
  const colMap = resolveColumnMap_(sheet, SALES_COL_ALIASES);
  const lastRow = sheet.getLastRow();
  const lastCol = Math.max(1, sheet.getLastColumn());
  const rows = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();

  const byId = {};

  rows.forEach(function (r, idx) {
    const getVal = function (col) {
      return col && col >= 1 && col <= r.length ? r[col - 1] : '';
    };

    const receiptNo = String(getVal(colMap.receiptNo) || '').trim();
    const businessDateRaw = getVal(colMap.businessDate);
    const businessDate =
      businessDateRaw instanceof Date
        ? Utilities.formatDate(businessDateRaw, Session.getScriptTimeZone() || 'Asia/Tokyo', 'yyyy-MM-dd')
        : String(businessDateRaw || '').trim();
    const dtVal = getVal(colMap.dateTime);
    const statusRaw = String(getVal(colMap.status) || '').trim();
    const company = String(getVal(colMap.company) || '').trim() || 'その他';
    const group = String(getVal(colMap.group) || '').trim() || 'その他';
    const name = String(getVal(colMap.name) || '').trim();
    const variant = String(getVal(colMap.variant) || '').trim();
    const productCode = String(getVal(colMap.productCode) || '').trim();
    const jan = normalizeJan_(getVal(colMap.jan));
    const price = parseNumber_(getVal(colMap.price));
    const quantity = parseNumber_(getVal(colMap.quantity));
    const subtotalVal = getVal(colMap.subtotal);
    const subtotal = subtotalVal !== '' ? parseNumber_(subtotalVal) : price * quantity;
    const totalAmount = parseNumber_(getVal(colMap.totalAmount));
    const receivedAmount = parseNumber_(getVal(colMap.receivedAmount));
    const changeAmount = parseNumber_(getVal(colMap.changeAmount));
    const saleId = String(getVal(colMap.saleId) || receiptNo || 'row-' + (idx + 2)).trim();

    if (!name && !receiptNo) return;

    const ts =
      dtVal instanceof Date
        ? dtVal.getTime()
        : Date.parse(String(dtVal || '').replace(/\//g, '-')) || Date.now();

    if (!byId[saleId]) {
      byId[saleId] = {
        id: saleId,
        receiptNo: receiptNo,
        timestamp: ts,
        businessDate: businessDate || formatDateTime_(ts).slice(0, 10).replace(/\//g, '-'),
        items: [],
        totalAmount: totalAmount,
        receivedAmount: receivedAmount,
        changeAmount: changeAmount,
        status: statusRaw.indexOf('取消') !== -1 ? 'cancelled' : 'completed',
        countries: [],
        impactMessage: '',
        sheetSynced: true,
      };
    }

    const sale = byId[saleId];
    if (totalAmount > 0 && sale.totalAmount === 0) sale.totalAmount = totalAmount;
    if (receivedAmount > 0 && sale.receivedAmount === 0) sale.receivedAmount = receivedAmount;
    if (changeAmount > 0 && sale.changeAmount === 0) sale.changeAmount = changeAmount;
    if (statusRaw.indexOf('取消') !== -1) sale.status = 'cancelled';

    sale.items.push({
      productId: jan || productCode || name,
      jan: jan,
      productCode: productCode || undefined,
      company: company,
      group: group,
      variant: variant,
      name: name,
      price: price,
      quantity: quantity,
      subtotal: subtotal,
      countryName: '',
      category: group,
    });
  });

  return Object.keys(byId)
    .map(function (k) {
      const s = byId[k];
      if (s.totalAmount === 0) {
        s.totalAmount = s.items.reduce(function (sum, i) {
          return sum + i.subtotal;
        }, 0);
      }
      return s;
    })
    .sort(function (a, b) {
      return b.timestamp - a.timestamp;
    });
}
