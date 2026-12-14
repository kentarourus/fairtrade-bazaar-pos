import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FlaskConical,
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
import type {
  AppMode,
  BazaarWorkspaceMode,
  SessionRole,
  SessionSyncPayload,
} from '../types';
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
  const [tab, setTab] = useState<'start' | 'join'>(initialCode4 ? 'join' : initialTab);

  // Quick unlock for saved workspaces on this device
  const [selectedResumeWsId, setSelectedResumeWsId] = useState<string>(
    store.session?.workspaceId || store.savedWorkspaces[0]?.id || store.workspaceId
  );
  const [unlockPass, setUnlockPass] = useState('');
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [unlockBusy, setUnlockBusy] = useState(false);

  // Tab A: Start New Bazaar / Practice Mode (Host)
  const [startMode, setStartMode] = useState<BazaarWorkspaceMode>('production');
  const [startCode4, setStartCode4] = useState<string>(() => generatePin4());
  const [startPass, setStartPass] = useState('');
  const [startPassConfirm, setStartPassConfirm] = useState('');
  const [separateAdminPass, setSeparateAdminPass] = useState(false);
  const [adminPass, setAdminPass] = useState('');
  const [showStartPass, setShowStartPass] = useState(false);
  const [bazaarNameDraft, setBazaarNameDraft] = useState('学校フェアトレードバザー');
  const [registerIdDraft, setRegisterIdDraft] = useState('R1');
  const [carryOverProducts, setCarryOverProducts] = useState<boolean>(false);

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
  const [joinChannelId, setJoinChannelId] = useState<string | undefined>(initialChannelId);
  const [joinPass, setJoinPass] = useState('');
  const [showJoinPass, setShowJoinPass] = useState(false);
  const [joinRole, setJoinRole] = useState<JoinRoleChoice>(() =>
    mapModeToJoinRole(initialJoinMode)
  );
  // Item 2: Write access request defaults to OFF (and requires host admin approval!)
  const [requestWriteSync, setRequestWriteSync] = useState(false);
  const [qrScanOpen, setQrScanOpen] = useState(false);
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
    const res = await store.unlockSavedSession(unlockPass, selectedResumeWsId);
    setUnlockBusy(false);
    if (!res.ok) {
      setUnlockError(res.error ?? 'ロック解除に失敗しました');
      return;
    }
    const ws = store.savedWorkspaces.find((w) => w.id === selectedResumeWsId);
    const role = ws?.role ?? store.session?.role;
    const code = ws?.code4 ?? store.session?.code4;
    if (role === 'scanner' || role === 'customer' || role === 'dashboard') {
      onUnlocked(role, { roomCode: code });
    } else {
      onUnlocked('home', { roomCode: code });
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

  const handleStartNew = async (e: React.FormEvent) => {
    e.preventDefault();
    setStartError(null);

    const code4 = normalizePin4(startCode4);
    if (!isValidPin4(code4)) {
      setStartError('4桁の数字コード（0000〜9999）を入力してください。');
      return;
    }
    if (startPass.trim().length < 4) {
      setStartError('参加用パスワードは4文字以上で入力してください。');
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
    if (startMode === 'production' && linkSheet && !sheetUrl.trim()) {
      setStartError(
        'スプレッドシートを紐付ける場合は Apps Script URL を入力してください（あとから設定する場合はチェックを外してください）。'
      );
      return;
    }

    setStartBusy(true);
    const res = await store.startNewSession({
      code4,
      password: startPass.trim(),
      adminPassword: separateAdminPass ? adminPass.trim() : undefined,
      bazaarName:
        bazaarNameDraft.trim() ||
        (startMode === 'practice' ? '練習用フェアトレードバザー' : '学校フェアトレードバザー'),
      mode: startMode,
      carryOverProducts: startMode === 'production' && carryOverProducts,
      registerId: registerIdDraft.trim() || 'R1',
      sheetUrl: startMode === 'production' ? sheetUrl.trim() : '',
      writeKey: startMode === 'production' ? writeKey.trim() : '',
      linkSpreadsheet: startMode === 'production' && linkSheet,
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

    const authHash = await computeSessionPassHash(code4, password, 'join');
    const roleForWire: ClientRole = joinRole;

    const resetJoinTimeout = (ms: number) => {
      if (joinTimeoutRef.current !== null) clearTimeout(joinTimeoutRef.current);
      joinTimeoutRef.current = window.setTimeout(() => {
        cleanupJoinClient();
        setJoinBusy(false);
        setJoinStatusText(null);
        setJoinError(
          `コード「${code4}」の親機レジから応答がありません。親機側で「連携親機」が起動しているか確認するか、下の「スプレッドシートから直接同期」をご利用ください。`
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
          resetJoinTimeout(60000); // Give admin up to 60s to tap Approve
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

          onUnlocked(joinRole, {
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
        workspaceId: `sheet-${code4}-${passHash.slice(0, 8)}`,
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
    onUnlocked(joinRole, { roomCode: code4 });
  };

  const resumableList = store.savedWorkspaces;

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
                  フェアトレードバザー POS
                </h1>
                <span className="inline-flex items-center gap-1 rounded bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                  <ShieldCheck className="h-3 w-3" />
                  データ分離・権限保護
                </span>
              </div>
              <p className="text-xs text-slate-400">
                バザーごとにデータを完全分離し、4桁コード＋パスワードで端末とスプレッドシートを同期します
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
        {/* Saved Workspaces Resume Card */}
        {(store.session || resumableList.length > 0) && (
          <form
            onSubmit={handleUnlockSaved}
            className="rounded-xl border-2 border-emerald-700 bg-white p-4 shadow-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Unlock className="h-4 w-4 text-emerald-700" />
                <span className="text-sm font-black text-slate-900">前回のバザーを再開する</span>
              </div>
              <span className="text-[11px] font-bold text-slate-500">
                バザーごとに独立保存されています
              </span>
            </div>

            {resumableList.length > 0 && (
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                {resumableList.slice(0, 4).map((ws) => {
                  const selected = selectedResumeWsId === ws.id;
                  return (
                    <button
                      key={ws.id}
                      type="button"
                      onClick={() => setSelectedResumeWsId(ws.id)}
                      className={`flex items-start justify-between gap-2 rounded-lg border p-2.5 text-left transition ${
                        selected
                          ? 'border-emerald-700 bg-emerald-50 ring-1 ring-emerald-700'
                          : 'border-slate-200 bg-slate-50 hover:bg-white'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          {ws.mode === 'practice' && (
                            <span className="rounded bg-orange-600 px-1.5 py-0.5 text-[10px] font-black text-white">
                              練習
                            </span>
                          )}
                          <span className="truncate text-xs font-black text-slate-900">
                            {ws.name}
                          </span>
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                          コード: {ws.code4}
                          {ws.spreadsheetTitle ? ` ・ ${ws.spreadsheetTitle}` : ''}
                        </div>
                      </div>
                      <span className="shrink-0 rounded bg-white px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
                        {ws.role === 'admin' || ws.role === 'host'
                          ? '管理者'
                          : ws.role === 'register'
                          ? 'レジ'
                          : ws.role === 'scanner'
                          ? 'スキャナー'
                          : ws.role === 'customer'
                          ? 'お客様'
                          : 'モニター'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <input
                type="password"
                autoComplete="current-password"
                value={unlockPass}
                onChange={(e) => setUnlockPass(e.target.value)}
                placeholder="パスワード（参加用 または 管理者用）を入力"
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
              <span>新規バザー / 練習を開始</span>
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

          {/* ================= TAB A: START NEW BAZAAR OR PRACTICE ================= */}
          {tab === 'start' && (
            <form onSubmit={handleStartNew} className="space-y-5 p-5 sm:p-6">
              {startError && (
                <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-xs font-bold text-red-800">
                  {startError}
                </div>
              )}

              {/* Production vs Practice Mode Switch */}
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setStartMode('production')}
                  className={`flex items-start gap-2.5 rounded-xl border-2 p-3.5 text-left transition ${
                    startMode === 'production'
                      ? 'border-emerald-700 bg-emerald-50'
                      : 'border-slate-200 bg-white hover:border-slate-400'
                  }`}
                >
                  <ShoppingCart className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" />
                  <div>
                    <div className="text-xs font-black text-slate-900">
                      新規バザーを作成（本番）
                    </div>
                    <div className="mt-0.5 text-[11px] leading-snug text-slate-600">
                      過去売上ゼロの独立データで開始。サンプル商品は自動登録されません。
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStartMode('practice');
                    setLinkSheet(false);
                  }}
                  className={`flex items-start gap-2.5 rounded-xl border-2 p-3.5 text-left transition ${
                    startMode === 'practice'
                      ? 'border-orange-600 bg-orange-50'
                      : 'border-slate-200 bg-white hover:border-slate-400'
                  }`}
                >
                  <FlaskConical className="mt-0.5 h-5 w-5 shrink-0 text-orange-600" />
                  <div>
                    <div className="text-xs font-black text-slate-900">
                      練習モードで開始
                    </div>
                    <div className="mt-0.5 text-[11px] leading-snug text-slate-600">
                      実物JANサンプル入り。本番データやシートへは一切書き込まれません。
                    </div>
                  </div>
                </button>
              </div>

              {/* Step 1: 4-Digit Code, Bazaar Name, Register ID */}
              <div className="grid gap-4 sm:grid-cols-12">
                <div className="sm:col-span-4">
                  <label className="flex items-center justify-between text-xs font-black text-slate-700">
                    <span>1. 4桁コード</span>
                    <button
                      type="button"
                      onClick={() => setStartCode4(generatePin4())}
                      className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 hover:underline"
                    >
                      <RefreshCw className="h-3 w-3" />
                      生成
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
                    className="mt-1.5 w-full rounded-xl border-2 border-slate-300 bg-slate-50 px-3 py-2.5 text-center font-mono text-2xl font-black tracking-[0.3em] text-slate-900 outline-none focus:border-slate-900 focus:bg-white"
                  />
                </div>

                <div className="sm:col-span-5">
                  <label className="text-xs font-black text-slate-700">バザー名</label>
                  <input
                    type="text"
                    value={bazaarNameDraft}
                    onChange={(e) => setBazaarNameDraft(e.target.value)}
                    placeholder="例: 2026年 文化祭フェアトレードバザー"
                    className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-3 text-sm font-bold text-slate-900 outline-none focus:border-slate-900"
                  />
                </div>

                <div className="sm:col-span-3">
                  <label className="text-xs font-black text-slate-700">レジ番号</label>
                  <input
                    type="text"
                    maxLength={6}
                    value={registerIdDraft}
                    onChange={(e) => setRegisterIdDraft(e.target.value.toUpperCase())}
                    placeholder="R1"
                    className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-3 font-mono text-sm font-black text-slate-900 outline-none focus:border-slate-900"
                  />
                </div>
              </div>

              {startMode === 'production' && store.products.length > 0 && (
                <label className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs font-bold text-slate-800">
                  <input
                    type="checkbox"
                    checked={carryOverProducts}
                    onChange={(e) => setCarryOverProducts(e.target.checked)}
                    className="h-4 w-4 accent-emerald-700"
                  />
                  前回のバザーから商品マスタ（{store.products.length}種類）だけを引き継ぐ（売上は0件・在庫は初期在庫へリセット）
                </label>
              )}

              {/* Step 2: Join Password + Optional Separate Admin Password */}
              <div className="rounded-xl border border-slate-300 bg-slate-50 p-4">
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-1.5 text-xs font-black text-slate-800">
                    <KeyRound className="h-4 w-4 text-emerald-700" />
                    2. 参加・同期パスワード（必須・4文字以上）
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
                <div className="mt-2.5 grid gap-2.5 sm:grid-cols-2">
                  <input
                    type={showStartPass ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    minLength={4}
                    value={startPass}
                    onChange={(e) => setStartPass(e.target.value)}
                    placeholder="参加・同期パスワード（4文字以上）"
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
                    管理者専用パスワードを別に設定する（推奨：商品編集・取消・設定変更を保護）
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

              {/* Step 3: Spreadsheet Linking (Production only) */}
              {startMode === 'production' && (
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
                    <div className="flex items-center gap-1.5">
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
                          placeholder="レジ端末から売上・在庫を書き込む場合は入力"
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
                        {showGasHelp
                          ? '準備手順を閉じる'
                          : '雛形(.xlsx)を使ったスプレッドシート準備手順を見る'}
                      </button>

                      {showGasHelp && (
                        <ol className="space-y-1 rounded-lg border border-emerald-200 bg-white p-3 text-[11px] leading-relaxed text-slate-700">
                          <li>1. 上の「雛形(.xlsx)」をダウンロードして Google ドライブへアップロードし、「Googleスプレッドシートで開く」（シフト表・全体収支・予備手入力レジ付きの10シート統合版）</li>
                          <li>2. 「拡張機能 → Apps Script」を開き、「GASコピー」でコードを貼り付けて保存</li>
                          <li>3. 「プロジェクトの設定 → スクリプト プロパティ」に <code className="rounded bg-slate-100 px-1 font-bold">POS_WRITE_KEY</code> を追加して長いランダム値を保存</li>
                          <li>4. 「デプロイ → 新しいデプロイ（ウェブアプリ / アクセスできるユーザー: 全員）」で発行されたURLを上欄に貼り付け</li>
                        </ol>
                      )}
                    </div>
                  ) : (
                    <p className="mt-2 text-[11px] text-slate-600">
                      スプレッドシート未接続のままローカルで開始します（あとから「管理 → スプレッドシート連携」で紐付け可能）。
                    </p>
                  )}
                </div>
              )}

              {/* Launch Option & CTA */}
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
                  className={`flex w-full items-center justify-center gap-2 rounded-xl py-3.5 text-base font-black text-white shadow-sm transition disabled:opacity-50 ${
                    startMode === 'practice'
                      ? 'bg-orange-600 hover:bg-orange-700'
                      : 'bg-emerald-700 hover:bg-emerald-800'
                  }`}
                >
                  {startBusy ? (
                    <>
                      <RefreshCw className="h-5 w-5 animate-spin" />
                      開始処理中...
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-5 w-5" />
                      コード「{startCode4 || '----'}」で
                      {startMode === 'practice' ? '練習モードを開始' : '新規バザーを開始'}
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
                        if (parsed.channelId) setJoinChannelId(parsed.channelId);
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
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <div className="flex items-center justify-between">
                        <label className="text-xs font-black text-slate-700">4桁の数字コード</label>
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
                        <label className="text-xs font-black text-slate-700">参加パスワード</label>
                        <button
                          type="button"
                          onClick={() => setShowJoinPass((v) => !v)}
                          className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 hover:text-slate-900"
                        >
                          {showJoinPass ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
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
                            sub: 'Chromebook・表示専用',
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
                      スプレッドシートで認証・閲覧トークンを取得して参加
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
