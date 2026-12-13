// Full-screen live camera for "Scan item" (round 4, web): rear camera through getUserMedia
// (HTTPS or localhost only), the talk control on top so the owner can point and speak, and a
// getFrame() seam for the voice track (see cameraTypes.ts). No server call here.
// Scan-fix (laptop webcams with poor autofocus): the highest practical resolution, continuous focus
// and the torch where the camera offers them; full-resolution decoding at an adaptive rate; a guide
// box; "Type barcode" (check-digit validated) and "Capture photo" (one full-resolution still, heavy decode).
import { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Modal, StyleSheet, Text, TextInput, View } from 'react-native';

import { normalizeGtin } from '@shared/barcode.ts';

import { useT } from '@/lib/i18n';
import {
  colors,
  fonts,
  fontSize,
  Icon,
  PressableScale,
  radius,
  space,
  useTalkTexts,
  ms,
} from '@/ui';
import { BarcodeDebouncer } from '@/voice/barcodeDebounce';
import {
  createBarcodeDetector,
  liveAgreement,
  type BarcodeDetectorHandle,
  type StillSource,
} from '@/voice/barcodeDetector';
import { nextScanDelay } from '@/voice/barcodeFrames';
import { TalkButton } from '@/voice/TalkButton';

import {
  CAMERA_WAIT_MS,
  cameraErrorProblem,
  cameraProblem,
  cameraStatus,
  fitWithin,
  focusConstraints,
  supportsTorch,
  torchConstraints,
  typedGtin,
  videoConstraints,
  type CameraProblem,
  type CameraSheetProps,
  type ExtraCapabilities,
} from './cameraTypes';
import { useOwnerVoice } from './ownerVoice';

export type { CameraSheetHandle, CameraSheetProps } from './cameraTypes';

export function CameraSheet(props: CameraSheetProps) {
  return (
    <Modal visible={props.visible} animationType="fade" onRequestClose={props.onClose}>
      {props.visible ? <Live {...props} /> : null}
    </Modal>
  );
}

function initialProblem(): CameraProblem | null {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return 'unsupported';
  return cameraProblem({
    isSecureContext: window.isSecureContext,
    hostname: window.location?.hostname,
    hasGetUserMedia: typeof navigator.mediaDevices?.getUserMedia === 'function',
  });
}

