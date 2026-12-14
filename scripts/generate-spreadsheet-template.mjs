import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';

const HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
const HEADER_FONT = { name: 'Yu Gothic', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
const EMERALD_HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF047857' } };
const INDIGO_HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF3730A3' } };
const ROSE_HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFBE123C' } };
const SHIFT_DATE_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } }; // 2025年実績の暖色ヘッダ
const SHIFT_SUB_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9EAD3' } };  // 2025年実績の若草色サブヘッダ
const ACCENT_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFECFDF5' } };
const SUBTLE_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
const SOFT_YELLOW_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEFCE8' } };
const SOFT_BLUE_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF6FF' } };
const WHITE_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
const BASE_FONT = { name: 'Yu Gothic', size: 10, color: { argb: 'FF0F172A' } };
const MUTED_FONT = { name: 'Yu Gothic', size: 9, color: { argb: 'FF475569' } };
const THIN_BORDER = {
  top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
};
const MEDIUM_BORDER = {
  top: { style: 'medium', color: { argb: 'FF64748B' } },
  left: { style: 'medium', color: { argb: 'FF64748B' } },
  bottom: { style: 'medium', color: { argb: 'FF64748B' } },
  right: { style: 'medium', color: { argb: 'FF64748B' } },
};

function styleHeader(sheet, colCount, rowIndex = 1, fill = HEADER_FILL) {
  const row = sheet.getRow(rowIndex);
  row.height = 28;
  for (let c = 1; c <= colCount; c++) {
    const cell = row.getCell(c);
    cell.fill = fill;
    cell.font = HEADER_FONT;
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = THIN_BORDER;
  }
  sheet.views = [{ state: 'frozen', ySplit: rowIndex }];
}

