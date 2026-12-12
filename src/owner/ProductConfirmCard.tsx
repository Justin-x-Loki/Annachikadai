// Confirmation card for an item the camera + voice flow proposes (round 4). The integration step
// feeds it from an add_product intent: name, brand, pack, rate, qty and expiry are editable, the
// alternatives are chips, and Confirm hands back create_product's arguments (already validated).
// This component never calls the server.
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import type { Uuid } from '@shared/contracts/types.ts';

import type { NewProductInput } from '@/lib/db';
import { useT } from '@/lib/i18n';
import { BigButton, ChoiceChips, colors, fonts, fontSize, Icon, radius, shadow, showToast, space, ms } from '@/ui';

import { draftToInput, type ProductDraft } from './productDraft';
import { ProductFields } from './ProductFields';
import { groupGtin } from './scanText';

export interface ProductAlternative {
  /** An existing shop_product_id (receive into it) or any id the caller understands. */
  id: Uuid | string;
  label: string;
}

export interface ProductConfirmCardProps {
  /** Starting values (from the add_product intent). The card keeps its own edited copy. */
  initial: ProductDraft;
  /** "Or did you mean" chips, e.g. existing items that look alike. */
  alternatives?: readonly ProductAlternative[];
  onPickAlternative?(id: string): void;
  /** Called with the edited draft and create_product's arguments when everything is valid. */
  onConfirm(input: NewProductInput, draft: ProductDraft): void;
  onCancel(): void;
  /** Disables the buttons while the caller saves. */
  busy?: boolean;
  /** Every edit, so the caller can confirm the on-screen values by voice ("seri"). */
  onDraftChange?(draft: ProductDraft): void;
  /** Scan UX: the barcode that Confirm saves with the new item (shown in full under the title). */
  barcode?: string;
  testID?: string;
}

export function ProductConfirmCard({
  initial,
  alternatives = [],
  onPickAlternative,
  onConfirm,
  onCancel,
  busy = false,
  onDraftChange,
  barcode,
  testID = 'product-confirm',
}: ProductConfirmCardProps) {
  const t = useT();
  const [draft, setDraft] = useState<ProductDraft>(initial);
  const [errorField, setErrorField] = useState<keyof ProductDraft | null>(null);

  const confirm = () => {
    const check = draftToInput(draft);
    if (!check.ok) {
      setErrorField(check.field);
      showToast(t(check.error), 'error');
      return;
    }
    setErrorField(null);
    onConfirm(check.input, draft);
  };

  return (
    <View style={[styles.card, shadow.lg]} testID={testID}>
      <View style={styles.head}>
        <View style={styles.icon}>
          <Icon name="sparkle" size={20} color={colors.primaryDark} strokeWidth={2.5} />
        </View>
        <Text style={styles.title}>{t('confirm.title')}</Text>
      </View>
      {barcode ? (
        <Text style={styles.barcode} testID={`${testID}-barcode`}>
          {t('confirm.barcode', { code: groupGtin(barcode) })}
        </Text>
      ) : null}
      <ProductFields
        draft={draft}
        onChange={(d) => {
          setDraft(d);
          onDraftChange?.(d);
        }}
        errorField={errorField}
        testIDPrefix={`${testID}-field`}
      />
      {alternatives.length > 0 ? (
        <View style={styles.alts}>
          <Text style={styles.altTitle}>{t('confirm.alternatives')}</Text>
          <ChoiceChips
            options={alternatives.map((a) => ({ id: String(a.id), label: a.label }))}
            onSelect={(id) => onPickAlternative?.(id)}
          />
        </View>
      ) : null}
      <View style={styles.actions}>
        <BigButton
          label={t('confirm.cancel')}
          variant="ghost"
          onPress={onCancel}
          disabled={busy}
          style={styles.flex}
          testID={`${testID}-cancel`}
        />
        <BigButton
          label={t('confirm.confirm')}
          icon="check"
          variant="success"
          onPress={confirm}
          disabled={busy}
          style={styles.flex}
          testID={`${testID}-ok`}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: space.md,
    padding: space.md,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  icon: {
    width: ms(36),
    height: ms(36),
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceVariant,
  },
  title: { fontFamily: fonts.body, fontSize: fontSize.base, fontWeight: '800', color: colors.text },
  alts: { gap: space.xs },
  barcode: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '700', color: colors.textMuted },
  altTitle: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '700', color: colors.textMuted },
  actions: { flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' },
  flex: { flex: 1, minWidth: ms(130) },
});
