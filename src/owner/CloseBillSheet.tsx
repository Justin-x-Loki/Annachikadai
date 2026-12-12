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
import { router } from 'expo-router';

import { t as tr, useT } from '@/lib/i18n';
import { unitLabel } from '@/lib/lineQty';
import {
  BigButton,
  Icon,
  PressableScale,
  LineItemRow,
  MoneyText,
  colors,
  fontSize,
  radius,
  shadow,
  showToast,
  space,
  fonts,
  ms,
} from '@/ui';

import { closedAtNewTotal, useCloseFlow } from './closeFlow';
import { localizeError } from './errors';
import { isDemoUpi } from './settings';
import { paidText, payModeLabel } from './voiceActions';

export interface CloseBillSheetProps {
  /** Overlay inside the parent view instead of a Modal (the owner dock stays usable). */
  inline?: boolean;
}

type Closed = RpcReturns<'close_bill'>;

const errMsg = (e: unknown) =>
  e instanceof Error && e.message ? e.message : tr('common.error');

function receiptText(shopName: string, r: Closed): string {
  const rows = r.lines.map(
    (l) =>
      `${l.name}  ${l.qty} ${unitLabel(l.unit, l.name)} x ${formatINR(l.rate_paise)} = ${formatINR(l.amount_paise)}`,
  );
  const when = new Date(r.created_at).toLocaleString();
  return [
    shopName,
    `${tr('common.billNo', { n: r.bill_no })}  ${when}`,
    '',
    ...rows,
    '',
    `${tr('common.total')} ${formatINR(r.total_paise)}`,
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
  const newTotal = useCloseFlow(closedAtNewTotal);
  const error = useCloseFlow((s) => s.error);
  const paying = useCloseFlow((s) => s.paying);
  const paidMode = useCloseFlow((s) => s.paidMode);
  const endsAt = useCloseFlow((s) => s.endsAt);
  const secondsLeft = useCountdown(phase === 'countdown' ? endsAt : null);
  const flow = useCloseFlow.getState;
  const t = useT();
  const demoUpi = isDemoUpi(shop.upi_vpa);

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
        showToast(paidText(billNo, mode));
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
        await nav.share({ title: `${shop.name} · ${t('common.billNo', { n: result.bill_no })}`, text });
        return;
      }
      if (nav?.clipboard?.writeText) {
        await nav.clipboard.writeText(text);
        showToast(t('close.copied'));
        return;
      }
      showToast(t('close.noShare'), 'error');
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') return; // user cancelled the share sheet
      try {
        await navigator.clipboard.writeText(text);
        showToast(t('close.copied'));
      } catch {
        showToast(t('close.shareFailed'), 'error');
      }
    }
  }, [result, shop.name, t]);

  const upiUri = useMemo(() => {
    if (!showQr || total <= 0) return null;
    try {
      return buildUpiUri({
        vpa: shop.upi_vpa,
        name: shop.name,
        amountPaise: total,
        note: tr('common.billNo', { n: billNo }, 'en'),
      });
    } catch {
      return null;
    }
  }, [showQr, total, shop.upi_vpa, shop.name, billNo]);

  const payButtons = (
    <>
      <Text style={styles.payPrompt}>{t('close.howPaid')}</Text>
      <View style={styles.payRow}>
        <BigButton
          label={t('pay.upi')}
          icon="qr"
          testID="pay-upi"
          onPress={() => void doPay('upi')}
          disabled={!!paying}
          style={styles.flex}
        />
        <BigButton
          label={t('pay.cash')}
          icon="cash"
          variant="success"
          testID="pay-cash"
          onPress={() => void doPay('cash')}
          disabled={!!paying}
          style={styles.flex}
        />
        <BigButton
          label={t('pay.credit')}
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
                <Text style={styles.title}>{t('common.billNo', { n: bill.bill_no })}</Text>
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
                <Text style={styles.totalLabel}>{t('common.total')}</Text>
                <MoneyText paise={previewTotal} total />
              </View>
              {error ? (
                <View style={styles.errorBox}>
                  <Icon name="alert" size={20} color={colors.danger} />
                  <Text accessibilityRole="alert" style={styles.error}>
                    {localizeError(error)}
                  </Text>
                </View>
              ) : null}
              <BigButton
                label={error ? t('close.retry') : t('close.close')}
                icon="checkCircle"
                variant="success"
                testID="close-bill"
                onPress={() => void flow().confirm()}
              />
              <BigButton
                label={t('common.back')}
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
                      {paidMode === 'credit'
                        ? t('pay.creditUnpaid')
                        : t('close.paid', { mode: paidMode ? payModeLabel(paidMode) : '' })}
                    </Text>
                  </View>
                ) : phase === 'countdown' ? (
                  <View style={styles.countRow}>
                    <Text style={styles.countText} testID="close-countdown">
                      {t('close.closingIn', { n: bill.bill_no, s: secondsLeft ?? 0 })}
                    </Text>
                    <BigButton
                      label={t('common.undo')}
                      icon="undo"
                      testID="close-undo"
                      variant="secondary"
                      size="compact"
                      onPress={() => flow().undo()}
                    />
                  </View>
                ) : phase === 'closing' ? (
                  <Text style={styles.countText}>{t('close.closing', { n: bill.bill_no })}</Text>
                ) : (
                  <View style={styles.successRow}>
                    <View style={styles.successIcon}>
                      <Icon name="check" size={28} color="#FFFFFF" strokeWidth={3.5} />
                    </View>
                    <Text style={styles.successText}>{t('close.closed', { n: billNo })}</Text>
                  </View>
                )}
              </View>
              <View style={styles.bigTotal}>
                <Text style={styles.bigTotalLabel}>{t('common.billNo', { n: billNo })}</Text>
                <MoneyText paise={total} total />
              </View>
              {newTotal ? (
                <Text accessibilityRole="alert" style={styles.newTotal} testID="close-new-total">
                  {t('close.newTotal', { n: billNo, total: formatINR(total) })}
                </Text>
              ) : null}
              {upiUri && phase !== 'paid' ? (
                <View
                  style={[styles.qr, shadow.md]}
                  accessibilityLabel={t('close.qrA11y', { amount: formatINR(total) })}
                >
                  {demoUpi ? (
                    <View style={styles.demoWarn} testID="demo-upi-warning" accessibilityRole="alert">
                      <Icon name="alert" size={20} color={colors.warn} strokeWidth={2.5} />
                      <Text style={styles.demoWarnText}>{t('close.demoUpi')}</Text>
                      <PressableScale
                        accessibilityRole="link"
                        onPress={() => {
                          flow().dismiss();
                          router.navigate('/owner/settings');
                        }}
                        style={styles.demoLink}
                        testID="demo-upi-settings"
                      >
                        <Text style={styles.demoLinkText}>{t('close.openSettings')}</Text>
                      </PressableScale>
                    </View>
                  ) : null}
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
                    {t('common.billNo', { n: result.bill_no })} · {new Date(result.created_at).toLocaleString()}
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
                  label={t('close.share')}
                  icon="share"
                  testID="share-receipt"
                  onPress={share}
                  variant="secondary"
                />
              ) : null}
              {phase === 'closed' || phase === 'paid' ? (
                <BigButton
                  label={t('common.done')}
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
  demoWarn: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: space.sm,
    alignSelf: 'stretch',
    padding: space.sm + 4,
    borderRadius: radius.md,
    backgroundColor: colors.warnBg,
    borderWidth: 1,
    borderColor: '#FFDBC8',
  },
  demoWarnText: {
    fontFamily: fonts.body,
    flex: 1,
    minWidth: ms(180),
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.warn,
  },
  demoLink: { minHeight: ms(48), justifyContent: 'center', paddingHorizontal: space.sm },
  demoLinkText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '800',
    color: colors.primaryDark,
    textDecorationLine: 'underline',
  },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(24,28,29,0.55)',
    justifyContent: 'flex-end',
    alignItems: 'center',
  },
  newTotal: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '800',
    color: colors.warn,
    textAlign: 'center',
  },
  sheetInline: { maxHeight: '86%' },
  inlineHost: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 20 },
  headRow: { minHeight: ms(56), justifyContent: 'center' },
  countRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  countText: {
    fontFamily: fonts.body,
    flex: 1,
    minWidth: ms(180),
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
    width: ms(56),
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.border,
    marginTop: space.sm,
  },
  content: { padding: space.lg, gap: space.md },
  reviewHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm + 4 },
  reviewIcon: {
    width: ms(52),
    height: ms(52),
    borderRadius: ms(26),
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
    width: ms(48),
    height: ms(48),
    borderRadius: ms(24),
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
  flex: { flex: 1, minWidth: ms(140) },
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
