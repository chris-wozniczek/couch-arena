import type { TrackerUpdate } from '../game/playerTracker';

/** Camera capture is not readiness: every player must actually be tracked in guard. */
export function guardReady(update: TrackerUpdate): boolean {
  return Boolean(update.features?.valid && update.features.guardInFrame && update.defense.guard);
}

export function cameraError(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'Camera blocked. Allow camera access in your browser, then try again — or use keyboard.';
  if (name === 'NotFoundError') return 'No camera found. Plug one in and try again — or use keyboard.';
  if (name === 'NotReadableError')
    return 'Camera is busy. Close other camera apps and try again — or use keyboard.';
  return 'Could not start camera tracking. Try again — or jump in with keyboard.';
}
