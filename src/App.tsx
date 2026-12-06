import { useEffect, useState } from 'react';
import type { AppMode } from './types';
import { usePosStore } from './hooks/usePosStore';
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
    if (mode === 'home' && window.location.search) {
      const cleanUrl = `${window.location.pathname}${window.location.hash}`;
      window.history.replaceState({}, '', cleanUrl);
    }
  }, [mode]);

  if (!store.loaded) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-100 text-sm font-bold text-slate-700">
        フェアトレードバザー POS を起動中...
      </div>
    );
  }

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
        initialRoomCode={linkedRoom}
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
        initialRoomCode={linkedRoom}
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
      onSelectMode={(nextMode, opts) => {
        setAutoHost(Boolean(opts?.autoStartHost));
        setInitialAdminTab('products');
        setMode(nextMode);
      }}
    />
  );
}

export default App;
