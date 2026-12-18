import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Task } from '$types/task/model';
import { makeTask } from '../../fixtures';

const {
  deleteTaskMutate,
  permanentDeleteTaskMutate,
  setRecentlyDeletedViewMutate,
  toastInfo,
  confirm,
  confirmWithAlternate,
  close,
  setHasSeenRecentlyDeletedToast,
} = vi.hoisted(() => ({
  deleteTaskMutate: vi.fn(),
  permanentDeleteTaskMutate: vi.fn(),
  setRecentlyDeletedViewMutate: vi.fn(),
  toastInfo: vi.fn(),
  confirm: vi.fn(),
  confirmWithAlternate: vi.fn(),
  close: vi.fn(),
  setHasSeenRecentlyDeletedToast: vi.fn(),
}));

let currentTasks: Task[] = [];
let settings = {
  confirmBeforeMoveToRecentlyDeleted: false,
  deleteSubtasksWithParent: 'delete' as 'ask' | 'delete' | 'keep',
};

vi.mock('$context/settingsContext', () => ({
  useSettingsStore: () => ({
    ...settings,
    hasSeenRecentlyDeletedToast: false,
    setHasSeenRecentlyDeletedToast,
  }),
}));

vi.mock('$hooks/queries/useTasks', () => ({
  useTasks: () => ({ data: currentTasks }),
  useDeleteTask: () => ({ mutate: deleteTaskMutate }),
  usePermanentDeleteTask: () => ({ mutate: permanentDeleteTaskMutate }),
  useRestoreTask: () => ({ mutate: vi.fn() }),
}));

vi.mock('$hooks/queries/useUIState', () => ({
  useSetRecentlyDeletedView: () => ({ mutate: setRecentlyDeletedViewMutate }),
}));

vi.mock('$lib/toast-manager', () => ({
  toastManager: { info: toastInfo },
}));

vi.mock('$context/confirmDialogContext', () => ({
  useConfirmDialog: () => ({ confirm, confirmWithAlternate, close }),
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

import { useTaskDeletion } from '$hooks/deletion/useTaskDeletion';

beforeEach(() => {
  vi.clearAllMocks();
  currentTasks = [];
  settings = { confirmBeforeMoveToRecentlyDeleted: false, deleteSubtasksWithParent: 'delete' };
});

const Harness = ({
  taskIds,
  onResult,
  permanent = false,
}: {
  taskIds: Array<string | null | undefined>;
  onResult: (result: boolean) => void;
  permanent?: boolean;
}) => {
  const { moveTasksToRecentlyDeleted, deleteTasksPermanently } = useTaskDeletion();

  return createElement(
    'button',
    {
      'data-testid': 'delete-button',
      type: 'button',
      onClick: async () => {
        const result = permanent
          ? await deleteTasksPermanently(taskIds)
          : await moveTasksToRecentlyDeleted(taskIds);
        onResult(result);
      },
    },
    'Delete',
  );
};

const renderAndClick = async (
  container: HTMLDivElement,
  tasks: Task[],
  taskIds: Array<string | null | undefined>,
  permanent = false,
) => {
  currentTasks = tasks;
  const root = createRoot(container);
  let result: boolean | null = null;

  await act(async () => {
    root.render(
      createElement(Harness, {
        taskIds,
        permanent,
        onResult: (value) => {
          result = value;
        },
      }),
    );
  });

  const button = container.querySelector('[data-testid="delete-button"]') as HTMLButtonElement;

  await act(async () => {
    button.click();
  });

  root.unmount();
  return result;
};

describe('useTaskDeletion moveTasksToRecentlyDeleted', () => {
  it('does not show the recently deleted toast when deleting only discardable untitled drafts', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    const draft = makeTask({
      id: 'draft-1',
      uid: 'draft-uid-1',
      title: '',
      createdAt: new Date('2025-01-01T00:00:00.000Z'),
      modifiedAt: new Date('2025-01-01T00:00:00.000Z'),
    });

    const result = await renderAndClick(container, [draft], [draft.id]);

    expect(result).toBe(true);
    expect(permanentDeleteTaskMutate).toHaveBeenCalledTimes(1);
    expect(permanentDeleteTaskMutate).toHaveBeenCalledWith({ id: draft.id, deleteChildren: true });
    expect(deleteTaskMutate).not.toHaveBeenCalled();
    expect(toastInfo).not.toHaveBeenCalled();
    expect(setHasSeenRecentlyDeletedToast).not.toHaveBeenCalled();

    document.body.removeChild(container);
  });

  it('shows the recently deleted toast when deleting a normal task', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    const task = makeTask({
      id: 'task-1',
      uid: 'task-uid-1',
      title: 'Real task',
    });

    const result = await renderAndClick(container, [task], [task.id]);

    expect(result).toBe(true);
    expect(deleteTaskMutate).toHaveBeenCalledTimes(1);
    expect(deleteTaskMutate).toHaveBeenCalledWith({ id: task.id, deleteChildren: true });
    expect(permanentDeleteTaskMutate).not.toHaveBeenCalled();
    expect(toastInfo).toHaveBeenCalledTimes(1);
    expect(setHasSeenRecentlyDeletedToast).toHaveBeenCalledTimes(1);
    expect(setHasSeenRecentlyDeletedToast).toHaveBeenCalledWith(true);

    document.body.removeChild(container);
  });

  it('shows the recently deleted toast when deleting a mix of drafts and normal tasks', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    const draft = makeTask({
      id: 'draft-2',
      uid: 'draft-uid-2',
      title: '',
      createdAt: new Date('2025-01-01T00:00:00.000Z'),
      modifiedAt: new Date('2025-01-01T00:00:00.000Z'),
    });
    const task = makeTask({
      id: 'task-2',
      uid: 'task-uid-2',
      title: 'Real task',
    });

    const result = await renderAndClick(container, [draft, task], [draft.id, task.id]);

    expect(result).toBe(true);
    expect(permanentDeleteTaskMutate).toHaveBeenCalledTimes(1);
    expect(permanentDeleteTaskMutate).toHaveBeenCalledWith({ id: draft.id, deleteChildren: true });
    expect(deleteTaskMutate).toHaveBeenCalledTimes(1);
    expect(deleteTaskMutate).toHaveBeenCalledWith({ id: task.id, deleteChildren: true });
    expect(toastInfo).toHaveBeenCalledTimes(1);
    expect(setHasSeenRecentlyDeletedToast).toHaveBeenCalledWith(true);

    document.body.removeChild(container);
  });
});

