// Close-bill sheet (task 2C, round 3 F3). A view over the close flow store (closeFlow.ts):
//   review   -> lines + total + "Close bill"           (tap path)
//   countdown-> QR + total + 5 s Undo, closes by itself (voice "Bill N close")
//   closed   -> receipt, UPI QR, UPI / Cash / Credit, Share
//   paid     -> "Paid", then the sheet puts itself away
// `inline` renders it as an overlay inside the owner layout instead of a Modal, so the talk
// button below it stays reachable ("cash" / "UPI vandhachu" while the QR is showing).
import type { RpcReturns } from '@shared/contracts/rpc.ts';
import type { PaymentMode } from '@shared/contracts/types.ts';
import { formatINR } from '@shared/money.ts';
import { buildUpiUri } from '@shared/upi.ts';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Modal, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';

import { unitLabel } from '@/lib/lineQty';
import {
  BigButton,
  Icon,
  LineItemRow,
  MoneyText,
  colors,
  fontSize,
  radius,
  shadow,
  showToast,
  space,
  fonts,
} from '@/ui';

import { useCloseFlow } from './closeFlow';

export interface CloseBillSheetProps {
  /** Overlay inside the parent view instead of a Modal (the owner dock stays usable). */
  inline?: boolean;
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

export function CloseBillSheet({ inline = false }: CloseBillSheetProps) {
  const phase = useCloseFlow((s) => s.phase);
  const bill = useCloseFlow((s) => s.bill);
  const visible = phase !== null && bill !== null;
  if (inline) {
    return visible ? (
      <View style={styles.inlineHost} testID="close-bill-overlay">
        <SheetBody key={bill.client_bill_id} inline />
      </View>
    ) : null;
  }
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={() => useCloseFlow.getState().dismiss()}
    >
      {visible ? <SheetBody key={bill.client_bill_id} /> : null}
    </Modal>
  );
}

function useCountdown(endsAt: number | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (endsAt === null) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [endsAt]);
  return endsAt === null ? null : Math.max(0, Math.ceil((endsAt - now) / 1000));
}

