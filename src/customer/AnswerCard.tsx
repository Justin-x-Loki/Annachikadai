// Stock answer for one product: name, price, availability band (an exact count only when running
// low: "Only 3 pkt left"),
// substitutes with +/- price difference, and Add buttons.
import { StyleSheet, Text, View } from 'react-native';

import type { StockBand, Uuid } from '@shared/contracts/types.ts';
import type { StockAnswer } from '@shared/contracts/voice.ts';

import {
  BigButton,
  Card,
  colors,
  FadeIn,
  fontSize,
  Icon,
  MoneyText,
  radius,
  space,
  type IconName,
  fonts,
  ms,
} from '@/ui';
import { NearbyLine } from '@/customer/NearbyLine';
import { type MsgKey, t as tr, useT } from '@/lib/i18n';

const BAND_KEY: Record<StockBand, MsgKey> = {
  in_stock: 'cust.inStock',
  few_left: 'cust.fewLeft',
  out_of_stock: 'cust.outOfStock',
};
/** Band text in English (kept for callers and tests); the screen shows the translated one. */
export const BAND_TEXT: Record<StockBand, string> = {
  in_stock: 'In stock',
  few_left: 'Few left',
  out_of_stock: 'Out of stock',
};

const BAND_ICON: Record<StockBand, IconName> = {
  in_stock: 'check',
  few_left: 'alert',
  out_of_stock: 'x',
};
const BAND_STYLE: Record<StockBand, { fg: string; bg: string }> = {
  in_stock: { fg: colors.ok, bg: colors.leafSoft },
  few_left: { fg: colors.warn, bg: colors.warnBg },
  out_of_stock: { fg: colors.danger, bg: colors.dangerSoft },
};

/** Stock band as an icon + text pill (never colour alone). `left` ("3 pkt") turns a Few left
 *  band into "Only 3 pkt left"; it is ignored for the other bands. */
export function BandLabel({ band, left }: { band: StockBand; left?: string }) {
  const st = BAND_STYLE[band];
  const t = useT();
  const text = band === 'few_left' && left ? t('cust.onlyLeft', { n: left }) : t(BAND_KEY[band]);
  return (
    <View style={[styles.band, { backgroundColor: st.bg }]}>
      <Icon name={BAND_ICON[band]} size={16} color={st.fg} strokeWidth={3} />
      <Text style={[styles.bandText, { color: st.fg }]}>{text}</Text>
    </View>
  );
}

/** "+₹5" / "-₹3" / "Same price". */
export function priceDiffText(diffPaise: number): string {
  if (diffPaise === 0) return tr('cust.samePrice');
  const rupees = Math.abs(diffPaise) / 100;
  const s = Number.isInteger(rupees) ? String(rupees) : rupees.toFixed(2);
  return `${diffPaise > 0 ? '+' : '-'}₹${s}`;
}

export interface AnswerCardProps {
  answer: StockAnswer;
  /** Live band overrides (shop_product_id to band); falls back to the answer's own band. */
  liveBands?: Readonly<Record<Uuid, StockBand>>;
  /** "3 pkt" per item that is running low (shop_product_id to text), for "Only 3 pkt left". */
  lowLeft?: Readonly<Record<Uuid, string>>;
  onAdd: (shopProductId: Uuid) => void;
  /** With both set, an out-of-stock answer shows other shops that have this product. */
  productId?: Uuid | null;
  shopId?: Uuid | null;
}

export function AnswerCard({
  answer,
  liveBands,
  lowLeft,
  onAdd,
  productId,
  shopId,
}: AnswerCardProps) {
  const t = useT();
  const band = liveBands?.[answer.shop_product_id] ?? answer.stock_band;
  return (
    <FadeIn>
      <Card style={styles.card} testID={`answer-${answer.shop_product_id}`}>
        <View style={styles.top}>
          <View style={styles.spark}>
            <Icon name="sparkle" size={22} color={colors.primary} />
          </View>
          <Text style={styles.name}>{answer.name}</Text>
        </View>
        <View style={styles.row}>
          <MoneyText paise={answer.price_paise} style={styles.price} />
          <BandLabel band={band} left={lowLeft?.[answer.shop_product_id]} />
        </View>
        <BigButton
          label={t('cust.addToCart')}
          icon="plus"
          disabled={band === 'out_of_stock'}
          onPress={() => onAdd(answer.shop_product_id)}
          testID={`answer-add-${answer.shop_product_id}`}
        />
        {answer.substitutes.length > 0 ? (
          <View style={styles.subs}>
            <Text style={styles.subTitle}>{t('cust.alsoTake')}</Text>
            {answer.substitutes.map((s) => {
              const sb = liveBands?.[s.shop_product_id] ?? s.stock_band;
              const cheaper = s.price_diff_paise < 0;
              return (
                <View key={s.shop_product_id} style={styles.subRow}>
                  <View style={styles.subInfo}>
                    <Text style={styles.subName}>{s.name}</Text>
                    <View style={styles.subMetaRow}>
                      <Text style={styles.subPrice}>₹{s.price_paise / 100}</Text>
                      <Text style={[styles.diff, cheaper ? styles.diffCheaper : null]}>
                        {priceDiffText(s.price_diff_paise)}
                      </Text>
                      <BandLabel band={sb} left={lowLeft?.[s.shop_product_id]} />
                    </View>
                  </View>
                  <BigButton
                    label={t('cust.add')}
                    icon="plus"
                    size="compact"
                    variant="secondary"
                    disabled={sb === 'out_of_stock'}
                    onPress={() => onAdd(s.shop_product_id)}
                  />
                </View>
              );
            })}
          </View>
        ) : null}
        {band === 'out_of_stock' && productId && shopId ? (
          <NearbyLine productId={productId} shopId={shopId} />
        ) : null}
      </Card>
    </FadeIn>
  );
}

const styles = StyleSheet.create({
  card: { borderColor: colors.primarySoft, borderWidth: 2 },
  top: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  spark: {
    width: ms(40),
    height: ms(40),
    borderRadius: ms(20),
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  name: {
    fontFamily: fonts.body,
    fontSize: fontSize.large,
    fontWeight: '900',
    color: colors.text,
    flex: 1,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: space.md,
  },
  price: {
    fontFamily: fonts.body,
    fontSize: fontSize.large,
    fontWeight: '900',
    color: colors.primaryDark,
  },
  band: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: ms(10),
    paddingVertical: 4,
    borderRadius: radius.pill,
    alignSelf: 'flex-start',
  },
  bandText: { fontFamily: fonts.body, fontSize: ms(15), fontWeight: '800' },
  subs: {
    gap: space.sm,
    marginTop: space.sm,
    paddingTop: space.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    borderStyle: 'dashed',
  },
  subTitle: {
    fontFamily: fonts.body,
    fontSize: fontSize.small - 2,
    fontWeight: '800',
    color: colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 1,
  },
  subRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    padding: space.sm,
    borderRadius: radius.md,
    backgroundColor: colors.bg,
  },
  subInfo: { flex: 1, gap: 4 },
  subName: {
    fontFamily: fonts.body,
    fontSize: fontSize.base - 2,
    fontWeight: '800',
    color: colors.text,
  },
  subMetaRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  subPrice: {
    fontFamily: fonts.body,
    fontSize: fontSize.small - 2,
    fontWeight: '800',
    color: colors.text,
  },
  diff: { fontFamily: fonts.body, fontSize: ms(15), fontWeight: '800', color: colors.textMuted },
  diffCheaper: { color: colors.ok },
});
