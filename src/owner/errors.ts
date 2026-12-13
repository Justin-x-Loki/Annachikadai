// Known client-side error texts (kept as English constants for tests and comparisons) shown in the
// UI language at display / speak time. The database's own sentences pass through unchanged; raw
// provider, gateway and network errors become the "say it again" line (lib/errorText.ts).
import { friendlyMessage } from '@/lib/errorText.ts';
import { t } from '@/lib/i18n';

import { CLOSE_TIMEOUT_MESSAGE, PAY_TIMEOUT_MESSAGE } from './closeFlow.ts';
import { SLOW_NETWORK_MESSAGE } from './rpcTimeout.ts';

export function localizeError(message: string): string {
  if (message === SLOW_NETWORK_MESSAGE) return t('net.slow');
  if (message === CLOSE_TIMEOUT_MESSAGE) return t('net.closeTimeout');
  if (message === PAY_TIMEOUT_MESSAGE) return t('net.payTimeout');
  if (message.startsWith(SLOW_NETWORK_MESSAGE)) return t('net.slow') + message.slice(SLOW_NETWORK_MESSAGE.length);
  return friendlyMessage(message);
}
