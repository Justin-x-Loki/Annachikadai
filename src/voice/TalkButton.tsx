// Huge hold-to-talk button (web). Pointer down -> record, up -> send WAV, cancel/leave -> discard.
// Space-bar hold on desktop. States: idle -> listening (meter) -> thinking (busy) -> done | error.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';

import {
  colors,
  Gradient,
  gradients,
  Icon,
  PressableScale,
  radius,
  shadow,
  useLoop,
  type IconName,
  fonts,
} from '@/ui';

// No extension on purpose: Metro must pick recorder.web.ts on web. `./recorder.ts` would load the native stub.
import { createRecorder, RecorderException, type WarmRecorder } from './recorder';
import type { ListeningState, RecorderError, TalkButtonProps, TalkState } from './types.ts';
import { resumeListening } from './useListeningSession.ts';
import { setManualCapture } from './voiceActivity.ts';

const MIN_AUDIO_BYTES = 44 + 16_000 * 2 * 0.3; // shorter than ~300 ms is an accidental tap

// Browsers only expose the microphone on HTTPS or localhost; a LAN address over http has no mediaDevices.
const insecureOrigin = typeof window !== 'undefined' && window.isSecureContext === false;

const ERROR_TEXT: Record<RecorderError | 'too_short' | 'failed', string> = {
  permission_denied: 'Microphone blocked — allow it in the browser',
  no_device: 'No microphone found — plug one in or type below',
  unsupported: insecureOrigin
    ? 'Microphone needs HTTPS or localhost — open this page on localhost, or type below'
    : 'Voice is not supported in this browser — type below',
  too_long: 'Too long — keep it under 15 seconds',
  too_short: 'Too short — hold the button and speak',
  failed: 'Something went wrong — try again',
};

const FILLS: Record<TalkState, readonly string[]> = {
  idle: gradients.saffron,
  listening: ['#ED7B36', '#B6520A'],
  thinking: ['#006069', '#083A44'],
  done: gradients.leaf,
  error: ['#BA1A1A', '#93000A'],
};

/** Idle-button text while hands-free listening is on (the hold-to-talk texts are unchanged). */
const HANDS_FREE_TEXT: Record<Exclude<ListeningState, 'off'>, string> = {
  armed: 'Say “Hey Annachi”',
  listening: 'Listening — just speak',
  hearing: 'Hearing you…',
  sending: 'Thinking…',
  speaking: 'Speaking…',
  asleep: 'Asleep — tap to wake',
};

const STATE_ICON: Record<TalkState, IconName> = {
  idle: 'mic',
  listening: 'mic',
  thinking: 'sparkle',
  done: 'check',
  error: 'alert',
};

function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  const tag = el.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable === true;
}

