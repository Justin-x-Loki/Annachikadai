// Form fields for a new item, shared by the Add item sheet and ProductConfirmCard, plus the date
// box used for expiry dates (typed DD/MM/YYYY, kept as YYYY-MM-DD).
import { useState } from 'react';
import { StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';

import { useT } from '@/lib/i18n';
import { colors, fonts, fontSize, PressableScale, radius, space, ms } from '@/ui';

import { isIsoDay, parseDayInput } from './expiry';
import type { ProductDraft } from './productDraft';

/** YYYY-MM-DD -> DD/MM/YYYY for display. */
export function dayToText(iso: string | null | undefined): string {
  if (!iso || !isIsoDay(iso)) return '';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

export function DateField({
  value,
  onChange,
  label,
  testID,
  compact = false,
}: {
  /** YYYY-MM-DD or '' */
  value: string;
  onChange(iso: string): void;
  label?: string;
  testID?: string;
  compact?: boolean;
}) {
  const t = useT();
  const [draft, setDraft] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const commit = () => {
    if (draft === null) return;
    if (!draft.trim()) {
      setBad(false);
      setDraft(null);
      onChange('');
      return;
    }
    const iso = parseDayInput(draft);
    if (!iso) {
      setBad(true);
      return;
    }
    setBad(false);
    setDraft(null);
    onChange(iso);
  };
  return (
    <View style={styles.field}>
      {label ? <Text style={styles.label}>{label}</Text> : null}
      <TextInput
        value={draft ?? dayToText(value)}
        onChangeText={(v) => {
          setDraft(v.replace(/[^0-9/.\- ]/g, '').slice(0, 10));
          setBad(false);
        }}
        onBlur={commit}
        onSubmitEditing={commit}
        placeholder={t('stock.expiryPlaceholder')}
        placeholderTextColor={colors.textMuted}
        inputMode="numeric"
        accessibilityLabel={label ?? t('stock.expiry')}
        style={[styles.input, compact && styles.inputCompact, bad && styles.inputBad]}
        testID={testID}
      />
      {bad ? <Text style={styles.bad}>{t('stock.badDate')}</Text> : null}
    </View>
  );
}

function Field({
  label,
  error,
  ...input
}: TextInputProps & { label: string; error?: boolean }) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        placeholderTextColor={colors.textMuted}
        accessibilityLabel={label}
        {...input}
        style={[styles.input, error && styles.inputBad]}
      />
    </View>
  );
}

export interface ProductFieldsProps {
  draft: ProductDraft;
  onChange(next: ProductDraft): void;
  /** Add item form: pack / loose switch, unit and MRP. ProductConfirmCard leaves them out. */
  full?: boolean;
  /** Field to mark as wrong (from draftToInput). */
  errorField?: keyof ProductDraft | null;
  testIDPrefix?: string;
}

