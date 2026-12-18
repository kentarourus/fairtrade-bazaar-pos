/**
 * フェアトレードバザー POS - Googleスプレッドシート双方向リアルタイム連携スクリプト (GAS)
 *
 * 【セキュリティ・安全設計】
 * - 書き込み系（syncAll / recordSale / cancelSale / upsertProduct / deleteProduct / recordCashCount / registerSession）
 *   はすべてスクリプトプロパティ `POS_WRITE_KEY` を必須検証します。
 * - 閲覧系（pullProducts / getDashboard）も、`POS_SESSION_PASS_HASH` が登録されている場合は
 *   有効期限付き認証トークン（authToken）または 4桁コード＋パスワードハッシュ／書き込みキーの認証を必須とし、
 *   端末ロール（scanner / customer / dashboard / register / admin）に応じて取得範囲を制限します。
 * - 「商品マスタ・在庫」「売上履歴」は全消去（clearContents）せず、1行目見出しから列位置を自動判別し数式を保護します。
 * - 会計・取消時は該当取引のみの差分送信に対応し、複数レジによる過剰販売（在庫マイナス）を検知して返却します。
 *
 * 【導入・更新手順】
 * 1. Googleスプレッドシート →「拡張機能」→「Apps Script」に貼り付けて保存
 * 2. 「プロジェクトの設定」→「スクリプト プロパティ」に `POS_WRITE_KEY` を登録
 * 3. 「デプロイ」→「新しいデプロイ」（ウェブアプリ / アクセスできるユーザー: 全員）
 *    ※既存デプロイの更新は「デプロイを管理」→ 鉛筆アイコン →「新バージョン」
 */

const SHEET_PRODUCTS = '商品マスタ・在庫';
const SHEET_GROUP_SUMMARY = 'グループ別集計';
const SHEET_SALES = '売上履歴';
const SHEET_DAILY = '日別売上サマリー';
const SHEET_CASH = '現金点検（金種表）';
const SHEET_SHIFTS = 'シフト表';
const SHEET_MANUAL_REG = '手入力レジ（予備・PC用）';

const PRODUCT_DEFAULT_HEADERS = [
  '会社',
  '商品グループ',
  '商品名',
  '種類(フレーバー・柄)',
  '商品番号',
  'JANコード',
  '単価',
  '仕入原価',
  '初期在庫',
  '予定総額',
  '販売数',
  '残り在庫',
  '売上金額',
  '生産国',
  '地域',
  'ストーリー',
  '認証ラベル',
  '最終更新',
  '商品ID',
];

const SALES_DEFAULT_HEADERS = [
  '取引番号',
  'レジ番号',
  '担当者',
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
  'レジ番号',
  '担当者',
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
  costPrice: ['仕入原価', '原価', '仕入単価', '仕入れ単価'],
  initialStock: ['初期在庫', '数量', '仕入数', '仕入れ数'],
  expectedTotal: ['予定総額', '予定金額', '仕入予定額'],
  soldQty: ['販売数', '売上数', '売れた数'],
  stock: ['残り在庫', '残り数量', '現在在庫', '在庫', '在庫数'],
  revenue: ['売上金額', '売上金額(円)', '売上'],
  countryName: ['生産国', '原産国', '産地'],
  region: ['地域', 'エリア'],
  story: ['ストーリー', '説明', 'フェアトレードストーリー'],
  badges: ['認証ラベル', 'ラベル', '認証'],
  updatedAt: ['最終更新', '更新日時', 'updatedAt'],
  id: ['商品ID', 'ID'],
};

