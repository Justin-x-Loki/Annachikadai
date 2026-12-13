// One line under an out-of-stock item: "In stock at Sri Murugan Stores, T. Nagar · ₹167" for up
// to two other shops. One read per product, kept in memory; hidden on no data or a failed read.
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { indiaToday } from '@shared/lang/dates.ts';

import { pickNearby, rupees, type ShopOffer } from '@/customer/nearbyShops';
import { getProductOffers } from '@/lib/db';
import { useT } from '@/lib/i18n';
import { colors, fonts, fontSize, Icon, PressableScale, radius, space } from '@/ui';

const cache = new Map<string, Promise<ShopOffer[]>>();

function offersFor(productId: string): Promise<ShopOffer[]> {
  let p = cache.get(productId);
  if (!p) {
    p = getProductOffers(productId).catch((e: unknown) => {
      cache.delete(productId);
      throw e;
    });
    cache.set(productId, p);
  }
  return p;
}

export function NearbyLine({ productId, shopId }: { productId?: string | null; shopId: string }) {
  const t = useT();
  const [offers, setOffers] = useState<ShopOffer[]>([]);

  useEffect(() => {
    if (!productId) return;
    let cancelled = false;
    offersFor(productId)
      .then((all) => !cancelled && setOffers(pickNearby(all, shopId, indiaToday())))
      .catch(() => !cancelled && setOffers([]));
    return () => {
      cancelled = true;
    };
  }, [productId, shopId]);

  if (!productId || offers.length === 0) return null;
  return (
    <View style={styles.wrap} testID={`nearby-${productId}`}>
      {offers.map((o) => (
        <PressableScale
          key={o.shop_id}
          accessibilityRole="link"
          onPress={() =>
            router.push({ pathname: '/customer/shop/[shopId]', params: { shopId: o.shop_id } })
          }
          style={styles.row}
          testID={`nearby-shop-${o.shop_id}`}
        >
          <Icon name="store" size={16} color={colors.leaf} />
          <Text style={styles.text}>
            {o.area
              ? t('cust.inStockAt', {
                  shop: o.shop_name,
                  area: o.area,
                  price: rupees(o.price_paise),
                })
              : t('cust.inStockAtNoArea', { shop: o.shop_name, price: rupees(o.price_paise) })}
          </Text>
          <Icon name="chevronRight" size={16} color={colors.leaf} />
        </PressableScale>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: space.xs },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs + 2,
    paddingVertical: space.xs + 2,
    paddingHorizontal: space.sm,
    borderRadius: radius.md,
    backgroundColor: colors.leafSoft,
  },
  text: {
    fontFamily: fonts.body,
    fontSize: fontSize.small - 2,
    fontWeight: '800',
    color: colors.leaf,
    flexShrink: 1,
  },
});
