// One talk dock for every owner tab (audit 3.2 step 4, F3). Rendered by app/owner/_layout.tsx
// above the tab bar, so Counter, Orders and Stock share one button, and the close sheet opens as an
// overlay above the dock instead of a Modal: the button stays reachable while the QR is showing.
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { useT } from '@/lib/i18n';
import { useSession } from '@/session';
import { colors, fonts, fontSize, radius, shadow, space, useTalkTexts } from '@/ui';
import { TalkButton } from '@/voice/TalkButton';

import { toggleHandsFree, useHandsFree } from './handsFree';
import { useOwnerSection } from './OwnerDesktop';
import { sendOwnerAudio } from './ownerAudio';
import { useOwnerVoice } from './ownerVoice';
import { ScanStockButton } from './ScanStockButton';

export interface OwnerDockProps {
  /** Show the typed-entry box under the button (the counter's "More" panel can host it instead). */
  typed?: boolean;
}

export function OwnerDock({ typed = false }: OwnerDockProps) {
  const shopId = useSession((s) => s.shop?.id ?? null);
  const busy = useOwnerVoice((s) => s.busy);
  const t = useT();
  const talkTexts = useTalkTexts();
  // Full height (140) when there is room; on a short phone the 96 px version keeps the bill in view.
  const short = useWindowDimensions().height < 820;
  const handsFree = useHandsFree((s) => s.state);
  const handsFreeLevel = useHandsFree((s) => s.level);
  const wakeWord = useHandsFree((s) => s.wakeWord);
  // One button: hold = hold-to-talk, a quick tap = the old HandsFreeToggle's action. Where hands-free
  // is unavailable (or no shop), onTap is left out and a short press behaves exactly as before.
  const hfSupported = useHandsFree((s) => s.supported);
  const canTap = hfSupported && !!shopId;
  const hfOn = handsFree !== 'off';
  // Scan UX: the camera is visible on the bill page too (it was only under More there).
  const counter = useOwnerSection() === 'counter';
  return (
    <View style={[styles.dock, shadow.lg]} testID="owner-dock">
      <View style={styles.inner}>
        {canTap && hfOn && handsFree !== 'asleep' ? (
          <Text style={styles.hfOn} numberOfLines={1} accessibilityLiveRegion="polite" testID="handsfree-on">
            {t('hf.onTapToStop')}
          </Text>
        ) : null}
        <View style={styles.talkRow}>
          <View style={styles.talk}>
            <TalkButton
              onAudio={sendOwnerAudio}
              onText={typed ? (text) => useOwnerVoice.getState().sendText(text) : undefined}
              onPressStart={() => useOwnerVoice.getState().silence()}
              onTap={canTap ? () => void toggleHandsFree() : undefined}
              busy={busy}
              disabled={!shopId}
              texts={talkTexts}
              label={canTap ? t('hf.holdOrTap') : t('common.holdToTalk')}
              prewarm
              compact={short}
              handsFree={handsFree === 'armed' && !wakeWord ? 'listening' : handsFree}
              handsFreeLevel={handsFreeLevel}
            />
          </View>
          {/* Reliability fix 6: the camera is a labelled button beside the talk button on the bill page. */}
          {counter && shopId ? <ScanStockButton beside compact={short} /> : null}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  dock: {
    padding: space.sm + 4,
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.lg + 4,
    borderTopRightRadius: radius.lg + 4,
  },
  inner: { width: '100%', maxWidth: 900, alignSelf: 'center' },
  talkRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  talk: { flex: 1, minWidth: 0 },
  hfOn: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '800',
    color: colors.secondary,
    textAlign: 'center',
    marginBottom: 6,
  },
});