export function TalkButton({
  onAudio,
  onText,
  onPressStart,
  busy = false,
  disabled = false,
  spaceBarHold = true,
  hideSpaceHint = false,
  label = 'Hold to talk',
  prewarm = false,
  compact = false,
  handsFree = 'off',
  handsFreeLevel = 0,
}: TalkButtonProps) {
  const { width } = useWindowDimensions();
  const [state, setState] = useState<TalkState>('idle');
  const [level, setLevel] = useState(0);
  const [errorKey, setErrorKey] = useState<keyof typeof ERROR_TEXT | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [typed, setTyped] = useState('');

  const recRef = useRef<WarmRecorder | null>(null);
  const heldRef = useRef(false); // finger/key currently down
  const activeRef = useRef(false); // recorder is live
  const startingRef = useRef(false);
  const onAudioRef = useRef(onAudio);
  const onPressStartRef = useRef(onPressStart);
  const busyRef = useRef(busy);
  const handsFreeRef = useRef(handsFree);
  const viewRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    onAudioRef.current = onAudio;
    onPressStartRef.current = onPressStart;
    busyRef.current = busy;
    handsFreeRef.current = handsFree;
  });
  // Adjust state while rendering (React-endorsed) when the parent's busy flag falls: thinking -> done.
  const [prevBusy, setPrevBusy] = useState(busy);
  if (busy !== prevBusy) {
    setPrevBusy(busy);
    if (!busy) setState('done');
  }

  const getRecorder = useCallback((): WarmRecorder | null => {
    if (!recRef.current) {
      try {
        recRef.current = createRecorder();
      } catch {
        return null;
      }
    }
    return recRef.current;
  }, []);

  const fail = useCallback((key: keyof typeof ERROR_TEXT) => {
    setErrorKey(key);
    setState('error');
    setLevel(0);
  }, []);

  const finishRecording = useCallback(async () => {
    const rec = recRef.current;
    if (!rec || !activeRef.current) return;
    activeRef.current = false;
    try {
      const wav = await rec.stop();
      if (wav.size < MIN_AUDIO_BYTES) {
        fail('too_short');
        return;
      }
      setState('thinking');
      await onAudioRef.current(wav);
      setState((x) => (x === 'thinking' && !busyRef.current ? 'done' : x));
    } catch (e) {
      fail(e instanceof RecorderException ? e.code : 'failed');
    }
  }, [fail]);

  const press = useCallback(async () => {
    // Even when the press is ignored (still thinking), the owner wants silence now.
    if (!disabled && !heldRef.current) onPressStartRef.current?.();
    if (disabled || busyRef.current || heldRef.current || startingRef.current || activeRef.current)
      return;
    if (handsFreeRef.current === 'asleep') {
      // A tap on the sleeping hands-free button wakes it instead of starting a hold.
      void resumeListening();
      return;
    }
    heldRef.current = true;
    setManualCapture(true); // hands-free listening pauses: hold-to-talk owns this utterance
    setErrorKey(null);
    setNote(null);
    const rec = getRecorder();
    if (!rec) {
      heldRef.current = false;
      setManualCapture(false);
      fail('unsupported');
      return;
    }
    startingRef.current = true;
    setState('listening');
    try {
      await rec.start();
    } catch (e) {
      startingRef.current = false;
      heldRef.current = false;
      setManualCapture(false);
      if (e instanceof RecorderException && e.code === 'unsupported' && e.cause === 'cancelled') {
        setState('idle');
        return;
      }
      fail(e instanceof RecorderException ? e.code : 'failed');
      return;
    }
    startingRef.current = false;
    activeRef.current = true;
    if (!heldRef.current) {
      // Released while the permission prompt / mic start was pending: discard.
      rec.cancel();
      activeRef.current = false;
      setState('idle');
    }
  }, [disabled, fail, getRecorder]);

  const release = useCallback(() => {
    if (!heldRef.current) return;
    heldRef.current = false;
    setManualCapture(false);
    void finishRecording();
  }, [finishRecording]);

  const abort = useCallback(() => {
    if (!heldRef.current && !activeRef.current && !startingRef.current) return;
    heldRef.current = false;
    setManualCapture(false);
    if (activeRef.current) {
      activeRef.current = false;
      recRef.current?.cancel();
    }
    setLevel(0);
    setState('idle');
  }, []);

  // Recorder wiring: level meter + 15 s auto-stop.
  useEffect(() => {
    const rec = getRecorder();
    if (!rec) return;
    const offLevel = rec.onLevel(setLevel);
    const offAuto = rec.onAutoStop(() => {
      heldRef.current = false;
      setManualCapture(false);
      setNote('Stopped at 15 seconds');
      void finishRecording();
    });
    return () => {
      offLevel();
      offAuto();
    };
  }, [getRecorder, finishRecording]);

  useEffect(
    () => () => {
      recRef.current?.dispose();
      recRef.current = null;
      if (heldRef.current) setManualCapture(false);
    },
    [],
  );

  // Pre-warm: open the mic on mount and on any tap (the warm stream lasts ~20 s) so the first hold is not clipped.
  useEffect(() => {
    if (!prewarm || Platform.OS !== 'web') return;
    const warm = () =>
      void getRecorder()
        ?.warm()
        .catch(() => {});
    warm();
    window.addEventListener('pointerdown', warm);
    return () => window.removeEventListener('pointerdown', warm);
  }, [prewarm, getRecorder]);

  // done -> idle after a moment.
  useEffect(() => {
    if (state !== 'done') return;
    const t = setTimeout(() => setState((x) => (x === 'done' ? 'idle' : x)), 1200);
    return () => clearTimeout(t);
  }, [state]);

  // Space-bar hold + no text selection / context menu on long-press (web only).
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!spaceBarHold || e.code !== 'Space' || e.repeat || isTypingTarget(e.target)) return;
      e.preventDefault();
      void press();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (!spaceBarHold || e.code !== 'Space' || isTypingTarget(e.target)) return;
      e.preventDefault();
      release();
    };
    const onBlur = () => abort();
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    const node = viewRef.current;
    const noMenu = (e: Event) => e.preventDefault();
    node?.addEventListener('contextmenu', noMenu);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      node?.removeEventListener('contextmenu', noMenu);
    };
  }, [spaceBarHold, press, release, abort]);

  const shown: TalkState = busy ? 'thinking' : state;
  // Hands-free only changes how the idle button looks; holding still records exactly as before.
  const hf = shown === 'idle' && handsFree !== 'off' ? handsFree : null;
  const text = hf
    ? HANDS_FREE_TEXT[hf]
    :
    shown === 'listening'
      ? 'Listening… release to send'
      : shown === 'thinking'
        ? 'Thinking…'
        : shown === 'error' && errorKey
          ? ERROR_TEXT[errorKey]
          : shown === 'done'
            ? 'Done'
            : label;

  const submitTyped = () => {
    const v = typed.trim();
    if (!v || !onText || busy) return;
    setTyped('');
    void onText(v);
  };

  const listening = shown === 'listening';
  const hfLive = hf === 'listening' || hf === 'hearing';
  const pulse = useLoop(listening || hfLive, 1100);
  const meterLevel = hf ? handsFreeLevel : level;
  const fill = hf === 'hearing' || hf === 'listening' ? FILLS.listening : hf === 'sending' ? FILLS.thinking : FILLS[shown];
  const spin = useLoop(shown === 'thinking', 1400);
  const canSend = !busy && !!typed.trim();

  return (
    <View style={styles.wrap}>
      <View
        ref={(n: unknown) => {
          viewRef.current = n as HTMLElement | null;
        }}
        style={styles.noSelect}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={{ disabled: disabled || busy, busy }}
          disabled={disabled}
          // Pointer events (forwarded by react-native-web): down starts, up sends, cancel/leave discards.
          onPointerDown={(e: { preventDefault?: () => void }) => {
            e.preventDefault?.();
            void press();
          }}
          onPointerUp={release}
          onPointerCancel={abort}
          onPointerLeave={abort}
          style={[
            styles.button,
            compact && styles.buttonCompact,
            disabled ? styles.buttonOff : listening ? styles.buttonLive : shadow.glow,
            listening && { transform: [{ scale: 0.98 }] },
          ]}
        >
          {disabled ? null : <Gradient colors={fill} />}
          {/* Soft decorative circles for depth. */}
          <View style={[styles.blob, styles.blobA]} />
          <View style={[styles.blob, styles.blobB]} />

          <View style={[styles.micWrap, compact && styles.micCompact]}>
            {[0, 0.5].map((offset) => (
              <Animated.View
                key={offset}
                style={[
                  styles.ring,
                  {
                    opacity: pulse.interpolate({
                      inputRange: [0, offset, Math.min(1, offset + 0.5), 1],
                      outputRange: offset === 0 ? [0.55, 0.55, 0, 0] : [0, 0.55, 0, 0],
                      extrapolate: 'clamp',
                    }),
                    transform: [
                      {
                        scale: pulse.interpolate({
                          inputRange: [0, offset, Math.min(1, offset + 0.5), 1],
                          outputRange: offset === 0 ? [1, 1, 1.9, 1.9] : [1, 1, 1.9, 1.9],
                          extrapolate: 'clamp',
                        }),
                      },
                    ],
                  },
                ]}
              />
            ))}
            <Animated.View
              style={[
                styles.mic,
                { transform: [{ scale: 1 + meterLevel * 0.35 }] },
                shown === 'thinking' && {
                  transform: [
                    {
                      rotate: spin.interpolate({
                        inputRange: [0, 1],
                        outputRange: ['0deg', '360deg'],
                      }),
                    },
                  ],
                },
              ]}
            >
              <Icon
                name={STATE_ICON[shown]}
                size={38}
                color={disabled ? '#6E797B' : '#FFFFFF'}
                strokeWidth={2.5}
              />
            </Animated.View>
          </View>
          <Text style={styles.text} selectable={false}>
            {text}
          </Text>
          <View style={styles.meterTrack}>
            <View style={[styles.meter, { width: `${Math.round(meterLevel * 100)}%` }]} />
          </View>
        </Pressable>
      </View>
      {note && shown !== 'error' ? <Text style={styles.note}>{note}</Text> : null}
      {spaceBarHold && !hideSpaceHint && Platform.OS === 'web' && width >= 700 ? (
        <Text style={styles.hint}>
          or hold <Text style={styles.kbd}> Space </Text>
        </Text>
      ) : null}
      {onText ? (
        <View style={[styles.typedRow, shadow.sm]}>
          <TextInput
            value={typed}
            onChangeText={setTyped}
            onSubmitEditing={submitTyped}
            placeholder="Or type here…"
            placeholderTextColor={colors.textMuted}
            style={styles.input}
            returnKeyType="send"
            editable={!busy}
          />
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel="Send"
            onPress={submitTyped}
            disabled={!canSend}
            to={0.9}
            style={[styles.send, !canSend && styles.sendOff]}
          >
            <Icon name="send" size={22} color="#FFFFFF" strokeWidth={2.5} />
            <Text style={styles.sendText}>Send</Text>
          </PressableScale>
        </View>
      ) : null}
    </View>
  );
}