function styleRangeBox(sheet, startRow, endRow, startCol, endCol, opts = {}) {
  for (let r = startRow; r <= endRow; r++) {
    for (let c = startCol; c <= endCol; c++) {
      const cell = sheet.getCell(r, c);
      cell.border = THIN_BORDER;
      if (opts.fill) cell.fill = opts.fill;
      if (opts.font) cell.font = opts.font;
      if (opts.alignment) cell.alignment = opts.alignment;
      if (opts.numFmt) cell.numFmt = opts.numFmt;
    }
  }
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
    { width: 14 },
    { width: 28 },
    { width: 76 },
  ];
  guide.mergeCells('A1:C1');
  guide.getCell('A1').value = 'フェアトレードバザー 運営・POS連携用 スプレッドシート雛形（9シート統合版）';
  guide.getCell('A1').fill = HEADER_FILL;
  guide.getCell('A1').font = { name: 'Yu Gothic', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  guide.getCell('A1').alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  guide.getRow(1).height = 38;

  const setupSteps = [
    ['担当 / 段階', 'やること', '手順・ポイント'],
    [
      '初回準備①',
      'Googleスプレッドシートへ変換',
      'この .xlsx ファイルを Googleドライブにアップロードし、「Googleスプレッドシートで開く」→「ファイル → Googleスプレッドシートとして保存」を実行します。',
    ],
    [
      '初回準備②',
      'シフト表・商品マスタを入力',
      '「シフト表」タブにボランティアの4桁番号と氏名を入力し、「商品マスタ・在庫」タブに当日の商品・JAN・商品番号・単価・初期在庫・残り在庫を入力します（氏名欄の名前はPOSアプリの担当者リストへ自動連携されます）。',
    ],
    [
      '初回準備③',
      'Apps Script を貼り付け',
      '上部メニュー「拡張機能 → Apps Script」を開き、POSアプリの「GASコピー」ボタンでコピーした Code.gs を貼り付けて保存します。',
    ],
    [
      '初回準備④',
      'POS_WRITE_KEY を登録',
      'Apps Script の「プロジェクトの設定 → スクリプト プロパティ」に POS_WRITE_KEY を追加し、推測されにくい長いパスワードを保存します。',
    ],
    [
      '初回準備⑤',
      'ウェブアプリとしてデプロイ',
      '右上「デプロイ → 新しいデプロイ」→ 種類: ウェブアプリ / アクセスできるユーザー: 全員 でデプロイし、発行された .../exec URL をコピーします。',
    ],
    [
      '当日開始',
      'POSで4桁コードを設定して開始',
      'POSアプリの「新規バザーを作成」画面で4桁コード・パスワード・上記URL・POS_WRITE_KEY を入力して開始すると、リアルタイム双方向同期とシフト担当者自動取得が有効になります。',
    ],
    [
      '緊急時・予備',
      'PC手入力レジの活用＆履歴取込',
      '端末バッテリー切れ等でタブレットが使えない時は「手入力レジ（予備・PC用）」タブでレジ計算（自動価格参照・お釣り計算）が可能です。復旧後、上部メニュー「🛒 フェアトレードPOS → 予備の手入力レジ（未取込分）を売上履歴へ反映」を押すと統合されます。Q列に未登録番号の警告が出た行は、番号を直して再度取り込んでください。',
    ],
  ];

  setupSteps.forEach((s, idx) => {
    const r = guide.getRow(idx + 3);
    r.height = idx === 0 ? 24 : 36;
    s.forEach((val, ci) => {
      const cell = r.getCell(ci + 1);
      cell.value = val;
      cell.border = THIN_BORDER;
      if (idx === 0) {
        cell.fill = EMERALD_HEADER_FILL;
        cell.font = HEADER_FONT;
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
      } else {
        cell.font = ci <= 1 ? { ...BASE_FONT, bold: true } : BASE_FONT;
        cell.fill = idx % 2 === 0 ? SUBTLE_FILL : WHITE_FILL;
        cell.alignment = { vertical: 'middle', horizontal: ci === 0 ? 'center' : 'left', wrapText: true };
      }
    });
  });

  // 全9シート役割一覧
  guide.mergeCells('A13:C13');
  guide.getCell('A13').value = '収録シート一覧（入力担当・自動更新の区分）';
  guide.getCell('A13').fill = INDIGO_HEADER_FILL;
  guide.getCell('A13').font = HEADER_FONT;
  guide.getCell('A13').alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  guide.getRow(13).height = 26;

  const sheetDirectory = [
    ['シート名', '操作区分', '役割・使い方のポイント'],
    ['シフト表', '人間が入力', '事前準備＋3日間のシフト枠（4桁番号＋氏名）。右側に時間帯別人数カウンターがあり、記入された氏名はPOS担当者欄へ自動反映されます。'],
    ['全体収支・精算まとめ', '数式自動（＋金種入力）', '予定総額・実売上（POS＋予備手入力未取込分）・達成率・団体別精算・日別比較・1円〜1万円金種突合を1画面で一覧できます。'],
    ['商品マスタ・在庫', '人間編集＋POS双方向同期', '商品別の単価・初期在庫・予定総額・残り在庫・販売数・売上金額を管理。シート上での行追加や単価/在庫修正も15秒以内にPOSへ反映されます。'],
    ['グループ別集計', '数式自動（GAS再整理も可）', '板チョコ・フィリング・ミニチョコセット・シャプラニール雑貨等のグループ別集計と消化率を表示します。'],
    ['売上履歴', 'POSが自動追記', '会計完了・取消済の明細ログをリアルタイム追記します。数式で集計元になっているため手動で削除しないでください。'],
    ['日別売上サマリー', 'GASが自動再計算', '開催日ごとの完了件数・販売点数・売上合計・会社別内訳を自動出力します。'],
    ['現金点検（金種表）', 'POS締めが自動追記', 'レジ締め画面から送信された金種別カウントと過不足額の履歴ログを蓄積します。'],
    ['手入力レジ（予備・PC用）', '緊急時の人間入力', '1行1会計で数量やシャプラニール商品番号を入れるだけで単価を自動参照し、合計とお釣りを自動計算します。'],
  ];

  sheetDirectory.forEach((rowVals, idx) => {
    const r = guide.getRow(idx + 14);
    r.height = idx === 0 ? 22 : 30;
    rowVals.forEach((val, ci) => {
      const cell = r.getCell(ci + 1);
      cell.value = val;
      cell.border = THIN_BORDER;
      if (idx === 0) {
        cell.fill = HEADER_FILL;
        cell.font = HEADER_FONT;
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
      } else {
        cell.fill = idx % 2 === 0 ? SUBTLE_FILL : WHITE_FILL;
        cell.font = ci === 0 ? { ...BASE_FONT, bold: true } : BASE_FONT;
        cell.alignment = { vertical: 'middle', horizontal: ci === 1 ? 'center' : 'left', wrapText: true };
      }
    });
  });

  // ============================================================
  // 2. シフト表 (2025年実績レイアウト + 人数自動カウント + POS担当者連携)
  // ============================================================
  const shiftSheet = wb.addWorksheet('シフト表', {
    properties: { tabColor: { argb: 'FFD97706' } },
  });
  shiftSheet.columns = [
    { width: 15 }, // A: 準備時間帯
    { width: 11 }, // B: 4桁番号
    { width: 16 }, // C: 氏名(準備)
    { width: 3 },  // D: 余白スペーサー
    { width: 18 }, // E: 販売日時間帯
    { width: 11 }, // F: Day1 4桁番号
    { width: 16 }, // G: Day1 氏名
    { width: 11 }, // H: Day2 4桁番号
    { width: 16 }, // I: Day2 氏名
    { width: 11 }, // J: Day3 4桁番号
    { width: 16 }, // K: Day3 氏名
    { width: 3 },  // L: 余白スペーサー
    { width: 22 }, // M: カウンター見出し
    { width: 12 }, // N: 事前準備数
    { width: 12 }, // O: 1日目数
    { width: 12 }, // P: 2日目数
    { width: 12 }, // Q: 3日目数
  ];
  shiftSheet.views = [{ state: 'frozen', ySplit: 2 }];

  // Row 1: 開催日タイトル（編集可）
  shiftSheet.getRow(1).height = 28;
  shiftSheet.mergeCells('A1:C1');
  shiftSheet.getCell('A1').value = '12月15日（月）※事前準備';
  shiftSheet.mergeCells('F1:G1');
  shiftSheet.getCell('F1').value = '12月18日（木）※1日目';
  shiftSheet.mergeCells('H1:I1');
  shiftSheet.getCell('H1').value = '12月19日（金）※2日目';
  shiftSheet.mergeCells('J1:K1');
  shiftSheet.getCell('J1').value = '12月22日（月）※3日目';

  [
    ['A1', 'C1'],
    ['F1', 'G1'],
    ['H1', 'I1'],
    ['J1', 'K1'],
  ].forEach(([start]) => {
    const cell = shiftSheet.getCell(start);
    cell.fill = SHIFT_DATE_FILL;
    cell.font = { ...BASE_FONT, size: 11, bold: true };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });
  for (let c = 1; c <= 11; c++) {
    if (c === 4) continue;
    shiftSheet.getCell(1, c).border = THIN_BORDER;
    if (c === 5) {
      shiftSheet.getCell(1, c).value = '時間帯 / 枠';
      shiftSheet.getCell(1, c).fill = HEADER_FILL;
      shiftSheet.getCell(1, c).font = HEADER_FONT;
      shiftSheet.getCell(1, c).alignment = { vertical: 'middle', horizontal: 'center' };
    }
  }

  // Row 2: サブ見出し（Code.gs が「氏名」見出しを自動認識してPOS担当者へ同期する）
  shiftSheet.getRow(2).height = 24;
  const shiftSubHeaders = [
    [1, '時間'],
    [2, '4桁番号'],
    [3, '氏名'],
    [5, '時間帯'],
    [6, '4桁番号'],
    [7, '氏名'],
    [8, '4桁番号'],
    [9, '氏名'],
    [10, '4桁番号'],
    [11, '氏名'],
  ];
  shiftSubHeaders.forEach(([col, label]) => {
    const cell = shiftSheet.getCell(2, col);
    cell.value = label;
    cell.fill = SHIFT_SUB_FILL;
    cell.font = { ...BASE_FONT, bold: true };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
    cell.border = THIN_BORDER;
  });

  // Rows 3..44: 枠生成と時間帯縦結合
  for (let r = 3; r <= 44; r++) {
    shiftSheet.getRow(r).height = 21;
    // Left prep table (rows 3..27 only, leaving 28..44 blank or spacious)
    if (r <= 27) {
      for (let c = 1; c <= 3; c++) {
        const cell = shiftSheet.getCell(r, c);
        cell.border = THIN_BORDER;
        cell.font = BASE_FONT;
        if (c === 2) {
          cell.numFmt = '@';
          cell.alignment = { vertical: 'middle', horizontal: 'center' };
        } else {
          cell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
        }
      }
    }
    // Main sales days table (E..K rows 3..44)
    for (let c = 5; c <= 11; c++) {
      const cell = shiftSheet.getCell(r, c);
      cell.border = THIN_BORDER;
      cell.font = BASE_FONT;
      if (c === 6 || c === 8 || c === 10) {
        cell.numFmt = '@';
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
      } else if (c >= 7) {
        cell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
      }
    }
  }

  // Merge time-slot blocks matching 2025 structure
  shiftSheet.mergeCells('A3:A27');
  shiftSheet.getCell('A3').value = '15:50〜16:40\n事前準備';
  shiftSheet.getCell('A3').fill = SUBTLE_FILL;
  shiftSheet.getCell('A3').font = { ...BASE_FONT, bold: true };
  shiftSheet.getCell('A3').alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };

  const salesSlots = [
    ['E3:E15', 'E3', '授業後〜12:30\n準備（13枠）', WHITE_FILL],
    ['E16:E25', 'E16', '12:30〜14:30\n販売・前半（10枠）', SOFT_BLUE_FILL],
    ['E26:E35', 'E26', '14:30〜16:30\n販売・後半（10枠）', SOFT_YELLOW_FILL],
    ['E36:E44', 'E36', '16:30〜16:45\n片付け・売上計算', ACCENT_FILL],
  ];
  salesSlots.forEach(([range, topCell, label, fill]) => {
    shiftSheet.mergeCells(range);
    const cell = shiftSheet.getCell(topCell);
    cell.value = label;
    cell.fill = fill;
    cell.font = { ...BASE_FONT, bold: true };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });

  // 右サイド：時間帯別 自動人数カウンター（M1:Q8 — 見出しに「氏名」等を使わないことでPOS連携と干渉させない）
  shiftSheet.mergeCells('M1:Q1');
  shiftSheet.getCell('M1').value = '参加人数カウンター（記入で自動集計）';
  shiftSheet.getCell('M1').fill = HEADER_FILL;
  shiftSheet.getCell('M1').font = HEADER_FONT;
  shiftSheet.getCell('M1').alignment = { vertical: 'middle', horizontal: 'center' };
  for (let c = 13; c <= 17; c++) shiftSheet.getCell(1, c).border = THIN_BORDER;

  const counterHeaders = ['時間帯区分', '事前準備', '販売1日目', '販売2日目', '販売3日目'];
  counterHeaders.forEach((h, i) => {
    const cell = shiftSheet.getCell(2, 13 + i);
    cell.value = h;
    cell.fill = EMERALD_HEADER_FILL;
    cell.font = HEADER_FONT;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
    cell.border = THIN_BORDER;
  });

  const counterRows = [
    ['事前準備 (3〜27行)', { formula: 'COUNTA(C3:C27)', result: 0 }, '-', '-', '-'],
    [
      '準備 (〜12:30)',
      '-',
      { formula: 'COUNTA(G3:G15)', result: 0 },
      { formula: 'COUNTA(I3:I15)', result: 0 },
      { formula: 'COUNTA(K3:K15)', result: 0 },
    ],
    [
      '販売 前半 (12:30〜14:30)',
      '-',
      { formula: 'COUNTA(G16:G25)', result: 0 },
      { formula: 'COUNTA(I16:I25)', result: 0 },
      { formula: 'COUNTA(K16:K25)', result: 0 },
    ],
    [
      '販売 後半 (14:30〜16:30)',
      '-',
      { formula: 'COUNTA(G26:G35)', result: 0 },
      { formula: 'COUNTA(I26:I35)', result: 0 },
      { formula: 'COUNTA(K26:K35)', result: 0 },
    ],
    [
      '片付け・売上計算 (16:30〜)',
      '-',
      { formula: 'COUNTA(G36:G44)', result: 0 },
      { formula: 'COUNTA(I36:I44)', result: 0 },
      { formula: 'COUNTA(K36:K44)', result: 0 },
    ],
    [
      '日別 延べ参加人数',
      { formula: 'N3', result: 0 },
      { formula: 'SUM(O4:O7)', result: 0 },
      { formula: 'SUM(P4:P7)', result: 0 },
      { formula: 'SUM(Q4:Q7)', result: 0 },
    ],
  ];

  counterRows.forEach((vals, idx) => {
    const r = 3 + idx;
    vals.forEach((v, ci) => {
      const cell = shiftSheet.getCell(r, 13 + ci);
      cell.value = v;
      cell.border = THIN_BORDER;
      cell.fill = idx === counterRows.length - 1 ? ACCENT_FILL : idx % 2 === 1 ? SUBTLE_FILL : WHITE_FILL;
      cell.font = idx === counterRows.length - 1 || ci === 0 ? { ...BASE_FONT, bold: true } : BASE_FONT;
      cell.alignment = { vertical: 'middle', horizontal: ci === 0 ? 'left' : 'center' };
    });
  });

  // 右サイド：記入例＆POS連携メモ（C列・G列等の記入欄を汚さないよう別領域に記載）
  shiftSheet.mergeCells('M10:Q10');
  shiftSheet.getCell('M10').value = '記入ルール ＆ POSレジとの連携';
  shiftSheet.getCell('M10').fill = SHIFT_DATE_FILL;
  shiftSheet.getCell('M10').font = { ...BASE_FONT, bold: true };
  shiftSheet.getCell('M10').alignment = { vertical: 'middle', horizontal: 'center' };
  for (let c = 13; c <= 17; c++) shiftSheet.getCell(10, c).border = THIN_BORDER;

  shiftSheet.mergeCells('M11:Q16');
  const noteCell = shiftSheet.getCell('M11');
  noteCell.value =
    '・日付セル（1行目）は今年の開催日に合わせて書き換えてください。\n' +
    '・4桁番号は文字列書式（0始まりもそのまま表示）です。例: 0123 / 山田 花子\n' +
    '・「氏名」列に入力された名前は、スプレッドシート連携時に\n' +
    '　POSレジ画面の【担当者交代リスト】へ自動で追加されます！\n' +
    '・同じ生徒が複数枠に入った場合も重複を自動で1名にまとめます。';
  noteCell.font = MUTED_FONT;
  noteCell.fill = SUBTLE_FILL;
  noteCell.alignment = { vertical: 'top', horizontal: 'left', wrapText: true };
  styleRangeBox(shiftSheet, 11, 16, 13, 17, { fill: SUBTLE_FILL });

  // ============================================================
  // 3. 全体収支・精算まとめ (2025年「商品表」下部精算ブロックを独立・高機能化)
  // ============================================================
  const summary = wb.addWorksheet('全体収支・精算まとめ', {
    properties: { tabColor: { argb: 'FF4338CA' } },
  });
  summary.columns = [
    { width: 29 }, // A: KPI項目 / 日付
    { width: 16 }, // B: 金額・値 / POS点数
    { width: 14 }, // C: 単位 / POS売上
    { width: 25 }, // D: 補足 / 日計(予備含む)
    { width: 3 },  // E: スペーサー
    { width: 29 }, // F: 団体(残り在庫) / 金種ラベル
    { width: 14 }, // G: 団体(POS売上) / 額面・金額
    { width: 14 }, // H: 団体(消化率) / 枚数・入力値
    { width: 22 }, // I: 金額・判定メモ
  ];
  summary.mergeCells('A1:I1');
  summary.getCell('A1').value = 'バザー全体収支 ＆ 最終レジ精算ダッシュボード（POSリアルタイム＋予備手入力統合）';
  summary.getCell('A1').fill = HEADER_FILL;
  summary.getCell('A1').font = { name: 'Yu Gothic', size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
  summary.getCell('A1').alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  summary.getRow(1).height = 34;

  // --- セクションA：バザー全体KPIサマリー（A3:D11） ---
  summary.mergeCells('A3:D3');
  summary.getCell('A3').value = 'A. バザー全体 売上・在庫サマリー';
  summary.getCell('A3').fill = INDIGO_HEADER_FILL;
  summary.getCell('A3').font = HEADER_FONT;
  summary.getCell('A3').alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  summary.getRow(3).height = 24;
  for (let c = 1; c <= 4; c++) summary.getCell(3, c).border = THIN_BORDER;

  const kpiRows = [
    ['予定販売総額（初期在庫×単価）', { formula: "SUM('商品マスタ・在庫'!$J$2:$J$500)", result: 0 }, '円', '納品全数が定価で売れた場合の合計', '¥#,##0'],
    ['① POS実売上合計（売上履歴）', { formula: `SUMIFS('売上履歴'!$O$2:$O$5000,'売上履歴'!$F$2:$F$5000,"売上完了")`, result: 0 }, '円', '手入力取込分を含む完了明細の小計', '¥#,##0'],
    ['② 予備・手入力レジ（未取込分）', { formula: `SUMIFS('手入力レジ（予備・PC用）'!$M$6:$M$105,'手入力レジ（予備・PC用）'!$Q$6:$Q$105,"")`, result: 0 }, '円', 'GAS取込済行は二重計上を自動除外', '¥#,##0'],
    ['実売上 総合計（①＋②）', { formula: 'B5+B6', result: 0 }, '円', 'バザー全体の確定売上金額', '¥#,##0'],
    ['売上達成率（実売上 ÷ 予定総額）', { formula: 'IF(B4>0,B7/B4,0)', result: 0 }, '%', '金額ベースの消化率', '0.0%'],
    ['初期在庫 総点数', { formula: "SUM('商品マスタ・在庫'!$I$2:$I$500)", result: 0 }, '点', '登録全商品の初期在庫合計', '#,##0'],
    ['販売済 総点数（POS売上履歴）', { formula: "SUMIFS('売上履歴'!$N$2:$N$5000,'売上履歴'!$F$2:$F$5000,\"売上完了\")", result: 0 }, '点', '手入力取込分を含む完了明細の数量', '#,##0'],
    ['残り在庫 総点数', { formula: "SUM('商品マスタ・在庫'!$L$2:$L$500)", result: 0 }, '点', '商品マスタ「残り在庫」の合計', '#,##0'],
  ];

  kpiRows.forEach(([label, val, unit, note, fmt], idx) => {
    const rNum = 4 + idx;
    const row = summary.getRow(rNum);
    row.height = 23;
    row.getCell(1).value = label;
    row.getCell(2).value = val;
    row.getCell(3).value = unit;
    row.getCell(4).value = note;

    const isTotal = idx === 3;
    for (let c = 1; c <= 4; c++) {
      const cell = row.getCell(c);
      cell.border = THIN_BORDER;
      cell.fill = isTotal ? ACCENT_FILL : idx % 2 === 1 ? SUBTLE_FILL : WHITE_FILL;
      cell.font = isTotal || c === 1 ? { ...BASE_FONT, bold: true } : c === 4 ? MUTED_FONT : BASE_FONT;
      cell.alignment = {
        vertical: 'middle',
        horizontal: c === 2 ? 'right' : c === 3 ? 'center' : 'left',
      };
    }
    row.getCell(2).numFmt = fmt;
    if (isTotal) {
      row.getCell(2).font = { ...BASE_FONT, size: 12, bold: true, color: { argb: 'FF047857' } };
    }
  });

  // --- セクションC：開催日別（Day1〜Day4）売上比較（A13:D19） ---
  summary.mergeCells('A13:D13');
  summary.getCell('A13').value = 'B. 開催日別 売上比較（日付は自由に変更可）';
  summary.getCell('A13').fill = EMERALD_HEADER_FILL;
  summary.getCell('A13').font = HEADER_FONT;
  summary.getCell('A13').alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  summary.getRow(13).height = 24;
  for (let c = 1; c <= 4; c++) summary.getCell(13, c).border = THIN_BORDER;

  const dailyCompareHeaders = ['開催日 (YYYY-MM-DD)', 'POS販売点数', 'POS売上額', '予備含む日計'];
  summary.getRow(14).height = 22;
  dailyCompareHeaders.forEach((h, i) => {
    const cell = summary.getCell(14, i + 1);
    cell.value = h;
    cell.fill = HEADER_FILL;
    cell.font = HEADER_FONT;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
    cell.border = THIN_BORDER;
  });

  const sampleDates = ['2026-12-18', '2026-12-19', '2026-12-22', '予備日'];
  sampleDates.forEach((dt, idx) => {
    const rNum = 15 + idx;
    const row = summary.getRow(rNum);
    row.height = 22;
    row.getCell(1).value = dt;
    row.getCell(1).numFmt = '@';
    row.getCell(2).value = {
      formula: `SUMIFS('売上履歴'!$N$2:$N$5000,'売上履歴'!$F$2:$F$5000,"売上完了",'売上履歴'!$D$2:$D$5000,A${rNum})`,
      result: 0,
    };
    row.getCell(3).value = {
      formula: `SUMIFS('売上履歴'!$O$2:$O$5000,'売上履歴'!$F$2:$F$5000,"売上完了",'売上履歴'!$D$2:$D$5000,A${rNum})`,
      result: 0,
    };
    row.getCell(4).value = {
      formula: `C${rNum}+SUMIFS('手入力レジ（予備・PC用）'!$M$6:$M$105,'手入力レジ（予備・PC用）'!$B$6:$B$105,A${rNum},'手入力レジ（予備・PC用）'!$Q$6:$Q$105,"")+IF(A${rNum}='手入力レジ（予備・PC用）'!$C$2,SUMIFS('手入力レジ（予備・PC用）'!$M$6:$M$105,'手入力レジ（予備・PC用）'!$B$6:$B$105,"",'手入力レジ（予備・PC用）'!$Q$6:$Q$105,""),0)`,
      result: 0,
    };
    for (let c = 1; c <= 4; c++) {
      const cell = row.getCell(c);
      cell.border = THIN_BORDER;
      cell.fill = c === 1 ? SOFT_YELLOW_FILL : WHITE_FILL;
      cell.font = c === 1 || c === 4 ? { ...BASE_FONT, bold: true } : BASE_FONT;
      cell.alignment = { vertical: 'middle', horizontal: c === 1 ? 'center' : 'right' };
      if (c === 2) cell.numFmt = '#,##0';
      if (c >= 3) cell.numFmt = '¥#,##0';
    }
  });

  const dailyTotalRow = summary.getRow(19);
  dailyTotalRow.height = 23;
  dailyTotalRow.getCell(1).value = '抽出日 合計';
  dailyTotalRow.getCell(2).value = { formula: 'SUM(B15:B18)', result: 0 };
  dailyTotalRow.getCell(3).value = { formula: 'SUM(C15:C18)', result: 0 };
  dailyTotalRow.getCell(4).value = { formula: 'SUM(D15:D18)', result: 0 };
  for (let c = 1; c <= 4; c++) {
    const cell = dailyTotalRow.getCell(c);
    cell.border = THIN_BORDER;
    cell.fill = ACCENT_FILL;
    cell.font = { ...BASE_FONT, bold: true };
    cell.alignment = { vertical: 'middle', horizontal: c === 1 ? 'center' : 'right' };
    if (c === 2) cell.numFmt = '#,##0';
    if (c >= 3) cell.numFmt = '¥#,##0';
  }

  // --- セクションD（右側 F3:I22）：最終レジ現金カウント＆過不足突合パネル ---
  summary.mergeCells('F3:I3');
  summary.getCell('F3').value = 'C. 最終現金カウント（1円〜1万円札 縦型金種表）';
  summary.getCell('F3').fill = INDIGO_HEADER_FILL;
  summary.getCell('F3').font = HEADER_FONT;
  summary.getCell('F3').alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  for (let c = 6; c <= 9; c++) summary.getCell(3, c).border = THIN_BORDER;

  const coinLabels = [
    ['1円玉', 1],
    ['5円玉', 5],
    ['10円玉', 10],
    ['50円玉', 50],
    ['100円玉', 100],
    ['500円玉', 500],
    ['1000円札', 1000],
    ['5000円札', 5000],
    ['10000円札', 10000],
  ];
  // Put column subheader in F4:I4 or start coins at Row 4 directly with clear labels -> start Row 4 subheader, coins Row 5..13!
  // Let's keep Rows 4..22 very clean: Row 4 = subheader, Rows 5..13 = 9 coins, Row 14 = 手元現金合計, Row 16 = section header, Rows 17..23 = reconciliation!
  const coinSub = ['金種', '額面', '枚数(入力)', '金額(自動)'];
  coinSub.forEach((h, i) => {
    const cell = summary.getCell(4, 6 + i);
    cell.value = h;
    cell.fill = HEADER_FILL;
    cell.font = HEADER_FONT;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
    cell.border = THIN_BORDER;
  });

  coinLabels.forEach(([name, denom], idx) => {
    const r = 5 + idx;
    const row = summary.getRow(r);
    row.getCell(6).value = name;
    row.getCell(7).value = denom;
    row.getCell(8).value = 0;
    row.getCell(9).value = { formula: `G${r}*H${r}`, result: 0 };

    row.getCell(6).fill = SUBTLE_FILL;
    row.getCell(7).fill = SUBTLE_FILL;
    row.getCell(8).fill = SOFT_YELLOW_FILL;
    row.getCell(9).fill = WHITE_FILL;

    row.getCell(6).font = { ...BASE_FONT, bold: true };
    row.getCell(7).font = MUTED_FONT;
    row.getCell(8).font = { ...BASE_FONT, bold: true, color: { argb: 'FF1D4ED8' } };
    row.getCell(9).font = BASE_FONT;

    row.getCell(6).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    row.getCell(7).alignment = { vertical: 'middle', horizontal: 'right' };
    row.getCell(8).alignment = { vertical: 'middle', horizontal: 'right' };
    row.getCell(9).alignment = { vertical: 'middle', horizontal: 'right' };

    row.getCell(7).numFmt = '¥#,##0';
    row.getCell(8).numFmt = '#,##0';
    row.getCell(9).numFmt = '¥#,##0';
    for (let c = 6; c <= 9; c++) row.getCell(c).border = THIN_BORDER;
  });

  summary.mergeCells('F14:H14');
  summary.getCell('F14').value = '手元レジ現金 合計（金種表計）';
  summary.getCell('F14').alignment = { vertical: 'middle', horizontal: 'right' };
  summary.getCell('I14').value = { formula: 'SUM(I5:I13)', result: 0 };
  summary.getCell('I14').numFmt = '¥#,##0';
  summary.getCell('I14').alignment = { vertical: 'middle', horizontal: 'right' };
  for (let c = 6; c <= 9; c++) {
    const cell = summary.getCell(14, c);
    cell.fill = ACCENT_FILL;
    cell.font = { ...BASE_FONT, bold: true };
    cell.border = THIN_BORDER;
  }

  // Right bottom: Cash Reconciliation vs Actual Sales (F16:I23)
  summary.mergeCells('F16:I16');
  summary.getCell('F16').value = 'D. 売上との過不足チェック（最終突合）';
  summary.getCell('F16').fill = EMERALD_HEADER_FILL;
  summary.getCell('F16').font = HEADER_FONT;
  summary.getCell('F16').alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  for (let c = 6; c <= 9; c++) summary.getCell(16, c).border = THIN_BORDER;

  const cashReconRows = [
    ['手元レジ現金合計', { formula: 'I14', result: 0 }, '上の金種表から自動参照', false],
    ['(+) 途中回収・別封筒保管額', 0, '← 途中抜き出し現金を入力', true],
    ['(-) 釣銭準備金（元金）', 20000, '← 朝用意したお釣り準備金', true],
    ['(=) 純現金売上額', { formula: 'H17+H18-H19', result: -20000 }, '手元現金＋途中回収−準備金', false],
    ['(vs) 記録上の実売上総合計', { formula: 'B7', result: 0 }, '左表「実売上 総合計」を参照', false],
    ['(=) 現金過不足額', { formula: 'H20-H21', result: -20000 }, '+多め / -不足（0が理想）', false],
  ];

  cashReconRows.forEach(([label, val, note, isEditable], idx) => {
    const r = 17 + idx;
    summary.mergeCells(`F${r}:G${r}`);
    const row = summary.getRow(r);
    if (r >= 20) row.height = 23;
    row.getCell(6).value = label;
    row.getCell(8).value = val;
    row.getCell(9).value = note;

    const isHighlight = idx === 3 || idx === 5;
    for (let c = 6; c <= 9; c++) {
      const cell = row.getCell(c);
      cell.border = THIN_BORDER;
      cell.fill = isEditable && c === 8 ? SOFT_YELLOW_FILL : isHighlight ? ACCENT_FILL : WHITE_FILL;
      cell.font =
        isEditable && c === 8
          ? { ...BASE_FONT, bold: true, color: { argb: 'FF1D4ED8' } }
          : isHighlight || c === 6
          ? { ...BASE_FONT, bold: true }
          : c === 9
          ? MUTED_FONT
          : BASE_FONT;
      cell.alignment = {
        vertical: 'middle',
        horizontal: c === 8 ? 'right' : 'left',
      };
    }
    row.getCell(8).numFmt = '¥#,##0';
  });

  summary.mergeCells('F23:G23');
  summary.mergeCells('H23:I23');
  summary.getCell('F23').value = '突合判定';
  summary.getCell('F23').alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  summary.getCell('H23').value = {
    formula:
      'IF(SUM(H5:H13)=0,"金種表に枚数を入力してください",IF(H22=0,"✅ 完全一致（過不足なし）",IF(H22>0,"⚠️ +¥"&TEXT(H22,"#,##0")&" 現金が多め","⚠️ -¥"&TEXT(ABS(H22),"#,##0")&" 現金不足")))',
    result: '金種表に枚数を入力してください',
  };
  summary.getCell('H23').alignment = { vertical: 'middle', horizontal: 'center' };
  for (let c = 6; c <= 9; c++) {
    const cell = summary.getCell(23, c);
    cell.border = MEDIUM_BORDER;
    cell.fill = SOFT_BLUE_FILL;
    cell.font = { ...BASE_FONT, bold: true };
  }

  // --- セクションB（下部全幅 A25:I30）：仕入先（団体）別 精算サマリー ---
  summary.mergeCells('A25:I25');
  summary.getCell('A25').value = 'E. 仕入先（団体）別 精算サマリー（シャプラニール・People Tree 返却/支払い精算用）';
  summary.getCell('A25').fill = HEADER_FILL;
  summary.getCell('A25').font = HEADER_FONT;
  summary.getCell('A25').alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  summary.getRow(25).height = 25;
  for (let c = 1; c <= 9; c++) summary.getCell(25, c).border = THIN_BORDER;

  const orgHeaders = [
    '会社・仕入先',
    '登録品目数',
    '初期在庫計',
    '予定販売総額',
    'スペーサー', // Col E empty visually or merge? Wait: use Cols A..D and F..I cleanly or just A..H! Better: write A..I skipping nothing, just make Col E unused or fill 8 cols A..D + F..I, OR keep clean 8 contiguous cols A..H! Since Col E is width 3, skipping E looks broken for a table. Let's place A..D + F..I? No! Column widths don't prevent putting a clean 9-col table OR making Col E wider if needed — wait: let's check if Col E width 3 breaks table readability! Yes! A 3-char column inside an 8-column table would squeeze a number into `###`! Instead, let's merge `D26:E26` (width 25+3=28) so the header spans `A, B, C, D:E, F, G, H, I` — NO 3-char column ever gets narrow! Genius!
  ];
  void orgHeaders;

  summary.getRow(26).height = 24;
  summary.mergeCells('D26:E26');
  const orgColDefs = [
    [1, '会社・仕入先（商品マスタ基準）'],
    [2, '登録種類数'],
    [3, '初期在庫計'],
    [4, '予定販売総額'],
    [6, 'POS販売数'],
    [7, '残り在庫数'],
    [8, 'POS売上合計'],
    [9, '消化率'],
  ];
  orgColDefs.forEach(([col, title]) => {
    const cell = summary.getCell(26, col);
    cell.value = title;
    cell.fill = EMERALD_HEADER_FILL;
    cell.font = HEADER_FONT;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });
  for (let c = 1; c <= 9; c++) summary.getCell(26, c).border = THIN_BORDER;

  const orgNames = ['People Tree', 'シャプラニール', 'その他'];
  orgNames.forEach((orgName, idx) => {
    const r = 27 + idx;
    const row = summary.getRow(r);
    row.height = 23;
    summary.mergeCells(`D${r}:E${r}`);
    row.getCell(1).value = orgName;
    row.getCell(2).value = { formula: `COUNTIF('商品マスタ・在庫'!$A$2:$A$500,A${r})`, result: 0 };
    row.getCell(3).value = { formula: `SUMIF('商品マスタ・在庫'!$A$2:$A$500,A${r},'商品マスタ・在庫'!$I$2:$I$500)`, result: 0 };
    row.getCell(4).value = { formula: `SUMIF('商品マスタ・在庫'!$A$2:$A$500,A${r},'商品マスタ・在庫'!$J$2:$J$500)`, result: 0 };
    row.getCell(6).value = {
      formula: orgName === 'その他'
        ? 'B10-SUM(F27:F28)'
        : `SUMIFS('売上履歴'!$N$2:$N$5000,'売上履歴'!$F$2:$F$5000,"売上完了",'売上履歴'!$G$2:$G$5000,A${r})`,
      result: 0,
    };
    row.getCell(7).value = { formula: `SUMIF('商品マスタ・在庫'!$A$2:$A$500,A${r},'商品マスタ・在庫'!$L$2:$L$500)`, result: 0 };
    row.getCell(8).value = {
      formula: orgName === 'その他'
        ? 'B5-SUM(H27:H28)'
        : `SUMIFS('売上履歴'!$O$2:$O$5000,'売上履歴'!$F$2:$F$5000,"売上完了",'売上履歴'!$G$2:$G$5000,A${r})`,
      result: 0,
    };
    row.getCell(9).value = { formula: `IF(C${r}>0,F${r}/C${r},0)`, result: 0 };

    for (let c = 1; c <= 9; c++) {
      const cell = row.getCell(c);
      cell.border = THIN_BORDER;
      cell.fill = idx % 2 === 1 ? SUBTLE_FILL : WHITE_FILL;
      cell.font = c === 1 ? { ...BASE_FONT, bold: true } : BASE_FONT;
      cell.alignment = { vertical: 'middle', horizontal: c === 1 ? 'left' : 'right', indent: c === 1 ? 1 : 0 };
    }
    row.getCell(2).numFmt = '#,##0';
    row.getCell(3).numFmt = '#,##0';
    row.getCell(4).numFmt = '¥#,##0';
    row.getCell(6).numFmt = '#,##0';
    row.getCell(7).numFmt = '#,##0';
    row.getCell(8).numFmt = '¥#,##0';
    row.getCell(9).numFmt = '0.0%';
  });

  summary.mergeCells('D30:E30');
  const orgTotalRow = summary.getRow(30);
  orgTotalRow.height = 24;
  orgTotalRow.getCell(1).value = '全団体 合計';
  orgTotalRow.getCell(2).value = { formula: 'SUM(B27:B29)', result: 0 };
  orgTotalRow.getCell(3).value = { formula: 'SUM(C27:C29)', result: 0 };
  orgTotalRow.getCell(4).value = { formula: 'SUM(D27:D29)', result: 0 };
  orgTotalRow.getCell(6).value = { formula: 'SUM(F27:F29)', result: 0 };
  orgTotalRow.getCell(7).value = { formula: 'SUM(G27:G29)', result: 0 };
  orgTotalRow.getCell(8).value = { formula: 'SUM(H27:H29)', result: 0 };
  orgTotalRow.getCell(9).value = { formula: 'IF(C30>0,F30/C30,0)', result: 0 };
  for (let c = 1; c <= 9; c++) {
    const cell = orgTotalRow.getCell(c);
    cell.border = THIN_BORDER;
    cell.fill = ACCENT_FILL;
    cell.font = { ...BASE_FONT, bold: true };
    cell.alignment = { vertical: 'middle', horizontal: c === 1 ? 'left' : 'right', indent: c === 1 ? 1 : 0 };
  }
  orgTotalRow.getCell(2).numFmt = '#,##0';
  orgTotalRow.getCell(3).numFmt = '#,##0';
  orgTotalRow.getCell(4).numFmt = '¥#,##0';
  orgTotalRow.getCell(6).numFmt = '#,##0';
  orgTotalRow.getCell(7).numFmt = '#,##0';
  orgTotalRow.getCell(8).numFmt = '¥#,##0';
  orgTotalRow.getCell(9).numFmt = '0.0%';

  // ============================================================
  // 4. 商品マスタ・在庫 (19列構成 + 2025年実績価格・シャプラニール品番対応)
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
  pSheet.addRow(pHeaders);
  styleHeader(pSheet, pHeaders.length);

  const pWidths = [15, 22, 32, 24, 11, 16, 10, 10, 10, 12, 10, 10, 12, 14, 13, 38, 22, 14, 18];
  pWidths.forEach((w, i) => {
    pSheet.getColumn(i + 1).width = w;
  });

  const sampleProducts = [
    // --- People Tree（2025年実績単価ベース・種類別管理） ---
    ['People Tree', 'チョコ・板チョコ', '板チョコ（抹茶ホワイト・ライスキノアパフ）', '抹茶ホワイト・ライスキノアパフ', '', '4524295004032', 534, 360, 20, 'スイス・ボリビア', '欧州・南米', '九州産抹茶を練りこんだホワイトチョコに、香ばしいサクサクパフのアクセント。', 'fairtrade|organic', 'pt-bar-matcha'],
    ['People Tree', 'チョコ・板チョコ', '板チョコ（オーガニック オレンジ）', 'オーガニック オレンジ', '', '4524295002205', 534, 360, 20, 'スイス・ペルー', '欧州・南米', '甘酸っぱいオレンジの香りと、黒糖ミルクチョコのまろやかさがマッチ。', 'fairtrade|organic', 'pt-bar-orange'],
    ['People Tree', 'チョコ・板チョコ', '板チョコ（ミルク）', 'ミルク', '', '', 534, 360, 30, 'ボリビア・ペルー', '南アメリカ', '一番人気の黒糖ミルクチョコレート。やさしい甘さが広がります。', 'fairtrade|organic', 'pt-bar-milk'],
    ['People Tree', 'チョコ・板チョコ', '板チョコ（ヘーゼルナッツ）', 'ヘーゼルナッツ', '', '', 534, 360, 25, 'ボリビア', '南アメリカ', '香ばしくローストした刻みヘーゼルナッツがたっぷり入った定番フレーバー。', 'fairtrade|organic', 'pt-bar-hazelnut'],
    ['People Tree', 'チョコ・フィリング', 'フィリング（プラリネ）', 'プラリネ', '', '', 972, 660, 5, 'ボリビア', '南アメリカ', 'ヘーゼルナッツの濃厚なプラリネクリームを包み込んだ贅沢な1枚。', 'fairtrade|organic|direct_trade', 'pt-fill-praline'],
    ['People Tree', 'チョコ・フィリング', 'フィリング（ラム）', 'ラム', '', '', 972, 660, 4, 'ペルー', '南アメリカ', '芳醇なラム酒クリームを閉じ込めた特別感のあるフィリングタイプ。', 'fairtrade|organic', 'pt-fill-rum'],
    ['People Tree', 'チョコ・ミニチョコセット', 'ミニチョコセット（定番アソート）', '定番アソート', '', '', 560, 380, 10, 'ボリビア', '南アメリカ', 'いろいろな味を食べやすいミニサイズで楽しめる人気プチギフトセット。', 'fairtrade|organic', 'pt-set-standard'],
    ['People Tree', 'チョコ・ミニチョコセット', 'ミニチョコセット（フルーツ＆ナッツ）', 'フルーツ＆ナッツ', '', '', 560, 380, 5, 'ペルー', '南アメリカ', 'レーズンやオレンジ、ナッツ系の味わいを集めたアソートセット。', 'fairtrade|organic', 'pt-set-fruit'],
    ['People Tree', 'コーヒー・紅茶', 'フェアトレードコーヒー ラオス 160g', 'ラオス 160g', '', '', 1188, 810, 3, 'ラオス', '東南アジア', 'ラオス南部の高原で森林と共生しながら無農薬栽培された豊かな香りのコーヒー豆。', 'fairtrade|organic|eco_friendly', 'pt-coffee-laos'],
    ['People Tree', 'ドライマンゴー・食品', 'フェアトレード ドライマンゴー', 'プチパック', '', '', 259, 175, 20, 'フィリピン', '東南アジア', 'フィリピン産完熟マンゴーの甘み凝縮。現地スタッフの雇用と進学支援に役立ちます。', 'fairtrade|direct_trade|additive_free', 'pt-mango-ph'],
    // --- シャプラニール（2025年実績「商品表」の品番・単価） ---
    ['シャプラニール', 'ジュートバッグ', 'ジュートバッグ（ねこ）', 'ねこ', '8303', '', 1300, 880, 1, 'バングラデシュ', '南アジア', '環境にやさしい天然ジュート素材を女性職人が丁寧に編み上げたバッグ。', 'women_empowerment|handmade|eco_friendly', 'sn-8303'],
    ['シャプラニール', 'ジュートバッグ', 'ジュートミニバッグ（ねこ）', 'ねこ（ミニ）', '8316', '', 980, 660, 1, 'バングラデシュ', '南アジア', 'ちょっとしたお出かけやランチバッグにぴったりなジュート製ミニバッグ。', 'women_empowerment|handmade|eco_friendly', 'sn-8316'],
    ['シャプラニール', '布小物・ポーチ', 'リユース布のミニポーチ', 'アソート柄', '39037', '', 1600, 1080, 2, 'バングラデシュ', '南アジア', '古布サリーを再利用し、一針一針刺し子で仕上げた世界に一つのミニポーチ。', 'women_empowerment|handmade|eco_friendly', 'sn-39037'],
    ['シャプラニール', '布小物・ポーチ', '手織布の小銭入れ', '手織布', '39086', '', 980, 660, 2, 'バングラデシュ', '南アジア', 'あたたかい風合いの手織布を使った軽量で丈夫なコインケース。', 'women_empowerment|handmade', 'sn-39086'],
    ['シャプラニール', '布小物・ポーチ', 'リユースサリー きんちゃく', 'アソート柄', '39093', '', 950, 640, 2, 'バングラデシュ', '南アジア', 'カラフルなリユースサリー生地で作られた華やかな巾着袋。', 'women_empowerment|handmade|eco_friendly', 'sn-39093'],
    ['シャプラニール', 'フェルト雑貨', 'フェルトのイエティポーチ（ブルー）', 'ブルー', '39141', '', 1700, 1150, 1, 'ネパール', '南アジア', 'ネパールの女性職人が羊毛を手で丸めてフェルト化した愛らしいポーチ。', 'women_empowerment|handmade', 'sn-39141'],
    ['シャプラニール', '布小物・ポーチ', '手織布のペンケース（ねこ）', 'ねこ', '9320', '', 1800, 1220, 1, 'バングラデシュ', '南アジア', 'ネコのモチーフが可愛い、手織布の温もりあるペンケース。', 'women_empowerment|handmade', 'sn-9320'],
    ['シャプラニール', 'オーナメント・カード', 'ロクタの手すき紙 イエティの一筆箋', 'イエティ', '39151', '', 880, 590, 1, 'ネパール', '南アジア', 'ネパール伝統の森林保護紙「ロクタ紙」で作られたやさしい手触りの一筆箋。', 'handmade|eco_friendly', 'sn-39151'],
    ['シャプラニール', 'オーナメント・カード', 'クリスマスカード ツリー（緑）', 'ツリー 緑', '10104', '', 400, 270, 1, 'バングラデシュ', '南アジア', '農村の女性たちが手漉き紙と自然素材で手作りしたクリスマスカード。', 'women_empowerment|handmade', 'sn-10104'],
    ['シャプラニール', 'オーナメント・カード', 'エンジェル S', 'ホワイト S', '15003', '', 150, 100, 2, 'ネパール', '南アジア', '小さな贈り物にも喜ばれるハンドメイドのオーナメント・マスコット。', 'women_empowerment|handmade', 'sn-15003'],
    ['シャプラニール', 'フェルト雑貨', 'フェルトマスコット（イエティ 白）', 'イエティ 白', '15123', '', 1000, 680, 4, 'ネパール', '南アジア', '昨年のバザーでも大人気だった手作りイエティのマスコット。', 'women_empowerment|handmade', 'sn-15123'],
    ['シャプラニール', 'フェルト雑貨', 'フェルトのマスコット（ひつじ）', 'ひつじ', '39100', '', 1100, 740, 2, 'ネパール', '南アジア', 'ふわふわ羊毛の温もりが伝わるひつじのフェルトマスコット。', 'women_empowerment|handmade', 'sn-39100'],
  ];

  sampleProducts.forEach((p, idx) => {
    const rNum = idx + 2;
    const price = p[6];
    const initStock = p[8];
    const row = pSheet.addRow([
      p[0], // A: 会社
      p[1], // B: 商品グループ
      p[2], // C: 商品名
      p[3], // D: 種類
      p[4] || (p[5] ? '' : `PT-${1000 + idx}`), // E: JANのない見本用の店内番号
      p[5], // F: JANコード
      price, // G: 単価
      p[7], // H: 仕入原価
      initStock, // I: 初期在庫
      { formula: `G${rNum}*I${rNum}`, result: price * initStock }, // J: 予定総額
      { formula: `SUMIFS('売上履歴'!$N$2:$N$5000,'売上履歴'!$F$2:$F$5000,"売上完了",'売上履歴'!$I$2:$I$5000,C${rNum},'売上履歴'!$J$2:$J$5000,D${rNum})`, result: 0 }, // K: 販売数
      initStock, // L: 残り在庫
      { formula: `SUMIFS('売上履歴'!$O$2:$O$5000,'売上履歴'!$F$2:$F$5000,"売上完了",'売上履歴'!$I$2:$I$5000,C${rNum},'売上履歴'!$J$2:$J$5000,D${rNum})`, result: 0 }, // M: 売上金額
      p[9], // N: 生産国
      p[10], // O: 地域
      p[11], // P: ストーリー
      p[12], // Q: 認証ラベル
      '', // R: 最終更新
      p[13], // S: 商品ID
    ]);
    row.height = 23;
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.font = BASE_FONT;
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: 'middle' };
      if (colNumber === 5 || colNumber === 6) cell.numFmt = '@';
      if ([7, 8, 10, 13].includes(colNumber)) cell.numFmt = '¥#,##0';
      if ([9, 11, 12].includes(colNumber)) cell.numFmt = '#,##0';
    });
  });

  // 追加入力行（行 24..120）：数式は入れず書式のみ設定（GAS getLastRow() が正しく末尾を検出できるようにするため）
  for (let r = sampleProducts.length + 2; r <= 120; r++) {
    pSheet.getCell(r, 5).numFmt = '@';
    pSheet.getCell(r, 6).numFmt = '@';
    [7, 8, 10, 13].forEach((c) => {
      pSheet.getCell(r, c).numFmt = '¥#,##0';
    });
    [9, 11, 12].forEach((c) => {
      pSheet.getCell(r, c).numFmt = '#,##0';
    });
  }

  // 在庫アラート用 条件付き書式 (残り在庫 L2:L120)
  pSheet.addConditionalFormatting({
    ref: 'L2:L120',
    rules: [
      {
        type: 'cellIs',
        operator: 'equal',
        formulae: [0],
        style: {
          fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFEE2E2' } },
          font: { bold: true, color: { argb: 'FFB91C1C' } },
        },
      },
      {
        type: 'cellIs',
        operator: 'between',
        formulae: [1, 3],
        style: {
          fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFEF3C7' } },
          font: { bold: true, color: { argb: 'FFB45309' } },
        },
      },
    ],
  });

  // ============================================================
  // 5. グループ別集計 (Matches Code.gs SHEET_GROUP_SUMMARY)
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
  [18, 26, 12, 12, 12, 12, 14, 12].forEach((w, i) => {
    gSheet.getColumn(i + 1).width = w;
  });

  const sampleGroups = [
    ['People Tree', 'チョコ・板チョコ'],
    ['People Tree', 'チョコ・フィリング'],
    ['People Tree', 'チョコ・ミニチョコセット'],
    ['People Tree', 'コーヒー・紅茶'],
    ['People Tree', 'ドライマンゴー・食品'],
    ['シャプラニール', 'ジュートバッグ'],
    ['シャプラニール', '布小物・ポーチ'],
    ['シャプラニール', 'フェルト雑貨'],
    ['シャプラニール', 'オーナメント・カード'],
  ];

  sampleGroups.forEach(([comp, grp], idx) => {
    const rNum = idx + 2;
    const row = gSheet.addRow([
      comp,
      grp,
      { formula: `COUNTIFS('商品マスタ・在庫'!$A$2:$A$500,A${rNum},'商品マスタ・在庫'!$B$2:$B$500,B${rNum})`, result: 0 },
      { formula: `SUMIFS('商品マスタ・在庫'!$I$2:$I$500,'商品マスタ・在庫'!$A$2:$A$500,A${rNum},'商品マスタ・在庫'!$B$2:$B$500,B${rNum})`, result: 0 },
      { formula: `SUMIFS('商品マスタ・在庫'!$K$2:$K$500,'商品マスタ・在庫'!$A$2:$A$500,A${rNum},'商品マスタ・在庫'!$B$2:$B$500,B${rNum})`, result: 0 },
      { formula: `SUMIFS('商品マスタ・在庫'!$L$2:$L$500,'商品マスタ・在庫'!$A$2:$A$500,A${rNum},'商品マスタ・在庫'!$B$2:$B$500,B${rNum})`, result: 0 },
      { formula: `SUMIFS('商品マスタ・在庫'!$M$2:$M$500,'商品マスタ・在庫'!$A$2:$A$500,A${rNum},'商品マスタ・在庫'!$B$2:$B$500,B${rNum})`, result: 0 },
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
  // 6. 売上履歴 (Matches Code.gs SALES_DEFAULT_HEADERS)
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
    sSheet.getCell(r, 4).numFmt = '@';
    sSheet.getCell(r, 11).numFmt = '@';
    sSheet.getCell(r, 12).numFmt = '@';
    [13, 15, 16, 17, 18].forEach((c) => {
      sSheet.getCell(r, c).numFmt = '¥#,##0';
    });
  }

  // ============================================================
  // 7. 日別売上サマリー (Matches Code.gs SHEET_DAILY)
  // ============================================================
  const dSheet = wb.addWorksheet('日別売上サマリー', {
    properties: { tabColor: { argb: 'FFEA580C' } },
  });
  const dHeaders = ['開催日', '完了会計件数', '販売点数', '売上合計', '会社別内訳'];
  dSheet.addRow(dHeaders);
  styleHeader(dSheet, dHeaders.length);
  [16, 14, 12, 16, 48].forEach((w, i) => {
    dSheet.getColumn(i + 1).width = w;
  });

  // ============================================================
  // 8. 現金点検（金種表） (Matches Code.gs CASH_DEFAULT_HEADERS — POS締め自動追記用)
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
  // Clean pre-formatted rows starting from row 2 so POS appendCashCount_ lands cleanly at row 2
  for (let r = 2; r <= 50; r++) {
    for (let c = 14; c <= 18; c++) {
      cSheet.getCell(r, c).numFmt = '¥#,##0';
    }
  }

  // ============================================================
  // 9. 手入力レジ（予備・PC用） (2025年「売上計算1218/1222」を1行1会計・安全設計に進化)
  // ============================================================
  const mSheet = wb.addWorksheet('手入力レジ（予備・PC用）', {
    properties: { tabColor: { argb: 'FFE11D48' } },
  });
  mSheet.columns = [
    { width: 6 },  // A: No.
    { width: 13 }, // B: 開催日
    { width: 14 }, // C: 担当者
    { width: 10 }, // D: 板チョコ
    { width: 10 }, // E: フィリング
    { width: 11 }, // F: ミニチョコ
    { width: 10 }, // G: コーヒー
    { width: 10 }, // H: マンゴー
    { width: 11 }, // I: 商品番号①
    { width: 11 }, // J: 商品番号②
    { width: 11 }, // K: 商品番号③
    { width: 11 }, // L: その他金額
    { width: 15 }, // M: お会計合計
    { width: 14 }, // N: お預かり
    { width: 16 }, // O: お釣り
    { width: 32 }, // P: 商品番号の品名確認
    { width: 13 }, // Q: POS取込状態
  ];

  mSheet.mergeCells('A1:Q1');
  mSheet.getCell('A1').value =
    '手入力レジ（予備・PC用）― 通信障害・バッテリー切れ時のバックアップ会計（People Tree数量 / シャプラニール商品番号を入れると自動計算）';
  mSheet.getCell('A1').fill = ROSE_HEADER_FILL;
  mSheet.getCell('A1').font = HEADER_FONT;
  mSheet.getCell('A1').alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  mSheet.getRow(1).height = 28;

  // Row 2: 既定日付＆手入力合計KPI
  mSheet.getRow(2).height = 24;
  mSheet.getCell('A2').value = '設定';
  mSheet.getCell('B2').value = '既定開催日';
  mSheet.getCell('C2').numFmt = '@';
  mSheet.getCell('C2').value = '2026-12-18';
  mSheet.getCell('D2').value = '（B列が空欄の行はこの日付として集計されます）';
  mSheet.mergeCells('D2:K2');
  mSheet.getCell('L2').value = '手入力合計';
  mSheet.getCell('M2').value = { formula: 'SUM(M6:M105)', result: 0 };
  mSheet.getCell('M2').numFmt = '¥#,##0';
  mSheet.getCell('N2').value = '件数';
  mSheet.getCell('O2').value = { formula: 'COUNT(M6:M105)', result: 0 };
  mSheet.getCell('P2').value = '← メニュー「🛒 フェアトレードPOS」から売上履歴へ一括取込可能';
  mSheet.mergeCells('P2:Q2');

  for (let c = 1; c <= 17; c++) {
    const cell = mSheet.getCell(2, c);
    cell.border = THIN_BORDER;
    cell.fill = c === 3 ? SOFT_YELLOW_FILL : c === 13 || c === 15 ? ACCENT_FILL : SUBTLE_FILL;
    cell.font = c === 1 || c === 2 || c === 12 || c === 13 || c === 14 || c === 15
      ? { ...BASE_FONT, bold: true }
      : MUTED_FONT;
    cell.alignment = { vertical: 'middle', horizontal: c === 3 || c === 15 ? 'center' : c === 13 ? 'right' : 'left' };
  }

  // Row 3: Group Labels
  mSheet.getRow(3).height = 20;
  mSheet.mergeCells('A3:C3');
  mSheet.getCell('A3').value = '基本情報';
  mSheet.mergeCells('D3:H3');
  mSheet.getCell('D3').value = 'People Tree（個数を入力）';
  mSheet.mergeCells('I3:L3');
  mSheet.getCell('I3').value = 'シャプラニール（商品番号を入力で単価自動検索）';
  mSheet.mergeCells('M3:O3');
  mSheet.getCell('M3').value = 'レジ会計・お釣り自動計算';
  mSheet.mergeCells('P3:Q3');
  mSheet.getCell('P3').value = '品名照合・取込管理';

  [
    ['A3', 'C3', SUBTLE_FILL],
    ['D3', 'H3', SHIFT_DATE_FILL],
    ['I3', 'L3', SHIFT_SUB_FILL],
    ['M3', 'O3', SOFT_BLUE_FILL],
    ['P3', 'Q3', SUBTLE_FILL],
  ].forEach(([start, , fill]) => {
    const cell = mSheet.getCell(start);
    cell.fill = fill;
    cell.font = { ...BASE_FONT, size: 9, bold: true };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });
  for (let c = 1; c <= 17; c++) mSheet.getCell(3, c).border = THIN_BORDER;

  // Row 4: Unit Price Row (2025年価格準拠・変更可)
  mSheet.getRow(4).height = 22;
  mSheet.mergeCells('A4:C4');
  mSheet.getCell('A4').value = '基準単価（変更すると下の計算に反映）';
  mSheet.getCell('A4').font = { ...MUTED_FONT, bold: true };
  mSheet.getCell('A4').alignment = { vertical: 'middle', horizontal: 'right' };

  const ptPrices = [534, 972, 560, 1188, 259];
  ptPrices.forEach((pr, idx) => {
    const cell = mSheet.getCell(4, 4 + idx);
    cell.value = pr;
    cell.numFmt = '¥#,##0';
    cell.fill = SOFT_YELLOW_FILL;
    cell.font = { ...BASE_FONT, bold: true, color: { argb: 'FFB45309' } };
    cell.alignment = { vertical: 'middle', horizontal: 'right' };
  });
  mSheet.mergeCells('I4:K4');
  mSheet.getCell('I4').value = '商品番号(例: 8303, 39141)';
  mSheet.getCell('I4').font = MUTED_FONT;
  mSheet.getCell('I4').alignment = { vertical: 'middle', horizontal: 'center' };
  mSheet.getCell('L4').value = '直接円入力';
  mSheet.getCell('L4').font = MUTED_FONT;
  mSheet.getCell('L4').alignment = { vertical: 'middle', horizontal: 'center' };
  mSheet.mergeCells('M4:Q4');
  mSheet.getCell('M4').value = '※1行につき1人のお会計を入力してください（品名欄が自動更新されます）';
  mSheet.getCell('M4').font = MUTED_FONT;
  for (let c = 1; c <= 17; c++) mSheet.getCell(4, c).border = THIN_BORDER;

  // Row 5: Column Headers (Frozen at row 5)
  const mHeaders = [
    'No.',
    '開催日',
    '担当者',
    '板チョコ',
    'フィリング',
    'ミニチョコ',
    'コーヒー',
    'マンゴー',
    '商品番号①',
    '商品番号②',
    '商品番号③',
    'その他金額',
    'お会計合計',
    'お預かり',
    'お釣り(自動)',
    '商品番号の品名確認(自動)',
    'POS取込',
  ];
  mSheet.getRow(5).values = mHeaders;
  styleHeader(mSheet, mHeaders.length, 5, HEADER_FILL);

  // Rows 6..105: 100 clean transaction rows
  for (let r = 6; r <= 105; r++) {
    const row = mSheet.getRow(r);
    row.height = 22;
    row.getCell(1).value = r - 5;
    row.getCell(2).numFmt = '@';

    const vlookupCode = (colLetter) =>
      `IF(${colLetter}${r}="",0,IFERROR(VLOOKUP(${colLetter}${r}&"",'商品マスタ・在庫'!$E$2:$G$500,3,FALSE),VLOOKUP(VALUE(${colLetter}${r}),'商品マスタ・在庫'!$E$2:$G$500,3,FALSE)))`;

    const indexName = (colLetter) =>
      `IF(${colLetter}${r}="","",IFERROR(INDEX('商品マスタ・在庫'!$C$2:$C$500,MATCH(${colLetter}${r}&"",'商品マスタ・在庫'!$E$2:$E$500,0)),IFERROR(INDEX('商品マスタ・在庫'!$C$2:$C$500,MATCH(VALUE(${colLetter}${r}),'商品マスタ・在庫'!$E$2:$E$500,0)),"⚠️未登録:"&${colLetter}${r})))`;

    row.getCell(13).value = {
      formula:
        `IF(COUNTA(D${r}:L${r})=0,"",IFERROR(` +
        `N(D${r})*$D$4+N(E${r})*$E$4+N(F${r})*$F$4+N(G${r})*$G$4+N(H${r})*$H$4+` +
        `${vlookupCode('I')}+${vlookupCode('J')}+${vlookupCode('K')}+N(L${r}),"⚠️未登録番号"))`,
    };
    row.getCell(15).value = {
      formula: `IF(OR(M${r}="",NOT(ISNUMBER(M${r}))),"",IF(N${r}="","",IF(N${r}<M${r},"⚠️不足 ¥"&TEXT(M${r}-N${r},"#,##0"),N${r}-M${r})))`,
    };
    row.getCell(16).value = {
      formula: `IF(AND(I${r}="",J${r}="",K${r}=""),"",${indexName('I')}&IF(AND(I${r}<>"",OR(J${r}<>"",K${r}<>""))," / ","")&${indexName('J')}&IF(AND(J${r}<>"",K${r}<>"")," / ","")&${indexName('K')})`,
    };

    for (let c = 1; c <= 17; c++) {
      const cell = row.getCell(c);
      cell.border = THIN_BORDER;
      cell.font = c === 13 || c === 15 ? { ...BASE_FONT, bold: true } : c === 16 ? MUTED_FONT : BASE_FONT;
      cell.fill =
        c >= 4 && c <= 12
          ? WHITE_FILL
          : c === 14
          ? SOFT_YELLOW_FILL
          : c === 13 || c === 15
          ? ACCENT_FILL
          : SUBTLE_FILL;
      cell.alignment = {
        vertical: 'middle',
        horizontal: c === 1 || c === 2 || (c >= 9 && c <= 11) || c === 17 ? 'center' : c >= 4 && c <= 8 || (c >= 12 && c <= 15) ? 'right' : 'left',
      };
      if (c >= 9 && c <= 11) cell.numFmt = '@';
      if ([12, 13, 14, 15].includes(c)) cell.numFmt = '¥#,##0';
    }
  }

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
