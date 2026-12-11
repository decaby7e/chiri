import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useReorderTasks } from '$hooks/queries/useTasks';
import { dataStore, defaultDataStore } from '$lib/store';
import type { FlattenedTask } from '$types/store/tasks';
import { makeTask } from '../../fixtures';

const mocks = vi.hoisted(() => ({
  databaseListeners: new Set<() => void>(),
  updateTask: vi.fn(),
  queryClient: { setQueryData: vi.fn(), invalidateQueries: vi.fn() },
}));
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useMutation: (options: unknown) => options,
  useQueryClient: () => mocks.queryClient,
}));
vi.mock('$hooks/queries/useUIState', () => ({ requestSelectedTaskTitleAutofocus: vi.fn() }));
vi.mock('$lib/database', () => ({
  db: {
    updateTask: mocks.updateTask,
    logTaskChange: vi.fn(),
    subscribe: (listener: () => void) => {
      mocks.databaseListeners.add(listener);
      return () => mocks.databaseListeners.delete(listener);
    },
  },
}));
vi.mock('$context/settingsContext', () => ({ settingsStore: { getState: () => ({}) } }));

const databaseNotify = () => {
  for (const listener of mocks.databaseListeners) listener();
};
const tasks = Array.from({ length: 200 }, (_, i) =>
  makeTask({ id: `task-${i}`, uid: `uid-${i}`, sortOrder: 0, synced: true }),
);
const flattenedItems: FlattenedTask[] = tasks.map((task) => ({
  ...task,
  depth: 0,
  ancestorIds: [],
}));
const input = { activeId: 'task-0', overId: 'task-100', flattenedItems, targetIndent: 0 };
const mutation = () =>
  useReorderTasks() as unknown as { mutationFn: (variables: typeof input) => Promise<unknown> };
let unsubscribe: (() => void) | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  dataStore.save({ ...defaultDataStore, tasks });
  mocks.updateTask.mockImplementation(async () => databaseNotify());
});
afterEach(() => unsubscribe?.());

describe('reorder persistence batching', () => {
  it('coalesces every SQLite write when exhausted sort-order gaps renumber the list', async () => {
    const listener = vi.fn();
    unsubscribe = dataStore.subscribe(listener);
    await mutation().mutationFn(input);
    expect(mocks.updateTask).toHaveBeenCalledTimes(tasks.length);
    // One immediate cache update, then one persistence-completion update.
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('waits for outstanding writes before releasing the batch after a failure', async () => {
    const listener = vi.fn();
    unsubscribe = dataStore.subscribe(listener);
    let finishWrites: () => void = () => {};
    const pending = new Promise<void>((resolve) => {
      finishWrites = resolve;
    });
    mocks.updateTask.mockImplementation(async (id: string) => {
      if (id === 'task-0') throw new Error('SQLite failed');
      await pending;
      databaseNotify();
    });
    const result = mutation().mutationFn(input);
    const rejection = expect(result).rejects.toThrow('SQLite failed');
    await Promise.resolve();
    expect(listener).toHaveBeenCalledTimes(1);
    finishWrites();
    await rejection;
    expect(listener).toHaveBeenCalledTimes(2);
    databaseNotify();
    expect(listener).toHaveBeenCalledTimes(3);
  });
});
