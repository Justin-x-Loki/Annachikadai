// Easy setup screen (finale): four short steps with a progress label and Skip on each. Step 1 saves
// the shop name / UPI ID with saveShopSettings (the same call as Settings); the other steps only
// explain. Shown full screen by the owner layout while useSetupFlow().open.
import { router } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { type MsgKey, useT } from '@/lib/i18n';
import { useSession } from '@/session';
import { BigButton, colors, fonts, fontSize, Icon, type IconName, PressableScale, radius, showToast, space, ms } from '@/ui';

import { useOwnerCatalogue } from './catalogueStore';
import { isValidUpiVpa, saveShopSettings } from './settings';
import { setupProgress, useSetupFlow } from './setupFlow';

const RATE_EXAMPLES: MsgKey[] = ['setup.rateEx1', 'setup.rateEx2'];
const ICONS: IconName[] = ['store', 'box', 'mic', 'camera'];

export function SetupFlow() {
  const t = useT();
  const flow = useSetupFlow();
  const shop = useSession((s) => s.shop);
  const itemCount = useOwnerCatalogue((s) => s.items.length);
  const [name, setName] = useState(shop?.name ?? '');
  const [vpa, setVpa] = useState(shop?.upi_vpa ?? '');
  const [saving, setSaving] = useState(false);

  const vpaTrim = vpa.trim();
  const vpaBad = vpaTrim.length > 0 && !isValidUpiVpa(vpaTrim);

  const saveAndNext = async () => {
    if (!shop) return flow.next();
    const nameTrim = name.trim();
    const upiChanged = vpaTrim !== '' && vpaTrim !== shop.upi_vpa;
    const nameChanged = nameTrim !== '' && nameTrim !== shop.name;
    if (!upiChanged && !nameChanged) return flow.next();
    if (upiChanged && vpaBad) return;
    setSaving(true);
    try {
      await saveShopSettings({ upi_vpa: upiChanged ? vpaTrim : undefined, name: nameChanged ? nameTrim : undefined });
      showToast(t('settings.saved'));
      flow.next();
    } catch (e) {
      showToast(t('settings.saveFailed', { error: (e as Error).message }), 'error');
    } finally {
      setSaving(false);
    }
  };

  const leave = (to: 'stock' | 'counter') => {
    flow.finish();
    router.navigate(`/owner/${to}`);
  };

  const step = flow.step;
  let body: React.ReactNode;
  let title: string;
  if (step === 0) {
    title = t('setup.shopTitle');
    body = (
      <>
        <Text style={styles.line}>{t('setup.shopSub')}</Text>
        <Text style={styles.label}>{t('settings.shopName')}</Text>
        <TextInput
          value={name}
          onChangeText={setName}
          maxLength={80}
          accessibilityLabel={t('settings.shopName')}
          style={styles.input}
          testID="setup-name"
        />
        <Text style={styles.label}>{t('settings.upi')}</Text>
        <TextInput
          value={vpa}
          onChangeText={(v) => setVpa(v.replace(/\s/g, ''))}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="name@okaxis"
          accessibilityLabel={t('settings.upi')}
          style={[styles.input, vpaBad && styles.inputBad]}
          testID="setup-upi"
        />
        {vpaBad ? <Text style={styles.bad}>{t('setup.upiBad')}</Text> : null}
        <BigButton
          label={saving ? t('common.saving') : t('setup.saveNext')}
          icon="check"
          variant="success"
          onPress={() => void saveAndNext()}
          disabled={saving || vpaBad}
          testID="setup-save"
        />
      </>
    );
  } else if (step === 1) {
    title = t('setup.shelfTitle');
    body = (
      <>
        <Text style={styles.line}>
          {itemCount > 0 ? t('setup.shelfCount', { n: itemCount }) : t('setup.shelfNoCount')}
        </Text>
        <BigButton label={t('setup.next')} icon="chevronRight" onPress={flow.next} testID="setup-next" />
      </>
    );
  } else if (step === 2) {
    title = t('setup.rateTitle');
    body = (
      <>
        <Text style={styles.line}>{t('setup.rateSub')}</Text>
        {RATE_EXAMPLES.map((k) => (
          <View key={k} style={styles.example}>
            <Icon name="mic" size={18} color={colors.primaryDark} strokeWidth={2.5} />
            <Text style={styles.exampleText}>“{t(k)}”</Text>
          </View>
        ))}
        <Text style={styles.line}>{t('setup.rateUndo')}</Text>
        <Text style={styles.hint}>{t('setup.tryIt')}</Text>
        <BigButton label={t('setup.next')} icon="chevronRight" onPress={flow.next} testID="setup-next" />
      </>
    );
  } else {
    title = t('setup.missingTitle');
    body = (
      <>
        <Text style={styles.line}>{t('setup.missingScan')}</Text>
        <View style={styles.example}>
          <Icon name="mic" size={18} color={colors.primaryDark} strokeWidth={2.5} />
          <Text style={styles.exampleText}>“{t('setup.missingEx1')}”</Text>
        </View>
        <View style={styles.example}>
          <Icon name="mic" size={18} color={colors.primaryDark} strokeWidth={2.5} />
          <Text style={styles.exampleText}>“{t('setup.missingEx2')}”</Text>
        </View>
        <BigButton label={t('setup.openStock')} icon="box" variant="secondary" onPress={() => leave('stock')} testID="setup-open-stock" />
        <BigButton label={t('setup.startBilling')} icon="receipt" variant="success" onPress={() => leave('counter')} testID="setup-start-billing" />
      </>
    );
  }

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" testID="setup-flow">
      <View style={styles.top}>
        {step > 0 ? (
          <PressableScale accessibilityRole="button" accessibilityLabel={t('common.back')} onPress={flow.back} style={styles.topBtn} testID="setup-back">
            <Icon name="chevronLeft" size={22} color={colors.primaryDark} strokeWidth={2.5} />
          </PressableScale>
        ) : (
          <View style={styles.topBtn} />
        )}
        <Text style={styles.progress} testID="setup-progress">
          {setupProgress(flow)}
        </Text>
        <PressableScale accessibilityRole="button" accessibilityLabel={t('setup.skip')} onPress={flow.finish} style={styles.skip} testID="setup-skip">
          <Text style={styles.skipText}>{t('setup.skip')}</Text>
        </PressableScale>
      </View>
      <View style={styles.dots}>
        {ICONS.map((_, i) => (
          <View key={i} style={[styles.dot, i <= step && styles.dotOn]} />
        ))}
      </View>
      <View style={styles.badge}>
        <Icon name={ICONS[step] ?? 'store'} size={32} color={colors.onPrimary} strokeWidth={2.25} />
      </View>
      <Text style={styles.title} testID="setup-title">
        {title}
      </Text>
      {body}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  content: { flexGrow: 1, gap: space.md, padding: space.lg, width: '100%', maxWidth: 520, alignSelf: 'center' },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  topBtn: { minWidth: ms(48), minHeight: ms(48), alignItems: 'center', justifyContent: 'center' },
  progress: { fontFamily: fonts.mono, fontSize: fontSize.small, fontWeight: '700', color: colors.textMuted },
  skip: { minHeight: ms(48), paddingHorizontal: space.md, justifyContent: 'center', borderRadius: radius.pill, backgroundColor: colors.surfaceMuted },
  skipText: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '800', color: colors.primaryDark },
  dots: { flexDirection: 'row', gap: space.xs },
  dot: { flex: 1, height: 6, borderRadius: 3, backgroundColor: colors.surfaceVariant },
  dotOn: { backgroundColor: colors.primary },
  badge: {
    width: ms(64),
    height: ms(64),
    borderRadius: ms(18),
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary,
    marginTop: space.sm,
  },
  title: {
    fontFamily: fonts.display,
    fontWeight: '400',
    fontSize: fontSize.title,
    lineHeight: fontSize.title + 10,
    color: colors.text,
    textAlign: 'center',
  },
  line: { fontFamily: fonts.body, fontSize: fontSize.base, fontWeight: '500', color: colors.text },
  hint: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '600', color: colors.accent },
  label: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '700', color: colors.text },
  input: {
    fontFamily: fonts.body,
    minHeight: ms(56),
    paddingHorizontal: space.md,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    fontSize: fontSize.small + 2,
    color: colors.text,
  },
  inputBad: { borderColor: colors.danger },
  bad: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '600', color: colors.danger },
  example: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    padding: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.mint,
  },
  exampleText: { flex: 1, fontFamily: fonts.body, fontSize: fontSize.base, fontWeight: '700', color: colors.onMint },
});
