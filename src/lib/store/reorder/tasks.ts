import { db } from '$lib/database';
import type { TaskPlacement } from '$lib/dnd/taskListDrag';
import { loggers } from '$lib/logger';
import { dataStore } from '$lib/store';
import { getSortedTasks } from '$lib/store/tasks';
import type { SortConfig } from '$types/sort';
import type { FlattenedTask } from '$types/store/tasks';
import type { Task } from '$types/task/model';

type TaskUpdate = {
  sortOrder: number;
  parentUid: string | undefined;
  calendarId?: string;
  accountId?: string;
};

const log = loggers.dataStore;

const findNewParentUid = (
  flattenedItems: FlattenedTask[],
  activeId: string,
  activeIndex: number,
  overIndex: number,
  effectiveIndent: number,
) => {
  if (effectiveIndent === 0) return undefined;

  const searchStart =
    activeIndex === overIndex
      ? activeIndex - 1
      : activeIndex < overIndex
        ? overIndex
        : overIndex - 1;

  for (let i = searchStart; i >= 0; i--) {
    const candidate = flattenedItems[i];
    if (candidate.id === activeId) continue;
    if (candidate.depth === effectiveIndent - 1) return candidate.uid;
    if (candidate.depth < effectiveIndent - 1) break;
  }

  // fallback: find nearest ancestor shallower than the target indent
  const fallbackStart = (activeIndex === overIndex ? activeIndex : overIndex) - 1;
  for (let i = fallbackStart; i >= 0; i--) {
    const candidate = flattenedItems[i];
    if (candidate.id === activeId) continue;
    if (candidate.depth < effectiveIndent) return candidate.uid;
  }

  return undefined;
};

const getDescendantIds = (flattenedItems: FlattenedTask[], activeId: string): Set<string> => {
  const ids = new Set<string>();
  for (const item of flattenedItems) {
    if (item.ancestorIds.includes(activeId)) ids.add(item.id);
  }
  return ids;
};

/**
 * search backwards from a starting index to find the insert position among siblings
 */
const searchForInsertPosition = (
  flattenedItems: FlattenedTask[],
  startIndex: number,
  activeId: string,
  newParentUid: string | undefined,
  sortedSiblings: Task[],
  descendantIds: Set<string>,
  isMovingDown: boolean,
) => {
  for (let i = startIndex; i >= 0; i--) {
    const item = flattenedItems[i];
    if (item.id === activeId || descendantIds.has(item.id)) continue;

    if (item.parentUid === newParentUid) {
      const siblingIndex = sortedSiblings.findIndex((s) => s.id === item.id);
      if (siblingIndex !== -1) {
        // moving up lands right before the item dropped over, so only that one is inserted
        // before; a sibling found further up (e.g. at the end of a subtree) comes first
        return isMovingDown || i < startIndex ? siblingIndex + 1 : siblingIndex;
      }
    } else if (item.uid === newParentUid) {
      return 0; // insert at beginning of parent's children
    }
  }
  return 0;
};

const findInsertIndex = (
  flattenedItems: FlattenedTask[],
  activeId: string,
  activeIndex: number,
  overIndex: number,
  newParentUid: string | undefined,
  sortedSiblings: Task[],
  descendantIds: Set<string>,
  activeItem: FlattenedTask,
  isReindent: boolean,
) => {
  const isMovingDown = activeIndex < overIndex;

  // for re-indent without moving (parent changed), search from overIndex - 1
  const shouldUseReindentSearch = isReindent && activeItem.parentUid !== newParentUid;
  const searchStart = shouldUseReindentSearch ? overIndex - 1 : overIndex;
  const effectiveIsMovingDown = shouldUseReindentSearch ? true : isMovingDown;

  return searchForInsertPosition(
    flattenedItems,
    searchStart,
    activeId,
    newParentUid,
    sortedSiblings,
    descendantIds,
    effectiveIsMovingDown,
  );
};

