import type { Intent } from '@shared/contracts/intents.ts';
import type { BillNo, CatalogueItem } from '@shared/contracts/types.ts';
import type { StockCount, VoiceResponse } from '@shared/contracts/voice.ts';
import { describe, expect, it, vi } from 'vitest';

import type { PriceChange, StockAdjustment } from '@/lib/rpcTypes.ts';

import { applyIntents, EMPTY_BILLS, type BillsState, type CatalogueIndex } from '../applyIntents.ts';
import {
  clarificationChoice,
  closePromptText,
  draftFromIntent,
  dropOutOfStock,
  lastActionOf,
  runIntents,
  runSteps,
  splitIntents,
  usableStock,
  type Clarification,
  type OwnerVoiceDeps,
  type SpokenExpiring,
  yesNo,
} from '../voiceActions.ts';

function item(id: string, name: string, price: number, unit: CatalogueItem['unit'] = 'pcs', stock = 10): CatalogueItem {
  return {
    shop_product_id: id,
    product_id: `p-${id}`,
    name,
    brand: null,
    category: 'x',
    pack_size: unit === 'pcs' ? 1 : null,
    unit,
    is_loose: unit !== 'pcs',
    price_paise: price,
    mrp_paise: price,
    stock,
    reorder_level: 2,
  };
}

const cat: CatalogueIndex = new Map([
  ['sugar', item('sugar', 'Sugar (loose)', 4400, 'kg', 45)],
  ['surf-s', item('surf-s', 'Surf Excel Easy Wash 500 g', 6000, 'pcs', 13)],
  ['surf-l', item('surf-l', 'Surf Excel Easy Wash 1 kg', 11100, 'pcs', 48)],
  ['maggi', item('maggi', 'Maggi Masala Noodles 70 g', 1400, 'pcs', 0)],
]);

/** A small in-memory owner: real reducer for bills, fakes for every RPC. */
function harness(initial: BillsState = EMPTY_BILLS) {
  let state = initial;
  const history: BillsState[] = [];
  let ids = 0;
  let sheet: { billNo: BillNo; paid: string | null } | null = null;
  /** True once the countdown has run out (the close is written; Undo is too late). */
  let closedNow = false;
  const stock = new Map<string, number>([...cat.values()].map((c) => [c.shop_product_id, c.stock]));
  const prices = new Map<string, number>([...cat.values()].map((c) => [c.shop_product_id, c.price_paise]));
  let last: { shop_product_id?: string; name: string } | null = null;
  let pending: string | null = null;
  let expiring: SpokenExpiring[] = [];
  const adj = (id: string, delta: number): StockAdjustment => {
    const next = (stock.get(id) ?? 0) + delta;
    stock.set(id, next);
    return { shop_product_id: id, name: cat.get(id)?.name ?? id, stock: next, delta, type: delta > 0 ? 'receipt' : 'adjustment', movement_id: `m${++ids}` };
  };
  const deps = {
    catalogue: cat,
    applyBills: vi.fn((intents: readonly Intent[]) => {
      const r = applyIntents(state, intents, cat, () => `id${++ids}`);
      const changed = JSON.stringify(r.state) !== JSON.stringify(state);
      if (changed) {
        history.push(state);
        state = r.state;
      }
      return { ...r, changed };
    }),
    undoBills: vi.fn(() => {
      const prev = history.pop();
      if (prev) state = prev;
    }),
    markOrderReady: vi.fn(async (_code: string) => ({})),
    pickup: vi.fn(async (code: string) => {
      const n = ([1, 2, 3, 4, 5] as BillNo[]).find((b) => !state.bills[b] || state.bills[b]!.lines.length === 0)!;
      history.push(state);
      const r = applyIntents(state, [{ type: 'switch_bill', bill_no: n }, { type: 'add_items', items: [{ shop_product_id: 'surf-s', qty: 1, unit: 'pcs', spoken: code, confidence: 1 }] }], cat, () => `id${++ids}`);
      state = r.state;
      return { billNo: n };
    }),
    startClose: vi.fn((billNo: BillNo) => {
      const bill = state.bills[billNo];
      if (!bill || bill.lines.length === 0) return null;
      sheet = { billNo, paid: null };
      return { billNo, totalPaise: bill.lines.reduce((s, l) => s + l.amount_paise, 0) };
    }),
    undoClose: vi.fn((): boolean => {
      if (!sheet || closedNow) return false;
      sheet = null;
      return true;
    }),
    awaitingPayment: vi.fn(() => (sheet && !sheet.paid ? { billNo: sheet.billNo } : null)),
    pay: vi.fn(async (mode: string) => {
      if (!sheet) throw new Error('no sheet');
      sheet.paid = mode;
    }),
    receive: vi.fn(async (id: string, qty: number) => adj(id, qty)),
    unreceive: vi.fn(async (id: string, qty: number) => adj(id, -qty)),
    briefing: vi.fn(),
    stockOf: vi.fn((id: string) => stock.get(id) ?? null),
    setPrice: vi.fn(async (id: string, price: number): Promise<PriceChange> => {
      const old = prices.get(id) ?? 0;
      prices.set(id, price);
      const mrp = cat.get(id)?.mrp_paise ?? price;
      return { shop_product_id: id, name: cat.get(id)?.name ?? id, price_paise: price, old_price_paise: old, mrp_paise: mrp, above_mrp: !cat.get(id)?.is_loose && price > mrp };
    }),
    lastItem: vi.fn((): { shop_product_id?: string; name: string } | null => last),
    pendingProduct: vi.fn((): string | null => pending),
    getExpiring: vi.fn(async () => expiring),
  } satisfies OwnerVoiceDeps;
  return {
    deps,
    get state() { return state; },
    get sheet() { return sheet; },
    stock,
    prices,
    setLast: (x: typeof last) => {
      last = x;
    },
    setPending: (x: string | null) => {
      pending = x;
    },
    setExpiring: (x: typeof expiring) => {
      expiring = x;
    },
    countdownEnds: () => {
      closedNow = true;
    },
  };
}

