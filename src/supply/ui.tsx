// Distributor mode (0023): pieces shared by the owner's Supply screen and the distributor screens.
import type { ReactNode } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import type { SupplyOrder } from '@shared/contracts/types.ts';
import { formatINR } from '@shared/money.ts';

import { useT, useUiLanguage } from '@/lib/i18n';
import { unitLabel } from '@/lib/lineQty';
import { isLate } from '@/lib/supply';
import { colors, fonts, fontSize, Icon, Pill, PressableScale, radius, shadow, space, ms } from '@/ui';

import { etaWhen, kindLabel, payModeLabel, statusLabel, STATUS_STYLE } from './labels';

const LOCALE = { en: 'en-IN', hi: 'hi-IN', ta: 'ta-IN' } as const;

export function useLocale(): string {
  return LOCALE[useUiLanguage()] ?? 'en-IN';
}

/** Centered modal card with a title and a close button. */
export function SheetModal({
  title,
  onClose,
  busy,
  children,
  testID,
}: {
  title: string;
  onClose(): void;
  busy?: boolean;
  children: ReactNode;
  testID?: string;
}) {
  const t = useT();
  return (
    <Modal visible transparent animationType="fade" onRequestClose={busy ? undefined : onClose}>
      <Pressable style={styles.backdrop} onPress={busy ? undefined : onClose}>
        <Pressable style={[styles.sheet, shadow.lg]} onPress={() => {}} testID={testID}>
          <View style={styles.head}>
            <Text style={styles.title}>{title}</Text>
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={t('common.cancel')}
              onPress={onClose}
              disabled={busy}
              style={styles.iconBtn}
            >
              <Icon name="x" size={24} color={colors.textMuted} strokeWidth={2.75} />
            </PressableScale>
          </View>
          {children}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function fmtQty(q: number): string {
  return String(Math.round(q * 1000) / 1000);
}

/** One supply order: ID, who, status, ETA, lines, total, and the caller's actions. */
export function SupplyOrderCard({
  order,
  who,
  actions,
  testID,
}: {
  order: SupplyOrder;
  /** Shop name (distributor side) or distributor name (owner side). */
  who?: string;
  actions?: ReactNode;
  testID?: string;
}) {
  const t = useT();
  const locale = useLocale();
  const st = STATUS_STYLE[order.status];
  const late = isLate(order);
  const isReturn = order.kind === 'return';
  return (
    <View style={[styles.card, shadow.sm]} testID={testID ?? `supply-${order.order_ref}`}>
      <View style={styles.row}>
        <View style={styles.flex}>
          <Text style={styles.ref}>{order.order_ref}</Text>
          <Text style={styles.muted} numberOfLines={2}>
            {[who, kindLabel(order), new Date(order.created_at).toLocaleString(locale, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })]
              .filter(Boolean)
              .join(' · ')}
          </Text>
        </View>
        <Pill label={statusLabel(order.status)} color={st.fg} bg={st.bg} />
      </View>
      {order.eta && (order.status === 'accepted' || order.status === 'dispatched') ? (
        <View style={[styles.eta, late && styles.etaLate]}>
          <Icon name="truck" size={18} color={late ? colors.danger : colors.primaryDark} strokeWidth={2.5} />
          <Text style={[styles.etaText, late && styles.etaTextLate]}>
            {t('supply.eta', { when: etaWhen(order.eta, locale) })}
            {late ? ` · ${t('supply.late')}` : ''}
          </Text>
        </View>
      ) : null}
      {order.status === 'placed' ? <Text style={styles.muted}>{t('supply.waiting')}</Text> : null}
      {order.status === 'rejected' && order.reject_reason ? (
        <Text style={styles.danger}>{t('supply.rejectedBecause', { reason: order.reject_reason })}</Text>
      ) : null}
      <View style={styles.items}>
        {order.items.map((it, i) => (
          <View key={it.id} style={[styles.itemRow, i > 0 && styles.itemRule]}>
            <View style={styles.flex}>
              <Text style={styles.itemName}>{it.name}</Text>
              <Text style={styles.muted}>
                {fmtQty(it.qty)} {unitLabel(it.unit, it.name)} × {formatINR(it.unit_cost_paise)}
                {it.reason ? ` · ${it.reason === 'expired' ? t('supply.reasonExpired') : t('supply.reasonDamaged')}` : ''}
              </Text>
            </View>
            <Text style={styles.itemAmount}>{formatINR(it.amount_paise)}</Text>
          </View>
        ))}
      </View>
      <View style={styles.row}>
        <Text style={styles.footLabel}>{isReturn ? t('supply.returnValue') : t('bills.total')}</Text>
        <Text style={styles.footAmount}>{formatINR(order.total_paise)}</Text>
      </View>
      {order.kind === 'restock' && order.status !== 'cancelled' && order.status !== 'rejected' ? (
        <Text style={[styles.muted, order.pay_status === 'paid' ? styles.paid : null]}>
          {order.pay_status === 'paid'
            ? `${t('supply.paid', { mode: payModeLabel(order.payment_mode) })}${order.credit_used_paise > 0 ? ` · ${t('supply.payCreditUsed', { amount: formatINR(order.credit_used_paise) })}` : ''}`
            : t('supply.unpaid')}
        </Text>
      ) : null}
      {actions ? <View style={styles.actions}>{actions}</View> : null}
    </View>
  );
}

/** Small pill-shaped action button. */
export function ActionButton({
  label,
  icon,
  onPress,
  tone = 'primary',
  disabled,
  testID,
}: {
  label: string;
  icon?: Parameters<typeof Icon>[0]['name'];
  onPress(): void;
  tone?: 'primary' | 'danger' | 'solid';
  disabled?: boolean;
  testID?: string;
}) {
  const fg = tone === 'danger' ? colors.danger : tone === 'solid' ? colors.onPrimary : colors.primaryDark;
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.actionBtn, tone === 'danger' && styles.actionDanger, tone === 'solid' && styles.actionSolid, disabled && styles.off]}
      testID={testID}
    >
      {icon ? <Icon name={icon} size={20} color={fg} strokeWidth={2.5} /> : null}
      <Text style={[styles.actionText, { color: fg }]}>{label}</Text>
    </PressableScale>
  );
}

