import {
  AlertTriangle,
  CheckCircle2,
  CloudOff,
  Lock,
  RefreshCw,
  UploadCloud,
} from 'lucide-react';
import type { SheetSyncState } from '../hooks/usePosStore';

interface SyncStatusBadgeProps {
  state: SheetSyncState;
  pendingCount: number;
  lastSyncedAt?: number;
  lastError?: string | null;
  conflictCount?: number;
  compact?: boolean;
  onClick?: () => void;
}

export function SyncStatusBadge({
  state,
  pendingCount,
  lastSyncedAt,
  lastError,
  conflictCount = 0,
  compact = false,
  onClick,
}: SyncStatusBadgeProps) {
  const timeText = lastSyncedAt
    ? new Date(lastSyncedAt).toLocaleTimeString('ja-JP', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : null;

  let tone = 'bg-slate-800 text-slate-300 border-slate-700';
  let dot = 'bg-slate-400';
  let label = '端末のみ';
  let Icon = CloudOff;

  if (conflictCount > 0) {
    tone = 'bg-red-700 text-white border-red-500';
    dot = 'bg-red-200 animate-pulse';
    label = `競合 ${conflictCount}件`;
    Icon = AlertTriangle;
  } else if (state === 'syncing') {
    tone = 'bg-sky-700 text-white border-sky-500';
    dot = 'bg-sky-200 animate-pulse';
    label = pendingCount ? `送信中（残り${pendingCount}件）` : '同期中';
    Icon = RefreshCw;
  } else if (state === 'error') {
    tone = 'bg-red-700 text-white border-red-500';
    dot = 'bg-red-200';
    label = pendingCount > 0 ? `接続エラー(未送信${pendingCount})` : '接続エラー';
    Icon = AlertTriangle;
  } else if (state !== 'local_only' && (state === 'pending' || pendingCount > 0)) {
    tone = 'bg-amber-600 text-white border-amber-400';
    dot = 'bg-amber-200';
    label = `未送信 ${pendingCount}件`;
    Icon = UploadCloud;
  } else if (state === 'readonly') {
    tone = 'bg-slate-800 text-sky-200 border-sky-700/60';
    dot = 'bg-sky-400';
    label = '閲覧専用';
    Icon = Lock;
  } else if (state === 'synced') {
    tone = 'bg-emerald-900/90 text-emerald-200 border-emerald-500/50';
    dot = 'bg-emerald-400';
    label = timeText && !compact ? `同期完了 (${timeText})` : '同期完了';
    Icon = CheckCircle2;
  } else if (state === 'idle') {
    tone = 'bg-slate-800 text-emerald-200 border-slate-600';
    dot = 'bg-emerald-400';
    label = '同期待機中';
    Icon = CheckCircle2;
  }

  const title = [
    label,
    timeText ? `最終同期成功: ${timeText}` : 'まだ同期されていません',
    lastError ? `エラー: ${lastError}` : '',
  ]
    .filter(Boolean)
    .join(' / ');

  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-bold transition hover:brightness-110 ${tone}`}
    >
      <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
      <Icon className={`h-3.5 w-3.5 shrink-0 ${state === 'syncing' ? 'animate-spin' : ''}`} />
      <span className={compact ? 'hidden sm:inline' : ''}>{label}</span>
    </button>
  );
}
