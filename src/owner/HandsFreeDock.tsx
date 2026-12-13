// Hands-free in the owner UI (round 4 integration). <HandsFreeHost/> mounts the one listening
// session in the owner layout and applies the safety rules (src/owner/handsFree.ts);
// <HandsFreeToggle/> is the dock's second control: tap once to listen, tap again to stop, with an
// always-visible state and live level in the UI language. Hold-to-talk keeps working throughout.
import { useEffect, useRef, type ReactNode } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';

import { getUiLanguage, t as tr, useT } from '@/lib/i18n';
import { useSession } from '@/session';
import {
  colors,
  fonts,
  fontSize,
  Icon,
  PressableScale,
  radius,
  showToast,
  space,
  talkTexts,
  ms,
} from '@/ui';
import { useListeningSession } from '@/voice/useListeningSession';
import type { RecorderError } from '@/voice/types';

import { useCloseFlow } from './closeFlow';
import {
  countHandsFreeResult,
  dropHandsFreeUtterance,
  handsFreeStatus,
  isHandsFreeOn,
  scanPausePlan,
  stopHandsFree,
  toggleHandsFree,
  useHandsFree,
} from './handsFree';
import { sendOwnerAudio } from './ownerAudio';
import { useOwnerUi } from './ownerUi';
import { sayInUiLanguage, useOwnerVoice } from './ownerVoice';

function micErrorText(code: RecorderError | 'failed'): string {
  const x = talkTexts(getUiLanguage());
  switch (code) {
    case 'permission_denied':
      return x.errPermission;
    case 'no_device':
      return x.errNoDevice;
    case 'unsupported':
      return x.errUnsupported;
    case 'too_long':
      return x.errTooLong;
    default:
      return x.errFailed;
  }
}

function announce(text: string) {
  sayInUiLanguage(text);
  showToast(text, 'error');
}

