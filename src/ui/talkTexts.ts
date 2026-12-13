// Translated texts for src/voice/TalkButton (which stays UI-language-agnostic and takes them as a prop).
import { useMemo } from 'react';

import type { Language } from '@shared/contracts/types.ts';
import { t, useUiLanguage } from '@/lib/i18n';
import type { TalkButtonTexts } from '@/voice/types';

export function talkTexts(lang: Language): TalkButtonTexts {
  return {
    listeningRelease: t('talk.listeningRelease', undefined, lang),
    thinking: t('talk.thinking', undefined, lang),
    done: t('talk.done', undefined, lang),
    stopped15: t('talk.stopped15', undefined, lang),
    orHold: t('talk.orHold', undefined, lang),
    space: t('talk.space', undefined, lang),
    typeHere: t('talk.typeHere', undefined, lang),
    send: t('talk.send', undefined, lang),
    errPermission: t('talk.err.permission', undefined, lang),
    errNoDevice: t('talk.err.noDevice', undefined, lang),
    errInsecure: t('talk.err.insecure', undefined, lang),
    errUnsupported: t('talk.err.unsupported', undefined, lang),
    errTooLong: t('talk.err.tooLong', undefined, lang),
    errTooShort: t('talk.err.tooShort', undefined, lang),
    errFailed: t('talk.err.failed', undefined, lang),
    hfArmed: t('talk.hf.armed', undefined, lang),
    hfListening: t('talk.hf.listening', undefined, lang),
    hfHearing: t('talk.hf.hearing', undefined, lang),
    hfSending: t('talk.hf.sending', undefined, lang),
    hfSpeaking: t('talk.hf.speaking', undefined, lang),
    hfAsleep: t('talk.hf.asleep', undefined, lang),
  };
}

/** TalkButton texts in the current UI language. */
export function useTalkTexts(): TalkButtonTexts {
  const lang = useUiLanguage();
  return useMemo(() => talkTexts(lang), [lang]);
}
