// Owner counter, simplified for a first-time shopkeeper (round 3 finale, stage 3).
// Permanent: the active bill with a large total, and one feedback line with a single Undo. The one
// large talk button lives in the owner layout's dock. Everything else is transient (choices,
// stock answers) or behind "More" (what speech-to-text heard, typing, item search, clear bills).
// Voice runs in src/owner/ownerVoice.ts; this screen shows its results and keeps the tap paths.
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import type { BillNo, CatalogueItem, Language } from '@shared/contracts/types.ts';

import { upsertAlias } from '@/lib/db';
import { useShopStock } from '@/lib/realtime';
import { BILL_NOS, billTotalPaise } from '@/owner/applyIntents';
import { useBillStore } from '@/owner/billStore';
import { BriefingCard } from '@/owner/BriefingCard';
import { selectPlayedToday, useBriefingStore } from '@/owner/briefingStore';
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
  ChoiceChips,
  colors,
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

/** What to say, in the shop's first language (romanised, as people speak it) with the English. */
const EXAMPLES: Record<Language, [string, string][]> = {
  ta: [
    ['Bill 1, rendu kilo sakkarai', 'Bill 1, two kilo sugar'],
    ['oru Parle-G, rendu Maggi', 'one Parle-G, two Maggi'],
    ['Bill 1 close', 'close Bill 1 and take payment'],
  ],
  hi: [
    ['Bill 1, do kilo cheeni', 'Bill 1, two kilo sugar'],
    ['ek Parle-G, do Maggi', 'one Parle-G, two Maggi'],
    ['Bill 1 close', 'close Bill 1 and take payment'],
  ],
  en: [
    ['Bill 1, two kilo sugar', ''],
    ['one Parle-G, two Maggi', ''],
    ['Bill 1 close', ''],
  ],
};

