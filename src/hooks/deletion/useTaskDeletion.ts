import { useCallback } from 'react';
import { useConfirmDialog } from '$context/confirmDialogContext';
import { useSettingsStore } from '$context/settingsContext';
import { useDeleteTask, usePermanentDeleteTask, useTasks } from '$hooks/queries/useTasks';
import { useSetRecentlyDeletedView } from '$hooks/queries/useUIState';
import { isDiscardableUntitledLocalDraft } from '$lib/task/deletion';
import { toastManager } from '$lib/toast-manager';
import type { Task } from '$types/task/model';
import { pluralize } from '$utils/misc';

const countAllDescendants = (tasks: Task[], parentUid: string): number => {
  const children = tasks.filter((t) => t.parentUid === parentUid);
  return children.reduce((acc, child) => acc + 1 + countAllDescendants(tasks, child.uid), 0);
};

/** subtasks that a delete would actually affect: the rest are already in Recently Deleted */
const countActiveDescendants = (tasks: Task[], parentUid: string) =>
  countAllDescendants(
    tasks.filter((t) => !t.deletedAt),
    parentUid,
  );

const hasSelectedAncestor = (task: Task, tasks: Task[], selectedUids: Set<string>) => {
  const seen = new Set<string>();
  let parentUid = task.parentUid;
  while (parentUid && !seen.has(parentUid)) {
    if (selectedUids.has(parentUid)) return true;
    seen.add(parentUid);
    parentUid = tasks.find((t) => t.uid === parentUid)?.parentUid;
  }
  return false;
};

const getSubtaskChoiceMessage = (
  tasksWithSubtasks: Array<{ task: Task; count: number }>,
  taskCount: number,
  permanent: boolean,
) => {
  const keepHint = 'Keep subtasks to turn them into regular tasks.';
  const deleteHint = permanent
    ? 'Delete all to permanently delete them too. This cannot be undone.'
    : 'Delete all to move them to Recently Deleted too.';

  if (taskCount === 1) {
    const { count } = tasksWithSubtasks[0];
    return `This task has ${count} ${pluralize(count, 'subtask')}. ${keepHint} ${deleteHint}`;
  }

  const withCount = tasksWithSubtasks.length;
  return `${withCount} of the ${taskCount} selected tasks have subtasks. ${keepHint} ${deleteHint}`;
};

const getPermanentDeleteMessage = (task: Task, tasks: Task[], deleteChildren: boolean) => {
  const descendantCount = countAllDescendants(tasks, task.uid);

  if (descendantCount > 0 && deleteChildren) {
    return `This task has ${descendantCount} ${pluralize(descendantCount, 'subtask')} that will also be permanently deleted. This cannot be undone.`;
  }

  if (descendantCount > 0) {
    return `This task has ${descendantCount} ${pluralize(descendantCount, 'subtask')} that will be kept. This cannot be undone.`;
  }

  return 'This will permanently delete the task. This cannot be undone.';
};

const getRecentlyDeletedMessage = (task: Task, tasks: Task[], deleteChildren: boolean) => {
  const descendantCount = countAllDescendants(tasks, task.uid);

  if (descendantCount > 0 && deleteChildren) {
    return `This task has ${descendantCount} ${pluralize(descendantCount, 'subtask')} that will also move to Recently Deleted.`;
  }

  if (descendantCount > 0) {
    return `This task has ${descendantCount} ${pluralize(descendantCount, 'subtask')} that will stay in your lists.`;
  }

  return 'You can restore this task from Recently Deleted.';
};

