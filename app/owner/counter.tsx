// F1 owner counter (task 2B): bills 1-5, voice/typed intents, "?" lines with choice chips.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import type { Intent, IntentOf } from '@shared/contracts/intents.ts';
import type { Language, OpenBill, BillNo, CatalogueItem } from '@shared/contracts/types.ts';
import type { VoiceResponse } from '@shared/contracts/voice.ts';

import { getCatalogue, markOrderReady, upsertAlias } from '@/lib/db';
import { useShopStock } from '@/lib/realtime';
import { invokeVoice, invokeVoiceAudio, ttsLanguage } from '@/lib/voice';
import { BILL_NOS, billTotalPaise, openBillNos, type CatalogueIndex } from '@/owner/applyIntents';
import { useBillStore } from '@/owner/billStore';
import { BriefingCard } from '@/owner/BriefingCard';
import { useBriefingStore } from '@/owner/briefingStore';
import { CloseBillSheet } from '@/owner/CloseBillSheet';
import { echoFor } from '@/owner/echo';
import { stockTag } from '@/owner/stock';
import { summariseIntents } from '@/owner/transcript';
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
import { TalkButton } from '@/voice/TalkButton';
import { createTts } from '@/voice/tts';

type Clarification = IntentOf<'ask_clarification'>;

