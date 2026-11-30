// DEV ONLY: renders CloseBillSheet with a fake bill and a mocked close(). Not linked from the app.
import type { OpenBill } from '@shared/contracts/types.ts';
import { useState } from 'react';
import { View } from 'react-native';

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

export default function DevCloseSheet() {
  const [visible, setVisible] = useState(true);
  return (
    <ToastProvider>
      <View style={{ flex: 1, padding: 24 }}>
        <BigButton label="Open sheet" onPress={() => setVisible(true)} />
        <CloseBillSheet
          visible={visible}
          bill={bill}
          shop={{ id: 'shop-1', name: 'Annachikadai Stores', upi_vpa: 'annachikadai@upi' }}
          // MOCK: remove in wave 2
          close={async () => ({
            bill_id: 'bill-1',
            shop_id: 'shop-1',
            bill_no: 2,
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
          })}
          onClosed={() => {}}
          onPaid={() => {}}
          onDismiss={() => setVisible(false)}
        />
      </View>
    </ToastProvider>
  );
}