const reply = (intents: Intent[], echo = 'echo', extra: Partial<VoiceResponse> = {}) => ({ intents, echo_text: echo, ...extra });

describe('splitIntents', () => {
  it('keeps spoken order and groups bill edits', () => {
    const steps = splitIntents([
      { type: 'pickup_order', order_code: '4821' },
      { type: 'close_bill', bill_no: 1 },
      { type: 'mark_paid', mode: 'cash' },
      { type: 'switch_bill', bill_no: 2 },
      { type: 'add_items', items: [{ shop_product_id: 'maggi', qty: 1, unit: 'pcs', spoken: 'maggi', confidence: 1 }] },
      { type: 'briefing', action: 'stop' },
    ]);
    expect(steps.map((s) => s.kind)).toEqual(['pickup', 'bills', 'paid', 'bills', 'briefing']);
    expect(steps[3]).toMatchObject({ kind: 'bills', intents: [{ type: 'switch_bill' }, { type: 'add_items' }] });
  });

  it('owner query_stock uses every tied pack, falling back to shop_product_id', () => {
    expect(splitIntents([{ type: 'query_stock', shop_product_ids: ['surf-s', 'surf-l'], shop_product_id: 'surf-s' }])).toEqual([
      { kind: 'stock_query', ids: ['surf-s', 'surf-l'] },
    ]);
    expect(splitIntents([{ type: 'query_stock', shop_product_ids: [], shop_product_id: 'surf-s' }])).toEqual([{ kind: 'stock_query', ids: ['surf-s'] }]);
  });
});

describe('pickup_order', () => {
  it('picks up, loads a bill, speaks the server echo and goes to the counter', async () => {
    const h = harness();
    const out = await runIntents(reply([{ type: 'pickup_order', order_code: '4821' }], 'Order 4821 pickup'), h.deps);
    expect(h.deps.pickup).toHaveBeenCalledWith('4821');
    expect(h.state.bills[1]?.lines).toHaveLength(1);
    expect(out).toMatchObject({ text: 'Order 4821 pickup', speak: 'Order 4821 pickup', speakEnglish: false, kind: 'ok', goTo: 'counter' });
    await out.undo!.run();
    expect(h.state.bills[1]).toBeUndefined();
  });

  it('says why when there is no free bill (the echo is worded as done, so it is not used)', async () => {
    const h = harness();
    h.deps.pickup.mockRejectedValueOnce(new Error('All 5 bills are in use. Close or cancel Bill 2 first, then pick up this order.'));
    const out = await runIntents(reply([{ type: 'pickup_order', order_code: '4821' }], 'Order 4821 pickup'), h.deps);
    expect(out.kind).toBe('error');
    expect(out.text).toMatch(/Close or cancel Bill 2 first/);
    expect(out.speakEnglish).toBe(true);
    expect(out.goTo).toBeNull();
  });
});

describe('close_bill by voice', () => {
  const withSugar: Intent[] = [{ type: 'add_items', bill_no: 1, items: [{ shop_product_id: 'sugar', qty: 2, unit: 'kg', spoken: 'sakkarai', confidence: 1 }] }];

  it('closes directly: opens the sheet, asks "UPI or cash?" with the total, and offers Undo', async () => {
    const h = harness();
    await runIntents(reply(withSugar), h.deps);
    const out = await runIntents(reply([{ type: 'close_bill', bill_no: 1 }], 'Bill 1 closed, ₹88'), h.deps);
    expect(h.deps.startClose).toHaveBeenCalledWith(1);
    expect(out.text).toBe('Bill 1, ₹88. UPI or cash?');
    expect(out.text).toBe(closePromptText(1, 8800));
    expect(out.undo?.label).toBe('Undo close');
    await out.undo!.run();
    expect(h.deps.undoClose).toHaveBeenCalled();
    expect(h.state.bills[1]?.lines).toHaveLength(1); // nothing was written; the bill is still open
  });

  it('Undo after the countdown ran out fails loudly instead of reporting "Undone" (review regression)', async () => {
    const h = harness();
    await runIntents(reply(withSugar), h.deps);
    const out = await runIntents(reply([{ type: 'close_bill', bill_no: 1 }], 'Bill 1 closed, ₹88'), h.deps);
    h.countdownEnds();
    await expect(Promise.resolve().then(() => out.undo!.run())).rejects.toThrow('Bill 1 is already closed');
  });

  it('an empty bill is not closed and says so', async () => {
    const h = harness();
    const out = await runIntents(reply([{ type: 'close_bill', bill_no: 3 }]), h.deps);
    expect(h.deps.startClose).not.toHaveBeenCalled();
    expect(out).toMatchObject({ kind: 'error', text: 'Bill 3 has no items to close.' });
  });

  it('"4821 pickup, Bill 1 close, cash" runs in order and ends paid', async () => {
    const h = harness();
    const out = await runIntents(
      reply(
        [{ type: 'pickup_order', order_code: '4821' }, { type: 'close_bill', bill_no: 1 }, { type: 'mark_paid', mode: 'cash' }],
        'Order 4821 pickup. Bill 1 closed, ₹60. Paid in cash',
      ),
      h.deps,
    );
    expect(h.deps.pickup.mock.invocationCallOrder[0]).toBeLessThan(h.deps.startClose.mock.invocationCallOrder[0]!);
    expect(h.deps.pay).toHaveBeenCalledWith('cash');
    expect(h.sheet?.paid).toBe('cash');
    expect(out.text).toBe('Order 4821 pickup. Bill 1 closed, ₹60. Paid in cash');
    expect(out.undo).toBeNull(); // a payment cannot be undone
  });
});

