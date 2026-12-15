import type {
  BazaarSettings,
  CertificationBadgeId,
  ImpactTier,
  Product,
} from '../types';
import { makeValidJan13 } from '../utils/jan';
import { PROJECT_CONFIG } from './projectConfig';

export interface CountryPreset {
  code: string;
  name: string;
  region: string;
  flag: string;
  accent: string;
}

export const COUNTRY_PRESETS: CountryPreset[] = [
  { code: 'BO', name: 'ボリビア', region: '南アメリカ', flag: '🇧🇴', accent: '#3D7A52' },
  { code: 'PE', name: 'ペルー', region: '南アメリカ', flag: '🇵🇪', accent: '#B84A39' },
  { code: 'CH', name: 'スイス（加工）', region: 'ヨーロッパ', flag: '🇨🇭', accent: '#B91C1C' },
  { code: 'GH', name: 'ガーナ', region: '西アフリカ', flag: '🇬🇭', accent: '#C86D44' },
  { code: 'LA', name: 'ラオス', region: '東南アジア', flag: '🇱🇦', accent: '#1D4ED8' },
  { code: 'PH', name: 'フィリピン', region: '東南アジア', flag: '🇵🇭', accent: '#2A7B88' },
  { code: 'BD', name: 'バングラデシュ', region: '南アジア', flag: '🇧🇩', accent: '#1F6E52' },
  { code: 'NP', name: 'ネパール', region: '南アジア', flag: '🇳🇵', accent: '#B63E3E' },
  { code: 'CO', name: 'コロンビア', region: '南アメリカ', flag: '🇨🇴', accent: '#D99B26' },
  { code: 'LK', name: 'スリランカ', region: '南アジア', flag: '🇱🇰', accent: '#8E4427' },
  { code: 'IN', name: 'インド', region: '南アジア', flag: '🇮🇳', accent: '#D3752B' },
  { code: 'BF', name: 'ブルキナファソ', region: '西アフリカ', flag: '🇧🇫', accent: '#2D6A4F' },
  { code: 'MX', name: 'メキシコ', region: '中央アメリカ', flag: '🇲🇽', accent: '#1F6F54' },
  { code: 'ET', name: 'エチオピア', region: '東アフリカ', flag: '🇪🇹', accent: '#2F6F4E' },
  { code: 'KE', name: 'ケニア', region: '東アフリカ', flag: '🇰🇪', accent: '#9B2D20' },
  { code: 'TZ', name: 'タンザニア', region: '東アフリカ', flag: '🇹🇿', accent: '#1E7B85' },
  { code: 'MG', name: 'マダガスカル', region: '東アフリカ', flag: '🇲🇬', accent: '#2E7D5B' },
  { code: 'TL', name: '東ティモール', region: '東南アジア', flag: '🇹🇱', accent: '#B83B2A' },
  { code: 'ID', name: 'インドネシア', region: '東南アジア', flag: '🇮🇩', accent: '#C04438' },
  { code: 'BR', name: 'ブラジル', region: '南アメリカ', flag: '🇧🇷', accent: '#257942' },
  { code: 'PS', name: 'パレスチナ', region: '西アジア', flag: '🇵🇸', accent: '#3B6E4C' },
  { code: 'JP', name: '日本', region: '東アジア', flag: '🇯🇵', accent: '#B93E47' },
  { code: 'OTHER', name: '世界の生産地', region: 'グローバル', flag: '🌍', accent: '#1F4E3D' },
];

export function getCountryPreset(code: string, fallbackName?: string): CountryPreset {
  const found = COUNTRY_PRESETS.find((c) => c.code === code);
  if (found) return found;
  if (fallbackName) {
    const byName = COUNTRY_PRESETS.find((c) => c.name === fallbackName);
    if (byName) return byName;
  }
  return {
    code: code || 'OTHER',
    name: fallbackName || '世界の生産地',
    region: 'グローバル',
    flag: '🌍',
    accent: '#1F4E3D',
  };
}

export interface CertificationBadgeDef {
  id: CertificationBadgeId;
  label: string;
  shortLabel: string;
  symbol: string;
  bgClass: string;
  textClass: string;
  borderClass: string;
}

