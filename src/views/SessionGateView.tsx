import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  FileSpreadsheet,
  KeyRound,
  Lock,
  Monitor,
  QrCode,
  RefreshCw,
  ScanBarcode,
  ShieldCheck,
  ShoppingCart,
  Smartphone,
  Unlock,
  Wifi,
} from 'lucide-react';
import type { AppMode, SessionRole, SessionSyncPayload } from '../types';
import type { PosStore } from '../hooks/usePosStore';
import { BarcodeScanner } from '../components/BarcodeScanner';
import {
  computeSessionPassHash,
  decryptSessionPayload,
  generatePin4,
  isValidPin4,
  normalizePin4,
} from '../utils/sessionCrypto';
import {
  GAS_SCRIPT_SOURCE,
  getSheetWriteKey,
  pingSpreadsheet,
  verifySessionWithSpreadsheet,
} from '../utils/sheets';
import {
  parsePairingInput,
  PosSyncClient,
  type ClientRole,
} from '../utils/sync';

interface SessionGateViewProps {
  store: PosStore;
  initialTab?: 'start' | 'join';
  initialCode4?: string;
  initialJoinMode?: AppMode;
  onUnlocked: (targetMode: AppMode, opts?: { autoStartHost?: boolean; roomCode?: string }) => void;
}

type JoinRoleChoice = 'scanner' | 'customer' | 'dashboard' | 'register';

function mapModeToJoinRole(mode?: AppMode): JoinRoleChoice {
  if (mode === 'scanner' || mode === 'customer' || mode === 'dashboard' || mode === 'register') {
    return mode;
  }
  return 'scanner';
}

