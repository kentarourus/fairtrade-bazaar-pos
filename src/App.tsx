import { useScreenAwake } from './hooks/useScreenAwake';
import { useEffect, useState } from 'react';
import { AlertTriangle, KeyRound, ShieldAlert, UserCheck, UserX, X } from 'lucide-react';
import type { AppMode } from './types';
import { usePosStore } from './hooks/usePosStore';
import { useHostSync } from './hooks/useHostSync';
import { SessionGateView } from './views/SessionGateView';
import { HomeView } from './views/HomeView';
import { RegisterView } from './views/RegisterView';
import { ScannerView } from './views/ScannerView';
import { CustomerView } from './views/CustomerView';
import { DashboardView } from './views/DashboardView';
import { AdminView, type AdminTab } from './views/AdminView';
import { PreOpenCheckView } from './views/PreOpenCheckView';
import { CloudReceiptView } from './views/CloudReceiptView';
import { readCloudReceiptFromLocation } from './utils/cloudReceipt';
import { normalizeRoomCode } from './utils/sync';
import { getActiveSessionPassword } from './utils/sessionCrypto';
import { playScanCapture } from './utils/sound';

function readInitialRoute(): { mode: AppMode; room: string; channelId?: string } {
  const params = new URLSearchParams(window.location.search);
  const rawMode = params.get('mode');
  const rawRoom = params.get('room') ?? '';
  const channelId = params.get('ch') || undefined;
  const validModes: AppMode[] = [
    'home',
    'register',
    'scanner',
    'customer',
    'dashboard',
    'admin',
    'preopen',
  ];
  const mode: AppMode = validModes.includes(rawMode as AppMode)
    ? (rawMode as AppMode)
    : 'home';
  return { mode, room: normalizeRoomCode(rawRoom), channelId };
}

export function App() {
  const sharedReceipt = readCloudReceiptFromLocation();
  if (sharedReceipt) {
    return <CloudReceiptView receipt={sharedReceipt} />;
  }

  return <PosApp />;
}

