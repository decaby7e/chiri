import { useSyncExternalStore } from 'react';

const prefersReducedMotionQuery = '(prefers-reduced-motion: reduce)';

/**
 * Shared `matchMedia` state for the reduced-motion preference.
 *
 * The task list mounts one `TaskItem` per task, and each item asked for this
 * preference. That meant one `MediaQueryList` and one `change` listener per
 * task, so a list with a thousand tasks registered a thousand listeners and
 * paid for them all on mount. Subscribers now share a single `MediaQueryList`
 * that is only listened to while at least one subscriber is mounted.
 */
let mediaQuery: MediaQueryList | null = null;
let subscriberCount = 0;
let cachedMatches: boolean | undefined;
const listeners = new Set<() => void>();

const handleChange = () => {
  cachedMatches = undefined;
  for (const listener of listeners) listener();
};

const getMediaQuery = () => {
  if (typeof window === 'undefined') return null;
  mediaQuery ??= window.matchMedia(prefersReducedMotionQuery);
  return mediaQuery;
};

const subscribe = (onStoreChange: () => void) => {
  const query = getMediaQuery();
  if (!query) return () => {};

  listeners.add(onStoreChange);
  if (subscriberCount === 0) {
    cachedMatches = undefined;
    query.addEventListener('change', handleChange);
  }
  subscriberCount += 1;

  return () => {
    listeners.delete(onStoreChange);
    subscriberCount -= 1;
    if (subscriberCount === 0) {
      query.removeEventListener('change', handleChange);
      cachedMatches = undefined;
    }
  };
};

const getSnapshot = () => {
  const query = getMediaQuery();
  if (!query) return false;
  cachedMatches ??= query.matches;
  return cachedMatches;
};

const getServerSnapshot = () => false;

export const usePrefersReducedMotion = () =>
  useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
