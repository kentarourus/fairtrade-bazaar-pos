import { useEffect, useState } from 'react';
import type { AppMode } from './types';
import { usePosStore } from './hooks/usePosStore';
import { SessionGateView } from './views/SessionGateView';
import { HomeView } from './views/HomeView';
import { RegisterView } from './views/RegisterView';
import { ScannerView } from './views/ScannerView';
import { CustomerView } from './views/CustomerView';
import { DashboardView } from './views/DashboardView';
import { AdminView, type AdminTab } from './views/AdminView';
import { normalizeRoomCode } from './utils/sync';

function readInitialRoute(): { mode: AppMode; room: string } {
  const params = new URLSearchParams(window.location.search);
  const rawMode = params.get('mode');
  const rawRoom = params.get('room') ?? '';
  const validModes: AppMode[] = [
    'home',
    'register',
    'scanner',
    'customer',
    'dashboard',
    'admin',
  ];
  const mode: AppMode = validModes.includes(rawMode as AppMode)
    ? (rawMode as AppMode)
    : 'home';
  return { mode, room: normalizeRoomCode(rawRoom) };
}

export function App() {
  const store = usePosStore();
  const initial = readInitialRoute();

  const [mode, setMode] = useState<AppMode>(initial.mode);
  const [linkedRoom, setLinkedRoom] = useState<string>(initial.room);
  const [autoHost, setAutoHost] = useState<boolean>(false);
  const [prefillAdminJan, setPrefillAdminJan] = useState<string | undefined>(undefined);
  const [initialAdminTab, setInitialAdminTab] = useState<AdminTab>('products');

  useEffect(() => {
    if (store.sessionUnlocked && mode === 'home' && window.location.search) {
      const cleanUrl = `${window.location.pathname}${window.location.hash}`;
      window.history.replaceState({}, '', cleanUrl);
    }
  }, [store.sessionUnlocked, mode]);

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
        initialJoinMode={mode !== 'home' ? mode : undefined}
        onUnlocked={(targetMode, opts) => {
          if (opts?.roomCode) setLinkedRoom(opts.roomCode);
          setAutoHost(Boolean(opts?.autoStartHost));
          setMode(targetMode);
        }}
      />
    );
  }

  const activeRoomCode = linkedRoom || store.session?.code4 || store.roomCode;
  const activePassHash = store.session?.passHash;

  if (mode === 'register') {
    return (
      <RegisterView
        store={store}
        initialHostEnabled={autoHost}
        onGoHome={() => {
          setAutoHost(false);
          setMode('home');
        }}
        onOpenDashboard={() => setMode('dashboard')}
        onOpenAdminWithJan={(jan, targetTab) => {
          setPrefillAdminJan(jan);
          setInitialAdminTab(targetTab ?? 'products');
          setMode('admin');
        }}
      />
    );
  }

  if (mode === 'scanner') {
    return (
      <ScannerView
        initialRoomCode={activeRoomCode}
        authHash={activePassHash}
        soundEnabled={store.settings.soundEnabled}
        onToggleSound={() =>
          store.updateSettings({ soundEnabled: !store.settings.soundEnabled })
        }
        onGoHome={() => {
          setLinkedRoom('');
          setMode('home');
        }}
        onSwitchToStandaloneRegister={() => {
          setAutoHost(false);
          setMode('register');
        }}
      />
    );
  }

  if (mode === 'customer') {
    return (
      <CustomerView
        initialRoomCode={activeRoomCode}
        authHash={activePassHash}
        localPreviewState={store.customerDisplayState}
        onGoHome={() => {
          setLinkedRoom('');
          setMode('home');
        }}
      />
    );
  }

  if (mode === 'dashboard') {
    return (
      <DashboardView
        store={store}
        defaultSourceMode={
          store.session?.role === 'dashboard' && store.settings.spreadsheet.webAppUrl.trim()
            ? 'sheet'
            : 'local'
        }
        onGoHome={() => setMode('home')}
        onGoRegister={() => setMode('register')}
        onGoAdminSheetSetup={() => {
          setInitialAdminTab('sheets');
          setMode('admin');
        }}
      />
    );
  }

  if (mode === 'admin') {
    return (
      <AdminView
        store={store}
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
      />
    );
  }

  return (
    <HomeView
      store={store}
      onLockSession={() => {
        store.lockSession();
        setLinkedRoom('');
        setAutoHost(false);
        setMode('home');
      }}
      onSelectMode={(nextMode, opts) => {
        setAutoHost(Boolean(opts?.autoStartHost));
        setInitialAdminTab('products');
        setMode(nextMode);
      }}
    />
  );
}

export default App;
