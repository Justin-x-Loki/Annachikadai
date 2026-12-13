// Owner pays a supply order (distributor mode, 0023): return credit first, then the rest by UPI
// (a QR for the distributor's UPI ID with the exact amount) or cash. Paid orders show in Bill box
// under Purchases.
import { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';

import type { Distributor, SupplyOrder } from '@shared/contracts/types.ts';
import { formatINR } from '@shared/money.ts';
import { buildUpiUri } from '@shared/upi.ts';

import { useT } from '@/lib/i18n';
import { amountDue } from '@/lib/supply';
import { paySupplyOrder } from '@/lib/supplyDb';
import { SheetModal, supplyStyles } from '@/supply/ui';
import { BigButton, colors, fonts, fontSize, shadow, showToast, space, radius } from '@/ui';

import { supplyErrorText } from './supplyDraft';

export function SupplyPaySheet({
  order,
  distributor,
  creditPaise,
  onClose,
  onPaid,
}: {
  order: SupplyOrder;
  distributor: Distributor | null;
  creditPaise: number;
  onClose(): void;
  onPaid(order: SupplyOrder): void;
}) {
  const t = useT();
  const [useCredit, setUseCredit] = useState(creditPaise > 0);
  const [busy, setBusy] = useState(false);
  const { credit, due } = amountDue(order.total_paise, useCredit ? creditPaise : 0);

  const upiUri = useMemo(() => {
    if (!distributor || due <= 0) return null;
    try {
      return buildUpiUri({ vpa: distributor.upi_vpa, name: distributor.name, amountPaise: due, note: order.order_ref });
    } catch {
      return null;
    }
  }, [distributor, due, order.order_ref]);

  const pay = async (mode: 'upi' | 'cash') => {
    setBusy(true);
    try {
      const paid = await paySupplyOrder(order.id, mode, useCredit);
      showToast(t('supply.paidOk', { ref: paid.order_ref }), 'info');
      onPaid(paid);
    } catch (e) {
      showToast(t('supply.payFailed', { error: supplyErrorText(e) }), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SheetModal title={t('supply.payTitle', { ref: order.order_ref })} onClose={onClose} busy={busy} testID="supply-pay-sheet">
      <View style={styles.amounts}>
        <Text style={supplyStyles.label}>{t('bills.total')}</Text>
        <Text style={styles.total}>{formatINR(order.total_paise)}</Text>
      </View>
      {creditPaise > 0 ? (
        <View style={styles.creditRow}>
          <BigButton
            label={useCredit ? `✓ ${t('supply.payWithCredit')}` : t('supply.payWithCredit')}
            variant={useCredit ? 'primary' : 'secondary'}
            size="compact"
            onPress={() => setUseCredit(!useCredit)}
            disabled={busy}
            testID="supply-pay-credit"
          />
          <Text style={supplyStyles.muted}>{t('supply.payCreditUsed', { amount: formatINR(credit) })}</Text>
        </View>
      ) : null}
      {due > 0 ? (
        <>
          <Text style={styles.due} testID="supply-pay-due">
            {t('supply.payDue', { amount: formatINR(due) })}
          </Text>
          {upiUri ? (
            <View style={[styles.qr, shadow.md]}>
              <Text style={supplyStyles.muted}>{t('supply.payScan', { name: distributor?.name ?? '' })}</Text>
              <View style={styles.qrFrame}>
                <QRCode value={upiUri} size={200} color={colors.text} />
              </View>
              <Text style={supplyStyles.muted}>{distributor?.upi_vpa}</Text>
            </View>
          ) : (
            <Text style={supplyStyles.muted}>{t('supply.noUpi')}</Text>
          )}
          <View style={styles.buttons}>
            {upiUri ? (
              <BigButton label={t('supply.payUpiDone')} icon="qr" onPress={() => void pay('upi')} disabled={busy} testID="supply-pay-upi" />
            ) : null}
            <BigButton label={t('supply.payCash')} icon="cash" variant="secondary" onPress={() => void pay('cash')} disabled={busy} testID="supply-pay-cash" />
          </View>
        </>
      ) : (
        <>
          <Text style={supplyStyles.muted}>{t('supply.payCreditOnly')}</Text>
          <BigButton label={t('common.confirm')} icon="check" onPress={() => void pay('cash')} disabled={busy} testID="supply-pay-credit-only" />
        </>
      )}
    </SheetModal>
  );
}

const styles = StyleSheet.create({
  amounts: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  total: { fontFamily: fonts.body, fontSize: fontSize.large, fontWeight: '900', color: colors.text },
  due: { fontFamily: fonts.display, fontSize: fontSize.total, color: colors.primaryDark, textAlign: 'center' },
  creditRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.sm },
  qr: { alignItems: 'center', gap: space.sm, padding: space.md, borderRadius: radius.lg, backgroundColor: colors.surface },
  qrFrame: { padding: space.sm, backgroundColor: '#FFFFFF', borderRadius: radius.md },
  buttons: { gap: space.sm },
});
