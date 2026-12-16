import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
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
import { PROJECT_CONFIG } from '../data/projectConfig';
import { SINGLE_WORKSPACE_ID } from '../utils/db';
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
import { parsePairingInput, PosSyncClient, type ClientRole } from '../utils/sync';

interface SessionGateViewProps {
  store: PosStore;
  initialTab?: 'start' | 'join';
  initialCode4?: string;
  initialChannelId?: string;
  initialJoinMode?: AppMode;
  onUnlocked: (
    targetMode: AppMode,
    opts?: { autoStartHost?: boolean; roomCode?: string; channelId?: string }
  ) => void;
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
  initialChannelId,
  initialJoinMode,
  onUnlocked,
}: SessionGateViewProps) {
  const hasSavedSession = Boolean(store.session);
  const [tab, setTab] = useState<'start' | 'join'>(initialCode4 ? 'join' : initialTab);
  const [showSetupPanel, setShowSetupPanel] = useState<boolean>(
    !hasSavedSession || Boolean(initialCode4)
  );

  // Quick password login for the single saved session on this device
  const [unlockPass, setUnlockPass] = useState('');
  const [showUnlockPass, setShowUnlockPass] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [unlockBusy, setUnlockBusy] = useState(false);

  // Tab A: Single-system initial setup & spreadsheet linking (Host)
  const [startCode4, setStartCode4] = useState<string>(
    () => store.session?.code4 || PROJECT_CONFIG.defaultCode4
  );
  const [startPass, setStartPass] = useState('');
  const [startPassConfirm, setStartPassConfirm] = useState('');
  const [separateAdminPass, setSeparateAdminPass] = useState(false);
  const [adminPass, setAdminPass] = useState('');
  const [showStartPass, setShowStartPass] = useState(false);
  const [bazaarNameDraft, setBazaarNameDraft] = useState(
    () => store.settings.bazaarName || PROJECT_CONFIG.projectName
  );
  const [registerIdDraft, setRegisterIdDraft] = useState(
    () => store.settings.registerId || PROJECT_CONFIG.defaultRegisterId
  );

  const [sheetDocUrl, setSheetDocUrl] = useState(
    () => store.settings.spreadsheet.spreadsheetDocUrl || PROJECT_CONFIG.spreadsheetDocUrl
  );
  const [sheetUrl, setSheetUrl] = useState(store.settings.spreadsheet.webAppUrl);
  const [writeKey, setWriteKey] = useState(() =>
    getSheetWriteKey(store.settings.spreadsheet.webAppUrl)
  );
  const [showGasHelp, setShowGasHelp] = useState(false);
  const [showSheetSetup, setShowSheetSetup] = useState(
    () => Boolean(store.settings.spreadsheet.webAppUrl)
  );
  const [gasCopied, setGasCopied] = useState(false);
  const [sheetPingMsg, setSheetPingMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [sheetTesting, setSheetTesting] = useState(false);
  const [startBusy, setStartBusy] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  // Tab B: Join & Sync from Smartphone / Chromebook / Sub-Register
  const [joinCode4, setJoinCode4] = useState<string>(() => normalizePin4(initialCode4));
  const [joinChannelId, setJoinChannelId] = useState<string | undefined>(initialChannelId);
  const [joinPass, setJoinPass] = useState('');
  const [showJoinPass, setShowJoinPass] = useState(false);
  const [joinRole, setJoinRole] = useState<JoinRoleChoice>(() =>
    mapModeToJoinRole(initialJoinMode)
  );
  const [requestWriteSync, setRequestWriteSync] = useState(false);
  const [qrScanOpen, setQrScanOpen] = useState(false);
  const [qrScanError, setQrScanError] = useState<string | null>(null);
  const [qrFlashState, setQrFlashState] = useState<'idle' | 'ok' | 'error'>('idle');
  const [joinBusy, setJoinBusy] = useState(false);
  const [joinStatusText, setJoinStatusText] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);

  // Optional direct spreadsheet join (when host is offline)
  const [showDirectSheetJoin, setShowDirectSheetJoin] = useState(false);
  const [directSheetUrl, setDirectSheetUrl] = useState(store.settings.spreadsheet.webAppUrl);
  const [directWriteKey, setDirectWriteKey] = useState('');

  const activeJoinClientRef = useRef<PosSyncClient | null>(null);
  const joinTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      activeJoinClientRef.current?.disconnect();
      if (joinTimeoutRef.current !== null) clearTimeout(joinTimeoutRef.current);
    };
  }, []);

  const templateDownloadUrl = `${import.meta.env.BASE_URL}templates/fairtrade-bazaar-pos-template.xlsx`;

  const handleUnlockSaved = async (e: React.FormEvent) => {
    e.preventDefault();
    setUnlockError(null);
    setUnlockBusy(true);
    const res = await store.unlockSavedSession(unlockPass, SINGLE_WORKSPACE_ID);
    setUnlockBusy(false);
    if (!res.ok) {
      setUnlockError(res.error ?? 'パスワードが正しくありません');
      return;
    }
    const role = store.session?.role;
    const code = store.session?.code4;
    if (role === 'scanner' || role === 'customer' || role === 'dashboard') {
      onUnlocked(role, { roomCode: code });
    } else {
      onUnlocked('home', {
        roomCode: code,
        autoStartHost: role === 'admin' || role === 'host',
      });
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
          writeKey.trim()
            ? '（書き込み権限確認済）'
            : '（閲覧のみ・書き込みにはキー入力が必要）'
        }`,
      });
    } else {
      setSheetPingMsg({ ok: false, text: res.error ?? '接続に失敗しました' });
    }
  };

  const handleStartSingleSystem = async (e: React.FormEvent) => {
    e.preventDefault();
    setStartError(null);

    const code4 = normalizePin4(startCode4);
    if (!isValidPin4(code4)) {
      setStartError('4桁の数字コード（0000〜9999）を入力してください。');
      return;
    }
    if (startPass.trim().length < 4) {
      setStartError('ログイン・同期パスワードは4文字以上で入力してください。');
      return;
    }
    if (startPass !== startPassConfirm) {
      setStartError('確認用パスワードが一致していません。');
      return;
    }
    if (separateAdminPass && adminPass.trim().length < 4) {
      setStartError('管理者パスワードは4文字以上で入力してください。');
      return;
    }

    const trimmedUrl = sheetUrl.trim();
    setStartBusy(true);
    const res = await store.startNewSession({
      code4,
      password: startPass.trim(),
      adminPassword: separateAdminPass ? adminPass.trim() : undefined,
      bazaarName: bazaarNameDraft.trim() || PROJECT_CONFIG.projectName,
      mode: 'production',
      registerId: registerIdDraft.trim() || PROJECT_CONFIG.defaultRegisterId,
      sheetUrl: trimmedUrl,
      spreadsheetDocUrl: sheetDocUrl.trim() || PROJECT_CONFIG.spreadsheetDocUrl,
      writeKey: writeKey.trim(),
      linkSpreadsheet: Boolean(trimmedUrl),
    });
    setStartBusy(false);

    if (!res.ok) {
      setStartError(res.error ?? 'ログイン設定に失敗しました。');
      return;
    }

    onUnlocked('home', { autoStartHost: true, roomCode: code4 });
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

    const authHash = await computeSessionPassHash(code4, password, 'join');
    const roleForWire: ClientRole = joinRole;

    const resetJoinTimeout = (ms: number) => {
      if (joinTimeoutRef.current !== null) clearTimeout(joinTimeoutRef.current);
      joinTimeoutRef.current = window.setTimeout(() => {
        cleanupJoinClient();
        setJoinBusy(false);
        setJoinStatusText(null);
        setJoinError(
          `コード「${code4}」の親機レジから応答がありません。親機側でログイン中か確認するか、下の「スプレッドシートから直接同期」をご利用ください。`
        );
        setShowDirectSheetJoin(true);
      }, ms);
    };

    const client = new PosSyncClient(
      code4,
      roleForWire,
      roleForWire === 'scanner'
        ? 'スマホスキャナー'
        : roleForWire === 'customer'
        ? 'お客さん画面'
        : roleForWire === 'dashboard'
        ? 'ライブモニター'
        : 'サブレジ端末',
      {
        onStatusChange: (st, _tr, err) => {
          if (st === 'connecting' && err) {
            setJoinStatusText(err);
          }
        },
        onApprovalPending: (msg) => {
          setJoinStatusText(msg);
          resetJoinTimeout(60000);
        },
        onAuthFailed: (reason) => {
          cleanupJoinClient();
          setJoinBusy(false);
          setJoinStatusText(null);
          setJoinError(reason);
        },
        onKicked: (reason) => {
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
              syncedPayload = { ...decrypted, workspaceId: SINGLE_WORKSPACE_ID };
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

          onUnlocked(joinRole === 'register' ? 'home' : joinRole, {
            roomCode: code4,
            channelId: syncedPayload?.channelId || info.channelId || joinChannelId,
          });
        },
      },
      {
        authHash,
        relaySecret: password,
        channelId: joinChannelId,
        requestWriteAccess: joinRole === 'register' && requestWriteSync,
      }
    );

    activeJoinClientRef.current = client;
    client.connect();
    resetJoinTimeout(14000);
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
    const passHash = await computeSessionPassHash(code4, password, 'join');
    const verified = await verifySessionWithSpreadsheet(url, {
      code4,
      passHash,
      role: joinRole as SessionRole,
    });

    if (!verified.ok) {
      setJoinBusy(false);
      setJoinStatusText(null);
      setJoinError(verified.error ?? 'スプレッドシートでの認証に失敗しました。');
      return;
    }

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
      sheetAuthToken: verified.authToken,
      spreadsheetTitle: verified.spreadsheetName,
      initialProducts: verified.products,
      syncedPayload: {
        operators: joinRole === 'register' ? verified.shiftOperators : undefined,
        workspaceId: SINGLE_WORKSPACE_ID,
        mode: 'production',
        channelId: passHash.slice(0, 12),
        code4,
        bazaarName: verified.bazaarName || store.settings.bazaarName,
        subtitle: store.settings.subtitle,
        welcomeMessage: store.settings.welcomeMessage,
        spreadsheetUrl: url,
        spreadsheetTitle: verified.spreadsheetName,
        spreadsheetEnabled: true,
        sheetAuthToken: verified.authToken,
      },
    });

    setJoinBusy(false);
    setJoinStatusText(null);

    if (!joined.ok) {
      setJoinError(joined.error ?? '同期開始に失敗しました。');
      return;
    }
    onUnlocked(joinRole === 'register' ? 'home' : joinRole, { roomCode: code4 });
  };

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900">
      {/* System Top Bar */}
      <header className="border-b border-slate-800 bg-slate-900 text-white">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-3 px-4 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-600 text-white">
              <ScanBarcode className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-black tracking-tight sm:text-lg">
                  {store.settings.bazaarName || PROJECT_CONFIG.projectName} POS
                </h1>
                <span className="inline-flex items-center gap-1 rounded bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                  <ShieldCheck className="h-3 w-3" />
                  端末設定
                </span>
              </div>
              <p className="text-sm text-slate-300">
                最初の1台で親機を設定し、ほかの端末は「子機で参加」を選びます。
              </p>
            </div>
          </div>

          <a
            href={templateDownloadUrl}
            download="fairtrade-bazaar-pos-template.xlsx"
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-950/70 px-3 py-1.5 text-xs font-bold text-emerald-200 hover:bg-emerald-900"
          >
            <Download className="h-3.5 w-3.5" />
            シート雛形(.xlsx)
          </a>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-5 px-4 py-6">
        {/* Direct Single-System Password Login Card */}
        {hasSavedSession && store.session && (
          <form
            onSubmit={handleUnlockSaved}
            className="rounded-2xl border-2 border-emerald-700 bg-white p-5 shadow-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Unlock className="h-5 w-5 text-emerald-700" />
                <span className="text-base font-black text-slate-900">
                  {store.settings.bazaarName || 'フェアトレードバザー POS'} にログイン
                </span>
              </div>
              <span className="rounded-md bg-slate-100 px-2.5 py-1 font-mono text-xs font-bold text-slate-700">
                4桁コード: {store.session.code4}
              </span>
            </div>

            <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs text-slate-600">
              <a
                href={store.settings.spreadsheet.spreadsheetDocUrl || PROJECT_CONFIG.spreadsheetDocUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded bg-emerald-50 px-2 py-0.5 font-bold text-emerald-900 hover:bg-emerald-100"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-700" />
                {store.settings.spreadsheet.spreadsheetTitle || PROJECT_CONFIG.spreadsheetTitle}
                <ExternalLink className="h-3 w-3 text-emerald-700" />
              </a>
              <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-700">
                {store.settings.spreadsheet.enabled && store.settings.spreadsheet.webAppUrl
                  ? 'リアルタイム同期ON'
                  : 'GAS URLは管理画面で設定可'}
              </span>
              <span className="font-semibold text-slate-500">
                登録商品 {store.products.length}件
              </span>
            </div>

            <div className="mt-4 flex flex-col gap-2 sm:flex-row">
              <div className="relative flex-1">
                <input
                  type={showUnlockPass ? 'text' : 'password'}
                  autoComplete="current-password"
                  autoFocus={!showSetupPanel}
                  value={unlockPass}
                  onChange={(e) => setUnlockPass(e.target.value)}
                  placeholder="パスワードを入力"
                  className="w-full rounded-xl border-2 border-slate-300 bg-slate-50 px-3.5 py-3 pr-12 text-sm font-bold text-slate-900 outline-none focus:border-emerald-700 focus:bg-white"
                />
                <button
                  type="button"
                  onClick={() => setShowUnlockPass((v) => !v)}
                  className="absolute right-0 top-1/2 grid size-11 -translate-y-1/2 place-items-center text-slate-400 hover:text-slate-700"
                  aria-label="パスワード表示切替"
                >
                  {showUnlockPass ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              <button
                type="submit"
                disabled={unlockBusy || !unlockPass.trim()}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-700 px-6 py-3 text-sm font-black text-white hover:bg-emerald-800 disabled:opacity-40"
              >
                {unlockBusy ? (
                  <>
                    <RefreshCw className="h-4 w-4 animate-spin" />
                    認証中...
                  </>
                ) : (
                  <>
                    ログインしてホーム画面へ
                    <ArrowRight className="h-4 w-4" />
                  </>
                )}
              </button>
            </div>
            {unlockError && (
              <p className="mt-2 text-xs font-bold text-red-600">{unlockError}</p>
            )}
          </form>
        )}

        {/* Toggle for re-configuring or joining from another device when already set up */}
        {hasSavedSession && (
          <div className="text-center">
            <button
              type="button"
              onClick={() => setShowSetupPanel((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
            >
              {showSetupPanel ? (
                <>
                  <ChevronUp className="h-4 w-4" />
                  設定変更・他端末参加メニューを閉じる
                </>
              ) : (
                <>
                  <ChevronDown className="h-4 w-4" />
                  パスワード・スプレッドシートURLの設定変更 / 他端末から参加する
                </>
              )}
            </button>
          </div>
        )}

        {/* Setup / Join Panel */}
        {showSetupPanel && (
          <div className="overflow-hidden rounded-2xl border border-slate-300 bg-white shadow-sm">
            <div className="grid grid-cols-2 border-b border-slate-200 bg-slate-50 text-sm font-black">
              <button
                type="button"
                onClick={() => {
                  cleanupJoinClient();
                  setJoinBusy(false);
                  setTab('start');
                }}
                className={`flex items-center justify-center gap-1 border-b-2 px-1 py-3.5 sm:px-4 transition ${
                  tab === 'start'
                    ? 'border-slate-900 bg-white text-slate-900'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                <Lock className="h-4 w-4 text-emerald-700" />
                <span>親機を設定・ログイン</span>
              </button>
              <button
                type="button"
                onClick={() => setTab('join')}
                className={`flex items-center justify-center gap-1 border-b-2 px-1 py-3.5 sm:px-4 transition ${
                  tab === 'join'
                    ? 'border-slate-900 bg-white text-slate-900'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                <Wifi className="h-4 w-4 text-sky-700" />
                <span>子機で参加</span>
              </button>
            </div>

            {/* ================= TAB A: SINGLE SYSTEM SETUP ================= */}
            {tab === 'start' && (
              <form onSubmit={handleStartSingleSystem} className="space-y-5 p-5 sm:p-6">
                {startError && (
                  <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-xs font-bold text-red-800">
                    {startError}
                  </div>
                )}

                {/* Step 1: 4-Digit Code, Bazaar Name, Register ID */}
                <div className="grid items-end gap-4 sm:grid-cols-12">
                  <div className="sm:col-span-4">
                    <div className="flex items-center justify-between text-xs font-black text-slate-700">
                      <label htmlFor="start-code4">1. 4桁コード（端末連携用）</label>
                      <button
                        type="button"
                        aria-label="4桁コードをランダム生成"
                        onClick={() => setStartCode4(generatePin4())}
                        className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 hover:underline"
                      >
                        <RefreshCw className="h-3 w-3" />
                        生成
                      </button>
                    </div>
                    <input
                      id="start-code4"
                      type="text"
                      inputMode="numeric"
                      maxLength={4}
                      required
                      value={startCode4}
                      onChange={(e) => setStartCode4(normalizePin4(e.target.value))}
                      placeholder="0000"
                      className="mt-1.5 h-12 w-full rounded-xl border-2 border-slate-300 bg-slate-50 px-3 text-center font-mono text-xl font-black tracking-[0.3em] text-slate-900 outline-none focus:border-slate-900 focus:bg-white"
                    />
                  </div>

                  <div className="sm:col-span-5">
                    <label htmlFor="start-bazaar-name" className="block text-xs font-black text-slate-700">バザー名</label>
                    <input
                      id="start-bazaar-name"
                      type="text"
                      value={bazaarNameDraft}
                      onChange={(e) => setBazaarNameDraft(e.target.value)}
                      placeholder="例: 2026年 国際理解フェアトレードバザー"
                      className="mt-1.5 h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold text-slate-900 outline-none focus:border-slate-900"
                    />
                  </div>

                  <div className="sm:col-span-3">
                    <label htmlFor="start-register-id" className="block text-xs font-black text-slate-700">レジ番号</label>
                    <input
                      id="start-register-id"
                      type="text"
                      maxLength={6}
                      value={registerIdDraft}
                      onChange={(e) => setRegisterIdDraft(e.target.value.toUpperCase())}
                      placeholder="R1"
                      className="mt-1.5 h-12 w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm font-black text-slate-900 outline-none focus:border-slate-900"
                    />
                  </div>
                </div>

                {/* Step 2: Login & Sync Password */}
                <div className="rounded-xl border border-slate-300 bg-slate-50 p-4">
                  <div className="flex items-center justify-between">
                    <label className="flex items-center gap-1.5 text-xs font-black text-slate-800">
                      <KeyRound className="h-4 w-4 text-emerald-700" />
                      2. ログイン・端末同期パスワード（必須・4文字以上）
                    </label>
                    <button
                      type="button"
                      onClick={() => setShowStartPass((v) => !v)}
                      className="inline-flex items-center gap-1 text-xs font-bold text-slate-600 hover:text-slate-900"
                    >
                      {showStartPass ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                      {showStartPass ? '隠す' : '表示'}
                    </button>
                  </div>
                  <div className="mt-2.5 grid gap-2.5 sm:grid-cols-2">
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
                      placeholder="確認用にもう一度入力"
                      className="rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-bold text-slate-900 outline-none focus:border-slate-900"
                    />
                  </div>

                  <div className="mt-3 border-t border-slate-200 pt-3">
                    <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700">
                      <input
                        type="checkbox"
                        checked={separateAdminPass}
                        onChange={(e) => setSeparateAdminPass(e.target.checked)}
                        className="h-4 w-4 accent-emerald-700"
                      />
                      管理者専用パスワードを別に設定する（任意：商品編集・取消を保護）
                    </label>
                    {separateAdminPass && (
                      <input
                        type={showStartPass ? 'text' : 'password'}
                        autoComplete="new-password"
                        minLength={4}
                        value={adminPass}
                        onChange={(e) => setAdminPass(e.target.value)}
                        placeholder="管理者パスワード（4文字以上・代表者/先生用）"
                        className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-bold text-slate-900 outline-none focus:border-slate-900"
                      />
                    )}
                  </div>
                </div>

                {/* Step 3: Single Linked Google Spreadsheet (Collapsible optional detail so login button stays above fold) */}
                <div className="rounded-xl border border-emerald-300 bg-emerald-50/50 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="inline-flex items-center gap-2 text-xs font-black text-emerald-950">
                      <FileSpreadsheet className="h-4 w-4 text-emerald-700" />
                      <span>3. Googleスプレッドシート連携（任意・後から変更可）</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowSheetSetup((v) => !v)}
                      className="inline-flex items-center gap-1 rounded-md border border-emerald-700 bg-white px-2.5 py-1 text-[11px] font-bold text-emerald-900 hover:bg-emerald-50"
                    >
                      {showSheetSetup ? '詳細を閉じる' : 'シート・GAS URLを設定'}
                    </button>
                  </div>
                  {!showSheetSetup && (
                    <p className="mt-1.5 text-[11px] text-slate-600">
                      内蔵の2026バザー商品57件ですぐ開始できます（既定シート：{PROJECT_CONFIG.spreadsheetTitle}／リアルタイム同期は「管理画面 → 同期」からも設定可）。
                    </p>
                  )}

                  {showSheetSetup && (
                  <div className="mt-3 space-y-2.5 border-t border-emerald-200 pt-3">
                    <div className="flex flex-wrap items-center justify-end gap-1.5">
                      <a
                        href={templateDownloadUrl}
                        download="fairtrade-bazaar-pos-template.xlsx"
                        className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-800 hover:bg-slate-50"
                      >
                        <Download className="h-3 w-3" />
                        雛形(.xlsx)
                      </a>
                      <button
                        type="button"
                        onClick={handleCopyGas}
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-700 bg-white px-2.5 py-1 text-[11px] font-bold text-emerald-900 hover:bg-emerald-50"
                      >
                        {gasCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        {gasCopied ? 'コピー済' : 'GASコピー'}
                      </button>
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="text-[11px] font-bold text-slate-700">
                          連携先GoogleスプレッドシートURL（既定：{PROJECT_CONFIG.spreadsheetTitle}・設定で変更可）
                        </label>
                        {sheetDocUrl.trim() && (
                          <a
                            href={sheetDocUrl.trim()}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 hover:underline"
                          >
                            シートを開く
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                      <input
                        type="url"
                        value={sheetDocUrl}
                        onChange={(e) => setSheetDocUrl(e.target.value)}
                        placeholder={PROJECT_CONFIG.spreadsheetDocUrl}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900"
                      />
                    </div>

                    <div>
                      <label className="text-[11px] font-bold text-slate-700">
                        Apps Script ウェブアプリURL（リアルタイム同期用・管理画面で後から変更可）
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
                        placeholder="レジ端末から売上・在庫を書き込む場合は入力"
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900"
                      />
                    </div>

                    <p className="text-[11px] text-slate-600">
                      ※ URL未入力でも内蔵の2026バザー商品57件ですぐ開始でき、後から「管理画面 → 同期」で紐付けできます。
                    </p>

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
                      {showGasHelp
                        ? '準備手順を閉じる'
                        : '雛形(.xlsx)を使ったスプレッドシート準備手順を見る'}
                    </button>

                    {showGasHelp && (
                      <ol className="space-y-1 rounded-lg border border-emerald-200 bg-white p-3 text-[11px] leading-relaxed text-slate-700">
                        <li>
                          1. 上の「雛形(.xlsx)」をダウンロードして Google
                          ドライブへアップロードし、「Googleスプレッドシートで開く」
                        </li>
                        <li>
                          2. 「拡張機能 → Apps
                          Script」を開き、「GASコピー」でコードを貼り付けて保存
                        </li>
                        <li>
                          3. 「プロジェクトの設定 → スクリプト プロパティ」に{' '}
                          <code className="rounded bg-slate-100 px-1 font-bold">
                            POS_WRITE_KEY
                          </code>{' '}
                          を追加して長いランダム値を保存
                        </li>
                        <li>
                          4. 「デプロイ → 新しいデプロイ（ウェブアプリ / アクセスできるユーザー:
                          全員）」で発行されたURLを上欄に貼り付け
                        </li>
                      </ol>
                    )}
                  </div>
                  )}
                </div>

                {/* Primary CTA -> Straight to Home */}
                <button
                  type="submit"
                  disabled={startBusy}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 py-3.5 text-base font-black text-white shadow-sm transition hover:bg-emerald-800 disabled:opacity-50"
                >
                  {startBusy ? (
                    <>
                      <RefreshCw className="h-5 w-5 animate-spin" />
                      ログイン・同期中...
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-5 w-5" />
                      設定を保存してホーム画面へログイン
                    </>
                  )}
                </button>
              </form>
            )}

            {/* ================= TAB B: JOIN & SYNC FROM SECONDARY DEVICE ================= */}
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
                      flashState={qrFlashState}
                      onDetected={(raw) => {
                        const parsed = parsePairingInput(raw);
                        if (parsed?.room) {
                          setQrScanError(null);
                          setQrFlashState('ok');
                          setJoinCode4(normalizePin4(parsed.room));
                          if (parsed.channelId) setJoinChannelId(parsed.channelId);
                          if (parsed.mode) setJoinRole(parsed.mode);
                          setQrScanOpen(false);
                        } else {
                          setQrFlashState('error');
                          setQrScanError(
                            raw.includes('receipt=')
                              ? 'これはクラウドレシート用QRです。端末接続には親機レジの「端末連携」QRを読み取ってください。'
                              : '接続用のQRコードではありません。親機レジの「端末連携」QRを読み取ってください。'
                          );
                          window.setTimeout(() => setQrFlashState('idle'), 700);
                        }
                      }}
                      overlayMessage="親機レジのQRコードをかざすと4桁コードが自動入力されます"
                    />
                    {qrScanError && (
                      <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs font-bold text-red-800">
                        {qrScanError}
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setQrScanError(null);
                        setQrScanOpen(false);
                      }}
                      className="w-full rounded-lg bg-slate-200 py-2 text-xs font-bold text-slate-800"
                    >
                      手入力に戻る
                    </button>
                  </div>
                ) : (
                  <form onSubmit={handleJoinViaHost} className="space-y-4">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <div className="flex items-center justify-between">
                          <label className="text-xs font-black text-slate-700">
                            4桁の数字コード
                          </label>
                          <button
                            type="button"
                            onClick={() => {
                              setQrScanError(null);
                              setQrScanOpen(true);
                            }}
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
                          <label className="text-xs font-black text-slate-700">
                            参加パスワード
                          </label>
                          <button
                            type="button"
                            onClick={() => setShowJoinPass((v) => !v)}
                            className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 hover:text-slate-900"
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

                    {/* Role Selector */}
                    <div>
                      <label className="text-xs font-black text-slate-700">この端末の役割</label>
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        {(
                          [
                            {
                              id: 'scanner',
                              label: 'ハンドスキャナー',
                              sub: 'スマホ用・読取専用',
                              icon: Smartphone,
                            },
                            {
                              id: 'customer',
                              label: 'お客さん画面',
                              sub: 'Chromebook・iPad',
                              icon: Monitor,
                            },
                            {
                              id: 'dashboard',
                              label: '販売状況モニター',
                              sub: '閲覧専用・リアルタイム集計',
                              icon: Activity,
                            },
                            {
                              id: 'register',
                              label: '2台目のレジ担当',
                              sub: '会計専用・親機承認が必要',
                              icon: ShoppingCart,
                            },
                          ] as const
                        ).map(({ id, label, sub, icon: Icon }) => (
                          <button
                            key={id}
                            type="button"
                            onClick={() => setJoinRole(id)}
                            className={`flex items-start gap-2.5 rounded-xl border-2 p-3 text-left transition ${
                              joinRole === id
                                ? 'border-slate-900 bg-slate-900 text-white'
                                : 'border-slate-200 bg-white text-slate-800 hover:border-slate-400'
                            }`}
                          >
                            <Icon
                              className={`mt-0.5 h-4 w-4 shrink-0 ${
                                joinRole === id ? 'text-emerald-400' : 'text-slate-500'
                              }`}
                            />
                            <div>
                              <div className="text-xs font-black">{label}</div>
                              <div
                                className={`text-[10px] ${
                                  joinRole === id ? 'text-slate-300' : 'text-slate-500'
                                }`}
                              >
                                {sub}
                              </div>
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>

                    {joinRole === 'register' && (
                      <label className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs font-bold text-amber-950">
                        <input
                          type="checkbox"
                          checked={requestWriteSync}
                          onChange={(e) => setRequestWriteSync(e.target.checked)}
                          className="mt-0.5 h-4 w-4 accent-emerald-700"
                        />
                        <span>
                          親機管理者の承認を得て、スプレッドシートへの売上書き込み権限も要求する（初期設定OFF・親機側の承認ボタンが必要です）
                        </span>
                      </label>
                    )}

                    <button
                      type="submit"
                      disabled={joinBusy}
                      className="flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 py-3.5 text-base font-black text-white shadow-sm transition hover:bg-slate-800 disabled:opacity-50"
                    >
                      {joinBusy ? (
                        <>
                          <RefreshCw className="h-5 w-5 animate-spin" />
                          同期・認証中...
                        </>
                      ) : (
                        <>
                          <Wifi className="h-5 w-5 text-emerald-400" />
                          親機と同期して開始する
                        </>
                      )}
                    </button>
                  </form>
                )}

                {/* Direct Spreadsheet Fallback Join */}
                <div className="border-t border-slate-200 pt-4">
                  <button
                    type="button"
                    onClick={() => setShowDirectSheetJoin((v) => !v)}
                    className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-800 hover:underline"
                  >
                    <FileSpreadsheet className="h-4 w-4" />
                    {showDirectSheetJoin
                      ? 'スプレッドシート直接同期を閉じる'
                      : '親機がオフラインの場合：スプレッドシートURLから直接同期する'}
                  </button>

                  {showDirectSheetJoin && (
                    <div className="mt-3 space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-4">
                      <div>
                        <label className="text-[11px] font-bold text-slate-700">
                          スプレッドシート Apps Script URL
                        </label>
                        <input
                          type="url"
                          value={directSheetUrl}
                          onChange={(e) => setDirectSheetUrl(e.target.value)}
                          placeholder="https://script.google.com/macros/s/AKfycb.../exec"
                          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900"
                        />
                      </div>
                      {joinRole === 'register' && (
                        <div>
                          <label className="text-[11px] font-bold text-slate-700">
                            書き込みキー（レジとして書き込む場合のみ）
                          </label>
                          <input
                            type="password"
                            value={directWriteKey}
                            onChange={(e) => setDirectWriteKey(e.target.value)}
                            placeholder="POS_WRITE_KEY"
                            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900"
                          />
                        </div>
                      )}
                      <button
                        type="button"
                        disabled={joinBusy}
                        onClick={handleJoinViaSpreadsheet}
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-700 py-2.5 text-xs font-black text-white hover:bg-emerald-800 disabled:opacity-40"
                      >
                        <FileSpreadsheet className="h-4 w-4" />
                        スプレッドシートで認証・同期して参加
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
