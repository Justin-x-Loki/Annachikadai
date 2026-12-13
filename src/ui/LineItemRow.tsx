import { StyleSheet, Text, View } from 'react-native';

import type { Unit } from '@shared/contracts/types.ts';
import { formatINR } from '@shared/money.ts';

import { unitLabel } from '@/lib/lineQty';

import { Icon } from './Icon';
import { FadeIn, PressableScale } from './motion';
import { colors, fonts, fontSize, radius, space, ms } from './theme';
import { useT } from '@/lib/i18n';

export interface LineItemRowProps {
  name: string;
  qty: number;
  unit: Unit;
  ratePaise: number;
  amountPaise: number;
  /** Low-confidence match: shown with a "?" badge, dashed border and "Check" label. */
  uncertain?: boolean;
  /** Owner counter only: small tag such as "0 left" / "4 left" when stock is at or below the reorder level. */
  stockTag?: string | null;
  /** `card` (phones, default): stacked block. `table`: one row of the desktop bill table. */
  layout?: 'card' | 'table';
  /** Stepper: shown when both are given. At the smallest quantity the minus button removes the line. */
  onIncrease?: () => void;
  onDecrease?: () => void;
  onRemove?: () => void;
  canDecrease?: boolean;
  testID?: string;
}

function trimQty(qty: number): string {
  return String(Math.round(qty * 1000) / 1000);
}

function Stepper({
  name,
  qty,
  unit,
  onIncrease,
  onDecrease,
  onRemove,
  canDecrease,
}: Pick<
  LineItemRowProps,
  'name' | 'qty' | 'onIncrease' | 'onDecrease' | 'onRemove' | 'canDecrease'
> & { unit: string }) {
  const removes = !canDecrease;
  const t = useT();
  return (
    <View style={styles.stepper}>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={removes ? t('line.remove', { name }) : t('line.decrease', { name })}
        onPress={removes ? onRemove : onDecrease}
        disabled={removes && !onRemove}
        to={0.9}
        style={styles.stepBtn}
      >
        <Icon
          name={removes ? 'trash' : 'minus'}
          size={22}
          color={removes ? colors.danger : colors.text}
          strokeWidth={2.5}
        />
      </PressableScale>
      <View style={styles.stepQty}>
        <Text style={styles.stepQtyText} numberOfLines={1}>
          {trimQty(qty)} {unit}
        </Text>
      </View>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={t('line.increase', { name })}
        onPress={onIncrease}
        to={0.9}
        style={styles.stepBtn}
      >
        <Icon name="plus" size={22} color={colors.text} strokeWidth={2.5} />
      </PressableScale>
    </View>
  );
}

function QtyBadge({ qty, unit, uncertain }: { qty: number; unit: string; uncertain: boolean }) {
  return (
    <View style={[styles.stepQty, uncertain && styles.qtyUncertain]}>
      <Text style={[styles.stepQtyText, uncertain && styles.textWarn]} numberOfLines={1}>
        {trimQty(qty)} {unit}
      </Text>
    </View>
  );
}

