import { expect, it, vi, afterEach } from 'vitest';
import { PosSyncClient } from '../src/utils/sync';

const peers = vi.hoisted(() => [] as any[]);
vi.mock('peerjs', () => {
  class FakeLink {
    handlers = new Map();
    on(name: string, handler: Function) { this.handlers.set(name, handler); }
    open = true;
    send = vi.fn();
    close = vi.fn();
  }
  return { default: class extends FakeLink {
    link = new FakeLink();
    constructor() { super(); peers.push(this); }
    connect() { return this.link; }
    destroy = vi.fn();
  }};
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); peers.length = 0; });

it('restores scanner peer after a close, without relaying healthy pings or replaying scans', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('BroadcastChannel', undefined);
  vi.stubGlobal('EventSource', undefined);
  const fetch = vi.fn(async () => ({ok:false}));
  vi.stubGlobal('fetch', fetch);
  const status = vi.fn();
  const client = new PosSyncClient('1234','scanner','test',{onStatusChange:status});
  client.connect();
  function welcome(i: number) {
    const peer = peers[i];
    peer.handlers.get('open')();
    peer.link.handlers.get('open')();
    peer.link.handlers.get('data')({msgId:'welcome'+i,payload:{type:'WELCOME'}});
    expect(status).toHaveBeenLastCalledWith('connected','peer');
  }
  welcome(0);
  await vi.advanceTimersByTimeAsync(5000);
  expect(fetch).not.toHaveBeenCalled();
  expect(peers[0].link.send.mock.calls.at(-1)[0].payload.type).toBe('PING');
  peers[0].link.handlers.get('close')();
  expect(peers).toHaveLength(2);
  welcome(1);
  expect(peers[1].link.send.mock.calls.map((c:any) => c[0].payload.type)).toEqual(['HELLO']);
  client.disconnect();
  window.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(60000);
  expect(peers).toHaveLength(2);
});

it('recovers a missed next-customer update and ignores delayed payment messages', () => {
  vi.useFakeTimers();
  vi.stubGlobal('BroadcastChannel', undefined);
  vi.stubGlobal('EventSource', undefined);
  const phases: string[] = [];
  const client = new PosSyncClient('1234','scanner','test',{
    onStatusChange:vi.fn(),
    onCustomerState:s=>phases.push(s.phase),
    onScannerState:s=>phases.push(s.phase),
  });
  client.connect();
  peers[0].handlers.get('open')();
  const send = peers[0].link.handlers.get('data');
  send({msgId:'w',payload:{type:'WELCOME'}});
  send({msgId:'a',payload:{type:'CUSTOMER_STATE',state:{phase:'completed',updatedAt:10}}});
  send({msgId:'b',payload:{type:'PONG',scannerState:{phase:'idle',updatedAt:20}}});
  send({msgId:'c',payload:{type:'CUSTOMER_STATE',state:{phase:'completed',updatedAt:10}}});
  send({msgId:'d',payload:{type:'PONG',scannerState:{phase:'completed',updatedAt:10}}});
  expect(phases).toEqual(['completed','idle']);
  client.disconnect();
});
