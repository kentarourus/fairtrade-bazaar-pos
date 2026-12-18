import { it, expect, vi, afterEach } from 'vitest';
import { registerSessionToSpreadsheet } from '../src/utils/sheets';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('retries only lock refusals and keeps subsequent writes in order', async () => {
  vi.useFakeTimers();
  const responses = [
    {ok:false,error:'ロックのタイムアウト: 別のプロセスがロックを保持している時間が長すぎました。'},
    {ok:false,error:'LOCK_BUSY'}, {ok:true}, {ok:false,error:'auth'}
  ];
  const sent: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
    sent.push(JSON.parse(init.body).code4);
    return {text:async () => JSON.stringify(responses.shift())};
  }));
  const send = (code4:string) => registerSessionToSpreadsheet('https://example.test', {code4,passHash:'test'}, 'test');
  const jobs = [send('1111'),send('2222')];
  await vi.runAllTimersAsync();
  expect((await Promise.all(jobs)).map(r => r.ok)).toEqual([true,false]);
  expect(sent).toEqual(['1111','1111','1111','2222']);
});
