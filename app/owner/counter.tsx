// Owner counter, simplified for a first-time shopkeeper (round 3 finale, stage 3), laid out after
// the Dec 2026 mobile and desktop mockups.
// Phone: briefing row, the one feedback line with Undo, open-bill switcher + "Add item", the active
// bill (each line a card with a − / + stepper) and "Close Bill N · ₹X". The talk button lives in the
// owner layout's dock.
// Desktop (≥ DESKTOP_MIN_WIDTH): the bill as a table on the left; feedback, briefing and today's
// recent bills on the right. Item search sits in the owner top bar.
// Voice runs in src/owner/ownerVoice.ts; this screen shows its results and keeps the tap paths.
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { useFocusEffect } from 'expo-router';

import type { BillLine, BillNo, Language, OpenBill } from '@shared/contracts/types.ts';
import { formatINR } from '@shared/money.ts';

import { upsertAlias } from '@/lib/db';
import { type MsgKey, useT } from '@/lib/i18n';
import { useShopStock } from '@/lib/realtime';
import { BILL_NOS, billTotalPaise } from '@/owner/applyIntents';
import { useBillStore } from '@/owner/billStore';
import { BriefingCard } from '@/owner/BriefingCard';
import { selectPlayedToday, useBriefingStore } from '@/owner/briefingStore';
import { useOwnerCatalogue } from '@/owner/catalogueStore';
import { useCloseFlow } from '@/owner/closeFlow';
import { ItemSearch } from '@/owner/ItemSearch';
import { maybeAutoStart, useHandsFree } from '@/owner/handsFree';
import { useOwnerUi } from '@/owner/ownerUi';
import { applyTapIntents, useOwnerVoice } from '@/owner/ownerVoice';
import { stockTag } from '@/owner/stock';
import { paymentLabel, useToday } from '@/owner/todayStore';
import { RECEIVE_QTY_CHOICES } from '@/owner/voiceActions';
import { useSession } from '@/session';
import {
  BigButton,
  billColors,
  ChoiceChips,
  colors,
  DESKTOP_MIN_WIDTH,
  FadeIn,
  fonts,
  fontSize,
  Icon,
  LINE_TABLE_COLUMNS,
  LineItemRow,
  MoneyText,
  PressableScale,
  radius,
  shadow,
  showToast,
  space,
} from '@/ui';

/** What to say, in the owner's language only (i18n keys). */
const EXAMPLES: MsgKey[] = ['counter.ex1', 'counter.ex2', 'counter.ex3'];

/** − / + step: one pack, or a quarter kilo / litre of a loose good. */
function qtyStep(line: BillLine): number {
  if (line.unit === 'pcs') return 1;
  if (line.unit === 'g' || line.unit === 'ml') return 50;
  return 0.25;
}
const round3 = (n: number) => Math.round(n * 1000) / 1000;

