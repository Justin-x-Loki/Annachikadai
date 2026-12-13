// Distributor mode (0023): voice replies on the Supply screen become draft lines, questions or a
// spoken "send?" confirm; nothing touches a bill.
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Intent } from '@shared/contracts/intents.ts';
import type { CatalogueItem } from '@shared/contracts/types.ts';
import type { VoiceResponse } from '@shared/contracts/voice.ts';

const placeSupplyOrder = vi.fn();
vi.mock('@/lib/supplyDb', () => ({
  placeSupplyOrder: (...a: unknown[]) => placeSupplyOrder(...a),
  getShopDistributor: vi.fn(),
  getPriceList: vi.fn(),
  getSupplyCredit: vi.fn(async () => ({ distributor_id: 'd1', credit_paise: 0, due_paise: 0 })),
}));

const { useSupplyDraft } = await import('../supplyDraft.ts');
const { handleSupplyReply, pickSupplyOption, pickSupplyQty, planSupply, supplyPending, useSupplyVoice } = await import('../supplyVoice.ts');

function item(id: string): CatalogueItem {
  return { shop_product_id: `sp-${id}`, product_id: `p-${id}`, name: id, brand: null, category: 'x', pack_size: 1, unit: 'pcs', is_loose: false, price_paise: 2000, mrp_paise: 2000, stock: 20, reorder_level: 5 };
}
const index = new Map(['surf', 'maggi', 'tea'].map((k) => [`sp-${k}`, item(k)]));

function reply(transcript: string, intents: Intent[], echo = ''): VoiceResponse {
  return { transcript, intents, echo_text: echo, model: null, fast_path: true, timings: { total_ms: 1 } };
}
const receive = (id: string, qty: number): Intent => ({ type: 'receive_stock', items: [{ shop_product_id: `sp-${id}`, qty }] });

beforeEach(() => {
  placeSupplyOrder.mockReset();
  useSupplyDraft.setState({
    lines: [], kind: 'restock', prices: new Map([['p-surf', 1700], ['p-maggi', 1200], ['p-tea', 9000]]), load: 'ready',
    sending: false, confirming: false, distributor: { id: 'd1', name: 'Chennai Wholesale', area: 'x', phone: null, upi_vpa: 'a@b' },
  });
  useSupplyVoice.setState({ ask: null, qtyFor: null, feedback: null });
});

describe('planSupply', () => {
  it('lines from receive_stock and add_items; bill intents are blocked', () => {
    const p = planSupply(
      [
        receive('surf', 10),
        { type: 'add_items', items: [{ shop_product_id: 'sp-maggi', qty: 5, unit: 'pcs', spoken: 'maggi', confidence: 1 }] },
        { type: 'mark_paid', mode: 'cash' },
        { type: 'switch_bill', bill_no: 2 },
      ],
      index,
    );
    expect(p.adds.map((a) => [a.item.name, a.qty])).toEqual([['surf', 10], ['maggi', 5]]);
    expect(p.blocked).toEqual(['mark_paid', 'switch_bill']);
  });

  it('a one-option question with no number is "how many?"; several options is "which one?"', () => {
    const one = planSupply([{ type: 'ask_clarification', question: 'How many to order?', options: [{ shop_product_id: 'sp-tea', label: 'Tea' }], spoken_phrase: 'tea', then: 'receive_stock' }], index);
    expect(one.qtyFor).toEqual({ shop_product_id: 'sp-tea', label: 'tea' });
    const many = planSupply([{ type: 'ask_clarification', question: 'Which?', options: [{ shop_product_id: 'sp-surf', label: 'Surf' }, { shop_product_id: 'sp-tea', label: 'Tea' }], spoken_phrase: 's', then: 'receive_stock', qty: 3 }], index);
    expect(many.ask).toMatchObject({ question: 'Which?', qty: 3 });
  });
});

describe('handleSupplyReply', () => {
  it('adds the lines and says the new total', async () => {
    const r = await handleSupplyReply(reply('10 surf 5 maggi', [receive('surf', 10), receive('maggi', 5)]), index);
    expect(r.ok).toBe(true);
    expect(useSupplyDraft.getState().lines.map((l) => [l.name, l.qty])).toEqual([['surf', 10], ['maggi', 5]]);
    expect(r.text).toContain('10 × surf');
    expect(r.text).toContain('₹230');
  });

  it('"send" asks to confirm; a spoken yes sends the order', async () => {
    await handleSupplyReply(reply('5 maggi', [receive('maggi', 5)]), index);
    const ask = await handleSupplyReply(reply('send', [{ type: 'close_bill' }]), index);
    expect(ask.kind).toBe('ask');
    expect(useSupplyDraft.getState().confirming).toBe(true);
    placeSupplyOrder.mockResolvedValueOnce({ order_ref: 'SO-00009' });
    const sent = await handleSupplyReply(reply('seri', []), index);
    expect(placeSupplyOrder).toHaveBeenCalledOnce();
    expect(sent.text).toContain('SO-00009');
    expect(useSupplyDraft.getState().lines).toEqual([]);
  });

  it('a spoken no keeps the draft and sends nothing', async () => {
    await handleSupplyReply(reply('5 maggi', [receive('maggi', 5)]), index);
    await handleSupplyReply(reply('send', [{ type: 'close_bill' }]), index);
    await handleSupplyReply(reply('venda', []), index);
    expect(placeSupplyOrder).not.toHaveBeenCalled();
    expect(useSupplyDraft.getState().confirming).toBe(false);
    expect(useSupplyDraft.getState().lines).toHaveLength(1);
  });

  it('"send" with an empty draft says so', async () => {
    const r = await handleSupplyReply(reply('send', [{ type: 'close_bill' }]), index);
    expect(useSupplyDraft.getState().confirming).toBe(false);
    expect(r.text).toMatch(/empty/i);
  });

  it('"how many?" is sent back as pending and answered by a chip', async () => {
    await handleSupplyReply(reply('tea', [{ type: 'ask_clarification', question: 'How many to order?', options: [{ shop_product_id: 'sp-tea', label: 'Tea' }], spoken_phrase: 'tea', then: 'receive_stock' }]), index);
    expect(supplyPending()).toEqual({ qty_for: { shop_product_id: 'sp-tea' } });
    pickSupplyQty(25, index);
    expect(useSupplyDraft.getState().lines.map((l) => [l.name, l.qty])).toEqual([['tea', 25]]);
    expect(useSupplyVoice.getState().qtyFor).toBeNull();
  });

  it('"which one?" with a number: the chip adds that many', async () => {
    await handleSupplyReply(reply('s 3', [{ type: 'ask_clarification', question: 'Which?', options: [{ shop_product_id: 'sp-surf', label: 'Surf' }, { shop_product_id: 'sp-tea', label: 'Tea' }], spoken_phrase: 's', then: 'receive_stock', qty: 3 }]), index);
    expect(supplyPending()).toEqual({ which: { options: ['sp-surf', 'sp-tea'], qty: 3 } });
    pickSupplyOption('sp-surf', index);
    expect(useSupplyDraft.getState().lines.map((l) => [l.name, l.qty])).toEqual([['surf', 3]]);
  });

  it('a stock question speaks the server answer', async () => {
    const r = await handleSupplyReply(reply('surf evlo', [{ type: 'query_stock', shop_product_ids: ['sp-surf'], shop_product_id: 'sp-surf' }], 'Surf: 20 in stock'), index);
    expect(r).toMatchObject({ text: 'Surf: 20 in stock', serverText: true });
  });
});