export function SessionGateView({
  store,
  initialTab = 'start',
  initialCode4 = '',
  initialJoinMode,
  onUnlocked,
}: SessionGateViewProps) {
  const [tab, setTab] = useState<'start' | 'join'>(initialCode4 ? 'join' : initialTab);

  // Quick unlock for saved session on this device
  const [unlockPass, setUnlockPass] = useState('');
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [unlockBusy, setUnlockBusy] = useState(false);

  // Tab A: Start New Session (Host)
  const [startCode4, setStartCode4] = useState<string>(() =>
    isValidPin4(store.roomCode) ? store.roomCode : generatePin4()
  );
  const [startPass, setStartPass] = useState('');
  const [startPassConfirm, setStartPassConfirm] = useState('');
  const [showStartPass, setShowStartPass] = useState(false);
  const [bazaarNameDraft, setBazaarNameDraft] = useState(store.settings.bazaarName);
  const [linkSheet, setLinkSheet] = useState<boolean>(
    Boolean(store.settings.spreadsheet.webAppUrl.trim())
  );
  const [sheetUrl, setSheetUrl] = useState(store.settings.spreadsheet.webAppUrl);
  const [writeKey, setWriteKey] = useState(() =>
    getSheetWriteKey(store.settings.spreadsheet.webAppUrl)
  );
  const [showGasHelp, setShowGasHelp] = useState(false);
  const [gasCopied, setGasCopied] = useState(false);
  const [sheetPingMsg, setSheetPingMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [sheetTesting, setSheetTesting] = useState(false);
  const [startBusy, setStartBusy] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [openAsHostRegister, setOpenAsHostRegister] = useState(true);

  // Tab B: Join & Sync with 4-digit Code + Password
  const [joinCode4, setJoinCode4] = useState<string>(() => normalizePin4(initialCode4));
  const [joinPass, setJoinPass] = useState('');
  const [showJoinPass, setShowJoinPass] = useState(false);
  const [joinRole, setJoinRole] = useState<JoinRoleChoice>(() => mapModeToJoinRole(initialJoinMode));
  const [requestWriteSync, setRequestWriteSync] = useState(true);
  const [qrScanOpen, setQrScanOpen] = useState(false);
  const [joinBusy, setJoinBusy] = useState(false);
  const [joinStatusText, setJoinStatusText] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);

  // Optional direct spreadsheet join (when host is offline)
  const [showDirectSheetJoin, setShowDirectSheetJoin] = useState(false);
  const [directSheetUrl, setDirectSheetUrl] = useState(store.settings.spreadsheet.webAppUrl);
  const [directWriteKey, setDirectWriteKey] = useState(() =>
    getSheetWriteKey(store.settings.spreadsheet.webAppUrl)
  );

  const activeJoinClientRef = useRef<PosSyncClient | null>(null);
  const joinTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      activeJoinClientRef.current?.disconnect();
      if (joinTimeoutRef.current !== null) clearTimeout(joinTimeoutRef.current);
    };
  }, []);

  const handleUnlockSaved = async (e: React.FormEvent) => {
    e.preventDefault();
    setUnlockError(null);
    setUnlockBusy(true);
    const res = await store.unlockSavedSession(unlockPass);
    setUnlockBusy(false);
    if (!res.ok) {
      setUnlockError(res.error ?? 'ロック解除に失敗しました');
      return;
    }
    const savedRole = store.session?.role;
    if (savedRole === 'scanner' || savedRole === 'customer' || savedRole === 'dashboard') {
      onUnlocked(savedRole, { roomCode: store.session?.code4 });
    } else {
      onUnlocked('home', { roomCode: store.session?.code4 });
    }
  };

  const handleCopyGas = async () => {
    try {
      await navigator.clipboard.writeText(GAS_SCRIPT_SOURCE);
      setGasCopied(true);
      setTimeout(() => setGasCopied(false), 2000);
    } catch {
      setShowGasHelp(true);
    }
  };

  const handleTestSheet = async () => {
    setSheetTesting(true);
    setSheetPingMsg(null);
    const res = await pingSpreadsheet(sheetUrl.trim(), writeKey.trim());
    setSheetTesting(false);
    if (res.ok) {
      setSheetPingMsg({
        ok: true,
        text: `接続OK：「${res.spreadsheetName}」${
          writeKey.trim() ? '（書き込み権限確認済）' : '（閲覧のみ・書き込みにはキー入力が必要）'
        }`,
      });
    } else {
      setSheetPingMsg({ ok: false, text: res.error ?? '接続に失敗しました' });
    }
  };

  const handleStartNew = async (e: React.FormEvent) => {
    e.preventDefault();
    setStartError(null);

    const code4 = normalizePin4(startCode4);
    if (!isValidPin4(code4)) {
      setStartError('4桁の数字コード（0000〜9999）を入力してください。');
      return;
    }
    if (startPass.trim().length < 4) {
      setStartError('パスワードは4文字以上で入力してください。');
      return;
    }
    if (startPass !== startPassConfirm) {
      setStartError('確認用パスワードが一致していません。');
      return;
    }
    if (linkSheet && !sheetUrl.trim()) {
      setStartError(
        'スプレッドシートを紐付ける場合は Apps Script URL を入力してください（あとから設定する場合はチェックを外してください）。'
      );
      return;
    }

    setStartBusy(true);
    const res = await store.startNewSession({
      code4,
      password: startPass.trim(),
      bazaarName: bazaarNameDraft.trim(),
      sheetUrl: sheetUrl.trim(),
      writeKey: writeKey.trim(),
      linkSpreadsheet: linkSheet,
    });
    setStartBusy(false);

    if (!res.ok) {
      setStartError(res.error ?? 'セッションの開始に失敗しました。');
      return;
    }

    if (openAsHostRegister) {
      onUnlocked('register', { autoStartHost: true, roomCode: code4 });
    } else {
      onUnlocked('home', { roomCode: code4 });
    }
  };

  const cleanupJoinClient = () => {
    if (joinTimeoutRef.current !== null) {
      clearTimeout(joinTimeoutRef.current);
      joinTimeoutRef.current = null;
    }
    activeJoinClientRef.current?.disconnect();
    activeJoinClientRef.current = null;
  };

  const handleJoinViaHost = async (e: React.FormEvent) => {
    e.preventDefault();
    setJoinError(null);
    setJoinStatusText(null);

    const code4 = normalizePin4(joinCode4);
    if (!isValidPin4(code4)) {
      setJoinError('4桁の数字コードを入力してください。');
      return;
    }
    const password = joinPass.trim();
    if (!password) {
      setJoinError('パスワードを入力してください。');
      return;
    }

    cleanupJoinClient();
    setJoinBusy(true);
    setJoinStatusText(`コード「${code4}」の親機レジへ認証・同期中...`);

    const authHash = await computeSessionPassHash(code4, password);
    const roleForWire: ClientRole = joinRole;

    const client = new PosSyncClient(
      code4,
      roleForWire,
      `${roleForWire === 'scanner' ? 'スマホスキャナー' : roleForWire === 'customer' ? 'お客さん画面' : roleForWire === 'dashboard' ? 'ライブモニター' : 'サブレジ'}`,
      {
        onStatusChange: (st, _tr, err) => {
          if (st === 'connecting' && err) {
            setJoinStatusText(err);
          }
        },
        onAuthFailed: (reason) => {
          cleanupJoinClient();
          setJoinBusy(false);
          setJoinStatusText(null);
          setJoinError(reason);
        },
        onWelcome: async (info) => {
          cleanupJoinClient();
          setJoinStatusText('認証成功！スプレッドシート設定と商品データを同期中...');

          let syncedPayload: SessionSyncPayload | undefined;
          if (info.encryptedSession) {
            const decrypted = await decryptSessionPayload<SessionSyncPayload>(
              code4,
              password,
              info.encryptedSession
            );
            if (decrypted) {
              syncedPayload = decrypted;
            }
          }

          const joined = await store.joinSyncedSession({
            code4,
            password,
            role: joinRole as SessionRole,
            syncedPayload,
          });

          setJoinBusy(false);
          setJoinStatusText(null);

          if (!joined.ok) {
            setJoinError(joined.error ?? '同期処理に失敗しました。');
            return;
          }

          onUnlocked(joinRole, { roomCode: code4 });
        },
      },
      {
        authHash,
        requestWriteAccess: joinRole === 'register' && requestWriteSync,
      }
    );

    activeJoinClientRef.current = client;
    client.connect();

    joinTimeoutRef.current = window.setTimeout(() => {
      cleanupJoinClient();
      setJoinBusy(false);
      setJoinStatusText(null);
      setJoinError(
        `コード「${code4}」の親機レジから応答がありません。親機側で「連携親機（レジ画面）」が開いているか確認するか、下の「スプレッドシートから直接同期」をご利用ください。`
      );
      setShowDirectSheetJoin(true);
    }, 12000);
  };

  const handleJoinViaSpreadsheet = async () => {
    setJoinError(null);
    const code4 = normalizePin4(joinCode4);
    if (!isValidPin4(code4)) {
      setJoinError('4桁の数字コードを入力してください。');
      return;
    }
    const password = joinPass.trim();
    if (!password) {
      setJoinError('パスワードを入力してください。');
      return;
    }
    const url = directSheetUrl.trim();
    if (!url) {
      setJoinError('スプレッドシートの Apps Script URL を入力してください。');
      return;
    }

    setJoinBusy(true);
    setJoinStatusText('スプレッドシートで4桁コードとパスワードを照合中...');
    const passHash = await computeSessionPassHash(code4, password);
    const verified = await verifySessionWithSpreadsheet(url, { code4, passHash });

    if (!verified.ok) {
      setJoinBusy(false);
      setJoinStatusText(null);
      setJoinError(verified.error ?? 'スプレッドシートでの認証に失敗しました。');
      return;
    }

    // If joining as register with a write key, verify write key too
    if (joinRole === 'register' && directWriteKey.trim()) {
      const ping = await pingSpreadsheet(url, directWriteKey.trim());
      if (!ping.ok) {
        setJoinBusy(false);
        setJoinStatusText(null);
        setJoinError(ping.error ?? '書き込みキーが一致しません。');
        return;
      }
    }

    const joined = await store.joinSyncedSession({
      code4,
      password,
      role: joinRole as SessionRole,
      directSheetUrl: url,
      directWriteKey: joinRole === 'register' ? directWriteKey.trim() : undefined,
      spreadsheetTitle: verified.spreadsheetName,
      initialProducts: verified.products,
      syncedPayload: verified.bazaarName
        ? {
            code4,
            bazaarName: verified.bazaarName,
            subtitle: store.settings.subtitle,
            welcomeMessage: store.settings.welcomeMessage,
            spreadsheetUrl: url,
            spreadsheetTitle: verified.spreadsheetName,
            spreadsheetEnabled: true,
          }
        : undefined,
    });

    setJoinBusy(false);
    setJoinStatusText(null);

    if (!joined.ok) {
      setJoinError(joined.error ?? '同期開始に失敗しました。');
      return;
    }
    onUnlocked(joinRole, { roomCode: code4 });
  };

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900">
      {/* System Top Bar */}
      <header className="border-b border-slate-800 bg-slate-900 text-white">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-600 text-white">
              <ScanBarcode className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-black tracking-tight sm:text-lg">
                  フェアトレードバザー POS
                </h1>
                <span className="inline-flex items-center gap-1 rounded bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                  <ShieldCheck className="h-3 w-3" />
                  コード・パスワード保護
                </span>
              </div>
              <p className="text-xs text-slate-400">
                4桁の数字コードとパスワードで端末・スプレッドシートを同期して開始します
              </p>
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-5 px-4 py-6">
        {/* Quick Resume Card if this device already has a saved session */}
        {store.session && (
          <form
            onSubmit={handleUnlockSaved}
            className="rounded-xl border-2 border-emerald-700 bg-white p-4 shadow-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Unlock className="h-4 w-4 text-emerald-700" />
                <span className="text-sm font-black text-slate-900">
                  前回のセッションを再開（コード：
                  <span className="font-mono text-emerald-700">{store.session.code4}</span>）
                </span>
              </div>
              {store.session.spreadsheetLinked && (
                <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                  <FileSpreadsheet className="h-3 w-3" />
                  {store.session.spreadsheetTitle || 'スプレッドシート紐付け済'}
                </span>
              )}
            </div>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <input
                type="password"
                autoComplete="current-password"
                value={unlockPass}
                onChange={(e) => setUnlockPass(e.target.value)}
                placeholder="設定したパスワードを入力して再開"
                className="flex-1 rounded-lg border border-slate-300 bg-slate-50 px-3.5 py-2.5 text-sm font-bold text-slate-900 outline-none focus:border-emerald-700"
              />
              <button
                type="submit"
                disabled={unlockBusy || !unlockPass.trim()}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-700 px-5 py-2.5 text-sm font-black text-white hover:bg-emerald-800 disabled:opacity-40"
              >
                ロック解除して再開
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
            {unlockError && (
              <p className="mt-2 text-xs font-bold text-red-600">{unlockError}</p>
            )}
          </form>
        )}

        {/* Mode Switch Tabs */}
        <div className="overflow-hidden rounded-2xl border border-slate-300 bg-white shadow-sm">
          <div className="grid grid-cols-2 border-b border-slate-200 bg-slate-50 text-sm font-black">
            <button
              type="button"
              onClick={() => {
                cleanupJoinClient();
                setJoinBusy(false);
                setTab('start');
              }}
              className={`flex items-center justify-center gap-2 border-b-2 px-4 py-3.5 transition ${
                tab === 'start'
                  ? 'border-slate-900 bg-white text-slate-900'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <Lock className="h-4 w-4 text-emerald-700" />
              <span>新しく開始する（親機）</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('join')}
              className={`flex items-center justify-center gap-2 border-b-2 px-4 py-3.5 transition ${
                tab === 'join'
                  ? 'border-slate-900 bg-white text-slate-900'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <Wifi className="h-4 w-4 text-sky-700" />
              <span>4桁コードで同期して参加</span>
            </button>
          </div>

          {/* ================= TAB A: START NEW SESSION ================= */}
          {tab === 'start' && (
            <form onSubmit={handleStartNew} className="space-y-5 p-5 sm:p-6">
              {startError && (
                <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-xs font-bold text-red-800">
                  {startError}
                </div>
              )}

              {/* Step 1: 4-Digit Numeric Code */}
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="flex items-center justify-between text-xs font-black text-slate-700">
                    <span>1. 4桁の数字コード（必須）</span>
                    <button
                      type="button"
                      onClick={() => setStartCode4(generatePin4())}
                      className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 hover:underline"
                    >
                      <RefreshCw className="h-3 w-3" />
                      ランダム生成
                    </button>
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={4}
                    required
                    value={startCode4}
                    onChange={(e) => setStartCode4(normalizePin4(e.target.value))}
                    placeholder="0000"
                    className="mt-1.5 w-full rounded-xl border-2 border-slate-300 bg-slate-50 px-4 py-3 text-center font-mono text-3xl font-black tracking-[0.35em] text-slate-900 outline-none focus:border-slate-900 focus:bg-white"
                  />
                  <p className="mt-1 text-[11px] text-slate-500">
                    スマホ・Chromebookと同期するときに使う4桁の番号です
                  </p>
                </div>

                <div>
                  <label className="text-xs font-black text-slate-700">バザー名（表示名）</label>
                  <input
                    type="text"
                    value={bazaarNameDraft}
                    onChange={(e) => setBazaarNameDraft(e.target.value)}
                    placeholder="学校フェアトレードバザー"
                    className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-3 text-sm font-bold text-slate-900 outline-none focus:border-slate-900"
                  />
                  <p className="mt-1 text-[11px] text-slate-500">
                    同期したお客さん画面やスプレッドシートにも共有されます
                  </p>
                </div>
              </div>

              {/* Step 2: Password Protection */}
              <div className="rounded-xl border border-slate-300 bg-slate-50 p-4">
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-1.5 text-xs font-black text-slate-800">
                    <KeyRound className="h-4 w-4 text-emerald-700" />
                    2. 同期パスワードを設定（必須・4文字以上）
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowStartPass((v) => !v)}
                    className="inline-flex items-center gap-1 text-xs font-bold text-slate-600 hover:text-slate-900"
                  >
                    {showStartPass ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    {showStartPass ? '隠す' : '表示'}
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-slate-600">
                  このパスワードを知っている担当者・端末だけが4桁コードへ同期・接続できます。スプレッドシート設定も暗号化して安全に同期されます。
                </p>
                <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
                  <input
                    type={showStartPass ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    minLength={4}
                    value={startPass}
                    onChange={(e) => setStartPass(e.target.value)}
                    placeholder="パスワード（4文字以上）"
                    className="rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-bold text-slate-900 outline-none focus:border-slate-900"
                  />
                  <input
                    type={showStartPass ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    minLength={4}
                    value={startPassConfirm}
                    onChange={(e) => setStartPassConfirm(e.target.value)}
                    placeholder="パスワード（確認用にもう一度）"
                    className="rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-bold text-slate-900 outline-none focus:border-slate-900"
                  />
                </div>
              </div>

              {/* Step 3: Spreadsheet Linking */}
              <div className="rounded-xl border border-emerald-300 bg-emerald-50/50 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-xs font-black text-emerald-950">
                    <input
                      type="checkbox"
                      checked={linkSheet}
                      onChange={(e) => setLinkSheet(e.target.checked)}
                      className="h-4 w-4 accent-emerald-700"
                    />
                    <FileSpreadsheet className="h-4 w-4 text-emerald-700" />
                    3. Googleスプレッドシートを紐付けてリアルタイム同期する
                  </label>
                  <button
                    type="button"
                    onClick={handleCopyGas}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-700 bg-white px-2.5 py-1 text-[11px] font-bold text-emerald-900 hover:bg-emerald-50"
                  >
                    {gasCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    {gasCopied ? 'コピー済' : 'GASコードをコピー'}
                  </button>
                </div>

                {linkSheet ? (
                  <div className="mt-3 space-y-2.5">
                    <div>
                      <label className="text-[11px] font-bold text-slate-700">
                        Apps Script ウェブアプリURL
                      </label>
                      <div className="mt-1 flex flex-col gap-2 sm:flex-row">
                        <input
                          type="url"
                          value={sheetUrl}
                          onChange={(e) => {
                            setSheetUrl(e.target.value);
                            setWriteKey(getSheetWriteKey(e.target.value));
                            setSheetPingMsg(null);
                          }}
                          placeholder="https://script.google.com/macros/s/AKfycb.../exec"
                          className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900"
                        />
                        <button
                          type="button"
                          disabled={sheetTesting || !sheetUrl.trim()}
                          onClick={handleTestSheet}
                          className="inline-flex items-center justify-center gap-1 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-40"
                        >
                          <RefreshCw className={`h-3.5 w-3.5 ${sheetTesting ? 'animate-spin' : ''}`} />
                          接続テスト
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="text-[11px] font-bold text-slate-700">
                        レジ書き込みキー（Apps Script スクリプトプロパティの POS_WRITE_KEY）
                      </label>
                      <input
                        type="password"
                        autoComplete="off"
                        value={writeKey}
                        onChange={(e) => setWriteKey(e.target.value)}
                        placeholder="レジ端末から売上・在庫を書き込む場合は入力（閲覧のみなら空欄）"
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900"
                      />
                    </div>

                    {sheetPingMsg && (
                      <div
                        className={`rounded-lg border px-3 py-2 text-xs font-bold ${
                          sheetPingMsg.ok
                            ? 'border-emerald-400 bg-emerald-100/70 text-emerald-950'
                            : 'border-red-300 bg-red-50 text-red-800'
                        }`}
                      >
                        {sheetPingMsg.text}
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() => setShowGasHelp((v) => !v)}
                      className="text-[11px] font-bold text-emerald-800 underline"
                    >
                      {showGasHelp ? 'スプレッドシート準備手順を閉じる' : 'はじめてスプレッドシートを準備する手順を見る'}
                    </button>

                    {showGasHelp && (
                      <ol className="space-y-1 rounded-lg border border-emerald-200 bg-white p-3 text-[11px] leading-relaxed text-slate-700">
                        <li>1. 連携したいGoogleスプレッドシートを開き「拡張機能 → Apps Script」を開く</li>
                        <li>2. 上の「GASコードをコピー」で貼り付けて保存する</li>
                        <li>3. 左メニュー「プロジェクトの設定」→「スクリプト プロパティ」に <code className="rounded bg-slate-100 px-1 font-bold">POS_WRITE_KEY</code> を追加して任意の長いパスワードを保存</li>
                        <li>4. 「デプロイ → 新しいデプロイ（ウェブアプリ / アクセスできるユーザー: 全員）」で発行された URL を上欄に貼る</li>
                      </ol>
                    )}
                  </div>
                ) : (
                  <p className="mt-2 text-[11px] text-slate-600">
                    スプレッドシート未接続のままローカルで開始します（開始後も「管理 → スプレッドシート連携」からいつでも紐付け可能です）。
                  </p>
                )}
              </div>

              {/* Launch Option & Primary CTA */}
              <div className="space-y-3 border-t border-slate-200 pt-4">
                <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700">
                  <input
                    type="checkbox"
                    checked={openAsHostRegister}
                    onChange={(e) => setOpenAsHostRegister(e.target.checked)}
                    className="h-4 w-4 accent-emerald-700"
                  />
                  開始後すぐに「連携親機（レジ画面）」を開き、スマホ・Chromebookの同期を受け付ける
                </label>

                <button
                  type="submit"
                  disabled={startBusy}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 py-3.5 text-base font-black text-white shadow-sm transition hover:bg-emerald-800 disabled:opacity-50"
                >
                  {startBusy ? (
                    <>
                      <RefreshCw className="h-5 w-5 animate-spin" />
                      スプレッドシート紐付け・開始処理中...
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-5 w-5" />
                      コード「{startCode4 || '----'}」でバザーを開始する
                    </>
                  )}
                </button>
              </div>
            </form>
          )}

          {/* ================= TAB B: JOIN & SYNC EXISTING SESSION ================= */}
          {tab === 'join' && (
            <div className="space-y-5 p-5 sm:p-6">
              {joinError && (
                <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-xs font-bold text-red-800">
                  {joinError}
                </div>
              )}

              {joinStatusText && (
                <div className="flex items-center gap-2 rounded-lg border border-sky-300 bg-sky-50 px-4 py-3 text-xs font-bold text-sky-950">
                  <RefreshCw className="h-4 w-4 shrink-0 animate-spin text-sky-700" />
                  <span>{joinStatusText}</span>
                </div>
              )}

              {qrScanOpen ? (
                <div className="space-y-2">
                  <BarcodeScanner
                    mode="qr"
                    active={qrScanOpen}
                    onDetected={(raw) => {
                      const parsed = parsePairingInput(raw);
                      if (parsed?.room) {
                        setJoinCode4(normalizePin4(parsed.room));
                        if (parsed.mode) setJoinRole(parsed.mode);
                        setQrScanOpen(false);
                      }
                    }}
                    overlayMessage="親機レジのQRコードをかざすと4桁コードが自動入力されます"
                  />
                  <button
                    type="button"
                    onClick={() => setQrScanOpen(false)}
                    className="w-full rounded-lg bg-slate-200 py-2 text-xs font-bold text-slate-800"
                  >
                    手入力に戻る
                  </button>
                </div>
              ) : (
                <form onSubmit={handleJoinViaHost} className="space-y-4">
                  {/* 4-digit Code + Password */}
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <div className="flex items-center justify-between">
                        <label className="text-xs font-black text-slate-700">
                          4桁の数字コード
                        </label>
                        <button
                          type="button"
                          onClick={() => setQrScanOpen(true)}
                          className="inline-flex items-center gap-1 text-[11px] font-bold text-sky-700 hover:underline"
                        >
                          <QrCode className="h-3.5 w-3.5" />
                          QRから読取
                        </button>
                      </div>
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={4}
                        required
                        value={joinCode4}
                        onChange={(e) => setJoinCode4(normalizePin4(e.target.value))}
                        placeholder="0000"
                        className="mt-1.5 w-full rounded-xl border-2 border-slate-300 bg-slate-50 px-4 py-3 text-center font-mono text-3xl font-black tracking-[0.35em] text-slate-900 outline-none focus:border-slate-900 focus:bg-white"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between">
                        <label className="text-xs font-black text-slate-700">パスワード</label>
                        <button
                          type="button"
                          onClick={() => setShowJoinPass((v) => !v)}
                          className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-600"
                        >
                          {showJoinPass ? (
                            <EyeOff className="h-3.5 w-3.5" />
                          ) : (
                            <Eye className="h-3.5 w-3.5" />
                          )}
                          {showJoinPass ? '隠す' : '表示'}
                        </button>
                      </div>
                      <input
                        type={showJoinPass ? 'text' : 'password'}
                        autoComplete="current-password"
                        required
                        value={joinPass}
                        onChange={(e) => setJoinPass(e.target.value)}
                        placeholder="親機で設定したパスワード"
                        className="mt-1.5 w-full rounded-xl border-2 border-slate-300 bg-white px-3.5 py-3.5 text-base font-bold text-slate-900 outline-none focus:border-slate-900"
                      />
                    </div>
                  </div>

                  {/* Target Role Selection */}
                  <div>
                    <label className="text-xs font-black text-slate-700">
                      この端末の使い方を選択
                    </label>
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      {(
                        [
                          {
                            id: 'scanner',
                            label: 'ハンドスキャナー',
                            sub: 'スマホでバーコード読取',
                            icon: Smartphone,
                          },
                          {
                            id: 'customer',
                            label: 'お客さん向け画面',
                            sub: 'Chromebook等に金額・産地表示',
                            icon: Monitor,
                          },
                          {
                            id: 'dashboard',
                            label: '販売状況モニター',
                            sub: '売上・在庫を閲覧専用で確認',
                            icon: Activity,
                          },
                          {
                            id: 'register',
                            label: '2台目のレジ・管理',
                            sub: 'スプレッドシート紐付けを同期',
                            icon: ShoppingCart,
                          },
                        ] as const
                      ).map(({ id, label, sub, icon: Icon }) => {
                        const active = joinRole === id;
                        return (
                          <button
                            key={id}
                            type="button"
                            onClick={() => setJoinRole(id)}
                            className={`flex items-start gap-2.5 rounded-xl border-2 p-3 text-left transition ${
                              active
                                ? 'border-slate-900 bg-slate-900 text-white'
                                : 'border-slate-200 bg-slate-50 text-slate-800 hover:border-slate-400'
                            }`}
                          >
                            <Icon
                              className={`mt-0.5 h-4 w-4 shrink-0 ${
                                active ? 'text-emerald-400' : 'text-slate-600'
                              }`}
                            />
                            <div>
                              <div className="text-xs font-black">{label}</div>
                              <div
                                className={`text-[10px] ${
                                  active ? 'text-slate-300' : 'text-slate-500'
                                }`}
                              >
                                {sub}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    {joinRole === 'register' && (
                      <label className="mt-2.5 inline-flex items-center gap-2 text-xs font-bold text-slate-700">
                        <input
                          type="checkbox"
                          checked={requestWriteSync}
                          onChange={(e) => setRequestWriteSync(e.target.checked)}
                          className="h-4 w-4 accent-emerald-700"
                        />
                        親機からスプレッドシート書き込みキーも暗号化して同期する（2台目レジ用）
                      </label>
                    )}
                  </div>

                  <button
                    type="submit"
                    disabled={joinBusy || joinCode4.length !== 4 || !joinPass.trim()}
                    className="flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 py-3.5 text-base font-black text-white shadow-sm transition hover:bg-slate-800 disabled:opacity-40"
                  >
                    {joinBusy ? (
                      <>
                        <RefreshCw className="h-5 w-5 animate-spin" />
                        認証・同期中...
                      </>
                    ) : (
                      <>
                        <Wifi className="h-5 w-5 text-emerald-400" />
                        親機と同期して使い始める
                      </>
                    )}
                  </button>
                </form>
              )}

              {/* Direct Spreadsheet Auth Fallback (when host register isn't open) */}
              <div className="border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setShowDirectSheetJoin((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-800 hover:underline"
                >
                  <FileSpreadsheet className="h-4 w-4" />
                  {showDirectSheetJoin
                    ? 'スプレッドシート直接同期を閉じる'
                    : '親機が閉じているとき：スプレッドシートURLから直接認証・同期する'}
                </button>

                {showDirectSheetJoin && (
                  <div className="mt-3 space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <p className="text-[11px] leading-relaxed text-slate-600">
                      親機から紐付け済みのGoogleスプレッドシートURLを入力すると、上の4桁コード・パスワードでスプレッドシートと直接照合し、商品と販売状況を同期して開始できます。
                    </p>
                    <input
                      type="url"
                      value={directSheetUrl}
                      onChange={(e) => setDirectSheetUrl(e.target.value)}
                      placeholder="https://script.google.com/macros/s/AKfycb.../exec"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs"
                    />
                    {joinRole === 'register' && (
                      <input
                        type="password"
                        autoComplete="off"
                        value={directWriteKey}
                        onChange={(e) => setDirectWriteKey(e.target.value)}
                        placeholder="レジ書き込みキー（POS_WRITE_KEY・書き込みが必要な場合）"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs"
                      />
                    )}
                    <button
                      type="button"
                      disabled={
                        joinBusy ||
                        joinCode4.length !== 4 ||
                        !joinPass.trim() ||
                        !directSheetUrl.trim()
                      }
                      onClick={handleJoinViaSpreadsheet}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-700 py-2.5 text-xs font-black text-white hover:bg-emerald-800 disabled:opacity-40"
                    >
                      <FileSpreadsheet className="h-4 w-4" />
                      スプレッドシートで認証・同期して開始
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
