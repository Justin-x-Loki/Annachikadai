// Desktop owner shell (window ≥ DESKTOP_MIN_WIDTH, Dec 2026 desktop mockup): left sidebar with the
// shop and bilingual sections, a top bar per section (title, today's takings, item search on the
// counter), and the voice dock along the bottom of the main column.
import { router, usePathname } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Platform, StyleSheet, Text, TextInput, View } from 'react-native';

import type { Language } from '@shared/contracts/types.ts';
import { formatINR } from '@shared/money.ts';

import { useSession } from '@/session';
import {
  colors,
  fonts,
  fontSize,
  Icon,
  PressableScale,
  radius,
  shadow,
  space,
  type IconName,
} from '@/ui';
import { TalkButton } from '@/voice/TalkButton';

import { ItemSearch } from './ItemSearch';
import { useStockView } from './stockView';
import { useOwnerVoice } from './ownerVoice';
import { todaySummary, useToday } from './todayStore';

export type OwnerSection = 'counter' | 'orders' | 'stock';

export const SECTION_WORDS: Record<OwnerSection, Record<Language, string>> = {
  counter: { en: 'Bill', ta: 'பில்', hi: 'बिल' },
  orders: { en: 'Orders', ta: 'ஆர்டர்', hi: 'ऑर्डर' },
  stock: { en: 'Stock', ta: 'ஸ்டாக்', hi: 'स्टॉक' },
};

const SECTION_ICON: Record<OwnerSection, IconName> = {
  counter: 'receipt',
  orders: 'bag',
  stock: 'box',
};
const SECTION_TITLE: Record<OwnerSection, string> = {
  counter: 'Billing Counter',
  orders: 'Orders',
  stock: 'Stock Inventory',
};
const SECTIONS: OwnerSection[] = ['counter', 'orders', 'stock'];

export function useOwnerSection(): OwnerSection {
  const path = usePathname();
  return SECTIONS.find((s) => path.startsWith(`/owner/${s}`)) ?? 'counter';
}