const getCalendarInheritance = (
  tasks: Task[],
  newParentUid: string | undefined,
  activeTask: Task,
): { calendarId?: string; accountId?: string } => {
  if (!newParentUid || newParentUid === activeTask.parentUid) return {};
  const parentTask = tasks.find((t) => t.uid === newParentUid);
  if (!parentTask || parentTask.calendarId === activeTask.calendarId) return {};
  return { calendarId: parentTask.calendarId, accountId: parentTask.accountId };
};

const getAllDescendantIds = (tasks: Task[], parentUid: string): string[] => {
  const children = tasks.filter((t) => t.parentUid === parentUid);
  return children.flatMap((c) => [c.id, ...getAllDescendantIds(tasks, c.uid)]);
};

/**
 * compute a sortOrder for a task inserted between its neighbors that strictly
 * preserves the new order while leaving every other sibling's sortOrder
 * untouched. returns undefined when no integer strictly between the neighbors
 * exists (or the group is a single task), in which case the group must be
 * renumbered.
 */
const computeInsertedSortOrder = (prev: number | undefined, next: number | undefined) => {
  if (prev === undefined) {
    // insert before the first task
    return next !== undefined && next > Number.MIN_SAFE_INTEGER + 1 ? next - 1 : undefined;
  }
  if (next === undefined) {
    // insert after the last task
    return prev < Number.MAX_SAFE_INTEGER - 1 ? prev + 1 : undefined;
  }
  const mid = Math.floor((prev + next) / 2);
  return mid > prev && mid < next ? mid : undefined;
};

const buildSortOrderUpdates = (
  tasks: Task[],
  newOrder: Task[],
  activeId: string,
  activeTaskUid: string,
  newParentUid: string | undefined,
  inheritance: { calendarId?: string; accountId?: string },
): Map<string, TaskUpdate> => {
  const updates = new Map<string, TaskUpdate>();

  const activeIndex = newOrder.findIndex((t) => t.id === activeId);
  const activeTask = activeIndex !== -1 ? newOrder[activeIndex] : undefined;

  if (!activeTask) {
    return updates;
  }

  const prev = activeIndex > 0 ? newOrder[activeIndex - 1].sortOrder : undefined;
  const next = activeIndex < newOrder.length - 1 ? newOrder[activeIndex + 1].sortOrder : undefined;
  const isSoleGroup = prev === undefined && next === undefined;
  const insertedSortOrder = isSoleGroup ? undefined : computeInsertedSortOrder(prev, next);

  if (isSoleGroup || insertedSortOrder !== undefined) {
    // only the moved task needs a write: re-assign its parent (and optionally its
    // sortOrder to slot it between its neighbors). every other sibling keeps its
    // existing sortOrder, so a reorder is a single server write instead of
    // re-uploading the whole group.
    updates.set(activeId, {
      sortOrder: insertedSortOrder !== undefined ? insertedSortOrder : activeTask.sortOrder,
      parentUid: newParentUid,
      ...inheritance,
    });
  } else {
    // no integer strictly between the neighbors: renumber the whole group
    // monotonically to preserve the order.
    let prevSortOrder = Number.MIN_SAFE_INTEGER;
    for (const task of newOrder) {
      const sortOrder = prevSortOrder + 100;
      updates.set(task.id, {
        sortOrder,
        parentUid: task.id === activeId ? newParentUid : task.parentUid,
        ...(task.id === activeId ? inheritance : {}),
      });
      prevSortOrder = sortOrder;
    }
  }

  if (inheritance.calendarId) {
    for (const id of getAllDescendantIds(tasks, activeTaskUid)) {
      const existing = updates.get(id);
      if (existing) {
        existing.calendarId = inheritance.calendarId;
        existing.accountId = inheritance.accountId;
      } else {
        const task = tasks.find((t) => t.id === id);
        if (task) {
          updates.set(id, { sortOrder: task.sortOrder, parentUid: task.parentUid, ...inheritance });
        }
      }
    }
  }

  return updates;
};