export const CERTIFICATION_BADGES: CertificationBadgeDef[] = [
  {
    id: 'fairtrade',
    label: '国際フェアトレード認証',
    shortLabel: 'Fairtrade',
    symbol: '⚖️',
    bgClass: 'bg-emerald-50',
    textClass: 'text-emerald-900',
    borderClass: 'border-emerald-300',
  },
  {
    id: 'organic',
    label: '有機・オーガニック',
    shortLabel: 'Organic',
    symbol: '🌿',
    bgClass: 'bg-lime-50',
    textClass: 'text-lime-900',
    borderClass: 'border-lime-300',
  },
  {
    id: 'direct_trade',
    label: '生産者直接取引',
    shortLabel: 'Direct Trade',
    symbol: '🤝',
    bgClass: 'bg-amber-50',
    textClass: 'text-amber-900',
    borderClass: 'border-amber-300',
  },
  {
    id: 'no_child_labor',
    label: '児童労働ゼロ',
    shortLabel: 'No Child Labor',
    symbol: '🎒',
    bgClass: 'bg-sky-50',
    textClass: 'text-sky-900',
    borderClass: 'border-sky-300',
  },
  {
    id: 'women_empowerment',
    label: '女性の自立支援',
    shortLabel: 'Women Support',
    symbol: '✨',
    bgClass: 'bg-rose-50',
    textClass: 'text-rose-900',
    borderClass: 'border-rose-300',
  },
  {
    id: 'handmade',
    label: '手仕事・クラフト',
    shortLabel: 'Handmade',
    symbol: '🧶',
    bgClass: 'bg-orange-50',
    textClass: 'text-orange-900',
    borderClass: 'border-orange-300',
  },
  {
    id: 'eco_friendly',
    label: '森林・環境保全',
    shortLabel: 'Eco Friendly',
    symbol: '🌳',
    bgClass: 'bg-teal-50',
    textClass: 'text-teal-900',
    borderClass: 'border-teal-300',
  },
  {
    id: 'additive_free',
    label: '添加物不使用',
    shortLabel: 'Additive Free',
    symbol: '🍃',
    bgClass: 'bg-slate-100',
    textClass: 'text-slate-800',
    borderClass: 'border-slate-300',
  },
];

export function getBadgeDef(id: CertificationBadgeId): CertificationBadgeDef | undefined {
  return CERTIFICATION_BADGES.find((b) => b.id === id);
}

export const COMPANY_PRESETS = ['People Tree', 'シャプラニール', 'その他'];

export const GROUP_PRESETS = [
  'チョコ・板チョコ',
  'チョコ・フィリング',
  'チョコ・ミニチョコセット',
  'コーヒー・紅茶',
  'ドライマンゴー・食品',
  'ジュートバッグ',
  '布小物・ポーチ',
  'フェルト雑貨',
  'オーナメント・カード',
  'その他',
];

export const PRODUCT_CATEGORIES = [
  'チョコレート',
  'コーヒー・食品',
  'バッグ・ポーチ',
  'フェルト・マスコット',
  '文具・雑貨',
  'その他',
];

export const LEGACY_DEFAULT_SUBTITLE =
  'ひとつのお買い物が、世界の生産者さんの笑顔につながります';
export const LEGACY_DEFAULT_WELCOME =
  'いらっしゃいませ！商品をレジにお持ちください。';
export const LEGACY_DEFAULT_IMPACT_TITLES = [
  '小さな一歩が、世界を変える',
  'あたたかい応援をありがとう！',
  '笑顔をつなぐ素敵なサポート！',
  '大きな支援のバトンに感謝！',
];

