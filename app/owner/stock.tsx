// Owner Stock tab (round 3, F5; laid out after the Dec 2026 stock mockups). Every item with its
// price, count and status, low stock first; filter tabs All / Low / Out; search.
//   − / +      one pack (or ½ kg / ½ l of a loose good) through adjust_stock (0010)
//   ₹ box      the selling price, saved on Enter or when the box loses focus, through set_price (0012)
//   tap a name a panel for bigger amounts (1 / 5 / 10 / 25 or typed): "Add stock" / "Remove",
//              and the expiry date (set_expiry, 0016)
// Round 4: "Add item" (create_product, 0017), "Scan item" (CameraSheet), expiry chips and the
// "Expiring · N" filter, and an "above MRP" warning under the rate when set_price says so (0018).
// Desktop (≥ DESKTOP_MIN_WIDTH): the list as a table, with "Restock needed" and today's stock log on
// the right; the search box is in the owner top bar. Phone: one card per item.
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';

import type { CatalogueItem } from '@shared/contracts/types.ts';
import { formatINR } from '@shared/money.ts';

import {
  getCatalogue,
  getStockLog,
  setExpiry,
  setPrice,
  type StockCatalogueItem,
  type StockLogEntry,
} from '@/lib/db';
import { type MsgKey, t as tr, useT } from '@/lib/i18n';
import { useShopStock, type ExpiryFields } from '@/lib/realtime';
import type { CreatedProduct } from '@/lib/rpcTypes';
import { AddItemSheet } from '@/owner/AddItemSheet';
import { takeStockFilter, useOwnerUi } from '@/owner/ownerUi';
import { useOwnerCatalogue } from '@/owner/catalogueStore';
import { expirySplitText, expiryStatus, isExpiring, istToday } from '@/owner/expiry';
import { DateField } from '@/owner/ProductFields';
import { withTimeout } from '@/owner/rpcTimeout';
import {
  formatStock,
  receiveStock,
  removeStock,
  searchStock,
  sortStock,
  stockLevel,
  stockUnit,
  withLevels,
  type StockLevel,
} from '@/owner/stock';
import { useStockView } from '@/owner/stockView';
import { cleanName } from '@/owner/transcript';
import { useSession } from '@/session';
import {
  BigButton,
  Card,
  colors,
  DESKTOP_MIN_WIDTH,
  EmptyState,
  fonts,
  fontSize,
  Icon,
  PressableScale,
  radius,
  shadow,
  showToast,
  space,
  ms,
} from '@/ui';

const QUICK = [1, 5, 10, 25] as const;
type Filter = 'all' | 'low' | 'out' | 'expiring';

/** Table columns (desktop), shared by the header and the rows. */
const COL_W = { rate: 165, stock: 226, status: 124 } as const;

const STATUS: Record<StockLevel, { label: MsgKey; fg: string; bg: string }> = {
  ok: { label: 'stock.inStock', fg: colors.onMint, bg: colors.mint },
  low: { label: 'stock.low', fg: colors.onSecondary, bg: colors.crimson },
  out: { label: 'stock.out', fg: '#93000A', bg: colors.dangerSoft },
};

function errorMessage(e: unknown): string {
  return e instanceof Error && e.message ? e.message : tr('common.error');
}
/** A save that gets no answer gives up (supabase-js has no timeout), so no box stays locked. */
const saveTimeout = () => tr('common.noReply');

/** − / + step: one pack, or half a kilo / litre of a loose good. */
const stepFor = (item: Pick<CatalogueItem, 'is_loose'>) => (item.is_loose ? 0.5 : 1);
const rupees = (paise: number) => String(Math.round(paise) / 100);

