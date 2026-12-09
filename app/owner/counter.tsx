// F1 owner counter (task 2B): bills 1-5, voice/typed intents, "?" lines with choice chips.
// Voice runs in the owner layout's dock (src/owner/ownerVoice.ts); this screen shows its results.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import type { BillNo, CatalogueItem, Language } from '@shared/contracts/types.ts';

import { upsertAlias } from '@/lib/db';
import { useShopStock } from '@/lib/realtime';
import { BILL_NOS, billTotalPaise } from '@/owner/applyIntents';
import { useBillStore } from '@/owner/billStore';
import { BriefingCard } from '@/owner/BriefingCard';
import { useBriefingStore } from '@/owner/briefingStore';
import { useOwnerCatalogue } from '@/owner/catalogueStore';
import { useCloseFlow } from '@/owner/closeFlow';
import { applyTapIntents, useOwnerVoice } from '@/owner/ownerVoice';
import { stockTag } from '@/owner/stock';
import { RECEIVE_QTY_CHOICES } from '@/owner/voiceActions';
import { useSession } from '@/session';
import {
  BigButton,
  BillBadge,
  billColors,
  Card,
  ChoiceChips,
  colors,
  EmptyState,
  FadeIn,
  fontSize,
  Icon,
  LineItemRow,
  MoneyText,
  PressableScale,
  radius,
  shadow,
  showToast,
  space,
} from '@/ui';