export function ProductFields({
  draft,
  onChange,
  full = false,
  errorField = null,
  testIDPrefix = 'product',
}: ProductFieldsProps) {
  const t = useT();
  const set = <K extends keyof ProductDraft>(k: K, v: ProductDraft[K]) => onChange({ ...draft, [k]: v });
  const id = (k: string) => `${testIDPrefix}-${k}`;
  return (
    <View style={styles.wrap}>
      <Field
        label={t('add.name')}
        value={draft.name}
        onChangeText={(v) => set('name', v)}
        placeholder={t('add.namePlaceholder')}
        maxLength={120}
        error={errorField === 'name'}
        testID={id('name')}
      />
      <Field
        label={full ? t('add.brand') : t('confirm.brand')}
        value={draft.brand}
        onChangeText={(v) => set('brand', v)}
        maxLength={60}
        testID={id('brand')}
      />
      {full ? (
        <View style={styles.field}>
          <Text style={styles.label}>{t('add.kind')}</Text>
          <View style={styles.seg} accessibilityRole="radiogroup">
            {(
              [
                [false, t('add.pack')],
                [true, t('add.loose')],
              ] as const
            ).map(([loose, label]) => {
              const on = draft.is_loose === loose;
              return (
                <PressableScale
                  key={String(loose)}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                  onPress={() =>
                    onChange({ ...draft, is_loose: loose, unit: loose ? 'kg' : 'pcs' })
                  }
                  style={[styles.segBtn, on && styles.segOn]}
                  testID={id(loose ? 'kind-loose' : 'kind-pack')}
                >
                  <Text style={[styles.segText, on && styles.segTextOn]}>{label}</Text>
                </PressableScale>
              );
            })}
          </View>
        </View>
      ) : null}
      {draft.is_loose ? (
        <View style={styles.field}>
          <Text style={styles.label}>{t('add.unit')}</Text>
          <View style={styles.seg} accessibilityRole="radiogroup">
            {(['kg', 'l'] as const).map((u) => {
              const on = draft.unit === u;
              return (
                <PressableScale
                  key={u}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                  onPress={() => set('unit', u)}
                  style={[styles.segBtn, on && styles.segOn]}
                  testID={id(`unit-${u}`)}
                >
                  <Text style={[styles.segText, on && styles.segTextOn]}>
                    {u === 'kg' ? t('add.perKg') : t('add.perL')}
                  </Text>
                </PressableScale>
              );
            })}
          </View>
        </View>
      ) : (
        <Field
          label={full ? t('add.packSize') : t('confirm.pack')}
          value={draft.pack}
          onChangeText={(v) => set('pack', v)}
          placeholder={t('add.packHint')}
          error={errorField === 'pack'}
          testID={id('pack')}
        />
      )}
      <View style={styles.row}>
        {full ? (
          <View style={styles.half}>
            <Field
              label={t('add.mrp')}
              value={draft.mrp}
              onChangeText={(v) => set('mrp', v.replace(/[^0-9.,]/g, ''))}
              inputMode="decimal"
              error={errorField === 'mrp'}
              testID={id('mrp')}
            />
          </View>
        ) : null}
        <View style={styles.half}>
          <Field
            label={
              draft.is_loose
                ? t('add.ratePer', { unit: draft.unit === 'l' ? 'L' : 'kg' })
                : full
                  ? t('add.rate')
                  : t('confirm.rate')
            }
            value={draft.rate}
            onChangeText={(v) => set('rate', v.replace(/[^0-9.,]/g, ''))}
            inputMode="decimal"
            error={errorField === 'rate'}
            testID={id('rate')}
          />
        </View>
      </View>
      <View style={styles.row}>
        <View style={styles.half}>
          <Field
            label={full ? t('add.qty') : t('confirm.qty')}
            value={draft.qty}
            onChangeText={(v) => set('qty', v.replace(/[^0-9.,]/g, ''))}
            inputMode={draft.is_loose ? 'decimal' : 'numeric'}
            error={errorField === 'qty'}
            testID={id('qty')}
          />
        </View>
        <View style={styles.half}>
          <DateField
            label={full ? t('add.expiry') : t('confirm.expiry')}
            value={draft.expiry}
            onChange={(v) => set('expiry', v)}
            testID={id('expiry')}
          />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: space.sm + 4 },
  row: { flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' },
  half: { flex: 1, minWidth: ms(140) },
  field: { gap: space.xs },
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
  inputCompact: { minHeight: ms(48), paddingHorizontal: space.sm },
  inputBad: { borderColor: colors.danger, borderWidth: 2 },
  bad: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '700', color: colors.danger },
  seg: {
    flexDirection: 'row',
    gap: space.xs,
    padding: space.xs,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
  },
  segBtn: {
    flex: 1,
    minHeight: ms(48),
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segOn: { backgroundColor: colors.surface },
  segText: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '600', color: colors.textMuted },
  segTextOn: { color: colors.primaryDark, fontWeight: '800' },
});
