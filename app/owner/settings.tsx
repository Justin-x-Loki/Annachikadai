// Owner Settings (round 4): language, UPI ID with a live ₹1 QR preview, shop name, clear all
// bills, sign out. Desktop: from the sidebar. Phone: the gear in the header.
// The language stays on this device; the UPI ID and shop name are saved for the whole shop through
// update_shop_settings (0015), both via src/owner/settings.ts.
import { buildUpiUri } from '@shared/upi.ts';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';

import type { Language } from '@shared/contracts/types.ts';

import { loadOwnerLanguageChoice, t as tr, useT, useUiLanguage } from '@/lib/i18n';
import { useBillStore } from '@/owner/billStore';
import { useAutoStart } from '@/owner/handsFree';
import { useOwnerVoice } from '@/owner/ownerVoice';
import { isDemoUpi, isValidUpiVpa, saveOwnerLanguage, saveShopSettings } from '@/owner/settings';
import { useSetupFlow } from '@/owner/setupFlow';
import { useSession } from '@/session';
import {
  BigButton,
  colors,
  fonts,
  fontSize,
  Icon,
  LanguageButtons,
  PressableScale,
  radius,
  shadow,
  showToast,
  space,
  type IconName,
  ms,
} from '@/ui';
import { SpeechSettingsCard } from '@/voice/SpeechSettingsCard';

export default function Settings() {
  const t = useT();
  const shop = useSession((s) => s.shop);
  const signOut = useSession((s) => s.signOut);
  const openBills = useBillStore((s) => Object.values(s.bills).filter(Boolean).length);
  const autoStart = useAutoStart((s) => s.on);

  // null = show the saved value; a string = what the owner is typing.
  const [vpaDraft, setVpa] = useState<string | null>(null);
  const [nameDraft, setName] = useState<string | null>(null);
  const vpa = vpaDraft ?? shop?.upi_vpa ?? '';
  const name = nameDraft ?? shop?.name ?? '';
  const [saving, setSaving] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    if (!confirmClear) return;
    const tm = setTimeout(() => setConfirmClear(false), 3000);
    return () => clearTimeout(tm);
  }, [confirmClear]);

  const lang = useUiLanguage();
  const vpaTrim = vpa.trim();
  const vpaOk = isValidUpiVpa(vpaTrim);
  const nameTrim = name.trim().replace(/\s+/g, ' ');
  const dirty = !!shop && (vpaTrim !== shop.upi_vpa || (nameTrim !== '' && nameTrim !== shop.name));
  const canSave = !!shop?.settings_available && dirty && vpaOk && nameTrim.length > 0 && !saving;

  const previewUri = useMemo(() => {
    if (!vpaOk) return null;
    try {
      return buildUpiUri({ vpa: vpaTrim, name: nameTrim || shop?.name || '', amountPaise: 100 });
    } catch {
      return null;
    }
  }, [vpaOk, vpaTrim, nameTrim, shop?.name]);

  // Compared with this device's own choice, not the shop default: tapping the default keeps it here.
  const pickLanguage = (l: Language) => {
    if (l === loadOwnerLanguageChoice()) return;
    saveOwnerLanguage(l);
    showToast(tr('settings.languageSaved'));
  };

  const save = async () => {
    if (!canSave || !shop) return;
    setSaving(true);
    try {
      await saveShopSettings({
        upi_vpa: vpaTrim !== shop.upi_vpa ? vpaTrim : undefined,
        name: nameTrim !== shop.name ? nameTrim : undefined,
      });
      setVpa(null);
      setName(null);
      showToast(t('settings.saved'));
    } catch (e) {
      showToast(t('settings.saveFailed', { error: (e as Error).message }), 'error');
    } finally {
      setSaving(false);
    }
  };

  const clearBills = () => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setConfirmClear(false);
    useBillStore.getState().clearAll();
    useOwnerVoice.getState().clear();
    showToast(t('counter.cleared'));
  };

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      testID="settings-screen"
    >
      {shop && !shop.settings_available ? (
        <View style={styles.warn} accessibilityRole="alert">
          <Icon name="alert" size={22} color={colors.warn} strokeWidth={2.5} />
          <Text style={styles.warnText}>{t('settings.needMigration')}</Text>
        </View>
      ) : null}

      <Section icon="sparkle" title={t('settings.language')} hint={t('settings.languageHint')}>
        <LanguageButtons
          value={lang}
          onChange={pickLanguage}
          testIDPrefix="settings-lang"
        />
      </Section>

      <Section icon="qr" title={t('settings.upi')} hint={t('settings.upiHint')}>
        <TextInput
          value={vpa}
          onChangeText={(v) => setVpa(v.replace(/\s/g, ''))}
          autoCapitalize="none"
          autoCorrect={false}
          inputMode="email"
          placeholder="name@okaxis"
          placeholderTextColor={colors.textMuted}
          accessibilityLabel={t('settings.upi')}
          style={[styles.input, !vpaOk && vpa.length > 0 && styles.inputBad]}
          testID="settings-upi"
        />
        {!vpaOk && vpa.length > 0 ? (
          <Text style={styles.bad} testID="settings-upi-error">
            {t('settings.upiInvalid')}
          </Text>
        ) : null}
        {vpaOk && isDemoUpi(vpaTrim) ? (
          <View style={styles.warn} testID="settings-upi-demo">
            <Icon name="alert" size={20} color={colors.warn} strokeWidth={2.5} />
            <Text style={styles.warnText}>{t('settings.upiDemo')}</Text>
          </View>
        ) : null}

        <Text style={styles.label}>{t('settings.shopName')}</Text>
        <TextInput
          value={name}
          onChangeText={setName}
          maxLength={80}
          accessibilityLabel={t('settings.shopName')}
          style={styles.input}
          testID="settings-name"
        />

        <View style={[styles.preview, shadow.sm]} testID="settings-qr-preview">
          <Text style={styles.previewTitle}>{t('settings.preview')}</Text>
          {previewUri ? (
            <View style={styles.qrFrame}>
              <QRCode value={previewUri} size={150} color={colors.text} />
            </View>
          ) : (
            <View style={[styles.qrFrame, styles.qrEmpty]}>
              <Icon name="qr" size={48} color={colors.border} />
            </View>
          )}
          <Text style={styles.payeeLabel}>{t('settings.payee')}</Text>
          <Text style={styles.payee} testID="settings-payee">
            {nameTrim || shop?.name}
          </Text>
          <Text style={styles.payeeVpa}>{vpaTrim || '—'}</Text>
        </View>

        <BigButton
          label={saving ? t('common.saving') : t('common.save')}
          icon="check"
          variant="success"
          onPress={() => void save()}
          disabled={!canSave}
          testID="settings-save"
        />
      </Section>

      <Section icon="mic" title={t('settings.handsFreeTitle')} hint={t('settings.handsFreeHint')}>
        <PressableScale
          accessibilityRole="switch"
          accessibilityState={{ checked: autoStart }}
          aria-checked={autoStart}
          accessibilityLabel={t('settings.handsFreeAuto')}
          onPress={() => useAutoStart.getState().set(!autoStart)}
          style={styles.switchRow}
          testID="settings-handsfree-auto"
        >
          <Text style={[styles.label, styles.flex]}>{t('settings.handsFreeAuto')}</Text>
          <View style={[styles.track, autoStart && styles.trackOn]}>
            <View style={[styles.knob, autoStart && styles.knobOn]} />
          </View>
        </PressableScale>
      </Section>

      <SpeechSettingsCard />

      <Section icon="sparkle" title={t('settings.setupAgain')} hint={t('settings.setupHint')}>
        <BigButton
          label={t('settings.setupAgain')}
          icon="chevronRight"
          variant="secondary"
          onPress={() => useSetupFlow.getState().start(shop?.id ?? null)}
          testID="settings-setup-again"
        />
      </Section>

      <Section icon="user" title={t('settings.account')}>
        <Text style={styles.hint}>{t('settings.clearBillsHint')}</Text>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={t('settings.clearBills')}
          onPress={clearBills}
          disabled={openBills === 0}
          style={[
            styles.clearAll,
            confirmClear && styles.clearAllArmed,
            openBills === 0 && styles.off,
          ]}
          testID="settings-clear-bills"
        >
          <Text style={[styles.clearAllText, confirmClear && styles.clearAllTextArmed]}>
            {openBills === 0
              ? t('settings.noOpenBills')
              : confirmClear
                ? t('settings.clearConfirm')
                : t('settings.clearBills')}
          </Text>
        </PressableScale>
        <BigButton
          label={t('common.signOut')}
          icon="logout"
          variant="secondary"
          onPress={() => void signOut()}
          testID="settings-signout"
        />
      </Section>
    </ScrollView>
  );
}