export function LineItemRow({
  name,
  qty,
  unit,
  ratePaise,
  amountPaise,
  uncertain = false,
  stockTag,
  layout = 'card',
  onIncrease,
  onDecrease,
  onRemove,
  canDecrease = true,
  testID,
}: LineItemRowProps) {
  const shownUnit = unitLabel(unit, name);
  const t = useT();
  const stepper = onIncrease && onDecrease;
  const qtyControl = stepper ? (
    <Stepper
      name={name}
      qty={qty}
      unit={shownUnit}
      onIncrease={onIncrease}
      onDecrease={onDecrease}
      onRemove={onRemove}
      canDecrease={canDecrease}
    />
  ) : (
    <QtyBadge qty={qty} unit={shownUnit} uncertain={uncertain} />
  );
  const nameBlock = (
    <View style={styles.nameRow}>
      {uncertain ? (
        <View style={styles.q}>
          <Text style={styles.qText}>?</Text>
        </View>
      ) : null}
      <Text style={styles.name}>{name}</Text>
    </View>
  );
  const tags =
    uncertain || stockTag ? (
      <View style={styles.subRow}>
        {uncertain ? <Text style={[styles.sub, styles.textWarn]}>{t('line.check')}</Text> : null}
        {stockTag ? (
          <View style={styles.stockTag}>
            <Text style={styles.stockTagText}>{stockTag}</Text>
          </View>
        ) : null}
      </View>
    ) : null;
  const a11y = `${name}, ${trimQty(qty)} ${shownUnit}${uncertain ? `, ${t('line.pleaseCheck')}` : ''}`;

  if (layout === 'table') {
    return (
      <FadeIn from={8}>
        <View
          testID={testID}
          accessibilityLabel={a11y}
          style={[styles.tableRow, uncertain && styles.uncertain]}
        >
          <View style={styles.colItem}>
            {nameBlock}
            {tags}
          </View>
          <Text style={[styles.rate, styles.colRate]}>
            {formatINR(ratePaise)} / {shownUnit}
          </Text>
          <View style={styles.colQty}>{qtyControl}</View>
          <Text style={[styles.amount, styles.colAmount]}>{formatINR(amountPaise)}</Text>
        </View>
      </FadeIn>
    );
  }

  if (!stepper) {
    return (
      <FadeIn from={8}>
        <View
          testID={testID}
          accessibilityLabel={a11y}
          style={[styles.card, styles.cardTop, styles.cardInline, uncertain && styles.uncertain]}
        >
          {qtyControl}
          <View style={styles.flex}>
            {nameBlock}
            <Text style={styles.rate}>
              {formatINR(ratePaise)} / {shownUnit}
            </Text>
            {tags}
          </View>
          <Text style={styles.amount}>{formatINR(amountPaise)}</Text>
        </View>
      </FadeIn>
    );
  }

  return (
    <FadeIn from={8}>
      <View
        testID={testID}
        accessibilityLabel={a11y}
        style={[styles.card, uncertain && styles.uncertain]}
      >
        <View style={styles.cardTop}>
          <View style={styles.flex}>
            {nameBlock}
            <Text style={styles.rate}>
              {formatINR(ratePaise)} / {shownUnit}
            </Text>
            {tags}
          </View>
          <Text style={styles.amount}>{formatINR(amountPaise)}</Text>
        </View>
        <View style={styles.cardBottom}>
          <Text style={styles.qtyLabel}>{t('line.quantity')}</Text>
          {qtyControl}
        </View>
      </View>
    </FadeIn>
  );
}

/** Column widths shared with the table header in app/owner/counter.tsx. */
export const LINE_TABLE_COLUMNS = { item: 5, rate: 2, qty: 3, amount: 2 } as const;

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  card: {
    padding: space.sm + 4,
    gap: space.sm,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
  },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  cardInline: { alignItems: 'center', gap: space.md },
  cardBottom: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
    paddingTop: space.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  tableRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  colItem: { flex: LINE_TABLE_COLUMNS.item, minWidth: 0, gap: 2 },
  colRate: { flex: LINE_TABLE_COLUMNS.rate, textAlign: 'right' },
  colQty: { flex: LINE_TABLE_COLUMNS.qty, alignItems: 'center' },
  colAmount: { flex: LINE_TABLE_COLUMNS.amount, textAlign: 'right' },
  uncertain: {
    backgroundColor: colors.warnBg,
    borderWidth: 2,
    borderColor: colors.warn,
    borderStyle: 'dashed',
    borderRadius: radius.md,
  },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  name: {
    fontFamily: fonts.body,
    fontSize: fontSize.small + 2,
    fontWeight: '600',
    color: colors.text,
    flexShrink: 1,
  },
  rate: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '500',
    color: colors.textMuted,
    fontVariant: ['tabular-nums'],
  },
  subRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    flexWrap: 'wrap',
    marginTop: 2,
  },
  sub: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.textMuted,
  },
  textWarn: { color: colors.warn },
  stockTag: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: radius.pill,
    backgroundColor: colors.dangerSoft,
  },
  stockTagText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.danger,
  },
  amount: {
    fontFamily: fonts.body,
    fontSize: fontSize.small + 4,
    fontWeight: '700',
    color: colors.text,
    fontVariant: ['tabular-nums'],
  },
  qtyLabel: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.textMuted,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    padding: space.xs,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  // 56 px touch targets (phone fix, round 4).
  stepBtn: {
    width: ms(56),
    height: ms(56),
    borderRadius: radius.sm - 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepQty: {
    minWidth: ms(64),
    paddingHorizontal: space.sm,
    paddingVertical: 6,
    borderRadius: radius.sm - 4,
    backgroundColor: colors.surfaceVariant,
    alignItems: 'center',
  },
  qtyUncertain: { backgroundColor: '#FFDBC8' },
  stepQtyText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.primaryDark,
    fontVariant: ['tabular-nums'],
  },
  q: {
    width: ms(28),
    height: ms(28),
    borderRadius: ms(14),
    backgroundColor: colors.warn,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qText: { fontFamily: fonts.body, color: '#FFFFFF', fontSize: fontSize.small, fontWeight: '700' },
});