export const useTaskDeletion = () => {
  const {
    confirmBeforeMoveToRecentlyDeleted,
    deleteSubtasksWithParent,
    hasSeenRecentlyDeletedToast,
    setHasSeenRecentlyDeletedToast,
  } = useSettingsStore();
  const { data: tasks = [] } = useTasks();
  const deleteTaskMutation = useDeleteTask();
  const permanentDeleteTaskMutation = usePermanentDeleteTask();
  const setRecentlyDeletedViewMutation = useSetRecentlyDeletedView();
  const { confirm, confirmWithAlternate, close } = useConfirmDialog();

  /**
   * with the "ask" setting, a parent with subtasks gets a three-way dialog instead of the
   * plain confirmation. returns null when the user cancels, otherwise whether to delete
   * subtasks and whether the dialog already counted as the user's confirmation
   */
  const resolveDeleteChildren = useCallback(
    async (
      tasksToAsk: Task[],
      { permanent, title, subtitle }: { permanent: boolean; title: string; subtitle: string },
    ): Promise<{ deleteChildren: boolean; asked: boolean } | null> => {
      if (deleteSubtasksWithParent !== 'ask') {
        return { deleteChildren: deleteSubtasksWithParent === 'delete', asked: false };
      }

      const selectedUids = new Set(tasksToAsk.map((task) => task.uid));
      const tasksWithSubtasks = tasksToAsk.flatMap((task) => {
        const count = permanent
          ? countAllDescendants(tasks, task.uid)
          : countActiveDescendants(tasks, task.uid);
        // a selected parent of a selected task already covers that task's subtree
        return count > 0 && !hasSelectedAncestor(task, tasks, selectedUids)
          ? [{ task, count }]
          : [];
      });

      if (tasksWithSubtasks.length === 0) return { deleteChildren: true, asked: false };

      const choice = await confirmWithAlternate({
        title,
        subtitle,
        message: getSubtaskChoiceMessage(tasksWithSubtasks, tasksToAsk.length, permanent),
        confirmLabel: 'Delete all',
        alternateLabel: 'Keep subtasks',
        cancelLabel: 'Cancel',
        destructive: true,
      });
      close();
      if (choice === 'cancel') return null;
      return { deleteChildren: choice === 'confirm', asked: true };
    },
    [close, confirmWithAlternate, deleteSubtasksWithParent, tasks],
  );

  const moveTasksToRecentlyDeleted = useCallback(
    async (taskIds: Array<string | null | undefined>) => {
      const seenTaskIds = new Set<string>();
      const tasksToDelete = taskIds.flatMap((taskId) => {
        if (!taskId || seenTaskIds.has(taskId)) return [];
        seenTaskIds.add(taskId);

        const task = tasks.find((candidate) => candidate.id === taskId);
        return task ? [task] : [];
      });

      if (tasksToDelete.length === 0) return false;

      const normalTasks = tasksToDelete.filter(
        (task) => !isDiscardableUntitledLocalDraft(task, tasks),
      );
      const subtitleFor = (taskCount: number) =>
        taskCount === 1
          ? normalTasks[0].title || 'Untitled task'
          : `${taskCount} selected ${pluralize(taskCount, 'task')}`;

      const resolution = await resolveDeleteChildren(normalTasks, {
        permanent: false,
        title: 'Move to Recently Deleted',
        subtitle: normalTasks.length > 0 ? subtitleFor(normalTasks.length) : '',
      });
      if (!resolution) return false;
      const { deleteChildren } = resolution;

      if (confirmBeforeMoveToRecentlyDeleted && !resolution.asked && normalTasks.length > 0) {
        const taskCount = normalTasks.length;
        const message =
          taskCount === 1
            ? getRecentlyDeletedMessage(normalTasks[0], tasks, deleteChildren)
            : `${taskCount} selected ${pluralize(taskCount, 'task')} will move to Recently Deleted.`;

        const confirmed = await confirm({
          title: 'Move to Recently Deleted',
          subtitle: subtitleFor(taskCount),
          message,
          confirmLabel: 'Move to Recently Deleted',
          cancelLabel: 'Cancel',
          destructive: true,
        });
        close();
        if (!confirmed) return false;
      }

      for (const task of tasksToDelete) {
        if (isDiscardableUntitledLocalDraft(task, tasks)) {
          permanentDeleteTaskMutation.mutate({ id: task.id, deleteChildren: true });
        } else {
          deleteTaskMutation.mutate({ id: task.id, deleteChildren });
        }
      }

      if (normalTasks.length > 0 && !hasSeenRecentlyDeletedToast) {
        setHasSeenRecentlyDeletedToast(true);
        toastManager.info(
          'Moved to Recently Deleted',
          'Deleted tasks live in Recently Deleted until you restore or permanently delete them.',
          {
            groupKey: 'recently-deleted-intro',
            action: {
              label: 'View',
              onClick: () => setRecentlyDeletedViewMutation.mutate(),
            },
          },
        );
      }
      return true;
    },
    [
      close,
      confirm,
      confirmBeforeMoveToRecentlyDeleted,
      deleteTaskMutation,
      hasSeenRecentlyDeletedToast,
      permanentDeleteTaskMutation,
      resolveDeleteChildren,
      setHasSeenRecentlyDeletedToast,
      setRecentlyDeletedViewMutation,
      tasks,
    ],
  );

  const moveTaskToRecentlyDeleted = useCallback(
    (taskId: string | null | undefined) => moveTasksToRecentlyDeleted([taskId]),
    [moveTasksToRecentlyDeleted],
  );

  const deleteTasksPermanently = useCallback(
    async (taskIds: Array<string | null | undefined>) => {
      const seenTaskIds = new Set<string>();
      const tasksToDelete = taskIds.flatMap((taskId) => {
        if (!taskId || seenTaskIds.has(taskId)) return [];
        seenTaskIds.add(taskId);

        const task = tasks.find((t) => t.id === taskId);
        return task ? [task] : [];
      });

      if (tasksToDelete.length === 0) return false;

      const taskCount = tasksToDelete.length;
      const subtitle =
        taskCount === 1
          ? tasksToDelete[0].title || 'Untitled task'
          : `${taskCount} selected ${pluralize(taskCount, 'task')}`;

      const resolution = await resolveDeleteChildren(tasksToDelete, {
        permanent: true,
        title: 'Delete permanently',
        subtitle,
      });
      if (!resolution) return false;
      const { deleteChildren } = resolution;

      if (resolution.asked) {
        for (const task of tasksToDelete) {
          permanentDeleteTaskMutation.mutate({ id: task.id, deleteChildren });
        }
        return true;
      }

      const message =
        taskCount === 1
          ? getPermanentDeleteMessage(tasksToDelete[0], tasks, deleteChildren)
          : `This will permanently delete ${taskCount} selected ${pluralize(
              taskCount,
              'task',
            )}. This cannot be undone.`;

      const confirmed = await confirm({
        title: 'Delete permanently',
        subtitle,
        message,
        confirmLabel: 'Delete permanently',
        cancelLabel: 'Cancel',
        destructive: true,
      });
      close();
      if (!confirmed) return false;

      for (const task of tasksToDelete) {
        permanentDeleteTaskMutation.mutate({ id: task.id, deleteChildren });
      }
      return true;
    },
    [close, confirm, permanentDeleteTaskMutation, resolveDeleteChildren, tasks],
  );

  const deleteTaskPermanently = useCallback(
    (taskId: string | null | undefined) => deleteTasksPermanently([taskId]),
    [deleteTasksPermanently],
  );

  return {
    moveTaskToRecentlyDeleted,
    moveTasksToRecentlyDeleted,
    deleteTaskPermanently,
    deleteTasksPermanently,
  };
};