export default function Stock() {
  const shopId = useSession((s) => s.shop?.id ?? null);
  const shopName = useSession((s) => s.shop?.name ?? 'Shop');
  const t = useT();
  const { width } = useWindowDimensions();
  const desktop = width >= DESKTOP_MIN_WIDTH;
  /** Wide enough for the table and a right-hand column side by side. */
  const roomy = width >= 1360;
  const { levels, loading: levelsLoading, setLevel, setExpiresOn } = useShopStock(shopId);

  const [catalogue, setCatalogue] = useState<StockCatalogueItem[] | null>(null);
  const query = useStockView((s) => s.query);
  const [filter, setFilter] = useState<Filter>(() => takeStockFilter() ?? 'all');
  const [openId, setOpenId] = useState<string | null>(null);
  const [qtyText, setQtyText] = useState('1');
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [log, setLog] = useState<StockLogEntry[] | null>(null);
  /** Items whose last saved price is above their MRP (set_price `above_mrp`, 0018): the MRP. */
  const [aboveMrp, setAboveMrp] = useState<Record<string, number>>({});
  const [adding, setAdding] = useState(false);
  const today = istToday();

  // Voice changed a price or added an item somewhere: reload this screen's own copy.
  const catalogueTick = useOwnerUi((s) => s.catalogueTick);
  // "enna expire aagudhu" asks for the Expiring filter (any tab).
  const stockFilter = useOwnerUi((s) => s.stockFilter);
  const [seenFilter, setSeenFilter] = useState(stockFilter);
  if (stockFilter !== seenFilter) {
    setSeenFilter(stockFilter);
    const next = takeStockFilter();
    if (next) setFilter(next);
  }
  useEffect(() => {
    if (stockFilter) useStockView.getState().setQuery('');
  }, [stockFilter]);
  useEffect(() => {
    if (!shopId) return;
    let cancelled = false;
    getCatalogue(shopId)
      .then((rows) => {
        if (!cancelled) setCatalogue(rows);
      })
      .catch((e: unknown) =>
        showToast(tr('common.loadItemsFailed', { error: errorMessage(e) }), 'error'),
      );
    return () => {
      cancelled = true;
    };
  }, [shopId, catalogueTick]);

  const refreshLog = useCallback(() => {
    if (!shopId) return;
    getStockLog(shopId)
      .then(setLog)
      .catch(() => setLog((l) => l ?? [])); // the log is an extra: keep what is shown
  }, [shopId]);
  useEffect(() => {
    if (desktop) refreshLog();
  }, [desktop, refreshLog]);

  const items = useMemo(() => withLevels(catalogue ?? [], levels), [catalogue, levels]);
  const counts = useMemo(() => {
    let low = 0;
    let out = 0;
    let expiring = 0;
    for (const it of items) {
      const l = stockLevel(it.stock, it.reorder_level);
      if (l === 'low') low++;
      else if (l === 'out') out++;
      if (isExpiring(it, today)) expiring++;
    }
    return { total: items.length, low, out, expiring };
  }, [items, today]);
  useEffect(() => {
    useStockView
      .getState()
      .setSummary(catalogue ? { total: counts.total, low: counts.low, out: counts.out } : null);
  }, [catalogue, counts]);

  const shown = useMemo(() => {
    const found = sortStock(searchStock(items, query));
    if (filter === 'all') return found;
    if (filter === 'expiring') {
      return found
        .filter((it) => isExpiring(it, today))
        .sort((a, b) => (a.expires_on ?? '').localeCompare(b.expires_on ?? ''));
    }
    return found.filter((it) => stockLevel(it.stock, it.reorder_level) === filter);
  }, [items, query, filter, today]);
  const restock = useMemo(
    () => sortStock(items.filter((it) => stockLevel(it.stock, it.reorder_level) !== 'ok')),
    [items],
  );
  const unitById = useMemo(
    () => new Map(items.map((it) => [it.shop_product_id, stockUnit(it)])),
    [items],
  );

  const qty = Number(qtyText.replace(',', '.'));
  const qtyOk = Number.isFinite(qty) && qty > 0;

  const toggle = useCallback((id: string) => {
    setOpenId((cur) => (cur === id ? null : id));
    setQtyText('1');
  }, []);

  /** Shows an adjust_stock / set_expiry result's date and quantities at once. */
  const applyExpiry = (id: string, res: ExpiryFields) => {
    setExpiresOn(id, res);
    const next = { expires_on: res.expires_on ?? null, expiry_qty: res.expiry_qty ?? null, next_expires_on: res.next_expires_on ?? null };
    setCatalogue((rows) => rows?.map((r) => (r.shop_product_id === id ? { ...r, ...next } : r)) ?? rows);
  };

  /** Adds (+1) or removes (−1) `amount` of stock; one item at a time. */
  const change = async (
    item: CatalogueItem,
    direction: 1 | -1,
    amount: number,
    closePanel: boolean,
  ) => {
    const id = item.shop_product_id;
    if (!(amount > 0) || busy[id]) return false;
    setBusy((b) => ({ ...b, [id]: true }));
    try {
      const res = await withTimeout(
        direction === 1 ? receiveStock(id, amount) : removeStock(id, amount),
        saveTimeout(),
      );
      setLevel(id, Number(res.stock));
      if (res.expires_on !== undefined) {
        applyExpiry(id, res);
      }
      if (closePanel) {
        const unit = stockUnit(item);
        showToast(
          `${cleanName(item.name)}: ${direction === 1 ? '+' : '−'}${formatStock(amount)} ${unit} → ${formatStock(Number(res.stock))} ${unit}`,
        );
        setOpenId(null);
      }
      if (desktop) refreshLog();
      return true;
    } catch (e) {
      showToast(errorMessage(e), 'error');
      return false;
    } finally {
      setBusy((b) => ({ ...b, [id]: false }));
    }
  };

  /** Sets the count to what was typed: the difference goes through adjust_stock as a receipt
   *  (more) or a correction (less), so the stock log stays right. Returns false when refused. */
  const setCount = async (item: CatalogueItem, text: string): Promise<boolean> => {
    const value = Number(text.replace(',', '.'));
    if (!text.trim() || !Number.isFinite(value) || value < 0) {
      showToast(t('stock.enterCount'), 'error');
      return false;
    }
    if (!item.is_loose && !Number.isInteger(value)) {
      showToast(t('stock.wholePacks'), 'error');
      return false;
    }
    if (value > 100000) {
      showToast(t('stock.tooLarge'), 'error');
      return false;
    }
    const delta = Math.round((value - item.stock) * 1000) / 1000;
    if (delta === 0) return true;
    const unit = stockUnit(item);
    const ok = await change(item, delta > 0 ? 1 : -1, Math.abs(delta), false);
    if (ok)
      showToast(
        `${cleanName(item.name)}: ${formatStock(item.stock)} → ${formatStock(value)} ${unit}`,
      );
    return ok;
  };

  /** Saves a new selling price. Returns false when it was refused, so the box shows the old one. */
  const savePrice = async (item: CatalogueItem, text: string): Promise<boolean> => {
    const value = Number(text.replace(',', '.'));
    const paise = Math.round(value * 100);
    if (!Number.isFinite(value) || paise < 100) {
      showToast(t('stock.minPrice'), 'error');
      return false;
    }
    if (paise === item.price_paise) return true;
    try {
      const res = await withTimeout(
        setPrice({ p_shop_product_id: item.shop_product_id, p_price_paise: paise }),
        saveTimeout(),
      );
      setCatalogue(
        (rows) =>
          rows?.map((r) =>
            r.shop_product_id === item.shop_product_id ? { ...r, price_paise: res.price_paise } : r,
          ) ?? rows,
      );
      setAboveMrp((m) => {
        const next = { ...m };
        if (res.above_mrp) next[item.shop_product_id] = res.mrp_paise;
        else delete next[item.shop_product_id];
        return next;
      });
      // Open bills and new bill lines use the new price straight away.
      useOwnerCatalogue.getState().priceChanged(item.shop_product_id, res.price_paise);
      void useOwnerCatalogue.getState().reload();
      showToast(
        `${cleanName(item.name)}: ${formatINR(res.old_price_paise)} → ${formatINR(res.price_paise)}`,
      );
      return true;
    } catch (e) {
      showToast(errorMessage(e), 'error');
      return false;
    }
  };

  /** Sets or clears an item's expiry date (set_expiry, 0016). */
  const saveExpiry = async (item: StockCatalogueItem, iso: string) => {
    const next = iso || null;
    if (next === (item.expires_on ?? null)) return;
    if (next && item.stock <= 0) {
      showToast(t('stock.noStockForDate'), 'error');
      return;
    }
    try {
      const res = await withTimeout(
        setExpiry({ p_shop_product_id: item.shop_product_id, p_expires_on: next }),
        saveTimeout(),
      );
      applyExpiry(item.shop_product_id, res);
      showToast(
        res.expires_on
          ? t('stock.expirySaved', { name: cleanName(item.name), date: dayLabel(res.expires_on) })
          : t('stock.expiryCleared', { name: cleanName(item.name) }),
      );
    } catch (e) {
      showToast(errorMessage(e), 'error');
    }
  };

  /** A new item from "Add item": show it at once; the voice catalogue reloads too. */
  const onCreated = (res: CreatedProduct) => {
    if (res.created) {
      const row: StockCatalogueItem = {
        shop_product_id: res.shop_product_id,
        product_id: res.product_id,
        name: res.name,
        brand: res.brand,
        category: res.category,
        pack_size: res.pack_size === null ? null : Number(res.pack_size),
        unit: res.unit,
        is_loose: res.is_loose,
        price_paise: res.price_paise,
        mrp_paise: res.mrp_paise,
        stock: Number(res.stock),
        reorder_level: Number(res.reorder_level),
        expires_on: res.expires_on,
        expiry_qty: res.expires_on ? Number(res.stock) : null,
        next_expires_on: null,
      };
      setCatalogue((rows) => (rows ? [row, ...rows.filter((r) => r.shop_product_id !== row.shop_product_id)] : [row]));
      if (desktop) refreshLog();
    }
    useStockView.getState().setQuery(cleanName(res.name));
    setFilter('all');
    void useOwnerCatalogue.getState().reload();
  };

  const shareReorder = async () => {
    if (restock.length === 0) return;
    const day = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
    const text = [
      t('stock.reorderTitle', { shop: shopName, day }),
      ...restock.map((it) =>
        t('stock.reorderLine', {
          name: cleanName(it.name),
          n: formatStock(it.stock),
          unit: stockUnit(it),
          r: formatStock(it.reorder_level),
        }),
      ),
    ].join('\n');
    try {
      const nav = Platform.OS === 'web' && typeof navigator !== 'undefined' ? navigator : null;
      if (nav?.share) await nav.share({ title: t('stock.reorderShareTitle'), text });
      else if (nav?.clipboard) {
        await nav.clipboard.writeText(text);
        showToast(t('stock.reorderCopied'));
      } else showToast(text);
    } catch (e) {
      if ((e as Error)?.name !== 'AbortError') showToast(errorMessage(e), 'error');
    }
  };

  const loading = catalogue === null || levelsLoading;

  const actionButtons = (
    <View style={[styles.actionsRow, !desktop && styles.actionsRowFull]}>
      <BigButton
        label={t('stock.addItem')}
        icon="plus"
        variant="success"
        size="compact"
        onPress={() => setAdding(true)}
        style={desktop ? undefined : styles.flex}
        testID="stock-add-item"
      />
      <BigButton
        label={t('stock.scanItem')}
        icon="camera"
        variant="secondary"
        size="compact"
        onPress={() => useOwnerUi.getState().openScan()}
        style={desktop ? undefined : styles.flex}
        testID="stock-scan-item"
      />
    </View>
  );
  const sheets = (
    <>
      <AddItemSheet visible={adding} onClose={() => setAdding(false)} onCreated={onCreated} />
    </>
  );

  // ---------------------------------------------------------------------------------------------
  // Pieces
  // ---------------------------------------------------------------------------------------------
  const filterTabs = (
    <View
      style={[styles.tabs, !desktop && styles.tabsFull]}
      accessibilityRole="tablist"
      testID="stock-filters"
    >
      {(
        [
          [
            'all',
            t(desktop ? 'stock.filterAllWide' : 'stock.filterAll', { n: counts.total }),
            null,
          ],
          [
            'low',
            t(desktop ? 'stock.filterLowWide' : 'stock.filterLow', { n: counts.low }),
            colors.crimson,
          ],
          [
            'out',
            t(desktop ? 'stock.filterOutWide' : 'stock.filterOut', { n: counts.out }),
            colors.danger,
          ],
          ['expiring', t('stock.filterExpiring', { n: counts.expiring }), colors.terracotta],
        ] as const
      ).map(([key, label, dot]) => {
        const on = filter === key;
        return (
          <PressableScale
            key={key}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={label}
            onPress={() => setFilter(key)}
            to={0.97}
            style={[styles.tab, !desktop && styles.tabFull, on && [styles.tabOn, shadow.sm]]}
            testID={`stock-filter-${key}`}
          >
            {dot && desktop ? <View style={[styles.tabDot, { backgroundColor: dot }]} /> : null}
            <Text style={[styles.tabText, on && styles.tabTextOn]} numberOfLines={1}>
              {label}
            </Text>
          </PressableScale>
        );
      })}
    </View>
  );

  const renderPanel = (item: StockCatalogueItem) => {
    const unit = stockUnit(item);
    const id = item.shop_product_id;
    return (
      <View style={[styles.panel, desktop && styles.panelWide]}>
        <View style={styles.expiryRow}>
          <Icon name="calendar" size={22} color={colors.textMuted} />
          <Text style={styles.expiryLabel}>{t('stock.expiry')}</Text>
          {item.stock > 0 ? (
            <View style={styles.expiryInput}>
              <DateField
                key={item.expires_on ?? 'none'}
                value={item.expires_on ?? ''}
                onChange={(iso) => void saveExpiry(item, iso)}
                compact
                testID={`expiry-${id}`}
              />
            </View>
          ) : (
            <Text style={[styles.muted, styles.flex]}>{t('stock.noStockForDate')}</Text>
          )}
          {item.expires_on ? (
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={t('stock.clearDate')}
              onPress={() => void saveExpiry(item, '')}
              style={styles.clearDate}
              testID={`expiry-clear-${id}`}
            >
              <Icon name="x" size={20} color={colors.textMuted} strokeWidth={2.5} />
            </PressableScale>
          ) : null}
        </View>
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
            accessibilityLabel={t('stock.qtyA11y', { unit })}
            selectTextOnFocus
            style={styles.qtyInput}
          />
          <Text style={styles.qtyUnit}>{unit}</Text>
        </View>
        <View style={styles.actions}>
          <BigButton
            testID="stock-remove"
            label={t('stock.remove')}
            icon="minus"
            variant="secondary"
            size="compact"
            onPress={() => void change(item, -1, qty, true)}
            disabled={!qtyOk || !!busy[id]}
            style={styles.flex}
          />
          <BigButton
            testID="stock-add"
            label={t('stock.addStock')}
            icon="plus"
            variant="success"
            size="compact"
            onPress={() => void change(item, 1, qty, true)}
            disabled={!qtyOk || !!busy[id]}
            style={styles.flex}
          />
        </View>
      </View>
    );
  };

  const renderItem = ({ item, index }: { item: StockCatalogueItem; index: number }) => {
    const level = stockLevel(item.stock, item.reorder_level);
    const status = { ...STATUS[level], label: t(STATUS[level].label) };
    const open = openId === item.shop_product_id;
    const unit = stockUnit(item);
    const step = stepFor(item);
    const id = item.shop_product_id;
    const last = index === shown.length - 1;

    const name = (
      <PressableScale
        testID={`stock-${id}`}
        accessibilityRole="button"
        accessibilityLabel={`${cleanName(item.name)}, ${formatStock(item.stock)} ${unit}, ${status.label}`}
        accessibilityState={{ expanded: open }}
        onPress={() => toggle(id)}
        to={0.99}
        style={styles.nameBlock}
      >
        <View style={styles.nameRow}>
          <Text style={styles.name}>{cleanName(item.name)}</Text>
          {item.is_loose ? (
            <View style={styles.looseTag}>
              <Text style={styles.looseText}>{t('stock.loose')}</Text>
            </View>
          ) : null}
          {item.stock > 0 ? <ExpiryChip item={item} today={today} id={id} /> : null}
        </View>
        <Text style={styles.sub}>
          {item.category}
          {item.is_loose ? ` · ${t('stock.byWeight')}` : item.brand ? ` · ${item.brand}` : ''}
        </Text>
      </PressableScale>
    );
    const mrpWarn =
      aboveMrp[id] !== undefined && item.price_paise > aboveMrp[id]! ? (
        <View style={styles.mrpWarn} testID={`above-mrp-${id}`} accessibilityRole="alert">
          <Icon name="alert" size={18} color={colors.warn} strokeWidth={2.5} />
          <Text style={styles.mrpWarnText}>
            {t('stock.aboveMrp', { mrp: formatINR(aboveMrp[id]!) })}
          </Text>
        </View>
      ) : null;
    const rate = <RateInput item={item} unit={unit} onSave={savePrice} />;
    const stepper = (
      <View style={styles.stepper}>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={t('stock.removeStep', { n: formatStock(step), unit, name: cleanName(item.name) })}
          onPress={() => void change(item, -1, step, false)}
          disabled={item.stock < step || !!busy[id]}
          to={0.9}
          style={[styles.stepBtn, (item.stock < step || busy[id]) && styles.stepOff]}
        >
          <Icon name="minus" size={22} color={colors.text} strokeWidth={2.5} />
        </PressableScale>
        <StockCountInput
          item={item}
          unit={unit}
          busy={!!busy[id]}
          color={
            level === 'ok' ? colors.primaryDark : level === 'out' ? colors.danger : colors.accent
          }
          onSet={setCount}
        />
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={t('stock.addStep', { n: formatStock(step), unit, name: cleanName(item.name) })}
          onPress={() => void change(item, 1, step, false)}
          disabled={!!busy[id]}
          to={0.9}
          style={[styles.stepBtn, busy[id] && styles.stepOff]}
        >
          <Icon name="plus" size={22} color={colors.text} strokeWidth={2.5} />
        </PressableScale>
      </View>
    );
    const pill = (
      <View style={[styles.status, { backgroundColor: status.bg }]}>
        <Text style={[styles.statusText, { color: status.fg }]} numberOfLines={1}>
          {status.label}
        </Text>
      </View>
    );

    if (desktop) {
      return (
        <View style={[styles.tableRow, last && styles.tableRowLast, open && styles.rowOpen]}>
          <View style={styles.tableCells}>
            <View style={styles.flex}>{name}</View>
            <View style={[{ width: COL_W.rate }, styles.cellEnd]}>
              {rate}
              {mrpWarn}
            </View>
            <View style={[{ width: COL_W.stock }, styles.cellCenter]}>{stepper}</View>
            <View style={[{ width: COL_W.status }, styles.cellEnd]}>{pill}</View>
          </View>
          {open ? renderPanel(item) : null}
        </View>
      );
    }

    return (
      <View style={[styles.card, shadow.sm, open && styles.cardOpen]}>
        <View style={styles.cardTop}>
          <View style={styles.flex}>{name}</View>
          {pill}
        </View>
        <View style={styles.cardBottom}>
          <View style={styles.cardLine}>
            <Text style={styles.cardLabel}>{t('stock.rate')}</Text>
            {rate}
          </View>
          {mrpWarn}
          <View style={styles.cardLine}>
            <Text style={styles.cardLabel}>{t('stock.inStockHead')}</Text>
            {stepper}
          </View>
        </View>
        {open ? renderPanel(item) : null}
      </View>
    );
  };

  const empty = loading ? undefined : (
    <Card>
      <EmptyState
        icon="box"
        title={query || filter !== 'all' ? t('stock.noMatch') : t('stock.noItems')}
        hint={
          query ? t('stock.tryShorter') : filter !== 'all' ? t('stock.nothingHere') : undefined
        }
      />
    </Card>
  );

  // ---------------------------------------------------------------------------------------------
  // Desktop
  // ---------------------------------------------------------------------------------------------
  // Restock + stock log: a right-hand column when there is room, else under the table.
  const sideCards = (
    <>
      <View style={[styles.restock, shadow.sm]} testID="restock-card">
        <View style={styles.restockHead}>
          <Icon name="alert" size={22} color={colors.onSecondary} strokeWidth={2.5} />
          <Text style={styles.restockTitle}>{t('stock.restock')}</Text>
          <Text style={styles.restockCount}>
            {t.n('common.item1', 'common.itemN', restock.length)}
          </Text>
        </View>
        <View style={styles.restockBody}>
          {restock.length === 0 ? (
            <Text style={styles.muted}>{t('stock.allAbove')}</Text>
          ) : (
            restock.slice(0, 8).map((it) => {
              const out = it.stock <= 0;
              return (
                <View key={it.shop_product_id} style={styles.restockRow}>
                  <Text style={styles.restockName} numberOfLines={1}>
                    {cleanName(it.name)}
                  </Text>
                  <Text
                    style={[styles.restockLeft, { color: out ? colors.danger : colors.accent }]}
                  >
                    {t('stock.left', { n: formatStock(it.stock) })}
                  </Text>
                </View>
              );
            })
          )}
          {restock.length > 8 ? (
            <Text style={styles.muted}>{t('stock.andMore', { n: restock.length - 8 })}</Text>
          ) : null}
        </View>
        {restock.length > 0 ? (
          <View style={styles.restockFoot}>
            <BigButton
              label={t('stock.shareReorder')}
              icon="share"
              variant="success"
              size="compact"
              onPress={() => void shareReorder()}
              testID="share-reorder"
            />
          </View>
        ) : null}
      </View>

      <View style={[styles.logCard, shadow.sm]} testID="stock-log">
        <View style={styles.logHead}>
          <Text style={styles.logTitle}>{t('stock.log')}</Text>
          <Text style={styles.muted}>{t('stock.today')}</Text>
        </View>
        {log === null ? (
          <ActivityIndicator color={colors.primary} />
        ) : log.length === 0 ? (
          <Text style={styles.muted}>{t('stock.noChanges')}</Text>
        ) : (
          log.slice(0, 8).map((m, i) => (
            <View key={m.id} style={[styles.logRow, i > 0 && styles.logRowRule]}>
              <View style={styles.flex}>
                <Text style={styles.logName} numberOfLines={1}>
                  {cleanName(m.name)}
                </Text>
                <Text style={styles.muted} numberOfLines={1}>
                  {m.type === 'sale'
                    ? m.bill_no
                      ? t('stock.soldOnBill', { n: m.bill_no })
                      : t('stock.sold')
                    : m.type === 'receipt'
                      ? (m.note ?? t('stock.received'))
                      : (m.note ?? t('stock.correction'))}{' '}
                  ·{' '}
                  {new Date(m.created_at).toLocaleTimeString('en-IN', {
                    hour: 'numeric',
                    minute: '2-digit',
                  })}
                </Text>
              </View>
              <Text style={[styles.logDelta, m.delta > 0 && styles.logDeltaUp]}>
                {m.delta > 0 ? '+' : '−'}
                {formatStock(Math.abs(m.delta))} {unitById.get(m.shop_product_id) ?? ''}
              </Text>
            </View>
          ))
        )}
      </View>
    </>
  );

  if (desktop) {
    return (
      <View style={styles.wide}>
        <FlatList
          style={styles.colMain}
          data={shown}
          keyExtractor={(it) => it.shop_product_id}
          extraData={`${openId}|${qtyText}|${JSON.stringify(busy)}`}
          contentContainerStyle={styles.wideList}
          keyboardShouldPersistTaps="handled"
          initialNumToRender={20}
          ListHeaderComponent={
            <View style={styles.wideHead}>
              <View style={styles.wideHeadRow}>
                {filterTabs}
                {actionButtons}
              </View>
              {loading ? <ActivityIndicator size="large" color={colors.primary} /> : null}
              {shown.length > 0 ? (
                <View style={styles.tableHead}>
                  <Text style={[styles.th, styles.flex]}>{t('stock.colItem')}</Text>
                  <Text style={[styles.th, styles.thEnd, { width: COL_W.rate }]}>
                    {t('stock.rateHead')}
                  </Text>
                  <Text style={[styles.th, styles.thCenter, { width: COL_W.stock }]}>
                    {t('stock.inStockHead')}
                  </Text>
                  <Text style={[styles.th, styles.thEnd, { width: COL_W.status }]}>
                    {t('stock.colStatus')}
                  </Text>
                </View>
              ) : null}
            </View>
          }
          ListEmptyComponent={empty}
          ListFooterComponent={
            roomy ? undefined : <View style={styles.sideStack}>{sideCards}</View>
          }
          renderItem={renderItem}
        />
        {roomy ? (
          <ScrollView style={styles.colSide} contentContainerStyle={styles.sideContent}>
            {sideCards}
          </ScrollView>
        ) : null}
        {sheets}
      </View>
    );
  }

  // ---------------------------------------------------------------------------------------------
  // Phone
  // ---------------------------------------------------------------------------------------------
  return (
    <View style={styles.root}>
      <FlatList
        data={shown}
        keyExtractor={(it) => it.shop_product_id}
        extraData={`${openId}|${qtyText}|${JSON.stringify(busy)}`}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={20}
        ListHeaderComponent={
          <View style={styles.head}>
            <View style={[styles.searchBox, shadow.sm]}>
              <Icon name="search" size={22} color={colors.textMuted} />
              <TextInput
                testID="stock-search"
                value={query}
                onChangeText={(q) => useStockView.getState().setQuery(q)}
                placeholder={t('stock.search')}
                placeholderTextColor={colors.textMuted}
                style={styles.searchInput}
                accessibilityLabel={t('stock.searchA11y')}
                autoCorrect={false}
              />
              {query ? (
                <PressableScale
                  accessibilityRole="button"
                  accessibilityLabel={t('common.clearSearch')}
                  onPress={() => useStockView.getState().setQuery('')}
                >
                  <Icon name="x" size={22} color={colors.textMuted} />
                </PressableScale>
              ) : null}
            </View>
            {actionButtons}
            <Text style={styles.srOnly} testID="stock-summary">
              {counts.total} items
            </Text>
            {filterTabs}
            {loading ? <ActivityIndicator size="large" color={colors.primary} /> : null}
          </View>
        }
        ListEmptyComponent={empty}
        renderItem={renderItem}
      />
      {sheets}
    </View>
  );
}