export default function Counter() {
  const shop = useSession((s) => s.shop);
  const shopId = shop?.id ?? null;
  const firstLanguage: Language = shop?.languages[0] ?? 'en';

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
  const busy = useOwnerVoice((s) => s.busy);
  const voice = useOwnerVoice.getState;

  const [more, setMore] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [query, setQuery] = useState('');
  const [typed, setTyped] = useState('');

  // Briefing: a folded card (tap to read) until it has been played once today or a bill is open,
  // then one "Today's briefing ▶" row.
  const playedToday = useBriefingStore(selectPlayedToday);
  const [briefingOpen, setBriefingOpen] = useState(false);

  // Every reply brings the feedback line and the bill back into view.
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const feedbackKey = feedback?.key;
  useEffect(() => {
    if (feedbackKey !== undefined) scrollRef.current?.scrollTo({ y: 0, animated: true });
  }, [feedbackKey]);
  useEffect(() => {
    useBriefingStore.getState().setLang(firstLanguage);
  }, [firstLanguage]);

  useEffect(() => {
    if (!confirmClear) return;
    const t = setTimeout(() => setConfirmClear(false), 3000);
    return () => clearTimeout(t);
  }, [confirmClear]);

  const activeBill = active ? (bills[active] ?? null) : null;
  const activeTotal = billTotalPaise(activeBill ?? undefined);
  const openNos = BILL_NOS.filter((n) => bills[n]);
  const freeNos = BILL_NOS.filter((n) => !bills[n]);
  const hasLines = (activeBill?.lines.length ?? 0) > 0;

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
      upsertAlias({ p_phrase: spoken, p_language: firstLanguage, p_product_id: item.product_id }).catch((e: unknown) =>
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

  const sendTyped = () => {
    const v = typed.trim();
    if (!v || busy) return;
    setTyped('');
    void voice().sendText(v);
  };

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return catalogue.filter((c) => `${c.name} ${c.brand ?? ''}`.toLowerCase().includes(q)).slice(0, 6);
  }, [catalogue, query]);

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
  const headColor = billTint?.fg ?? colors.text;
  const canUndo = voiceUndo !== null || canUndoBills;
  const undo = () => {
    if (voiceUndo) void voice().runUndo();
    else store.getState().undo();
  };
  const feedbackText = busy ? 'Thinking…' : (feedback?.text ?? (heard?.summary || 'Hold the button below and speak'));

  return (
    <ScrollView ref={scrollRef} style={styles.root} contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
      {shopId ? (
        playedToday || openNos.length > 0 ? (
          <BriefingCard shopId={shopId} open={false} onToggle={() => {}} row />
        ) : (
          <BriefingCard shopId={shopId} open={briefingOpen} onToggle={() => setBriefingOpen((o) => !o)} />
        )
      ) : null}

      {/* The one feedback line: what was understood, with a single Undo. */}
      <View
        style={[styles.feedback, feedback?.kind === 'error' && styles.feedbackError, feedback?.kind === 'ask' && styles.feedbackAsk]}
        testID="feedback"
      >
        <View style={styles.flex}>
          <Text style={styles.feedbackText} testID="feedback-text">
            {feedbackText}
          </Text>
          {stockLines.map((l) => (
            <Text key={l.shop_product_id} style={styles.stockLine} testID={`stock-line-${l.shop_product_id}`}>
              {l.text}
            </Text>
          ))}
        </View>
        {canUndo ? (
          <PressableScale accessibilityRole="button" accessibilityLabel="Undo" onPress={undo} style={styles.undo} testID="undo">
            <Icon name="undo" size={22} color={colors.text} strokeWidth={2.75} />
            <Text style={styles.undoText}>Undo</Text>
          </PressableScale>
        ) : null}
      </View>

      {clarifications.map((c, i) => (
        <FadeIn key={`${c.question}-${i}`}>
          <View style={styles.clarify} testID={`clarify-${i}`}>
            <Text style={styles.clarifyQ}>{c.question}</Text>
            <ChoiceChips options={c.options.map((o) => ({ id: o.shop_product_id, label: o.label }))} onSelect={(id) => void voice().pickChip(i, id)} />
          </View>
        </FadeIn>
      ))}
      {qtyPrompt ? (
        <View style={styles.clarify} testID="qty-prompt">
          <Text style={styles.clarifyQ}>How many {qtyPrompt.label}?</Text>
          <ChoiceChips
            options={RECEIVE_QTY_CHOICES.map((q) => ({ id: String(q), label: `+${q}` }))}
            onSelect={(id) => void voice().pickQty(Number(id))}
          />
        </View>
      ) : null}

      {/* Badges only for bills that exist, and only when there is more than one to switch between. */}
      {openNos.length > 1 ? (
        <View style={styles.badges} testID="bill-badges">
          {openNos.map((n) => (
            <BillBadge key={n} billNo={n} active={n === active} open testID={`bill-tab-${n}`} onPress={() => store.getState().setActive(n)} />
          ))}
        </View>
      ) : null}

      <View style={[styles.bill, shadow.md]} testID="active-bill">
        <View style={[styles.billHead, billTint ? { backgroundColor: billTint.bg } : styles.billHeadIdle]}>
          <Text style={[styles.billTitle, { color: headColor }]} testID="active-bill-no">
            {activeBill ? `Bill ${activeBill.bill_no}` : 'Bill'}
          </Text>
          <MoneyText paise={activeTotal} total style={[styles.billTotal, { color: headColor }]} />
        </View>
        <View style={styles.billBody}>
          {!hasLines ? (
            <View style={styles.examples} testID="examples">
              <Text style={styles.examplesHead}>Hold the button and say:</Text>
              {EXAMPLES[firstLanguage].map(([said, english]) => (
                <View key={said} style={styles.example}>
                  <Text style={styles.exampleSaid}>“{said}”</Text>
                  {english ? <Text style={styles.exampleEn}>{english}</Text> : null}
                </View>
              ))}
            </View>
          ) : null}
          {activeBill?.lines.map((l) => (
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
          {hasLines && active ? (
            <BigButton label={`Close Bill ${active}`} icon="checkCircle" variant="success" onPress={() => openCloseSheet(active)} testID="close-active-bill" />
          ) : null}
        </View>
      </View>

      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={more ? 'Less' : 'More'}
        accessibilityState={{ expanded: more }}
        onPress={() => setMore((m) => !m)}
        style={styles.moreToggle}
        testID="counter-more"
      >
        <Text style={styles.moreText}>{more ? 'Less' : 'More'}</Text>
        <View style={more ? styles.chevronOpen : undefined}>
          <Icon name="chevronRight" size={20} color={colors.textMuted} />
        </View>
      </PressableScale>

      {more ? (
        <View style={styles.more} testID="more-panel">
          {heard?.raw ? (
            <Text style={styles.raw} testID="heard-raw">
              Heard: “{heard.raw}”
            </Text>
          ) : null}
          <View style={[styles.inputRow, shadow.sm]}>
            <TextInput
              value={typed}
              onChangeText={setTyped}
              onSubmitEditing={sendTyped}
              placeholder="Type what you would say"
              placeholderTextColor={colors.textMuted}
              style={styles.input}
              returnKeyType="send"
              editable={!busy}
              accessibilityLabel="Type an order"
              testID="typed-input"
            />
            <PressableScale accessibilityRole="button" accessibilityLabel="Send" onPress={sendTyped} style={styles.send} testID="typed-send">
              <Icon name="send" size={22} color="#FFFFFF" strokeWidth={2.5} />
            </PressableScale>
          </View>
          <View style={[styles.inputRow, shadow.sm]}>
            <Icon name="search" size={22} color={colors.textMuted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search items to add"
              placeholderTextColor={colors.textMuted}
              style={styles.input}
              accessibilityLabel="Search items"
              testID="item-search"
            />
          </View>
          {matches.map((m) => (
            <PressableScale key={m.shop_product_id} accessibilityRole="button" onPress={() => addFromSearch(m)} style={[styles.match, shadow.sm]}>
              <View style={styles.matchPlus}>
                <Icon name="plus" size={20} color="#FFFFFF" strokeWidth={3} />
              </View>
              <Text style={styles.matchText}>{m.name}</Text>
              <MoneyText paise={m.price_paise} />
            </PressableScale>
          ))}
          {freeNos.length > 0 ? (
            <View style={styles.newBills}>
              {freeNos.map((n) => (
                <PressableScale
                  key={n}
                  accessibilityRole="button"
                  accessibilityLabel={`Start Bill ${n}`}
                  onPress={() => applyTapIntents([{ type: 'switch_bill', bill_no: n }])}
                  style={styles.newBill}
                  testID={`new-bill-${n}`}
                >
                  <Text style={styles.newBillText}>+ Bill {n}</Text>
                </PressableScale>
              ))}
            </View>
          ) : null}
          {openNos.length > 0 ? (
            <PressableScale
              testID="clear-all-bills"
              accessibilityRole="button"
              accessibilityLabel="Clear all bills"
              onPress={clearAllBills}
              style={[styles.clearAll, confirmClear && styles.clearAllArmed]}
            >
              <Text style={[styles.clearAllText, confirmClear && styles.clearAllTextArmed]}>
                {confirmClear ? 'Tap again to clear all bills' : 'Clear all bills'}
              </Text>
            </PressableScale>
          ) : null}
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  scroll: { padding: space.md, gap: space.md, paddingBottom: space.xl, width: '100%', maxWidth: 900, alignSelf: 'center' },
  flex: { flex: 1, minWidth: 0 },
  feedback: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    minHeight: 72,
    padding: space.sm + 4,
    borderRadius: radius.lg,
    backgroundColor: colors.leafSoft,
    borderWidth: 1,
    borderColor: '#B2DFB8',
  },
  feedbackError: { backgroundColor: colors.dangerSoft, borderColor: '#FFC9C9' },
  feedbackAsk: { backgroundColor: colors.warnBg, borderColor: '#FFE08A' },
  feedbackText: { fontSize: fontSize.base + 2, lineHeight: 32, fontWeight: '800', color: colors.text },
  stockLine: { fontSize: fontSize.small + 2, fontWeight: '800', color: colors.text, marginTop: 2 },
  undo: {
    minWidth: 72,
    minHeight: 56,
    paddingHorizontal: space.sm,
    borderRadius: radius.md,
    borderWidth: 2,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  undoText: { fontSize: fontSize.small, fontWeight: '800', color: colors.text },
  clarify: {
    gap: space.sm,
    padding: space.md,
    backgroundColor: colors.warnBg,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: '#FFE08A',
  },
  clarifyQ: { fontSize: fontSize.base, fontWeight: '800', color: colors.text },
  badges: { flexDirection: 'row', gap: space.sm + 4, flexWrap: 'wrap' },
  bill: { borderRadius: radius.lg, backgroundColor: colors.surface, overflow: 'hidden', borderWidth: 1, borderColor: colors.border },
  billHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm + 4,
  },
  billHeadIdle: { backgroundColor: colors.surfaceAlt },
  billTitle: { fontSize: fontSize.title + 4, fontWeight: '900' },
  billTotal: { fontSize: fontSize.total + 4 },
  billBody: { padding: space.md, gap: space.sm + 4 },
  lineWrap: { gap: space.sm },
  examples: { gap: space.sm },
  examplesHead: { fontSize: fontSize.small, fontWeight: '800', color: colors.textMuted },
  example: { gap: 2, paddingVertical: space.xs },
  exampleSaid: { fontSize: fontSize.base, fontWeight: '800', color: colors.primaryDark },
  exampleEn: { fontSize: fontSize.small, color: colors.textMuted },
  moreToggle: {
    alignSelf: 'center',
    minHeight: 56,
    minWidth: 120,
    paddingHorizontal: space.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
  },
  moreText: { fontSize: fontSize.small, fontWeight: '800', color: colors.textMuted },
  chevronOpen: { transform: [{ rotate: '90deg' }] },
  more: { gap: space.sm + 4 },
  raw: { fontSize: fontSize.small, color: colors.textMuted, fontStyle: 'italic' },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingLeft: space.md,
    paddingRight: 4,
    minHeight: 60,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  input: { flex: 1, minWidth: 0, minHeight: 56, fontSize: fontSize.small + 2, color: colors.text },
  send: { width: 56, height: 52, borderRadius: radius.md - 2, backgroundColor: colors.leaf, alignItems: 'center', justifyContent: 'center' },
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
  matchPlus: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  matchText: { fontSize: fontSize.small + 2, fontWeight: '700', color: colors.text, flex: 1 },
  newBills: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  newBill: {
    minHeight: 56,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    justifyContent: 'center',
  },
  newBillText: { fontSize: fontSize.small, fontWeight: '800', color: colors.text },
  clearAll: {
    minHeight: 56,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    borderWidth: 2,
    borderColor: colors.danger,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clearAllArmed: { backgroundColor: colors.danger },
  clearAllText: { fontSize: fontSize.small, fontWeight: '800', color: colors.danger },
  clearAllTextArmed: { color: '#FFFFFF' },
});