const applyUpdates = (tasks: Task[], updates: Map<string, TaskUpdate>): Task[] => {
  return tasks.map((task) => {
    const update = updates.get(task.id);
    if (!update) return task;
    const movedToAnotherCalendar =
      update.calendarId !== undefined && update.calendarId !== task.calendarId;
    return {
      ...task,
      sortOrder: update.sortOrder,
      parentUid: update.parentUid,
      ...(update.calendarId && { calendarId: update.calendarId }),
      ...(update.accountId && { accountId: update.accountId }),
      ...(movedToAnotherCalendar && { href: undefined, etag: undefined }),
      synced: false,
      modifiedAt: new Date(),
    };
  });
};

/** saves a reordered task list, queueing removal of tasks that moved to another calendar */
const saveReorderedTasks = (
  computeReorder: (tasks: Task[], sortConfig: SortConfig) => Task[] | null,
): Task[] | null => {
  const data = dataStore.load();
  const reorderedTasks = computeReorder(data.tasks, data.ui.sortConfig);

  if (!reorderedTasks) return null;

  const reorderedById = new Map(reorderedTasks.map((task) => [task.id, task]));
  const deletedAt = new Date();
  const calendarMoveDeletions = data.tasks.flatMap((task) => {
    const reorderedTask = reorderedById.get(task.id);
    if (!task.href || !reorderedTask || reorderedTask.calendarId === task.calendarId) return [];

    return [
      {
        uid: task.uid,
        href: task.href,
        accountId: task.accountId,
        calendarId: task.calendarId,
        etag: task.etag,
        deletedAt,
      },
    ];
  });

  for (const deletion of calendarMoveDeletions) {
    db.addPendingDeletion(deletion).catch((error) =>
      log.error('Failed to persist pending deletion for dragged calendar move:', error),
    );
  }

  dataStore.save({
    ...data,
    tasks: reorderedTasks,
    pendingDeletions: [...data.pendingDeletions, ...calendarMoveDeletions],
  });
  return reorderedTasks;
};

export const reorderTasks = (
  activeId: string,
  overId: string,
  flattenedItems: FlattenedTask[],
  targetIndent?: number,
): Task[] | null =>
  saveReorderedTasks((tasks, sortConfig) =>
    reorderTaskList(tasks, activeId, overId, flattenedItems, sortConfig, targetIndent),
  );

export const moveTask = (activeId: string, placement: TaskPlacement): Task[] | null =>
  saveReorderedTasks((tasks, sortConfig) => moveTaskInList(tasks, activeId, placement, sortConfig));

export const reorderTaskList = (
  tasks: Task[],
  activeId: string,
  overId: string,
  flattenedItems: FlattenedTask[],
  sortConfig?: SortConfig,
  targetIndent?: number,
): Task[] | null => {
  const activeTask = tasks.find((t) => t.id === activeId);
  const overTask = tasks.find((t) => t.id === overId);

  if (!activeTask || !overTask) return null;

  const activeIndex = flattenedItems.findIndex((t) => t.id === activeId);
  const overIndex = flattenedItems.findIndex((t) => t.id === overId);

  if (activeIndex === -1 || overIndex === -1) return null;

  const overItem = flattenedItems[overIndex];
  const activeItem = flattenedItems[activeIndex];

  if (overItem.ancestorIds.includes(activeId)) return null;

  const effectiveIndent = targetIndent ?? overItem.depth;
  const newParentUid = findNewParentUid(
    flattenedItems,
    activeId,
    activeIndex,
    overIndex,
    effectiveIndent,
  );
  const descendantIds = getDescendantIds(flattenedItems, activeId);

  const siblings = tasks.filter(
    (t) => t.parentUid === newParentUid && t.id !== activeId && !descendantIds.has(t.id),
  );
  const sortedSiblings = getSortedTasks(siblings, sortConfig);

  const insertIndex = findInsertIndex(
    flattenedItems,
    activeId,
    activeIndex,
    overIndex,
    newParentUid,
    sortedSiblings,
    descendantIds,
    activeItem,
    activeId === overId,
  );

  const newOrder = [...sortedSiblings];
  newOrder.splice(Math.min(insertIndex, newOrder.length), 0, activeTask);

  const inheritance = getCalendarInheritance(tasks, newParentUid, activeTask);
  const updates = buildSortOrderUpdates(
    tasks,
    newOrder,
    activeId,
    activeTask.uid,
    newParentUid,
    inheritance,
  );

  return applyUpdates(tasks, updates);
};