export const DEFAULT_IMPACT_TIERS: ImpactTier[] = [
  {
    minAmount: 0,
    title: '#おいしいチョコが笑顔をつなぐ（People Tree公式）',
    message:
      '「心を込めてつくった農作物を、ふさわしい値段で買い取ることによって日々の生活を支え、つくり手の健康や環境を守り、教育支援などのサポートをしています。」',
  },
  {
    minAmount: 500,
    title: 'つくる人、つかう人がつながって（シャプラニール公式）',
    message:
      '「つくる人、つかう人がつながって、地球が笑顔でいっぱいになるように」―身近にある素材や文化を大切にしたものづくりを通じ生産者の生活向上に取り組んでいます。',
  },
  {
    minAmount: 1000,
    title: 'ネパールの生産者さんからの声（WSDO）',
    message:
      '「一緒に働く仲間ができて、毎日一緒にいられるのが嬉しい。世界のお客様に私たちが作った商品を届けられるのが嬉しい。」',
  },
  {
    minAmount: 2000,
    title: 'つくった人びとから届く、顔の見える製品（People Tree公式）',
    message:
      '「つくった人びとから届く、顔の見える製品の数々。それらは、商品というより、作品ともいえるほどにつくり手の想いがこめられています。」',
  },
];

export const DEFAULT_SETTINGS: BazaarSettings = {
  bazaarName: PROJECT_CONFIG.projectName,
  subtitle: PROJECT_CONFIG.subtitle,
  welcomeMessage:
    'いらっしゃいませ！#おいしいチョコが笑顔をつなぐ・南アジアのつくり手の想いに触れるお買い物をどうぞ。',
  soundEnabled: true,
  scanCooldownMs: 1400,
  lowStockThreshold: 3,
  targetRevenue: PROJECT_CONFIG.defaultTargetRevenue,
  registerId: PROJECT_CONFIG.defaultRegisterId,
  currentOperator: '担当A',
  operators: ['担当A', '担当B', '担当C', '先生・顧問'],
  dailyFloats: {},
  impactMessageEnabled: true,
  cloudReceiptEnabled: true,
  impactTiers: DEFAULT_IMPACT_TIERS,
  spreadsheet: {
    enabled: false,
    webAppUrl: PROJECT_CONFIG.defaultWebAppUrl,
    spreadsheetDocUrl: PROJECT_CONFIG.spreadsheetDocUrl,
    spreadsheetTitle: PROJECT_CONFIG.spreadsheetTitle,
    autoSyncOnSale: true,
    autoPullFromSheet: true,
  },
};

export function resolveImpact(
  totalAmount: number,
  countries: string[],
  tiers: ImpactTier[]
): { title: string; message: string; countryLine: string } {
  const sorted = [...(tiers.length > 0 ? tiers : DEFAULT_IMPACT_TIERS)].sort(
    (a, b) => b.minAmount - a.minAmount
  );
  const matched = sorted.find((t) => totalAmount >= t.minAmount) ?? sorted[sorted.length - 1];
  const uniqueCountries = Array.from(new Set(countries.filter(Boolean)));
  const countryLine =
    uniqueCountries.length > 0
      ? `${uniqueCountries.join('・')}の生産者さんへの応援につながります！`
      : '世界の生産者さんへの応援につながります！';

  return {
    title: matched.title,
    message: matched.message,
    countryLine,
  };
}

function makeIllustratedSvg(
  emoji: string,
  bgStart: string,
  bgEnd: string,
  topLabel: string,
  bottomLabel: string
): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="240" viewBox="0 0 360 240">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${bgStart}"/>
        <stop offset="100%" stop-color="${bgEnd}"/>
      </linearGradient>
    </defs>
    <rect width="360" height="240" fill="url(#g)"/>
    <text x="180" y="42" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="14" letter-spacing="1.5" fill="#ffffff" fill-opacity="0.78">${topLabel}</text>
    <text x="180" y="138" text-anchor="middle" font-size="76">${emoji}</text>
    <text x="180" y="205" text-anchor="middle" font-family="sans-serif" font-weight="800" font-size="18" fill="#ffffff">${bottomLabel}</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * Sample catalog modeled after last year's actual bazaar spreadsheet:
 * - People Tree: 板チョコ (multiple flavors), フィリング (multiple flavors),
 *   ミニチョコセット (multiple varieties), ラオスコーヒー, ドライマンゴー
 * - シャプラニール: craft items with supplier product codes (e.g. 8303, 39141, 15123)
 */
