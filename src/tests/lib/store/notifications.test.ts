import { afterEach, describe, expect, it, vi } from 'vitest';
import { dataStore, defaultDataStore } from '$lib/store';

const { databaseListeners, subscribe } = vi.hoisted(() => {
  const databaseListeners = new Set<() => void>();
  return {
    databaseListeners,
    subscribe: vi.fn((listener: () => void) => {
      databaseListeners.add(listener);
      return () => databaseListeners.delete(listener);
    }),
  };
});

vi.mock('$lib/database', () => ({ db: { subscribe } }));
vi.mock('$context/settingsContext', () => ({ settingsStore: { getState: vi.fn() } }));

const cleanups: Array<() => void> = [];
const listen = (listener: () => void) => {
  const unsubscribe = dataStore.subscribe(listener);
  cleanups.push(unsubscribe);
  return unsubscribe;
};
const databaseNotify = () => {
  for (const listener of databaseListeners) listener();
};

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  databaseListeners.clear();
  subscribe.mockClear();
});

describe('store notifications', () => {
  it('coalesces SQLite and cache notifications during a large nested sync batch', () => {
    const listener = vi.fn();
    listen(listener);
    dataStore.beginBatch();
    dataStore.beginBatch();
    try {
      for (let i = 0; i < 1000; i++) {
        dataStore.save({ ...defaultDataStore });
        databaseNotify();
      }
      expect(listener).not.toHaveBeenCalled();
    } finally {
      dataStore.endBatch();
      dataStore.endBatch();
    }
    expect(listener).toHaveBeenCalledTimes(1);
    databaseNotify();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('does not retain unmounted subscribers after repeated mount/unmount cycles', () => {
    const removedListener = vi.fn();
    for (let i = 0; i < 1000; i++) listen(() => removedListener())();
    databaseNotify();
    dataStore.save({ ...defaultDataStore });
    expect(removedListener).not.toHaveBeenCalled();
    expect(databaseListeners.size).toBe(0);
  });

  it('uses one SQLite subscription and keeps remaining subscribers alive', () => {
    const first = vi.fn();
    const second = vi.fn();
    const removeFirst = listen(first);
    const removeSecond = listen(second);
    expect(databaseListeners.size).toBe(1);
    databaseNotify();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    removeFirst();
    databaseNotify();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
    removeSecond();
    expect(databaseListeners.size).toBe(0);
    listen(first);
    databaseNotify();
    expect(first).toHaveBeenCalledTimes(2);
  });

  it('flushes a pending notification when a failed batch is released in finally', () => {
    const listener = vi.fn();
    listen(listener);
    expect(() => {
      dataStore.beginBatch();
      try {
        databaseNotify();
        throw new Error('sync failed');
      } finally {
        dataStore.endBatch();
      }
    }).toThrow('sync failed');
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
