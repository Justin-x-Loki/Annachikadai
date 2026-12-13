// Search the shop's items and add one to the active bill with a tap. Desktop: in the top bar, with
// the results dropping down over the counter. Phone: inline under "Add item" on the counter.
import { useMemo, useState, type ComponentRef, type Ref } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';

import type { CatalogueItem } from '@shared/contracts/types.ts';

import {
  colors,
  fonts,
  fontSize,
  Icon,
  MoneyText,
  PressableScale,
  radius,
  shadow,
  space,
  ms,
} from '@/ui';

import { useOwnerCatalogue } from './catalogueStore';
import { applyTapIntents } from './ownerVoice';
import { useT } from '@/lib/i18n';

export interface ItemSearchProps {
  /** `bar`: compact field, results float below it. `panel`: full width, results in the flow. */
  variant?: 'bar' | 'panel';
  inputRef?: Ref<ComponentRef<typeof TextInput>>;
  autoFocus?: boolean;
  /** Called after an item was added (the phone panel closes itself). */
  onAdded?(item: CatalogueItem): void;
  /** When set, a picked item goes here instead of onto the active bill (Supply screen). */
  onPick?(item: CatalogueItem): void;
  placeholder?: string;
}

export function ItemSearch({ variant = 'panel', inputRef, autoFocus, onAdded, onPick, placeholder }: ItemSearchProps) {
  const catalogue = useOwnerCatalogue((s) => s.items);
  const [query, setQuery] = useState('');
  const bar = variant === 'bar';
  const t = useT();

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return catalogue
      .filter((c) => `${c.name} ${c.brand ?? ''}`.toLowerCase().includes(q))
      .slice(0, bar ? 8 : 6);
  }, [catalogue, query, bar]);

  const add = (item: CatalogueItem) => {
    if (onPick) {
      onPick(item);
      setQuery('');
      return;
    }
    applyTapIntents([
      {
        type: 'add_items',
        items: [
          {
            shop_product_id: item.shop_product_id,
            qty: 1,
            unit: item.unit,
            spoken: item.name,
            confidence: 1,
          },
        ],
      },
    ]);
    setQuery('');
    onAdded?.(item);
  };

  return (
    <View style={[bar ? styles.barWrap : styles.panelWrap]}>
      <View style={[styles.field, bar && styles.fieldBar]}>
        <Icon name="search" size={20} color={colors.textMuted} />
        <TextInput
          ref={inputRef}
          value={query}
          onChangeText={setQuery}
          onSubmitEditing={() => matches[0] && add(matches[0])}
          placeholder={placeholder ?? t('search.itemOrSku')}
          placeholderTextColor={colors.textMuted}
          style={styles.input}
          autoFocus={autoFocus}
          returnKeyType="done"
          accessibilityLabel={t('search.itemOrSku')}
          testID="item-search"
        />
        {query ? (
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel={t('common.clearSearch')}
            onPress={() => setQuery('')}
            to={0.9}
            style={styles.clear}
          >
            <Icon name="x" size={18} color={colors.textMuted} strokeWidth={2.5} />
          </PressableScale>
        ) : null}
      </View>
      {matches.length > 0 ? (
        <View
          style={[styles.results, bar && [styles.resultsFloat, shadow.lg]]}
          testID="item-search-results"
        >
          {matches.map((m) => (
            <PressableScale
              key={m.shop_product_id}
              accessibilityRole="button"
              accessibilityLabel={t('search.add', { name: m.name })}
              onPress={() => add(m)}
              to={0.98}
              style={styles.match}
            >
              <View style={styles.plus}>
                <Icon name="plus" size={18} color={colors.onPrimary} strokeWidth={3} />
              </View>
              <Text style={styles.matchText} numberOfLines={1}>
                {m.name}
              </Text>
              <MoneyText paise={m.price_paise} style={styles.matchPrice} />
            </PressableScale>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  barWrap: { width: ms(340), zIndex: 30 },
  panelWrap: { gap: space.sm },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingLeft: space.md,
    paddingRight: space.xs,
    minHeight: ms(56),
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  fieldBar: { minHeight: ms(48), backgroundColor: colors.surfaceAlt },
  input: {
    fontFamily: fonts.body,
    flex: 1,
    minWidth: 0,
    minHeight: ms(44),
    fontSize: fontSize.small,
    color: colors.text,
  },
  clear: { width: ms(40), height: ms(40), alignItems: 'center', justifyContent: 'center' },
  results: {
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  resultsFloat: { position: 'absolute', top: 54, left: 0, right: 0 },
  match: {
    minHeight: ms(56),
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm + 4,
    paddingHorizontal: space.sm + 4,
    borderBottomWidth: 1,
    borderBottomColor: colors.surfaceMuted,
  },
  plus: {
    width: ms(32),
    height: ms(32),
    borderRadius: radius.sm,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  matchText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.text,
    flex: 1,
  },
  matchPrice: { fontSize: fontSize.small, fontWeight: '600', color: colors.textMuted },
});