export function createSampleProducts(): Product[] {
  const now = Date.now();
  return [
    // === People Tree: 板チョコ（種類別）===
    {
      id: 'pt-bar-milk',
      jan: makeValidJan13('490000100001'),
      company: 'People Tree',
      group: 'チョコ・板チョコ',
      variant: 'ミルク',
      name: '板チョコ（ミルク）',
      price: 534,
      initialStock: 30,
      stock: 30,
      category: 'チョコレート',
      countryCode: 'BO',
      countryName: 'ボリビア',
      region: '南アメリカ',
      story:
        'ボリビアやペルーの有機カカオと黒糖を使い、乳化剤不使用で最大72時間練り上げた定番ミルクチョコ。カカオ農家の安定した収入と暮らしを支えます。',
      badges: ['fairtrade', 'organic', 'additive_free'],
      imageDataUrl: makeIllustratedSvg('🍫', '#5C3A21', '#854D27', 'PEOPLE TREE', '板チョコ / ミルク'),
      updatedAt: now,
    },
    {
      id: 'pt-bar-hazelnut',
      jan: makeValidJan13('490000100002'),
      company: 'People Tree',
      group: 'チョコ・板チョコ',
      variant: 'ヘーゼルナッツ',
      name: '板チョコ（ヘーゼルナッツ）',
      price: 534,
      initialStock: 25,
      stock: 25,
      category: 'チョコレート',
      countryCode: 'BO',
      countryName: 'ボリビア',
      region: '南アメリカ',
      story:
        '香ばしくローストした刻みヘーゼルナッツがたっぷり入った人気フレーバー。代替油脂を使わないココアバター100%のやさしい口どけです。',
      badges: ['fairtrade', 'organic', 'no_child_labor'],
      imageDataUrl: makeIllustratedSvg('🌰', '#6B4226', '#9C6644', 'PEOPLE TREE', '板チョコ / ヘーゼルナッツ'),
      updatedAt: now,
    },
    {
      id: 'pt-bar-orange',
      jan: '4524295002205',
      company: 'People Tree',
      group: 'チョコ・板チョコ',
      variant: 'オーガニック オレンジ',
      name: '板チョコ（オーガニック オレンジ）',
      price: 534,
      initialStock: 20,
      stock: 20,
      category: 'チョコレート',
      countryCode: 'CH',
      countryName: 'スイス（ボリビア産カカオ等）',
      region: 'ヨーロッパ・南米',
      story:
        '甘酸っぱいオレンジの香りと、黒糖のミルクチョコのまろやかさがマッチした50g板チョコ。有機カカオや有機黒糖の公正な取引が生産地の暮らしと笑顔をつなぎます。',
      badges: ['fairtrade', 'organic', 'eco_friendly'],
      imageDataUrl: makeIllustratedSvg('🍊', '#B45309', '#D97706', 'PEOPLE TREE', '板チョコ / オレンジ'),
      updatedAt: now,
    },
    {
      id: 'pt-bar-matcha',
      jan: '4524295004032',
      company: 'People Tree',
      group: 'チョコ・板チョコ',
      variant: '抹茶ホワイト・ライスキノアパフ',
      name: '板チョコ（抹茶ホワイト・ライスキノアパフ）',
      price: 534,
      initialStock: 15,
      stock: 15,
      category: 'チョコレート',
      countryCode: 'CH',
      countryName: 'スイス（九州産抹茶・有機キノア）',
      region: 'ヨーロッパ・日本',
      story:
        '九州産抹茶を練りこんだホワイトチョコに、香ばしいサクサクの有機ライスキノアパフをアクセントに加えた45g板チョコ。乳化剤不使用で素材の風味を活かしています。',
      badges: ['fairtrade', 'organic', 'additive_free'],
      imageDataUrl: makeIllustratedSvg('🍵', '#1F4E3D', '#3F7D58', 'PEOPLE TREE', '抹茶ホワイト・パフ'),
      updatedAt: now,
    },

    // === People Tree: フィリング（種類別）===
    {
      id: 'pt-fill-praline',
      jan: makeValidJan13('490000200001'),
      company: 'People Tree',
      group: 'チョコ・フィリング',
      variant: 'プラリネ',
      name: 'フィリング（プラリネ）',
      price: 972,
      initialStock: 5,
      stock: 5,
      category: 'チョコレート',
      countryCode: 'BO',
      countryName: 'ボリビア',
      region: '南アメリカ',
      story:
        'なめらかなナッツペーストをミルクチョコで包んだ贅沢なフィリングタイプ。特別なギフトにも選ばれるフェアトレードチョコです。',
      badges: ['fairtrade', 'organic', 'direct_trade'],
      imageDataUrl: makeIllustratedSvg('🎁', '#4A2C2A', '#7F4F24', 'PEOPLE TREE', 'フィリング / プラリネ'),
      updatedAt: now,
    },
    {
      id: 'pt-fill-rum',
      jan: makeValidJan13('490000200002'),
      company: 'People Tree',
      group: 'チョコ・フィリング',
      variant: 'ラム',
      name: 'フィリング（ラム）',
      price: 972,
      initialStock: 4,
      stock: 4,
      category: 'チョコレート',
      countryCode: 'PE',
      countryName: 'ペルー',
      region: '南アメリカ',
      story:
        '芳醇なラム酒クリームを閉じ込めた大人向けのフィリングチョコ。丁寧に育てられたフェアトレード原料を使用しています。',
      badges: ['fairtrade', 'organic'],
      imageDataUrl: makeIllustratedSvg('🍫', '#3B1D36', '#6D2E46', 'PEOPLE TREE', 'フィリング / ラム'),
      updatedAt: now,
    },

    // === People Tree: ミニチョコセット（種類別）===
    {
      id: 'pt-set-standard',
      jan: makeValidJan13('490000300001'),
      company: 'People Tree',
      group: 'チョコ・ミニチョコセット',
      variant: '定番アソート',
      name: 'ミニチョコセット（定番アソート）',
      price: 560,
      initialStock: 10,
      stock: 10,
      category: 'チョコレート',
      countryCode: 'BO',
      countryName: 'ボリビア',
      region: '南アメリカ',
      story:
        '人気の板チョコを食べやすいミニサイズで詰め合わせたセット。いろいろな味を試しながらフェアトレードの輪を広げられます。',
      badges: ['fairtrade', 'organic', 'no_child_labor'],
      imageDataUrl: makeIllustratedSvg('🎀', '#7C2D12', '#C2410C', 'PEOPLE TREE', 'ミニチョコ / 定番'),
      updatedAt: now,
    },
    {
      id: 'pt-set-fruit',
      jan: makeValidJan13('490000300002'),
      company: 'People Tree',
      group: 'チョコ・ミニチョコセット',
      variant: 'フルーツ＆ナッツ',
      name: 'ミニチョコセット（フルーツ＆ナッツ）',
      price: 560,
      initialStock: 5,
      stock: 5,
      category: 'チョコレート',
      countryCode: 'PE',
      countryName: 'ペルー',
      region: '南アメリカ',
      story:
        'レーズンやオレンジ、ナッツ系フレーバーを集めたミニチョコセット。お友だちとシェアするのにもぴったりです。',
      badges: ['fairtrade', 'organic'],
      imageDataUrl: makeIllustratedSvg('🍓', '#9D174D', '#DB2777', 'PEOPLE TREE', 'ミニチョコ / フルーツ'),
      updatedAt: now,
    },

    // === People Tree: コーヒー・マンゴー ===
    {
      id: 'pt-coffee-laos',
      jan: makeValidJan13('490000400001'),
      company: 'People Tree',
      group: 'コーヒー・紅茶',
      variant: 'ラオス 160g',
      name: 'フェアトレードコーヒー ラオス 160g',
      price: 1188,
      initialStock: 3,
      stock: 3,
      category: 'コーヒー・食品',
      countryCode: 'LA',
      countryName: 'ラオス',
      region: '東南アジア',
      story:
        'ラオス南部の高原で森林と共生しながら無農薬栽培されたコーヒー豆。豊かな香りとすっきりとした後味で、農村の暮らしを支えます。',
      badges: ['fairtrade', 'organic', 'eco_friendly'],
      imageDataUrl: makeIllustratedSvg('☕', '#292524', '#57534E', 'PEOPLE TREE', 'ラオスコーヒー 160g'),
      updatedAt: now,
    },
    {
      id: 'pt-mango-ph',
      jan: makeValidJan13('490000500001'),
      company: 'People Tree',
      group: 'ドライマンゴー・食品',
      variant: 'プチパック',
      name: 'フェアトレード ドライマンゴー',
      price: 259,
      initialStock: 20,
      stock: 20,
      category: 'コーヒー・食品',
      countryCode: 'PH',
      countryName: 'フィリピン',
      region: '東南アジア',
      story:
        'フィリピン産完熟マンゴーのおいしさをぎゅっと凝縮。現地の生産者・加工スタッフの雇用創出と子どもたちの進学支援に役立っています。',
      badges: ['fairtrade', 'direct_trade', 'additive_free'],
      imageDataUrl: makeIllustratedSvg('🥭', '#D97706', '#F59E0B', 'PEOPLE TREE', 'ドライマンゴー'),
      updatedAt: now,
    },

    // === シャプラニール（商品番号付きクラフト雑貨）===
    {
      id: 'sn-8303',
      jan: makeValidJan13('490000908303'),
      productCode: '8303',
      company: 'シャプラニール',
      group: 'ジュートバッグ',
      variant: 'ねこ',
      name: 'ジュートバッグ（ねこ）',
      price: 1300,
      initialStock: 1,
      stock: 1,
      category: 'バッグ・ポーチ',
      countryCode: 'BD',
      countryName: 'バングラデシュ',
      region: '南アジア',
      story:
        'バングラデシュ特産の天然素材ジュート（黄麻）を使い、女性職人たちが一つひとつ手作業で仕立てたバッグ。女性の自立と収入向上を支えます。（※在庫1点テスト用）',
      badges: ['women_empowerment', 'handmade', 'eco_friendly'],
      imageDataUrl: makeIllustratedSvg('🐱', '#0F766E', '#14B8A6', 'SHAPLA NEER #8303', 'ジュートバッグ ねこ'),
      updatedAt: now,
    },
    {
      id: 'sn-39141',
      jan: makeValidJan13('490000939141'),
      productCode: '39141',
      company: 'シャプラニール',
      group: 'フェルト雑貨',
      variant: 'ブルー',
      name: 'フェルトのイエティポーチ（ブルー）',
      price: 1700,
      initialStock: 2,
      stock: 2,
      category: 'フェルト・マスコット',
      countryCode: 'NP',
      countryName: 'ネパール',
      region: '南アジア',
      story:
        'ネパールの職人さんが羊毛を手で丸めてフェルト化したユーモラスなイエティポーチ。手仕事に対する公正な対価が地域の暮らしを守ります。',
      badges: ['women_empowerment', 'handmade'],
      imageDataUrl: makeIllustratedSvg('🧶', '#1D4ED8', '#3B82F6', 'SHAPLA NEER #39141', 'イエティポーチ ブルー'),
      updatedAt: now,
    },
    {
      id: 'sn-15123',
      jan: makeValidJan13('490000915123'),
      productCode: '15123',
      company: 'シャプラニール',
      group: 'フェルト雑貨',
      variant: 'イエティ 白',
      name: 'フェルトマスコット（イエティ 白）',
      price: 1000,
      initialStock: 4,
      stock: 4,
      category: 'フェルト・マスコット',
      countryCode: 'NP',
      countryName: 'ネパール',
      region: '南アジア',
      story:
        'ネパールで一つひとつ表情豊かに手作りされたフェルトマスコット。昨年のバザーでも大人気だった一点ものの味わいが魅力です。',
      badges: ['women_empowerment', 'handmade'],
      imageDataUrl: makeIllustratedSvg('⛄', '#334155', '#64748B', 'SHAPLA NEER #15123', 'イエティ 白'),
      updatedAt: now,
    },
  ];
}
