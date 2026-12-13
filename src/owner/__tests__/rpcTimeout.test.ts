import type { VoiceResponse } from '@shared/contracts/voice.ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useBillStore } from '../billStore.ts';
import { RPC_TIMEOUT_MS, SLOW_NETWORK_MESSAGE } from '../rpcTimeout.ts';

const pickupOrderToBill = vi.hoisted(() => vi.fn());
const receiveStock = vi.hoisted(() => vi.fn());
const removeStock = vi.hoisted(() => vi.fn());
const markOrderReady = vi.hoisted(() => vi.fn());
const invokeVoice = vi.hoisted(() => vi.fn());
const speak = vi.hoisted(() => vi.fn());

vi.mock('@/lib/db.ts', () => ({ markOrderReady, markBillPaid: vi.fn(), getBriefing: vi.fn(), getCatalogue: vi.fn() }));
vi.mock('@/lib/voice.ts', () => ({ invokeVoice, invokeVoiceAudio: vi.fn(), ttsLanguage: () => 'en' }));
vi.mock('@/session/store.ts', () => ({ useSession: { getState: () => ({ shop: { id: 'shop', name: 'S', upi_vpa: null } }) } }));
vi.mock('@/ui/Toast', () => ({ showToast: vi.fn(), hideToast: vi.fn() }));
vi.mock('@/voice/tts', () => ({ createTts: () => ({ speak, cancel: vi.fn() }) }));
vi.mock('../pickup.ts', () => ({ pickupOrderToBill }));
vi.mock('../stock.ts', async (orig) => ({ ...(await orig<typeof import('../stock.ts')>()), receiveStock, removeStock }));

const { useOwnerVoice, liveDeps } = await import('../ownerVoice.ts');
const { useOwnerCatalogue } = await import('../catalogueStore.ts');

const never = () => new Promise<never>(() => {});
const reply = (intents: unknown[]): VoiceResponse =>
  ({ transcript: 'x', language: 'en', intents, echo_text: 'done', resolved: {} }) as unknown as VoiceResponse;

describe('owner voice RPC timeouts', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    speak.mockReset();
    pickupOrderToBill.mockReset();
    receiveStock.mockReset();
    removeStock.mockReset();
    markOrderReady.mockReset();
    invokeVoice.mockReset();
    useBillStore.setState({ bills: {}, active: 1 } as never);
    useOwnerVoice.getState().clear();
    useOwnerVoice.setState({ busy: false });
  });
  afterEach(() => vi.useRealTimers());

  it('pickup that never answers gives up after 15 s, releases busy, speaks the message, bills unchanged', async () => {
    pickupOrderToBill.mockImplementation(never);
    invokeVoice.mockResolvedValue(reply([{ type: 'pickup_order', order_code: '4821' }]));
    const billsBefore = useBillStore.getState().bills;

    const run = useOwnerVoice.getState().sendText('4821 pickup');
    await vi.advanceTimersByTimeAsync(RPC_TIMEOUT_MS - 1);
    expect(useOwnerVoice.getState().busy).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    await run;

    const s = useOwnerVoice.getState();
    expect(s.busy).toBe(false);
    expect(s.feedback).toMatchObject({ kind: 'error', text: SLOW_NETWORK_MESSAGE });
    expect(speak).toHaveBeenCalledWith(SLOW_NETWORK_MESSAGE, 'en');
    expect(useBillStore.getState().bills).toBe(billsBefore);
    expect(s.undo).toBeNull();
  });

  it('receive stock that never answers gives up, leaves no Undo and shows no stock line', async () => {
    receiveStock.mockImplementation(never);
    const index = new Map([['p1', { shop_product_id: 'p1', name: 'Surf', unit: 'pcs', is_loose: false }]]);
    useOwnerCatalogue.setState({ shopId: 'shop', items: [...index.values()], index, ready: Promise.resolve(index) } as never);
    invokeVoice.mockResolvedValue(reply([{ type: 'receive_stock', items: [{ shop_product_id: 'p1', qty: 10 }] }]));

    const run = useOwnerVoice.getState().sendText('10 Surf aaya');
    await vi.advanceTimersByTimeAsync(RPC_TIMEOUT_MS);
    await run;

    const s = useOwnerVoice.getState();
    expect(s.busy).toBe(false);
    expect(s.feedback?.text).toContain(SLOW_NETWORK_MESSAGE);
    expect(s.stock).toEqual([]);
    expect(s.undo).toBeNull();
    expect(speak).toHaveBeenCalled();
  });

  it('mark order ready and Undo-stock RPCs time out too', async () => {
    markOrderReady.mockImplementation(never);
    removeStock.mockImplementation(never);
    const deps = liveDeps(new Map());
    const ready = deps.markOrderReady('4821');
    const undo = deps.unreceive('p1', 5);
    const assertions = Promise.all([expect(ready).rejects.toThrow(SLOW_NETWORK_MESSAGE), expect(undo).rejects.toThrow(SLOW_NETWORK_MESSAGE)]);
    await vi.advanceTimersByTimeAsync(RPC_TIMEOUT_MS);
    await assertions;
  });

  it('a prompt success is unchanged and leaves no timer behind', async () => {
    receiveStock.mockResolvedValue({ stock: 23 });
    const deps = liveDeps(new Map());
    await expect(deps.receive('p1', 10)).resolves.toEqual({ stock: 23 });
    expect(vi.getTimerCount()).toBe(0);
  });
});
