// Bills tab: edit a closed bill (quantities, items, payment mode) or delete it (edit_bill /
// delete_bill, migration 0022). Plain React Native modals, so they work the same on web and phone.
// Stock follows on the server: a deleted bill or a lower quantity puts items back on the shelf.
import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { formatINR } from '@shared/money.ts';

import { billRef, type DayBill } from '@/lib/billDay';
import { DbError, deleteBill, editBill } from '@/lib/db';
import { t as tr, useT } from '@/lib/i18n';
import { unitLabel } from '@/lib/lineQty';
import {
  addCatalogueItem,
  type BillDraft,
  bumpLine,
  draftChanged,
  draftFromBill,
  draftToRpc,
  draftTotal,
  draftValid,
  type EditPayMode,
  lineAmount,
  removeLine,
  setLineQty,
} from '@/owner/billEdit';
import { useBills } from '@/owner/billsStore';
import { useOwnerCatalogue } from '@/owner/catalogueStore';
import { localizeError } from '@/owner/errors';
import { paymentLabel, useToday } from '@/owner/todayStore';
import {
  BigButton,
  ChoiceChips,
  colors,
  fonts,
  fontSize,
  Icon,
  PressableScale,
  radius,
  shadow,
  showToast,
  space,
  ms,
} from '@/ui';

const MODES: EditPayMode[] = ['cash', 'upi', 'credit', 'unpaid'];

function errorText(e: unknown): string {
  // PGRST202: the function is not in the database yet (migration 0022 not applied).
  if (e instanceof DbError && e.code === 'PGRST202') return tr('bills.needsUpdate');
  return localizeError(e instanceof Error && e.message ? e.message : tr('common.error'));
}

function refreshAfterChange(): void {
  const { shopId } = useBills.getState();
  void useBills.getState().load(shopId);
  void useToday.getState().load(useToday.getState().shopId);
}

