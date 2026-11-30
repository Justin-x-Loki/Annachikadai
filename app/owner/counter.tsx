// F1 owner counter (task 2B): bills 1-5, voice/typed intents, "?" lines with choice chips.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import type { Intent, IntentOf } from '@shared/contracts/intents.ts';
import type { Language, OpenBill, BillNo, CatalogueItem } from '@shared/contracts/types.ts';
import type { VoiceResponse } from '@shared/contracts/voice.ts';

import { getCatalogue, markOrderReady, upsertAlias } from '@/lib/db';
import { invokeVoice, invokeVoiceAudio, ttsLanguage } from '@/lib/voice';
import { BILL_NOS, billTotalPaise, openBillNos, type CatalogueIndex } from '@/owner/applyIntents';
import { useBillStore } from '@/owner/billStore';
import { CloseBillSheet } from '@/owner/CloseBillSheet';
import { buildEcho } from '@/owner/echo';
import { useSession } from '@/session';
import {
  BigButton,
  BillBadge,
  ChoiceChips,
  colors,
  fontSize,
  LineItemRow,
  MoneyText,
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
  const [busy, setBusy] = useState(false);
  const [transcript, setTranscript] = useState<string | null>(null);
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

  const activeBill = active ? (bills[active] ?? null) : null;
  const activeTotal = billTotalPaise(activeBill ?? undefined);

  const openCloseSheet = useCallback((billNo: BillNo) => {
    const bill = store.getState().bills[billNo];
    if (bill && bill.lines.length > 0) setClosing({ ...bill, lines: bill.lines.map((l) => ({ ...l })) });
  }, [store]);

  /** Applies intents to the store and handles everything that is not a bill edit. */
  const applyBatch = useCallback(
    (intents: readonly Intent[], serverEcho: string | null, idx: CatalogueIndex = index) => {
      const prev = { bills: store.getState().bills, active: store.getState().active };
      const result = store.getState().applyIntents(intents, idx);
      setClarifications(result.clarifications);
      if (serverEcho !== null) {
        const text = buildEcho(prev, result, serverEcho);
        setEcho(text);
        if (text) tts.speak(text, lang.current);
      }
      for (const code of result.ordersReady) {
        markOrderReady({ p_order_code: code })
          .then(() => showToast(`Order ${code} marked ready`))
          .catch((e: unknown) => showToast(`Order ${code}: ${(e as Error).message}`, 'error'));
      }
      if (result.closeRequested !== null) openCloseSheet(result.closeRequested);
    },
    [index, openCloseSheet, store, tts],
  );

  const handleResponse = useCallback(
    (resp: VoiceResponse, idx: CatalogueIndex) => {
      lang.current = ttsLanguage(resp.language);
      setTranscript(resp.transcript);
      applyBatch(resp.intents, resp.echo_text, idx);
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

  return (
    <View style={styles.root}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <View style={styles.tabs}>
          {BILL_NOS.map((n) => (
            <View key={n} style={bills[n] ? undefined : styles.dim}>
              <BillBadge
                billNo={n}
                active={n === active}
                testID={`bill-tab-${n}`}
                onPress={() => {
                  if (bills[n]) store.getState().setActive(n);
                  else applyBatch([{ type: 'switch_bill', bill_no: n }], null);
                }}
              />
            </View>
          ))}
        </View>

        {transcript ? <Text style={styles.transcript}>“{transcript}”</Text> : null}
        {echo ? <Text style={styles.echo}>{echo}</Text> : null}

        {activeBill ? (
          <View style={styles.bill} testID="active-bill">
            <Text style={styles.billTitle}>Bill {activeBill.bill_no}</Text>
            {activeBill.lines.length === 0 ? (
              <Text style={styles.empty}>Say or type items to add them.</Text>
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
        ) : (
          <Text style={styles.empty}>No open bill. Hold the button and say “Bill 1, …”.</Text>
        )}

        {clarifications.map((c, i) => (
          <View key={`${c.question}-${i}`} style={styles.clarify}>
            <Text style={styles.clarifyQ}>{c.question}</Text>
            <ChoiceChips
              options={c.options.map((o) => ({ id: o.shop_product_id, label: o.label }))}
              onSelect={(id) => pickForClarification(c, i, id)}
            />
          </View>
        ))}

        <View style={styles.search}>
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search items to add"
            placeholderTextColor={colors.textMuted}
            style={styles.searchInput}
            accessibilityLabel="Search items"
          />
          {matches.map((m) => (
            <Pressable key={m.shop_product_id} accessibilityRole="button" onPress={() => addFromSearch(m)} style={styles.match}>
              <Text style={styles.matchText}>+ {m.name}</Text>
              <MoneyText paise={m.price_paise} />
            </Pressable>
          ))}
        </View>
      </ScrollView>

      <View style={styles.dock}>
        <View style={styles.actions}>
          <BigButton label="Undo" variant="secondary" disabled={!canUndo} onPress={() => store.getState().undo()} style={styles.flex} />
          <BigButton
            label={active ? `Close Bill ${active}` : 'Close'}
            disabled={!activeBill || activeBill.lines.length === 0}
            onPress={() => active && openCloseSheet(active)}
            style={styles.flex}
          />
        </View>
        <TalkButton onAudio={onAudio} onText={onText} busy={busy} disabled={!shopId} prewarm />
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
  scroll: { padding: space.md, gap: space.md, paddingBottom: space.xl },
  tabs: { flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' },
  dim: { opacity: 0.45 },
  transcript: { fontSize: fontSize.base, color: colors.textMuted, fontStyle: 'italic' },
  echo: { fontSize: fontSize.large, fontWeight: '700', color: colors.ok },
  bill: { gap: space.sm },
  billTitle: { fontSize: fontSize.title, fontWeight: '800', color: colors.text },
  lineWrap: { gap: space.sm },
  empty: { fontSize: fontSize.base, color: colors.textMuted },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingTop: space.sm },
  totalLabel: { fontSize: fontSize.large, fontWeight: '700', color: colors.text },
  clarify: { gap: space.sm, padding: space.md, backgroundColor: colors.warnBg, borderRadius: 12 },
  clarifyQ: { fontSize: fontSize.base, fontWeight: '700', color: colors.warn },
  search: { gap: space.sm },
  searchInput: {
    minHeight: 56,
    borderWidth: 2,
    borderColor: colors.border,
    borderRadius: 12,
    paddingHorizontal: space.md,
    fontSize: fontSize.base,
    color: colors.text,
  },
  match: {
    minHeight: 56,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: space.md,
    backgroundColor: colors.surface,
    borderRadius: 12,
  },
  matchText: { fontSize: fontSize.base, fontWeight: '600', color: colors.text, flexShrink: 1 },
  dock: { padding: space.md, gap: space.sm, borderTopWidth: 2, borderTopColor: colors.border, backgroundColor: colors.bg },
  actions: { flexDirection: 'row', gap: space.sm },
  flex: { flex: 1 },
});
