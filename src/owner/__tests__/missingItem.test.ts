// Finale fix 3: "added" is never shown or spoken for an item this app's list does not have. The
// list is fetched once and the command applied with it; still missing = an error, nothing done.
import type { VoiceResponse } from '@shared/contracts/voice.ts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setUiLanguage, t } from '@/lib/i18n.ts';

import { missingItems } from '../applyIntents.ts';
import { useBillStore } from '../billStore.ts';

const invokeVoice = vi.hoisted(() => vi.fn());
const speak = vi.hoisted(() => vi.fn());
const setPrice = vi.hoisted(() => vi.fn());
const receiveStock = vi.hoisted(() => vi.fn());
const getCatalogue = vi.hoisted(() => vi.fn());

vi.mock('@/lib/db.ts', () => ({ markOrderReady: vi.fn(), markBillPaid: vi.fn(), getBriefing: vi.fn(), getCatalogue, createProduct: vi.fn(), setPrice, getExpiring: vi.fn() }));
vi.mock('@/lib/voice.ts', () => ({ invokeVoice, invokeVoiceAudio: vi.fn(), ttsLanguage: () => 'en' }));
vi.mock('@/session/store.ts', () => ({ useSession: { getState: () => ({ shop: { id: 'shop', name: 'S', upi_vpa: null } }) } }));
vi.mock('@/ui/Toast', () => ({ showToast: vi.fn(), hideToast: vi.fn() }));
vi.mock('@/voice/tts', () => ({ createTts: () => ({ speak, cancel: vi.fn() }) }));
vi.mock('../stock.ts', async (orig) => ({ ...(await orig<typeof import('../stock.ts')>()), receiveStock, removeStock: vi.fn() }));

const { useOwnerVoice } = await import('../ownerVoice.ts');
const { stopCatalogueRetry, useOwnerCatalogue } = await import('../catalogueStore.ts');

const item = (id: string, name: string) => ({ shop_product_id: id, product_id: `p-${id}`, name, brand: null, category: 'x', pack_size: null, unit: 'pcs' as const, is_loose: false, price_paise: 2000, mrp_paise: 2000, stock: 5, reorder_level: 1, gtin: null });
const surf = item('surf', 'Surf');
const murukku = item('murukku', 'Kumar Murukku');
const ECHO = 'Bill 1: 2 Kumar Murukku';
const reply = (intents: unknown[], echo = ECHO): VoiceResponse => ({ transcript: 'bill 1 rendu Kumar Murukku', language: 'en-IN', intents, echo_text: echo, model: null, fast_path: true, timings: {} }) as unknown as VoiceResponse;
const add = { type: 'add_items', bill_no: 1, items: [{ shop_product_id: 'murukku', qty: 2, unit: 'pcs', spoken: 'Kumar Murukku', confidence: 1 }] };
const lines = () => (useBillStore.getState().bills[1]?.lines ?? []).map((l) => [l.shop_product_id, l.qty]);
const say = () => useOwnerVoice.getState().sendText('bill 1 rendu Kumar Murukku');

beforeEach(() => {
  for (const m of [invokeVoice, speak, setPrice, receiveStock, getCatalogue]) m.mockReset();
  const index = new Map([['surf', surf]]);
  useOwnerCatalogue.setState({ shopId: 'shop', items: [surf], index, ready: Promise.resolve(index) } as never);
  useBillStore.setState({ bills: {}, active: null, history: [] } as never);
  useOwnerVoice.getState().clear();
  useOwnerVoice.setState({ busy: false });
  setUiLanguage('en');
  return stopCatalogueRetry;
});

describe('an item the app does not know', () => {
  it('added on another device: the list is fetched once, then the line is there and the reply is spoken', async () => {
    invokeVoice.mockResolvedValue(reply([add]));
    getCatalogue.mockResolvedValue([surf, murukku]);
    await say();
    expect(getCatalogue).toHaveBeenCalledTimes(1);
    expect(lines()).toEqual([['murukku', 2]]);
    expect(speak).toHaveBeenCalledWith(ECHO, 'en');
  });

  it.each(['en', 'ta', 'hi'] as const)('still missing (%s): an error line, the reply is neither shown nor spoken, no bill line', async (lang) => {
    setUiLanguage(lang);
    invokeVoice.mockResolvedValue(reply([add, { type: 'add_items', items: [{ shop_product_id: 'surf', qty: 1, unit: 'pcs', spoken: 'surf', confidence: 1 }] }]));
    getCatalogue.mockResolvedValue([surf]);
    await say();
    expect(getCatalogue).toHaveBeenCalledTimes(1);
    expect(useBillStore.getState().bills).toEqual({});
    expect(useOwnerVoice.getState().feedback).toMatchObject({ kind: 'error', text: t('voice.itemMissing') });
    expect(speak.mock.calls).toEqual([[t('voice.itemMissing'), lang]]);
    expect(useOwnerVoice.getState().lastRun?.ok).toBe(false);
  });

  it('the list never loaded (no network at counter start): fetched on the first command', async () => {
    useOwnerCatalogue.setState({ items: [], index: new Map(), ready: Promise.resolve(new Map()) } as never);
    invokeVoice.mockResolvedValue(reply([add]));
    getCatalogue.mockResolvedValue([surf, murukku]);
    await say();
    expect(lines()).toEqual([['murukku', 2]]);
  });

  it('a receipt or a rate for it writes nothing', async () => {
    getCatalogue.mockResolvedValue([surf]);
    for (const i of [{ type: 'receive_stock', items: [{ shop_product_id: 'murukku', qty: 5 }] }, { type: 'set_price', shop_product_id: 'murukku', price_paise: 100 }]) {
      invokeVoice.mockResolvedValue(reply([i]));
      await say();
    }
    expect(receiveStock).not.toHaveBeenCalled();
    expect(setPrice).not.toHaveBeenCalled();
    expect(useOwnerVoice.getState().feedback?.kind).toBe('error');
  });

  it('a choice chip for it: fetched on the tap', async () => {
    useOwnerVoice.setState({ clarifications: [{ type: 'ask_clarification', question: 'Which one?', options: [{ shop_product_id: 'murukku', label: 'Kumar Murukku' }], spoken_phrase: 'murukku', then: 'add_items', qty: 2 }] as never });
    getCatalogue.mockResolvedValue([surf, murukku]);
    await useOwnerVoice.getState().pickChip(0, 'murukku');
    expect(lines()).toEqual([['murukku', 2]]);
  });

  it('a known item fetches nothing', async () => {
    invokeVoice.mockResolvedValue(reply([{ ...add, items: [{ ...add.items[0], shop_product_id: 'surf' }] }]));
    await say();
    expect(getCatalogue).not.toHaveBeenCalled();
    expect(lines()).toEqual([['surf', 2]]);
  });
});

describe('missingItems', () => {
  it('set_qty of a line already on a bill needs no list; stock questions and chips only ask for a fresh one', () => {
    const state = { bills: { 1: { lines: [{ shop_product_id: 'x' }] } }, active: 1 } as never;
    expect(missingItems([{ type: 'set_qty', shop_product_id: 'x', qty: 2 }], new Map(), state)).toEqual({ acts: [], asks: [] });
    expect(missingItems([{ type: 'query_stock', shop_product_ids: ['y'] }], new Map(), state)).toEqual({ acts: [], asks: ['y'] });
  });
});
