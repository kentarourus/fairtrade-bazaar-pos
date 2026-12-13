import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';

const HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
const HEADER_FONT = { name: 'Yu Gothic', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
const ACCENT_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFECFDF5' } };
const SUBTLE_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
const BASE_FONT = { name: 'Yu Gothic', size: 10, color: { argb: 'FF0F172A' } };
const THIN_BORDER = {
  top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
};

function styleHeader(sheet, colCount) {
  const row = sheet.getRow(1);
  row.height = 28;
  for (let c = 1; c <= colCount; c++) {
    const cell = row.getCell(c);
    cell.fill = HEADER_FILL;
    cell.font = HEADER_FONT;
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = THIN_BORDER;
  }
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
}

async function generateTemplate() {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'フェアトレードバザー POS';
  wb.created = new Date();

  // ============================================================
  // 1. はじめに（導入ガイド）
  // ============================================================
  const guide = wb.addWorksheet('はじめに（導入ガイド）', {
    properties: { tabColor: { argb: 'FF047857' } },
  });
  guide.columns = [
    { width: 8 },
    { width: 26 },
    { width: 74 },
  ];
  guide.mergeCells('A1:C1');
  guide.getCell('A1').value = 'フェアトレードバザー POS 連携用 Googleスプレッドシート雛形';
  guide.getCell('A1').fill = HEADER_FILL;
  guide.getCell('A1').font = { name: 'Yu Gothic', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  guide.getCell('A1').alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  guide.getRow(1).height = 36;

  const steps = [
    ['手順', 'やること', '詳細'],
    ['1', 'Googleスプレッドシートに変換', 'この .xlsx ファイルを Googleドライブにアップロードし、「Googleスプレッドシートで開く」→「ファイル → Googleスプレッドシートとして保存」を実行します。'],
    ['2', '商品マスタ・在庫を入力', '「商品マスタ・在庫」タブに当日の商品・JANコード・単価・初期在庫・残り在庫を入力します（JANコード列は文字列書式済みなので指数表記になりません）。'],
    ['3', 'Apps Scriptを貼り付け', '上部メニュー「拡張機能 → Apps Script」を開き、POSアプリの「GASコピー」ボタンでコピーした Code.gs を貼り付けて保存します。'],
    ['4', 'POS_WRITE_KEY を登録', 'Apps Script の「プロジェクトの設定 → スクリプト プロパティ」に POS_WRITE_KEY を追加し、推測されにくい長いパスワードを保存します。'],
    ['5', 'ウェブアプリとしてデプロイ', '右上「デプロイ → 新しいデプロイ」→ 種類: ウェブアプリ / アクセスできるユーザー: 全員 でデプロイし、発行された .../exec URL をコピーします。'],
    ['6', 'POSで4桁コードを設定して開始', 'POSアプリの「新規バザーを作成」画面で4桁コード・パスワード・上記URL・POS_WRITE_KEY を入力して開始すると、自動で双方向リアルタイム同期＆閲覧認証が有効になります。'],
  ];

  steps.forEach((s, idx) => {
    const r = guide.getRow(idx + 3);
    r.height = idx === 0 ? 24 : 34;
    s.forEach((val, ci) => {
      const cell = r.getCell(ci + 1);
      cell.value = val;
      cell.border = THIN_BORDER;
      if (idx === 0) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF047857' } };
        cell.font = HEADER_FONT;
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
      } else {
        cell.font = ci <= 1 ? { ...BASE_FONT, bold: true } : BASE_FONT;
        cell.fill = idx % 2 === 0 ? SUBTLE_FILL : { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
        cell.alignment = { vertical: 'middle', horizontal: ci === 0 ? 'center' : 'left', wrapText: true };
      }
    });
  });

  guide.getCell('A12').value = '安全ルール';
  guide.getCell('A12').font = { ...BASE_FONT, bold: true, color: { argb: 'FF047857' } };
  guide.mergeCells('B12:C12');
  guide.getCell('B12').value =
    '・1行目の見出し名から列位置を自動認識するため、右側にメモ列を追加したり列を入れ替えても同期は壊れません。\n・数式が入っているセルはPOSから上書きされません。商品行の削除・単価変更・在庫補充を直接シートで行っても15秒以内にPOSへ反映されます。';
  guide.getCell('B12').font = BASE_FONT;
  guide.getCell('B12').alignment = { vertical: 'middle', wrapText: true };
  guide.getRow(12).height = 44;

  // ============================================================
  // 2. 商品マスタ・在庫 (Matches Code.gs PRODUCT_DEFAULT_HEADERS)
  // ============================================================
  const pSheet = wb.addWorksheet('商品マスタ・在庫', {
    properties: { tabColor: { argb: 'FF0F172A' } },
  });
  const pHeaders = [
    '会社',
    '商品グループ',
    '商品名',
    '種類(フレーバー・柄)',
    '商品番号',
    'JANコード',
    '単価',
    '仕入原価',
    '初期在庫',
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
  pSheet.addRow(pHeaders);
  styleHeader(pSheet, pHeaders.length);

  const pWidths = [16, 20, 28, 22, 12, 17, 10, 10, 10, 10, 10, 12, 14, 14, 38, 22, 14, 18];
  pWidths.forEach((w, i) => {
    pSheet.getColumn(i + 1).width = w;
  });

  const sampleProducts = [
    [
      'People Tree',
      'チョコ・板チョコ',
      '板チョコ（抹茶ホワイト・ライスキノアパフ）',
      '抹茶ホワイト・ライスキノアパフ',
      '',
      '4524295004032',
      534,
      360,
      20,
      20,
      'ボリビア・スイス',
      '南米・欧州',
      '九州産抹茶を練りこんだホワイトチョコに、香ばしいサクサクパフのアクセント。',
      'fairtrade|organic',
      'pt-bar-matcha',
    ],
    [
      'People Tree',
      'チョコ・板チョコ',
      '板チョコ（オーガニック オレンジ）',
      'オーガニック オレンジ',
      '',
      '4524295002205',
      534,
      360,
      20,
      20,
      'ペルー・スイス',
      '南米・欧州',
      '甘酸っぱいオレンジの香りと、黒糖ミルクチョコのまろやかさがマッチ。',
      'fairtrade|organic',
      'pt-bar-orange',
    ],
    [
      'People Tree',
      'チョコ・板チョコ',
      '板チョコ（ミルク）',
      'ミルク',
      '',
      '',
      534,
      360,
      25,
      25,
      'ボリビア・ペルー',
      '南米',
      '一番人気の黒糖ミルクチョコレート。やさしい甘さが広がります。',
      'fairtrade|organic',
      'pt-bar-milk',
    ],
    [
      'People Tree',
      'チョコ・フィリング',
      'フィリング（プラリネ）',
      'プラリネ',
      '',
      '',
      961,
      650,
      12,
      12,
      'ペルー・ボリビア',
      '南米',
      'ヘーゼルナッツの濃厚なプラリネクリームを包み込んだ贅沢な1枚。',
      'fairtrade|organic',
      'pt-fill-praline',
    ],
    [
      'People Tree',
      'チョコ・ミニチョコセット',
      'ミニチョコセット（アソート）',
      'アソート',
      '',
      '',
      650,
      440,
      15,
      15,
      'ペルー・ボリビア',
      '南米',
      'いろいろな味を少しずつ楽しめる人気のプチギフトセット。',
      'fairtrade|organic',
      'pt-mini-assort',
    ],
    [
      'シャプラニール',
      'フェルト雑貨',
      'ネパール・フェルトキーホルダー（イエティ白）',
      'イエティ 白',
      '39141',
      '',
      660,
      420,
      10,
      10,
      'ネパール',
      '南アジア',
      'ネパールの女性生産者さんが一つひとつ手で丸めて仕上げた温かいフェルト雑貨。',
      'fairtrade|handmade|women_empowerment',
      'sn-felt-39141',
    ],
    [
      'シャプラニール',
      'ジュートバッグ',
      'バングラデシュ・ジュートトート',
      'ナチュラル',
      '8303',
      '',
      1100,
      720,
      8,
      8,
      'バングラデシュ',
      '南アジア',
      '環境にやさしい天然ジュート素材を丁寧に編み上げた丈夫なバッグです。',
      'fairtrade|eco_friendly|women_empowerment',
      'sn-jute-8303',
    ],
  ];

  sampleProducts.forEach((p, idx) => {
    const rNum = idx + 2;
    const row = pSheet.addRow([
      p[0], // A: 会社
      p[1], // B: 商品グループ
      p[2], // C: 商品名
      p[3], // D: 種類
      p[4], // E: 商品番号
      p[5], // F: JANコード
      p[6], // G: 単価
      p[7], // H: 仕入原価
      p[8], // I: 初期在庫
      { formula: `SUMIFS('売上履歴'!$N$2:$N$2000,'売上履歴'!$F$2:$F$2000,"売上完了",'売上履歴'!$I$2:$I$2000,C${rNum})`, result: 0 }, // J: 販売数
      p[9], // K: 残り在庫 (plain number so POS stock updates & manual adjustments work cleanly)
      { formula: `SUMIFS('売上履歴'!$O$2:$O$2000,'売上履歴'!$F$2:$F$2000,"売上完了",'売上履歴'!$I$2:$I$2000,C${rNum})`, result: 0 }, // L: 売上金額
      p[10], // M: 生産国
      p[11], // N: 地域
      p[12], // O: ストーリー
      p[13], // P: 認証ラベル
      '', // Q: 最終更新
      p[14], // R: 商品ID
    ]);
    row.height = 24;
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.font = BASE_FONT;
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: 'middle' };
      if (colNumber === 5 || colNumber === 6) cell.numFmt = '@';
      if (colNumber === 7 || colNumber === 8 || colNumber === 12) cell.numFmt = '¥#,##0';
    });
  });

  // Pre-format 80 empty entry rows so JAN / 商品番号 stay text (@) and prices display ¥
  for (let r = sampleProducts.length + 2; r <= 85; r++) {
    pSheet.getCell(r, 5).numFmt = '@';
    pSheet.getCell(r, 6).numFmt = '@';
    pSheet.getCell(r, 7).numFmt = '¥#,##0';
    pSheet.getCell(r, 8).numFmt = '¥#,##0';
    pSheet.getCell(r, 12).numFmt = '¥#,##0';
  }

  // ============================================================
  // 3. グループ別集計 (Matches Code.gs SHEET_GROUP_SUMMARY)
  // ============================================================
  const gSheet = wb.addWorksheet('グループ別集計', {
    properties: { tabColor: { argb: 'FF0369A1' } },
  });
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
  gSheet.addRow(gHeaders);
  styleHeader(gSheet, gHeaders.length);
  [18, 24, 12, 12, 12, 12, 14, 12].forEach((w, i) => {
    gSheet.getColumn(i + 1).width = w;
  });

  const sampleGroups = [
    ['People Tree', 'チョコ・板チョコ'],
    ['People Tree', 'チョコ・フィリング'],
    ['People Tree', 'チョコ・ミニチョコセット'],
    ['シャプラニール', 'フェルト雑貨'],
    ['シャプラニール', 'ジュートバッグ'],
  ];

  sampleGroups.forEach(([comp, grp], idx) => {
    const rNum = idx + 2;
    const row = gSheet.addRow([
      comp,
      grp,
      { formula: `COUNTIFS('商品マスタ・在庫'!$A$2:$A$500,A${rNum},'商品マスタ・在庫'!$B$2:$B$500,B${rNum})`, result: 0 },
      { formula: `SUMIFS('商品マスタ・在庫'!$I$2:$I$500,'商品マスタ・在庫'!$A$2:$A$500,A${rNum},'商品マスタ・在庫'!$B$2:$B$500,B${rNum})`, result: 0 },
      { formula: `SUMIFS('商品マスタ・在庫'!$J$2:$J$500,'商品マスタ・在庫'!$A$2:$A$500,A${rNum},'商品マスタ・在庫'!$B$2:$B$500,B${rNum})`, result: 0 },
      { formula: `SUMIFS('商品マスタ・在庫'!$K$2:$K$500,'商品マスタ・在庫'!$A$2:$A$500,A${rNum},'商品マスタ・在庫'!$B$2:$B$500,B${rNum})`, result: 0 },
      { formula: `SUMIFS('商品マスタ・在庫'!$L$2:$L$500,'商品マスタ・在庫'!$A$2:$A$500,A${rNum},'商品マスタ・在庫'!$B$2:$B$500,B${rNum})`, result: 0 },
      { formula: `IF(D${rNum}>0,ROUND(E${rNum}/D${rNum}*100,0),0)`, result: 0 },
    ]);
    row.eachCell((cell, col) => {
      cell.font = BASE_FONT;
      cell.border = THIN_BORDER;
      if (col === 7) cell.numFmt = '¥#,##0';
    });
  });

  const gTotalRowNum = sampleGroups.length + 2;
  const gTotalRow = gSheet.addRow([
    '総合計',
    '',
    { formula: `SUM(C2:C${gTotalRowNum - 1})`, result: 0 },
    { formula: `SUM(D2:D${gTotalRowNum - 1})`, result: 0 },
    { formula: `SUM(E2:E${gTotalRowNum - 1})`, result: 0 },
    { formula: `SUM(F2:F${gTotalRowNum - 1})`, result: 0 },
    { formula: `SUM(G2:G${gTotalRowNum - 1})`, result: 0 },
    { formula: `IF(D${gTotalRowNum}>0,ROUND(E${gTotalRowNum}/D${gTotalRowNum}*100,0),0)`, result: 0 },
  ]);
  gTotalRow.eachCell((cell, col) => {
    cell.fill = ACCENT_FILL;
    cell.font = { ...BASE_FONT, bold: true };
    cell.border = THIN_BORDER;
    if (col === 7) cell.numFmt = '¥#,##0';
  });

  // ============================================================
  // 4. 売上履歴 (Matches Code.gs SALES_DEFAULT_HEADERS)
  // ============================================================
  const sSheet = wb.addWorksheet('売上履歴', {
    properties: { tabColor: { argb: 'FF059669' } },
  });
  const sHeaders = [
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
  sSheet.addRow(sHeaders);
  styleHeader(sSheet, sHeaders.length);
  [12, 10, 12, 12, 20, 12, 16, 20, 28, 20, 12, 17, 10, 8, 12, 12, 12, 12, 24].forEach((w, i) => {
    sSheet.getColumn(i + 1).width = w;
  });
  for (let r = 2; r <= 200; r++) {
    sSheet.getCell(r, 11).numFmt = '@';
    sSheet.getCell(r, 12).numFmt = '@';
    [13, 15, 16, 17, 18].forEach((c) => {
      sSheet.getCell(r, c).numFmt = '¥#,##0';
    });
  }

  // ============================================================
  // 5. 日別売上サマリー (Matches Code.gs SHEET_DAILY)
  // ============================================================
  const dSheet = wb.addWorksheet('日別売上サマリー', {
    properties: { tabColor: { argb: 'FFD97706' } },
  });
  const dHeaders = ['開催日', '完了会計件数', '販売点数', '売上合計', '会社別内訳'];
  dSheet.addRow(dHeaders);
  styleHeader(dSheet, dHeaders.length);
  [16, 14, 12, 16, 48].forEach((w, i) => {
    dSheet.getColumn(i + 1).width = w;
  });

  // ============================================================
  // 6. 現金点検（金種表） (Matches Code.gs CASH_DEFAULT_HEADERS)
  // ============================================================
  const cSheet = wb.addWorksheet('現金点検（金種表）', {
    properties: { tabColor: { argb: 'FF475569' } },
  });
  const cHeaders = [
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
  cSheet.addRow(cHeaders);
  styleHeader(cSheet, cHeaders.length);
  [20, 12, 10, 12, 8, 8, 8, 8, 9, 9, 10, 10, 11, 15, 13, 14, 14, 13, 28].forEach((w, i) => {
    cSheet.getColumn(i + 1).width = w;
  });

  // Add a sample formula-ready manual inspection row (row 2) for human reference
  const sampleCashRow = cSheet.addRow([
    '（記入例・削除可）',
    '2026-12-18',
    'R1',
    '担当A',
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    { formula: 'E2*1+F2*5+G2*10+H2*50+I2*100+J2*500+K2*1000+L2*5000+M2*10000', result: 0 },
    20000,
    { formula: 'N2-O2', result: -20000 },
    { formula: `SUMIFS('売上履歴'!$O$2:$O$2000,'売上履歴'!$D$2:$D$2000,B2,'売上履歴'!$F$2:$F$2000,"売上完了")`, result: 0 },
    { formula: 'P2-Q2', result: -20000 },
    'POSアプリから送信すると自動で下に行が追加されます',
  ]);
  sampleCashRow.eachCell((cell, col) => {
    cell.font = { ...BASE_FONT, color: { argb: 'FF64748B' } };
    cell.border = THIN_BORDER;
    if (col >= 14 && col <= 18) cell.numFmt = '¥#,##0';
  });

  const outPublic = path.resolve('public/templates/fairtrade-bazaar-pos-template.xlsx');
  const outRepo = path.resolve('templates/fairtrade-bazaar-pos-template.xlsx');
  fs.mkdirSync(path.dirname(outPublic), { recursive: true });
  fs.mkdirSync(path.dirname(outRepo), { recursive: true });

  await wb.xlsx.writeFile(outPublic);
  fs.copyFileSync(outPublic, outRepo);
  console.log('Generated spreadsheet template:', outPublic);
  console.log('Copied spreadsheet template:', outRepo);
}

generateTemplate().catch((err) => {
  console.error(err);
  process.exit(1);
});