describe('mark_paid', () => {
  it('sets the mode on the open sheet', async () => {
    const h = harness({ bills: { 1: { bill_no: 1, client_bill_id: 'c', order_id: null, opened_at: '', lines: [] } }, active: 1 });
    await runIntents(reply([{ type: 'add_items', items: [{ shop_product_id: 'surf-s', qty: 1, unit: 'pcs', spoken: 'm', confidence: 1 }] }, { type: 'close_bill' }]), h.deps);
    const out = await runIntents(reply([{ type: 'mark_paid', mode: 'upi' }], 'Paid by UPI'), h.deps);
    expect(h.deps.pay).toHaveBeenCalledWith('upi');
    expect(out).toMatchObject({ kind: 'ok', text: 'Paid by UPI', speak: 'Paid by UPI' });
  });

  it('asks instead of assuming when the mode was inferred', async () => {
    const h = harness();
    await runIntents(reply([{ type: 'add_items', bill_no: 2, items: [{ shop_product_id: 'surf-s', qty: 1, unit: 'pcs', spoken: 'm', confidence: 1 }] }, { type: 'close_bill', bill_no: 2 }]), h.deps);
    const out = await runIntents(reply([{ type: 'mark_paid', mode: 'upi', mode_inferred: true }], 'Paid by UPI'), h.deps);
    expect(h.deps.pay).not.toHaveBeenCalled();
    expect(out).toMatchObject({ kind: 'ask', text: 'Bill 2: UPI or cash?' });
  });

  it('with no sheet open it says what to do', async () => {
    const h = harness();
    const out = await runIntents(reply([{ type: 'mark_paid', mode: 'cash' }], 'Paid in cash'), h.deps);
    expect(out.kind).toBe('error');
    expect(out.text).toMatch(/No bill is waiting for payment/);
  });

  it('a failed payment is reported, not echoed as done', async () => {
    const h = harness();
    await runIntents(reply([{ type: 'add_items', bill_no: 1, items: [{ shop_product_id: 'surf-s', qty: 1, unit: 'pcs', spoken: 'm', confidence: 1 }] }, { type: 'close_bill', bill_no: 1 }]), h.deps);
    h.deps.pay.mockRejectedValueOnce(new Error('network down'));
    const out = await runIntents(reply([{ type: 'mark_paid', mode: 'cash' }], 'Paid in cash'), h.deps);
    expect(out).toMatchObject({ kind: 'error', text: 'network down' });
  });
});

describe('mark_order_ready', () => {
  it('calls the RPC from any tab and speaks the echo', async () => {
    const h = harness();
    const out = await runIntents(reply([{ type: 'mark_order_ready', order_code: '0421' }], 'Order 0421 ready'), h.deps);
    expect(h.deps.markOrderReady).toHaveBeenCalledWith('0421');
    expect(out).toMatchObject({ kind: 'ok', text: 'Order 0421 ready' });
  });

  it('reports a failure', async () => {
    const h = harness();
    h.deps.markOrderReady.mockRejectedValueOnce(new Error('order not found'));
    const out = await runIntents(reply([{ type: 'mark_order_ready', order_code: '9999' }], 'Order 9999 ready'), h.deps);
    expect(out).toMatchObject({ kind: 'error', text: 'Order 9999: order not found' });
  });
});

describe('query_stock (owner)', () => {
  const counts: StockCount[] = [
    { shop_product_id: 'surf-s', name: 'Surf Excel 500 g', stock: 12, unit: 'pcs', reorder_level: 4, stock_band: 'in_stock' },
    { shop_product_id: 'surf-l', name: 'Surf Excel 1 kg', stock: 0, unit: 'pcs', reorder_level: 4, stock_band: 'out_of_stock' },
  ];

  it('shows the exact counts from resolved.stock_counts and speaks the server echo', async () => {
    const h = harness();
    const out = await runIntents(
      reply([{ type: 'query_stock', shop_product_ids: ['surf-s', 'surf-l'], shop_product_id: 'surf-s' }], 'Surf Excel 500 g: 12 left. Surf Excel 1 kg: out of stock', {
        resolved: { stock_answers: [], stock_counts: counts },
      }),
      h.deps,
    );
    expect(out.stock.map((s) => s.text)).toEqual(['Surf Excel 500 g: 12 pkt left', 'Surf Excel 1 kg: out of stock']);
    expect(out.speak).toBe('Surf Excel 500 g: 12 left. Surf Excel 1 kg: out of stock');
    expect(h.deps.stockOf).not.toHaveBeenCalled();
  });

  it('falls back to the live level when the server sent no count', async () => {
    const h = harness();
    const out = await runIntents(reply([{ type: 'query_stock', shop_product_ids: ['sugar'] }], ''), h.deps);
    expect(out.stock).toEqual([{ shop_product_id: 'sugar', text: 'Sugar: 45 kg left' }]);
    expect(out.text).toBe('Sugar: 45 kg left');
  });
});

