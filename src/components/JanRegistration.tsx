import { useEffect, useState } from 'react';
import type { JanCandidate, JanResponse } from '../types';
import type { PosSyncClient } from '../utils/sync';
import { isSupportedBarcode, normalizeJan } from '../utils/jan';

interface Props {
  noBarcode: boolean;
  onNoBarcode: () => void;
  client: PosSyncClient | null;
  jan: string;
  capture: (value: string) => void;
  waiting: boolean;
  setWaiting: (value: boolean) => void;
  disabled: boolean;
  onSaved?: () => void;
}

export function JanRegistration({ noBarcode, onNoBarcode, client, jan, capture, waiting, setWaiting, disabled, onSaved }: Props) {
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<JanResponse>();
  const [selected, setSelected] = useState<JanCandidate>();
  const [retry, setRetry] = useState(0);
  const [options, setOptions] = useState(false);
  const valid = noBarcode || isSupportedBarcode(jan);

  useEffect(() => {
    if (!client || !valid || disabled) return;
    let current = true;
    setResult(undefined);
    const timer = window.setTimeout(async () => {
      const response = await client.requestJan({ action: 'search', noBarcode, jan, query, offset });
      if (current) setResult(response);
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [client, valid, noBarcode, jan, query, offset, retry, disabled]);

  async function submit() {
    if (!client || !selected || waiting || disabled) return;
    setWaiting(true);
    const response = await client.requestJan({ action: 'bind', noBarcode, jan, productId: selected.id });
    setResult(response);
    setSelected(undefined);
    setWaiting(false);
    if ('saved' in response) {
      onSaved?.();
    }
  }

  const action = 'min-h-11 rounded-xl bg-emerald-800 px-4 font-bold text-white disabled:opacity-50';
  return (
    <section className="space-y-3 rounded-xl border border-emerald-200 bg-white p-3 text-sm text-slate-900">
      {!jan && !noBarcode ? (
        <form className="flex gap-2" onSubmit={e => { e.preventDefault(); capture(normalizeJan(input)); }}>
          <input type="text" autoCapitalize="characters" aria-label="登録するJAN" placeholder="JAN・英数字コード" value={input}
            onChange={e => setInput(e.target.value)} className="min-w-0 flex-1 rounded-xl border border-slate-300 px-3 text-base" />
          <button type="submit" className={action} disabled={disabled || !input.trim()}>商品を選ぶ</button>
        </form>
      ) : (
        <div className="flex items-center justify-between">
          <strong className="font-mono text-lg">{noBarcode ? 'バーコードなし' : jan}</strong>
          <button type="button" disabled={waiting} className="rounded-lg px-2 py-1 font-bold text-emerald-800 hover:bg-emerald-50" onClick={() => capture('')}>
            {result && 'saved' in result ? '次の登録' : noBarcode ? 'スキャンに戻る' : '読み直す'}
          </button>
        </div>
      )}
      {waiting ? <p role="status">親機で「登録を承認」を押してください。</p>
        : disabled ? <p>親機との接続・会計状態を確認してください。</p>
        : !jan && !noBarcode ? <p>登録中はカートに追加されません。</p>
        : !valid ? <p role="alert">JANまたは英字2文字＋数字10桁のコードを入力してください。</p>
        : result && 'saved' in result ? <p role="status" className="font-bold text-emerald-800">「{result.saved}」{noBarcode ? 'をバーコードなしにしました。' : 'に登録しました。'}</p>
        : selected ? (
          <>
            <p className="text-base font-bold">{selected.name}　¥{selected.price.toLocaleString()}</p>
            <div className="flex items-center justify-between gap-2">
              <button type="button" className="rounded-xl border border-slate-300 px-3 py-2 font-bold text-slate-700 hover:bg-slate-50" onClick={() => setSelected(undefined)}>選び直す</button>
              <button type="button" className={action} onClick={submit}>親機に登録申請</button>
            </div>
          </>
        ) : (
          <>
            <input type="search" aria-label="JAN未登録の商品を検索" placeholder="商品名・品番で検索（JAN未登録）"
              value={query} onChange={e => { setQuery(e.target.value); setOffset(0); setResult(undefined); }}
              className="min-h-11 w-full rounded-xl border border-slate-300 px-3 text-base" />
            {!result ? <p role="status">商品を検索中…</p>
              : 'error' in result ? <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-rose-50 px-3 py-2 text-rose-900"><span>{result.error}</span> <button type="button" className="font-bold text-emerald-800 underline" onClick={() => setRetry(v => v+1)}>再検索</button></div>
              : <>
                  {!result.items.length && <p>該当する未登録商品がありません。</p>}
                  {result.items.map(item => (
                    <button type="button" key={item.id} className="flex w-full items-center justify-between gap-2 border-b border-slate-200 py-2 text-left hover:bg-slate-50"
                      onClick={() => setSelected(item)}>
                      <span>{item.name}<small className="block text-slate-500">{item.productCode}</small></span>
                      <b className="tabular-nums">¥{item.price.toLocaleString()}</b>
                    </button>
                  ))}
                  <div className="flex justify-between font-bold text-emerald-800">
                    {offset > 0 ? <button type="button" onClick={() => setOffset(offset - 8)}>前へ</button> : <span />}
                    {result.more && <button type="button" onClick={() => setOffset(offset + 8)}>次へ</button>}
                  </div>
                </>}
          </>
        )}
      {!noBarcode && !waiting && !jan && (
        <div className="border-t border-slate-200 pt-2">
          <button type="button" className="min-h-11 w-full rounded-xl border font-bold" aria-expanded={options}
            onClick={() => setOptions(!options)}>オプション</button>
          {options && <button type="button" disabled={disabled} className={action + ' mt-2 w-full'}
            onClick={onNoBarcode}>バーコードなしの商品を選ぶ</button>}
        </div>
      )}
    </section>
  );
}
