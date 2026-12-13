// DEV ONLY: renders CloseBillSheet with a fake bill and a mocked close(). Not linked from the app.
import type { OpenBill } from '@shared/contracts/types.ts';
import { useEffect } from 'react';
import { View } from 'react-native';

import { useCloseFlow } from '@/owner/closeFlow';
import { CloseBillSheet } from '@/owner/CloseBillSheet';
import { BigButton, ToastProvider } from '@/ui';

const bill: OpenBill = {
  bill_no: 2,
  client_bill_id: '00000000-0000-4000-8000-000000000002',
  order_id: null,
  opened_at: new Date().toISOString(),
  lines: [
    { line_id: 'a', shop_product_id: 'sp-1', name: 'Toor Dal 1 kg', qty: 2, unit: 'kg', rate_paise: 16000, amount_paise: 32000, confidence: 1 },
    { line_id: 'b', shop_product_id: 'sp-2', name: 'Sugar', qty: 1.5, unit: 'kg', rate_paise: 4400, amount_paise: 6600, confidence: 1 },
  ],
} as OpenBill;

const shop = { id: 'shop-1', name: 'Annachikadai Stores', upi_vpa: 'annachikadai@upi' };

// MOCK: a close() that never touches the database.
const close = async () => ({
  bill_id: 'bill-1',
  shop_id: 'shop-1',
  bill_no: 2 as const,
  total_paise: 38600,
  created_at: new Date().toISOString(),
  created: true,
  lines: bill.lines.map((l) => ({
    shop_product_id: l.shop_product_id,
    name: l.name,
    qty: l.qty,
    unit: l.unit,
    rate_paise: l.rate_paise,
    amount_paise: l.amount_paise,
  })),
});

export default function DevCloseSheet() {
  useEffect(() => {
    useCloseFlow.getState().open({ bill, shop, close });
    return () => useCloseFlow.getState().dismiss();
  }, []);
  return (
    <ToastProvider>
      <View style={{ flex: 1, padding: 24, gap: 12 }}>
        <BigButton label="Open sheet (tap path)" onPress={() => useCloseFlow.getState().open({ bill, shop, close })} />
        <BigButton label="Open sheet (voice path)" onPress={() => useCloseFlow.getState().open({ bill, shop, close, voice: true })} />
        <CloseBillSheet />
      </View>
    </ToastProvider>
  );
}