/** A row of selectable chips (one selected). */
export function Segmented<K extends string>({
  options,
  value,
  onChange,
  testID,
}: {
  options: readonly { key: NoInfer<K>; label: string }[];
  value: K;
  onChange(k: K): void;
  testID?: string;
}) {
  return (
    <View style={styles.seg} testID={testID}>
      {options.map((o) => {
        const on = o.key === value;
        return (
          <PressableScale
            key={o.key}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            onPress={() => onChange(o.key)}
            style={[styles.chip, on && styles.chipOn]}
            testID={testID ? `${testID}-${o.key}` : undefined}
          >
            <Text style={[styles.chipText, on && styles.chipTextOn]}>{o.label}</Text>
          </PressableScale>
        );
      })}
    </View>
  );
}

export const supplyStyles = StyleSheet.create({
  card: {
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.md,
    gap: space.sm,
  },
  muted: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '500', color: colors.textMuted },
  label: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '700', color: colors.textMuted },
  heading: { fontFamily: fonts.body, fontSize: fontSize.base, fontWeight: '900', color: colors.text },
  error: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '600', color: colors.danger },
});

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(8, 58, 68, 0.35)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.md,
  },
  sheet: {
    width: '100%',
    maxWidth: 560,
    maxHeight: '92%',
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    padding: space.md,
    gap: space.sm,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  title: { flex: 1, fontFamily: fonts.body, fontSize: fontSize.large - 2, fontWeight: '900', color: colors.text },
  iconBtn: { width: ms(48), height: ms(48), alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill },
  card: supplyStyles.card,
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, justifyContent: 'space-between' },
  flex: { flex: 1, minWidth: 0 },
  ref: { fontFamily: fonts.body, fontSize: fontSize.base, fontWeight: '900', color: colors.text, fontVariant: ['tabular-nums'] },
  muted: supplyStyles.muted,
  danger: supplyStyles.error,
  paid: { color: colors.ok, fontWeight: '800' },
  eta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    alignSelf: 'flex-start',
    paddingHorizontal: space.sm,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.primarySoft,
  },
  etaLate: { backgroundColor: colors.dangerSoft },
  etaText: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '800', color: colors.primaryDark },
  etaTextLate: { color: colors.danger },
  items: { borderTopWidth: 1, borderTopColor: colors.border, borderBottomWidth: 1, borderBottomColor: colors.border },
  itemRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.sm },
  itemRule: { borderTopWidth: 1, borderTopColor: colors.surfaceMuted },
  itemName: { fontFamily: fonts.body, fontSize: fontSize.small + 1, fontWeight: '700', color: colors.text },
  itemAmount: { fontFamily: fonts.body, fontSize: fontSize.small + 1, fontWeight: '700', color: colors.text, fontVariant: ['tabular-nums'] },
  footLabel: { fontFamily: fonts.body, fontSize: fontSize.small + 2, fontWeight: '800', color: colors.text },
  footAmount: { fontFamily: fonts.display, fontSize: fontSize.large, color: colors.primaryDark, fontVariant: ['tabular-nums'] },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: space.sm },
  actionBtn: {
    minHeight: ms(48),
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.primary,
    backgroundColor: colors.surface,
  },
  actionDanger: { borderColor: colors.danger },
  actionSolid: { backgroundColor: colors.primary, borderColor: colors.primary },
  actionText: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '800' },
  off: { opacity: 0.4 },
  seg: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: {
    minHeight: ms(48),
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    borderWidth: 2,
    borderColor: colors.primary,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipOn: { backgroundColor: colors.primary },
  chipText: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '800', color: colors.primaryDark },
  chipTextOn: { color: colors.onPrimary },
});
