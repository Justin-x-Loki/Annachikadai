// Shared client for the `voice` Edge Function (orchestrator-owned, Wave 2).
// Used by the owner counter (2B) and the customer shop screen (2D). Don't fork it per screen.
import type { Language } from '@shared/contracts/types.ts';
import {
  VoiceErrorSchema,
  VoiceResponseSchema,
  type VoiceError,
  type VoiceRequest,
  type VoiceResponse,
} from '@shared/contracts/voice.ts';
import type { FunctionRegion } from '@supabase/supabase-js';

import { bytesToBase64 } from '@/voice/wav';

import { supabase, SUPABASE_REGION } from './supabase';

const region = SUPABASE_REGION as FunctionRegion | undefined;

export class VoiceCallError extends Error {
  constructor(
    public readonly code: VoiceError['error']['code'] | 'network',
    message: string,
  ) {
    super(message);
    this.name = 'VoiceCallError';
  }
}

export async function wavToBase64(wav: Blob): Promise<string> {
  return bytesToBase64(new Uint8Array(await wav.arrayBuffer()));
}

/** Calls the `voice` function with the signed-in user's JWT and validates the reply. */
export async function invokeVoice(body: VoiceRequest): Promise<VoiceResponse> {
  const { data, error } = await supabase.functions.invoke('voice', { body, region });
  if (error) {
    const ctx = (error as { context?: Response }).context;
    if (ctx && typeof ctx.json === 'function') {
      const payload = await ctx.json().catch(() => null);
      const parsed = VoiceErrorSchema.safeParse(payload);
      if (parsed.success) throw new VoiceCallError(parsed.data.error.code, parsed.data.error.message);
    }
    throw new VoiceCallError('network', error.message);
  }
  const parsed = VoiceResponseSchema.safeParse(data);
  if (!parsed.success) throw new VoiceCallError('internal', `Bad voice response: ${parsed.error.message}`);
  return parsed.data;
}

/** Convenience: record → send. `rest` is everything in VoiceRequest except the audio/text. */
export async function invokeVoiceAudio(
  wav: Blob,
  rest: Omit<VoiceRequest, 'audio_base64' | 'audio_mime' | 'text'>,
): Promise<VoiceResponse> {
  return invokeVoice({ ...rest, audio_base64: await wavToBase64(wav), audio_mime: 'audio/wav' });
}

/** Maps the STT language ("ta-IN", "hi-IN", …) to the TTS language. */
export function ttsLanguage(language: string | null | undefined): Language {
  const l = (language ?? '').toLowerCase().slice(0, 2);
  return l === 'ta' || l === 'hi' ? l : 'en';
}
