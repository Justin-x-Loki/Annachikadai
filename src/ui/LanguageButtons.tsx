// Three big language buttons, each written in its own script (first run, Settings, customer).
// Tapping one selects it and speaks a one-line greeting in that language.
import { StyleSheet, Text, View } from 'react-native';

import type { Language } from '@shared/contracts/types.ts';

import { LANGUAGE_GREETINGS, LANGUAGE_NAMES, UI_LANGUAGES } from '@/lib/i18n';
import { speakLine } from '@/lib/speak';

import { Icon } from './Icon';
import { PressableScale } from './motion';
import { colors, fonts, fontSize, radius, shadow, space, ms } from './theme';

export interface LanguageButtonsProps {
  value: Language | null;
  onChange(lang: Language): void;
  /** Speak the greeting on tap (default true). */
  speak?: boolean;
  /** Smaller pills in one row (customer header). */
  compact?: boolean;
  testIDPrefix?: string;
}

export function LanguageButtons({
  value,
  onChange,
  speak = true,
  compact = false,
  testIDPrefix = 'lang',
}: LanguageButtonsProps) {
  return (
    <View style={[styles.wrap, compact && styles.wrapCompact]} accessibilityRole="radiogroup">
      {UI_LANGUAGES.map((l) => {
        const on = value === l;
        return (
          <PressableScale
            key={l}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            accessibilityLabel={LANGUAGE_NAMES[l]}
            onPress={() => {
              onChange(l);
              if (speak) speakLine(LANGUAGE_GREETINGS[l], l);
            }}
            to={0.97}
            style={[
              compact ? styles.pill : styles.button,
              on && (compact ? styles.pillOn : [styles.buttonOn, shadow.md]),
            ]}
            testID={`${testIDPrefix}-${l}`}
          >
            <Text
              style={[compact ? styles.pillText : styles.buttonText, on && styles.textOn]}
              numberOfLines={1}
            >
              {LANGUAGE_NAMES[l]}
            </Text>
            {!compact && on ? (
              <Icon name="checkCircle" size={26} color={colors.onPrimary} strokeWidth={2.5} />
            ) : null}
          </PressableScale>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: space.sm + 4, alignSelf: 'stretch' },
  wrapCompact: { flexDirection: 'row', gap: space.xs, flexWrap: 'wrap' },
  button: {
    minHeight: ms(72),
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 2,
    borderColor: colors.border,
  },
  buttonOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  buttonText: {
    fontFamily: fonts.body,
    fontSize: fontSize.large,
    fontWeight: '700',
    color: colors.text,
  },
  textOn: { color: colors.onPrimary },
  pill: {
    minHeight: ms(48),
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  pillOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  pillText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '700',
    color: colors.text,
  },
});
