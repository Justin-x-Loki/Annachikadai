// Close-bill sheet (task 2C). Two phases: review (lines + total + "Close bill") then receipt
// (UPI QR, UPI / Cash / Credit, Share). The receipt renders from the close() result because the
// store removes the bill once it is closed.
import type { RpcReturns } from '@shared/contracts/rpc.ts';
import type { OpenBill, PaymentMode, Shop } from '@shared/contracts/types.ts';
import { formatINR } from '@shared/money.ts';
import { buildUpiUri } from '@shared/upi.ts';
import { useCallback, useMemo, useRef, useState } from 'react';
import { Modal, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';

import { markBillPaid } from '@/lib/db';
import { unitLabel } from '@/lib/lineQty';
import {
  BigButton,
  FadeIn,
  Icon,
  LineItemRow,
  MoneyText,
  colors,
  fontSize,
  radius,
  shadow,
  showToast,
  space,
} from '@/ui';

export interface CloseBillSheetProps {
  visible: boolean;
  /** Snapshot of the bill taken by the counter when the sheet opened. The store removes the bill
   *  once it is closed, so the sheet must render the receipt from the close result, not from this. */
  bill: OpenBill;
  shop: Pick<Shop, 'id' | 'name' | 'upi_vpa'>;
  /** Performs the close. The counter passes `() => billStore.closeBill(bill.bill_no)` (2B), which
   *  calls rpc close_bill (idempotent on client_bill_id) and removes the bill on success. The sheet
   *  calls this once on "Close bill" and may call it again on retry; it never calls the RPC itself. */
  close(): Promise<RpcReturns<'close_bill'>>;
  /** Called after close() succeeds (receipt + QR are then shown). */
  onClosed(result: RpcReturns<'close_bill'>): void;
  /** Called after rpc mark_bill_paid succeeds. */
  onPaid(mode: PaymentMode): void;
  onDismiss(): void;
}

type Closed = RpcReturns<'close_bill'>;

const errMsg = (e: unknown) =>
  e instanceof Error && e.message ? e.message : 'Something went wrong';

function receiptText(shopName: string, r: Closed): string {
  const rows = r.lines.map(
    (l) =>
      `${l.name}  ${l.qty} ${unitLabel(l.unit, l.name)} x ${formatINR(l.rate_paise)} = ${formatINR(l.amount_paise)}`,
  );
  const when = new Date(r.created_at).toLocaleString();
  return [
    shopName,
    `Bill ${r.bill_no}  ${when}`,
    '',
    ...rows,
    '',
    `Total ${formatINR(r.total_paise)}`,
  ].join('\n');
}

export function CloseBillSheet(props: CloseBillSheetProps) {
  // The body is mounted only while visible, so every opening starts from fresh state.
  return (
    <Modal
      visible={props.visible}
      transparent
      animationType="slide"
      onRequestClose={props.onDismiss}
    >
      {props.visible ? <SheetBody key={props.bill.client_bill_id} {...props} /> : null}
    </Modal>
  );
}

function SheetBody({ bill, shop, close, onClosed, onPaid, onDismiss }: CloseBillSheetProps) {
  const [result, setResult] = useState<Closed | null>(null);
  const [closing, setClosing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [paying, setPaying] = useState<PaymentMode | null>(null);
  const inFlight = useRef(false);

  const previewTotal = useMemo(
    () => bill.lines.reduce((s, l) => s + l.amount_paise, 0),
    [bill.lines],
  );

  const doClose = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setClosing(true);
    setError(null);
    try {
      const r = await close();
      setResult(r);
      onClosed(r);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      inFlight.current = false;
      setClosing(false);
    }
  }, [close, onClosed]);

  const doPay = useCallback(
    async (mode: PaymentMode) => {
      if (!result || paying) return;
      setPaying(mode);
      try {
        await markBillPaid({ p_bill_id: result.bill_id, p_mode: mode });
        onPaid(mode);
        showToast(`Bill ${result.bill_no} paid: ${mode.toUpperCase()}`);
      } catch (e) {
        showToast(errMsg(e), 'error');
      } finally {
        setPaying(null);
      }
    },
    [result, paying, onPaid],
  );

  const share = useCallback(async () => {
    if (!result) return;
    const text = receiptText(shop.name, result);
    try {
      const nav = Platform.OS === 'web' && typeof navigator !== 'undefined' ? navigator : undefined;
      if (nav && typeof nav.share === 'function') {
        await nav.share({ title: `${shop.name} bill ${result.bill_no}`, text });
        return;
      }
      if (nav?.clipboard?.writeText) {
        await nav.clipboard.writeText(text);
        showToast('Receipt copied');
        return;
      }
      showToast('Sharing is not available here', 'error');
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') return; // user cancelled the share sheet
      try {
        await navigator.clipboard.writeText(text);
        showToast('Receipt copied');
      } catch {
        showToast('Could not share the receipt', 'error');
      }
    }
  }, [result, shop.name]);

  const upiUri = useMemo(() => {
    if (!result || result.total_paise <= 0) return null;
    try {
      return buildUpiUri({
        vpa: shop.upi_vpa,
        name: shop.name,
        amountPaise: result.total_paise,
        note: `Bill ${result.bill_no}`,
      });
    } catch {
      return null;
    }
  }, [result, shop.upi_vpa, shop.name]);

  return (
    <View style={styles.backdrop}>
      <View style={styles.sheet} testID="close-bill-sheet">
        <View style={styles.grabber} />
        <ScrollView contentContainerStyle={styles.content}>
          {result ? (
            <>
              <FadeIn>
                <View style={styles.successRow}>
                  <View style={styles.successIcon}>
                    <Icon name="check" size={28} color="#FFFFFF" strokeWidth={3.5} />
                  </View>
                  <Text style={styles.successText}>Bill closed</Text>
                </View>
              </FadeIn>
              <View style={[styles.receipt, shadow.md]}>
                <Text style={styles.shopName}>{shop.name}</Text>
                <Text style={styles.subCenter}>
                  Bill {result.bill_no} · {new Date(result.created_at).toLocaleString()}
                </Text>
                <View style={styles.dash} />
                <View style={styles.lines}>
                  {result.lines.map((l, i) => (
                    <LineItemRow
                      key={`${l.shop_product_id}-${i}`}
                      name={l.name}
                      qty={l.qty}
                      unit={l.unit}
                      ratePaise={l.rate_paise}
                      amountPaise={l.amount_paise}
                    />
                  ))}
                </View>
                <View style={styles.dash} />
                <View style={styles.totalRow}>
                  <Text style={styles.totalLabel}>Total</Text>
                  <MoneyText paise={result.total_paise} total />
                </View>
              </View>
              {upiUri ? (
                <View style={[styles.qr, shadow.md]} accessibilityLabel={`UPI QR for ${formatINR(result.total_paise)}`}>
                  <View style={styles.qrHead}>
                    <Icon name="qr" size={22} color={colors.primary} />
                    <Text style={styles.qrTitle}>Scan to pay</Text>
                  </View>
                  <View style={styles.qrFrame}>
                    <QRCode value={upiUri} size={220} color={colors.text} />
                  </View>
                  <Text style={styles.sub}>{shop.upi_vpa}</Text>
                </View>
              ) : null}
              <Text style={styles.payPrompt}>How did they pay?</Text>
              <View style={styles.payRow}>
                <BigButton
                  label="UPI"
                  icon="qr"
                  testID="pay-upi"
                  onPress={() => doPay('upi')}
                  disabled={!!paying}
                  style={styles.flex}
                />
                <BigButton
                  label="Cash"
                  icon="cash"
                  variant="success"
                  testID="pay-cash"
                  onPress={() => doPay('cash')}
                  disabled={!!paying}
                  style={styles.flex}
                />
                <BigButton
                  label="Credit"
                  icon="book"
                  testID="pay-credit"
                  onPress={() => doPay('credit')}
                  disabled={!!paying}
                  variant="secondary"
                  style={styles.flex}
                />
              </View>
              <BigButton label="Share receipt" icon="share" testID="share-receipt" onPress={share} variant="secondary" />
            </>
          ) : (
            <>
              <View style={styles.reviewHead}>
                <View style={styles.reviewIcon}>
                  <Icon name="receipt" size={26} color={colors.primary} />
                </View>
                <Text style={styles.title}>Bill {bill.bill_no}</Text>
              </View>
              <View style={styles.lines}>
                {bill.lines.map((l) => (
                  <LineItemRow
                    key={l.line_id}
                    name={l.name}
                    qty={l.qty}
                    unit={l.unit}
                    ratePaise={l.rate_paise}
                    amountPaise={l.amount_paise}
                  />
                ))}
              </View>
              <View style={styles.totalRow}>
                <Text style={styles.totalLabel}>Total</Text>
                <MoneyText paise={previewTotal} total />
              </View>
              {error ? (
                <View style={styles.errorBox}>
                  <Icon name="alert" size={20} color={colors.danger} />
                  <Text accessibilityRole="alert" style={styles.error}>
                    {error}
                  </Text>
                </View>
              ) : null}
              <BigButton
                label={closing ? 'Closing...' : error ? 'Retry close bill' : 'Close bill'}
                icon="checkCircle"
                variant="success"
                testID="close-bill"
                onPress={doClose}
                disabled={closing}
              />
              <BigButton label="Back" testID="close-bill-back" onPress={onDismiss} variant="ghost" disabled={closing} />
            </>
          )}
          {result ? <BigButton label="Done" testID="close-bill-done" onPress={onDismiss} variant="ghost" /> : null}
        </ScrollView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(43,29,14,0.55)',
    justifyContent: 'flex-end',
    alignItems: 'center',
  },
  sheet: {
    width: '100%',
    maxWidth: 640,
    maxHeight: '92%',
    backgroundColor: colors.bg,
    borderTopLeftRadius: radius.lg + 8,
    borderTopRightRadius: radius.lg + 8,
  },
  grabber: { alignSelf: 'center', width: 56, height: 6, borderRadius: 3, backgroundColor: colors.border, marginTop: space.sm },
  content: { padding: space.lg, gap: space.md },
  reviewHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm + 4 },
  reviewIcon: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { fontSize: fontSize.title, fontWeight: '900', color: colors.text },
  successRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm + 4 },
  successIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.leaf,
    alignItems: 'center',
    justifyContent: 'center',
  },
  successText: { fontSize: fontSize.large, fontWeight: '900', color: colors.leaf },
  receipt: {
    gap: space.sm,
    padding: space.md,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  shopName: { fontSize: fontSize.large + 2, fontWeight: '900', color: colors.text, textAlign: 'center' },
  sub: { fontSize: fontSize.small - 2, color: colors.textMuted, fontWeight: '600' },
  subCenter: { fontSize: fontSize.small - 2, color: colors.textMuted, textAlign: 'center' },
  dash: { borderTopWidth: 2, borderTopColor: colors.border, borderStyle: 'dashed', marginVertical: space.xs },
  lines: { gap: space.sm },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  totalLabel: { fontSize: fontSize.large, fontWeight: '800', color: colors.text },
  qr: {
    alignItems: 'center',
    gap: space.sm,
    padding: space.md,
    borderRadius: radius.lg,
    backgroundColor: '#FFFFFF',
    borderWidth: 2,
    borderColor: colors.primarySoft,
  },
  qrHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  qrTitle: { fontSize: fontSize.base, fontWeight: '900', color: colors.text },
  qrFrame: { padding: space.sm + 4, borderRadius: radius.md, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: colors.border },
  payPrompt: { fontSize: fontSize.small, fontWeight: '900', color: colors.textMuted, textAlign: 'center' },
  payRow: { flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' },
  flex: { flex: 1, minWidth: 140 },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    padding: space.sm + 4,
    borderRadius: radius.md,
    backgroundColor: colors.dangerSoft,
  },
  error: { fontSize: fontSize.base - 2, color: colors.danger, fontWeight: '700', flexShrink: 1 },
});