function Section({
  icon,
  title,
  hint,
  children,
}: {
  icon: IconName;
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <View style={[styles.card, shadow.sm]}>
      <View style={styles.cardHead}>
        <View style={styles.cardIcon}>
          <Icon name={icon} size={20} color={colors.primaryDark} strokeWidth={2.5} />
        </View>
        <Text style={styles.cardTitle}>{title}</Text>
      </View>
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: ms(48) },
  track: { width: ms(52), height: ms(30), borderRadius: ms(15), backgroundColor: '#BDC9CA', padding: 3, justifyContent: 'center' },
  trackOn: { backgroundColor: colors.secondary },
  knob: { width: ms(24), height: ms(24), borderRadius: ms(12), backgroundColor: '#FFFFFF' },
  knobOn: { alignSelf: 'flex-end' },
  content: {
    padding: space.md,
    gap: space.md,
    paddingBottom: space.xl,
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
  },
  card: {
    gap: space.sm + 4,
    padding: space.md,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  cardIcon: {
    width: ms(36),
    height: ms(36),
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceVariant,
  },
  cardTitle: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '700',
    color: colors.text,
  },
  hint: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '500',
    color: colors.textMuted,
  },
  label: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.text,
  },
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
  inputBad: { borderColor: colors.danger, borderWidth: 2 },
  bad: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '700', color: colors.danger },
  warn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    padding: space.sm + 4,
    borderRadius: radius.md,
    backgroundColor: colors.warnBg,
    borderWidth: 1,
    borderColor: '#FFDBC8',
  },
  warnText: {
    fontFamily: fonts.body,
    flex: 1,
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.warn,
  },
  preview: {
    alignItems: 'center',
    gap: space.xs,
    padding: space.md,
    borderRadius: radius.lg,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
  },
  previewTitle: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.textMuted,
  },
  qrFrame: { padding: space.sm, borderRadius: radius.md, backgroundColor: colors.surface },
  qrEmpty: { width: ms(166), height: ms(166), alignItems: 'center', justifyContent: 'center' },
  payeeLabel: {
    fontFamily: fonts.body,
    marginTop: space.xs,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.textMuted,
  },
  payee: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '800',
    color: colors.text,
    textAlign: 'center',
  },
  payeeVpa: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: colors.primaryDark,
  },
  clearAll: {
    minHeight: ms(56),
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    borderWidth: 2,
    borderColor: colors.danger,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clearAllArmed: { backgroundColor: colors.danger },
  clearAllText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.danger,
  },
  clearAllTextArmed: { color: colors.onDanger },
  off: { opacity: 0.5 },
});