function Live({
  onClose,
  onAudio,
  busy,
  children,
  hint,
  onTalkStart,
  onBarcode,
  hideTools,
  purpose,
  ref,
}: CameraSheetProps) {
  const t = useT();
  const talkTexts = useTalkTexts();
  const voiceBusy = useOwnerVoice((s) => s.busy);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [problem, setProblem] = useState<CameraProblem | null>(initialProblem);
  const [live, setLive] = useState(false);
  const [waited, setWaited] = useState(false);
  const debouncer = useRef(new BarcodeDebouncer());
  const onBarcodeRef = useRef(onBarcode);
  useEffect(() => {
    onBarcodeRef.current = onBarcode;
  }, [onBarcode]);
  const scanning = typeof onBarcode === 'function';
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const detectorRef = useRef<BarcodeDetectorHandle | null>(null);
  const shownRef = useRef<string | null>(null);
  const [torch, setTorch] = useState<'none' | 'off' | 'on'>('none');
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState('');
  const [capturing, setCapturing] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const emit = useCallback((code: string | null) => {
    if (code === shownRef.current) return;
    shownRef.current = code;
    onBarcodeRef.current?.(code);
  }, []);

  useEffect(() => {
    if (problem) return;
    let stream: MediaStream | null = null;
    let cancelled = false;
    const open = async (): Promise<MediaStream> => {
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: videoConstraints(true),
        });
      } catch (e) {
        // A 640x480 webcam cannot meet the 1280x720 minimum: take what it has.
        if ((e as { name?: string } | null)?.name !== 'OverconstrainedError') throw e;
        return navigator.mediaDevices.getUserMedia({
          audio: false,
          video: videoConstraints(false),
        });
      }
    };
    open()
      .then(async (s) => {
        if (cancelled) {
          s.getTracks().forEach((tr) => tr.stop());
          return;
        }
        stream = s;
        const track = s.getVideoTracks()[0] ?? null;
        trackRef.current = track;
        const caps = (track?.getCapabilities?.() ?? null) as ExtraCapabilities | null;
        const focus = focusConstraints(caps);
        if (track && focus) await track.applyConstraints(focus).catch(() => undefined);
        if (supportsTorch(caps)) setTorch('off');
        const v = videoRef.current;
        if (v) {
          v.srcObject = s;
          await v.play().catch(() => undefined);
        }
        setLive(true);
      })
      .catch((e: unknown) => {
        if (!cancelled) setProblem(cameraErrorProblem(e));
      });
    return () => {
      cancelled = true;
      trackRef.current = null;
      stream?.getTracks().forEach((tr) => tr.stop());
    };
  }, [problem]);

  // A permission prompt nobody answers gives no event at all: say so after a few seconds.
  useEffect(() => {
    if (live || problem) return;
    const timer = setTimeout(() => setWaited(true), CAMERA_WAIT_MS);
    return () => clearTimeout(timer);
  }, [live, problem]);

  // Barcodes while the preview is live: one detection at a time, each result validated; a code
  // counts after 3 agreeing frames from the zxing decoders (2 from the platform detector) with no
  // other code in between, and is dropped once out of view for 8 s. The rate adapts to how long a
  // detection takes (a slow laptop scans less often instead of freezing the preview).
  useEffect(() => {
    if (!live || !scanning) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const deb = debouncer.current;
    deb.reset();
    // A barcode typed while the camera was still waiting for permission stays.
    if (shownRef.current) deb.force(shownRef.current, Date.now());
    void createBarcodeDetector().then((det) => {
      if (stopped || !det) return;
      detectorRef.current = det;
      deb.setAgreement(liveAgreement(det.kind));
      const tick = async () => {
        if (stopped) return;
        const t0 = Date.now();
        const v = videoRef.current;
        let code: string | null = null;
        if (v && v.videoWidth && document.visibilityState !== 'hidden') {
          code = (await det.detect(v).catch(() => null))?.gtin ?? null;
        }
        if (stopped) return;
        const now = Date.now();
        const accepted = deb.push(code, now);
        emit(accepted ?? deb.current(now));
        timer = setTimeout(() => void tick(), nextScanDelay(Date.now() - t0));
      };
      void tick();
    });
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      detectorRef.current = null;
      deb.reset();
      if (shownRef.current) emit(null);
    };
  }, [live, scanning, emit]);

  /** A code typed or read from a still: accepted at once, and it stays until another one. */
  const acceptNow = (code: string) => {
    setNote(null);
    debouncer.current.force(code, Date.now());
    emit(code);
  };

  const submitTyped = () => {
    const code = typedGtin(typed, (d) => normalizeGtin(d));
    if (!code) {
      setNote(t('scan.barcodeInvalid'));
      return;
    }
    setNote(null);
    setTyped('');
    setTyping(false);
    acceptNow(code);
  };

  /** One full-resolution still (ImageCapture.takePhoto where the browser has it, else the current
   *  video frame at native size), decoded with the heavy pass. */
  const capture = async () => {
    const det = detectorRef.current ?? (await createBarcodeDetector());
    const v = videoRef.current;
    if (!det || !v || capturing) return;
    setCapturing(true);
    setNote(null);
    let bitmap: ImageBitmap | null = null;
    try {
      const IC = (
        window as unknown as {
          ImageCapture?: new (t: MediaStreamTrack) => { takePhoto(): Promise<Blob> };
        }
      ).ImageCapture;
      const track = trackRef.current;
      if (IC && track) {
        const blob = await new IC(track).takePhoto().catch(() => null);
        if (blob) bitmap = await createImageBitmap(blob).catch(() => null);
      }
      let still: StillSource;
      if (bitmap) still = bitmap;
      else {
        const c = document.createElement('canvas');
        c.width = v.videoWidth;
        c.height = v.videoHeight;
        c.getContext('2d')?.drawImage(v, 0, 0);
        still = c;
      }
      const found = await det.detectStill(still).catch(() => null);
      if (found) acceptNow(found.gtin);
      else setNote(t('scan.captureNone'));
    } finally {
      bitmap?.close();
      setCapturing(false);
    }
  };

  const toggleTorch = async () => {
    const track = trackRef.current;
    if (!track || torch === 'none') return;
    const next = torch !== 'on';
    try {
      await track.applyConstraints(torchConstraints(next));
      setTorch(next ? 'on' : 'off');
    } catch {
      setTorch('none');
    }
  };

  useImperativeHandle(
    ref,
    () => ({
      isLive: () => live,
      getBarcode: () => (scanning ? debouncer.current.current(Date.now()) : null),
      async getFrame() {
        const v = videoRef.current;
        if (!live || !v || !v.videoWidth) throw new Error(t('scan.failed'));
        const { w, h } = fitWithin(v.videoWidth, v.videoHeight);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error(t('scan.failed'));
        ctx.drawImage(v, 0, 0, w, h);
        return canvas.toDataURL('image/jpeg', 0.8).replace(/^data:image\/jpeg;base64,/, '');
      },
    }),
    [live, scanning, t],
  );

  const status = cameraStatus({ problem, live, waited, scanning });

  return (
    <View style={styles.root} testID="camera-sheet">
      {problem ? null : (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            objectFit: 'cover',
          }}
          data-testid="camera-video"
        />
      )}
      <View style={styles.top}>
        <View style={styles.titles}>
          {purpose ? (
            <Text style={styles.purpose} numberOfLines={1} testID="camera-purpose">
              {purpose}
            </Text>
          ) : null}
          <Text style={purpose ? styles.titleSmall : styles.title} numberOfLines={2}>
            {t('scan.title')}
          </Text>
        </View>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={t('scan.close')}
          onPress={onClose}
          style={styles.close}
          testID="camera-close"
        >
          <Icon name="x" size={28} color="#FFFFFF" strokeWidth={2.75} />
        </PressableScale>
      </View>
      {/* Barcode tools live under the title, not in the bottom panel, so a confirm card never pushes
          the talk button off a phone screen. "Type barcode" needs no camera: there from the start. */}
      {scanning && !hideTools ? (
        <View style={styles.toolBar}>
          <View style={styles.tools}>
            <PressableScale
              accessibilityRole="button"
              onPress={() => setTyping((x) => !x)}
              style={styles.tool}
              testID="scan-type"
            >
              <Text style={styles.toolText}>{t('scan.typeBarcode')}</Text>
            </PressableScale>
            {live ? (
              <PressableScale
                accessibilityRole="button"
                accessibilityState={{ busy: capturing }}
                onPress={() => void capture()}
                style={[styles.tool, capturing && styles.toolBusy]}
                testID="scan-capture"
              >
                <Icon name="camera" size={18} color="#FFFFFF" />
                <Text style={styles.toolText}>{t('scan.capture')}</Text>
              </PressableScale>
            ) : null}
            {live && torch !== 'none' ? (
              <PressableScale
                accessibilityRole="switch"
                aria-checked={torch === 'on'}
                onPress={() => void toggleTorch()}
                style={[styles.tool, torch === 'on' && styles.toolOn]}
                testID="scan-torch"
              >
                <Text style={styles.toolText}>
                  {t(torch === 'on' ? 'scan.torchOff' : 'scan.torchOn')}
                </Text>
              </PressableScale>
            ) : null}
          </View>
          {typing ? (
            <View style={styles.typeRow}>
              <TextInput
                value={typed}
                onChangeText={(x) => setTyped(x.replace(/[^\d\s-]/g, ''))}
                onSubmitEditing={submitTyped}
                placeholder={t('scan.typeBarcodeLabel')}
                accessibilityLabel={t('scan.typeBarcodeLabel')}
                keyboardType="number-pad"
                inputMode="numeric"
                maxLength={18}
                autoFocus
                style={styles.typeInput}
                testID="scan-type-input"
              />
              <PressableScale
                accessibilityRole="button"
                onPress={submitTyped}
                style={styles.typeUse}
                testID="scan-type-use"
              >
                <Text style={styles.typeUseText}>{t('scan.typeBarcodeUse')}</Text>
              </PressableScale>
            </View>
          ) : null}
          {note ? (
            <Text style={styles.note} testID="scan-note">
              {note}
            </Text>
          ) : null}
        </View>
      ) : null}

      <View style={styles.middle} pointerEvents="box-none">
        {status && status !== 'scan.starting' ? (
          <View style={styles.problem} testID="camera-problem">
            <Icon name="camera" size={40} color="#FFFFFF" />
            <Text style={styles.problemText}>{t(status)}</Text>
          </View>
        ) : status ? (
          <Text style={styles.starting}>{t(status)}</Text>
        ) : scanning ? (
          <View style={styles.guideWrap} pointerEvents="none">
            <View style={styles.guide} testID="scan-guide" />
            <Text style={styles.guideText}>{t('scan.guide')}</Text>
          </View>
        ) : (
          <View style={styles.frame} pointerEvents="none" />
        )}
      </View>

      <View style={styles.bottom}>
        {children}
        <Text style={styles.hint}>{hint ?? t('scan.hint')}</Text>
        <View style={styles.talk}>
          <TalkButton
            onAudio={onAudio ?? ((wav) => useOwnerVoice.getState().sendAudio(wav))}
            onPressStart={onTalkStart ?? (() => useOwnerVoice.getState().silence())}
            busy={busy ?? voiceBusy}
            texts={talkTexts}
            label={t('common.holdToTalk')}
            compact
            hideSpaceHint
          />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000000', overflow: 'hidden' },
  top: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    padding: space.md,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  title: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  titles: { flex: 1, minWidth: 0, gap: 2 },
  purpose: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  titleSmall: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: '#FFFFFF',
  },
  close: {
    width: ms(56),
    height: ms(56),
    borderRadius: ms(28),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.18)',
  },
  middle: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.lg,
    overflow: 'hidden',
  },
  toolBar: {
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingBottom: space.sm,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  frame: {
    width: '72%',
    maxWidth: 420,
    aspectRatio: 1,
    borderRadius: radius.xl,
    borderWidth: 3,
    borderColor: 'rgba(255,255,255,0.85)',
  },
  starting: { fontFamily: fonts.body, fontSize: fontSize.base, color: '#FFFFFF' },
  guideWrap: { width: '100%', alignItems: 'center', gap: space.sm },
  // The decoder reads the middle half of the frame first (barcodeFrames.centreBand / centreCrop).
  guide: {
    width: '78%',
    maxWidth: 560,
    aspectRatio: 2.2,
    borderRadius: radius.lg,
    borderWidth: 3,
    borderColor: 'rgba(255,255,255,0.9)',
    backgroundColor: 'rgba(255,255,255,0.04)',
  },
  guideText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '800',
    color: '#FFFFFF',
    textAlign: 'center',
    paddingHorizontal: space.sm,
    paddingVertical: 4,
    borderRadius: radius.md,
    backgroundColor: 'rgba(0,0,0,0.5)',
  },
  tools: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: space.sm },
  tool: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: ms(44),
    paddingHorizontal: space.md,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.6)',
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  toolBusy: { opacity: 0.6 },
  toolOn: { backgroundColor: 'rgba(255,214,10,0.45)' },
  toolText: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  typeRow: {
    flexDirection: 'row',
    gap: space.sm,
    alignSelf: 'center',
    width: '100%',
    maxWidth: 520,
  },
  typeInput: {
    flex: 1,
    minHeight: ms(48),
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    color: colors.text,
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    letterSpacing: 1,
  },
  typeUse: {
    minHeight: ms(48),
    paddingHorizontal: space.lg,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.ok,
  },
  typeUseText: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  note: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '700',
    color: '#FFE08A',
    textAlign: 'center',
  },
  problem: {
    alignItems: 'center',
    gap: space.md,
    padding: space.lg,
    borderRadius: radius.lg,
    backgroundColor: 'rgba(8,58,68,0.9)',
    maxWidth: 420,
  },
  problemText: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '700',
    color: '#FFFFFF',
    textAlign: 'center',
  },
  bottom: { gap: space.sm, padding: space.md, backgroundColor: 'rgba(0,0,0,0.45)' },
  hint: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: '#FFFFFF',
    textAlign: 'center',
  },
  talk: {
    width: '100%',
    maxWidth: 520,
    alignSelf: 'center',
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    padding: space.sm,
  },
});