describe('receive_stock', () => {
  it('calls adjust_stock per item, reads back the new stock, and Undo takes it out again', async () => {
    const h = harness();
    const out = await runIntents(
      reply([{ type: 'receive_stock', items: [{ shop_product_id: 'surf-s', qty: 10 }, { shop_product_id: 'sugar', qty: 50 }] }], 'Stock in: 10 × Surf Excel 500 g, 50 kg Sugar (loose)'),
      h.deps,
    );
    expect(h.deps.receive.mock.calls).toEqual([
      ['surf-s', 10],
      ['sugar', 50],
    ]);
    expect(out.stock.map((s) => s.text)).toEqual(['Surf Excel Easy Wash 500 g: +10 → 23 pkt', 'Sugar: +50 → 95 kg']);
    expect(out.text).toBe('Stock in: 10 × Surf Excel 500 g, 50 kg Sugar (loose)');
    expect(out.undo?.label).toBe('Undo stock');
    await out.undo!.run();
    expect(h.deps.unreceive.mock.calls).toEqual([
      ['sugar', 50],
      ['surf-s', 10],
    ]);
    expect(h.stock.get('surf-s')).toBe(13);
  });

  it('stops at the first failure and keeps Undo for what was written', async () => {
    const h = harness();
    h.deps.receive.mockImplementationOnce(async (id, qty) => ({ shop_product_id: id, name: 'x', stock: 23, delta: qty, type: 'receipt', movement_id: 'm' }));
    h.deps.receive.mockRejectedValueOnce(new Error('item not found in this shop'));
    const out = await runIntents(reply([{ type: 'receive_stock', items: [{ shop_product_id: 'surf-s', qty: 10 }, { shop_product_id: 'maggi', qty: 5 }] }]), h.deps);
    expect(out.kind).toBe('error');
    expect(out.text).toBe('Maggi Masala Noodles 70 g: item not found in this shop');
    expect(out.undo?.label).toBe('Undo stock');
  });
});

describe('briefing', () => {
  it('play drives the briefing and stays silent (the briefing speaks)', async () => {
    const h = harness();
    const out = await runIntents(reply([{ type: 'briefing', action: 'play' }], "Today's briefing"), h.deps);
    expect(h.deps.briefing).toHaveBeenCalledWith('play');
    expect(out).toMatchObject({ text: "Today's briefing", speak: null });
  });

  it('stop stops it and says so', async () => {
    const h = harness();
    const out = await runIntents(reply([{ type: 'briefing', action: 'stop' }], 'Briefing stopped'), h.deps);
    expect(h.deps.briefing).toHaveBeenCalledWith('stop');
    expect(out.speak).toBe('Briefing stopped');
  });
});

describe('clarification chips', () => {
  const ask = (then: Clarification['then'], qty?: number): Clarification => ({
    type: 'ask_clarification',
    question: 'Which one did you mean?',
    options: [
      { shop_product_id: 'surf-s', label: 'Surf Excel 500 g' },
      { shop_product_id: 'surf-l', label: 'Surf Excel 1 kg' },
    ],
    spoken_phrase: 'surf',
    then,
    ...(qty ? { qty } : {}),
  });

  it("then: 'receive_stock' receives the heard quantity of the chosen pack, never adds to a bill", async () => {
    const h = harness();
    const choice = clarificationChoice(ask('receive_stock', 10), 'surf-l', h.deps);
    expect(choice).toEqual({ steps: [{ kind: 'receive', items: [{ shop_product_id: 'surf-l', qty: 10 }] }] });
    const out = await runSteps((choice as { steps: never }).steps, h.deps, null);
    expect(h.deps.receive).toHaveBeenCalledWith('surf-l', 10);
    expect(h.deps.applyBills).not.toHaveBeenCalled();
    expect(out.text).toBe('Surf Excel Easy Wash 1 kg: +10 → 58 pkt');
  });

  it("then: 'receive_stock' without a quantity asks for the number", () => {
    expect(clarificationChoice(ask('receive_stock'), 'surf-s', harness().deps)).toEqual({ needQty: 'surf-s' });
  });

  it("then: 'query_stock' shows the stock of the chosen option", async () => {
    const h = harness();
    const choice = clarificationChoice(ask('query_stock'), 'surf-s', h.deps) as { steps: never };
    const out = await runSteps(choice.steps, h.deps, null);
    expect(out.text).toBe('Surf Excel Easy Wash 500 g: 13 pkt left');
    expect(h.deps.applyBills).not.toHaveBeenCalled();
  });

  it("then: 'add_items' still adds to the bill", async () => {
    const h = harness();
    const choice = clarificationChoice(ask('add_items', 2), 'surf-s', h.deps) as { steps: never };
    await runSteps(choice.steps, h.deps, null);
    expect(h.state.bills[1]?.lines[0]).toMatchObject({ shop_product_id: 'surf-s', qty: 2 });
  });

  it('a clarification from the server is passed through to the counter', async () => {
    const h = harness();
    const c = ask('receive_stock', 10);
    const out = await runIntents(reply([c], 'Which one did you mean?'), h.deps);
    expect(out.clarifications).toEqual([c]);
    expect(out.kind).toBe('ask');
  });
});

