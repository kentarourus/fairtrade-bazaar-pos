import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, ExternalLink, Maximize2, Receipt, X } from 'lucide-react';
import type { SaleRecord } from '../types';
import { buildCloudReceiptUrl } from '../utils/cloudReceipt';

interface CloudReceiptQrProps {
  sale: SaleRecord;
  bazaarName: string;
  subtitle?: string;
  size?: number;
  compact?: boolean;
  showActions?: boolean;
}

export function CloudReceiptQr({
  sale,
  bazaarName,
  subtitle,
  size = 196,
  compact = false,
  showActions = true,
}: CloudReceiptQrProps) {
  const receiptUrl = useMemo(
    () => buildCloudReceiptUrl(sale, bazaarName, subtitle),
    [sale, bazaarName, subtitle]
  );
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [zoomOpen, setZoomOpen] = useState(false);

  useEffect(() => {
    let active = true;
    QRCode.toString(receiptUrl, {
      type: 'svg',
      margin: 4,
      errorCorrectionLevel: 'L',
      color: { dark: '#000000', light: '#ffffff' },
    })
      .then((svg) => {
        if (active) {
          setQrDataUrl(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
        }
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [receiptUrl]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(receiptUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard error
    }
  };

  return (
    <>
      <div
        className={`flex flex-wrap items-center gap-4 rounded-xl border border-emerald-200 bg-white sm:flex-nowrap ${
          compact ? 'p-3' : 'p-4'
        }`}
      >
        <button
          type="button"
          onClick={() => qrDataUrl && setZoomOpen(true)}
          className="group relative shrink-0 overflow-hidden rounded-lg border border-slate-300 bg-white p-1"
          style={{ width: size + 8, height: size + 8 }}
          title="タップしてQRコードを大きく表示"
        >
          {qrDataUrl ? (
            <img
              src={qrDataUrl}
              alt={`クラウドレシートQR (${sale.receiptNo})`}
              className="h-full w-full object-contain"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-[10px] font-bold text-slate-400">
              QR生成中…
            </div>
          )}
        </button>

        <div className="min-w-0 flex-1 text-left">
          <div className="inline-flex items-center gap-1 rounded-md bg-emerald-100 px-2 py-0.5 text-[11px] font-black text-emerald-900">
            <Receipt className="h-3.5 w-3.5" />
            クラウドレシート
          </div>
          <div className="mt-1 text-xs font-black text-slate-900 sm:text-sm">
            スマホでQRを読み取ってレシート受取
          </div>
          <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500">
            カメラをかざすだけでお買い上げ明細（取引番号 {sale.receiptNo}）を表示・画像保存できます。
          </p>

          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {qrDataUrl && (
              <button
                type="button"
                onClick={() => setZoomOpen(true)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-slate-800 hover:bg-slate-100"
              >
                <Maximize2 className="h-3 w-3" />
                拡大表示
              </button>
            )}
            {showActions && (
              <>
                <a
                  href={receiptUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
                >
                  <ExternalLink className="h-3 w-3" />
                  レシートを開く
                </a>
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-emerald-900 hover:bg-emerald-100"
                >
                  {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  {copied ? 'コピー済' : 'URLをコピー'}
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {zoomOpen && qrDataUrl && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-xs"
          onClick={() => setZoomOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-slate-300 bg-white p-5 text-center shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="text-sm font-black text-slate-900">
                クラウドレシートQR（{sale.receiptNo}）
              </span>
              <button
                type="button"
                onClick={() => setZoomOpen(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
                aria-label="閉じる"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mx-auto mt-4 h-72 w-72 rounded-xl border border-slate-200 bg-white p-2">
              <img
                src={qrDataUrl}
                alt={`クラウドレシートQR 拡大 (${sale.receiptNo})`}
                className="h-full w-full object-contain"
              />
            </div>
            <p className="mt-3 text-xs font-medium text-slate-600">
              スマートフォンの標準カメラをかざしてください
            </p>
            <button
              type="button"
              onClick={() => setZoomOpen(false)}
              className="mt-3 w-full rounded-xl bg-slate-900 py-2.5 text-xs font-black text-white hover:bg-slate-800"
            >
              閉じる
            </button>
          </div>
        </div>
      )}
    </>
  );
}
