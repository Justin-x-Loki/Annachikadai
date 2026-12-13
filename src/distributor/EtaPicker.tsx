// Distributor: when an order will arrive. Quick choices (today 6 pm, tomorrow 10 am, …) or another
// day from the month calendar plus a time. Times are India time whatever the device's zone.
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { addDaysYmd, istTodayYmd } from '@/lib/billDay';
import { type MsgKey, useT } from '@/lib/i18n';
import { etaChoices, istIso } from '@/lib/supply';
import { DatePicker } from '@/owner/DatePicker';
import { dayLabel, etaWhen } from '@/supply/labels';
import { ActionButton, Segmented, SheetModal, supplyStyles, useLocale } from '@/supply/ui';
import { BigButton, space } from '@/ui';

const HOURS = [9, 12, 15, 18, 20] as const;

function hourLabel(h: number): string {
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12} ${h < 12 ? 'am' : 'pm'}`;
}

export function EtaPicker({
  title,
  busy,
  onPick,
  onClose,
}: {
  title: string;
  busy?: boolean;
  onPick(iso: string): void;
  onClose(): void;
}) {
  const t = useT();
  const locale = useLocale();
  const today = istTodayYmd();
  const [day, setDay] = useState<string | null>(null);
  const [hour, setHour] = useState<number>(18);
  const [calendar, setCalendar] = useState(false);

  return (
    <SheetModal title={title} onClose={onClose} busy={busy} testID="eta-picker">
      <Text style={supplyStyles.label}>{t('dist.pickEta')}</Text>
      <View style={styles.chips}>
        {etaChoices().map((c) => (
          <ActionButton key={c.key} label={t(`dist.eta.${c.key}` as MsgKey)} icon="clock" onPress={() => onPick(c.iso)} disabled={busy} testID={`eta-${c.key}`} />
        ))}
        <ActionButton label={t('dist.otherDay')} icon="calendar" onPress={() => setCalendar(true)} disabled={busy} testID="eta-other-day" />
      </View>
      {day ? (
        <View style={styles.custom}>
          <Text style={supplyStyles.heading}>{dayLabel(day, locale)}</Text>
          <Text style={supplyStyles.label}>{t('dist.time')}</Text>
          <Segmented
            options={HOURS.map((h) => ({ key: String(h), label: hourLabel(h) }))}
            value={String(hour)}
            onChange={(k) => setHour(Number(k))}
            testID="eta-hour"
          />
          <BigButton
            label={t('dist.setEta', { when: etaWhen(istIso(day, hour), locale) })}
            icon="check"
            onPress={() => onPick(istIso(day, hour))}
            disabled={busy}
            testID="eta-set"
          />
        </View>
      ) : null}
      {calendar ? (
        <DatePicker
          value={day ?? addDaysYmd(today, 1)}
          min={today}
          max={addDaysYmd(today, 30)}
          today={today}
          locale={locale}
          onPick={(d) => {
            setCalendar(false);
            setDay(d);
          }}
          onClose={() => setCalendar(false)}
        />
      ) : null}
    </SheetModal>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  custom: { gap: space.sm },
});
