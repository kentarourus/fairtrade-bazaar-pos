import { useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Globe2,
  HeartHandshake,
  Printer,
  Receipt,
} from 'lucide-react';
import {
  formatReceiptText,
  renderReceiptToPngDataUrl,
  type CloudReceiptData,
} from '../utils/cloudReceipt';

interface CloudReceiptViewProps {
  receipt: CloudReceiptData;
}

export function CloudReceiptView({ receipt }: CloudReceiptViewProps) {
  const [copied, setCopied] = useState(false);

  const dateTimeLabel = new Date(receipt.timestamp).toLocaleString('ja-JP', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });

  const totalQty = receipt.items.reduce((s, it) => s + it.quantity, 0);

  const handleCopyText = async () => {
    try {
      await navigator.clipboard.writeText(formatReceiptText(receipt));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      // ignore
    }
  };

  const handleDownloadPng = () => {
    try {
      const dataUrl = renderReceiptToPngDataUrl(receipt);
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `receipt-${receipt.receiptNo}.png`;
      a.click();
    } catch {
      // ignore
    }
  };

  return (
    <div className="min-h-screen bg-slate-100 px-4 py-6 text-slate-900 sm:py-10">
      <div className="mx-auto max-w-md">
        <article className="overflow-hidden rounded-2xl border border-slate-300 bg-white shadow-lg">
          {/* Header */}
          <div className="bg-slate-900 px-5 py-5 text-center text-white">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-600">
              <Globe2 className="h-6 w-6" />
            </div>
            <h1 className="mt-2.5 text-lg font-black tracking-tight">{receipt.bazaarName}</h1>
            {receipt.subtitle && (
              <p className="mt-0.5 text-xs text-slate-300">{receipt.subtitle}</p>
            )}
            <div className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-[11px] font-bold text-emerald-300">
              <Receipt className="h-3.5 w-3.5" />
              お買い上げ明細（クラウドレシート）
            </div>
          </div>

          {/* Meta */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dashed border-slate-300 bg-slate-50 px-5 py-3 text-xs text-slate-600">
            <span className="font-mono font-bold text-slate-900">
              No.{receipt.receiptNo}
              {receipt.registerId ? ` / ${receipt.registerId}` : ''}
            </span>
            <span className="tabular-nums">{dateTimeLabel}</span>
          </div>

          {/* Line Items */}
          <div className="divide-y divide-slate-100 px-5 py-2">
            {receipt.items.map((item, idx) => (
              <div key={`${item.name}-${idx}`} className="flex items-start justify-between gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-bold text-slate-900">{item.name}</div>
                  <div className="tabular-nums mt-0.5 text-xs text-slate-500">
                    ¥{item.price.toLocaleString()} × {item.quantity}点
                  </div>
                </div>
                <div className="tabular-nums shrink-0 text-sm font-black text-slate-900">
                  ¥{item.subtotal.toLocaleString()}
                </div>
              </div>
            ))}
          </div>

          {/* Totals */}
          <div className="border-t-2 border-slate-900 bg-slate-50 px-5 py-4">
            <div className="flex items-baseline justify-between">
              <span className="text-sm font-bold text-slate-700">
                合計（税込・{totalQty}点）
              </span>
              <span className="tabular-nums text-3xl font-black text-emerald-700">
                ¥{receipt.totalAmount.toLocaleString()}
              </span>
            </div>
            <div className="mt-3 space-y-1 border-t border-slate-200 pt-2.5 text-xs text-slate-600">
              <div className="flex justify-between">
                <span>お預かり</span>
                <span className="tabular-nums font-bold text-slate-900">
                  ¥{receipt.receivedAmount.toLocaleString()}
                </span>
              </div>
              <div className="flex justify-between">
                <span>お釣り</span>
                <span className="tabular-nums font-bold text-slate-900">
                  {receipt.changeAmount === 0
                    ? 'ちょうど'
                    : `¥${receipt.changeAmount.toLocaleString()}`}
                </span>
              </div>
            </div>
          </div>

          {/* Producer Countries & Impact Message (when present) */}
          {(receipt.countries.length > 0 || receipt.impactMessage) && (
            <div className="border-t border-slate-200 bg-emerald-50/70 px-5 py-4">
              {receipt.countries.length > 0 && (
                <div>
                  <div className="flex items-center gap-1 text-[11px] font-black text-emerald-900">
                    <HeartHandshake className="h-3.5 w-3.5" />
                    応援した生産国
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {receipt.countries.map((c) => (
                      <span
                        key={c}
                        className="rounded-md border border-emerald-300 bg-white px-2 py-0.5 text-xs font-bold text-emerald-900"
                      >
                        {c}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {receipt.impactMessage && (
                <p className="mt-2.5 text-xs font-bold leading-relaxed text-slate-800">
                  {receipt.impactMessage}
                </p>
              )}
            </div>
          )}

          {/* Footer */}
          <div className="border-t border-slate-200 px-5 py-3 text-center text-[11px] text-slate-500">
            お買い上げありがとうございました！
          </div>
        </article>

        {/* Save / Share Actions (hidden on print) */}
        <div className="mt-4 grid grid-cols-3 gap-2 print:hidden">
          <button
            type="button"
            onClick={handleDownloadPng}
            className="inline-flex flex-col items-center justify-center gap-1 rounded-xl bg-emerald-700 px-3 py-3 text-xs font-black text-white shadow-sm hover:bg-emerald-800"
          >
            <Download className="h-4 w-4" />
            画像保存
          </button>
          <button
            type="button"
            onClick={() => void handleCopyText()}
            className="inline-flex flex-col items-center justify-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-3 text-xs font-bold text-slate-800 hover:bg-slate-50"
          >
            {copied ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
            {copied ? 'コピー済' : '明細コピー'}
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex flex-col items-center justify-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-3 text-xs font-bold text-slate-800 hover:bg-slate-50"
          >
            <Printer className="h-4 w-4" />
            印刷 / PDF
          </button>
        </div>
      </div>
    </div>
  );
}
