import { Text, type StyleProp, type TextStyle } from 'react-native';

import { formatINR } from '@shared/money.ts';

import { colors, fontSize } from './theme';

export interface MoneyTextProps {
  paise: number;
  /** Use the large total size (>= 48 px). */
  total?: boolean;
  style?: StyleProp<TextStyle>;
}

export function MoneyText({ paise, total = false, style }: MoneyTextProps) {
  return (
    <Text
      style={[
        { color: colors.text, fontWeight: '700', fontSize: total ? fontSize.total : fontSize.base },
        style,
      ]}
    >
      {formatINR(paise)}
    </Text>
  );
}