function SheetBody({ inline = false }: { inline?: boolean }) {
  const bill = useCloseFlow((s) => s.bill)!;
  const shop = useCloseFlow((s) => s.shop)!;
  const phase = useCloseFlow((s) => s.phase)!;
  const result = useCloseFlow((s) => s.result);
  const error = useCloseFlow((s) => s.error);
  const paying = useCloseFlow((s) => s.paying);
  const paidMode = useCloseFlow((s) => s.paidMode);
  const endsAt = useCloseFlow((s) => s.endsAt);
  const secondsLeft = useCountdown(phase === 'countdown' ? endsAt : null);
  const flow = useCloseFlow.getState;

  const previewTotal = useMemo(
    () => bill.lines.reduce((s, l) => s + l.amount_paise, 0),
    [bill.lines],
  );
  const total = result?.total_paise ?? previewTotal;
  const billNo = result?.bill_no ?? bill.bill_no;
  const showQr = phase !== 'review';

  const doPay = useCallback(
    async (mode: PaymentMode) => {
      try {
        await flow().pay(mode);
        showToast(`Bill ${billNo} paid: ${mode.toUpperCase()}`);
      } catch (e) {
        showToast(errMsg(e), 'error');
      }
    },
    [billNo, flow],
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
    if (!showQr || total <= 0) return null;
    try {
      return buildUpiUri({
        vpa: shop.upi_vpa,
        name: shop.name,
        amountPaise: total,
        note: `Bill ${billNo}`,
      });
    } catch {
      return null;
    }
  }, [showQr, total, shop.upi_vpa, shop.name, billNo]);

  const payButtons = (
    <>
      <Text style={styles.payPrompt}>How did they pay? Say it or tap.</Text>
      <View style={styles.payRow}>
        <BigButton
          label="UPI"
          icon="qr"
          testID="pay-upi"
          onPress={() => void doPay('upi')}
          disabled={!!paying}
          style={styles.flex}
        />
        <BigButton
          label="Cash"
          icon="cash"
          variant="success"
          testID="pay-cash"
          onPress={() => void doPay('cash')}
          disabled={!!paying}
          style={styles.flex}
        />
        <BigButton
          label="Credit"
          icon="book"
          testID="pay-credit"
          onPress={() => void doPay('credit')}
          disabled={!!paying}
          variant="secondary"
          style={styles.flex}
        />
      </View>
    </>
  );

  return (
    <View style={styles.backdrop}>
      <View style={[styles.sheet, inline && styles.sheetInline]} testID="close-bill-sheet">
        <View style={styles.grabber} />
        <ScrollView contentContainerStyle={styles.content}>
          {phase === 'review' ? (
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
                label={error ? 'Retry close bill' : 'Close bill'}
                icon="checkCircle"
                variant="success"
                testID="close-bill"
                onPress={() => void flow().confirm()}
              />
              <BigButton
                label="Back"
                testID="close-bill-back"
                onPress={() => flow().dismiss()}
                variant="ghost"
              />
            </>
          ) : (
            <>
              <View style={styles.headRow}>
                {phase === 'paid' ? (
                  <View style={styles.successRow}>
                    <View style={styles.successIcon}>
                      <Icon name="check" size={28} color="#FFFFFF" strokeWidth={3.5} />
                    </View>
                    <Text style={styles.successText} testID="close-bill-paid">
                      Paid · {(paidMode ?? '').toUpperCase()}
                    </Text>
                  </View>
                ) : phase === 'countdown' ? (
                  <View style={styles.countRow}>
                    <Text style={styles.countText} testID="close-countdown">
                      Closing Bill {bill.bill_no} in {secondsLeft ?? 0}…
                    </Text>
                    <BigButton
                      label="Undo"
                      icon="undo"
                      testID="close-undo"
                      variant="secondary"
                      size="compact"
                      onPress={() => flow().undo()}
                    />
                  </View>
                ) : phase === 'closing' ? (
                  <Text style={styles.countText}>Closing Bill {bill.bill_no}…</Text>
                ) : (
                  <View style={styles.successRow}>
                    <View style={styles.successIcon}>
                      <Icon name="check" size={28} color="#FFFFFF" strokeWidth={3.5} />
                    </View>
                    <Text style={styles.successText}>Bill {billNo} closed</Text>
                  </View>
                )}
              </View>
              <View style={styles.bigTotal}>
                <Text style={styles.bigTotalLabel}>Bill {billNo}</Text>
                <MoneyText paise={total} total />
              </View>
              {upiUri && phase !== 'paid' ? (
                <View
                  style={[styles.qr, shadow.md]}
                  accessibilityLabel={`UPI QR for ${formatINR(total)}`}
                >
                  <View style={styles.qrFrame}>
                    <QRCode value={upiUri} size={200} color={colors.text} />
                  </View>
                  <Text style={styles.sub}>{shop.upi_vpa}</Text>
                </View>
              ) : null}
              {phase !== 'paid' ? payButtons : null}
              {result ? (
                <View style={[styles.receipt, shadow.sm]}>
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
                </View>
              ) : null}
              {result ? (
                <BigButton
                  label="Share receipt"
                  icon="share"
                  testID="share-receipt"
                  onPress={share}
                  variant="secondary"
                />
              ) : null}
              {phase === 'closed' || phase === 'paid' ? (
                <BigButton
                  label="Done"
                  testID="close-bill-done"
                  onPress={() => flow().dismiss()}
                  variant="ghost"
                />
              ) : null}
            </>
          )}
        </ScrollView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(24,28,29,0.55)',
    justifyContent: 'flex-end',
    alignItems: 'center',
  },
  sheetInline: { maxHeight: '86%' },
  inlineHost: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 20 },
  headRow: { minHeight: 56, justifyContent: 'center' },
  countRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  countText: {
    fontFamily: fonts.body,
    flex: 1,
    minWidth: 180,
    fontSize: fontSize.base,
    fontWeight: '900',
    color: colors.primaryDark,
  },
  bigTotal: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: space.sm,
  },
  bigTotalLabel: {
    fontFamily: fonts.body,
    fontSize: fontSize.large,
    fontWeight: '900',
    color: colors.text,
  },
  sheet: {
    width: '100%',
    maxWidth: 640,
    maxHeight: '92%',
    backgroundColor: colors.bg,
    borderTopLeftRadius: radius.lg + 8,
    borderTopRightRadius: radius.lg + 8,
  },
  grabber: {
    alignSelf: 'center',
    width: 56,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.border,
    marginTop: space.sm,
  },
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
  title: {
    fontFamily: fonts.body,
    fontSize: fontSize.title,
    fontWeight: '900',
    color: colors.text,
  },
  successRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm + 4,
  },
  successIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.leaf,
    alignItems: 'center',
    justifyContent: 'center',
  },
  successText: {
    fontFamily: fonts.body,
    fontSize: fontSize.large,
    fontWeight: '900',
    color: colors.leaf,
  },
  receipt: {
    gap: space.sm,
    padding: space.md,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  shopName: {
    fontFamily: fonts.body,
    fontSize: fontSize.large + 2,
    fontWeight: '900',
    color: colors.text,
    textAlign: 'center',
  },
  sub: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    color: colors.textMuted,
    fontWeight: '600',
  },
  subCenter: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    color: colors.textMuted,
    textAlign: 'center',
  },
  dash: {
    borderTopWidth: 2,
    borderTopColor: colors.border,
    borderStyle: 'dashed',
    marginVertical: space.xs,
  },
  lines: { gap: space.sm },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  totalLabel: {
    fontFamily: fonts.body,
    fontSize: fontSize.large,
    fontWeight: '800',
    color: colors.text,
  },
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
  qrTitle: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '900',
    color: colors.text,
  },
  qrFrame: {
    padding: space.sm + 4,
    borderRadius: radius.md,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: colors.border,
  },
  payPrompt: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '900',
    color: colors.textMuted,
    textAlign: 'center',
  },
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
  error: {
    fontFamily: fonts.body,
    fontSize: fontSize.base - 2,
    color: colors.danger,
    fontWeight: '700',
    flexShrink: 1,
  },
});
