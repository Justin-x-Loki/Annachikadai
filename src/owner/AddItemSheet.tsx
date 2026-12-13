// "Add item" on the Stock screen (round 4): a manual form that calls create_product (0017).
import { useState } from 'react';
import { Modal, ScrollView, StyleSheet, Text, View } from 'react-native';

import { createProduct } from '@/lib/db';
import { useT } from '@/lib/i18n';
import type { CreatedProduct } from '@/lib/rpcTypes';
import { BigButton, colors, fonts, fontSize, Icon, radius, shadow, showToast, space, ms } from '@/ui';

import { draftToInput, EMPTY_DRAFT, type ProductDraft } from './productDraft';
import { ProductFields } from './ProductFields';
import { withTimeout } from './rpcTimeout';
import { formatStock } from './stock';
import { cleanName } from './transcript';

export interface AddItemSheetProps {
  visible: boolean;
  onClose(): void;
  /** The new (or already existing) shop item, as create_product returned it. */
  onCreated(item: CreatedProduct): void;
}

export function AddItemSheet({ visible, onClose, onCreated }: AddItemSheetProps) {
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      {visible ? <Body onClose={onClose} onCreated={onCreated} /> : null}
    </Modal>
  );
}

function Body({ onClose, onCreated }: Omit<AddItemSheetProps, 'visible'>) {
  const t = useT();
  const [draft, setDraft] = useState<ProductDraft>(EMPTY_DRAFT);
  const [errorField, setErrorField] = useState<keyof ProductDraft | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const check = draftToInput(draft);
    if (!check.ok) {
      setErrorField(check.field);
      showToast(t(check.error), 'error');
      return;
    }
    setErrorField(null);
    setSaving(true);
    try {
      const res = await withTimeout(createProduct(check.input), t('common.noReply'));
      const unit = res.is_loose ? res.unit : 'pcs';
      if (res.created) {
        showToast(t('add.added', { name: cleanName(res.name), qty: formatStock(Number(res.stock)), unit }));
      } else {
        showToast(t('add.exists', { name: cleanName(res.name) }), 'info');
      }
      onCreated(res);
      onClose();
    } catch (e) {
      showToast((e as Error).message || t('common.error'), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={styles.backdrop}>
      <View style={[styles.sheet, shadow.lg]} testID="add-item-sheet">
        <View style={styles.head}>
          <View style={styles.icon}>
            <Icon name="plus" size={22} color={colors.primaryDark} strokeWidth={2.75} />
          </View>
          <Text style={styles.title}>{t('add.title')}</Text>
        </View>
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          <ProductFields
            draft={draft}
            onChange={setDraft}
            full
            errorField={errorField}
            testIDPrefix="add"
          />
          <View style={styles.actions}>
            <BigButton
              label={t('common.cancel')}
              variant="ghost"
              onPress={onClose}
              style={styles.flex}
              testID="add-cancel"
            />
            <BigButton
              label={saving ? t('common.saving') : t('add.save')}
              icon="check"
              variant="success"
              onPress={() => void save()}
              disabled={saving}
              style={styles.flex}
              testID="add-save"
            />
          </View>
        </ScrollView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(24,28,29,0.55)',
    justifyContent: 'flex-end',
    alignItems: 'center',
  },
  sheet: {
    width: '100%',
    maxWidth: 640,
    maxHeight: '94%',
    backgroundColor: colors.bg,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    overflow: 'hidden',
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm + 4,
    padding: space.md,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  icon: {
    width: ms(40),
    height: ms(40),
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceVariant,
  },
  title: { fontFamily: fonts.body, fontSize: fontSize.large - 4, fontWeight: '800', color: colors.text },
  body: { padding: space.md, gap: space.md, paddingBottom: space.xl },
  actions: { flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' },
  flex: { flex: 1, minWidth: ms(140) },
});