function PosApp() {
  const store = usePosStore();
  const initial = readInitialRoute();

  const [mode, setMode] = useState<AppMode>(initial.mode);
  // Child displays must not answer their own pairing requests as a second register.
  const hostSync = useHostSync(store, mode === 'scanner' || mode === 'customer');
  useScreenAwake(hostSync.devices.length > 0 && mode !== 'register');
  const [linkedRoom, setLinkedRoom] = useState<string>(initial.room);
  const [linkedChannelId, setLinkedChannelId] = useState<string | undefined>(initial.channelId);
  const [prefillAdminJan, setPrefillAdminJan] = useState<string | undefined>(undefined);
  const [initialAdminTab, setInitialAdminTab] = useState<AdminTab>('products');

  // Admin elevation modal when non-admin cashier tries to open AdminView
  const [adminPromptTarget, setAdminPromptTarget] = useState<{
    tab: AdminTab;
    jan?: string;
  } | null>(null);
  const [adminPassInput, setAdminPassInput] = useState('');
  const [adminPassError, setAdminPassError] = useState<string | null>(null);

  useEffect(() => { window.scrollTo(0, 0); }, [mode]);

  useEffect(() => {
    if (store.sessionUnlocked && mode === 'home' && window.location.search) {
      const cleanUrl = `${window.location.pathname}${window.location.hash}`;
      window.history.replaceState({}, '', cleanUrl);
    }
  }, [store.sessionUnlocked, mode]);

  const requestOpenAdmin = (jan?: string, targetTab: AdminTab = 'products') => {
    if (store.isAdminAuthorized) {
      setPrefillAdminJan(jan);
      setInitialAdminTab(targetTab);
      setMode('admin');
      return;
    }
    setAdminPassInput('');
    setAdminPassError(null);
    setAdminPromptTarget({ tab: targetTab, jan });
  };

  const handleAdminElevateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await store.verifyAdminElevation(adminPassInput);
    if (!res.ok) {
      setAdminPassError(res.error ?? '認証に失敗しました');
      return;
    }
    const target = adminPromptTarget;
    setAdminPromptTarget(null);
    setAdminPassInput('');
    setPrefillAdminJan(target?.jan);
    setInitialAdminTab(target?.tab ?? 'products');
    setMode('admin');
  };

  if (!store.loaded) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-100 text-sm font-bold text-slate-700">
        フェアトレードバザー POS を起動中...
      </div>
    );
  }

  // Require 4-digit code + password start/sync gate before accessing POS screens
  if (!store.sessionUnlocked) {
    return (
      <SessionGateView
        store={store}
        initialTab={linkedRoom ? 'join' : 'start'}
        initialCode4={linkedRoom}
        initialChannelId={linkedChannelId}
        initialJoinMode={mode !== 'home' ? mode : undefined}
        onUnlocked={(targetMode, opts) => {
          if (opts?.roomCode) setLinkedRoom(opts.roomCode);
          if (opts?.channelId) setLinkedChannelId(opts.channelId);
          if (opts?.autoStartHost) {
            hostSync.setEnabled(true);
          }
          setMode(targetMode);
        }}
      />
    );
  }

  const activeRoomCode = linkedRoom || store.session?.code4 || store.roomCode;
  const activePassHash = store.session?.passHash;
  const activeChannelId = linkedChannelId || store.session?.channelId;
  const activeRelaySecret = getActiveSessionPassword() || undefined;
  const sessionRole = store.session?.role ?? 'admin';

  // Top persistent banners (Initial Pull Warning / Oversold Warning / Pending Sub-Register Approval)
  const renderGlobalBanners = () => (
    <div className="no-print">
      {store.initialPullWarning && (
        <div className="flex items-center justify-between gap-2 border-b border-red-300 bg-red-600 px-4 py-2 text-xs font-bold text-white">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{store.initialPullWarning}</span>
          </div>
          <button
            type="button"
            onClick={store.dismissInitialPullWarning}
            className="rounded bg-white/20 p-1 hover:bg-white/30"
            aria-label="閉じる"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {store.oversoldWarnings.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-400 bg-amber-500 px-4 py-2 text-xs font-black text-slate-950">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              複数レジの同時販売により在庫超過を検出：
              {store.oversoldWarnings
                .slice(0, 3)
                .map((w) => `${w.name}（残${w.stockBefore}に対し${w.requested}個販売）`)
                .join(' ／ ')}
            </span>
          </div>
          <button
            type="button"
            onClick={store.dismissOversoldWarnings}
            className="rounded bg-slate-900 px-2.5 py-1 text-[11px] font-bold text-white"
          >
            確認済
          </button>
        </div>
      )}

      {hostSync.pendingApprovals.length > 0 && store.isAdminAuthorized && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sky-400 bg-sky-900 px-4 py-2 text-xs font-bold text-white">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0 text-amber-300" />
            <span>
              サブレジ端末「{hostSync.pendingApprovals[0].deviceName}」が参加承認を待っています
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => hostSync.approveRegister(hostSync.pendingApprovals[0].clientId, true)}
              className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-black text-white hover:bg-emerald-500"
            >
              <UserCheck className="h-3.5 w-3.5" />
              承認（書込可）
            </button>
            <button
              type="button"
              onClick={() => hostSync.rejectRegister(hostSync.pendingApprovals[0].clientId)}
              className="inline-flex items-center gap-1 rounded bg-red-600 px-2.5 py-1 text-[11px] font-black text-white hover:bg-red-500"
            >
              <UserX className="h-3.5 w-3.5" />
              拒否
            </button>
          </div>
        </div>
      )}
    </div>
  );

  const renderAdminElevationModal = () =>
    adminPromptTarget && (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-xs">
        <form
          onSubmit={handleAdminElevateSubmit}
          className="animate-pop-in w-full max-w-sm rounded-2xl border border-slate-300 bg-white p-5 shadow-2xl"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-black text-slate-900">
              <KeyRound className="h-4 w-4 text-emerald-700" />
              管理者パスワードの確認
            </div>
            <button
              type="button"
              onClick={() => setAdminPromptTarget(null)}
              className="rounded p-1 text-slate-400 hover:bg-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-slate-600">
            商品編集・設定変更・レジ締めなどの管理画面を開くには、管理者パスワードの入力が必要です。
          </p>
          <input
            type="password"
            autoFocus
            value={adminPassInput}
            onChange={(e) => setAdminPassInput(e.target.value)}
            placeholder="管理者パスワードを入力"
            className="mt-3 w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-bold text-slate-900 outline-none focus:border-slate-900"
          />
          {adminPassError && (
            <p className="mt-1.5 text-xs font-bold text-red-600">{adminPassError}</p>
          )}
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setAdminPromptTarget(null)}
              className="rounded-lg border border-slate-300 px-3.5 py-2 text-xs font-bold text-slate-700"
            >
              キャンセル
            </button>
            <button
              type="submit"
              className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-black text-white hover:bg-slate-800"
            >
              管理画面を開く
            </button>
          </div>
        </form>
      </div>
    );

  // Role-restricted terminals: customer & scanner cannot freely navigate into admin/home without lock verification
  const handleExitFromRestrictedView = () => {
    if (sessionRole === 'customer' || sessionRole === 'scanner' || sessionRole === 'dashboard') {
      store.lockSession();
      setLinkedRoom('');
      setMode('home');
      return;
    }
    setLinkedRoom('');
    setMode('home');
  };

  let body: React.ReactNode;

  if (mode === 'register') {
    body = (
      <RegisterView
        onLock={() => {
          hostSync.setEnabled(false);
          store.lockSession();
          setLinkedRoom('');
          setMode('home');
        }}
        store={store}
        hostSync={hostSync}
        onGoHome={() => setMode('home')}
        onOpenDashboard={() => setMode('dashboard')}
        onOpenAdminWithJan={(jan, targetTab) => requestOpenAdmin(jan, targetTab ?? 'products')}
      />
    );
  } else if (mode === 'scanner') {
    body = (
      <ScannerView
        initialRoomCode={activeRoomCode}
        authHash={activePassHash}
        relaySecret={activeRelaySecret}
        channelId={activeChannelId}
        catalogProducts={store.products}
        soundEnabled={store.settings.soundEnabled}
        onToggleSound={() =>
          store.updateSettings({ soundEnabled: !store.settings.soundEnabled })
        }
        onGoHome={handleExitFromRestrictedView}
        onKicked={() => {
          store.lockSession();
          setMode('home');
        }}
        onSwitchToStandaloneRegister={
          sessionRole === 'admin' || sessionRole === 'host' || sessionRole === 'register'
            ? () => setMode('register')
            : undefined
        }
      />
    );
  } else if (mode === 'customer') {
    body = (
      <CustomerView
        initialRoomCode={activeRoomCode}
        authHash={activePassHash}
        relaySecret={activeRelaySecret}
        channelId={activeChannelId}
        localPreviewState={store.customerDisplayState}
        requirePasswordToExit={sessionRole === 'customer'}
        onVerifyExitPassword={store.verifySessionPassword}
        onGoHome={handleExitFromRestrictedView}
        onKicked={() => {
          store.lockSession();
          setMode('home');
        }}
      />
    );
  } else if (mode === 'dashboard') {
    body = (
      <DashboardView
        store={store}
        defaultSourceMode={
          store.session?.role === 'dashboard' && store.settings.spreadsheet.webAppUrl.trim()
            ? 'sheet'
            : 'local'
        }
        readOnlyTerminal={sessionRole === 'dashboard'}
        onGoHome={handleExitFromRestrictedView}
        onGoRegister={() => setMode('register')}
        onGoAdminSheetSetup={() => requestOpenAdmin(undefined, 'sheets')}
      />
    );
  } else if (mode === 'preopen') {
    body = (
      <PreOpenCheckView
        store={store}
        hostSync={hostSync}
        onGoHome={() => setMode('home')}
        onGoRegister={() => setMode('register')}
        onGoAdmin={(tab) => requestOpenAdmin(undefined, tab)}
      />
    );
  } else if (mode === 'admin') {
    body = (
      <AdminView
        store={store}
        hostSync={hostSync}
        initialTab={initialAdminTab}
        prefillJan={prefillAdminJan}
        onClearPrefillJan={() => setPrefillAdminJan(undefined)}
        onGoHome={() => {
          setPrefillAdminJan(undefined);
          setMode('home');
        }}
        onGoRegister={() => {
          setPrefillAdminJan(undefined);
          setMode('register');
        }}
        onGoDashboard={() => {
          setPrefillAdminJan(undefined);
          setMode('dashboard');
        }}
        onGoPreOpen={() => setMode('preopen')}
      />
    );
  } else {
    body = (
      <HomeView
        store={store}
        hostSync={hostSync}
        onLockSession={() => {
          hostSync.setEnabled(false);
          store.lockSession();
          setLinkedRoom('');
          setMode('home');
        }}
        onSelectMode={(nextMode, opts) => {
          if (nextMode === 'admin') {
            requestOpenAdmin(undefined, 'products');
            return;
          }
          if (opts?.autoStartHost) {
            hostSync.setEnabled(true);
          }
          setInitialAdminTab('products');
          setMode(nextMode);
        }}
      />
    );
  }

  return (
    <>
      {renderGlobalBanners()}
      {body}
      {hostSync.janApproval && store.isAdminAuthorized && (
        <dialog
          key={hostSync.janApproval.id}
          ref={(el) => {
            if (el && !el.open) {
              playScanCapture(store.settings.soundEnabled);
              el.showModal();
            }
          }}
          onCancel={() => hostSync.janApproval?.decide(false)}
          aria-label="バーコード登録の確認"
          className="m-auto w-96 max-w-[94vw] rounded-2xl border border-slate-200 bg-white p-6 text-slate-900 shadow-2xl backdrop:bg-black/50"
        >
          <h2 className="text-lg font-bold">バーコード登録の確認（{hostSync.janQueueSize}件待ち）</h2>
          <p className="mt-1.5 text-xs text-slate-600">{hostSync.janApproval.device} からの申請</p>
          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
            {(hostSync.janApproval.company || hostSync.janApproval.productCode) && (
              <div className="text-xs font-bold text-slate-500">
                {[
                  hostSync.janApproval.company,
                  hostSync.janApproval.productCode && `#${hostSync.janApproval.productCode}`,
                ]
                  .filter(Boolean)
                  .join(' ・ ')}
              </div>
            )}
            <p className="mt-0.5 text-base font-black text-slate-900">{hostSync.janApproval.name}</p>
            {hostSync.janApproval.price !== undefined && (
              <p className="tabular-nums mt-0.5 text-sm font-bold text-emerald-800">
                ¥{hostSync.janApproval.price.toLocaleString()}
              </p>
            )}
            <p className="mt-2 rounded-lg bg-white px-2.5 py-1.5 font-mono text-lg font-bold tracking-wider text-slate-900">
              {hostSync.janApproval.jan || 'バーコードなし'}
            </p>
          </div>
          <div className="mt-5 flex gap-3">
            <button
              type="button"
              className="flex-1 rounded-xl border border-slate-300 bg-white py-3 font-bold text-slate-700 hover:bg-slate-50"
              onClick={() => hostSync.janApproval?.decide(false)}
            >
              拒否
            </button>
            <button
              type="button"
              className="flex-1 rounded-xl bg-emerald-800 py-3 font-bold text-white hover:bg-emerald-900"
              onClick={() => hostSync.janApproval?.decide(true)}
            >
              登録を承認
            </button>
          </div>
        </dialog>
      )}
      {renderAdminElevationModal()}
    </>
  );
}

export default App;
