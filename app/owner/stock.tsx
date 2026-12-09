// Owner Stock tab (round 3, F5): every item with its count, low stock first, search, and
// tap-a-row to add or remove stock through the adjust_stock RPC. Big text, few controls.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, TextInput, View } from 'react-native';

import type { CatalogueItem } from '@shared/contracts/types.ts';

import { getCatalogue } from '@/lib/db';
import { useShopStock } from '@/lib/realtime';
import {
  formatStock,
  receiveStock,
  removeStock,
  searchStock,
  sortStock,
  stockLevel,
  stockUnit,
  summariseStock,
  withLevels,
} from '@/owner/stock';
import { cleanName } from '@/owner/transcript';
import { useSession } from '@/session';
import {
  BigButton,
  Card,
  colors,
  EmptyState,
  fontSize,
  Icon,
  Pill,
  PressableScale,
  radius,
  shadow,
  showToast,
  space,
} from '@/ui';

const QUICK = [1, 5, 10, 25] as const;

const LEVEL_STYLE = {
  out: { label: 'OUT', fg: colors.danger, bg: colors.dangerSoft },
  low: { label: 'LOW', fg: colors.warn, bg: colors.warnBg },
  ok: null,
} as const;

function errorMessage(e: unknown): string {
  return e instanceof Error && e.message ? e.message : 'Something went wrong';
}