export function EditBillSheet({ bill, onClose }: { bill: DayBill; onClose(): void }) {
  const t = useT();
  const catalogue = useOwnerCatalogue((s) => s.items);
  const [draft, setDraft] = useState<BillDraft>(() => draftFromBill(bill));
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = billRef(bill);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return catalogue
      .filter((c) => `${c.name} ${c.brand ?? ''}`.toLowerCase().includes(q))
      .slice(0, 6);
  }, [catalogue, query]);

  const valid = draftValid(draft);
  const changed = draftChanged(bill, draft);
  const hint =
    draft.lines.length === 0 ? t('bills.needItem') : !valid ? t('bills.badQty') : null;

  const save = async () => {
    if (!valid || saving) return;
    if (!changed) return onClose();
    setSaving(true);
    setError(null);
    try {
      await editBill({ p_bill_id: bill.id, ...draftToRpc(draft) });
      refreshAfterChange();
      showToast(t('bills.saved', { n: ref }));
      onClose();
    } catch (e) {
      setError(t('bills.saveFailed', { error: errorText(e) }));
      setSaving(false);
    }
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={saving ? undefined : onClose}>
        <Pressable style={[styles.sheet, shadow.lg]} onPress={() => {}} testID="bill-edit-sheet">
          <View style={styles.head}>
            <Text style={styles.title}>{t('bills.editTitle', { n: ref })}</Text>
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={t('common.cancel')}
              onPress={onClose}
              disabled={saving}
              style={styles.iconBtn}
            >
              <Icon name="x" size={24} color={colors.textMuted} strokeWidth={2.75} />
            </PressableScale>
          </View>

          <ScrollView style={styles.body} contentContainerStyle={styles.bodyInner}>
            {draft.lines.map((l) => (
              <View key={l.shop_product_id} style={styles.line} testID={`edit-line-${l.shop_product_id}`}>
                <View style={styles.lineTop}>
                  <View style={styles.flex}>
                    <Text style={styles.itemName} numberOfLines={2}>
                      {l.name}
                    </Text>
                    <Text style={styles.muted}>
                      {formatINR(l.rate_paise)} / {unitLabel(l.unit, l.name)}
                    </Text>
                  </View>
                  <PressableScale
                    accessibilityRole="button"
                    accessibilityLabel={t('bills.removeItem', { name: l.name })}
                    onPress={() => setDraft((d) => removeLine(d, l.shop_product_id))}
                    style={styles.iconBtn}
                    testID={`edit-remove-${l.shop_product_id}`}
                  >
                    <Icon name="trash" size={22} color={colors.danger} strokeWidth={2.5} />
                  </PressableScale>
                </View>
                <View style={styles.lineBottom}>
                  <View style={styles.stepper}>
                    <PressableScale
                      accessibilityRole="button"
                      accessibilityLabel={t('bills.lessQty', { name: l.name })}
                      onPress={() => setDraft((d) => bumpLine(d, l.shop_product_id, -1))}
                      style={styles.stepBtn}
                    >
                      <Icon name="minus" size={22} color={colors.primaryDark} strokeWidth={2.75} />
                    </PressableScale>
                    <TextInput
                      accessibilityLabel={t('bills.qtyOf', { name: l.name })}
                      value={l.qtyText}
                      onChangeText={(v) =>
                        setDraft((d) => setLineQty(d, l.shop_product_id, v.replace(',', '.')))
                      }
                      keyboardType="decimal-pad"
                      selectTextOnFocus
                      style={styles.qtyInput}
                    />
                    <PressableScale
                      accessibilityRole="button"
                      accessibilityLabel={t('bills.moreQty', { name: l.name })}
                      onPress={() => setDraft((d) => bumpLine(d, l.shop_product_id, 1))}
                      style={styles.stepBtn}
                    >
                      <Icon name="plus" size={22} color={colors.primaryDark} strokeWidth={2.75} />
                    </PressableScale>
                    <Text style={styles.muted}>{unitLabel(l.unit, l.name)}</Text>
                  </View>
                  <Text style={styles.amount}>{formatINR(lineAmount(l))}</Text>
                </View>
              </View>
            ))}

            <Text style={styles.label}>{t('bills.addItem')}</Text>
            <View style={styles.search}>
              <Icon name="search" size={20} color={colors.textMuted} strokeWidth={2.5} />
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder={t('bills.searchItem')}
                placeholderTextColor={colors.textMuted}
                style={styles.searchInput}
                testID="edit-search"
              />
            </View>
            {query.trim() && matches.length === 0 ? (
              <Text style={styles.muted}>{t('bills.noMatch')}</Text>
            ) : null}
            {matches.map((c) => (
              <PressableScale
                key={c.shop_product_id}
                accessibilityRole="button"
                onPress={() => {
                  setDraft((d) => addCatalogueItem(d, c));
                  setQuery('');
                }}
                style={styles.match}
                to={0.98}
              >
                <Icon name="plus" size={20} color={colors.primaryDark} strokeWidth={2.75} />
                <Text style={[styles.itemName, styles.flex]} numberOfLines={1}>
                  {c.name}
                </Text>
                <Text style={styles.muted}>{formatINR(c.price_paise)}</Text>
              </PressableScale>
            ))}

            <Text style={styles.label}>{t('bills.payment')}</Text>
            <ChoiceChips
              options={MODES.map((m) => ({
                id: m,
                label: paymentLabel(m === 'unpaid' ? null : m),
              }))}
              selectedId={draft.mode}
              onSelect={(id) => setDraft((d) => ({ ...d, mode: id as EditPayMode }))}
            />
          </ScrollView>

          <View style={styles.foot}>
            <Text style={styles.footLabel}>{t('bills.newTotal')}</Text>
            <Text style={styles.footAmount}>{formatINR(draftTotal(draft))}</Text>
          </View>
          {hint ? <Text style={styles.warn}>{hint}</Text> : null}
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <View style={styles.actions}>
            <BigButton
              label={t('common.cancel')}
              variant="secondary"
              size="compact"
              onPress={onClose}
              disabled={saving}
              style={styles.flex}
            />
            <BigButton
              label={saving ? t('common.saving') : t('common.save')}
              icon="check"
              size="compact"
              onPress={() => void save()}
              disabled={!valid || saving}
              style={styles.flex}
              testID="edit-save"
            />
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

export function DeleteBillConfirm({ bill, onClose }: { bill: DayBill; onClose(): void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = billRef(bill);

  const remove = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await deleteBill({ p_bill_id: bill.id });
      refreshAfterChange();
      showToast(t('bills.deleted', { n: ref }));
      onClose();
    } catch (e) {
      setError(t('bills.deleteFailed', { error: errorText(e) }));
      setBusy(false);
    }
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={busy ? undefined : onClose}>
        <Pressable
          style={[styles.sheet, styles.confirm, shadow.lg]}
          onPress={() => {}}
          testID="bill-delete-confirm"
        >
          <Text style={styles.title}>{t('bills.deleteTitle', { n: ref })}</Text>
          <Text style={styles.bodyText}>
            {t('bills.deleteBody', {
              total: formatINR(bill.total_paise),
              items: t.n('common.item1', 'common.itemN', bill.items.length),
            })}
          </Text>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <View style={styles.actions}>
            <BigButton
              label={t('common.cancel')}
              variant="secondary"
              size="compact"
              onPress={onClose}
              disabled={busy}
              style={styles.flex}
            />
            <BigButton
              label={t('bills.delete')}
              icon="trash"
              variant="danger"
              size="compact"
              onPress={() => void remove()}
              disabled={busy}
              style={styles.flex}
              testID="delete-confirm"
            />
          </View>
          {busy ? <ActivityIndicator color={colors.danger} /> : null}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(8, 58, 68, 0.35)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.md,
  },
  sheet: {
    width: '100%',
    maxWidth: 560,
    maxHeight: '92%',
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    padding: space.md,
    gap: space.sm,
  },
  confirm: { maxWidth: 440 },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  title: {
    flex: 1,
    fontFamily: fonts.body,
    fontSize: fontSize.base + 2,
    fontWeight: '900',
    color: colors.text,
  },
  bodyText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small + 1,
    fontWeight: '600',
    color: colors.textMuted,
  },
  iconBtn: {
    width: ms(48),
    height: ms(48),
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { flexGrow: 0, flexShrink: 1 },
  bodyInner: { gap: space.sm, paddingBottom: space.sm },
  flex: { flex: 1, minWidth: 0 },
  muted: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '500',
    color: colors.textMuted,
  },
  label: {
    marginTop: space.sm,
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '800',
    color: colors.textMuted,
  },
  line: {
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.sm,
    gap: space.xs,
  },
  lineTop: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  lineBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  itemName: {
    fontFamily: fonts.body,
    fontSize: fontSize.small + 1,
    fontWeight: '700',
    color: colors.text,
  },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  stepBtn: {
    width: ms(44),
    height: ms(44),
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primarySoft,
  },
  qtyInput: {
    width: ms(72),
    height: ms(44),
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    textAlign: 'center',
    fontFamily: fonts.body,
    fontSize: fontSize.base - 2,
    fontWeight: '800',
    color: colors.text,
  },
  amount: {
    fontFamily: fonts.body,
    fontSize: fontSize.small + 1,
    fontWeight: '800',
    color: colors.text,
    fontVariant: ['tabular-nums'],
  },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    minHeight: ms(48),
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    fontFamily: fonts.body,
    fontSize: fontSize.small + 1,
    color: colors.text,
    paddingVertical: space.sm,
  },
  match: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    minHeight: ms(48),
    paddingHorizontal: space.sm,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceMuted,
  },
  foot: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: space.sm,
  },
  footLabel: {
    fontFamily: fonts.body,
    fontSize: fontSize.small + 2,
    fontWeight: '800',
    color: colors.text,
  },
  footAmount: {
    fontFamily: fonts.display,
    fontSize: fontSize.large,
    color: colors.primaryDark,
    fontVariant: ['tabular-nums'],
  },
  warn: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '700', color: colors.warn },
  error: { fontFamily: fonts.body, fontSize: fontSize.small, fontWeight: '700', color: colors.danger },
  actions: { flexDirection: 'row', gap: space.sm },
});
