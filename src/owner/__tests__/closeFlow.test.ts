import type { OpenBill } from '@shared/contracts/types.ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { billAwaitingPayment, PAID_LINGER_MS, useCloseFlow, VOICE_CLOSE_UNDO_MS, type Closed } from '../closeFlow.ts';

const markBillPaid = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db.ts', () => ({ markBillPaid }));

const bill: OpenBill = {
  bill_no: 1,
  client_bill_id: 'c1',
  order_id: null,
  opened_at: '2026-12-09T05:00:00Z',
  lines: [{ line_id: 'l', shop_product_id: 'sugar', name: 'Sugar (loose)', qty: 2, unit: 'kg', rate_paise: 4400, amount_paise: 8800, confidence: 1, uncertain: false }],
};
const shop = { id: 's', name: 'Shop', upi_vpa: 'shop@upi' };
const closed: Closed = { bill_id: 'b1', shop_id: 's', bill_no: 1, total_paise: 8800, lines: [], created_at: '2026-12-09T05:01:00Z', created: true };

describe('close flow', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    markBillPaid.mockReset().mockResolvedValue({ bill_id: 'b1', status: 'paid', payment_mode: 'cash', paid_at: '' });
    useCloseFlow.getState().dismiss();
  });
  afterEach(() => vi.useRealTimers());

  it('voice: counts down, then closes by itself', async () => {
    const close = vi.fn().mockResolvedValue(closed);
    useCloseFlow.getState().open({ bill, shop, close, voice: true });
    expect(useCloseFlow.getState().phase).toBe('countdown');
    expect(billAwaitingPayment()).toBe(1);
    await vi.advanceTimersByTimeAsync(VOICE_CLOSE_UNDO_MS - 1);
    expect(close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(useCloseFlow.getState()).toMatchObject({ phase: 'closed', result: closed });
  });

  it('voice: Undo inside the window writes nothing and puts the sheet away', async () => {
    const close = vi.fn().mockResolvedValue(closed);
    useCloseFlow.getState().open({ bill, shop, close, voice: true });
    expect(useCloseFlow.getState().undo()).toBe(true);
    await vi.advanceTimersByTimeAsync(VOICE_CLOSE_UNDO_MS * 2);
    expect(close).not.toHaveBeenCalled();
    expect(useCloseFlow.getState().phase).toBeNull();
    expect(billAwaitingPayment()).toBeNull();
  });

  it('a payment during the countdown closes at once, marks paid, then the sheet goes away', async () => {
    const close = vi.fn().mockResolvedValue(closed);
    const onPaid = vi.fn();
    useCloseFlow.getState().open({ bill, shop, close, voice: true, onPaid });
    await useCloseFlow.getState().pay('cash');
    expect(close).toHaveBeenCalledTimes(1);
    expect(markBillPaid).toHaveBeenCalledWith({ p_bill_id: 'b1', p_mode: 'cash' });
    expect(onPaid).toHaveBeenCalledWith('cash', closed);
    expect(useCloseFlow.getState()).toMatchObject({ phase: 'paid', paidMode: 'cash' });
    expect(billAwaitingPayment()).toBeNull();
    await vi.advanceTimersByTimeAsync(VOICE_CLOSE_UNDO_MS); // the countdown timer must not close twice
    expect(close).toHaveBeenCalledTimes(1);
    expect(useCloseFlow.getState().phase).toBeNull(); // dismissed after PAID_LINGER_MS
    expect(PAID_LINGER_MS).toBeLessThan(VOICE_CLOSE_UNDO_MS);
  });

  it('tap path: review until "Close bill", Undo does not apply', async () => {
    const close = vi.fn().mockResolvedValue(closed);
    useCloseFlow.getState().open({ bill, shop, close });
    expect(useCloseFlow.getState().phase).toBe('review');
    expect(useCloseFlow.getState().undo()).toBe(false);
    await vi.advanceTimersByTimeAsync(VOICE_CLOSE_UNDO_MS * 2);
    expect(close).not.toHaveBeenCalled();
    await useCloseFlow.getState().confirm();
    expect(useCloseFlow.getState().phase).toBe('closed');
  });

  it('a failed close goes back to review with the error; paying then throws', async () => {
    const close = vi.fn().mockRejectedValue(new Error('unknown product for this shop'));
    useCloseFlow.getState().open({ bill, shop, close, voice: true });
    await expect(useCloseFlow.getState().pay('upi')).rejects.toThrow('unknown product for this shop');
    expect(useCloseFlow.getState()).toMatchObject({ phase: 'review', error: 'unknown product for this shop' });
    expect(markBillPaid).not.toHaveBeenCalled();
  });

  it('a failed payment keeps the sheet open on the closed bill', async () => {
    markBillPaid.mockRejectedValueOnce(new Error('network down'));
    useCloseFlow.getState().open({ bill, shop, close: vi.fn().mockResolvedValue(closed), voice: true });
    await expect(useCloseFlow.getState().pay('upi')).rejects.toThrow('network down');
    expect(useCloseFlow.getState()).toMatchObject({ phase: 'closed', paying: null });
    expect(billAwaitingPayment()).toBe(1);
  });
});