describe('useTaskDeletion: asking about subtasks', () => {
  const parent = makeTask({ id: 'parent', uid: 'uid-parent', title: 'Parent' });
  const child = makeTask({
    id: 'child',
    uid: 'uid-child',
    parentUid: 'uid-parent',
    title: 'Child',
  });
  const grandchild = makeTask({
    id: 'grandchild',
    uid: 'uid-grandchild',
    parentUid: 'uid-child',
    title: 'Grandchild',
  });
  const tree = [parent, child, grandchild];

  const run = async (tasks: Task[], ids: string[], permanent = false) => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const result = await renderAndClick(container, tasks, ids, permanent);
    document.body.removeChild(container);
    return result;
  };

  beforeEach(() => {
    settings = { confirmBeforeMoveToRecentlyDeleted: true, deleteSubtasksWithParent: 'ask' };
  });

  it('keeps subtasks when the user picks "Keep subtasks", without a second confirmation', async () => {
    confirmWithAlternate.mockResolvedValueOnce('alternate');

    expect(await run(tree, ['parent'])).toBe(true);

    expect(confirmWithAlternate).toHaveBeenCalledWith(
      expect.objectContaining({
        confirmLabel: 'Delete all',
        alternateLabel: 'Keep subtasks',
        message: expect.stringContaining('2 subtasks'),
      }),
    );
    expect(confirm).not.toHaveBeenCalled();
    expect(deleteTaskMutate).toHaveBeenCalledWith({ id: 'parent', deleteChildren: false });
  });

  it('deletes subtasks when the user picks "Delete all"', async () => {
    confirmWithAlternate.mockResolvedValueOnce('confirm');

    expect(await run(tree, ['parent'])).toBe(true);

    expect(deleteTaskMutate).toHaveBeenCalledWith({ id: 'parent', deleteChildren: true });
  });

  it('deletes nothing when the user cancels', async () => {
    confirmWithAlternate.mockResolvedValueOnce('cancel');

    expect(await run(tree, ['parent'])).toBe(false);

    expect(deleteTaskMutate).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('uses the normal confirmation for a task without subtasks', async () => {
    confirm.mockResolvedValueOnce(true);

    expect(await run(tree, ['grandchild'])).toBe(true);

    expect(confirmWithAlternate).not.toHaveBeenCalled();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(deleteTaskMutate).toHaveBeenCalledWith({ id: 'grandchild', deleteChildren: true });
  });

  it('ignores subtasks that are already in Recently Deleted', async () => {
    confirm.mockResolvedValueOnce(true);
    const deletedChild = { ...child, deletedAt: new Date() };

    await run([parent, deletedChild], ['parent']);

    expect(confirmWithAlternate).not.toHaveBeenCalled();
  });

  it('only counts top-level selected parents in a multi-select', async () => {
    confirmWithAlternate.mockResolvedValueOnce('alternate');

    await run(tree, ['parent', 'child']);

    expect(confirmWithAlternate).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('1 of the 2 selected tasks') }),
    );
  });

  it('does not ask when the setting is "delete"', async () => {
    settings = { confirmBeforeMoveToRecentlyDeleted: false, deleteSubtasksWithParent: 'delete' };

    await run(tree, ['parent']);

    expect(confirmWithAlternate).not.toHaveBeenCalled();
    expect(deleteTaskMutate).toHaveBeenCalledWith({ id: 'parent', deleteChildren: true });
  });

  it('asks before permanently deleting, with a cannot-be-undone warning', async () => {
    confirmWithAlternate.mockResolvedValueOnce('alternate');

    expect(await run(tree, ['parent'], true)).toBe(true);

    expect(confirmWithAlternate).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Delete permanently',
        message: expect.stringContaining('cannot be undone'),
      }),
    );
    expect(confirm).not.toHaveBeenCalled();
    expect(permanentDeleteTaskMutate).toHaveBeenCalledWith({ id: 'parent', deleteChildren: false });
  });
});
