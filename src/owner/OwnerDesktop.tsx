// Desktop owner shell (window ≥ DESKTOP_MIN_WIDTH, Dec 2026 desktop mockup): left sidebar with the
// shop and bilingual sections, a top bar per section (title, today's takings, item search on the
// counter), and the voice dock along the bottom of the main column.
import { router, usePathname } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Platform, StyleSheet, Text, TextInput, View } from 'react-native';

import { formatINR } from '@shared/money.ts';

import { type MsgKey, useT } from '@/lib/i18n';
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
  useTalkTexts,
} from '@/ui';
import { TalkButton } from '@/voice/TalkButton';

import { useHandsFree } from './handsFree';
import { HandsFreeToggle } from './HandsFreeDock';
import { sendOwnerAudio } from './ownerAudio';

import { ItemSearch } from './ItemSearch';
import { useStockView } from './stockView';
import { useOwnerVoice } from './ownerVoice';
import { ScanStockButton } from './ScanStockButton';
import { todaySummary, useToday } from './todayStore';

export type OwnerSection = 'counter' | 'orders' | 'stock' | 'settings';

/** Tab / sidebar word for each section (one language, no double labels). */
export const SECTION_WORD: Record<OwnerSection, MsgKey> = {
  counter: 'nav.counter',
  orders: 'nav.orders',
  stock: 'nav.stock',
  settings: 'nav.settings',
};

const SECTION_ICON: Record<OwnerSection, IconName> = {
  counter: 'receipt',
  orders: 'bag',
  stock: 'box',
  settings: 'settings',
};
const SECTION_TITLE: Record<OwnerSection, MsgKey> = {
  counter: 'title.counter',
  orders: 'title.orders',
  stock: 'title.stock',
  settings: 'title.settings',
};
/** Main sections in the sidebar; Settings sits in the sidebar footer. */
const SECTIONS: OwnerSection[] = ['counter', 'orders', 'stock'];
const ALL_SECTIONS: OwnerSection[] = [...SECTIONS, 'settings'];