export default function Counter() {
  const shop = useSession((s) => s.shop);
  const shopId = shop?.id ?? null;
  const firstLanguage: Language = shop?.languages[0] ?? 'en';
  const t = useT();
  const desktop = useWindowDimensions().width >= DESKTOP_MIN_WIDTH;

  const bills = useBillStore((s) => s.bills);
  const active = useBillStore((s) => s.active);
  const canUndoBills = useBillStore((s) => s.history.length > 0);
  const store = useBillStore;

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
  const [adding, setAdding] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [typed, setTyped] = useState('');

  // Briefing on the phone: a folded card (tap to read) until it has been played once today or a bill
  // is open, then one "Today's briefing ▶" row. On the desktop it is a card in the right column.
  const playedToday = useBriefingStore(selectPlayedToday);
  const [briefingOpen, setBriefingOpen] = useState(false);

  // Every reply brings the feedback line and the bill back into view.
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const feedbackKey = feedback?.key;
  useEffect(() => {
    if (feedbackKey !== undefined) scrollRef.current?.scrollTo({ y: 0, animated: true });
  }, [feedbackKey]);

  // Settings: "Start hands-free when I open the counter" (off by default). Runs once the session
  // is mounted (controls set) and again each time the counter is opened.
  const handsFreeReady = useHandsFree((s) => s.controls !== null);
  useFocusEffect(
    useCallback(() => {
      if (handsFreeReady) void maybeAutoStart();
    }, [handsFreeReady]),
  );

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

  const pickForLine = (
    billNo: BillNo,
    lineId: string,
    spoken: string | undefined,
    choiceId: string,
  ) => {
    const item = index.get(choiceId);
    if (!item) return;
    store.getState().replaceLine(billNo, lineId, item);
    if (spoken) {
      upsertAlias({
        p_phrase: spoken,
        p_language: firstLanguage,
        p_product_id: item.product_id,
      }).catch((e: unknown) =>
        showToast(t('counter.aliasFailed', { phrase: spoken, error: (e as Error).message }), 'error'),
      );
    }
  };

  const stepLine = (bill: OpenBill, line: BillLine, dir: 1 | -1) =>
    applyTapIntents([
      {
        type: 'set_qty',
        bill_no: bill.bill_no,
        shop_product_id: line.shop_product_id,
        qty: round3(line.qty + dir * qtyStep(line)),
      },
    ]);
  const removeLine = (bill: OpenBill, line: BillLine) =>
    applyTapIntents([{ type: 'remove_item', bill_no: bill.bill_no, target: line.line_id }]);

  const sendTyped = () => {
    const v = typed.trim();
    if (!v || busy) return;
    setTyped('');
    void voice().sendText(v);
  };

  /** Rehearsal reset. Two taps so a stray touch cannot wipe the counter. */
  const clearAllBills = () => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setConfirmClear(false);
    store.getState().clearAll();
    voice().clear();
    showToast(t('counter.cleared'));
  };

  const canUndo = voiceUndo !== null || canUndoBills;
  const undo = () => {
    if (voiceUndo) void voice().runUndo();
    else store.getState().undo();
  };
  const readingImage = useOwnerVoice((s) => s.readingImage);
  const feedbackText = busy
    ? readingImage
      ? t('scan.reading')
      : t('common.thinking')
    : (feedback?.text ?? (heard?.summary || t('counter.holdAndSpeak')));

  // ---------------------------------------------------------------------------------------------
  // Pieces shared by both layouts
  // ---------------------------------------------------------------------------------------------
  const feedbackBanner = (
    <View
      style={[
        styles.feedback,
        feedback?.kind === 'error' && styles.feedbackError,
        feedback?.kind === 'ask' && styles.feedbackAsk,
      ]}
      testID="feedback"
      accessibilityLiveRegion="polite"
    >
      <Icon
        name={
          feedback?.kind === 'error'
            ? 'alert'
            : feedback?.kind === 'ask'
              ? 'help'
              : busy
                ? 'sparkle'
                : 'checkCircle'
        }
        size={26}
        color={
          feedback?.kind === 'error'
            ? colors.danger
            : feedback?.kind === 'ask'
              ? colors.warn
              : colors.secondary
        }
        strokeWidth={2.5}
      />
      <View style={styles.flex}>
        <Text style={styles.feedbackText} testID="feedback-text">
          {feedbackText}
        </Text>
        {stockLines.map((l) => (
          <Text
            key={l.shop_product_id}
            style={styles.stockLine}
            testID={`stock-line-${l.shop_product_id}`}
          >
            {l.text}
          </Text>
        ))}
      </View>
      {canUndo ? (
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={t('common.undo')}
          onPress={undo}
          style={styles.undo}
          testID="undo"
        >
          <Icon name="undo" size={20} color={colors.text} strokeWidth={2.5} />
          <Text style={styles.undoText}>{t('common.undo')}</Text>
        </PressableScale>
      ) : null}
    </View>
  );

  const prompts = (
    <>
      {clarifications.map((c, i) => (
        <FadeIn key={`${c.question}-${i}`}>
          <View style={styles.clarify} testID={`clarify-${i}`}>
            <Text style={styles.clarifyQ}>{c.question}</Text>
            <ChoiceChips
              options={c.options.map((o) => ({ id: o.shop_product_id, label: o.label }))}
              onSelect={(id) => void voice().pickChip(i, id)}
            />
          </View>
        </FadeIn>
      ))}
      {qtyPrompt ? (
        <View style={styles.clarify} testID="qty-prompt">
          <Text style={styles.clarifyQ}>{t('counter.howMany', { name: qtyPrompt.label })}</Text>
          <ChoiceChips
            options={RECEIVE_QTY_CHOICES.map((q) => ({ id: String(q), label: `+${q}` }))}
            onSelect={(id) => void voice().pickQty(Number(id))}
          />
        </View>
      ) : null}
    </>
  );

  const switcher = (
    <View style={styles.switcher} accessibilityRole="tablist" testID="bill-badges">
      {openNos.map((n) => {
        const on = n === active;
        return (
          <PressableScale
            key={n}
            accessibilityRole="tab"
            accessibilityLabel={`${t('common.billNo', { n })}, ${billColors[n].name}`}
            accessibilityState={{ selected: on }}
            onPress={() => store.getState().setActive(n)}
            to={0.96}
            style={[styles.tab, on && [styles.tabOn, shadow.sm]]}
            testID={`bill-tab-${n}`}
          >
            <View style={[styles.tabDot, { backgroundColor: billColors[n].bg }]} />
            <Text style={[styles.tabText, on && styles.tabTextOn]} numberOfLines={1}>
              {t('common.billNo', { n })}
              {desktop ? ` · ${formatINR(billTotalPaise(bills[n]))}` : ''}
            </Text>
          </PressableScale>
        );
      })}
      {freeNos.length > 0 ? (
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={t('counter.startBill', { n: freeNos[0] })}
          onPress={() => applyTapIntents([{ type: 'switch_bill', bill_no: freeNos[0] }])}
          to={0.96}
          style={styles.tab}
          testID={`new-bill-${freeNos[0]}`}
        >
          <Icon name="plus" size={20} color={colors.textMuted} strokeWidth={2.5} />
          <Text style={styles.tabText}>{desktop ? t('counter.newBill') : t('counter.new')}</Text>
        </PressableScale>
      ) : null}
    </View>
  );

  const billTint = activeBill ? billColors[activeBill.bill_no] : null;
  const headColor = billTint?.fg ?? colors.text;
  const itemCount = activeBill?.lines.length ?? 0;

  const billCard = (
    <View style={[styles.bill, shadow.md]} testID="active-bill">
      <View
        style={[
          styles.billHead,
          desktop && styles.billHeadWide,
          billTint ? { backgroundColor: billTint.bg } : styles.billHeadIdle,
        ]}
      >
        <View style={styles.billHeadLeft}>
          <Icon name="receipt" size={desktop ? 30 : 26} color={headColor} strokeWidth={2.25} />
          <View style={styles.flex}>
            <Text style={[styles.billTitle, { color: headColor }]} testID="active-bill-no">
              {activeBill ? t('common.billNo', { n: activeBill.bill_no }) : t('common.bill')}
            </Text>
            {desktop ? (
              <Text style={[styles.billSub, { color: headColor }]}>
                {activeBill
                  ? t('counter.openBill', {
                      items: t.n('common.item1', 'common.itemN', itemCount),
                    })
                  : t('counter.noBillOpen')}
              </Text>
            ) : null}
          </View>
        </View>
        <View style={styles.billHeadRight}>
          {desktop ? <Text style={[styles.billSub, { color: headColor }]}>{t('counter.totalDue')}</Text> : null}
          <MoneyText
            paise={activeTotal}
            total
            style={[styles.billTotal, desktop && styles.billTotalWide, { color: headColor }]}
          />
        </View>
      </View>

      {!hasLines ? (
        <View style={[styles.examples, desktop && styles.examplesWide]} testID="examples">
          <Text style={styles.examplesHead}>{t('counter.holdAndSay')}</Text>
          {EXAMPLES.map((key) => (
            <View key={key} style={styles.example}>
              <Text style={styles.exampleSaid}>“{t(key)}”</Text>
            </View>
          ))}
        </View>
      ) : null}

      {hasLines && desktop ? (
        <View style={styles.tableHead}>
          <Text style={[styles.th, { flex: LINE_TABLE_COLUMNS.item }]}>{t('counter.colItem')}</Text>
          <Text style={[styles.th, styles.thRight, { flex: LINE_TABLE_COLUMNS.rate }]}>
            {t('counter.colRate')}
          </Text>
          <Text style={[styles.th, styles.thCenter, { flex: LINE_TABLE_COLUMNS.qty }]}>
            {t('counter.colQty')}
          </Text>
          <Text style={[styles.th, styles.thRight, { flex: LINE_TABLE_COLUMNS.amount }]}>
            {t('counter.colAmount')}
          </Text>
        </View>
      ) : null}

      {hasLines && activeBill ? (
        <View style={desktop ? undefined : styles.lines}>
          {activeBill.lines.map((l) => (
            <View
              key={l.line_id}
              style={[styles.lineWrap, desktop && l.uncertain && styles.lineWrapWide]}
            >
              <LineItemRow
                testID={`line-${l.shop_product_id}`}
                layout={desktop ? 'table' : 'card'}
                name={l.name}
                qty={l.qty}
                unit={l.unit}
                ratePaise={l.rate_paise}
                amountPaise={l.amount_paise}
                uncertain={l.uncertain}
                stockTag={stockTag(levels[l.shop_product_id] ?? index.get(l.shop_product_id))}
                onIncrease={() => stepLine(activeBill, l, 1)}
                onDecrease={() => stepLine(activeBill, l, -1)}
                onRemove={() => removeLine(activeBill, l)}
                canDecrease={round3(l.qty - qtyStep(l)) > 0}
              />
              {l.uncertain && l.choices && l.choices.length > 0 ? (
                <View style={desktop ? styles.chipsWide : undefined}>
                  <ChoiceChips
                    options={l.choices.map((c) => ({ id: c.shop_product_id, label: c.label }))}
                    selectedId={l.shop_product_id}
                    onSelect={(id) => pickForLine(activeBill.bill_no, l.line_id, l.spoken, id)}
                  />
                </View>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}

      {hasLines && active ? (
        <View style={[styles.billFoot, desktop && styles.billFootWide]}>
          <BigButton
            label={t('counter.closeBill', { n: active, total: formatINR(activeTotal) })}
            icon="checkCircle"
            variant="success"
            onPress={() => openCloseSheet(active)}
            testID="close-active-bill"
            style={desktop ? styles.closeWide : undefined}
          />
        </View>
      ) : null}
    </View>
  );

  const moreBlock = (
    <>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={more ? t('common.less') : t('common.more')}
        accessibilityState={{ expanded: more }}
        onPress={() => setMore((m) => !m)}
        style={styles.moreToggle}
        testID="counter-more"
      >
        <Text style={styles.moreText}>{more ? t('common.less') : t('common.more')}</Text>
        <View style={more ? styles.chevronOpen : undefined}>
          <Icon name="chevronRight" size={20} color={colors.textMuted} />
        </View>
      </PressableScale>

      {more ? (
        <View style={styles.more} testID="more-panel">
          {heard?.raw ? (
            <Text style={styles.raw} testID="heard-raw">
              {t('counter.heard', { text: heard.raw })}
            </Text>
          ) : null}
          <View style={[styles.inputRow, shadow.sm]}>
            <TextInput
              value={typed}
              onChangeText={setTyped}
              onSubmitEditing={sendTyped}
              placeholder={t('counter.typePlaceholder')}
              placeholderTextColor={colors.textMuted}
              style={styles.input}
              returnKeyType="send"
              editable={!busy}
              accessibilityLabel={t('counter.typeA11y')}
              testID="typed-input"
            />
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={t('common.send')}
              onPress={sendTyped}
              style={styles.send}
              testID="typed-send"
            >
              <Icon name="send" size={22} color={colors.onPrimary} strokeWidth={2.5} />
            </PressableScale>
          </View>
          <BigButton
            label={t('counter.scanItem')}
            icon="camera"
            variant="secondary"
            size="compact"
            onPress={() => useOwnerUi.getState().openScan()}
            testID="counter-scan-item"
          />
          {openNos.length > 0 ? (
            <PressableScale
              testID="clear-all-bills"
              accessibilityRole="button"
              accessibilityLabel={t('counter.clearAll')}
              onPress={clearAllBills}
              style={[styles.clearAll, confirmClear && styles.clearAllArmed]}
            >
              <Text style={[styles.clearAllText, confirmClear && styles.clearAllTextArmed]}>
                {confirmClear ? t('counter.clearAllConfirm') : t('counter.clearAll')}
              </Text>
            </PressableScale>
          ) : null}
        </View>
      ) : null}
    </>
  );

  // ---------------------------------------------------------------------------------------------
  // Desktop: bill on the left, feedback / briefing / recent bills on the right
  // ---------------------------------------------------------------------------------------------
  if (desktop) {
    return (
      <ScrollView
        ref={scrollRef}
        style={styles.root}
        contentContainerStyle={styles.scrollWide}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.colMain}>
          <View style={styles.switcherRow}>
            {switcher}
            {activeBill ? (
              <Text style={styles.muted}>
                {t.n('counter.lineItems1', 'counter.lineItemsN', itemCount)}
              </Text>
            ) : null}
          </View>
          {prompts}
          {billCard}
          {moreBlock}
        </View>
        <View style={styles.colSide}>
          {feedbackBanner}
          {shopId ? (
            <BriefingCard
              shopId={shopId}
              open={briefingOpen}
              onToggle={() => setBriefingOpen((o) => !o)}
            />
          ) : null}
          <RecentBills />
        </View>
      </ScrollView>
    );
  }

  // ---------------------------------------------------------------------------------------------
  // Phone
  // ---------------------------------------------------------------------------------------------
  return (
    <ScrollView
      ref={scrollRef}
      style={styles.root}
      contentContainerStyle={styles.scroll}
      keyboardShouldPersistTaps="handled"
    >
      {shopId ? (
        playedToday || openNos.length > 0 ? (
          <BriefingCard shopId={shopId} open={false} onToggle={() => {}} row />
        ) : (
          <BriefingCard
            shopId={shopId}
            open={briefingOpen}
            onToggle={() => setBriefingOpen((o) => !o)}
          />
        )
      ) : null}

      {feedbackBanner}
      {prompts}

      <View style={styles.switcherRow}>
        {switcher}
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={t('counter.addItem')}
          accessibilityState={{ expanded: adding }}
          onPress={() => setAdding((a) => !a)}
          style={[styles.addBtn, adding && styles.addBtnOn]}
          testID="add-item"
        >
          <Icon
            name={adding ? 'x' : 'cart'}
            size={20}
            color={colors.primaryDark}
            strokeWidth={2.5}
          />
          <Text style={styles.addText}>{adding ? t('common.done') : t('counter.addItem')}</Text>
        </PressableScale>
      </View>
      {adding ? <ItemSearch variant="panel" autoFocus /> : null}

      {billCard}
      {moreBlock}
    </ScrollView>
  );
}

/** Desktop right column: today's closed bills, newest first. */
function RecentBills() {
  const bills = useToday((s) => s.bills);
  const loaded = useToday((s) => s.loaded);
  const recent = bills.slice(0, 5);
  const t = useT();
  return (
    <View style={[styles.card, shadow.sm]} testID="recent-bills">
      <Text style={styles.cardTitle}>{t('counter.recentBills')}</Text>
      {!loaded ? (
        <Text style={styles.muted}>{t('common.loading')}</Text>
      ) : recent.length === 0 ? (
        <Text style={styles.muted}>{t('counter.noBillsToday')}</Text>
      ) : (
        recent.map((b, i) => (
          <View key={b.id} style={[styles.recentRow, i > 0 && styles.recentRowRule]}>
            <View style={styles.flex}>
              <Text style={styles.recentTitle}>{t('common.billNo', { n: b.bill_no })}</Text>
              <Text style={styles.muted}>
                {t.n('common.item1', 'common.itemN', b.item_count)} ·{' '}
                {paymentLabel(b.payment_mode)} ·{' '}
                {new Date(b.created_at).toLocaleTimeString('en-IN', {
                  hour: 'numeric',
                  minute: '2-digit',
                })}
              </Text>
            </View>
            <Text style={styles.recentAmount}>{formatINR(b.total_paise)}</Text>
          </View>
        ))
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  scroll: {
    padding: space.md,
    gap: space.md,
    paddingBottom: space.xl,
    width: '100%',
    maxWidth: 900,
    alignSelf: 'center',
  },
  scrollWide: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.lg,
    padding: space.lg,
    paddingBottom: space.xl,
  },
  colMain: { flex: 8, minWidth: 0, gap: space.md },
  colSide: { flex: 4, minWidth: 0, gap: space.md },
  flex: { flex: 1, minWidth: 0 },
  muted: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '500',
    color: colors.textMuted,
  },

  feedback: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm + 4,
    minHeight: 72,
    padding: space.sm + 4,
    paddingLeft: space.md,
    borderRadius: radius.lg,
    backgroundColor: colors.mint,
    borderWidth: 1,
    borderColor: colors.border,
  },
  feedbackError: { backgroundColor: colors.dangerSoft, borderColor: '#FFB4AB' },
  feedbackAsk: { backgroundColor: colors.warnBg, borderColor: '#FFDBC8' },
  feedbackText: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    lineHeight: 30,
    fontWeight: '600',
    color: colors.onMint,
  },
  stockLine: {
    fontFamily: fonts.body,
    fontSize: fontSize.small + 2,
    fontWeight: '700',
    color: colors.text,
    marginTop: 2,
  },
  undo: {
    flexDirection: 'row',
    gap: space.xs,
    minHeight: 56,
    paddingHorizontal: space.sm + 4,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  undoText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.text,
  },

  clarify: {
    gap: space.sm,
    padding: space.md,
    backgroundColor: colors.warnBg,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: '#FFDBC8',
  },
  clarifyQ: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '700',
    color: colors.text,
  },

  switcherRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
    flexWrap: 'wrap',
  },
  switcher: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.xs,
    padding: space.xs,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
  },
  tab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    // 56 px: bill tabs are tapped mid-rush (phone fix, round 4).
    minHeight: 56,
    paddingHorizontal: space.md,
    borderRadius: radius.sm,
  },
  tabOn: { backgroundColor: colors.surface },
  tabDot: { width: 12, height: 12, borderRadius: 6 },
  tabText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.textMuted,
    fontVariant: ['tabular-nums'],
  },
  tabTextOn: { color: colors.primaryDark, fontWeight: '700' },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    minHeight: 56,
    paddingHorizontal: space.md,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  addBtnOn: { backgroundColor: colors.surfaceVariant },
  addText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.text,
  },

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
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm + 4,
  },
  billHeadWide: { paddingHorizontal: space.lg, paddingVertical: space.md },
  billHeadIdle: { backgroundColor: colors.surfaceAlt },
  billHeadLeft: { flexDirection: 'row', alignItems: 'center', gap: space.sm + 4, flexShrink: 1 },
  billHeadRight: { alignItems: 'flex-end' },
  billTitle: { fontFamily: fonts.body, fontSize: fontSize.large, fontWeight: '700' },
  billSub: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '600', opacity: 0.92 },
  billTotal: { fontFamily: fonts.display, fontWeight: '400', fontSize: fontSize.total - 4 },
  billTotalWide: { fontSize: fontSize.total + 4, lineHeight: fontSize.total + 12 },
  tableHead: {
    flexDirection: 'row',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm + 2,
    backgroundColor: colors.surfaceAlt,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  th: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.textMuted,
  },
  thRight: { textAlign: 'right' },
  thCenter: { textAlign: 'center' },
  lines: { padding: space.md, gap: space.sm + 4 },
  lineWrap: { gap: space.sm },
  lineWrapWide: { padding: space.sm },
  chipsWide: { paddingHorizontal: space.lg, paddingBottom: space.sm },
  billFoot: { padding: space.md, paddingTop: 0 },
  billFootWide: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    paddingTop: space.md,
    backgroundColor: colors.surfaceAlt,
  },
  closeWide: { minWidth: 360 },
  examples: { gap: space.sm, padding: space.md },
  examplesWide: { paddingHorizontal: space.lg, paddingVertical: space.lg },
  examplesHead: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.textMuted,
  },
  example: { gap: 2, paddingVertical: space.xs },
  exampleSaid: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '700',
    color: colors.primaryDark,
  },
  exampleEn: { fontFamily: fonts.body, fontSize: fontSize.small, color: colors.textMuted },

  card: {
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.md,
    gap: space.sm,
  },
  cardTitle: {
    fontFamily: fonts.body,
    fontSize: fontSize.small + 2,
    fontWeight: '700',
    color: colors.text,
    paddingBottom: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  recentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingVertical: space.sm,
  },
  recentRowRule: { borderTopWidth: 1, borderTopColor: colors.surfaceMuted },
  recentTitle: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.text,
  },
  recentAmount: {
    fontFamily: fonts.body,
    fontSize: fontSize.small + 2,
    fontWeight: '700',
    color: colors.text,
    fontVariant: ['tabular-nums'],
  },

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
  moreText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.textMuted,
  },
  chevronOpen: { transform: [{ rotate: '90deg' }] },
  more: { gap: space.sm + 4 },
  raw: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    color: colors.textMuted,
    fontStyle: 'italic',
  },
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
  input: {
    fontFamily: fonts.body,
    flex: 1,
    minWidth: 0,
    minHeight: 56,
    fontSize: fontSize.small + 2,
    color: colors.text,
  },
  send: {
    width: 56,
    height: 52,
    borderRadius: radius.sm,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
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
  clearAllText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.danger,
  },
  clearAllTextArmed: { color: colors.onDanger },
});