/** "12 Dec 2026" in the owner's locale-neutral short form. */
function dayLabel(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

/** Expired / Expires today / Tomorrow / In N days, in colour and words (never colour alone).
 *  Dates more than 7 days away get a quiet chip with the date. When only part of the stock has that
 *  date: "5 expired · 10 till 12 Mar" (0021). */
function ExpiryChip({ item, today, id }: { item: StockCatalogueItem; today: string; id: string }) {
  const t = useT();
  const expiresOn = item.expires_on;
  const st = expiryStatus(expiresOn, today);
  if (!st || !expiresOn) return null;
  const fmt = (n: number) => (item.is_loose ? `${formatStock(n)} ${stockUnit(item)}` : formatStock(n));
  const text =
    expirySplitText(item, t, fmt, today) ??
    (st.kind === 'expired'
      ? t('stock.expired')
      : st.kind === 'today'
        ? t('stock.expToday')
        : st.days === 1
          ? t('stock.expTomorrow')
          : st.kind === 'soon'
            ? t('stock.expInDays', { n: st.days })
            : dayLabel(expiresOn));
  const tone =
    st.kind === 'expired' || st.kind === 'today'
      ? { fg: '#FFFFFF', bg: colors.danger }
      : st.kind === 'soon' && st.days <= 3
        ? { fg: '#FFFFFF', bg: colors.crimson }
        : st.kind === 'soon'
          ? { fg: colors.warn, bg: colors.warnBg }
          : { fg: colors.textMuted, bg: colors.surfaceMuted };
  return (
    <View style={[styles.expChip, { backgroundColor: tone.bg }]} testID={`expiry-chip-${id}`}>
      <Icon name="calendar" size={14} color={tone.fg} strokeWidth={2.5} />
      <Text style={[styles.expChipText, { color: tone.fg }]} numberOfLines={1}>
        {text}
      </Text>
    </View>
  );
}

/** "₹ [46] / kg": saves on Enter or blur; goes back to the saved price when the change is refused. */
/** The count between − and +: shows the stock, and takes a typed count (saved on Enter or blur). */
function StockCountInput({
  item,
  unit,
  busy,
  color,
  onSet,
}: {
  item: CatalogueItem;
  unit: string;
  busy: boolean;
  color: string;
  onSet(item: CatalogueItem, text: string): Promise<boolean>;
}) {
  // null = show the live count; a string = what the owner is typing.
  const [draft, setDraft] = useState<string | null>(null);
  const t = useT();
  const shown = formatStock(item.stock);
  const commit = async () => {
    if (busy || draft === null) return;
    if (draft === shown) return setDraft(null);
    await onSet(item, draft);
    setDraft(null); // saved: the new count arrives as a prop; refused: the old one shows again
  };
  return (
    <>
      {busy ? (
        <View style={[styles.stepQty, styles.stepQtyBusy]}>
          <ActivityIndicator size="small" color={colors.primaryDark} />
        </View>
      ) : (
        <TextInput
          value={draft ?? shown}
          onChangeText={(t) => setDraft(t.replace(/[^0-9.,]/g, '').slice(0, 8))}
          onSubmitEditing={() => void commit()}
          onBlur={() => void commit()}
          keyboardType={item.is_loose ? 'decimal-pad' : 'number-pad'}
          inputMode={item.is_loose ? 'decimal' : 'numeric'}
          selectTextOnFocus
          returnKeyType="done"
          accessibilityLabel={t('stock.countA11y', { name: cleanName(item.name), unit })}
          style={[styles.stepQty, { color }]}
          testID={`count-${item.shop_product_id}`}
        />
      )}
      <Text style={styles.stepUnit} numberOfLines={1}>
        {unit}
      </Text>
    </>
  );
}

function RateInput({
  item,
  unit,
  onSave,
}: {
  item: CatalogueItem;
  unit: string;
  onSave(item: CatalogueItem, text: string): Promise<boolean>;
}) {
  // null = show the saved price; a string = what the owner is typing (until it is saved or refused).
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const t = useT();
  const text = draft ?? rupees(item.price_paise);
  const commit = async () => {
    if (saving || draft === null) return;
    if (draft === rupees(item.price_paise)) return setDraft(null);
    const sent = draft;
    setSaving(true);
    try {
      await onSave(item, sent);
    } finally {
      setSaving(false);
      // Saved: the new price arrives as a prop. Refused: the old one shows again. Anything typed
      // while it was saving is kept.
      setDraft((d) => (d === sent ? null : d));
    }
  };
  return (
    <View style={styles.rate}>
      <Text style={styles.rateSign}>₹</Text>
      <TextInput
        value={text}
        onChangeText={(t) => setDraft(t.replace(/[^0-9.,]/g, '').slice(0, 8))}
        onSubmitEditing={() => void commit()}
        onBlur={() => void commit()}
        keyboardType="decimal-pad"
        inputMode="decimal"
        selectTextOnFocus
        returnKeyType="done"
        accessibilityLabel={t('stock.priceA11y', { name: cleanName(item.name), unit })}
        style={[styles.rateInput, saving && styles.saving]}
        testID={`price-${item.shop_product_id}`}
      />
      <Text style={styles.rateUnit} numberOfLines={1}>
        /{unit}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1, minWidth: 0 },
  muted: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '500',
    color: colors.textMuted,
  },
  srOnly: { position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0 },

  // Phone
  content: {
    padding: space.md,
    gap: space.sm + 2,
    width: '100%',
    maxWidth: 900,
    alignSelf: 'center',
    paddingBottom: space.xl,
  },
  head: { gap: space.md, marginBottom: space.xs },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    minHeight: ms(56),
    paddingHorizontal: space.md,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  searchInput: {
    fontFamily: fonts.body,
    flex: 1,
    minWidth: 0,
    minHeight: ms(52),
    fontSize: fontSize.small + 2,
    color: colors.text,
  },
  card: {
    gap: space.sm + 4,
    padding: space.md,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  cardOpen: { borderWidth: 2, borderColor: colors.primary },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  cardBottom: {
    gap: space.sm,
    paddingTop: space.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  cardLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
  },
  cardLabel: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.textMuted,
  },

  // Filter tabs
  tabs: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    gap: space.xs,
    padding: space.xs,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
  },
  // Phone: two rows of two, so four labels (Tamil / Hindi included) fit at 360 px.
  tabsFull: { alignSelf: 'stretch', flexWrap: 'wrap' },
  tab: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    minHeight: ms(48),
    paddingHorizontal: space.md,
    borderRadius: radius.sm,
  },
  tabFull: { flexGrow: 1, flexBasis: '45%', minHeight: ms(56), paddingHorizontal: space.xs },
  tabOn: { backgroundColor: colors.surface },
  tabDot: { width: 10, height: 10, borderRadius: 5 },
  tabText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.textMuted,
    fontVariant: ['tabular-nums'],
  },
  tabTextOn: { color: colors.primaryDark, fontWeight: '700' },

  // Item parts
  nameBlock: { gap: 2, minHeight: ms(56), justifyContent: 'center' },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  name: {
    fontFamily: fonts.body,
    fontSize: fontSize.small + 2,
    fontWeight: '600',
    color: colors.text,
    flexShrink: 1,
  },
  looseTag: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 4,
    backgroundColor: colors.surfaceVariant,
  },
  looseText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.primaryDark,
  },
  sub: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '500',
    color: colors.textMuted,
  },
  status: { paddingHorizontal: space.sm + 4, paddingVertical: 6, borderRadius: radius.pill },
  statusText: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '700' },
  // Same frame as the stock bar: a grey bar with the white box you type in.
  rate: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    minHeight: ms(58),
    padding: space.xs,
    paddingLeft: 6,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
  },
  rateSign: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.textMuted,
  },
  rateInput: {
    fontFamily: fonts.body,
    width: ms(76),
    minHeight: ms(44),
    paddingHorizontal: 6,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    textAlign: 'right',
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.text,
    fontVariant: ['tabular-nums'],
  },
  rateUnit: {
    fontFamily: fonts.body,
    // Fixed width so "/kg" and "/pkt" rows keep their price boxes in one straight column.
    width: ms(40),
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.textMuted,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    padding: space.xs,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
  },
  // 56 px touch targets (phone fix, round 4).
  stepBtn: {
    width: ms(56),
    height: ms(56),
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepOff: { opacity: 0.4 },
  saving: { opacity: 0.6 },
  // The white box you type the count in; the unit sits outside it, like "/pkt" on the rate.
  stepQty: {
    fontFamily: fonts.body,
    width: ms(64),
    minHeight: ms(44),
    paddingHorizontal: 6,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    textAlign: 'right',
    fontSize: fontSize.small,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  stepQtyBusy: { alignItems: 'center', justifyContent: 'center' },
  stepUnit: {
    fontFamily: fonts.body,
    width: ms(36),
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.textMuted,
  },

  // Bigger amounts panel
  panel: {
    gap: space.sm + 4,
    paddingTop: space.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  panelWide: { marginTop: space.sm },
  qtyRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  chip: {
    minWidth: ms(56),
    height: ms(56),
    paddingHorizontal: space.sm,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small + 2,
    fontWeight: '700',
    color: colors.text,
  },
  chipTextOn: { color: colors.onPrimary },
  qtyInput: {
    fontFamily: fonts.body,
    width: ms(96),
    height: ms(56),
    borderRadius: radius.sm,
    borderWidth: 2,
    borderColor: colors.primaryDark,
    backgroundColor: colors.surface,
    textAlign: 'center',
    fontSize: fontSize.small + 4,
    fontWeight: '700',
    color: colors.text,
  },
  qtyUnit: {
    fontFamily: fonts.body,
    fontSize: fontSize.small + 2,
    fontWeight: '600',
    color: colors.textMuted,
  },
  actions: { flexDirection: 'row', gap: space.sm },
  actionsRow: { flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' },
  actionsRowFull: { alignSelf: 'stretch' },
  wideHeadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.md,
    flexWrap: 'wrap',
  },
  expiryRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  expiryLabel: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.text,
  },
  expiryInput: { flex: 1, minWidth: ms(150), maxWidth: 220 },
  clearDate: {
    width: ms(48),
    height: ms(48),
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  expChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: radius.pill,
  },
  expChipText: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '800' },
  mrpWarn: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: 320 },
  mrpWarnText: {
    fontFamily: fonts.body,
    flexShrink: 1,
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.warn,
  },

  // Desktop
  wide: {
    flex: 1,
    flexDirection: 'row',
    gap: space.lg,
    paddingHorizontal: space.lg,
    backgroundColor: colors.bg,
  },
  colMain: { flex: 1, minWidth: 0 },
  colSide: { width: ms(340), flexGrow: 0, flexShrink: 0 },
  sideStack: { marginTop: space.lg, gap: space.md },
  wideList: { paddingTop: space.lg, paddingBottom: space.xl },
  wideHead: { gap: space.md },
  sideContent: { paddingTop: space.lg, paddingBottom: space.xl, gap: space.md },
  tableHead: {
    flexDirection: 'row',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm + 2,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
  },
  th: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.textMuted,
  },
  thEnd: { textAlign: 'right' },
  thCenter: { textAlign: 'center' },
  tableRow: {
    paddingHorizontal: space.lg,
    paddingVertical: space.sm + 4,
    backgroundColor: colors.surface,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderColor: colors.border,
  },
  tableRowLast: { borderBottomLeftRadius: radius.lg, borderBottomRightRadius: radius.lg },
  rowOpen: { backgroundColor: colors.surfaceAlt },
  tableCells: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  cellEnd: { alignItems: 'flex-end' },
  cellCenter: { alignItems: 'center' },

  restock: {
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  restockHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm + 4,
    backgroundColor: colors.crimson,
  },
  restockTitle: {
    fontFamily: fonts.body,
    flex: 1,
    fontSize: fontSize.small + 2,
    fontWeight: '700',
    color: colors.onSecondary,
  },
  restockCount: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.onSecondary,
  },
  restockBody: { padding: space.md, gap: space.sm },
  restockRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
  },
  restockName: {
    fontFamily: fonts.body,
    flex: 1,
    fontSize: fontSize.small,
    fontWeight: '500',
    color: colors.text,
  },
  restockLeft: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  restockFoot: { paddingHorizontal: space.md, paddingBottom: space.md },

  logCard: {
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.md,
    gap: space.xs,
  },
  logHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  logTitle: {
    fontFamily: fonts.body,
    fontSize: fontSize.small + 2,
    fontWeight: '700',
    color: colors.text,
  },
  logRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.sm },
  logRowRule: { borderTopWidth: 1, borderTopColor: colors.surfaceMuted },
  logName: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.text,
  },
  logDelta: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.textMuted,
    fontVariant: ['tabular-nums'],
  },
  logDeltaUp: { color: colors.primaryDark },
});