export function HandsFreeHost() {
  const shopId = useSession((s) => s.shop?.id ?? null);
  const hf = useListeningSession({
    async onUtterance(wav) {
      // A close is counting down (or being written): this speech could land on that bill.
      // Scan-fix: the camera sheet is open; only its own talk control sends audio.
      if (dropHandsFreeUtterance(useCloseFlow.getState().phase, useOwnerUi.getState().scanOpen)) return;
      if (useOwnerVoice.getState().busy) return;
      const before = useOwnerVoice.getState().lastRun?.n;
      await sendOwnerAudio(wav);
      const r = useOwnerVoice.getState().lastRun;
      if (!r || r.n === before) return;
      if (countHandsFreeResult(r.ok)) {
        stopHandsFree();
        announce(tr('hf.offErrors', { reason: r.text }));
      }
    },
    onError(code) {
      stopHandsFree();
      announce(tr('hf.offMic', { reason: micErrorText(code) }));
    },
  });
  const { state, level, supported, wakeWord, start, stop, toggle } = hf;

  useEffect(() => {
    useHandsFree.setState({ state, level, supported, wakeWord: wakeWord === 'porcupine' });
  }, [state, level, supported, wakeWord]);

  useEffect(() => {
    useHandsFree.setState({ controls: { start, stop, toggle } });
    return () => useHandsFree.setState({ controls: null, state: 'off', level: 0 });
  }, [start, stop, toggle]);

  // Scan-fix: suspended while the camera sheet is open, back on when it closes.
  const scanOpen = useOwnerUi((s) => s.scanOpen);
  const pausedByScan = useRef(false);
  useEffect(() => {
    const hfState = useHandsFree.getState();
    const plan = scanPausePlan({ scanOpen, on: isHandsFreeOn(hfState.state), pausedByScan: pausedByScan.current, userStopped: hfState.userStopped });
    if (plan === 'pause') {
      pausedByScan.current = true;
      hfState.controls?.stop();
      showToast(tr('hf.scanPaused'), 'info');
    } else if (plan === 'resume') {
      pausedByScan.current = false;
      void hfState.controls?.start();
    } else if (!scanOpen) {
      pausedByScan.current = false;
    }
  }, [scanOpen]);

  // Off when the tab is hidden (phone locked, another app, another tab).
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const onVis = () => {
      if (document.hidden) stopHandsFree();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // Off on shop switch and on sign-out (shop becomes null). The layout unmount also disposes it.
  const lastShop = useRef(shopId);
  useEffect(() => {
    if (lastShop.current === shopId) return;
    lastShop.current = shopId;
    stopHandsFree();
  }, [shopId]);

  return null;
}

/** `extra`: shown at the end of the row (the counter's camera button). */
export function HandsFreeToggle({ compact = false, extra }: { compact?: boolean; extra?: ReactNode }) {
  const t = useT();
  const state = useHandsFree((s) => s.state);
  const level = useHandsFree((s) => s.level);
  const supported = useHandsFree((s) => s.supported);
  const wakeWord = useHandsFree((s) => s.wakeWord);
  const shopId = useSession((s) => s.shop?.id ?? null);
  const closing = useCloseFlow((s) => dropHandsFreeUtterance(s.phase));
  const on = isHandsFreeOn(state);
  const status = handsFreeStatus(state, closing, wakeWord);
  const live = state === 'listening' || state === 'hearing';

  return (
    <View style={[styles.row, compact && styles.rowCompact]}>
      <PressableScale
        accessibilityRole="switch"
        accessibilityState={{ checked: on, disabled: !supported || !shopId }}
        aria-checked={on}
        accessibilityLabel={on ? t('hf.toggleOnA11y') : t('hf.toggleOffA11y')}
        disabled={!supported || !shopId}
        onPress={() => void toggleHandsFree()}
        style={[styles.toggle, on && styles.toggleOn, (!supported || !shopId) && styles.toggleOff]}
        testID="handsfree-toggle"
      >
        <View style={[styles.knobTrack, on && styles.knobTrackOn]}>
          <View style={[styles.knob, on && styles.knobOn]} />
        </View>
        <Icon name="mic" size={18} color={on ? '#FFFFFF' : colors.text} strokeWidth={2.5} />
        <Text style={[styles.toggleText, on && styles.toggleTextOn]} numberOfLines={1}>
          {t('hf.toggle')}
        </Text>
      </PressableScale>
      <PressableScale
        accessibilityRole="button"
        accessibilityLiveRegion="polite"
        disabled={state !== 'asleep'}
        onPress={() => void useHandsFree.getState().controls?.start()}
        style={styles.status}
        testID="handsfree-status"
      >
        <Text
          style={[styles.statusText, !on && styles.statusMuted]}
          numberOfLines={compact ? 1 : 2}
        >
          {!supported ? t('hf.unsupported') : status ? t(status) : t('hf.offHint')}
        </Text>
        {on ? (
          <View style={styles.meterTrack} testID="handsfree-level">
            <View
              style={[
                styles.meter,
                live ? styles.meterLive : styles.meterIdle,
                { width: `${Math.round(Math.min(1, Math.max(0.04, level)) * 100)}%` },
              ]}
            />
          </View>
        ) : null}
      </PressableScale>
      {extra}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.sm },
  rowCompact: { marginBottom: 6 },
  toggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: ms(44),
    paddingHorizontal: space.sm + 2,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  toggleOn: { backgroundColor: colors.secondary, borderColor: colors.secondary },
  toggleOff: { opacity: 0.5 },
  toggleText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '800',
    color: colors.text,
  },
  toggleTextOn: { color: '#FFFFFF' },
  knobTrack: {
    width: ms(30),
    height: 18,
    borderRadius: 9,
    backgroundColor: '#BDC9CA',
    justifyContent: 'center',
    paddingHorizontal: 2,
  },
  knobTrackOn: { backgroundColor: 'rgba(255,255,255,0.45)' },
  knob: { width: 14, height: 14, borderRadius: 7, backgroundColor: '#FFFFFF' },
  knobOn: { alignSelf: 'flex-end' },
  status: { flex: 1, minWidth: 0, gap: 4 },
  statusText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '800',
    color: colors.text,
  },
  statusMuted: { color: colors.textMuted, fontWeight: '600' },
  meterTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.surfaceVariant,
    overflow: 'hidden',
  },
  meter: { height: 6, borderRadius: 3 },
  meterLive: { backgroundColor: colors.secondary },
  meterIdle: { backgroundColor: '#BDC9CA' },
});
