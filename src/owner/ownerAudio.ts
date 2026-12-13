// One entry point for owner audio (talk dock, camera talk control, hands-free utterances). While the
// camera sheet is live it registers a frame grabber: the frame is taken the moment the speech is
// sent and rides along with that one voice request (attachImageToNextVoiceRequest).
import { t } from '@/lib/i18n.ts';
import { showToast } from '@/ui/Toast';
import { attachImageToNextVoiceRequest, clearAttachedImage } from '@/voice/imageAttachment';

import { useOwnerVoice } from './ownerVoice.ts';

type Grabber = () => Promise<string>;
let grabber: Grabber | null = null;

/** The camera sheet sets this while its preview is live, and clears it on close. */
export function setFrameGrabber(fn: Grabber | null): void {
  grabber = fn;
  if (!fn) clearAttachedImage();
}

export function hasFrameGrabber(): boolean {
  return grabber !== null;
}

/** Attach the current camera frame (if the camera is live) to the next voice request. */
export async function attachCurrentFrame(): Promise<boolean> {
  if (!grabber) return false;
  try {
    attachImageToNextVoiceRequest(await grabber());
    return true;
  } catch {
    showToast(t('scan.photoFailed'), 'error');
    return false;
  }
}

/** Send one owner utterance, with the camera frame when the camera is open. */
export async function sendOwnerAudio(wav: Blob): Promise<void> {
  if (useOwnerVoice.getState().busy) return;
  // A new-item card with a name is open: the sentence answers the card ("twenty", "rate 10"). A camera frame
  // would send it down the photo path on the server, which ignores the card, so none is attached.
  if (useOwnerVoice.getState().proposal?.draft.name.trim()) clearAttachedImage();
  else await attachCurrentFrame();
  await useOwnerVoice.getState().sendAudio(wav);
}
