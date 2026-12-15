import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, ExternalLink, Receipt } from 'lucide-react';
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
  size = 152,
  compact = false,
  showActions = true,
}: CloudReceiptQrProps) {
  const receiptUrl = useMemo(
    () => buildCloudReceiptUrl(sale, bazaarName, subtitle),
    [sale, bazaarName, subtitle]
  );
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(receiptUrl, {
      width: size * 2,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [receiptUrl, size]);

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
    <div
      className={`flex items-center gap-4 rounded-xl border border-emerald-200 bg-white ${
        compact ? 'p-3' : 'p-4'
      }`}
    >
      <div
        className="shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-white p-1.5"
        style={{ width: size + 14, height: size + 14 }}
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
      </div>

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

        {showActions && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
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
          </div>
        )}
      </div>
    </div>
  );
}