export default function Stock() {
  const shopId = useSession((s) => s.shop?.id ?? null);
  const { levels, loading: levelsLoading, setLevel } = useShopStock(shopId);

  const [catalogue, setCatalogue] = useState<CatalogueItem[] | null>(null);
  const [query, setQuery] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [qtyText, setQtyText] = useState('1');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!shopId) return;
    let cancelled = false;
    getCatalogue(shopId)
      .then((rows) => {
        if (!cancelled) setCatalogue(rows);
      })
      .catch((e: unknown) => showToast(`Could not load items: ${errorMessage(e)}`, 'error'));
    return () => {
      cancelled = true;
    };
  }, [shopId]);

  const items = useMemo(() => withLevels(catalogue ?? [], levels), [catalogue, levels]);
  const summary = useMemo(() => summariseStock(items), [items]);
  const shown = useMemo(() => sortStock(searchStock(items, query)), [items, query]);

  const qty = Number(qtyText.replace(',', '.'));
  const qtyOk = Number.isFinite(qty) && qty > 0;

  const toggle = useCallback((id: string) => {
    setOpenId((cur) => (cur === id ? null : id));
    setQtyText('1');
  }, []);

  const change = async (item: CatalogueItem, direction: 1 | -1) => {
    if (!qtyOk || busy) return;
    setBusy(true);
    try {
      const res = direction === 1 ? await receiveStock(item.shop_product_id, qty) : await removeStock(item.shop_product_id, qty);
      setLevel(item.shop_product_id, Number(res.stock));
      const unit = stockUnit(item);
      showToast(
        `${cleanName(item.name)}: ${direction === 1 ? '+' : '−'}${formatStock(qty)} ${unit} → ${formatStock(Number(res.stock))} ${unit}`,
      );
      setOpenId(null);
    } catch (e) {
      showToast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const loading = catalogue === null || levelsLoading;

  return (
    <View style={styles.root}>
      <FlatList
        data={shown}
        keyExtractor={(it) => it.shop_product_id}
        extraData={`${openId}|${qtyText}|${busy}`}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={20}
        ListHeaderComponent={
          <View style={styles.head}>
            <View style={styles.summary}>
              <Text style={styles.summaryText} testID="stock-summary">
                {summary.total} items
              </Text>
              {summary.out > 0 ? <Pill label={`${summary.out} OUT`} color={colors.danger} bg={colors.dangerSoft} /> : null}
              {summary.low > 0 ? <Pill label={`${summary.low} LOW`} color={colors.warn} bg={colors.warnBg} /> : null}
            </View>
            <View style={[styles.searchBox, shadow.sm]}>
              <Icon name="search" size={24} color={colors.textMuted} />
              <TextInput
                testID="stock-search"
                value={query}
                onChangeText={setQuery}
                placeholder="Search items"
                placeholderTextColor={colors.textMuted}
                style={styles.searchInput}
                accessibilityLabel="Search stock"
                autoCorrect={false}
              />
              {query ? (
                <PressableScale accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => setQuery('')}>
                  <Icon name="x" size={22} color={colors.textMuted} />
                </PressableScale>
              ) : null}
            </View>
            {loading ? <ActivityIndicator size="large" color={colors.primary} /> : null}
          </View>
        }
        ListEmptyComponent={
          loading ? undefined : (
            <Card>
              <EmptyState icon="box" title={query ? 'No item matches' : 'No items yet'} hint={query ? 'Try a shorter word.' : undefined} />
            </Card>
          )
        }
        renderItem={({ item }) => {
          const level = stockLevel(item.stock, item.reorder_level);
          const tone = LEVEL_STYLE[level];
          const open = openId === item.shop_product_id;
          const unit = stockUnit(item);
          return (
            <View style={[styles.row, shadow.sm, level !== 'ok' && { borderColor: tone!.fg }, open && styles.rowOpen]}>
              <PressableScale
                testID={`stock-${item.shop_product_id}`}
                accessibilityRole="button"
                accessibilityLabel={`${cleanName(item.name)}, ${formatStock(item.stock)} ${unit}${level === 'ok' ? '' : level === 'out' ? ', out of stock' : ', low stock'}`}
                accessibilityState={{ expanded: open }}
                onPress={() => toggle(item.shop_product_id)}
                to={0.99}
                style={styles.rowMain}
              >
                <View style={styles.rowText}>
                  <Text style={styles.name}>{cleanName(item.name)}</Text>
                  {tone ? (
                    <View style={styles.rowPill}>
                      <Pill label={tone.label} color={tone.fg} bg={tone.bg} />
                    </View>
                  ) : null}
                </View>
                <View style={styles.count}>
                  <Text style={[styles.countNum, tone && { color: tone.fg }]}>{formatStock(item.stock)}</Text>
                  <Text style={styles.countUnit}>{unit}</Text>
                </View>
              </PressableScale>

              {open ? (
                <View style={styles.panel}>
                  <View style={styles.qtyRow}>
                    {QUICK.map((n) => (
                      <PressableScale
                        key={n}
                        accessibilityRole="button"
                        accessibilityLabel={`${n} ${unit}`}
                        onPress={() => setQtyText(String(n))}
                        style={[styles.chip, qty === n && styles.chipOn]}
                      >
                        <Text style={[styles.chipText, qty === n && styles.chipTextOn]}>{n}</Text>
                      </PressableScale>
                    ))}
                    <TextInput
                      testID="stock-qty"
                      value={qtyText}
                      onChangeText={(t) => setQtyText(t.replace(/[^0-9.,]/g, '').slice(0, 7))}
                      keyboardType="decimal-pad"
                      inputMode="decimal"
                      accessibilityLabel={`Quantity in ${unit}`}
                      selectTextOnFocus
                      style={styles.qtyInput}
                    />
                    <Text style={styles.qtyUnit}>{unit}</Text>
                  </View>
                  <View style={styles.actions}>
                    <BigButton
                      testID="stock-remove"
                      label="Remove"
                      icon="minus"
                      variant="secondary"
                      onPress={() => void change(item, -1)}
                      disabled={!qtyOk || busy}
                      style={styles.flex}
                    />
                    <BigButton
                      testID="stock-add"
                      label="Add stock"
                      icon="plus"
                      variant="success"
                      onPress={() => void change(item, 1)}
                      disabled={!qtyOk || busy}
                      style={styles.flex}
                    />
                  </View>
                </View>
              ) : null}
            </View>
          );
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  content: { padding: space.md, gap: space.sm + 2, width: '100%', maxWidth: 900, alignSelf: 'center', paddingBottom: space.xl },
  head: { gap: space.md, marginBottom: space.xs },
  summary: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  summaryText: { fontSize: fontSize.large - 4, fontWeight: '900', color: colors.text, marginRight: space.xs },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    minHeight: 60,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  searchInput: { flex: 1, minWidth: 0, minHeight: 56, fontSize: fontSize.base, color: colors.text },
  row: {
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  rowOpen: { borderWidth: 2, borderColor: colors.primary },
  rowMain: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, minHeight: 76 },
  rowText: { flex: 1, gap: 6 },
  rowPill: { alignSelf: 'flex-start' },
  name: { fontSize: fontSize.base, fontWeight: '800', color: colors.text },
  count: { alignItems: 'flex-end', minWidth: 72 },
  countNum: { fontSize: fontSize.title, fontWeight: '900', color: colors.text, lineHeight: fontSize.title + 4 },
  countUnit: { fontSize: fontSize.small, fontWeight: '700', color: colors.textMuted },
  panel: { gap: space.md, padding: space.md, paddingTop: 0 },
  qtyRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  chip: {
    minWidth: 56,
    height: 56,
    paddingHorizontal: space.sm,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { fontSize: fontSize.base, fontWeight: '900', color: colors.text },
  chipTextOn: { color: '#FFFFFF' },
  qtyInput: {
    width: 96,
    height: 56,
    borderRadius: radius.md,
    borderWidth: 2,
    borderColor: colors.borderStrong,
    backgroundColor: '#FFFFFF',
    textAlign: 'center',
    fontSize: fontSize.base + 2,
    fontWeight: '900',
    color: colors.text,
  },
  qtyUnit: { fontSize: fontSize.base, fontWeight: '800', color: colors.textMuted },
  actions: { flexDirection: 'row', gap: space.sm },
});