const isSameOrDescendant = (tasks: Task[], uid: string, ancestorUid: string) => {
  const parentByUid = new Map(tasks.map((task) => [task.uid, task.parentUid]));
  const seen = new Set<string>();
  let current: string | undefined = uid;
  while (current && !seen.has(current)) {
    if (current === ancestorUid) return true;
    seen.add(current);
    current = parentByUid.get(current);
  }
  return false;
};

/**
 * moves a task to an explicit place in the task tree: under `parentUid`, right after its
 * previous sibling or, without one, right before its next sibling. returns null when nothing
 * would change or the placement is invalid (such as nesting a task inside itself)
 */
export const moveTaskInList = (
  tasks: Task[],
  activeId: string,
  placement: TaskPlacement,
  sortConfig?: SortConfig,
): Task[] | null => {
  const activeTask = tasks.find((t) => t.id === activeId);
  if (!activeTask) return null;

  const { parentUid, previousSiblingId, nextSiblingId } = placement;
  if (parentUid && isSameOrDescendant(tasks, parentUid, activeTask.uid)) return null;
  if (parentUid && !tasks.some((t) => t.uid === parentUid)) return null;

  const siblings = tasks.filter((t) => t.parentUid === parentUid && t.id !== activeId);
  const sortedSiblings = getSortedTasks(siblings, sortConfig);

  const previousIndex = previousSiblingId
    ? sortedSiblings.findIndex((t) => t.id === previousSiblingId)
    : -1;
  const nextIndex = nextSiblingId ? sortedSiblings.findIndex((t) => t.id === nextSiblingId) : -1;
  const insertIndex = previousIndex !== -1 ? previousIndex + 1 : nextIndex !== -1 ? nextIndex : 0;

  if (activeTask.parentUid === parentUid) {
    const currentOrder = getSortedTasks([...siblings, activeTask], sortConfig);
    if (currentOrder.findIndex((t) => t.id === activeId) === insertIndex) return null;
  }

  const newOrder = [...sortedSiblings];
  newOrder.splice(insertIndex, 0, activeTask);

  const inheritance = getCalendarInheritance(tasks, parentUid, activeTask);
  const updates = buildSortOrderUpdates(
    tasks,
    newOrder,
    activeId,
    activeTask.uid,
    parentUid,
    inheritance,
  );

  return applyUpdates(tasks, updates);
};

/**
 * the moves that take tasks out of their parents: each lands one level up, right after the
 * parent it left. deeper tasks go first so a selected parent and child each leave their own
 * parent, and later siblings go first so siblings keep their order once they're all out
 */
export const getRemoveFromParentMoves = (
  tasks: Task[],
  targetTasks: Task[],
): { activeId: string; placement: TaskPlacement }[] => {
  const tasksByUid = new Map(tasks.map((task) => [task.uid, task]));
  const getDepth = (task: Task) => {
    const seen = new Set<string>();
    let depth = 0;
    let parentUid = task.parentUid;
    while (parentUid && !seen.has(parentUid)) {
      seen.add(parentUid);
      depth++;
      parentUid = tasksByUid.get(parentUid)?.parentUid;
    }
    return depth;
  };

  return targetTasks
    .filter((task) => task.parentUid)
    .map((task) => ({ task, depth: getDepth(task) }))
    .sort((a, b) => b.depth - a.depth || b.task.sortOrder - a.task.sortOrder)
    .map(({ task }) => {
      const parent = task.parentUid ? tasksByUid.get(task.parentUid) : undefined;
      // a parent that's gone from the store leaves nothing to sit next to
      const placement: TaskPlacement = parent
        ? { parentUid: parent.parentUid, previousSiblingId: parent.id }
        : { parentUid: undefined };
      return { activeId: task.id, placement };
    });
};