function useOnline(): boolean {
  const [online, setOnline] = useState(() =>
    Platform.OS === 'web' && typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

export function OwnerSidebar() {
  const shopName = useSession((s) => s.shop?.name ?? 'My shop');
  const area = useSession((s) => s.shop?.area);
  const lang: Language = useSession((s) => s.shop?.languages[0]) ?? 'en';
  const signOut = useSession((s) => s.signOut);
  const section = useOwnerSection();
  const online = useOnline();

  return (
    <View style={styles.sidebar} testID="owner-sidebar">
      <View>
        <View style={styles.brand}>
          <View style={styles.brandTile}>
            <Icon name="store" size={24} color={colors.onPrimary} strokeWidth={2.25} />
          </View>
          <View style={styles.flex}>
            <Text style={styles.brandName} numberOfLines={2}>
              {shopName}
            </Text>
            <Text style={styles.brandCaption} numberOfLines={1}>
              {area ? `Owner · ${area}` : 'Owner'}
            </Text>
          </View>
        </View>
        <View style={styles.nav} accessibilityRole="tablist">
          {SECTIONS.map((s) => {
            const on = s === section;
            const words = SECTION_WORDS[s];
            return (
              <PressableScale
                key={s}
                accessibilityRole="tab"
                accessibilityLabel={words.en}
                accessibilityState={{ selected: on }}
                onPress={() => router.navigate(`/owner/${s}`)}
                to={0.98}
                style={[styles.navItem, on && styles.navItemOn]}
                testID={`nav-${s}`}
              >
                <Icon
                  name={SECTION_ICON[s]}
                  size={24}
                  color={on ? colors.primaryDark : colors.textMuted}
                  strokeWidth={on ? 2.75 : 2.25}
                />
                <Text style={[styles.navText, on && styles.navTextOn]} numberOfLines={1}>
                  {lang !== 'en' ? `${words[lang]} · ${words.en}` : words.en}
                </Text>
              </PressableScale>
            );
          })}
        </View>
      </View>
      <View style={styles.sideFoot}>
        <View style={[styles.status, !online && styles.statusOff]}>
          <View style={[styles.statusDot, !online && styles.statusDotOff]} />
          <Text style={[styles.statusText, !online && styles.statusTextOff]}>
            {online ? 'Counter · Online' : 'Counter · Offline'}
          </Text>
        </View>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel="Sign out"
          onPress={() => void signOut()}
          to={0.98}
          style={styles.navItem}
        >
          <Icon name="logout" size={22} color={colors.textMuted} />
          <Text style={styles.navText}>Sign out</Text>
        </PressableScale>
      </View>
    </View>
  );
}

export function OwnerTopBar() {
  const section = useOwnerSection();
  const bills = useToday((s) => s.bills);
  const loaded = useToday((s) => s.loaded);
  const { count, totalPaise } = todaySummary(bills);
  const searchRef = useRef<ComponentRef<typeof TextInput>>(null);
  const stockQuery = useStockView((s) => s.query);
  const stockSummary = useStockView((s) => s.summary);
  const lowCount = stockSummary ? stockSummary.low + stockSummary.out : 0;

  return (
    <View style={styles.topBar} testID="owner-topbar">
      <View style={styles.topLeft}>
        <Text style={styles.topTitle}>{SECTION_TITLE[section]}</Text>
        {section === 'stock' ? (
          stockSummary ? (
            <View style={styles.chip}>
              <Text style={styles.chipText} testID="stock-topbar-summary">
                {stockSummary.total} items · {lowCount} low stock
              </Text>
            </View>
          ) : null
        ) : loaded ? (
          <View style={styles.chip}>
            <Text style={styles.chipText} testID="today-summary">
              {count} {count === 1 ? 'bill' : 'bills'} · {formatINR(totalPaise)} today
            </Text>
          </View>
        ) : null}
      </View>
      {section === 'counter' ? (
        <View style={styles.topRight}>
          <ItemSearch variant="bar" inputRef={searchRef} />
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel="Add item"
            onPress={() => searchRef.current?.focus()}
            style={styles.addBtn}
          >
            <Icon name="plus" size={20} color={colors.primaryDark} strokeWidth={2.75} />
            <Text style={styles.addText}>Add item</Text>
          </PressableScale>
        </View>
      ) : section === 'stock' ? (
        <View style={[styles.stockSearch]}>
          <Icon name="search" size={20} color={colors.textMuted} />
          <TextInput
            value={stockQuery}
            onChangeText={(q) => useStockView.getState().setQuery(q)}
            placeholder="Search item…"
            placeholderTextColor={colors.textMuted}
            style={styles.stockSearchInput}
            accessibilityLabel="Search stock"
            autoCorrect={false}
            testID="stock-search"
          />
          {stockQuery ? (
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel="Clear search"
              onPress={() => useStockView.getState().setQuery('')}
              to={0.9}
            >
              <Icon name="x" size={18} color={colors.textMuted} strokeWidth={2.5} />
            </PressableScale>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** Voice dock along the bottom of the main column; one button for every section. */
export function OwnerDesktopDock() {
  const shopId = useSession((s) => s.shop?.id ?? null);
  const lang: Language = useSession((s) => s.shop?.languages[0]) ?? 'en';
  const busy = useOwnerVoice((s) => s.busy);
  const section = useOwnerSection();
  const spoken =
    lang === 'ta'
      ? 'Tamil or English'
      : lang === 'hi'
        ? 'Hindi or English'
        : 'English, Tamil or Hindi';
  return (
    <View style={styles.dockOuter}>
      <View style={[styles.dock, shadow.md]} testID="owner-dock">
        <View style={styles.dockButton}>
          <TalkButton
            onAudio={(wav) => useOwnerVoice.getState().sendAudio(wav)}
            onPressStart={() => useOwnerVoice.getState().silence()}
            busy={busy}
            disabled={!shopId}
            prewarm
            compact
            hideSpaceHint
          />
        </View>
        <View style={styles.dockTexts}>
          <Text style={styles.dockLead}>
            {section === 'stock'
              ? `Update stock by voice in ${spoken}`
              : section === 'orders'
                ? `Handle orders by voice in ${spoken}`
                : `Speak in ${spoken} to add items`}
          </Text>
          <Text style={styles.dockHint}>
            {section === 'stock'
              ? 'Example: “Maal aaya, 20 Toor Dal” or “Surf evlo irukku?”'
              : section === 'orders'
                ? 'Example: “4521 ready” or “4521 pickup”'
                : 'Example: “2 Colgate 100 g” or “Bill 1 close”'}
          </Text>
        </View>
        <View style={styles.shortcut}>
          <Text style={styles.dockHint}>Shortcut</Text>
          <View style={styles.kbd}>
            <Text style={styles.kbdText}>Space</Text>
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  sidebar: {
    width: 260,
    backgroundColor: colors.surface,
    borderRightWidth: 1,
    borderRightColor: colors.border,
    justifyContent: 'space-between',
  },
  brand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm + 4,
    padding: space.md,
    minHeight: 76,
    backgroundColor: colors.primary,
  },
  brandTile: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    backgroundColor: 'rgba(255,255,255,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandName: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.onPrimary,
  },
  brandCaption: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: 'rgba(255,255,255,0.9)',
  },
  nav: { padding: space.md, gap: space.xs },
  navItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm + 4,
    minHeight: 56,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
  },
  navItemOn: { backgroundColor: colors.surfaceVariant },
  navText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.textMuted,
    flexShrink: 1,
  },
  navTextOn: { color: colors.primaryDark, fontWeight: '700' },
  sideFoot: { padding: space.md, gap: space.sm, borderTopWidth: 1, borderTopColor: colors.border },
  status: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.sm + 4,
    paddingVertical: space.sm,
    borderRadius: radius.sm,
    backgroundColor: colors.mint,
  },
  statusOff: { backgroundColor: colors.dangerSoft },
  statusDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.secondary },
  statusDotOff: { backgroundColor: colors.danger },
  statusText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.onMint,
  },
  statusTextOff: { color: colors.danger },
  topBar: {
    zIndex: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.md,
    minHeight: 76,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm + 4,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  topLeft: { flexDirection: 'row', alignItems: 'center', gap: space.md, flexShrink: 1 },
  topTitle: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '700',
    color: colors.text,
  },
  chip: {
    paddingHorizontal: space.sm + 2,
    paddingVertical: 4,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceMuted,
  },
  chipText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.textMuted,
    fontVariant: ['tabular-nums'],
  },
  stockSearch: {
    width: 340,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    minHeight: 48,
    paddingHorizontal: space.md,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
  },
  stockSearchInput: {
    fontFamily: fonts.body,
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    fontSize: fontSize.small,
    color: colors.text,
  },
  topRight: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    minHeight: 48,
    paddingHorizontal: space.md,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  addText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.text,
  },
  dockOuter: {
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
    paddingTop: space.sm,
    backgroundColor: colors.bg,
  },
  dock: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.lg,
    padding: space.sm + 4,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  dockButton: { width: 340 },
  dockTexts: { flex: 1, minWidth: 0, gap: 2 },
  dockLead: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.text,
  },
  dockHint: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.textMuted,
  },
  shortcut: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingRight: space.sm },
  kbd: {
    paddingHorizontal: space.sm,
    paddingVertical: 4,
    borderRadius: 4,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
  },
  kbdText: {
    fontFamily: fonts.mono,
    fontSize: fontSize.small,
    fontWeight: '500',
    color: colors.text,
  },
});
