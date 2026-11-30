// Stock answer for one product: name, price, availability band (never an exact count, PRD CM-3),
// substitutes with +/- price difference, and Add buttons.
import { StyleSheet, Text, View } from 'react-native';

import type { StockBand, Uuid } from '@shared/contracts/types.ts';
import type { StockAnswer } from '@shared/contracts/voice.ts';

import { BigButton, colors, fontSize, MoneyText, radius, space } from '@/ui';

export const BAND_TEXT: Record<StockBand, string> = {
  in_stock: 'In stock',
  few_left: 'Few left',
  out_of_stock: 'Out of stock',
};

const BAND_ICON: Record<StockBand, string> = { in_stock: '✓', few_left: '!', out_of_stock: '✕' };
const BAND_COLOR: Record<StockBand, string> = {
  in_stock: colors.ok,
  few_left: colors.warn,
  out_of_stock: colors.danger,
};

export function BandLabel({ band }: { band: StockBand }) {
  return (
    <Text style={[styles.band, { color: BAND_COLOR[band] }]}>
      {BAND_ICON[band]} {BAND_TEXT[band]}
    </Text>
  );
}

/** "+₹5" / "-₹3" / "Same price". */
export function priceDiffText(diffPaise: number): string {
  if (diffPaise === 0) return 'Same price';
  const rupees = Math.abs(diffPaise) / 100;
  const s = Number.isInteger(rupees) ? String(rupees) : rupees.toFixed(2);
  return `${diffPaise > 0 ? '+' : '-'}₹${s}`;
}

export interface AnswerCardProps {
  answer: StockAnswer;
  /** Live band overrides (shop_product_id to band); falls back to the answer's own band. */
  liveBands?: Readonly<Record<Uuid, StockBand>>;
  onAdd: (shopProductId: Uuid) => void;
}

export function AnswerCard({ answer, liveBands, onAdd }: AnswerCardProps) {
  const band = liveBands?.[answer.shop_product_id] ?? answer.stock_band;
  return (
    <View style={styles.card} testID={`answer-${answer.shop_product_id}`}>
      <Text style={styles.name}>{answer.name}</Text>
      <View style={styles.row}>
        <MoneyText paise={answer.price_paise} />
        <BandLabel band={band} />
      </View>
      <BigButton
        label="Add"
        disabled={band === 'out_of_stock'}
        onPress={() => onAdd(answer.shop_product_id)}
        testID={`answer-add-${answer.shop_product_id}`}
      />
      {answer.substitutes.length > 0 ? (
        <View style={styles.subs}>
          <Text style={styles.subTitle}>You could also take</Text>
          {answer.substitutes.map((s) => {
            const sb = liveBands?.[s.shop_product_id] ?? s.stock_band;
            return (
              <View key={s.shop_product_id} style={styles.subRow}>
                <View style={styles.subInfo}>
                  <Text style={styles.subName}>{s.name}</Text>
                  <Text style={styles.subMeta}>
                    <Text>₹{s.price_paise / 100}</Text> · {priceDiffText(s.price_diff_paise)} · {BAND_TEXT[sb]}
                  </Text>
                </View>
                <BigButton
                  label="Add"
                  variant="secondary"
                  disabled={sb === 'out_of_stock'}
                  onPress={() => onAdd(s.shop_product_id)}
                  style={styles.subBtn}
                />
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 3,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: space.md,
    gap: space.sm,
    backgroundColor: colors.surface,
  },
  name: { fontSize: fontSize.large, fontWeight: '800', color: colors.text },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.md },
  band: { fontSize: fontSize.base, fontWeight: '800' },
  subs: { gap: space.sm, marginTop: space.sm },
  subTitle: { fontSize: fontSize.small, fontWeight: '700', color: colors.textMuted },
  subRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  subInfo: { flex: 1 },
  subName: { fontSize: fontSize.base, fontWeight: '700', color: colors.text },
  subMeta: { fontSize: fontSize.small, color: colors.textMuted },
  subBtn: { minHeight: 48, paddingVertical: space.xs },
});
