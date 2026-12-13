// Errors a person should see and hear: a failed provider, gateway or network call becomes the usual
// "say it again" line in the UI language, and its raw text goes to the console only. Messages our own
// database functions write for the owner ("only 7 in stock") are not raw and pass through.
import { t } from './i18n.ts';

const RAW = new RegExp(
  [
    // provider and gateway answers
    'all models failed',
    '\\b(?:http|status|code|error)\\b\\W{0,3}[45]\\d\\d\\b',
    '\\b[45]\\d\\d\\b\\W{0,3}(?:bad|internal|service|gateway|too many|payment|unauthorized|forbidden)',
    'rate.?limit',
    'too many requests',
    '(?:out of|insufficient|not enough|more) (?:credits?|quota|balance)',
    'quota exceeded',
    'payment required',
    'bad gateway',
    'gateway time-?out',
    'service unavailable',
    'internal server error',
    'openrouter|sarvam',
    'edge function',
    // transport
    'timed? ?out',
    '\\babort(?:ed)?\\b',
    'failed to fetch',
    'fetch failed',
    'load failed',
    'network ?error',
    'network request failed',
    // a body or a parser message instead of a sentence
    '^\\s*[{[<]',
    'unexpected (?:token|end of)',
    '<html',
    // database internals
    '\\bjwt\\b',
    'pgrst',
    'schema cache',
    'does not exist',
    'permission denied',
    'violates',
  ].join('|'),
  'i',
);

export function isRawError(message: string): boolean {
  return RAW.test(message);
}

let lastLogged = '';
/** Console only; the same text is logged once in a row (a screen may ask for it on every render). */
export function logRawError(message: string): void {
  if (message === lastLogged) return;
  lastLogged = message;
  console.warn('[annachikadai]', message);
}

/** The message itself, or the "say it again" line (and a console entry) when it is a raw error. */
export function friendlyMessage(message: string): string {
  if (!isRawError(message)) return message;
  logRawError(message);
  return t('voice.timeout');
}

/** A failed voice round trip (owner and customer), in the UI language. Never the raw text. */
export function voiceCallErrorText(e: unknown): string {
  const code = e instanceof Error && e.name === 'VoiceCallError' ? (e as Error & { code?: string }).code : null;
  logRawError(`voice ${code ?? 'error'}: ${e instanceof Error ? e.message : String(e)}`);
  // No connection at all: "Try again or type". Everything else: "Didn't get that, say it again".
  return code === 'network' ? t('voice.failed') : t('voice.timeout');
}
