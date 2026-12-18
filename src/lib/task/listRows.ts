import type { TaskDragLayoutRow, TaskDropTarget } from '$lib/dnd/taskListDrag';
import type { FlattenedTask } from '$types/store/tasks';
import { getSortableItemKey } from '$utils/sortable';

interface TaskListGroup {
  key: string;
  tasks: readonly FlattenedTask[];
}

export type TaskListRow<G extends TaskListGroup = TaskListGroup> =
  | {
      key: string;
      type: 'group-header';
      group: G;
      isCollapsed: boolean;
      /** the first row of the list, which doesn't need the gap that separates groups */
      isFirst: boolean;
    }
  | {
      key: string;
      type: 'task';
      group: G;
      task: FlattenedTask;
      /** the depth the row is shown at, which is the dragged task's target depth for its row */
      depth: number;
      /** the dragged task's slot rather than a regular row */
      isDragSlot: boolean;
      /** index among the group's tasks as shown, not counting the dragged task */
      groupIndex: number;
    };

/** the dragged task while a drag runs, or while a dropped task waits for its move to apply */
export interface TaskListRowsDrag {
  task: FlattenedTask;
  originGroupKey: string;
  /** where to show the dragged task; leave out to lay out the list without it */
  target?: TaskDropTarget;
  isDragging: boolean;
}

const isHiddenByDrag = (task: FlattenedTask, activeId: string) =>
  task.id === activeId || task.ancestorIds.includes(activeId);

/** the groups a drag keeps on screen even when it leaves them empty */
const isDragGroup = (drag: TaskListRowsDrag | null | undefined, groupKey: string) =>
  !!drag && (groupKey === drag.originGroupKey || groupKey === drag.target?.groupKey);

/** a group's tasks without the dragged task and the descendants it carries */
export const getTasksWithoutDragged = (tasks: readonly FlattenedTask[], activeId: string) =>
  tasks.filter((task) => !isHiddenByDrag(task, activeId));

/**
 * the task list's rows: each group's header (when grouped) followed by its tasks unless it's
 * collapsed. while a drag runs the dragged task and its descendants leave their place, and
 * the dragged task is shown at its target instead, so the rest of the list makes room there
 */
export const buildTaskListRows = <G extends TaskListGroup>({
  groups,
  collapsedGroupKeys,
  showGroupHeaders,
  drag,
}: {
  groups: readonly G[];
  collapsedGroupKeys: ReadonlySet<string>;
  showGroupHeaders: boolean;
  drag?: TaskListRowsDrag | null;
}): TaskListRow<G>[] => {
  const rows: TaskListRow<G>[] = [];
  const activeId = drag?.task.id;
  const target = drag?.target;
  let placedDragged = false;

  const pushDragged = (group: G | undefined, depth: number, groupIndex: number) => {
    if (!drag || !group || placedDragged) return;
    placedDragged = true;
    rows.push({
      key: getSortableItemKey(drag.task.id, drag.task.parentUid),
      type: 'task',
      group,
      task: drag.task,
      depth,
      isDragSlot: drag.isDragging,
      groupIndex,
    });
  };

  for (const group of groups) {
    const isCollapsed = collapsedGroupKeys.has(group.key);
    const tasks = activeId ? getTasksWithoutDragged(group.tasks, activeId) : group.tasks;
    if (tasks.length === 0 && !isCollapsed && !isDragGroup(drag, group.key)) continue;

    if (showGroupHeaders) {
      rows.push({
        key: `group:${group.key}`,
        type: 'group-header',
        group,
        isCollapsed,
        isFirst: rows.length === 0,
      });
    }

    const targetIndex = target?.groupKey === group.key ? target.index : undefined;
    if (isCollapsed) {
      if (targetIndex === null) pushDragged(group, 0, 0);
      continue;
    }

    const targetDepth = target?.depth ?? 0;
    for (const [index, task] of tasks.entries()) {
      if (targetIndex === index) pushDragged(group, targetDepth, index);
      rows.push({
        key: getSortableItemKey(task.id, task.parentUid),
        type: 'task',
        group,
        task,
        depth: task.depth,
        isDragSlot: false,
        groupIndex: index,
      });
    }
    if (targetIndex != null && targetIndex >= tasks.length) {
      pushDragged(group, targetDepth, tasks.length);
    }
  }

  // the target's group went away mid-drag (e.g. a sync changed it): keep the dragged row
  // mounted until the next projection finds it a new slot
  if (target) {
    const originGroup = groups.find((group) => group.key === drag?.originGroupKey);
    pushDragged(originGroup ?? groups[0], drag?.task.depth ?? 0, 0);
  }

  return rows;
};

/** stacks rows by their sizes, the same way the virtualizer positions them */
export const getTaskDragLayoutRows = (
  rows: readonly TaskListRow[],
  getRowSize: (row: TaskListRow) => number,
): TaskDragLayoutRow[] => {
  let offset = 0;
  return rows.map((row) => {
    const start = offset;
    offset += getRowSize(row);
    return row.type === 'group-header'
      ? {
          type: 'group-header',
          groupKey: row.group.key,
          isCollapsed: row.isCollapsed,
          start,
          end: offset,
        }
      : { type: 'task', groupKey: row.group.key, index: row.groupIndex, start, end: offset };
  });
};
