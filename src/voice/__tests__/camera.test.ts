import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAX_IMAGE_BYTES, VoiceRequestSchema } from '@shared/contracts/voice.ts';

import { encodeSteps, fitWithin } from '../cameraShared';
import {
  attachImageToNextVoiceRequest,
  clearAttachedImage,
  hasAttachedImage,
  ImageAttachmentError,
  takeAttachedImage,
  withAttachedImage,
} from '../imageAttachment';

const JPEG = '/9j/' + 'A'.repeat(100);

afterEach(() => {
  clearAttachedImage();
  vi.useRealTimers();
});

describe('frame sizing', () => {
  it('long side <= 1280, aspect kept, never upscaled', () => {
    expect(fitWithin(1920, 1080)).toEqual({ width: 1280, height: 720 });
    expect(fitWithin(1080, 1920)).toEqual({ width: 720, height: 1280 });
    expect(fitWithin(640, 480)).toEqual({ width: 640, height: 480 });
    expect(fitWithin(4000, 3000, 1000)).toEqual({ width: 1000, height: 750 });
  });

  it('re-encode steps get smaller', () => {
    const steps = encodeSteps(0.7, 1280);
    expect(steps[0]).toEqual({ quality: 0.7, maxSide: 1280 });
    expect(steps.at(-1)?.maxSide).toBe(640);
  });
});

describe('attach an image to the next voice request', () => {
  it('rides along once, then is gone', () => {
    attachImageToNextVoiceRequest(`data:image/jpeg;base64,${JPEG}`);
    expect(hasAttachedImage()).toBe(true);
    const body = withAttachedImage({ text: 'idha add panniko', mode: 'owner' as const, shop_id: '11111111-1111-4111-8111-111111111111' });
    expect(body).toMatchObject({ image_base64: JPEG, image_mime: 'image/jpeg' });
    expect(VoiceRequestSchema.safeParse(body).success).toBe(true);
    expect(withAttachedImage({ a: 1 })).toEqual({ a: 1 });
    expect(takeAttachedImage()).toBeNull();
  });

  it('expires after 60 s', () => {
    vi.useFakeTimers();
    attachImageToNextVoiceRequest(JPEG);
    vi.advanceTimersByTime(60_001);
    expect(takeAttachedImage()).toBeNull();
  });

  it('refuses non-JPEG and oversize photos', () => {
    expect(() => attachImageToNextVoiceRequest('iVBORw0KGgo')).toThrow(ImageAttachmentError);
    const big = '/9j/' + 'A'.repeat(Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 8);
    expect(() => attachImageToNextVoiceRequest(big)).toThrow('1.5 MB');
    expect(hasAttachedImage()).toBe(false);
  });
});
