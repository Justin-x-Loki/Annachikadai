import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import type { Intent } from '@shared/contracts/intents.ts';
import type { CatalogueItem, Shop, StockBand } from '@shared/contracts/types.ts';
import type { StockAnswer, VoiceResponse } from '@shared/contracts/voice.ts';
import { stockBand } from '@shared/stock.ts';

import { AnswerCard, BandLabel } from '@/customer/AnswerCard';
import { useCart } from '@/customer/cartStore';
import { getCatalogue, getShop } from '@/lib/db';
import { useStockChannel } from '@/lib/realtime';
import { invokeVoice, invokeVoiceAudio, ttsLanguage } from '@/lib/voice';
import { ChoiceChips, BigButton, colors, fontSize, LineItemRow, MoneyText, radius, space } from '@/ui';
import { TalkButton } from '@/voice/TalkButton';
import { createTts } from '@/voice/tts';

type Clarification = Extract<Intent, { type: 'ask_clarification' }>;

export default function ShopScreen() {
  const { shopId } = useLocalSearchParams<{ shopId: string }>();
  const [shop, setShop] = useState<Shop | null>(null);
  const [catalogue, setCatalogue] = useState<CatalogueItem[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [answers, setAnswers] = useState<StockAnswer[]>([]);
  const [clarification, setClarification] = useState<Clarification | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [placing, setPlacing] = useState(false);
  const [placeError, setPlaceError] = useState<string | null>(null);

  const lines = useCart((s) => s.lines);
  const cart = useCart;
  const total = lines.reduce((s, l) => s + l.amount_paise, 0);
  const { bands: liveBands } = useStockChannel(shopId ?? null);
  const tts = useMemo(() => createTts(), []);

  useEffect(() => {
    if (!shopId) return;
    cart.getState().setShop(shopId);
    let cancelled = false;
    Promise.all([getShop(shopId), getCatalogue(shopId)])
      .then(([s, items]) => {
        if (cancelled) return;
        setShop(s);
        setCatalogue(items);
      })
      .catch(() => !cancelled && setLoadError('Could not load this shop. Please check your internet and try again.'));
    return () => {
      cancelled = true;
      tts.cancel();
    };
  }, [shopId, cart, tts]);

  const byId = useMemo(() => new Map((catalogue ?? []).map((c) => [c.shop_product_id, c])), [catalogue]);

  const bandOf = useCallback(
    (c: CatalogueItem): StockBand => liveBands[c.shop_product_id] ?? stockBand(c.stock, c.reorder_level),
    [liveBands],
  );

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const all = catalogue ?? [];
    const list = q
      ? all.filter((c) => `${c.name} ${c.brand ?? ''} ${c.category}`.toLowerCase().includes(q))
      : all;
    return list.slice(0, 60);
  }, [catalogue, search]);

  const addById = useCallback(
    (id: string) => {
      const item = byId.get(id);
      if (item) cart.getState().add(item, 1);
    },
    [byId, cart],
  );

  const handleResponse = useCallback(
    (res: VoiceResponse) => {
      setClarification(null);
      setAnswers([]);
      setMessage(res.transcript ? `"${res.transcript}"` : null);
      const store = cart.getState();
      store.applyIntents(res.intents, byId);
      let spokeAnswer = false;
      for (const intent of res.intents) {
        if (intent.type === 'ask_clarification') setClarification(intent);
        // Never auto-submit: open the confirm sheet if there is something to order.
        if (intent.type === 'place_order' && cart.getState().lines.length > 0) setConfirmOpen(true);
        if (intent.type === 'query_stock') spokeAnswer = true;
      }
      const sa = res.resolved?.stock_answers;
      if (sa && sa.length > 0) setAnswers(sa);
      if (res.echo_text && (spokeAnswer || res.intents.length > 0)) {
        tts.speak(res.echo_text, ttsLanguage(res.language));
      }
    },
    [byId, cart, tts],
  );

  const voiceBase = () => ({
    mode: 'customer' as const,
    shop_id: shopId,
    context: {
      open_bills: [],
      cart: cart.getState().lines.map((l) => ({ shop_product_id: l.shop_product_id, name: l.name, qty: l.qty })),
    },
  });

  const run = async (call: () => Promise<VoiceResponse>) => {
    setBusy(true);
    try {
      handleResponse(await call());
    } catch (e) {
      setMessage(e instanceof Error ? `Sorry, that did not work: ${e.message}` : 'Sorry, that did not work.');
    } finally {
      setBusy(false);
    }
  };

  const onAudio = (wav: Blob) => run(() => invokeVoiceAudio(wav, voiceBase()));
  const onText = (text: string) => run(() => invokeVoice({ ...voiceBase(), text }));

  const confirmOrder = async () => {
    setPlacing(true);
    setPlaceError(null);
    try {
      // Ask for notification permission at order time (web only, guarded).
      if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        try {
          await Notification.requestPermission();
        } catch {
          /* permission prompt unavailable: continue without notifications */
        }
      }
      const res = await cart.getState().placeOrder();
      setConfirmOpen(false);
      router.replace({ pathname: '/customer/order/[orderId]', params: { orderId: res.order_id } });
    } catch (e) {
      setPlaceError(e instanceof Error ? e.message : 'Could not place the order. Please try again.');
    } finally {
      setPlacing(false);
    }
  };

  if (loadError) {
    return (
      <View style={styles.center}>
        <Text style={styles.error}>{loadError}</Text>
      </View>
    );
  }
  if (!catalogue) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <Text style={styles.title} testID="shop-name">
          {shop?.name ?? 'Shop'}
        </Text>
        <TalkButton onAudio={onAudio} onText={onText} busy={busy} label="Hold to ask or order" />
        {message ? (
          <Text style={styles.message} testID="voice-message">
            {message}
          </Text>
        ) : null}

        {clarification ? (
          <View style={styles.block}>
            <Text style={styles.question}>{clarification.question}</Text>
            <ChoiceChips
              options={clarification.options.map((o) => ({ id: o.shop_product_id, label: o.label }))}
              onSelect={(id) => {
                addById(id);
                setClarification(null);
              }}
            />
          </View>
        ) : null}

        {answers.map((a) => (
          <AnswerCard key={a.shop_product_id} answer={a} liveBands={liveBands} onAdd={addById} />
        ))}

        <View style={styles.block}>
          <Text style={styles.section}>Your cart</Text>
          {lines.length === 0 ? <Text style={styles.muted}>Nothing yet. Say what you want or tap Add below.</Text> : null}
          {lines.map((l) => (
            <View key={l.line_id} style={styles.cartLine}>
              <View style={styles.flex}>
                <LineItemRow name={l.name} qty={l.qty} unit={l.unit} ratePaise={l.rate_paise} amountPaise={l.amount_paise} />
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Remove ${l.name}`}
                onPress={() => cart.getState().remove(l.shop_product_id)}
                style={styles.removeBtn}
              >
                <Text style={styles.removeText}>Remove</Text>
              </Pressable>
            </View>
          ))}
        </View>

        <View style={styles.block}>
          <Text style={styles.section}>All items</Text>
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search items"
            placeholderTextColor="#64748B"
            style={styles.search}
            testID="catalogue-search"
          />
          {shown.map((c) => {
            const band = bandOf(c);
            return (
              <View key={c.shop_product_id} style={styles.item} testID={`item-${c.shop_product_id}`}>
                <View style={styles.flex}>
                  <Text style={styles.itemName}>{c.name}</Text>
                  <View style={styles.itemMeta}>
                    <MoneyText paise={c.price_paise} />
                    <BandLabel band={band} />
                  </View>
                </View>
                <BigButton
                  label="Add"
                  variant="secondary"
                  disabled={band === 'out_of_stock'}
                  onPress={() => cart.getState().add(c, 1)}
                  style={styles.addBtn}
                />
              </View>
            );
          })}
          {shown.length === 0 ? <Text style={styles.muted}>No items found.</Text> : null}
        </View>
      </ScrollView>

      <View style={styles.bar}>
        <View>
          <Text style={styles.barLabel}>Total</Text>
          <MoneyText paise={total} total />
        </View>
        <BigButton
          label="Place order"
          disabled={lines.length === 0}
          onPress={() => {
            setPlaceError(null);
            setConfirmOpen(true);
          }}
          testID="place-order"
          style={styles.placeBtn}
        />
      </View>

      <Modal visible={confirmOpen} transparent animationType="slide" onRequestClose={() => setConfirmOpen(false)}>
        <View style={styles.backdrop}>
          <View style={styles.sheet} testID="confirm-sheet">
            <Text style={styles.title}>Confirm your order</Text>
            {lines.map((l) => (
              <LineItemRow key={l.line_id} name={l.name} qty={l.qty} unit={l.unit} ratePaise={l.rate_paise} amountPaise={l.amount_paise} />
            ))}
            <View style={styles.sheetTotal}>
              <Text style={styles.section}>Total</Text>
              <MoneyText paise={total} total />
            </View>
            <Text style={styles.muted}>Pay at the shop when you pick up.</Text>
            {placeError ? <Text style={styles.error}>{placeError}</Text> : null}
            <BigButton
              label={placing ? 'Placing…' : 'Confirm order'}
              disabled={placing || lines.length === 0}
              onPress={() => void confirmOrder()}
              testID="confirm-order"
            />
            <BigButton label="Back" variant="secondary" disabled={placing} onPress={() => setConfirmOpen(false)} />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  scroll: { padding: space.lg, gap: space.md, paddingBottom: space.xl },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.lg },
  flex: { flex: 1 },
  title: { fontSize: fontSize.large, fontWeight: '800', color: colors.text },
  section: { fontSize: fontSize.base, fontWeight: '800', color: colors.text },
  message: { fontSize: fontSize.base, color: colors.textMuted },
  muted: { fontSize: fontSize.small, color: colors.textMuted },
  error: { fontSize: fontSize.base, color: colors.danger, fontWeight: '700' },
  question: { fontSize: fontSize.base, fontWeight: '700', color: colors.text },
  block: { gap: space.sm },
  cartLine: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  removeBtn: { minHeight: 44, paddingHorizontal: space.sm, justifyContent: 'center' },
  removeText: { fontSize: fontSize.small, fontWeight: '800', color: colors.danger },
  search: {
    minHeight: 52,
    borderWidth: 2,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    fontSize: fontSize.base,
    color: colors.text,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.surface,
    paddingVertical: space.sm,
  },
  itemName: { fontSize: fontSize.base, fontWeight: '700', color: colors.text },
  itemMeta: { flexDirection: 'row', gap: space.md, alignItems: 'center' },
  addBtn: { minHeight: 48, paddingVertical: space.xs },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: space.md,
    borderTopWidth: 3,
    borderTopColor: colors.border,
    backgroundColor: colors.bg,
    gap: space.md,
  },
  barLabel: { fontSize: fontSize.small, color: colors.textMuted, fontWeight: '700' },
  placeBtn: { flex: 1 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: colors.bg,
    padding: space.lg,
    gap: space.sm,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    maxHeight: '90%',
  },
  sheetTotal: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
});
