// Festival basket card on the shop page: "Pongal in 32 days" and the usual festival buys this
// shop has. Hidden when no festival is within 45 days, the read fails, or the customer hides it.
import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import type { CatalogueItem, StockBand } from '@shared/contracts/types.ts';

import { BandLabel } from '@/customer/AnswerCard';
import { festivalName, matchBasket, pickFestival } from '@/customer/festivalBasket';
import { type FestivalRow, getNextFestival } from '@/lib/db';
import { useT } from '@/lib/i18n';
import {
  BigButton,
  Card,
  colors,
  fonts,
  fontSize,
  Icon,
  IconButton,
  MoneyText,
  radius,
  space,
} from '@/ui';

/** Festivals hidden in this session (name|date). Module memory: back on a reload. */
const hidden = new Set<string>();

export interface FestivalCardProps<T extends CatalogueItem & { sku?: string | null }> {
  catalogue: readonly T[];
  today: string;
  bandOf: (c: T) => StockBand;
  lowLeft?: Readonly<Record<string, string>>;
  onAdd: (item: T) => void;
}

export function FestivalCard<T extends CatalogueItem & { sku?: string | null }>({
  catalogue,
  today,
  bandOf,
  lowLeft,
  onAdd,
}: FestivalCardProps<T>) {
  const t = useT();
  const [row, setRow] = useState<FestivalRow | null>(null);
  const [, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    getNextFestival(today)
      .then((f) => !cancelled && setRow(f))
      .catch(() => !cancelled && setRow(null));
    return () => {
      cancelled = true;
    };
  }, [today]);

  const picked = useMemo(() => (row ? pickFestival([row], today) : null), [row, today]);
  const items = useMemo(
    () => (picked ? matchBasket(picked.festival.name, catalogue) : []),
    [picked, catalogue],
  );
  if (!picked) return null;
  const key = `${picked.festival.name}|${picked.festival.festival_date}`;
  if (hidden.has(key)) return null;

  const name = festivalName(picked.festival, t.lang);
  const head =
    picked.days === 0
      ? t('cust.festToday', { name })
      : picked.days === 1
        ? t('cust.festTomorrow', { name })
        : t('cust.festIn', { name, n: picked.days });
  const inStock = items.filter((c) => bandOf(c) !== 'out_of_stock');

  return (
    <Card style={styles.card} testID="festival-card">
      <View style={styles.head}>
        <View style={styles.badge}>
          <Icon name="calendar" size={22} color={colors.primary} />
        </View>
        <View style={styles.flex}>
          <Text style={styles.title} testID="festival-title">
            {head}
          </Text>
          {items.length > 0 ? <Text style={styles.sub}>{t('cust.festSub')}</Text> : null}
        </View>
        <IconButton
          icon="x"
          label={t('cust.hideFestival')}
          tone="plain"
          onPress={() => {
            hidden.add(key);
            setTick((n) => n + 1);
          }}
          testID="festival-hide"
        />
      </View>
      {items.map((c) => {
        const band = bandOf(c);
        return (
          <View key={c.shop_product_id} style={styles.row} testID={`festival-${c.shop_product_id}`}>
            <View style={styles.flex}>
              <Text style={styles.name} numberOfLines={2}>
                {c.name}
              </Text>
              <View style={styles.meta}>
                <MoneyText paise={c.price_paise} style={styles.price} />
                <BandLabel band={band} left={lowLeft?.[c.shop_product_id]} />
              </View>
            </View>
            <BigButton
              label={t('cust.add')}
              icon="plus"
              size="compact"
              variant="secondary"
              disabled={band === 'out_of_stock'}
              onPress={() => onAdd(c)}
              testID={`festival-add-${c.shop_product_id}`}
            />
          </View>
        );
      })}
      {inStock.length > 0 ? (
        <BigButton
          label={t('cust.addBasket', { name })}
          icon="plus"
          variant="success"
          onPress={() => inStock.forEach((c) => onAdd(c))}
          testID="festival-add-basket"
        />
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { borderColor: colors.primarySoft, borderWidth: 2 },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  badge: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  flex: { flex: 1, gap: 2 },
  title: { fontFamily: fonts.body, fontSize: fontSize.base, fontWeight: '900', color: colors.text },
  sub: {
    fontFamily: fonts.body,
    fontSize: fontSize.small - 2,
    fontWeight: '700',
    color: colors.textMuted,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    padding: space.sm,
    borderRadius: radius.md,
    backgroundColor: colors.bg,
  },
  name: {
    fontFamily: fonts.body,
    fontSize: fontSize.base - 2,
    fontWeight: '800',
    color: colors.text,
  },
  meta: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  price: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '900' },
});
