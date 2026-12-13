// The one echo path for the owner counter (audit 3.11, 6.3): the server builds the echo in the
// speaker's language (`_shared/voice/echo-text.ts`); the client shows and speaks exactly that.
// The only client-side rule: a clarification is spoken as its question, never as the garbled phrase.
import type { VoiceResponse } from '@shared/contracts/voice.ts';

export function echoFor(resp: Pick<VoiceResponse, 'echo_text' | 'intents'>): string {
  const text = resp.echo_text.trim();
  const ask = resp.intents.find((i) => i.type === 'ask_clarification');
  if (!ask) return text;
  const heard = ask.spoken_phrase.trim();
  if (!text || (heard && text === heard)) return ask.question.trim();
  return text;
}
