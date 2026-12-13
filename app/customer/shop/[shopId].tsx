import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import type { Intent } from '@shared/contracts/intents.ts';
import type { CatalogueItem, Shop, StockBand } from '@shared/contracts/types.ts';
import type { StockAnswer, VoiceResponse } from '@shared/contracts/voice.ts';
import { indiaToday } from '@shared/lang/dates.ts';
import { freshStock, stockBand } from '@shared/stock.ts';

import { AnswerCard, BandLabel } from '@/customer/AnswerCard';
import { BuyAgainCard } from '@/customer/BuyAgainCard';
import { useCart } from '@/customer/cartStore';
import { getCatalogue, getShop } from '@/lib/db';
import { isRawError, logRawError, voiceCallErrorText } from '@/lib/errorText';
import { lineUnit, unitLabel } from '@/lib/lineQty';
import { useStockChannel } from '@/lib/realtime';
import { FestivalCard } from '@/customer/FestivalCard';
import { invokeVoice, invokeVoiceAudio, ttsLanguage } from '@/lib/voice';
import {
  BigButton,
  Card,
  ChoiceChips,
  colors,
  EmptyState,
  FadeIn,
  fontSize,
  Icon,
  LineItemRow,
  MoneyText,
  Pill,
  PressableScale,
  radius,
  SectionTitle,
  shadow,
  space,
  fonts,
  useTalkTexts,
  ms,
} from '@/ui';
import { TalkButton } from '@/voice/TalkButton';
import { createTts } from '@/voice/tts';
import { NearbyLine } from '@/customer/NearbyLine';
import { getUiLanguage, resolveCustomerLanguage, setUiLanguage, t as tr, useT } from '@/lib/i18n';

type Clarification = Extract<Intent, { type: 'ask_clarification' }>;

/** Items shown at a time in the list; "Show more" adds another page. */
const PAGE_SIZE = 60;

/** "3", "2.5": a stock count for "Only 3 pkt left". */
function formatCount(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10);
}

