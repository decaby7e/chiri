import type { FlattenedTask } from '$types/store/tasks';

/**
 * Pure geometry for dragging tasks in the virtualized task list.
 *
 * The list never asks the DOM where rows are while a drag runs. Rows mount, unmount and get
 * re-measured as the list scrolls, so cached element rects go stale (which is what made the
 * dragged task drift away from the pointer). Instead the drop target comes from the same row
 * model the virtualizer lays the list out with: every row's size, stacked in display order.
 *
 * The layout used here is the list *without* the dragged task (the "rest" of the list). The
 * dragged task's slot is then the gap whose top is closest to the dragged task's top, which is
 * also where the slot is drawn, so the gap always sits under the dragged task. Because the rest
 * layout doesn't depend on where the slot currently is, the projection can't oscillate.
 */

/** a row of the task list without the dragged task, in content coordinates */
export type TaskDragLayoutRow =
  | {
      type: 'group-header';
      groupKey: string;
      isCollapsed: boolean;
      start: number;
      end: number;
    }
  | {
      type: 'task';
      groupKey: string;
      /** index among the group's remaining tasks */
      index: number;
      start: number;
      end: number;
    };

/** where a dragged task lands */
export interface TaskDropTarget {
  groupKey: string;
  /** insertion index among the group's remaining tasks; null drops into a collapsed group */
  index: number | null;
  depth: number;
}

interface TaskDropSlot {
  groupKey: string;
  index: number | null;
  top: number;
}

/** the gaps a dragged task can be dropped into, in display order */
export const getTaskDropSlots = (rows: readonly TaskDragLayoutRow[]): TaskDropSlot[] => {
  const slots: TaskDropSlot[] = [];

  for (const [position, row] of rows.entries()) {
    const next = rows[position + 1];
    if (row.type === 'group-header') {
      if (row.isCollapsed) {
        slots.push({ groupKey: row.groupKey, index: null, top: row.end });
      } else if (next?.type !== 'task' || next.groupKey !== row.groupKey) {
        // an expanded group whose only task is the dragged one
        slots.push({ groupKey: row.groupKey, index: 0, top: row.end });
      }
      continue;
    }

    slots.push({ groupKey: row.groupKey, index: row.index, top: row.start });
    if (next?.type !== 'task' || next.groupKey !== row.groupKey) {
      slots.push({ groupKey: row.groupKey, index: row.index + 1, top: row.end });
    }
  }

  return slots;
};

/** the group whose rows contain a content offset, if any */
export const getTaskDragGroupAt = (rows: readonly TaskDragLayoutRow[], offset: number) => {
  let groupKey: string | null = null;
  for (const row of rows) {
    if (row.start > offset) break;
    groupKey = row.groupKey;
  }
  return groupKey;
};

/**
 * the depth range a task can take in a slot: at most one level below the task above it, and
 * never shallower than the task below, since that one would otherwise read as its child
 */
export const getTaskDropDepthRange = (
  groupTasks: readonly FlattenedTask[],
  index: number,
  minDepth = 0,
) => {
  const above = index > 0 ? groupTasks[index - 1] : undefined;
  const below = groupTasks[index];
  const max = above ? above.depth + 1 : minDepth;
  const min = Math.min(max, Math.max(minDepth, below?.depth ?? minDepth));
  return { min, max };
};

interface ProjectTaskDropOptions {
  rows: readonly TaskDragLayoutRow[];
  /** each group's tasks without the dragged task and its descendants */
  groupTasks: ReadonlyMap<string, readonly FlattenedTask[]>;
  /** the dragged task's own group, which it may always be dropped back into */
  originGroupKey: string;
  /** top of the dragged task in content coordinates */
  dragTop: number;
  /** depth the dragged task asks for from its horizontal offset */
  preferredDepth: number;
  canDropInGroup: (groupKey: string) => boolean;
}

export const projectTaskDrop = ({
  rows,
  groupTasks,
  originGroupKey,
  dragTop,
  preferredDepth,
  canDropInGroup,
}: ProjectTaskDropOptions): TaskDropTarget => {
  let best: TaskDropSlot | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const slot of getTaskDropSlots(rows)) {
    if (slot.groupKey !== originGroupKey && !canDropInGroup(slot.groupKey)) continue;
    const distance = Math.abs(slot.top - dragTop);
    if (distance < bestDistance) {
      best = slot;
      bestDistance = distance;
    }
  }

  if (!best) return { groupKey: originGroupKey, index: 0, depth: 0 };
  if (best.index === null) return { groupKey: best.groupKey, index: null, depth: 0 };

  const { min, max } = getTaskDropDepthRange(groupTasks.get(best.groupKey) ?? [], best.index);
  return {
    groupKey: best.groupKey,
    index: best.index,
    depth: Math.min(max, Math.max(min, preferredDepth)),
  };
};

/** the task the dropped task would be nested under, if any */
export const getTaskDropParent = (
  groupTasks: readonly FlattenedTask[],
  index: number,
  depth: number,
) => {
  if (depth === 0) return undefined;
  for (let i = index - 1; i >= 0; i--) {
    const task = groupTasks[i];
    if (task.depth === depth - 1) return task;
    if (task.depth < depth - 1) return undefined;
  }
  return undefined;
};

/** where a dropped task goes in the task tree: its parent and the siblings it lands between */
export interface TaskPlacement {
  parentUid: string | undefined;
  previousSiblingId?: string;
  nextSiblingId?: string;
}

export const getTaskPlacement = (
  groupTasks: readonly FlattenedTask[],
  index: number,
  depth: number,
): TaskPlacement => {
  const parent = getTaskDropParent(groupTasks, index, depth);

  let previousSiblingId: string | undefined;
  for (let i = index - 1; i >= 0; i--) {
    const task = groupTasks[i];
    if (task.depth < depth) break;
    if (task.depth === depth) {
      previousSiblingId = task.id;
      break;
    }
  }

  const below = groupTasks[index];
  const nextSiblingId = below?.depth === depth ? below.id : undefined;

  return { parentUid: parent?.uid, previousSiblingId, nextSiblingId };
};