describe('applyIntents (reducer) leaves the new intents to the step runner', () => {
  it.each<Intent>([
    { type: 'pickup_order', order_code: '4821' },
    { type: 'mark_paid', mode: 'cash' },
    { type: 'receive_stock', items: [{ shop_product_id: 'surf-s', qty: 10 }] },
    { type: 'briefing', action: 'play' },
    { type: 'query_stock', shop_product_ids: ['surf-s'], shop_product_id: 'surf-s' },
  ])('%o does not touch the bills', (intent) => {
    const r = applyIntents(EMPTY_BILLS, [intent], cat, () => 'x');
    expect(r.state).toEqual(EMPTY_BILLS);
    expect(r.closeRequested).toBeNull();
    expect(r.ordersReady).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// Round 4 integration: set_price, add_product, expiry receipts, navigate, query_expiring, chips
// ---------------------------------------------------------------------------------------------

describe('round 4 intents: splitIntents', () => {
  it('turns every new intent into its own step, in spoken order', () => {
    const steps = splitIntents([
      { type: 'set_price', shop_product_id: 'sugar', price_paise: 4600 },
      { type: 'add_product', name: 'Tiger biscuit', price_paise: 500, qty: 20, needs_confirm: true },
      { type: 'navigate', screen: 'stock' },
      { type: 'query_expiring' },
    ]);
    expect(steps.map((s) => s.kind)).toEqual(['set_price', 'add_product', 'navigate', 'query_expiring']);
  });
});

describe('set_price', () => {
  it('"sugar ka rate 46 karo": writes, speaks the echo, Undo restores the old price', async () => {
    const h = harness();
    const out = await runIntents(reply([{ type: 'set_price', shop_product_id: 'sugar', price_paise: 4600 }], 'Sugar: rate ₹46'), h.deps);
    expect(h.deps.setPrice).toHaveBeenCalledWith('sugar', 4600);
    expect(out).toMatchObject({ kind: 'ok', text: 'Sugar: rate ₹46', speak: 'Sugar: rate ₹46', catalogueChanged: true });
    expect(out.undo?.label).toBe('Undo rate');
    await out.undo!.run();
    expect(h.deps.setPrice).toHaveBeenLastCalledWith('sugar', 4400);
    expect(h.prices.get('sugar')).toBe(4400);
  });

  it('above the MRP: the warning line is shown and spoken after the echo', async () => {
    const h = harness();
    const out = await runIntents(reply([{ type: 'set_price', shop_product_id: 'surf-s', price_paise: 6500 }], 'Surf Excel 500 g: rate ₹65'), h.deps);
    expect(out.text).toBe('Surf Excel 500 g: rate ₹65. Careful: above the MRP of ₹60.');
    expect(out.speak).toBe(out.text);
  });

  it('needs_confirm ("Surf rate 62" picked by price): nothing is written, one tap / "seri" decides', async () => {
    const h = harness();
    const out = await runIntents(reply([{ type: 'set_price', shop_product_id: 'surf-s', price_paise: 6200, needs_confirm: true }], 'Surf 500 g: ₹62? Please confirm'), h.deps);
    expect(h.deps.setPrice).not.toHaveBeenCalled();
    expect(out.kind).toBe('ask');
    expect(out.priceConfirm).toEqual({ shop_product_id: 'surf-s', name: 'Surf Excel Easy Wash 500 g', old_price_paise: 6000, price_paise: 6200 });
    expect(out.text).toContain('₹62');
  });

  it("applies_to 'last_item' with the id from last_action writes that item", async () => {
    const h = harness();
    const out = await runIntents(reply([{ type: 'set_price', shop_product_id: 'surf-s', price_paise: 5000, applies_to: 'last_item' }], 'Surf: rate ₹50'), h.deps);
    expect(h.deps.setPrice).toHaveBeenCalledWith('surf-s', 5000);
    expect(out.kind).toBe('ok');
  });

  it("applies_to 'last_item' without an id uses the client's own last single item", async () => {
    const h = harness();
    h.setLast({ shop_product_id: 'maggi', name: 'Maggi' });
    await runIntents(reply([{ type: 'set_price', price_paise: 1500, applies_to: 'last_item' }], ''), h.deps);
    expect(h.deps.setPrice).toHaveBeenCalledWith('maggi', 1500);
  });

  it("applies_to 'last_item' with a new item on the confirm card fills in its rate instead", async () => {
    const h = harness();
    h.setPending('Tiger biscuit');
    const out = await runIntents(reply([{ type: 'set_price', price_paise: 5000, applies_to: 'last_item' }], 'Rate ₹50'), h.deps);
    expect(h.deps.setPrice).not.toHaveBeenCalled();
    expect(out.fillPrice).toBe(5000);
    expect(out.text).toContain('Tiger biscuit');
  });

  it("applies_to 'last_item' with nothing to apply it to asks which item", async () => {
    const h = harness();
    const out = await runIntents(reply([{ type: 'set_price', price_paise: 5000, applies_to: 'last_item' }], 'x'), h.deps);
    expect(out.kind).toBe('ask');
    expect(h.deps.setPrice).not.toHaveBeenCalled();
  });

  it('a refused price is an error (no Undo)', async () => {
    const h = harness();
    h.deps.setPrice.mockRejectedValueOnce(new Error('price must be between ₹1 and ₹1,00,000'));
    const out = await runIntents(reply([{ type: 'set_price', shop_product_id: 'sugar', price_paise: 4600 }], 'Sugar: rate ₹46'), h.deps);
    expect(out.kind).toBe('error');
    expect(out.undo).toBeNull();
  });
});

describe('receive_stock with expiry', () => {
  it('passes the expiry to the stock write; without one the 3-argument path is kept', async () => {
    const h = harness();
    await runIntents(reply([{ type: 'receive_stock', items: [{ shop_product_id: 'surf-s', qty: 10, expiry: '2026-12-11' }, { shop_product_id: 'sugar', qty: 5 }] }]), h.deps);
    expect(h.deps.receive.mock.calls).toEqual([
      ['surf-s', 10, '2026-12-11'],
      ['sugar', 5],
    ]);
  });
});

describe('review r4: price writes that need a confirm', () => {
  it('a rate that moves more than 3x is confirmed first even without needs_confirm', async () => {
    const h = harness();
    const out = await runIntents(reply([{ type: 'set_price', shop_product_id: 'surf-s', price_paise: 25000 }], 'Surf: rate ₹250'), h.deps);
    expect(h.deps.setPrice).not.toHaveBeenCalled();
    expect(out.priceConfirm).toEqual({ shop_product_id: 'surf-s', name: 'Surf Excel Easy Wash 500 g', old_price_paise: 6000, price_paise: 25000 });
  });

  it('"rendu 20 rupees" right after billing an item does not change its rate silently', async () => {
    const h = harness();
    const deps = { ...h.deps, lastActionType: () => 'add_items' as const };
    const out = await runIntents(reply([{ type: 'set_price', shop_product_id: 'sugar', price_paise: 2000, applies_to: 'last_item' }], 'Sugar: rate ₹20'), deps);
    expect(h.deps.setPrice).not.toHaveBeenCalled();
    expect(out.kind).toBe('ask');
    expect(out.priceConfirm?.shop_product_id).toBe('sugar');
  });

  it('after a stock receipt "onnu 50 rs" still writes at once (with Undo)', async () => {
    const h = harness();
    const deps = { ...h.deps, lastActionType: () => 'receive_stock' as const };
    await runIntents(reply([{ type: 'set_price', shop_product_id: 'surf-s', price_paise: 5000, applies_to: 'last_item' }], 'Surf: rate ₹50'), deps);
    expect(h.deps.setPrice).toHaveBeenCalledWith('surf-s', 5000);
  });
});

describe('review r4: Undo of a dated receipt', () => {
  it('puts the shelf\'s previous expiry back (adjust_stock keeps the earlier date)', async () => {
    const h = harness();
    const restoreExpiry = vi.fn(async () => ({}));
    const receive = vi.fn(async (id: string, qty: number) => ({ shop_product_id: id, name: 'Surf', stock: 23, delta: qty, type: 'receipt' as const, movement_id: 'm', expires_on: '2026-12-11', previous_expires_on: '2027-06-30' }));
    const deps = { ...h.deps, receive, restoreExpiry };
    const out = await runIntents(reply([{ type: 'receive_stock', items: [{ shop_product_id: 'surf-s', qty: 10, expiry: '2026-12-11' }] }]), deps);
    await out.undo!.run();
    expect(h.deps.unreceive).toHaveBeenCalledWith('surf-s', 10);
    expect(restoreExpiry).toHaveBeenCalledWith('surf-s', '2027-06-30');
  });

  it('with stock batches (0021) the date is not written: Undo already takes this delivery back', async () => {
    const h = harness();
    const restoreExpiry = vi.fn(async () => ({}));
    const receive = vi.fn(async (id: string, qty: number) => ({ shop_product_id: id, name: 'Surf', stock: 23, delta: qty, type: 'receipt' as const, movement_id: 'm', expires_on: '2026-12-11', previous_expires_on: '2027-06-30', expiry_qty: 10, next_expires_on: '2027-06-30', batches: true }));
    const out = await runIntents(reply([{ type: 'receive_stock', items: [{ shop_product_id: 'surf-s', qty: 10, expiry: '2026-12-11' }] }]), { ...h.deps, receive, restoreExpiry });
    await out.undo!.run();
    expect(h.deps.unreceive).toHaveBeenCalledWith('surf-s', 10);
    expect(restoreExpiry).not.toHaveBeenCalled();
  });

  it('no date change (or no date heard): nothing to restore', async () => {
    const h = harness();
    const restoreExpiry = vi.fn(async () => ({}));
    const receive = vi.fn(async (id: string, qty: number) => ({ shop_product_id: id, name: 'Surf', stock: 23, delta: qty, type: 'receipt' as const, movement_id: 'm', expires_on: '2026-12-11', previous_expires_on: '2026-12-11' }));
    const out = await runIntents(reply([{ type: 'receive_stock', items: [{ shop_product_id: 'surf-s', qty: 10, expiry: '2026-12-20' }, { shop_product_id: 'sugar', qty: 2 }] }]), { ...h.deps, receive, restoreExpiry });
    await out.undo!.run();
    expect(restoreExpiry).not.toHaveBeenCalled();
  });
});

describe('add_product', () => {
  it('opens the confirm card prefilled; nothing is written', async () => {
    const h = harness();
    const out = await runIntents(
      reply([{ type: 'add_product', name: 'Tiger biscuit', brand: 'Britannia', pack_size: 100, unit: 'g', price_paise: 500, mrp_paise: 600, qty: 20, expiry: '2027-03-01', needs_confirm: true, alternatives: [{ shop_product_id: 'maggi', label: 'Maggi 70 g' }] }], 'New item: Tiger biscuit ₹5 × 20. Confirm?'),
      h.deps,
    );
    expect(out.kind).toBe('ask');
    expect(out.proposal).toEqual({
      draft: { name: 'Tiger biscuit', brand: 'Britannia', pack: '100 g', is_loose: false, unit: 'g', rate: '5', mrp: '6', qty: '20', expiry: '2027-03-01' },
      alternatives: [{ id: 'maggi', label: 'Maggi 70 g' }],
      source: 'voice',
    });
    expect(h.deps.receive).not.toHaveBeenCalled();
    expect(h.deps.setPrice).not.toHaveBeenCalled();
  });

  it('draftFromIntent: loose goods get kg / l, missing fields stay empty', () => {
    expect(draftFromIntent({ type: 'add_product', name: 'Kadalai', is_loose: true, unit: 'g', needs_confirm: true })).toMatchObject({ is_loose: true, unit: 'kg', pack: '', rate: '', qty: '' });
    expect(draftFromIntent({ type: 'add_product', name: 'Oil', is_loose: true, unit: 'ml', needs_confirm: true }).unit).toBe('l');
  });
});

describe('navigate and query_expiring', () => {
  it('navigate goes to the screen and speaks the echo', async () => {
    const out = await runIntents(reply([{ type: 'navigate', screen: 'stock' }], 'Stock'), harness().deps);
    expect(out).toMatchObject({ goTo: 'stock', text: 'Stock', kind: 'ok' });
  });

  it('query_expiring with the server list: at most 3 names spoken, Expiring filter opened', async () => {
    const h = harness();
    const expiring = ['Paneer', 'Aavin Milk 500 ml', 'Curd', 'Butter'].map((name, k) => ({ shop_product_id: `x${k}`, name, qty: 2, expiry: '2026-12-1' + k, days_left: k }));
    const out = await runIntents(reply([{ type: 'query_expiring' }], 'Expiring soon: …', { resolved: { stock_answers: [], expiring } }), h.deps);
    expect(out.showExpiring).toBe(true);
    expect(out.goTo).toBe('stock');
    expect(out.text).toContain('Paneer');
    expect(out.text).toContain('Curd');
    expect(out.text).not.toContain('Butter');
    expect(h.deps.getExpiring).not.toHaveBeenCalled();
  });

  it('query_expiring says how much is expiring, from the server list and from get_expiring', async () => {
    const h = harness();
    const server = [{ shop_product_id: 'm', name: 'Maggi 70 g', qty: 5, unit: 'pcs' as const, expiry: '2026-12-11', days_left: -1 }];
    const a = await runIntents(reply([{ type: 'query_expiring' }], 'x', { resolved: { stock_answers: [], expiring: server } }), h.deps);
    expect(a.speak).toBe('Already expired: Maggi 5 packs.');
    h.setExpiring([{ shop_product_id: 'p', name: 'Paneer', days_left: 1, unit: 'kg', is_loose: true, expiry_qty: 2.5, expired_qty: 0 }]);
    const b = await runIntents(reply([{ type: 'query_expiring' }], 'x'), h.deps);
    expect(b.speak).toBe('Expiring soon: Paneer 2.5 kg tomorrow.');
  });

  it('query_expiring without a server list reads get_expiring on the client', async () => {
    const h = harness();
    h.setExpiring([{ shop_product_id: 'a', name: 'Amul Paneer 200 g', days_left: 0 }]);
    const out = await runIntents(reply([{ type: 'query_expiring' }], 'Here is what is expiring soon'), h.deps);
    expect(h.deps.getExpiring).toHaveBeenCalled();
    expect(out.text).toContain('Amul Paneer');
  });

  it('query_expiring with nothing expiring says so', async () => {
    const out = await runIntents(reply([{ type: 'query_expiring' }], 'x', { resolved: { stock_answers: [], expiring: [] } }), harness().deps);
    expect(out.text).toBe('Nothing expires in the next 7 days.');
  });
});

describe('clarification chips: every `then` value', () => {
  const c = (then: string, extra: Partial<Clarification> = {}): Clarification =>
    ({ type: 'ask_clarification', question: 'Which one?', options: [{ shop_product_id: 'surf-s', label: 'S' }, { shop_product_id: 'surf-l', label: 'L' }], spoken_phrase: 'surf', then, ...extra }) as Clarification;

  it("then: 'set_price' sets the rate of the chosen pack and NEVER adds it to a bill", async () => {
    const h = harness();
    const choice = clarificationChoice(c('set_price', { price_paise: 5800 }), 'surf-s', h.deps);
    expect(choice).toEqual({ steps: [{ kind: 'set_price', intent: { type: 'set_price', shop_product_id: 'surf-s', price_paise: 5800 } }] });
    const out = await runSteps((choice as { steps: never }).steps, h.deps, null);
    expect(h.deps.setPrice).toHaveBeenCalledWith('surf-s', 5800);
    expect(h.deps.applyBills).not.toHaveBeenCalled();
    expect(h.state.bills[1]).toBeUndefined();
    expect(out.text).toBe('Surf Excel Easy Wash 500 g: rate ₹58');
    expect(out.undo?.label).toBe('Undo rate');
  });

  it("then: 'set_price' without a rate asks again", () => {
    expect(clarificationChoice(c('set_price'), 'surf-s', harness().deps)).toEqual({ askAgain: true });
  });

  it("then: 'receive_stock' carries the heard expiry", async () => {
    const h = harness();
    const choice = clarificationChoice(c('receive_stock', { qty: 10, expiry: '2026-12-11' }), 'surf-s', h.deps) as { steps: never };
    await runSteps(choice.steps, h.deps, null);
    expect(h.deps.receive).toHaveBeenCalledWith('surf-s', 10, '2026-12-11');
  });

  it("then: 'set_qty' sets the quantity on the bill", () => {
    expect(clarificationChoice(c('set_qty', { qty: 3, bill_no: 2 }), 'surf-l', harness().deps)).toEqual({
      steps: [{ kind: 'bills', intents: [{ type: 'set_qty', bill_no: 2, shop_product_id: 'surf-l', qty: 3 }] }],
    });
  });

  it("then: 'add_items' / 'query_stock' / 'receive_stock' (no qty) keep their behaviour", () => {
    const d = harness().deps;
    expect(clarificationChoice(c('add_items'), 'surf-s', d)).toMatchObject({ steps: [{ kind: 'bills' }] });
    expect(clarificationChoice(c('query_stock'), 'surf-s', d)).toEqual({ steps: [{ kind: 'stock_query', ids: ['surf-s'] }] });
    expect(clarificationChoice(c('receive_stock'), 'surf-s', d)).toEqual({ needQty: 'surf-s' });
  });

  it('an unknown `then` does nothing and asks again (never falls through to add_items)', async () => {
    const h = harness();
    for (const then of ['add_product', 'navigate', 'something_new']) {
      expect(clarificationChoice(c(then), 'surf-s', h.deps), then).toEqual({ askAgain: true });
    }
    expect(h.deps.applyBills).not.toHaveBeenCalled();
  });

  it('an option that is not in the catalogue is ignored', () => {
    expect(clarificationChoice(c('set_price', { price_paise: 100 }), 'nope', harness().deps)).toBeNull();
  });
});

describe('yesNo and lastActionOf', () => {
  it('reads short yes / no answers in ta / hi / en, nothing else', () => {
    for (const y of ['seri', 'Sari.', 'ok', 'OK pannu', 'haan', 'haan ji', 'yes', 'சரி', 'हाँ', 'theek hai']) expect(yesNo(y), y).toBe('yes');
    for (const n of ['venda', 'vendaam', 'nahi', 'cancel', 'no', 'வேண்டாம்', 'नहीं']) expect(yesNo(n), n).toBe('no');
    for (const x of ['', 'onnu 50 rs', 'seri venda', 'Surf rate 62', 'ok ok ok ok ok', '2 maggi']) expect(yesNo(x), x).toBeNull();
  });

  it('last add / receive / add_product wins, with names', () => {
    expect(lastActionOf([{ type: 'receive_stock', items: [{ shop_product_id: 'surf-s', qty: 10 }] }], cat)).toEqual({
      type: 'receive_stock',
      items: [{ shop_product_id: 'surf-s', name: 'Surf Excel Easy Wash 500 g' }],
    });
    expect(lastActionOf([{ type: 'add_items', items: [{ shop_product_id: 'maggi', qty: 1, unit: 'pcs', spoken: 'm', confidence: 1 }] }, { type: 'add_product', name: 'Tiger', needs_confirm: true }], cat)).toEqual({
      type: 'add_product',
      items: [{ name: 'Tiger' }],
    });
    expect(lastActionOf([{ type: 'navigate', screen: 'stock' }], cat)).toBeNull();
  });
});

describe('out-of-stock guard', () => {
  const addOf = (...ids: string[]): Intent => ({
    type: 'add_items',
    items: ids.map((id) => ({ shop_product_id: id, qty: 1, unit: 'pcs' as const, spoken: id, confidence: 1 })),
  });
  const deps = (stock: Record<string, number | null>, dated: Record<string, { stock: number; expires_on?: string | null; expiry_qty?: number | null }> = {}) => ({
    catalogue: cat,
    stockOf: (id: string) => (id in stock ? stock[id]! : null),
    datedStockOf: (id: string) => dated[id] ?? null,
  });

  it('drops only the item with no stock, keeps the rest of the sentence', () => {
    const out = dropOutOfStock([addOf('maggi', 'surf-s'), { type: 'close_bill' }], deps({ maggi: 0, 'surf-s': 13 }));
    expect(out.blocked).toEqual(['Maggi Masala Noodles 70 g']);
    expect(out.intents).toEqual([addOf('surf-s'), { type: 'close_bill' }]);
  });

  it('an add_items left empty is dropped', () => {
    const out = dropOutOfStock([addOf('maggi')], deps({ maggi: 0 }));
    expect(out.intents).toEqual([]);
    expect(out.blocked).toHaveLength(1);
  });

  it('unknown stock or an item missing from the catalogue is added as before', () => {
    const intents = [addOf('maggi', 'ghost')];
    expect(dropOutOfStock(intents, deps({})).intents).toEqual(intents);
    expect(usableStock('ghost', deps({ ghost: 0 }))).toBeNull();
  });

  it('expired stock does not count as usable', () => {
    const d = deps({ maggi: 5 }, { maggi: { stock: 5, expires_on: '2026-01-01', expiry_qty: null } });
    expect(usableStock('maggi', d, '2026-12-13')).toBe(0);
    expect(dropOutOfStock([addOf('maggi')], d, '2026-12-13').blocked).toEqual(['Maggi Masala Noodles 70 g']);
    expect(dropOutOfStock([addOf('maggi')], deps({ maggi: 0 }, { maggi: { stock: 5, expires_on: '2027-01-01' } }), '2026-12-13').blocked).toEqual([]);
  });

  it('voice: "Maggi" with no stock is not billed; the echo is replaced by "no stock"', async () => {
    const h = harness();
    const out = await runIntents(reply([addOf('maggi')], 'Bill 1, 1 item, ₹14'), h.deps);
    expect(h.state.bills[1]?.lines ?? []).toEqual([]);
    expect(out.text).toBe('Maggi Masala Noodles 70 g: no stock. Not added to the bill.');
    expect(out.speak).toBe(out.text);
    expect(out.text).not.toContain('₹14');
  });

  it('voice: other items in the same sentence are still billed', async () => {
    const h = harness();
    const out = await runIntents(reply([addOf('maggi', 'surf-s')], 'Bill 1, 2 items, ₹74'), h.deps);
    expect(h.state.bills[1]?.lines.map((l) => l.shop_product_id)).toEqual(['surf-s']);
    expect(out.text).toMatch(/^Bill 1: ₹60\S*\. Maggi Masala Noodles 70 g: no stock\. Not added to the bill\.$/);
  });
});