const SALES_COL_ALIASES = {
  receiptNo: ['取引番号', '伝票番号', 'レシート番号'],
  registerId: ['レジ番号', 'レジ', '端末'],
  operatorName: ['担当者', '担当', 'スタッフ'],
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
// Auth Token Signing & Read Authorization Helpers
// ============================================================

function getOrCreateTokenSecret_(props) {
  let secret = props.getProperty('POS_TOKEN_SECRET');
  if (!secret) {
    secret =
      'tok-' +
      Date.now().toString(36) +
      '-' +
      Math.random().toString(36).slice(2) +
      Math.random().toString(36).slice(2);
    try {
      props.setProperty('POS_TOKEN_SECRET', secret);
    } catch (_) {}
  }
  return secret;
}

function simpleHmacHex_(secret, message) {
  if (typeof Utilities !== 'undefined' && Utilities.computeHmacSha256Signature) {
    const sig = Utilities.computeHmacSha256Signature(message, secret);
    return sig
      .map(function (b) {
        const v = b < 0 ? b + 256 : b;
        return (v < 16 ? '0' : '') + v.toString(16);
      })
      .join('');
  }
  // Fallback for local VM unit tests where GAS Utilities is absent
  let h1 = 0x811c9dc5;
  const full = secret + '|' + message;
  for (let i = 0; i < full.length; i++) {
    h1 ^= full.charCodeAt(i);
    h1 = Math.imul(h1, 16777619);
  }
  return ('00000000' + (h1 >>> 0).toString(16)).slice(-8);
}

function issueAuthToken_(props, role, ttlMs) {
  const safeRole =
    role === 'admin' || role === 'register' || role === 'dashboard' || role === 'scanner' || role === 'customer'
      ? role
      : 'dashboard';
  const expiresAt = Date.now() + (ttlMs || 12 * 60 * 60 * 1000); // 12 hours
  const code4 = props.getProperty('POS_SESSION_CODE') || '0000';
  const payload = safeRole + '.' + code4 + '.' + expiresAt;
  const sig = simpleHmacHex_(getOrCreateTokenSecret_(props), payload);
  return {
    authToken: payload + '.' + sig,
    expiresAt: expiresAt,
    role: safeRole,
  };
}

function verifyAuthToken_(props, token) {
  if (!token || typeof token !== 'string') return { ok: false, role: null };
  const parts = token.split('.');
  if (parts.length !== 4) return { ok: false, role: null };
  const role = parts[0];
  const code4 = parts[1];
  const expiresAt = Number(parts[2] || 0);
  const sig = parts[3];
  if (!expiresAt || Date.now() > expiresAt) {
    return { ok: false, role: null, expired: true };
  }
  const storedCode = props.getProperty('POS_SESSION_CODE') || '';
  if (storedCode && code4 !== storedCode) {
    return { ok: false, role: null };
  }
  const expectedSig = simpleHmacHex_(
    getOrCreateTokenSecret_(props),
    role + '.' + code4 + '.' + expiresAt
  );
  if (sig !== expectedSig) {
    return { ok: false, role: null };
  }
  return { ok: true, role: role, expiresAt: expiresAt };
}

/**
 * Authorizes read operations (pullProducts / getDashboard).
 * If POS_SESSION_PASS_HASH is set, unauthenticated reads are denied!
 */
function authorizeRead_(props, params, requiredScope) {
  const expectedWriteKey = props.getProperty('POS_WRITE_KEY') || '';
  const suppliedWriteKey = String((params && params.writeKey) || '').trim();
  if (expectedWriteKey && suppliedWriteKey && suppliedWriteKey === expectedWriteKey) {
    return { ok: true, role: 'admin' };
  }

  const storedCode = props.getProperty('POS_SESSION_CODE') || '';
  const storedHash = props.getProperty('POS_SESSION_PASS_HASH') || '';

  // Token-based check first
  const suppliedToken = String((params && params.authToken) || '').trim();
  if (suppliedToken) {
    const check = verifyAuthToken_(props, suppliedToken);
    if (!check.ok) {
      return {
        ok: false,
        error: check.expired
          ? '閲覧認証トークンの有効期限が切れました。再同期してください。'
          : '閲覧認証トークンが無効です。',
      };
    }
    if (requiredScope === 'dashboard' && (check.role === 'scanner' || check.role === 'customer')) {
      return {
        ok: false,
        error: 'この端末ロール（' + check.role + '）には売上履歴の閲覧権限がありません。',
      };
    }
    return { ok: true, role: check.role };
  }

  // Fallback direct (code4 + passHash) check
  const reqCode = String((params && params.code4) || '').trim();
  const reqHash = String((params && params.passHash) || '').trim();
  const reqRole = String((params && params.role) || 'dashboard').trim();
  if (storedCode && storedHash) {
    if (reqCode === storedCode && reqHash === storedHash) {
      if (requiredScope === 'dashboard' && (reqRole === 'scanner' || reqRole === 'customer')) {
        return {
          ok: false,
          error: 'この端末ロールには売上履歴の閲覧権限がありません。',
        };
      }
      return { ok: true, role: reqRole };
    }
    return {
      ok: false,
      error: 'スプレッドシートの閲覧認証が必要です（4桁コードとパスワードでログインしてください）。',
    };
  }

  // Session password not yet configured on sheet: allow legacy read for initial setup
  return { ok: true, role: 'dashboard' };
}

// ============================================================
// Spreadsheet UI Menu & Direct Edit Trigger (onEdit)
// ============================================================

function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu('🛒 フェアトレードPOS')
      .addItem('集計シートを再計算（グループ別・日別・販売数）', 'recalculateAllSummariesFromMenu')
      .addItem('初期シート構成を準備（既存データは維持）', 'ensureAllSheetsFromMenu')
      .addItem('予備の手入力レジ（未取込分）を売上履歴へ反映', 'importManualRegisterFromMenu')
      .addItem('売上履歴から残り在庫を整合リカバリ', 'reconcileStockFromMenu')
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

function reconcileStockFromMenu() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  reconcileProductStockFromHistory_(ss);
  recalculateDerivedViews_(ss);
}

function importManualRegisterFromMenu() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000);
    const result = importManualRegister_(ss);
    ss.toast(result.ok
      ? '取込 ' + result.importedCount + '件、保留 ' + (result.skippedCount || 0) + '件。保留理由はQ列をご確認ください。'
      : result.error, '手入力レジ', 8);
  } catch (err) {
    ss.toast(String(err), '手入力レジの取込エラー', 10);
  } finally {
    lock.releaseLock();
  }
}

function ensureProductFormulas_(sheet, row, cols, salesCols) {
  if (cols.expectedTotal && cols.price && cols.initialStock) {
    const total = sheet.getRange(row, cols.expectedTotal);
    if (!total.getFormula()) total.setFormulaR1C1('=RC' + cols.price + '*RC' + cols.initialStock);
  }
  if (!salesCols || !cols.name || !cols.variant || !salesCols.name || !salesCols.variant || !salesCols.status) return;
  const range = function (col) { return "'" + SHEET_SALES + "'!C" + col; };
  const criteria = ',' + range(salesCols.status) + ',"売上完了",' + range(salesCols.name) +
    ',RC' + cols.name + ',' + range(salesCols.variant) + ',RC' + cols.variant;
  function fill(target, source) {
    if (!target || !source) return;
    const cell = sheet.getRange(row, target);
    if (!cell.getFormula() && cell.getValue() === '') {
      cell.setFormulaR1C1('=SUMIFS(' + range(source) + criteria + ')');
    }
  }
  fill(cols.soldQty, salesCols.quantity);
  fill(cols.revenue, salesCols.subtotal);
}