const noSelect = Platform.select({
  web: {
    userSelect: 'none',
    WebkitUserSelect: 'none',
    WebkitTouchCallout: 'none',
    touchAction: 'none',
  },
  default: {},
}) as object;

const styles = StyleSheet.create({
  wrap: { width: '100%', gap: 10 },
  noSelect: noSelect as never,
  button: {
    minHeight: 140,
    width: '100%',
    borderRadius: radius.lg + 4,
    paddingHorizontal: 20,
    paddingVertical: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 18,
    overflow: 'hidden',
  },
  buttonCompact: { minHeight: 96, paddingVertical: 10 },
  micCompact: { transform: [{ scale: 0.8 }] },
  buttonOff: { backgroundColor: '#DFE3E4' },
  buttonLive: { boxShadow: '0px 8px 28px rgba(182, 82, 10, 0.40)' },
  blob: { position: 'absolute', borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.10)' },
  blobA: { width: 180, height: 180, top: -70, right: -40 },
  blobB: { width: 120, height: 120, bottom: -60, left: -30 },
  micWrap: { width: 76, height: 76, alignItems: 'center', justifyContent: 'center' },
  ring: {
    position: 'absolute',
    width: 76,
    height: 76,
    borderRadius: 38,
    borderWidth: 3,
    borderColor: '#FFFFFF',
  },
  mic: {
    width: 76,
    height: 76,
    borderRadius: 38,
    backgroundColor: 'rgba(255,255,255,0.22)',
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.5)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  meterTrack: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 8,
    backgroundColor: 'rgba(0,0,0,0.12)',
  },
  meter: {
    height: 8,
    backgroundColor: '#D8F6FF',
    borderTopRightRadius: 4,
    borderBottomRightRadius: 4,
  },
  text: {
    fontFamily: fonts.body,
    color: '#FFFFFF',
    fontSize: 26,
    fontWeight: '900',
    textAlign: 'center',
    flexShrink: 1,
  },
  note: {
    fontFamily: fonts.body,
    fontSize: 18,
    color: colors.warn,
    textAlign: 'center',
    fontWeight: '700',
  },
  hint: { fontFamily: fonts.body, fontSize: 16, color: colors.textMuted, textAlign: 'center' },
  kbd: {
    fontWeight: '800',
    color: colors.text,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 6,
  },
  typedRow: {
    flexDirection: 'row',
    gap: 6,
    padding: 6,
    borderRadius: radius.md + 2,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  input: {
    fontFamily: fonts.body,
    flex: 1,
    minWidth: 0,
    minHeight: 52,
    paddingHorizontal: 14,
    fontSize: 22,
    color: colors.text,
    backgroundColor: 'transparent',
  },
  send: {
    minHeight: 52,
    paddingHorizontal: 14,
    borderRadius: radius.md - 2,
    backgroundColor: colors.leaf,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  sendOff: { backgroundColor: '#BDC9CA' },
  sendText: { fontFamily: fonts.body, color: '#FFFFFF', fontSize: 20, fontWeight: '800' },
});
