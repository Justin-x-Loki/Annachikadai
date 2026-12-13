// First run for an owner whose shop has no language yet (shops.onboarded_at is null, 0015):
// one screen, three big language buttons that each speak a greeting, then Continue keeps the choice
// on this device and stamps the shop's onboarded_at through update_shop_settings.
import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import type { Language } from '@shared/contracts/types.ts';

import { setUiLanguage, useT } from '@/lib/i18n';
import { useSession } from '@/session';
import { stopSpeaking } from '@/lib/speak';
import { BigButton, colors, fonts, fontSize, Icon, LanguageButtons, showToast, space, ms } from '@/ui';

import { finishOnboarding } from './settings';
import { useSetupFlow } from './setupFlow';

export function OwnerOnboarding({ initial }: { initial: Language }) {
  const t = useT();
  const [lang, setLang] = useState<Language>(initial);
  const [saving, setSaving] = useState(false);

  const pick = (l: Language) => {
    setLang(l);
    setUiLanguage(l); // the screen switches at once
  };
  const go = async () => {
    setSaving(true);
    try {
      stopSpeaking();
      await finishOnboarding(lang);
      // Then the skippable easy-setup tour, once per device.
      useSetupFlow.getState().startIfNew(useSession.getState().shop?.id ?? null);
    } catch (e) {
      showToast(t('settings.saveFailed', { error: (e as Error).message }), 'error');
      setSaving(false);
    }
  };

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content} testID="onboarding">
      <View style={styles.badge}>
        <Icon name="store" size={36} color={colors.onPrimary} strokeWidth={2.25} />
      </View>
      <Text style={styles.title}>{t('onboard.title')}</Text>
      <Text style={styles.sub}>{t('onboard.sub')}</Text>
      <LanguageButtons value={lang} onChange={pick} testIDPrefix="onboard-lang" />
      <BigButton
        label={t('onboard.continue')}
        icon="chevronRight"
        variant="success"
        onPress={() => void go()}
        disabled={saving}
        testID="onboard-continue"
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  content: {
    flexGrow: 1,
    justifyContent: 'center',
    gap: space.lg,
    padding: space.lg,
    width: '100%',
    maxWidth: 520,
    alignSelf: 'center',
  },
  badge: {
    width: ms(72),
    height: ms(72),
    borderRadius: ms(20),
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary,
  },
  title: {
    fontFamily: fonts.display,
    fontWeight: '400',
    fontSize: fontSize.title,
    lineHeight: fontSize.title + 10,
    color: colors.text,
    textAlign: 'center',
  },
  sub: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '500',
    color: colors.textMuted,
    textAlign: 'center',
  },
});