function normalizeBusinessDate_(value) {
  if (value instanceof Date) return formatDateTime_(value.getTime()).slice(0, 10).replace(/\//g, '-');
  const text = String(value || '').trim();
  const parts = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  return parts ? parts[1] + '-' + parts[2].padStart(2, '0') + '-' + parts[3].padStart(2, '0') : text;
}

function normalizeEditedDates_(range, column, firstRow, lastRow) {
  if (!column || column < range.getColumn() || column >= range.getColumn() + range.getNumColumns()) return;
  const sheet = range.getSheet();
  const end = Math.min(lastRow, range.getLastRow(), sheet.getLastRow());
  for (let row = Math.max(firstRow, range.getRow()); row <= end; row++) {
    const cell = sheet.getRange(row, column);
    const value = cell.getValue();
    const date = normalizeBusinessDate_(value);
    if (date !== value && /^\d{4}-\d{2}-\d{2}$/.test(date) && !cell.getFormula()) {
      cell.setNumberFormat('@').setValue(date);
    }
  }
}

function onEdit(e) {
  try {
    if (!e || !e.range) return;
    const sheet = e.range.getSheet();
    const sheetName = sheet.getName();
    const row = Math.max(2, e.range.getRow());
    if (e.range.getLastRow() < row) return;
    if (sheetName === SHEET_MANUAL_REG) {
      normalizeEditedDates_(e.range, 3, 2, 2);
      normalizeEditedDates_(e.range, 2, 6, 105);
      if (e.range.getLastRow() >= 6 && sheet.getRange(5, 9).getValue() === '品番・数量') {
        previewManualRows_(sheet, Math.max(6, row), Math.min(105, e.range.getLastRow()));
      }
      return;
    }
    if (sheetName === '全体収支・精算まとめ') {
      normalizeEditedDates_(e.range, 1, 15, 18);
      return;
    }

    const ss = sheet.getParent();

    if (sheetName === SHEET_PRODUCTS) {
      const colMap = resolveColumnMap_(sheet, PRODUCT_COL_ALIASES);
      const salesSheet = ss.getSheetByName(SHEET_SALES);
      const salesCols = salesSheet && resolveColumnMap_(salesSheet, SALES_COL_ALIASES);
      const single = e.range.getNumRows() === 1 && e.range.getNumColumns() === 1;
      for (let r = row; r <= e.range.getLastRow(); r++) {
        const name = colMap.name && String(sheet.getRange(r, colMap.name).getValue() || '').trim();
        if (!name || isSummaryOrCoinRow_(name)) continue;
        if (colMap.initialStock && colMap.stock) {
          const stock = sheet.getRange(r, colMap.stock);
          const initial = sheet.getRange(r, colMap.initialStock).getValue();
          if (initial !== '' && !stock.getFormula()) {
            const current = stock.getValue();
            if (current === '') {
              stock.setValue(parseNumber_(initial));
            } else if (single && e.range.getColumn() === colMap.initialStock && e.oldValue !== undefined) {
              stock.setValue(Math.max(0, parseNumber_(current) + parseNumber_(initial) - parseNumber_(e.oldValue)));
            }
          }
        }
        if (colMap.id) {
          const id = sheet.getRange(r, colMap.id);
          if (!id.getValue()) id.setValue('sheet-' + Date.now() + '-' + r);
        }
        ensureProductFormulas_(sheet, r, colMap, salesCols);
        safeSetCellValue_(sheet, r, colMap.updatedAt, Date.now());
      }
      recalculateDerivedViews_(ss);
    } else if (sheetName === SHEET_SALES) {
      const salesCols = resolveColumnMap_(sheet, SALES_COL_ALIASES);
      normalizeEditedDates_(e.range, salesCols.businessDate, 2, sheet.getLastRow());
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
    const params = (e && e.parameter) || {};
    const action = params.action || 'ping';
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const props = PropertiesService.getScriptProperties();

    if (action === 'ping') {
      return jsonOutput({
        ok: true,
        spreadsheetName: ss.getName(),
        spreadsheetUrl: ss.getUrl(),
        sheets: ss.getSheets().map(function (s) {
          return s.getName();
        }),
        supportsDirectEdit: true,
        requiresWriteKey: true,
        requiresReadAuth: Boolean(props.getProperty('POS_SESSION_PASS_HASH')),
        sessionCode: props.getProperty('POS_SESSION_CODE') || '',
        hasSessionPassword: Boolean(props.getProperty('POS_SESSION_PASS_HASH')),
        bazaarName: props.getProperty('POS_BAZAAR_NAME') || '',
        timestamp: Date.now(),
      });
    }

    if (action === 'pullProducts') {
      const auth = authorizeRead_(props, params, 'products');
      if (!auth.ok) {
        return jsonOutput({ ok: false, authRequired: true, error: auth.error });
      }
      const products = readProductsFromSheet_(ss);
      return jsonOutput({
        ok: true,
        spreadsheetName: ss.getName(),
        products: products,
        shiftOperators: readShiftOperatorsFromSheet_(ss),
        timestamp: Date.now(),
      });
    }

    if (action === 'getDashboard') {
      const auth = authorizeRead_(props, params, 'dashboard');
      if (!auth.ok) {
        return jsonOutput({ ok: false, authRequired: true, error: auth.error });
      }
      const products = readProductsFromSheet_(ss);
      let sales = readSalesFromSheet_(ss);
      const since = Number(params.since || 0);
      const isDelta = since > 0;
      if (isDelta) {
        sales = sales.filter(function (s) {
          return Number(s.timestamp || 0) >= since;
        });
      }
      return jsonOutput({
        ok: true,
        spreadsheetName: ss.getName(),
        products: products,
        sales: sales,
        shiftOperators: readShiftOperatorsFromSheet_(ss),
        isDelta: isDelta,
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

    // Read-only session verification & token issuance (no writeKey required)
    if (body.action === 'verifySession') {
      const storedCode = props.getProperty('POS_SESSION_CODE') || '';
      const storedHash = props.getProperty('POS_SESSION_PASS_HASH') || '';
      const reqCode = String(body.code4 || '').trim();
      const reqHash = String(body.passHash || '').trim();
      const reqRole = String(body.role || 'dashboard').trim();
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
      const tokenInfo = issueAuthToken_(props, reqRole);
      const ssRead = SpreadsheetApp.getActiveSpreadsheet();
      return jsonOutput({
        ok: true,
        spreadsheetName: ssRead.getName(),
        sessionCode: storedCode,
        bazaarName: props.getProperty('POS_BAZAAR_NAME') || '',
        authToken: tokenInfo.authToken,
        expiresAt: tokenInfo.expiresAt,
        role: tokenInfo.role,
        products: readProductsFromSheet_(ssRead),
        shiftOperators: readShiftOperatorsFromSheet_(ssRead),
      });
    }

    // Authenticated read via POST (keeps tokens/hashes out of query logs)
    if (body.action === 'pullProducts') {
      const auth = authorizeRead_(props, body, 'products');
      if (!auth.ok) return jsonOutput({ ok: false, authRequired: true, error: auth.error });
      const ssRead = SpreadsheetApp.getActiveSpreadsheet();
      return jsonOutput({
        ok: true,
        spreadsheetName: ssRead.getName(),
        products: readProductsFromSheet_(ssRead),
        shiftOperators: readShiftOperatorsFromSheet_(ssRead),
        timestamp: Date.now(),
      });
    }

    if (body.action === 'getDashboard') {
      const auth = authorizeRead_(props, body, 'dashboard');
      if (!auth.ok) return jsonOutput({ ok: false, authRequired: true, error: auth.error });
      const ssRead = SpreadsheetApp.getActiveSpreadsheet();
      const products = readProductsFromSheet_(ssRead);
      let sales = readSalesFromSheet_(ssRead);
      const since = Number(body.since || 0);
      const isDelta = since > 0;
      if (isDelta) {
        sales = sales.filter(function (s) {
          return Number(s.timestamp || 0) >= since;
        });
      }
      return jsonOutput({
        ok: true,
        spreadsheetName: ssRead.getName(),
        products: products,
        sales: sales,
        shiftOperators: readShiftOperatorsFromSheet_(ssRead),
        isDelta: isDelta,
        timestamp: Date.now(),
      });
    }

    // All write actions below require POS_WRITE_KEY
    const expectedKey = props.getProperty('POS_WRITE_KEY');
    if (!expectedKey || body.writeKey !== expectedKey) {
      return jsonOutput({ ok: false, error: '書き込みキーが未設定、または一致しません。' });
    }
    if (body.action === 'checkWriteKey') {
      const tokenInfo = issueAuthToken_(props, 'admin');
      return jsonOutput({
        ok: true,
        authToken: tokenInfo.authToken,
        expiresAt: tokenInfo.expiresAt,
      });
    }

    if (!lock.tryLock(8000)) {
      return jsonOutput({ ok: false, error: 'LOCK_BUSY' });
    }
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
      const tokenInfo = issueAuthToken_(props, 'admin');
      return jsonOutput({
        ok: true,
        spreadsheetName: ss.getName(),
        sessionCode: code4,
        authToken: tokenInfo.authToken,
        expiresAt: tokenInfo.expiresAt,
      });
    }

    if (action === 'syncAll') {
      const incomingProducts = Array.isArray(body.products) ? body.products : [];
      const incomingSales = Array.isArray(body.sales) ? body.sales : [];

      const pSheet = getOrCreateSheet_(ss, SHEET_PRODUCTS, PRODUCT_DEFAULT_HEADERS);
      const existingLastRow = pSheet.getLastRow();
      // A full sync only inserts missing products. Avoid re-reading the entire sheet per existing ID.
      const idColumn = resolveColumnMap_(pSheet, PRODUCT_COL_ALIASES).id;
      const knownIds = new Set(idColumn && existingLastRow > 1
        ? pSheet.getRange(2, idColumn, existingLastRow - 1, 1).getValues().map(function (row) {
            return String(row[0] || '').trim();
          }) : []);
      incomingProducts.forEach(function (p) {
        if (p.id && knownIds.has(String(p.id).trim())) return;
        upsertSingleProductRow_(ss, p, { onlyIfMissing: true });
      });

      const oversoldWarnings = [];
      const orderedSales = incomingSales.slice().sort(function (a, b) {
        return Number(a.timestamp || 0) - Number(b.timestamp || 0);
      });
      orderedSales.forEach(function (sale) {
        const warns = mergeSale_(ss, sale, existingLastRow);
        warns.forEach(function (w) { oversoldWarnings.push(w); });
      });

      recalculateProductSalesColsFromHistory_(ss);
      recalculateDerivedViews_(ss);
      ensureCashSheet_(ss);
      if (typeof SpreadsheetApp !== 'undefined' && typeof SpreadsheetApp.flush === 'function') {
        SpreadsheetApp.flush();
      }

      const latestProducts = readProductsFromSheet_(ss);
      return jsonOutput({
        ok: true,
        spreadsheetName: ss.getName(),
        products: latestProducts,
        shiftOperators: readShiftOperatorsFromSheet_(ss),
        oversoldWarnings: oversoldWarnings,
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
      // Supports lean payload: only involved products are needed for missing-row creation
      const snapshots = Array.isArray(body.products) ? body.products : [];
      sale.items.forEach(function (item) {
        const product = snapshots.find(function (p) { return p.id === item.productId; });
        if (product) upsertSingleProductRow_(ss, product, { onlyIfMissing: true });
      });
      const oversoldWarnings = mergeSale_(ss, sale, existingLastRow);
      recalculateProductSalesColsFromHistory_(ss);
      recalculateDerivedViews_(ss);
      if (typeof SpreadsheetApp !== 'undefined' && typeof SpreadsheetApp.flush === 'function') {
        SpreadsheetApp.flush();
      }
      return jsonOutput({
        ok: true,
        spreadsheetName: ss.getName(),
        products: readProductsFromSheet_(ss),
        oversoldWarnings: oversoldWarnings,
      });
    }

    if (action === 'upsertProduct') {
      const product = body.product;
      if (!product) {
        return jsonOutput({ ok: false, error: '商品データが指定されていません。' });
      }
      // Conflict detection when baseUpdatedAt is provided and force is not set
      const baseUpdatedAt = Number(body.baseUpdatedAt || 0);
      if (baseUpdatedAt > 0 && !body.force) {
        const existingProducts = readProductsFromSheet_(ss);
        const match = existingProducts.find(function (p) {
          return (
            p.id === product.id ||
            (product.jan && p.jan === normalizeJan_(product.jan))
          );
        });
        if (match && Number(match.updatedAt || 0) > baseUpdatedAt + 1000) {
          return jsonOutput({
            ok: false,
            conflict: true,
            remoteProduct: match,
            error: '他の端末またはスプレッドシート側で同じ商品がより新しく更新されています。',
          });
        }
      }
      upsertSingleProductRow_(ss, product, { onlyIfMissing: false });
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

    if (action === 'reconcileStock') {
      reconcileProductStockFromHistory_(ss);
      recalculateDerivedViews_(ss);
      return jsonOutput({
        ok: true,
        spreadsheetName: ss.getName(),
        products: readProductsFromSheet_(ss),
      });
    }

    if (action === 'importManualRegister') {
      const imported = importManualRegister_(ss);
      return jsonOutput({
        ok: imported.ok,
        spreadsheetName: ss.getName(),
        importedCount: imported.importedCount || 0,
        skippedCount: imported.skippedCount || 0,
        oversoldWarnings: imported.oversoldWarnings || [],
        products: imported.products || readProductsFromSheet_(ss),
        error: imported.error,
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
      if (lock.hasLock()) lock.releaseLock();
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
  const value = String(raw).normalize('NFKC').trim();
  if (/[a-zA-Z]/.test(value)) return /^[a-zA-Z0-9]+$/.test(value) ? value.toUpperCase() : '';
  return value.replace(/\D/g, '');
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
    for (let c = 0; c < headers.length; c++) {
      if (candidates.indexOf(headers[c]) !== -1) {
        map[field] = c + 1;
        return;
      }
    }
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

function safeSetCellValue_(sheet, row, col, value, numberFormat) {
  if (!col || col < 1) return;
  const cell = sheet.getRange(row, col);
  if (cell.getFormula()) return;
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

  if (targetId && colMap.id) {
    for (let i = 0; i < rows.length; i++) {
      if (String(rows[i][colMap.id - 1] || '').trim() === targetId) return i + 2;
    }
  }
  if (targetJan && colMap.jan) {
    for (let i = 0; i < rows.length; i++) {
      if (normalizeJan_(rows[i][colMap.jan - 1]) === targetJan) return i + 2;
    }
  }
  if (targetCode && colMap.productCode) {
    for (let i = 0; i < rows.length; i++) {
      if (String(rows[i][colMap.productCode - 1] || '').trim() === targetCode) return i + 2;
    }
  }
  if (targetName && colMap.name) {
    for (let i = 0; i < rows.length; i++) {
      if (String(rows[i][colMap.name - 1] || '').trim() !== targetName) continue;
      if (colMap.variant && String(rows[i][colMap.variant - 1] || '').trim() !== String(criteria.variant || '').trim()) continue;
      return i + 2;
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
    variant: product.variant,
  });

  if (existingRow !== -1) {
    if (options && options.onlyIfMissing) {
      if (colMap.id && product.id) {
        const idCell = sheet.getRange(existingRow, colMap.id);
        if (!String(idCell.getValue() || '').trim() && !idCell.getFormula()) {
          idCell.setValue(product.id);
        }
      }
      return existingRow;
    }

    safeSetCellValue_(sheet, existingRow, colMap.company, product.company || '');
    safeSetCellValue_(sheet, existingRow, colMap.group, product.group || '');
    safeSetCellValue_(sheet, existingRow, colMap.name, product.name || '');
    safeSetCellValue_(sheet, existingRow, colMap.variant, product.variant || '');
    safeSetCellValue_(sheet, existingRow, colMap.productCode, product.productCode ? String(product.productCode) : '', '@');
    safeSetCellValue_(sheet, existingRow, colMap.jan, product.jan ? String(product.jan) : '', '@');
    safeSetCellValue_(sheet, existingRow, colMap.price, Number(product.price || 0), '¥#,##0');
    if (colMap.costPrice && product.costPrice !== undefined) {
      safeSetCellValue_(sheet, existingRow, colMap.costPrice, Number(product.costPrice || 0), '¥#,##0');
    }
    safeSetCellValue_(sheet, existingRow, colMap.initialStock, Number(product.initialStock || 0));
    ensureProductFormulas_(sheet, existingRow, colMap);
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
    safeSetCellValue_(sheet, existingRow, colMap.updatedAt, Number(product.updatedAt || Date.now()));
    safeSetCellValue_(sheet, existingRow, colMap.id, product.id || '');
    return existingRow;
  }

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
  setAt(colMap.costPrice, Number(product.costPrice || 0));
  setAt(colMap.initialStock, Number(product.initialStock || 0));
  setAt(colMap.stock, Number(product.stock || 0));
  setAt(colMap.countryName, product.countryName || '');
  setAt(colMap.region, product.region || '');
  setAt(colMap.story, product.story || '');
  setAt(colMap.badges, Array.isArray(product.badges) ? product.badges.join('|') : '');
  setAt(colMap.updatedAt, Number(product.updatedAt || Date.now()));
  setAt(colMap.id, product.id || '');

  const nextRow = sheet.getLastRow() + 1;
  if (colMap.productCode) sheet.getRange(nextRow, colMap.productCode).setNumberFormat('@');
  if (colMap.jan) sheet.getRange(nextRow, colMap.jan).setNumberFormat('@');
  sheet.getRange(nextRow, 1, 1, lastCol).setValues([newRow]);
  const salesSheet = getOrCreateSheet_(ss, SHEET_SALES, SALES_DEFAULT_HEADERS);
  ensureProductFormulas_(sheet, nextRow, colMap, salesSheet && resolveColumnMap_(salesSheet, SALES_COL_ALIASES));
  if (colMap.price) sheet.getRange(nextRow, colMap.price).setNumberFormat('¥#,##0');
  if (colMap.costPrice) sheet.getRange(nextRow, colMap.costPrice).setNumberFormat('¥#,##0');
  if (colMap.expectedTotal) sheet.getRange(nextRow, colMap.expectedTotal).setNumberFormat('¥#,##0');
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
 * returning oversold warnings when concurrent multi-register sales exceed stock.
 */
function mergeSale_(ss, sale, existingLastRow) {
  const inserted = appendSaleIfMissing_(ss, sale);
  if (inserted && sale.status === 'completed') {
    return applyStockDeltaForSale_(ss, sale, -1, existingLastRow);
  } else if (!inserted && sale.status === 'cancelled' && markSaleCancelled_(ss, sale.id, sale.receiptNo)) {
    return applyStockDeltaForSale_(ss, sale, 1, existingLastRow);
  }
  return [];
}

function applyStockDeltaForSale_(ss, sale, direction, existingLastRow) {
  const warnings = [];
  if (!sale || !Array.isArray(sale.items)) return warnings;
  const sheet = getOrCreateSheet_(ss, SHEET_PRODUCTS, PRODUCT_DEFAULT_HEADERS);
  const colMap = resolveColumnMap_(sheet, PRODUCT_COL_ALIASES);

  sale.items.forEach(function (item) {
    const row = findProductRow_(sheet, colMap, {
      id: item.productId,
      jan: item.jan,
      productCode: item.productCode,
      name: item.name,
      variant: item.variant,
    });

    if (row === -1 || row > existingLastRow) return;

    if (colMap.stock) {
      const cell = sheet.getRange(row, colMap.stock);
      if (!cell.getFormula()) {
        const cur = parseNumber_(cell.getValue());
        const qty = Number(item.quantity || 0);
        const rawNext = cur + direction * qty;
        if (direction < 0 && rawNext < 0) {
          warnings.push({
            productId: item.productId,
            name: item.name,
            stockBefore: cur,
            requested: qty,
            stockAfter: rawNext,
            timestamp: Date.now(),
          });
        }
        cell.setValue(Math.max(0, rawNext));
        if (colMap.updatedAt) {
          safeSetCellValue_(sheet, row, colMap.updatedAt, Date.now());
        }
      }
    }
  });
  return warnings;
}

/**
 * Heals remaining stock from (初期在庫 - 売上履歴の完了販売数) in case of partial write failure.
 */
function reconcileProductStockFromHistory_(ss) {
  recalculateProductSalesColsFromHistory_(ss);
  const pSheet = ss.getSheetByName(SHEET_PRODUCTS);
  if (!pSheet || pSheet.getLastRow() < 2) return;
  const colMap = resolveColumnMap_(pSheet, PRODUCT_COL_ALIASES);
  if (!colMap.initialStock || !colMap.soldQty || !colMap.stock) return;

  const lastRow = pSheet.getLastRow();
  const lastCol = Math.max(1, pSheet.getLastColumn());
  const rows = pSheet.getRange(2, 1, lastRow - 1, lastCol).getValues();

  for (let i = 0; i < rows.length; i++) {
    const name = colMap.name ? String(rows[i][colMap.name - 1] || '').trim() : '';
    if (!name || isSummaryOrCoinRow_(name)) continue;
    const init = Math.max(0, Math.round(parseNumber_(rows[i][colMap.initialStock - 1])));
    const sold = Math.max(0, Math.round(parseNumber_(rows[i][colMap.soldQty - 1])));
    safeSetCellValue_(pSheet, i + 2, colMap.stock, Math.max(0, init - sold));
  }
}

// ============================================================
// Non-Destructive Sales History Operations
// ============================================================

function appendSaleIfMissing_(ss, sale) {
  const sheet = getOrCreateSheet_(ss, SHEET_SALES, SALES_DEFAULT_HEADERS);
  const colMap = resolveColumnMap_(sheet, SALES_COL_ALIASES);
  const lastRow = sheet.getLastRow();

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
  const bDate = normalizeBusinessDate_(sale.businessDate) || dt.slice(0, 10).replace(/\//g, '-');

  const rows = items.map(function (item, idx) {
    const row = new Array(lastCol).fill('');
    const setAt = function (col, val) {
      if (col && col >= 1 && col <= lastCol) row[col - 1] = val;
    };
    setAt(colMap.receiptNo, sale.receiptNo || '');
    setAt(colMap.registerId, sale.registerId || 'R1');
    setAt(colMap.operatorName, sale.operatorName || '');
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
  if (colMap.businessDate) sheet.getRange(startRow, colMap.businessDate, rows.length, 1).setNumberFormat('@');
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

function markSaleCancelled_(ss, saleId, receiptNo) {
  const sheet = ss.getSheetByName(SHEET_SALES);
  if (!sheet || sheet.getLastRow() < 2) return false;
  const colMap = resolveColumnMap_(sheet, SALES_COL_ALIASES);
  if ((!colMap.saleId && !colMap.receiptNo) || !colMap.status) return false;

  const lastRow = sheet.getLastRow();
  const idValues = colMap.saleId
    ? sheet.getRange(2, colMap.saleId, lastRow - 1, 1).getValues()
    : null;
  const receiptValues = colMap.receiptNo
    ? sheet.getRange(2, colMap.receiptNo, lastRow - 1, 1).getValues()
    : null;
  const statusValues = sheet.getRange(2, colMap.status, lastRow - 1, 1).getValues();
  const targetId = String(saleId || '').trim();
  const targetNo = String(receiptNo || '').trim();
  let changed = false;

  for (let i = 0; i < statusValues.length; i++) {
    const rowId = idValues ? String(idValues[i][0] || '').trim() : '';
    const rowNo = receiptValues ? String(receiptValues[i][0] || '').trim() : '';
    const matches =
      (targetId && rowId && rowId === targetId) ||
      (targetNo && rowNo && rowNo === targetNo);
    if (matches) {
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
        const key = JSON.stringify([item.name, item.variant || '']);
        soldByName[key] = (soldByName[key] || 0) + q;
        revByName[key] = (revByName[key] || 0) + sub;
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

    const variant = colMap.variant ? String(r[colMap.variant - 1] || '').trim() : '';
    const key = JSON.stringify([name, variant]);
    let sold = 0;
    let rev = 0;
    if (jan && soldByJan[jan] !== undefined) {
      sold = soldByJan[jan];
      rev = revByJan[jan];
    } else if (code && soldByCode[code] !== undefined) {
      sold = soldByCode[code];
      rev = revByCode[code];
    } else if (soldByName[key] !== undefined) {
      sold = soldByName[key];
      rev = revByName[key];
    }

    safeSetCellValue_(pSheet, i + 2, colMap.soldQty, sold);
    safeSetCellValue_(pSheet, i + 2, colMap.revenue, rev, '¥#,##0');
  }
}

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

  const groupMap = {};
  function groupFor(item) {
    const company = item.company || 'その他';
    const group = item.group || 'その他';
    const key = JSON.stringify([company, group]);
    if (!groupMap[key]) {
      groupMap[key] = { company, group, variants: 0, initialStock: 0, sold: 0, remaining: 0, revenue: 0 };
    }
    return groupMap[key];
  }
  products.forEach(function (p) {
    const g = groupFor(p);
    g.variants += 1;
    g.initialStock += Number(p.initialStock || 0);
    g.remaining += Number(p.stock || 0);
  });
  sales.forEach(function (sale) {
    if (sale.status !== 'completed') return;
    sale.items.forEach(function (item) {
      const g = groupFor(item);
      g.sold += item.quantity;
      g.revenue += item.subtotal;
    });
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
    rec.registerId || 'R1',
    rec.operatorName || '',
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
  sheet.getRange(nextRow, 14, 1, 5).setNumberFormat('¥#,##0');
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

    const costPriceRaw = colMap.costPrice ? getVal(colMap.costPrice) : '';
    const costPrice =
      costPriceRaw !== '' && costPriceRaw !== null && costPriceRaw !== undefined
        ? Math.max(0, Math.round(parseNumber_(costPriceRaw)))
        : undefined;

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
    const updatedRaw = colMap.updatedAt ? getVal(colMap.updatedAt) : '';
    const updatedAt =
      updatedRaw instanceof Date
        ? updatedRaw.getTime()
        : Number(updatedRaw) || Date.now();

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
      costPrice: costPrice,
      initialStock: initialStock || stock,
      stock: stock,
      countryName: countryName,
      region: region,
      story: story,
      badges: badgesRaw ? badgesRaw.split(/[|;、,]/).map(function (b) { return b.trim(); }).filter(Boolean) : ['fairtrade'],
      updatedAt: updatedAt,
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
    const registerId = String(getVal(colMap.registerId) || '').trim() || 'R1';
    const operatorName = String(getVal(colMap.operatorName) || '').trim() || '';
    const businessDate = normalizeBusinessDate_(getVal(colMap.businessDate));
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
        registerId: registerId,
        operatorName: operatorName,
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

// ============================================================
// シフト表からの担当者自動抽出 & 予備手入力レジ一括取込
// ============================================================

function readShiftOperatorsFromSheet_(ss) {
  let sheet = ss.getSheetByName(SHEET_SHIFTS);
  if (!sheet) {
    const sheets = ss.getSheets ? ss.getSheets() : [];
    for (let i = 0; i < sheets.length; i++) {
      if (sheets[i].getName().indexOf('シフト') !== -1) {
        sheet = sheets[i];
        break;
      }
    }
  }
  if (!sheet || sheet.getLastRow() < 2) return [];

  const lastRow = sheet.getLastRow();
  const lastCol = Math.max(1, sheet.getLastColumn());
  const scanRows = Math.min(5, lastRow);
  const grid = sheet.getRange(1, 1, lastRow, lastCol).getValues();

  const headerRegex = /^(氏名|名前|担当者|担当者名|ボランティア氏名|スタッフ氏名)$/;
  const skipValueRegex = /^(氏名|名前|担当者|4桁番号|４桁番号|時間|時間帯|例|記入例|※|\-)$/;
  const nameCols = [];

  for (let r = 0; r < scanRows; r++) {
    for (let c = 0; c < lastCol; c++) {
      const cellStr = String(grid[r][c] || '').replace(/\s+/g, '').trim();
      if (headerRegex.test(cellStr)) {
        nameCols.push({ colIdx: c, startRowIdx: r + 1 });
      }
    }
  }

  if (nameCols.length === 0) return [];

  const seen = {};
  const result = [];
  nameCols.forEach(function (info) {
    for (let r = info.startRowIdx; r < lastRow; r++) {
      const raw = String(grid[r][info.colIdx] || '').trim();
      if (!raw) continue;
      if (/^\d+$/.test(raw)) continue;
      if (raw.indexOf('※') === 0 || raw.indexOf('例:') === 0 || raw.indexOf('例：') === 0) continue;
      if (skipValueRegex.test(raw.replace(/\s+/g, ''))) continue;
      if (raw.length > 30) continue;
      if (!seen[raw]) {
        seen[raw] = true;
        result.push(raw);
      }
      if (result.length >= 60) return;
    }
  });

  return result;
}

function parseManualBasket_(row, shortcuts, products) {
  const signature = row.slice(3, 9).concat(row[11]).join('|');
  const quantities = new Map();
  function add(code, quantity) {
    const digits = String(code).replace(/^0+(?=\d)/, '');
    const matches = products.filter(p => p.productCode && String(p.productCode).replace(/^0+(?=\d)/, '') === digits);
    if (matches.length !== 1) throw new Error((matches.length ? '重複品番 ' : '未登録番号 ') + code);
    const product = matches[0];
    const count = (quantities.get(product) || 0) + quantity;
    if (!Number.isSafeInteger(count) || quantity < 1 || !Number.isSafeInteger(count * product.price)) throw new Error('数量を確認 ' + code);
    quantities.set(product, count);
  }
  shortcuts.forEach((code, i) => {
    const value = row[3 + i];
    if (value === '' || value === 0) return;
    if (!/^\d+$/.test(String(value))) throw new Error('個数は整数で入力');
    add(code, Number(value));
  });
  const text = String(row[8]).normalize('NFKC').trim().replace(/\s*[*×xX]\s*/g, '*');
  if (text) {
    for (const token of text.split(/\s*[,、]\s*|\s+/)) {
      const match = /^(\d+)(?:\*(\d+))?$/.exec(token);
      if (!match) throw new Error('品番・数量を確認 ' + token);
      add(match[1], Number(match[2] || 1));
    }
  }
  const other = row[11];
  if (other !== '' && (!Number.isSafeInteger(other) || other < 0)) throw new Error('その他金額を確認');
  const lines = Array.from(quantities, ([product, quantity]) => ({ product, quantity }));
  const subtotal = lines.reduce((sum, line) => sum + line.product.price * line.quantity, 0);
  if (!Number.isSafeInteger(subtotal + Number(other))) throw new Error('合計金額を確認');
  return { lines, subtotal, signature };
}

function previewManualRows_(sheet, first, last) {
  if (first > last) return;
  const products = readProductsFromSheet_(sheet.getParent());
  const shortcuts = sheet.getRange(4, 4, 1, 5).getValues()[0];
  const rows = sheet.getRange(first, 1, last - first + 1, 18).getValues();
  rows.forEach((row, i) => {
    if (row[16] === '取込済') return;
    const line = first + i;
    let detail = '', count = '', amount = '', signature = '';
    try {
      const basket = parseManualBasket_(row, shortcuts, products);
      if (basket.lines.length || row[11] > 0) {
        detail = basket.lines.map(({product, quantity}) =>
          (quantity > product.stock ? '⚠ 在庫超過 ' : '') + product.name + ' ×' + quantity + '  ¥' + product.price * quantity
        ).join('\n');
        count = basket.lines.reduce((sum, item) => sum + item.quantity, 0);
        amount = basket.subtotal;
        signature = basket.signature;
      }
    } catch (error) {
      detail = '⚠ ' + error.message;
    }
    sheet.getRange(line, 10, 1, 2).setValues([[detail, count]]);
    sheet.getRange(line, 16, 1, 3).setValues([[amount, '', signature]]);
  });
}

function importManualRegister_(ss) {
  const sheet = ss.getSheetByName(SHEET_MANUAL_REG);
  if (!sheet) {
    return {
      ok: false,
      importedCount: 0,
      error: '「' + SHEET_MANUAL_REG + '」シートが見つかりません。',
    };
  }
  const lastRow = sheet.getLastRow();
  if (lastRow < 6) {
    return { ok: true, importedCount: 0, oversoldWarnings: [], products: readProductsFromSheet_(ss) };
  }

  const pSheet = getOrCreateSheet_(ss, SHEET_PRODUCTS, PRODUCT_DEFAULT_HEADERS);
  const existingProductLastRow = pSheet.getLastRow();
  const existingProducts = readProductsFromSheet_(ss);
  const byProductCode = Object.create(null);
  existingProducts.forEach(function (p) {
    if (p.productCode) byProductCode[String(p.productCode).trim()] = p;
  });

  const lastCol = Math.max(17, sheet.getLastColumn());
  const defaultDate = normalizeBusinessDate_(sheet.getRange(2, 3).getValue()) || normalizeBusinessDate_(formatDateTime_(Date.now()).slice(0, 10));

  const multiCode = sheet.getRange(5, 9).getValue() === '品番・数量';
  const ptDefaultPrices = [534, 972, 560, 1188, 259];
  const priceRow = sheet.getRange(4, 4, 1, 5).getValues()[0];
  const ptPrices = priceRow.map(function (v, idx) {
    const n = parseNumber_(v);
    return n > 0 ? n : ptDefaultPrices[idx];
  });
  const ptMeta = [
    { group: 'チョコ・板チョコ', name: '板チョコ（手入力レジ）', variant: '手入力' },
    { group: 'チョコ・フィリング', name: 'フィリング（手入力レジ）', variant: '手入力' },
    { group: 'チョコ・ミニチョコセット', name: 'ミニチョコセット（手入力レジ）', variant: '手入力' },
    { group: 'コーヒー・紅茶', name: 'フェアトレードコーヒー（手入力レジ）', variant: '手入力' },
    { group: 'ドライマンゴー・食品', name: 'ドライマンゴー（手入力レジ）', variant: '手入力' },
  ];

  const rows = sheet.getRange(6, 1, lastRow - 5, lastCol).getValues();
  let importedCount = 0;
  let skippedCount = 0;
  const oversoldWarnings = [];

  for (let i = 0; i < rows.length; i++) {
    const rNum = 6 + i;
    const row = rows[i];
    const importedStatus = String(row[16] || '').trim();
    if (importedStatus && !importedStatus.startsWith('⚠')) continue;
    let basket;
    if (multiCode) {
      try {
        basket = parseManualBasket_(row, priceRow, existingProducts);
        if (!basket.lines.length && !row[11]) continue;
        if (row[17] !== basket.signature || row[15] !== basket.subtotal) throw new Error('明細を再確認');
        if (row[13] !== '' && (!Number.isSafeInteger(row[13]) || row[13] < basket.subtotal + Number(row[11]))) {
          throw new Error('預り金を確認');
        }
      } catch (error) {
        sheet.getRange(rNum, 17).setValue('⚠ ' + error.message);
        skippedCount++;
        continue;
      }
    }

    const qtys = multiCode ? [] : [0, 1, 2, 3, 4].map(function (idx) {
      return Math.max(0, Math.round(parseNumber_(row[3 + idx])));
    });
    const codes = multiCode ? basket.lines.map(line => line.product.productCode) : [8, 9, 10]
      .map(function (cIdx) {
        return String(row[cIdx] ?? '').trim();
      })
      .filter(Boolean);
    const otherAmt = Math.max(0, Math.round(parseNumber_(row[11])));

    const hasInput =
      qtys.some(function (q) {
        return q > 0;
      }) ||
      codes.length > 0 ||
      otherAmt > 0;
    if (!hasInput) {
      if (importedStatus) sheet.getRange(rNum, 17).setValue('');
      continue;
    }
    if (codes.some(function (code) { return !byProductCode[code]; })) {
      sheet.getRange(rNum, 17).setValue('⚠️未登録番号あり');
      skippedCount++;
      continue;
    }

    const items = [];
    qtys.forEach(function (q, idx) {
      if (q <= 0) return;
      const unitPrice = ptPrices[idx];
      items.push({
        productId: 'manual-pt-' + idx,
        jan: '',
        company: 'People Tree',
        group: ptMeta[idx].group,
        variant: ptMeta[idx].variant,
        name: ptMeta[idx].name,
        price: unitPrice,
        quantity: q,
        subtotal: unitPrice * q,
        countryName: '',
        category: ptMeta[idx].group,
      });
    });

    codes.forEach(function (code, index) {
      const matched = byProductCode[code];
      const quantity = multiCode ? basket.lines[index].quantity : 1;
      items.push({
        productId: matched.id,
        jan: matched.jan || '',
        productCode: code,
        company: matched.company,
        group: matched.group,
        variant: matched.variant || '',
        name: matched.name,
        price: matched.price,
        quantity: quantity,
        subtotal: matched.price * quantity,
        countryName: matched.countryName || '',
        category: matched.group,
      });
    });

    if (otherAmt > 0) {
      items.push({
        productId: 'manual-other',
        jan: '',
        company: 'その他',
        group: 'その他',
        variant: '',
        name: '手入力その他商品',
        price: otherAmt,
        quantity: 1,
        subtotal: otherAmt,
        countryName: '',
        category: 'その他',
      });
    }

    const totalAmt = items.reduce(function (sum, it) {
      return sum + Number(it.subtotal || 0);
    }, 0);
    const receivedAmt = Math.max(0, Math.round(parseNumber_(row[13])));
    const noNum = Math.round(parseNumber_(row[0])) || (rNum - 5);
    const bDate = normalizeBusinessDate_(row[1]) || defaultDate;
    const operatorName = String(row[2] || '').trim() || '手入力レジ';
    const ts = Date.parse(bDate + 'T12:00:00+09:00') || Date.now();

    const sale = {
      id: 'manual-row-' + rNum,
      receiptNo: 'M-' + ('0000' + noNum).slice(-4),
      registerId: 'MANUAL',
      operatorName: operatorName,
      businessDate: bDate,
      timestamp: ts,
      status: 'completed',
      items: items,
      totalAmount: totalAmt,
      receivedAmount: receivedAmt,
      changeAmount: receivedAmt > 0 ? receivedAmt - totalAmt : 0,
    };

    const warns = mergeSale_(ss, sale, existingProductLastRow);
    warns.forEach(function (w) {
      oversoldWarnings.push(w);
    });

    sheet.getRange(rNum, 17).setValue('取込済');
    importedCount += 1;
  }

  if (importedCount > 0) {
    recalculateProductSalesColsFromHistory_(ss);
    recalculateDerivedViews_(ss);
  }

  return {
    ok: true,
    importedCount: importedCount,
    skippedCount: skippedCount,
    oversoldWarnings: oversoldWarnings,
    products: readProductsFromSheet_(ss),
  };
}
