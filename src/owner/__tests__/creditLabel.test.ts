// Finale fix 6: a bill on khata / udhaar is "Credit (unpaid)", never "paid".
import { afterEach, describe, expect, it, vi } from 'vitest';

import { setUiLanguage, t } from '@/lib/i18n.ts';

vi.mock('@/lib/db', () => ({ getTodayBills: vi.fn() }));
vi.mock('@/lib/db.ts', () => ({ markBillPaid: vi.fn(async () => ({})), getTodayBills: vi.fn() }));

const { paymentLabel } = await import('../todayStore.ts');
const { paidText } = await import('../voiceActions.ts');
const { summariseIntents } = await import('../transcript.ts');
const { useCloseFlow } = await import('../closeFlow.ts');

afterEach(() => setUiLanguage('en'));

describe('credit is shown as not paid', () => {
  it.each([
    ['en', 'Credit (unpaid)', /\bpaid\b/i],
    ['ta', 'கடன் (பணம் வரவில்லை)', /கட்டியாச்சு/],
    ['hi', 'उधार (पैसे बाकी)', /मिल/],
  ] as const)('%s: Bills tab and day total, the reply, the heard line', (lang, label, paid) => {
    setUiLanguage(lang);
    expect(paymentLabel('credit')).toBe(label);
    expect(paidText(2, 'credit')).not.toMatch(paid);
    expect(paidText(2, 'credit')).toContain('2');
    expect(summariseIntents([{ type: 'mark_paid', mode: 'credit' }], new Map(), { bills: {}, active: null }, { bills: {}, active: null })).toContain(label);
    // Cash and UPI read as before.
    expect(paidText(2, 'cash')).toBe(t('voice.paid', { n: 2, mode: t('pay.cash') }));
    expect(paymentLabel('cash')).toBe(t('pay.cash'));
  });

  it('paying a bill that is already on credit says so', async () => {
    const bill = { bill_no: 1, client_bill_id: 'c', order_id: null, opened_at: '', lines: [] } as never;
    useCloseFlow.getState().open({ bill, shop: { id: 's', name: 'S', upi_vpa: 'a@b' }, close: async () => ({ bill_id: 'b', total_paise: 0 }) as never });
    await useCloseFlow.getState().pay('credit');
    expect(useCloseFlow.getState().paidMode).toBe('credit');
    await expect(useCloseFlow.getState().pay('cash')).rejects.toThrow('Bill 1: credit (unpaid)');
    useCloseFlow.getState().dismiss();
  });
});
