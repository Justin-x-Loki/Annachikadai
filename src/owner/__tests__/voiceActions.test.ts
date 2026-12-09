import type { Intent } from '@shared/contracts/intents.ts';
import type { BillNo, CatalogueItem } from '@shared/contracts/types.ts';
import type { StockCount, VoiceResponse } from '@shared/contracts/voice.ts';
import { describe, expect, it, vi } from 'vitest';

import type { StockAdjustment } from '@/lib/rpcTypes.ts';

import { applyIntents, EMPTY_BILLS, type BillsState, type CatalogueIndex } from '../applyIntents.ts';
import {
  clarificationChoice,
  closePromptText,
  runIntents,
  runSteps,
  splitIntents,
  type Clarification,
  type OwnerVoiceDeps,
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
  } satisfies OwnerVoiceDeps;
  return {
    deps,
    get state() { return state; },
    get sheet() { return sheet; },
    stock,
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
    await runIntents(reply([{ type: 'add_items', items: [{ shop_product_id: 'maggi', qty: 1, unit: 'pcs', spoken: 'm', confidence: 1 }] }, { type: 'close_bill' }]), h.deps);
    const out = await runIntents(reply([{ type: 'mark_paid', mode: 'upi' }], 'Paid by UPI'), h.deps);
    expect(h.deps.pay).toHaveBeenCalledWith('upi');
    expect(out).toMatchObject({ kind: 'ok', text: 'Paid by UPI', speak: 'Paid by UPI' });
  });

  it('asks instead of assuming when the mode was inferred', async () => {
    const h = harness();
    await runIntents(reply([{ type: 'add_items', bill_no: 2, items: [{ shop_product_id: 'maggi', qty: 1, unit: 'pcs', spoken: 'm', confidence: 1 }] }, { type: 'close_bill', bill_no: 2 }]), h.deps);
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
    await runIntents(reply([{ type: 'add_items', bill_no: 1, items: [{ shop_product_id: 'maggi', qty: 1, unit: 'pcs', spoken: 'm', confidence: 1 }] }, { type: 'close_bill', bill_no: 1 }]), h.deps);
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