export default function Counter() {
  const shop = useSession((s) => s.shop);
  const shopId = shop?.id ?? null;

  const bills = useBillStore((s) => s.bills);
  const active = useBillStore((s) => s.active);
  const canUndoBills = useBillStore((s) => s.history.length > 0);
  const store = useBillStore;

  const catalogue = useOwnerCatalogue((s) => s.items);
  const index = useOwnerCatalogue((s) => s.index);
  /** Live counts for the small "N left" tag on bill lines. */
  const { levels } = useShopStock(shopId);

  const heard = useOwnerVoice((s) => s.heard);
  const feedback = useOwnerVoice((s) => s.feedback);
  const stockLines = useOwnerVoice((s) => s.stock);
  const clarifications = useOwnerVoice((s) => s.clarifications);
  const voiceUndo = useOwnerVoice((s) => s.undo);
  const qtyPrompt = useOwnerVoice((s) => s.qtyPrompt);
  const voice = useOwnerVoice.getState;

  const [confirmClear, setConfirmClear] = useState(false);
  const [query, setQuery] = useState('');

  // Briefing: unfolded on a quiet counter, folded to one row as soon as a bill is open so the
  // bill stays in view; in the shop's first language.
  const hasBills = Object.keys(bills).length > 0;
  const [briefingOpen, setBriefingOpen] = useState(!hasBills);
  const [hadBills, setHadBills] = useState(hasBills);
  if (hasBills !== hadBills) {
    setHadBills(hasBills);
    if (hasBills) setBriefingOpen(false);
  }
  const firstLanguage = shop?.languages[0];
  useEffect(() => {
    if (firstLanguage) useBriefingStore.getState().setLang(firstLanguage);
  }, [firstLanguage]);

  useEffect(() => {
    if (!confirmClear) return;
    const t = setTimeout(() => setConfirmClear(false), 3000);
    return () => clearTimeout(t);
  }, [confirmClear]);

  const activeBill = active ? (bills[active] ?? null) : null;
  const activeTotal = billTotalPaise(activeBill ?? undefined);

  const openCloseSheet = useCallback(
    (billNo: BillNo) => {
      const bill = store.getState().bills[billNo];
      if (!bill || bill.lines.length === 0 || !shop) return;
      useCloseFlow.getState().open({
        bill,
        shop: { id: shop.id, name: shop.name, upi_vpa: shop.upi_vpa },
        close: () => store.getState().closeBill(billNo),
        onClosed: () => useOwnerVoice.setState({ clarifications: [] }),
      });
    },
    [shop, store],
  );

  const pickForLine = (billNo: BillNo, lineId: string, spoken: string | undefined, choiceId: string) => {
    const item = index.get(choiceId);
    if (!item) return;
    store.getState().replaceLine(billNo, lineId, item);
    if (spoken) {
      const lang: Language = firstLanguage ?? 'en';
      upsertAlias({ p_phrase: spoken, p_language: lang, p_product_id: item.product_id }).catch((e: unknown) =>
        showToast(`Could not save "${spoken}": ${(e as Error).message}`, 'error'),
      );
    }
  };

  const addFromSearch = (item: CatalogueItem) => {
    applyTapIntents([
      { type: 'add_items', items: [{ shop_product_id: item.shop_product_id, qty: 1, unit: item.unit, spoken: item.name, confidence: 1 }] },
    ]);
    setQuery('');
  };

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return catalogue.filter((c) => `${c.name} ${c.brand ?? ''}`.toLowerCase().includes(q)).slice(0, 6);
  }, [catalogue, query]);

  const openCount = BILL_NOS.filter((n) => bills[n]).length;

  /** Rehearsal reset. Two taps so a stray touch cannot wipe the counter. */
  const clearAllBills = () => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setConfirmClear(false);
    store.getState().clearAll();
    voice().clear();
    showToast('All bills cleared');
  };
  const billTint = activeBill ? billColors[activeBill.bill_no] : null;
  const canUndo = voiceUndo !== null || canUndoBills;
  const undo = () => {
    if (voiceUndo) void voice().runUndo();
    else store.getState().undo();
  };

  return (
    <View style={styles.root}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        {shopId ? <BriefingCard shopId={shopId} open={briefingOpen} onToggle={() => setBriefingOpen((o) => !o)} /> : null}
        <View style={styles.tabsCard}>
          <View style={styles.tabsHead}>
            <Text style={styles.tabsTitle}>Bills</Text>
            <Text style={styles.tabsSub}>{openCount === 0 ? 'none open' : `${openCount} open`}</Text>
            <View style={styles.flex} />
            {openCount > 0 ? (
              <PressableScale
                testID="clear-all-bills"
                accessibilityRole="button"
                accessibilityLabel="Clear all bills"
                onPress={clearAllBills}
                style={[styles.clearAll, confirmClear && styles.clearAllArmed]}
              >
                <Icon name="x" size={16} color={confirmClear ? '#FFFFFF' : colors.danger} strokeWidth={3} />
                <Text style={[styles.clearAllText, confirmClear && styles.clearAllTextArmed]}>
                  {confirmClear ? 'Tap again to clear' : 'Clear all bills'}
                </Text>
              </PressableScale>
            ) : null}
          </View>
          <View style={styles.tabs}>
            {BILL_NOS.map((n) => (
              <View key={n} style={bills[n] ? undefined : styles.dim}>
                <BillBadge
                  billNo={n}
                  active={n === active}
                  open={!!bills[n]}
                  testID={`bill-tab-${n}`}
                  onPress={() => {
                    if (bills[n]) store.getState().setActive(n);
                    else applyTapIntents([{ type: 'switch_bill', bill_no: n }]);
                  }}
                />
              </View>
            ))}
          </View>
        </View>

        {heard ? (
          <FadeIn key={`t-${heard.summary}-${heard.raw}`}>
            <View style={styles.bubble}>
              <View style={styles.bubbleIcon}>
                <Icon name="mic" size={18} color={colors.textMuted} />
              </View>
              <View style={styles.bubbleText}>
                {heard.summary ? (
                  <Text style={styles.heard} testID="heard-summary">
                    {heard.summary}
                  </Text>
                ) : null}
                {heard.raw ? (
                  <Text style={styles.transcript} testID="heard-raw">
                    “{heard.raw}”
                  </Text>
                ) : null}
              </View>
            </View>
          </FadeIn>
        ) : null}
        {feedback ? (
          <FadeIn key={`e-${feedback.key}`}>
            <View style={[styles.echoBox, feedback.kind === 'error' && styles.echoError, feedback.kind === 'ask' && styles.echoAsk]} testID="feedback">
              <View style={[styles.echoIcon, feedback.kind === 'error' && styles.echoIconError, feedback.kind === 'ask' && styles.echoIconAsk]}>
                <Icon name={feedback.kind === 'error' ? 'alert' : feedback.kind === 'ask' ? 'help' : 'check'} size={20} color="#FFFFFF" strokeWidth={3} />
              </View>
              <View style={styles.flex}>
                <Text style={[styles.echo, feedback.kind !== 'ok' && styles.echoDark]} testID="feedback-text">
                  {feedback.text}
                </Text>
                {stockLines.map((l) => (
                  <Text key={l.shop_product_id} style={styles.stockLine} testID={`stock-line-${l.shop_product_id}`}>
                    {l.text}
                  </Text>
                ))}
              </View>
            </View>
          </FadeIn>
        ) : null}

        {activeBill && billTint ? (
          <View style={[styles.bill, shadow.md]} testID="active-bill">
            <View style={[styles.billHead, { backgroundColor: billTint.bg }]}>
              <Icon name="receipt" size={26} color={billTint.fg} />
              <Text style={[styles.billTitle, { color: billTint.fg }]}>Bill {activeBill.bill_no}</Text>
              <Text style={[styles.billCount, { color: billTint.fg }]}>
                {activeBill.lines.length} {activeBill.lines.length === 1 ? 'item' : 'items'}
              </Text>
            </View>
            <View style={styles.billBody}>
              {activeBill.lines.length === 0 ? (
                <EmptyState icon="mic" title="Say or type items to add them." hint="e.g. “2 kilo sugar, 1 Fortune oil”" />
              ) : null}
              {activeBill.lines.map((l) => (
                <View key={l.line_id} style={styles.lineWrap}>
                  <LineItemRow
                    testID={`line-${l.shop_product_id}`}
                    name={l.name}
                    qty={l.qty}
                    unit={l.unit}
                    ratePaise={l.rate_paise}
                    amountPaise={l.amount_paise}
                    uncertain={l.uncertain}
                    stockTag={stockTag(levels[l.shop_product_id] ?? index.get(l.shop_product_id))}
                  />
                  {l.uncertain && l.choices && l.choices.length > 0 ? (
                    <ChoiceChips
                      options={l.choices.map((c) => ({ id: c.shop_product_id, label: c.label }))}
                      selectedId={l.shop_product_id}
                      onSelect={(id) => pickForLine(activeBill.bill_no, l.line_id, l.spoken, id)}
                    />
                  ) : null}
                </View>
              ))}
              <View style={styles.totalRow}>
                <Text style={styles.totalLabel}>Total</Text>
                <MoneyText paise={activeTotal} total />
              </View>
            </View>
          </View>
        ) : (
          <Card>
            <EmptyState icon="receipt" title="No open bill" hint="Hold the button and say “Bill 1, …”" />
          </Card>
        )}

        {clarifications.map((c, i) => (
          <FadeIn key={`${c.question}-${i}`}>
            <View style={styles.clarify} testID={`clarify-${i}`}>
              <View style={styles.clarifyHead}>
                <Icon name="help" size={24} color={colors.warn} />
                <Text style={styles.clarifyQ}>{c.question}</Text>
              </View>
              <ChoiceChips
                options={c.options.map((o) => ({ id: o.shop_product_id, label: o.label }))}
                onSelect={(id) => void voice().pickChip(i, id)}
              />
            </View>
          </FadeIn>
        ))}
        {qtyPrompt ? (
          <View style={styles.clarify} testID="qty-prompt">
            <View style={styles.clarifyHead}>
              <Icon name="box" size={24} color={colors.warn} />
              <Text style={styles.clarifyQ}>How many {qtyPrompt.label}?</Text>
            </View>
            <ChoiceChips
              options={RECEIVE_QTY_CHOICES.map((q) => ({ id: String(q), label: `+${q}` }))}
              onSelect={(id) => void voice().pickQty(Number(id))}
            />
          </View>
        ) : null}

        <View style={styles.search}>
          <View style={[styles.searchBox, shadow.sm]}>
            <Icon name="search" size={22} color={colors.textMuted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search items to add"
              placeholderTextColor={colors.textMuted}
              style={styles.searchInput}
              accessibilityLabel="Search items"
            />
          </View>
          {matches.map((m) => (
            <PressableScale
              key={m.shop_product_id}
              accessibilityRole="button"
              onPress={() => addFromSearch(m)}
              style={[styles.match, shadow.sm]}
            >
              <View style={styles.matchPlus}>
                <Icon name="plus" size={20} color="#FFFFFF" strokeWidth={3} />
              </View>
              <Text style={styles.matchText}>{m.name}</Text>
              <MoneyText paise={m.price_paise} />
            </PressableScale>
          ))}
        </View>
      </ScrollView>

      <View style={styles.actionsBar}>
        <View style={styles.actions}>
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel="Undo"
            accessibilityState={{ disabled: !canUndo }}
            disabled={!canUndo}
            onPress={undo}
            style={[styles.undo, !canUndo && styles.off]}
            testID="undo"
          >
            <Icon name="undo" size={24} color={colors.text} strokeWidth={2.75} />
            <Text style={styles.undoText}>Undo</Text>
          </PressableScale>
          <BigButton
            label={active ? `Close Bill ${active}` : 'Close'}
            icon="checkCircle"
            variant="success"
            disabled={!activeBill || activeBill.lines.length === 0}
            onPress={() => active && openCloseSheet(active)}
            style={styles.flex}
            testID="close-active-bill"
          />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  scroll: { padding: space.md, gap: space.md, paddingBottom: space.xl, width: '100%', maxWidth: 900, alignSelf: 'center' },
  tabsCard: {
    gap: space.sm,
    padding: space.md,
    paddingTop: space.sm + 4,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  tabsHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  tabsTitle: { fontSize: fontSize.small, fontWeight: '900', color: colors.text, textTransform: 'uppercase', letterSpacing: 1.5 },
  tabsSub: { fontSize: 15, fontWeight: '700', color: colors.textMuted },
  tabs: { flexDirection: 'row', gap: space.sm + 4, flexWrap: 'wrap', paddingTop: space.xs },
  dim: { opacity: 0.4 },
  bubble: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    alignSelf: 'flex-start',
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.lg,
    borderTopLeftRadius: 4,
    backgroundColor: colors.surfaceAlt,
    maxWidth: '100%',
  },
  bubbleText: { flexShrink: 1, gap: 2 },
  heard: { fontSize: fontSize.small, fontWeight: '800', color: colors.text },
  bubbleIcon: { width: 20, alignItems: 'center' },
  transcript: { fontSize: 14, color: colors.textMuted, fontStyle: 'italic' },
  clearAll: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: space.sm + 2,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.danger,
  },
  clearAllArmed: { backgroundColor: colors.danger },
  clearAllText: { fontSize: 14, fontWeight: '800', color: colors.danger },
  clearAllTextArmed: { color: '#FFFFFF' },
  echoBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm + 4,
    padding: space.sm + 4,
    borderRadius: radius.md,
    backgroundColor: colors.leafSoft,
    borderWidth: 1,
    borderColor: '#B2DFB8',
  },
  echoIcon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.leaf,
    alignItems: 'center',
    justifyContent: 'center',
  },
  echo: { fontSize: fontSize.base, fontWeight: '800', color: colors.leaf },
  echoDark: { color: colors.text },
  echoError: { backgroundColor: colors.dangerSoft, borderColor: '#FFC9C9' },
  echoAsk: { backgroundColor: colors.warnBg, borderColor: '#FFE08A' },
  echoIconError: { backgroundColor: colors.danger },
  echoIconAsk: { backgroundColor: colors.warn },
  stockLine: { fontSize: fontSize.small, fontWeight: '800', color: colors.text, marginTop: 2 },
  bill: {
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.border,
  },
  billHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm + 4,
  },
  billTitle: { fontSize: fontSize.large + 2, fontWeight: '900', flex: 1 },
  billCount: { fontSize: fontSize.small - 2, fontWeight: '800', opacity: 0.9 },
  billBody: { padding: space.md, gap: space.sm },
  lineWrap: { gap: space.sm },
  totalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: space.sm,
    marginTop: space.xs,
    borderTopWidth: 2,
    borderTopColor: colors.border,
    borderStyle: 'dashed',
  },
  totalLabel: { fontSize: fontSize.large, fontWeight: '800', color: colors.text },
  clarify: {
    gap: space.sm,
    padding: space.md,
    backgroundColor: colors.warnBg,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: '#FFE08A',
  },
  clarifyHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  clarifyQ: { fontSize: fontSize.base, fontWeight: '800', color: colors.text, flex: 1 },
  search: { gap: space.sm },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    minHeight: 58,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  searchInput: { flex: 1, minHeight: 52, fontSize: fontSize.base - 2, color: colors.text },
  match: {
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm + 4,
    paddingHorizontal: space.sm + 4,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  matchPlus: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  matchText: { fontSize: fontSize.base - 2, fontWeight: '700', color: colors.text, flex: 1 },
  actionsBar: {
    paddingHorizontal: space.sm + 4,
    paddingVertical: space.sm,
    backgroundColor: colors.bg,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  actions: { flexDirection: 'row', gap: space.sm, width: '100%', maxWidth: 900, alignSelf: 'center' },
  undo: {
    width: 76,
    minHeight: 64,
    borderRadius: radius.md,
    borderWidth: 2,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  undoText: { fontSize: 15, fontWeight: '800', color: colors.text },
  off: { opacity: 0.4 },
  flex: { flex: 1 },
});