export default function ShopScreen() {
  const { shopId } = useLocalSearchParams<{ shopId: string }>();
  const [shop, setShop] = useState<Shop | null>(null);
  const [catalogue, setCatalogue] = useState<CatalogueItem[] | null>(null);
  /** When this list was loaded: the voice server must not answer from an older copy. */
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [answers, setAnswers] = useState<StockAnswer[]>([]);
  const [clarification, setClarification] = useState<Clarification | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [placing, setPlacing] = useState(false);
  const [placeError, setPlaceError] = useState<string | null>(null);
  const [availableOnly, setAvailableOnly] = useState(true);
  const [category, setCategory] = useState<string | null>(null);
  const [more, setMore] = useState<{ key: string; limit: number }>({ key: '', limit: PAGE_SIZE });
  const t = useT();
  const talkTexts = useTalkTexts();

  const lines = useCart((s) => s.lines);
  const cart = useCart;
  const total = lines.reduce((s, l) => s + l.amount_paise, 0);
  const { bands: liveBands, lowCounts } = useStockChannel(shopId ?? null);
  const tts = useMemo(() => createTts(), []);

  useEffect(() => {
    if (!shopId) return;
    cart.getState().setShop(shopId);
    let cancelled = false;
    const startedAt = Date.now();
    Promise.all([getShop(shopId), getCatalogue(shopId)])
      .then(([s, items]) => {
        if (cancelled) return;
        setShop(s);
        setCatalogue(items);
        setLoadedAt(startedAt);
        // No language chosen on this device yet: use the shop's first language.
        if (s) setUiLanguage(resolveCustomerLanguage(s.languages));
      })
      .catch(() => !cancelled && setLoadError(tr('cust.shopFailed')));
    return () => {
      cancelled = true;
      tts.cancel();
    };
  }, [shopId, cart, tts]);

  const byId = useMemo(
    () => new Map((catalogue ?? []).map((c) => [c.shop_product_id, c])),
    [catalogue],
  );

  const bandOf = useCallback(
    (c: CatalogueItem): StockBand =>
      liveBands[c.shop_product_id] ?? stockBand(freshStock(c, indiaToday()), c.reorder_level),
    [liveBands],
  );

  // A new search, category or filter starts the list from the first page again.
  const listKey = `${search}|${category ?? ''}|${availableOnly}`;
  const limit = more.key === listKey ? more.limit : PAGE_SIZE;

  const categories = useMemo(
    () => [...new Set((catalogue ?? []).map((c) => c.category).filter(Boolean))].sort(),
    [catalogue],
  );

  const availableCount = useMemo(
    () => (catalogue ?? []).filter((c) => bandOf(c) !== 'out_of_stock').length,
    [catalogue, bandOf],
  );

  /** "3 pkt" for every item running low: the count only then, never for plenty or none. */
  const lowLeft = useMemo(() => {
    const out: Record<string, string> = {};
    for (const c of catalogue ?? []) {
      if (bandOf(c) !== 'few_left') continue;
      const n = lowCounts[c.shop_product_id] ?? freshStock(c, indiaToday());
      if (n > 0) out[c.shop_product_id] = `${formatCount(n)} ${unitLabel(lineUnit(c), c.name)}`;
    }
    return out;
  }, [catalogue, bandOf, lowCounts]);

  // Search and category first; then available items only, or out-of-stock ones moved to the end.
  const { filtered, hiddenOut } = useMemo(() => {
    const q = search.trim().toLowerCase();
    const matches = (catalogue ?? []).filter(
      (c) =>
        (!category || c.category === category) &&
        (!q || `${c.name} ${c.brand ?? ''} ${c.category}`.toLowerCase().includes(q)),
    );
    const inStock = matches.filter((c) => bandOf(c) !== 'out_of_stock');
    const out = matches.filter((c) => bandOf(c) === 'out_of_stock');
    return availableOnly
      ? { filtered: inStock, hiddenOut: inStock.length === 0 && out.length > 0 }
      : { filtered: [...inStock, ...out], hiddenOut: false };
  }, [catalogue, search, category, availableOnly, bandOf]);

  const shown = filtered.slice(0, limit);

  const addById = useCallback(
    (id: string, qty = 1) => {
      const item = byId.get(id);
      if (item) cart.getState().add(item, qty);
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
        tts.speak(res.echo_text, res.reply_language ?? ttsLanguage(res.language));
      }
    },
    [byId, cart, tts],
  );

  const voiceBase = () => ({
    mode: 'customer' as const,
    shop_id: shopId,
    // Replies (text and voice) follow the language the customer picked, not the one spoken.
    ui_language: getUiLanguage(),
    context: {
      ...(loadedAt !== null ? { catalogue_changed_at: loadedAt } : {}),
      open_bills: [],
      cart: cart
        .getState()
        .lines.map((l) => ({ shop_product_id: l.shop_product_id, name: l.name, qty: l.qty })),
    },
  });

  const run = async (call: () => Promise<VoiceResponse>) => {
    setBusy(true);
    try {
      handleResponse(await call());
    } catch (e) {
      // Our own line in the customer's language; the server's text goes to the console only.
      setMessage(voiceCallErrorText(e));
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
      const raw = e instanceof Error ? e.message : '';
      if (isRawError(raw)) logRawError(raw);
      setPlaceError(raw && !isRawError(raw) ? raw : t('cust.placeFailed'));
    } finally {
      setPlacing(false);
    }
  };

  if (loadError) {
    return (
      <View style={styles.center}>
        <EmptyState icon="alert" title={t('cust.shopFailedTitle')} hint={loadError} />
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
      <Stack.Screen options={{ title: shop?.name ?? t('cust.shop') }} />
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <FadeIn>
          <View style={styles.shopRow}>
            <View style={styles.shopIcon}>
              <Icon name="store" size={30} color={colors.primary} />
            </View>
            <View style={styles.flex}>
              <Text style={styles.title} testID="shop-name">
                {shop?.name ?? t('cust.shop')}
              </Text>
              <View style={styles.metaRow}>
                {shop?.area ? (
                  <View style={styles.meta}>
                    <Icon name="mapPin" size={16} color={colors.textMuted} />
                    <Text style={styles.metaText}>{shop.area}</Text>
                  </View>
                ) : null}
                <View style={styles.meta}>
                  <View style={styles.liveDot} />
                  <Text style={[styles.metaText, styles.liveText]}>{t('cust.live')}</Text>
                </View>
              </View>
            </View>
          </View>
        </FadeIn>

        <FadeIn delay={80}>
          <TalkButton
            onAudio={onAudio}
            onText={onText}
            onPressStart={() => tts.cancel()}
            busy={busy}
            texts={talkTexts}
            label={t('cust.holdAsk')}
          />
        </FadeIn>
        <FestivalCard
          catalogue={catalogue}
          today={indiaToday()}
          bandOf={bandOf}
          lowLeft={lowLeft}
          onAdd={(c) => cart.getState().add(c, 1)}
        />

        {message ? (
          <FadeIn>
            <View style={styles.bubble}>
              <Icon name="mic" size={18} color={colors.textMuted} />
              <Text style={styles.message} testID="voice-message">
                {message}
              </Text>
            </View>
          </FadeIn>
        ) : null}

        {clarification ? (
          <FadeIn>
            <Card style={styles.clarify}>
              <View style={styles.clarifyHead}>
                <Icon name="help" size={24} color={colors.warn} />
                <Text style={styles.question}>{clarification.question}</Text>
              </View>
              <ChoiceChips
                options={clarification.options.map((o) => ({
                  id: o.shop_product_id,
                  label: o.label,
                }))}
                onSelect={(id) => {
                  // "2 litre oil": the number said goes with the oil picked.
                  addById(id, clarification.qty);
                  setClarification(null);
                }}
              />
            </Card>
          </FadeIn>
        ) : null}

        {answers.map((a) => (
          <AnswerCard
            key={a.shop_product_id}
            answer={a}
            liveBands={liveBands}
            lowLeft={lowLeft}
            onAdd={addById}
            productId={byId.get(a.shop_product_id)?.product_id ?? null}
            shopId={shopId ?? null}
          />
        ))}

        <Card>
          <SectionTitle
            title={t('cust.cart')}
            icon="cart"
            right={
              lines.length > 0 ? (
                <Pill label={String(lines.length)} color={colors.onPrimary} bg={colors.primary} />
              ) : null
            }
          />
          {lines.length === 0 ? (
            <EmptyState icon="bag" title={t('cust.bagEmpty')} hint={t('cust.bagHint')} />
          ) : null}
          {lines.map((l) => (
            <View key={l.line_id} style={styles.cartLine}>
              <View style={styles.flex}>
                <LineItemRow
                  name={l.name}
                  qty={l.qty}
                  unit={l.unit}
                  ratePaise={l.rate_paise}
                  amountPaise={l.amount_paise}
                />
              </View>
              <PressableScale
                accessibilityRole="button"
                accessibilityLabel={t('cust.remove', { name: l.name })}
                onPress={() => cart.getState().remove(l.shop_product_id)}
                to={0.88}
                style={styles.removeBtn}
              >
                <Icon name="trash" size={22} color={colors.danger} />
              </PressableScale>
            </View>
          ))}
        </Card>

        <BuyAgainCard
          catalogue={catalogue}
          today={indiaToday()}
          bandOf={bandOf}
          lowLeft={lowLeft}
          onAdd={(c) => cart.getState().add(c, 1)}
        />

        <SectionTitle
          title={t('cust.allItems')}
          icon="search"
          right={<Text style={styles.count}>{t('cust.availableCount', { n: availableCount })}</Text>}
        />
        <View style={[styles.searchBox, shadow.sm]}>
          <Icon name="search" size={22} color={colors.textMuted} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder={t('cust.search')}
            placeholderTextColor={colors.textMuted}
            style={styles.search}
            testID="catalogue-search"
          />
          {search ? (
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel="Clear search"
              onPress={() => setSearch('')}
              style={styles.clear}
            >
              <Icon name="x" size={18} color={colors.text} strokeWidth={3} />
            </PressableScale>
          ) : null}
        </View>
        <PressableScale
          accessibilityRole="switch"
          accessibilityState={{ checked: availableOnly }}
          aria-checked={availableOnly}
          accessibilityLabel={t('cust.availableOnly')}
          onPress={() => setAvailableOnly((v) => !v)}
          style={styles.switchRow}
          testID="available-only"
        >
          <Text style={[styles.switchLabel, styles.flex]}>{t('cust.availableOnly')}</Text>
          <View style={[styles.track, availableOnly && styles.trackOn]}>
            <View style={[styles.knob, availableOnly && styles.knobOn]} />
          </View>
        </PressableScale>
        {categories.length > 1 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chips}
            keyboardShouldPersistTaps="handled"
          >
            {[null, ...categories].map((cat) => {
              const on = cat === category;
              return (
                <PressableScale
                  key={cat ?? '__all'}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  onPress={() => setCategory(cat)}
                  style={[styles.chip, on && styles.chipOn]}
                  testID={`category-${cat ?? 'all'}`}
                >
                  <Text style={[styles.chipText, on && styles.chipTextOn]} numberOfLines={1}>
                    {cat ?? t('cust.allCategories')}
                  </Text>
                </PressableScale>
              );
            })}
          </ScrollView>
        ) : null}
        <View style={styles.grid}>
          {shown.map((c) => {
            const band = bandOf(c);
            const out = band === 'out_of_stock';
            const inCart = lines.some((l) => l.shop_product_id === c.shop_product_id);
            return (
              <View
                key={c.shop_product_id}
                style={[styles.item, shadow.sm, out && styles.itemOut, inCart && styles.itemIn]}
                testID={`item-${c.shop_product_id}`}
              >
                <View style={styles.itemTop}>
                  <View style={styles.initial}>
                    <Text style={styles.initialText}>{c.name.trim().charAt(0).toUpperCase()}</Text>
                  </View>
                  <View style={styles.flex}>
                    <Text style={styles.itemName} numberOfLines={2}>
                      {c.name}
                    </Text>
                    <Text style={styles.category} numberOfLines={1}>
                      {c.category}
                    </Text>
                  </View>
                </View>
                <View style={styles.itemMeta}>
                  <MoneyText paise={c.price_paise} style={styles.itemPrice} />
                  <BandLabel band={band} left={lowLeft[c.shop_product_id]} />
                </View>
                <BigButton
                  label={inCart ? t('cust.addMore') : t('cust.add')}
                  icon="plus"
                  size="compact"
                  variant={inCart ? 'success' : 'secondary'}
                  disabled={out}
                  onPress={() => cart.getState().add(c, 1)}
                />
                {out && shopId ? <NearbyLine productId={c.product_id} shopId={shopId} /> : null}
              </View>
            );
          })}
        </View>
        {filtered.length > shown.length ? (
          <BigButton
            label={t('cust.showMore', { n: filtered.length - shown.length })}
            icon="chevronRight"
            variant="ghost"
            onPress={() => setMore({ key: listKey, limit: limit + PAGE_SIZE })}
            testID="show-more"
          />
        ) : null}
        {shown.length === 0 ? (
          hiddenOut ? (
            <EmptyState icon="box" title={t('cust.noAvailable')} hint={t('cust.noAvailableHint')} />
          ) : (
            <EmptyState icon="search" title={t('cust.noItems')} hint={t('cust.noItemsHint')} />
          )
        ) : null}
      </ScrollView>

      <View style={styles.barWrap} pointerEvents="box-none">
        <View style={[styles.bar, shadow.lg]}>
          <View style={styles.barCart}>
            <Icon name="bag" size={26} color={colors.primary} />
            {lines.length > 0 ? (
              <View style={styles.barBadge}>
                <Text style={styles.barBadgeText}>{lines.length}</Text>
              </View>
            ) : null}
          </View>
          <View style={styles.barMid}>
            <Text style={styles.barLabel}>{t('common.total')}</Text>
            <MoneyText paise={total} total style={styles.barTotal} />
          </View>
          <BigButton
            label={t('cust.placeOrder')}
            icon="chevronRight"
            size="compact"
            disabled={lines.length === 0}
            onPress={() => {
              setPlaceError(null);
              setConfirmOpen(true);
            }}
            testID="place-order"
            style={styles.placeBtn}
          />
        </View>
      </View>

      <Modal
        visible={confirmOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setConfirmOpen(false)}
      >
        <View style={styles.backdrop}>
          <View style={styles.sheet} testID="confirm-sheet">
            <View style={styles.grabber} />
            <ScrollView contentContainerStyle={styles.sheetContent}>
              <SectionTitle title={t('cust.confirmTitle')} icon="bag" />
              {lines.map((l) => (
                <LineItemRow
                  key={l.line_id}
                  name={l.name}
                  qty={l.qty}
                  unit={l.unit}
                  ratePaise={l.rate_paise}
                  amountPaise={l.amount_paise}
                />
              ))}
              <View style={styles.sheetTotal}>
                <Text style={styles.sheetTotalLabel}>{t('common.total')}</Text>
                <MoneyText paise={total} total />
              </View>
              <View style={styles.payNote}>
                <Icon name="cash" size={22} color={colors.leaf} />
                <Text style={styles.payNoteText}>{t('cust.payAtShop')}</Text>
              </View>
              {placeError ? (
                <View style={styles.errorBox}>
                  <Icon name="alert" size={20} color={colors.danger} />
                  <Text style={styles.error}>{placeError}</Text>
                </View>
              ) : null}
              <BigButton
                label={placing ? t('cust.placing') : t('cust.confirmOrder')}
                icon="check"
                variant="success"
                disabled={placing || lines.length === 0}
                onPress={() => void confirmOrder()}
                testID="confirm-order"
              />
              <BigButton
                label={t('common.back')}
                variant="ghost"
                disabled={placing}
                onPress={() => setConfirmOpen(false)}
              />
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  scroll: {
    padding: space.md,
    gap: space.md,
    paddingBottom: ms(140),
    width: '100%',
    maxWidth: 900,
    alignSelf: 'center',
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.lg,
    backgroundColor: colors.bg,
  },
  flex: { flex: 1 },
  shopRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  shopIcon: {
    width: ms(60),
    height: ms(60),
    borderRadius: ms(20),
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontFamily: fonts.body,
    fontSize: fontSize.large + 2,
    fontWeight: '900',
    color: colors.text,
  },
  metaRow: { flexDirection: 'row', gap: space.md, flexWrap: 'wrap', marginTop: 2 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  metaText: { fontFamily: fonts.body, fontSize: ms(15), color: colors.textMuted, fontWeight: '700' },
  liveDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.leaf },
  liveText: { color: colors.leaf },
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
  },
  message: {
    fontFamily: fonts.body,
    fontSize: fontSize.base - 2,
    color: colors.text,
    fontStyle: 'italic',
    flexShrink: 1,
  },
  clarify: { backgroundColor: colors.warnBg, borderColor: '#FFE08A' },
  clarifyHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  question: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '800',
    color: colors.text,
    flex: 1,
  },
  cartLine: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  removeBtn: {
    width: ms(52),
    height: ms(52),
    borderRadius: ms(26),
    backgroundColor: colors.dangerSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  count: {
    fontFamily: fonts.body,
    fontSize: fontSize.small - 2,
    fontWeight: '800',
    color: colors.textMuted,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    minHeight: ms(58),
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  search: {
    fontFamily: fonts.body,
    flex: 1,
    minHeight: ms(52),
    fontSize: fontSize.base - 2,
    color: colors.text,
  },
  clear: {
    width: ms(34),
    height: ms(34),
    borderRadius: ms(17),
    backgroundColor: colors.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    minHeight: ms(48),
    paddingHorizontal: space.xs,
  },
  switchLabel: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.text,
  },
  track: {
    width: ms(52),
    height: ms(30),
    borderRadius: ms(15),
    backgroundColor: '#BDC9CA',
    padding: 3,
    justifyContent: 'center',
  },
  trackOn: { backgroundColor: colors.secondary },
  knob: { width: ms(24), height: ms(24), borderRadius: ms(12), backgroundColor: '#FFFFFF' },
  knobOn: { alignSelf: 'flex-end' },
  chips: { gap: space.sm, paddingVertical: space.xs },
  chip: {
    minHeight: ms(40),
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    justifyContent: 'center',
  },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.text,
    textTransform: 'capitalize',
  },
  chipTextOn: { color: colors.onPrimary },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm + 4 },
  item: {
    flexGrow: 1,
    flexBasis: 260,
    gap: space.sm,
    padding: space.sm + 4,
    borderRadius: radius.lg - 4,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  itemOut: { opacity: 0.6 },
  itemIn: { borderColor: colors.leaf, borderWidth: 2 },
  itemTop: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  initial: {
    width: ms(44),
    height: ms(44),
    borderRadius: ms(14),
    backgroundColor: colors.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  initialText: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '900',
    color: colors.primaryDark,
  },
  itemName: {
    fontFamily: fonts.body,
    fontSize: fontSize.base - 2,
    fontWeight: '800',
    color: colors.text,
  },
  category: {
    fontFamily: fonts.body,
    fontSize: ms(14),
    color: colors.textMuted,
    fontWeight: '600',
    textTransform: 'capitalize',
  },
  itemMeta: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: space.sm,
  },
  itemPrice: { fontFamily: fonts.body, fontSize: fontSize.base, fontWeight: '900' },
  barWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    padding: space.sm + 4,
    alignItems: 'center',
  },
  bar: {
    width: '100%',
    maxWidth: 900,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: space.sm + 4,
    paddingLeft: space.md,
    borderRadius: radius.lg + 4,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  barCart: {
    width: ms(52),
    height: ms(52),
    borderRadius: ms(26),
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  barBadge: {
    position: 'absolute',
    top: -4,
    right: -4,
    minWidth: ms(24),
    height: ms(24),
    paddingHorizontal: 6,
    borderRadius: ms(12),
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: colors.surface,
  },
  barBadgeText: { fontFamily: fonts.body, color: '#FFFFFF', fontSize: ms(13), fontWeight: '900' },
  barLabel: { fontFamily: fonts.body, fontSize: ms(15), color: colors.textMuted, fontWeight: '800' },
  barMid: { flexGrow: 1, flexShrink: 1, minWidth: ms(90) },
  barTotal: { fontFamily: fonts.body, fontSize: fontSize.large + 2 },
  placeBtn: { minHeight: ms(60), paddingHorizontal: space.md + 4, flexShrink: 1 },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(43,29,14,0.55)',
    justifyContent: 'flex-end',
    alignItems: 'center',
  },
  sheet: {
    width: '100%',
    maxWidth: 680,
    backgroundColor: colors.bg,
    borderTopLeftRadius: radius.lg + 8,
    borderTopRightRadius: radius.lg + 8,
    maxHeight: '90%',
  },
  grabber: {
    alignSelf: 'center',
    width: ms(56),
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.border,
    marginTop: space.sm,
  },
  sheetContent: { padding: space.lg, gap: space.sm + 2 },
  sheetTotal: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: space.sm,
    borderTopWidth: 2,
    borderTopColor: colors.border,
    borderStyle: 'dashed',
  },
  sheetTotalLabel: {
    fontFamily: fonts.body,
    fontSize: fontSize.large,
    fontWeight: '800',
    color: colors.text,
  },
  payNote: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    padding: space.sm + 4,
    borderRadius: radius.md,
    backgroundColor: colors.leafSoft,
  },
  payNoteText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    color: colors.leaf,
    fontWeight: '700',
    flexShrink: 1,
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    padding: space.sm + 4,
    borderRadius: radius.md,
    backgroundColor: colors.dangerSoft,
  },
  error: {
    fontFamily: fonts.body,
    fontSize: fontSize.base - 2,
    color: colors.danger,
    fontWeight: '700',
    flexShrink: 1,
  },
});