export default function Counter() {
  const shop = useSession((s) => s.shop);
  const shopId = shop?.id ?? null;

  const bills = useBillStore((s) => s.bills);
  const active = useBillStore((s) => s.active);
  const canUndo = useBillStore((s) => s.history.length > 0);
  const store = useBillStore;

  const [catalogue, setCatalogue] = useState<CatalogueItem[]>([]);
  /** Live counts for the small "N left" tag on bill lines. */
  const { levels } = useShopStock(shopId);
  const [busy, setBusy] = useState(false);
  /** `summary` is the cleaned line built from the intents; `raw` is what speech-to-text wrote. */
  const [transcript, setTranscript] = useState<{ summary: string | null; raw: string } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [echo, setEcho] = useState<string | null>(null);
  const [clarifications, setClarifications] = useState<Clarification[]>([]);
  const [closing, setClosing] = useState<OpenBill | null>(null);
  const [query, setQuery] = useState('');
  const lang = useRef<Language>('en');
  const tts = useMemo(() => createTts(), []);

  const index = useMemo(() => new Map(catalogue.map((c) => [c.shop_product_id, c])), [catalogue]);
  /** Resolves to the loaded catalogue index. Voice replies wait on it: a reply that lands before the
   *  catalogue would otherwise have every item skipped as "unknown" (first utterance after load). */
  const catalogueReady = useRef<Promise<CatalogueIndex>>(Promise.resolve(new Map()));

  useEffect(() => {
    if (!shopId) return;
    let cancelled = false;
    const load = getCatalogue(shopId).then((rows) => {
      if (!cancelled) setCatalogue(rows);
      return new Map(rows.map((c) => [c.shop_product_id, c])) as CatalogueIndex;
    });
    catalogueReady.current = load;
    load.catch((e: unknown) => showToast(`Could not load items: ${(e as Error).message}`, 'error'));
    return () => {
      cancelled = true;
    };
  }, [shopId]);

  useEffect(() => () => tts.cancel(), [tts]);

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

  const openCloseSheet = useCallback((billNo: BillNo) => {
    const bill = store.getState().bills[billNo];
    if (bill && bill.lines.length > 0) setClosing({ ...bill, lines: bill.lines.map((l) => ({ ...l })) });
  }, [store]);

  /** Applies intents to the store and handles everything that is not a bill edit. */
  const applyBatch = useCallback(
    (intents: readonly Intent[], echoText: string | null, idx: CatalogueIndex = index) => {
      const prev = { bills: store.getState().bills, active: store.getState().active };
      const result = store.getState().applyIntents(intents, idx);
      setClarifications(result.clarifications);
      if (echoText !== null) {
        // One echo path: the server's localised text, shown and spoken as is.
        setEcho(echoText);
        if (echoText) tts.speak(echoText, lang.current);
      }
      for (const code of result.ordersReady) {
        markOrderReady({ p_order_code: code })
          .then(() => showToast(`Order ${code} marked ready`))
          .catch((e: unknown) => showToast(`Order ${code}: ${(e as Error).message}`, 'error'));
      }
      if (result.closeRequested !== null) openCloseSheet(result.closeRequested);
      return { prev, next: result.state };
    },
    [index, openCloseSheet, store, tts],
  );

  const handleResponse = useCallback(
    (resp: VoiceResponse, idx: CatalogueIndex) => {
      lang.current = ttsLanguage(resp.language);
      const { prev, next } = applyBatch(resp.intents, echoFor(resp), idx);
      setTranscript({ summary: summariseIntents(resp.intents, idx, prev, next), raw: resp.transcript });
    },
    [applyBatch],
  );

  const baseRequest = useCallback(() => {
    const s = store.getState();
    return {
      mode: 'owner' as const,
      shop_id: shopId ?? '',
      context: {
        active_bill: s.active,
        open_bills: openBillNos(s),
        bill_lines: openBillNos(s).map((n) => ({
          bill_no: n,
          lines: (s.bills[n]?.lines ?? []).map((l) => ({ shop_product_id: l.shop_product_id, name: l.name, qty: l.qty })),
        })),
      },
    };
  }, [shopId, store]);

  const run = useCallback(
    async (call: () => Promise<VoiceResponse>) => {
      if (!shopId) return;
      setBusy(true);
      try {
        const [resp, idx] = await Promise.all([call(), catalogueReady.current]);
        handleResponse(resp, idx);
      } catch (e) {
        // A timeout arrives here as "Didn't get that, say it again" (src/lib/voice.ts).
        showToast((e as Error).message || 'Voice failed. Try again or type.', 'error');
      } finally {
        setBusy(false);
      }
    },
    [handleResponse, shopId],
  );

  const onAudio = useCallback((wav: Blob) => run(() => invokeVoiceAudio(wav, baseRequest())), [run, baseRequest]);
  const onText = useCallback((text: string) => run(() => invokeVoice({ ...baseRequest(), text })), [run, baseRequest]);

  const pickForLine = (billNo: BillNo, lineId: string, spoken: string | undefined, choiceId: string) => {
    const item = index.get(choiceId);
    if (!item) return;
    store.getState().replaceLine(billNo, lineId, item);
    if (spoken) {
      upsertAlias({ p_phrase: spoken, p_language: lang.current, p_product_id: item.product_id }).catch((e: unknown) =>
        showToast(`Could not save "${spoken}": ${(e as Error).message}`, 'error'),
      );
    }
  };

  const pickForClarification = (c: Clarification, i: number, choiceId: string) => {
    const item = index.get(choiceId);
    if (!item) return;
    const qty = c.qty ?? 1;
    const intent: Intent =
      c.then === 'set_qty'
        ? { type: 'set_qty', ...(c.bill_no ? { bill_no: c.bill_no } : {}), shop_product_id: choiceId, qty }
        : {
            type: 'add_items',
            ...(c.bill_no ? { bill_no: c.bill_no } : {}),
            items: [{ shop_product_id: choiceId, qty, unit: item.unit, spoken: c.spoken_phrase, confidence: 1 }],
          };
    setClarifications((cs) => cs.filter((_, j) => j !== i));
    applyBatch([intent], null);
  };

  const addFromSearch = (item: CatalogueItem) => {
    applyBatch(
      [{ type: 'add_items', items: [{ shop_product_id: item.shop_product_id, qty: 1, unit: item.unit, spoken: item.name, confidence: 1 }] }],
      null,
    );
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
    setClarifications([]);
    setTranscript(null);
    setEcho(null);
    showToast('All bills cleared');
  };
  const billTint = activeBill ? billColors[activeBill.bill_no] : null;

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
                    else applyBatch([{ type: 'switch_bill', bill_no: n }], null);
                  }}
                />
              </View>
            ))}
          </View>
        </View>

        {transcript ? (
          <FadeIn key={`t-${transcript.summary}-${transcript.raw}`}>
            <View style={styles.bubble}>
              <View style={styles.bubbleIcon}>
                <Icon name="mic" size={18} color={colors.textMuted} />
              </View>
              <View style={styles.bubbleText}>
                {transcript.summary ? (
                  <Text style={styles.heard} testID="heard-summary">
                    {transcript.summary}
                  </Text>
                ) : null}
                {transcript.raw ? (
                  <Text style={styles.transcript} testID="heard-raw">
                    “{transcript.raw}”
                  </Text>
                ) : null}
              </View>
            </View>
          </FadeIn>
        ) : null}
        {echo ? (
          <FadeIn key={`e-${echo}`}>
            <View style={styles.echoBox}>
              <View style={styles.echoIcon}>
                <Icon name="check" size={20} color="#FFFFFF" strokeWidth={3.5} />
              </View>
              <Text style={styles.echo}>{echo}</Text>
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
            <View style={styles.clarify}>
              <View style={styles.clarifyHead}>
                <Icon name="help" size={24} color={colors.warn} />
                <Text style={styles.clarifyQ}>{c.question}</Text>
              </View>
              <ChoiceChips
                options={c.options.map((o) => ({ id: o.shop_product_id, label: o.label }))}
                onSelect={(id) => pickForClarification(c, i, id)}
              />
            </View>
          </FadeIn>
        ))}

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

      <View style={[styles.dock, shadow.lg]}>
        <View style={styles.actions}>
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel="Undo"
            accessibilityState={{ disabled: !canUndo }}
            disabled={!canUndo}
            onPress={() => store.getState().undo()}
            style={[styles.undo, !canUndo && styles.off]}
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
          />
        </View>
        <TalkButton
          onAudio={onAudio}
          onText={onText}
          onPressStart={() => {
            tts.cancel();
            useBriefingStore.getState().stop();
          }}
          busy={busy}
          disabled={!shopId}
          prewarm
          compact
        />
      </View>

      {closing && shop ? (
        <CloseBillSheet
          visible
          bill={closing}
          shop={{ id: shop.id, name: shop.name, upi_vpa: shop.upi_vpa }}
          close={() => store.getState().closeBill(closing.bill_no)}
          onClosed={() => setClarifications([])}
          onPaid={(mode) => {
            showToast(`Bill ${closing.bill_no} paid (${mode})`);
            setClosing(null);
          }}
          onDismiss={() => setClosing(null)}
        />
      ) : null}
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
  echo: { fontSize: fontSize.base, fontWeight: '800', color: colors.leaf, flex: 1 },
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
  dock: {
    padding: space.sm + 4,
    gap: space.sm,
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.lg + 4,
    borderTopRightRadius: radius.lg + 4,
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
