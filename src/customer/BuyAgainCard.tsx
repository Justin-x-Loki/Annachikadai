// "Buy again" card on the shop page: items from the customer's own past orders that this shop
// sells, with a rough "you may be running low" estimate. Hidden when there is no history or the
// read fails: it never blocks ordering.
import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import type { CatalogueItem, StockBand } from '@shared/contracts/types.ts';

import { BandLabel } from '@/customer/AnswerCard';
import {
  buildBuyAgain,
  buyAgainLine,
  type BuyAgainEntry,
  type PastPurchase,
} from '@/customer/buyAgain';
import { getMyPastPurchases } from '@/lib/db';
import { useT } from '@/lib/i18n';
import {
  BigButton,
  Card,
  colors,
  fonts,
  fontSize,
  MoneyText,
  ms,
  radius,
  SectionTitle,
  space,
} from '@/ui';

export interface BuyAgainCardProps<T extends CatalogueItem> {
  catalogue: readonly T[];
  today: string;
  bandOf: (c: T) => StockBand;
  lowLeft?: Readonly<Record<string, string>>;
  onAdd: (item: T) => void;
}

export function BuyAgainCard<T extends CatalogueItem>({
  catalogue,
  today,
  bandOf,
  lowLeft,
  onAdd,
}: BuyAgainCardProps<T>) {
  const t = useT();
  const [purchases, setPurchases] = useState<PastPurchase[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    getMyPastPurchases()
      .then((p) => !cancelled && setPurchases(p))
      .catch(() => !cancelled && setPurchases([]));
    return () => {
      cancelled = true;
    };
  }, []);

  const entries: BuyAgainEntry<T>[] = useMemo(
    () => (purchases ? buildBuyAgain(purchases, catalogue, today) : []),
    [purchases, catalogue, today],
  );
  if (entries.length === 0) return null;

  const dueInStock = entries.filter((e) => e.due && bandOf(e.item) !== 'out_of_stock');

  return (
    <Card testID="buy-again">
      <SectionTitle title={t('cust.buyAgain')} icon="clock" />
      <Text style={styles.sub}>{t('cust.buyAgainSub')}</Text>
      {entries.map((e) => {
        const band = bandOf(e.item);
        const out = band === 'out_of_stock';
        return (
          <View
            key={e.item.shop_product_id}
            style={[styles.row, e.due && styles.rowDue]}
            testID={`buy-again-${e.item.shop_product_id}`}
          >
            <View style={styles.info}>
              <Text style={styles.name} numberOfLines={2}>
                {e.item.name}
              </Text>
              <View style={styles.meta}>
                <MoneyText paise={e.item.price_paise} style={styles.price} />
                {band !== 'in_stock' ? (
                  <BandLabel band={band} left={lowLeft?.[e.item.shop_product_id]} />
                ) : null}
              </View>
              <Text style={[styles.need, e.due && styles.needDue]}>{buyAgainLine(e, t)}</Text>
            </View>
            <BigButton
              label={t('cust.add')}
              icon="plus"
              size="compact"
              variant="secondary"
              disabled={out}
              onPress={() => onAdd(e.item)}
              testID={`buy-again-add-${e.item.shop_product_id}`}
            />
          </View>
        );
      })}
      {dueInStock.length > 0 ? (
        <BigButton
          label={t('cust.addAllDue')}
          icon="plus"
          variant="success"
          onPress={() => dueInStock.forEach((e) => onAdd(e.item))}
          testID="buy-again-add-due"
        />
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  sub: {
    fontFamily: fonts.body,
    fontSize: fontSize.small - 2,
    fontWeight: '700',
    color: colors.textMuted,
    marginTop: -space.xs,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    padding: space.sm,
    borderRadius: radius.md,
    backgroundColor: colors.bg,
  },
  rowDue: { backgroundColor: colors.warnBg },
  info: { flex: 1, gap: 2 },
  name: {
    fontFamily: fonts.body,
    fontSize: fontSize.base - 2,
    fontWeight: '800',
    color: colors.text,
  },
  meta: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  price: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '900' },
  need: { fontFamily: fonts.body, fontSize: ms(14), fontWeight: '700', color: colors.textMuted },
  needDue: { color: colors.warn },
});
