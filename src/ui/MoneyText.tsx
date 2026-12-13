import { Animated, type StyleProp, type TextStyle } from 'react-native';

import { formatINR } from '@shared/money.ts';

import { usePop } from './motion';
import { colors, fontSize, fonts } from './theme';

export interface MoneyTextProps {
  paise: number;
  /** Use the large total size (>= 48 px). Totals pop gently when the amount changes. */
  total?: boolean;
  style?: StyleProp<TextStyle>;
}

export function MoneyText({ paise, total = false, style }: MoneyTextProps) {
  const pop = usePop(total ? paise : 0);
  return (
    <Animated.Text
      style={[
        {
          fontFamily: total ? fonts.display : fonts.body,
          color: colors.text,
          fontWeight: total ? '400' : '700',
          fontSize: total ? fontSize.total : fontSize.base,
          fontVariant: ['tabular-nums'],
        },
        total && { transform: [{ scale: pop }] },
        style,
      ]}
    >
      {formatINR(paise)}
    </Animated.Text>
  );
}