export function useOwnerSection(): OwnerSection {
  const path = usePathname();
  return ALL_SECTIONS.find((s) => path.startsWith(`/owner/${s}`)) ?? 'counter';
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
  const signOut = useSession((s) => s.signOut);
  const section = useOwnerSection();
  const online = useOnline();
  const t = useT();

  return (
    <View style={styles.sidebar} testID="owner-sidebar">
      <View>
        <View style={styles.brand}>
          <View style={styles.brandTile}>
            <Icon name="store" size={24} color={colors.onPrimary} strokeWidth={2.25} />
          </View>
          <View style={styles.flex}>
            <Text style={styles.brandName} numberOfLines={3}>
              {shopName}
            </Text>
            <Text style={styles.brandCaption} numberOfLines={1}>
              {area ? t('common.ownerArea', { area }) : t('common.owner')}
            </Text>
          </View>
        </View>
        <View style={styles.nav} accessibilityRole="tablist">
          {SECTIONS.map((s) => {
            const on = s === section;
            const word = t(SECTION_WORD[s]);
            return (
              <PressableScale
                key={s}
                accessibilityRole="tab"
                accessibilityLabel={word}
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
                  {word}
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
            {online ? t('shell.online') : t('shell.offline')}
          </Text>
        </View>
        <PressableScale
          accessibilityRole="tab"
          accessibilityLabel={t('nav.settings')}
          accessibilityState={{ selected: section === 'settings' }}
          onPress={() => router.navigate('/owner/settings')}
          to={0.98}
          style={[styles.navItem, section === 'settings' && styles.navItemOn]}
          testID="nav-settings"
        >
          <Icon
            name="settings"
            size={22}
            color={section === 'settings' ? colors.primaryDark : colors.textMuted}
            strokeWidth={section === 'settings' ? 2.75 : 2.25}
          />
          <Text style={[styles.navText, section === 'settings' && styles.navTextOn]}>
            {t('nav.settings')}
          </Text>
        </PressableScale>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={t('common.signOut')}
          onPress={() => void signOut()}
          to={0.98}
          style={styles.navItem}
        >
          <Icon name="logout" size={22} color={colors.textMuted} />
          <Text style={styles.navText}>{t('common.signOut')}</Text>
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
  const t = useT();

  return (
    <View style={styles.topBar} testID="owner-topbar">
      <View style={styles.topLeft}>
        <Text style={styles.topTitle}>{t(SECTION_TITLE[section])}</Text>
        {section === 'stock' ? (
          stockSummary ? (
            <View style={styles.chip}>
              <Text style={styles.chipText} testID="stock-topbar-summary">
                {t('shell.stockSummary', { n: stockSummary.total, low: lowCount })}
              </Text>
            </View>
          ) : null
        ) : section === 'settings' ? null : loaded ? (
          <View style={styles.chip}>
            <Text style={styles.chipText} testID="today-summary">
              {t('common.todaySummary', {
                bills: t.n('common.bill1', 'common.billN', count),
                total: formatINR(totalPaise),
              })}
            </Text>
          </View>
        ) : null}
      </View>
      {section === 'counter' ? (
        <View style={styles.topRight}>
          <ItemSearch variant="bar" inputRef={searchRef} />
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel={t('shell.addItem')}
            onPress={() => searchRef.current?.focus()}
            style={styles.addBtn}
          >
            <Icon name="plus" size={20} color={colors.primaryDark} strokeWidth={2.75} />
            <Text style={styles.addText}>{t('shell.addItem')}</Text>
          </PressableScale>
        </View>
      ) : section === 'stock' ? (
        <View style={[styles.stockSearch]}>
          <Icon name="search" size={20} color={colors.textMuted} />
          <TextInput
            value={stockQuery}
            onChangeText={(q) => useStockView.getState().setQuery(q)}
            placeholder={t('shell.searchItem')}
            placeholderTextColor={colors.textMuted}
            style={styles.stockSearchInput}
            accessibilityLabel={t('stock.searchA11y')}
            autoCorrect={false}
            testID="stock-search"
          />
          {stockQuery ? (
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={t('common.clearSearch')}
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
  const busy = useOwnerVoice((s) => s.busy);
  const section = useOwnerSection();
  const t = useT();
  const talkTexts = useTalkTexts();
  const handsFree = useHandsFree((s) => s.state);
  const handsFreeLevel = useHandsFree((s) => s.level);
  const wakeWord = useHandsFree((s) => s.wakeWord);
  return (
    <View style={styles.dockOuter}>
      <View style={[styles.dock, shadow.md]} testID="owner-dock">
        <View style={styles.dockButton}>
          <TalkButton
            onAudio={sendOwnerAudio}
            onPressStart={() => useOwnerVoice.getState().silence()}
            busy={busy}
            disabled={!shopId}
            texts={talkTexts}
            label={t('common.holdToTalk')}
            prewarm
            compact
            hideSpaceHint
            handsFree={handsFree === 'armed' && !wakeWord ? 'listening' : handsFree}
            handsFreeLevel={handsFreeLevel}
          />
        </View>
        <View style={styles.dockTexts}>
          <HandsFreeToggle compact />
          <Text style={styles.dockLead}>
            {section === 'stock'
              ? t('shell.dockStock')
              : section === 'orders'
                ? t('shell.dockOrders')
                : t('shell.dockCounter')}
          </Text>
          <Text style={styles.dockHint}>
            {section === 'stock'
              ? t('shell.exStock')
              : section === 'orders'
                ? t('shell.exOrders')
                : t('shell.exCounter')}
          </Text>
        </View>
        {section === 'counter' && shopId ? <ScanStockButton /> : null}
        <View style={styles.shortcut}>
          <Text style={styles.dockHint}>{t('shell.shortcut')}</Text>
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
