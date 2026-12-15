import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  ExternalLink,
  Laptop,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  UserCheck,
  UserX,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type { ConnectedDevice, PendingRegisterRequest } from '../types';
import { buildPairingUrl, type HostStatus } from '../utils/sync';

interface PairingModalProps {
  open: boolean;
  onClose: () => void;
  roomCode: string;
  channelId?: string;
  hostEnabled: boolean;
  hostStatus: HostStatus;
  hostError?: string;
  devices: ConnectedDevice[];
  pendingApprovals?: PendingRegisterRequest[];
  isAdminAuthorized?: boolean;
  onToggleHost: (enabled: boolean) => void;
  onRegenerateRoom: () => void;
  onApproveRegister?: (clientId: string, grantWriteKey: boolean) => void;
  onRejectRegister?: (clientId: string) => void;
  onKickDevice?: (clientId: string) => void;
}

export function PairingModal({
  open,
  onClose,
  roomCode,
  channelId,
  hostEnabled,
  hostStatus,
  hostError,
  devices,
  pendingApprovals = [],
  isAdminAuthorized = true,
  onToggleHost,
  onRegenerateRoom,
  onApproveRegister,
  onRejectRegister,
  onKickDevice,
}: PairingModalProps) {
  const [scannerQr, setScannerQr] = useState<string>('');
  const [customerQr, setCustomerQr] = useState<string>('');
  const [zoomTarget, setZoomTarget] = useState<{ label: string; src: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const scannerUrl = buildPairingUrl('scanner', roomCode, channelId);
  const customerUrl = buildPairingUrl('customer', roomCode, channelId);
  const isLocalhost =
    window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';

  useEffect(() => {
    if (!open) return;
    let active = true;
    const svgOpts = {
      type: 'svg' as const,
      margin: 4,
      errorCorrectionLevel: 'M' as const,
      color: { dark: '#000000', light: '#ffffff' },
    };
    Promise.all([
      QRCode.toString(scannerUrl, svgOpts),
      QRCode.toString(customerUrl, svgOpts),
    ]).then(([sSvg, cSvg]) => {
      if (!active) return;
      setScannerQr(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(sSvg)}`);
      setCustomerQr(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(cSvg)}`);
    });
    return () => {
      active = false;
    };
  }, [open, scannerUrl, customerUrl]);

  if (!open) return null;

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
      <div className="animate-pop-in max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-slate-300 bg-slate-50 shadow-2xl">
        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-900 px-5 py-4 text-white">
          <div className="flex items-center gap-2.5">
            <Wifi className="h-5 w-5 text-emerald-400" />
            <div>
              <h2 className="text-base font-bold">端末連携設定（常時維持・暗号化通信）</h2>
              <p className="text-xs text-slate-300">
                管理画面やライブモニターへ移動しても接続は途切れません。4桁コード＋パスワードで安全に接続します。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"
            aria-label="閉じる"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          {/* Pending Sub-Register Approval Requests */}
          {pendingApprovals.length > 0 && (
            <div className="rounded-xl border-2 border-amber-500 bg-amber-50 p-4">
              <div className="flex items-center gap-2 text-sm font-black text-amber-950">
                <ShieldAlert className="h-5 w-5 text-amber-600" />
                新しいレジ端末からの参加承認リクエスト（{pendingApprovals.length}件）
              </div>
              <div className="mt-3 space-y-2">
                {pendingApprovals.map((req) => (
                  <div
                    key={req.clientId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-white p-3"
                  >
                    <div>
                      <div className="text-xs font-black text-slate-900">{req.deviceName}</div>
                      <div className="text-[11px] text-slate-500">
                        役割: サブレジ ・ 経由: {req.transport}
                      </div>
                    </div>
                    {isAdminAuthorized ? (
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() => onApproveRegister?.(req.clientId, true)}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-800"
                        >
                          <UserCheck className="h-3.5 w-3.5" />
                          承認（書込可）
                        </button>
                        <button
                          type="button"
                          onClick={() => onApproveRegister?.(req.clientId, false)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-800 hover:bg-slate-100"
                        >
                          承認（閲覧のみ）
                        </button>
                        <button
                          type="button"
                          onClick={() => onRejectRegister?.(req.clientId)}
                          className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-700"
                        >
                          <UserX className="h-3.5 w-3.5" />
                          拒否
                        </button>
                      </div>
                    ) : (
                      <span className="text-xs font-bold text-amber-800">
                        承認には管理者権限が必要です
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Host Status Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-300 bg-white p-4">
            <div className="flex items-center gap-3">
              <div
                className={`flex h-11 w-11 items-center justify-center rounded-lg ${
                  hostEnabled && hostStatus === 'ready'
                    ? 'bg-emerald-600 text-white'
                    : hostEnabled && hostStatus === 'starting'
                    ? 'bg-amber-500 text-white'
                    : 'bg-slate-200 text-slate-600'
                }`}
              >
                {hostEnabled ? <Wifi className="h-5 w-5" /> : <WifiOff className="h-5 w-5" />}
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-slate-500">
                    4桁の数字コード（暗号化中継・パスワード保護）
                  </span>
                  <span
                    className={`rounded px-2 py-0.5 text-[11px] font-bold ${
                      !hostEnabled
                        ? 'bg-slate-200 text-slate-700'
                        : hostStatus === 'ready'
                        ? 'bg-emerald-100 text-emerald-800'
                        : hostStatus === 'starting'
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-red-100 text-red-800'
                    }`}
                  >
                    {!hostEnabled
                      ? '連携OFF（単独レジ）'
                      : hostStatus === 'ready'
                      ? '待機中（接続OK）'
                      : hostStatus === 'starting'
                      ? '起動中...'
                      : '注意'}
                  </span>
                </div>
                <div className="mt-0.5 flex items-center gap-2">
                  <span className="font-mono text-2xl font-black tracking-[0.2em] text-slate-900">
                    {roomCode}
                  </span>
                  <button
                    type="button"
                    onClick={() => copyText('code', roomCode)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-100"
                  >
                    {copiedKey === 'code' ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    コピー
                  </button>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {isAdminAuthorized && (
                <button
                  type="button"
                  onClick={onRegenerateRoom}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  再発行
                </button>
              )}
              <button
                type="button"
                onClick={() => onToggleHost(!hostEnabled)}
                className={`rounded-lg px-4 py-2 text-xs font-bold text-white transition ${
                  hostEnabled
                    ? 'bg-slate-700 hover:bg-slate-800'
                    : 'bg-emerald-700 hover:bg-emerald-800'
                }`}
              >
                {hostEnabled ? '連携を停止' : '連携を開始'}
              </button>
            </div>
          </div>

          {hostError && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-950">
              {hostError}
            </div>
          )}

          {isLocalhost && (
            <div className="rounded-lg border border-sky-300 bg-sky-50 px-3.5 py-2.5 text-xs leading-relaxed text-sky-950">
              <strong>ローカル検証モード（localhost）：</strong>
              下の「別タブで開く」で同一PC上の3画面連携をすぐテストできます。スマホやChromebookと接続する際は、公開HTTPS URLで開いてください。
            </div>
          )}

          {/* QR Grid */}
          <div className="grid gap-4 sm:grid-cols-2">
            {/* Scanner */}
            <div className="flex flex-col items-center rounded-xl border border-slate-300 bg-white p-4 text-center">
              <div className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1 text-xs font-bold text-white">
                <Smartphone className="h-3.5 w-3.5 text-emerald-400" />
                ハンドスキャナー（スマホ用）
              </div>
              <p className="mt-1.5 text-xs text-slate-600">
                QRコードを読み取ってパスワードを入力すると接続できます
              </p>
              <button
                type="button"
                onClick={() =>
                  scannerQr && setZoomTarget({ label: 'ハンドスキャナー（スマホ用）QR', src: scannerQr })
                }
                className="my-3 flex h-52 w-52 items-center justify-center rounded-lg border border-slate-200 bg-white p-1"
                title="タップして拡大表示"
              >
                {scannerQr ? (
                  <img src={scannerQr} alt="スキャナー接続QR" className="h-full w-full" />
                ) : (
                  <div className="text-xs text-slate-400">生成中...</div>
                )}
              </button>
              <div className="flex w-full gap-2">
                <button
                  type="button"
                  onClick={() => copyText('scanner', scannerUrl)}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                >
                  {copiedKey === 'scanner' ? (
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  URLコピー
                </button>
                <a
                  href={scannerUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-slate-900 px-3 py-2 text-xs font-bold text-white hover:bg-slate-800"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  別タブで開く
                </a>
              </div>
            </div>

            {/* Customer Display */}
            <div className="flex flex-col items-center rounded-xl border border-slate-300 bg-white p-4 text-center">
              <div className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 px-3 py-1 text-xs font-bold text-white">
                <Laptop className="h-3.5 w-3.5" />
                お客さん向け画面（Chromebook用）
              </div>
              <p className="mt-1.5 text-xs text-slate-600">
                ChromebookでURLを開くか4桁コード＋パスワードを入力してください
              </p>
              <button
                type="button"
                onClick={() =>
                  customerQr &&
                  setZoomTarget({ label: 'お客さん向け画面（Chromebook用）QR', src: customerQr })
                }
                className="my-3 flex h-52 w-52 items-center justify-center rounded-lg border border-slate-200 bg-white p-1"
                title="タップして拡大表示"
              >
                {customerQr ? (
                  <img src={customerQr} alt="お客さん画面接続QR" className="h-full w-full" />
                ) : (
                  <div className="text-xs text-slate-400">生成中...</div>
                )}
              </button>
              <div className="flex w-full gap-2">
                <button
                  type="button"
                  onClick={() => copyText('customer', customerUrl)}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                >
                  {copiedKey === 'customer' ? (
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  URLコピー
                </button>
                <a
                  href={customerUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-800"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  別タブで開く
                </a>
              </div>
            </div>
          </div>

          {/* Connected Devices with Kick / Force Disconnect */}
          <div className="rounded-xl border border-slate-300 bg-white p-4">
            <h3 className="text-xs font-bold text-slate-500">
              接続中の子機端末（{devices.length}台）
            </h3>
            {devices.length === 0 ? (
              <p className="mt-2 text-xs text-slate-500">
                接続中の端末はありません。上のQRコードまたは4桁コードから接続するとここに表示されます。
              </p>
            ) : (
              <div className="mt-2 flex flex-wrap gap-2">
                {devices.map((d) => (
                  <div
                    key={d.peerId}
                    className="inline-flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-950"
                  >
                    <span className="h-2 w-2 rounded-full bg-emerald-600" />
                    {d.role === 'scanner' ? (
                      <Smartphone className="h-3.5 w-3.5 text-slate-700" />
                    ) : (
                      <Laptop className="h-3.5 w-3.5 text-emerald-700" />
                    )}
                    <span>{d.deviceName}</span>
                    <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                      {d.role === 'scanner'
                        ? 'スキャナー'
                        : d.role === 'customer'
                        ? 'お客さん画面'
                        : d.role === 'dashboard'
                        ? 'モニター'
                        : 'サブレジ'}
                      ・{d.transport === 'local' ? '同一PC' : d.transport === 'peer' ? 'P2P' : 'HTTPS'}
                    </span>
                    {isAdminAuthorized && onKickDevice && (
                      <button
                        type="button"
                        onClick={() => onKickDevice(d.peerId)}
                        className="ml-1 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-black text-red-700 hover:bg-red-600 hover:text-white"
                        title="この端末を強制切断する"
                      >
                        切断
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {zoomTarget && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-xs"
          onClick={() => setZoomTarget(null)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-slate-300 bg-white p-5 text-center shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="text-sm font-black text-slate-900">{zoomTarget.label}</span>
              <button
                type="button"
                onClick={() => setZoomTarget(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
                aria-label="閉じる"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mx-auto mt-4 h-[300px] w-[300px] rounded-xl border border-slate-200 bg-white p-2">
              <img src={zoomTarget.src} alt={zoomTarget.label} className="h-full w-full" />
            </div>
            <button
              type="button"
              onClick={() => setZoomTarget(null)}
              className="mt-4 w-full rounded-xl bg-slate-900 py-2.5 text-xs font-black text-white hover:bg-slate-800"
            >
              閉じる
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
