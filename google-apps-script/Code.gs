/**
 * フェアトレードバザー POS - Googleスプレッドシート連携スクリプト (Google Apps Script)
 *
 * 【導入手順（約2分）】
 * 1. 連携したいGoogleスプレッドシートを開く（新規シート、または去年のシートをコピーしたシート）
 * 2. メニュー「拡張機能」→「Apps Script」を開く
 * 3. もともと入っているコードをすべて消して、このコードを貼り付けて保存（Ctrl+S）
 * 4. 右上「デプロイ」→「新しいデプロイ」
 *    - 種類：ウェブアプリ
 *    - 次のユーザーとして実行：自分
 *    - アクセスできるユーザー：全員
 * 5. 「デプロイ」を押して承認すると発行される「ウェブアプリURL（.../exec）」を
 *    POSアプリの管理画面「スプレッドシート連携」に貼り付ければ完了！
 */

const SHEET_PRODUCTS = '商品マスタ・在庫';
const SHEET_GROUP_SUMMARY = 'グループ別集計';
const SHEET_SALES = '売上履歴';
const SHEET_DAILY = '日別売上サマリー';
const SHEET_CASH = '現金点検（金種表）';

function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) || 'ping';
    const ss = SpreadsheetApp.getActiveSpreadsheet();

    if (action === 'ping') {
      return jsonOutput({
        ok: true,
        spreadsheetName: ss.getName(),
        spreadsheetUrl: ss.getUrl(),
        sheets: ss.getSheets().map(function (s) {
          return s.getName();
        }),
        timestamp: Date.now(),
      });
    }

    if (action === 'pullProducts') {
      const products = readProductsFromSheet_(ss);
      return jsonOutput({
        ok: true,
        spreadsheetName: ss.getName(),
        products: products,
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
    lock.waitLock(15000);
    const raw = (e && e.postData && e.postData.contents) || '{}';
    const body = JSON.parse(raw);
    const action = body.action || '';
    const ss = SpreadsheetApp.getActiveSpreadsheet();

    if (action === 'syncAll') {
      const products = Array.isArray(body.products) ? body.products : [];
      const sales = Array.isArray(body.sales) ? body.sales : [];
      writeSalesSheetFull_(ss, sales);
      writeProductsAndGroupSheets_(ss, products, sales);
      writeDailySummarySheet_(ss, sales);
      ensureCashSheet_(ss);
      return jsonOutput({
        ok: true,
        spreadsheetName: ss.getName(),
        syncedProducts: products.length,
        syncedSales: sales.length,
      });
    }

    if (action === 'recordSale') {
      const sale = body.sale;
      const products = Array.isArray(body.products) ? body.products : [];
      const sales = Array.isArray(body.sales) ? body.sales : [];
      if (sale) {
        appendSaleIfMissing_(ss, sale);
      }
      if (products.length > 0) {
        writeProductsAndGroupSheets_(ss, products, sales);
      }
      if (sales.length > 0) {
        writeDailySummarySheet_(ss, sales);
      }
      return jsonOutput({
        ok: true,
        spreadsheetName: ss.getName(),
        receiptNo: sale ? sale.receiptNo : '',
      });
    }

    if (action === 'cancelSale') {
      const saleId = body.saleId || '';
      const products = Array.isArray(body.products) ? body.products : [];
      const sales = Array.isArray(body.sales) ? body.sales : [];
      if (saleId) {
        markSaleCancelled_(ss, saleId);
      }
      if (products.length > 0) {
        writeProductsAndGroupSheets_(ss, products, sales);
      }
      if (sales.length > 0) {
        writeDailySummarySheet_(ss, sales);
      }
      return jsonOutput({ ok: true, spreadsheetName: ss.getName(), saleId: saleId });
    }

    if (action === 'syncProducts') {
      const products = Array.isArray(body.products) ? body.products : [];
      const sales = Array.isArray(body.sales) ? body.sales : [];
      writeProductsAndGroupSheets_(ss, products, sales);
      return jsonOutput({
        ok: true,
        spreadsheetName: ss.getName(),
        syncedProducts: products.length,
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

function jsonOutput(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

function getOrCreateSheet_(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  if (sheet.getLastRow() === 0 && headers && headers.length > 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    styleHeaderRow_(sheet, headers.length);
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

function writeProductsAndGroupSheets_(ss, products, sales) {
  const soldQtyMap = {};
  const revenueMap = {};

  (sales || []).forEach(function (sale) {
    if (sale.status !== 'completed') return;
    (sale.items || []).forEach(function (item) {
      const key = item.productId || item.jan || item.name;
      soldQtyMap[key] = (soldQtyMap[key] || 0) + Number(item.quantity || 0);
      revenueMap[key] = (revenueMap[key] || 0) + Number(item.subtotal || 0);
    });
  });

  // 1) 商品マスタ・在庫（種類・フレーバー別詳細）
  const pHeaders = [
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
  const pSheet = getOrCreateSheet_(ss, SHEET_PRODUCTS, pHeaders);
  pSheet.clearContents();
  pSheet.getRange(1, 1, 1, pHeaders.length).setValues([pHeaders]);
  styleHeaderRow_(pSheet, pHeaders.length);

  const sortedProducts = products.slice().sort(function (a, b) {
    const ka = (a.company || '') + '|' + (a.group || '') + '|' + (a.variant || a.name || '');
    const kb = (b.company || '') + '|' + (b.group || '') + '|' + (b.variant || b.name || '');
    return ka.localeCompare(kb, 'ja');
  });

  const pRows = sortedProducts.map(function (p) {
    const sold = soldQtyMap[p.id] || 0;
    const rev = revenueMap[p.id] || 0;
    return [
      p.company || '',
      p.group || '',
      p.name || '',
      p.variant || '',
      p.productCode ? String(p.productCode) : '',
      p.jan ? String(p.jan) : '',
      Number(p.price || 0),
      Number(p.initialStock || 0),
      sold,
      Number(p.stock || 0),
      rev,
      p.countryName || '',
      p.region || '',
      p.story || '',
      Array.isArray(p.badges) ? p.badges.join('|') : '',
      p.id || '',
    ];
  });

  if (pRows.length > 0) {
    // Keep productCode & JAN as plain text so leading zeros / 13 digits never break
    pSheet.getRange(2, 5, pRows.length, 2).setNumberFormat('@');
    pSheet.getRange(2, 1, pRows.length, pHeaders.length).setValues(pRows);
    pSheet.getRange(2, 7, pRows.length, 1).setNumberFormat('¥#,##0');
    pSheet.getRange(2, 11, pRows.length, 1).setNumberFormat('¥#,##0');
  }

  // 2) グループ別集計（板チョコ全体・フィリング全体・ミニチョコセット全体 等）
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
  sortedProducts.forEach(function (p) {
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
    g.sold += soldQtyMap[p.id] || 0;
    g.remaining += Number(p.stock || 0);
    g.revenue += revenueMap[p.id] || 0;
  });

  const gRows = [];
  let sumVariants = 0;
  let sumInit = 0;
  let sumSold = 0;
  let sumRem = 0;
  let sumRev = 0;

  Object.keys(groupMap).forEach(function (key) {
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
}

const SALES_HEADERS = [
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

function saleToRows_(sale) {
  const statusLabel = sale.status === 'completed' ? '売上完了' : '取消済';
  const dt = formatDateTime_(sale.timestamp);
  const bDate = sale.businessDate || dt.slice(0, 10).replace(/\//g, '-');
  return (sale.items || []).map(function (item, idx) {
    return [
      sale.receiptNo || '',
      bDate,
      dt,
      statusLabel,
      item.company || '',
      item.group || '',
      item.name || '',
      item.variant || '',
      item.productCode ? String(item.productCode) : '',
      item.jan ? String(item.jan) : '',
      Number(item.price || 0),
      Number(item.quantity || 0),
      Number(item.subtotal || 0),
      idx === 0 ? Number(sale.totalAmount || 0) : '',
      idx === 0 ? Number(sale.receivedAmount || 0) : '',
      idx === 0 ? Number(sale.changeAmount || 0) : '',
      sale.id || '',
    ];
  });
}

function writeSalesSheetFull_(ss, sales) {
  const sheet = getOrCreateSheet_(ss, SHEET_SALES, SALES_HEADERS);
  sheet.clearContents();
  sheet.getRange(1, 1, 1, SALES_HEADERS.length).setValues([SALES_HEADERS]);
  styleHeaderRow_(sheet, SALES_HEADERS.length);

  const ordered = sales.slice().sort(function (a, b) {
    return Number(a.timestamp || 0) - Number(b.timestamp || 0);
  });

  const rows = [];
  ordered.forEach(function (sale) {
    saleToRows_(sale).forEach(function (r) {
      rows.push(r);
    });
  });

  if (rows.length > 0) {
    sheet.getRange(2, 9, rows.length, 2).setNumberFormat('@');
    sheet.getRange(2, 1, rows.length, SALES_HEADERS.length).setValues(rows);
    sheet.getRange(2, 11, rows.length, 1).setNumberFormat('¥#,##0');
    sheet.getRange(2, 13, rows.length, 4).setNumberFormat('¥#,##0');
  }
}

function appendSaleIfMissing_(ss, sale) {
  const sheet = getOrCreateSheet_(ss, SHEET_SALES, SALES_HEADERS);
  const lastRow = sheet.getLastRow();
  if (lastRow >= 2 && sale.id) {
    const idCol = sheet.getRange(2, SALES_HEADERS.length, lastRow - 1, 1).getValues();
    for (let i = 0; i < idCol.length; i++) {
      if (String(idCol[i][0]) === String(sale.id)) {
        return; // Already recorded
      }
    }
  }
  const rows = saleToRows_(sale);
  if (rows.length === 0) return;
  const startRow = sheet.getLastRow() + 1;
  sheet.getRange(startRow, 9, rows.length, 2).setNumberFormat('@');
  sheet.getRange(startRow, 1, rows.length, SALES_HEADERS.length).setValues(rows);
  sheet.getRange(startRow, 11, rows.length, 1).setNumberFormat('¥#,##0');
  sheet.getRange(startRow, 13, rows.length, 4).setNumberFormat('¥#,##0');
}

function markSaleCancelled_(ss, saleId) {
  const sheet = ss.getSheetByName(SHEET_SALES);
  if (!sheet || sheet.getLastRow() < 2) return;
  const lastRow = sheet.getLastRow();
  const idValues = sheet.getRange(2, SALES_HEADERS.length, lastRow - 1, 1).getValues();
  for (let i = 0; i < idValues.length; i++) {
    if (String(idValues[i][0]) === String(saleId)) {
      sheet.getRange(i + 2, 4).setValue('取消済');
    }
  }
}

function writeDailySummarySheet_(ss, sales) {
  const headers = ['開催日', '完了会計件数', '販売点数', '売上合計', '会社別内訳'];
  const sheet = getOrCreateSheet_(ss, SHEET_DAILY, headers);
  sheet.clearContents();
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  styleHeaderRow_(sheet, headers.length);

  const byDate = {};
  (sales || []).forEach(function (sale) {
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
  const rows = [];
  let sumCount = 0;
  let sumItems = 0;
  let sumRev = 0;

  dates.forEach(function (d) {
    const rec = byDate[d];
    sumCount += rec.count;
    sumItems += rec.items;
    sumRev += rec.revenue;
    const breakdown = Object.keys(rec.byCompany)
      .map(function (c) {
        return c + ': ¥' + Number(rec.byCompany[c]).toLocaleString();
      })
      .join(' ／ ');
    rows.push([d, rec.count, rec.items, rec.revenue, breakdown]);
  });

  if (rows.length > 0) {
    rows.push(['全日程合計', sumCount, sumItems, sumRev, '']);
    sheet.getRange(2, 1, rows.length, headers.length).setValues(rows);
    sheet.getRange(2, 4, rows.length, 1).setNumberFormat('¥#,##0');
    sheet
      .getRange(rows.length + 1, 1, 1, headers.length)
      .setFontWeight('bold')
      .setBackground('#ECFDF5');
  }
}

const CASH_HEADERS = [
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

function ensureCashSheet_(ss) {
  return getOrCreateSheet_(ss, SHEET_CASH, CASH_HEADERS);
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
  const values = sheet.getDataRange().getValues();
  const rows = values.slice(1);
  const products = [];

  rows.forEach(function (r, idx) {
    const company = String(r[0] || '').trim() || 'その他';
    const group = String(r[1] || '').trim() || 'その他';
    const name = String(r[2] || '').trim();
    const variant = String(r[3] || '').trim();
    const productCode = String(r[4] || '').trim();
    const jan = String(r[5] || '').replace(/\D/g, '');
    const price = Math.max(0, Math.round(Number(r[6]) || 0));
    const initialStock = Math.max(0, Math.round(Number(r[7]) || 0));
    const stock = r[9] !== '' && r[9] !== null ? Math.max(0, Math.round(Number(r[9]) || 0)) : initialStock;
    const countryName = String(r[11] || '').trim() || '世界の生産地';
    const region = String(r[12] || '').trim();
    const story = String(r[13] || '').trim();
    const badgesRaw = String(r[14] || '').trim();
    const existingId = String(r[15] || '').trim();

    if (!name || price <= 0) return;

    products.push({
      id: existingId || 'sheet-' + (jan || productCode || idx + 1),
      company: company,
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
      badges: badgesRaw ? badgesRaw.split('|').filter(Boolean) : ['fairtrade'],
    });
  });

  return products;
}

function readSalesFromSheet_(ss) {
  const sheet = ss.getSheetByName(SHEET_SALES);
  if (!sheet || sheet.getLastRow() < 2) return [];
  const rows = sheet.getDataRange().getValues().slice(1);
  const byId = {};

  rows.forEach(function (r, idx) {
    const receiptNo = String(r[0] || '').trim();
    const businessDate = String(r[1] || '').trim();
    const dtVal = r[2];
    const statusRaw = String(r[3] || '').trim();
    const company = String(r[4] || '').trim() || 'その他';
    const group = String(r[5] || '').trim() || 'その他';
    const name = String(r[6] || '').trim();
    const variant = String(r[7] || '').trim();
    const productCode = String(r[8] || '').trim();
    const jan = String(r[9] || '').replace(/\D/g, '');
    const price = Number(r[10]) || 0;
    const quantity = Number(r[11]) || 0;
    const subtotal = Number(r[12]) || price * quantity;
    const totalAmount = r[13] !== '' ? Number(r[13]) || 0 : 0;
    const receivedAmount = r[14] !== '' ? Number(r[14]) || 0 : 0;
    const changeAmount = r[15] !== '' ? Number(r[15]) || 0 : 0;
    const saleId = String(r[16] || receiptNo || 'row-' + idx).trim();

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
        businessDate: businessDate,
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
