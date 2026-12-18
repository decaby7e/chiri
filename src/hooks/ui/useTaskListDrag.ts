import {
  type DragEndEvent,
  type DragStartEvent,
  type Modifier,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { TASK_LIST_INDENT_SHIFT_SIZE } from '$constants';
import { RecoverablePointerSensor } from '$lib/dnd/RecoverablePointerSensor';
import {
  getTaskDragGroupAt,
  getTaskDropParent,
  getTaskDropSlots,
  getTaskPlacement,
  projectTaskDrop,
  type TaskDropTarget,
  type TaskPlacement,
} from '$lib/dnd/taskListDrag';
import {
  buildTaskListRows,
  getTaskDragLayoutRows,
  getTasksWithoutDragged,
  type TaskListRow,
} from '$lib/task/listRows';
import type { FlattenedTask } from '$types/store/tasks';

/** distance from the list's top or bottom edge at which a drag starts scrolling it */
const AUTOSCROLL_EDGE = 56;
/** scroll speed in px/s with the pointer at or past the edge; it eases in across the zone */
const AUTOSCROLL_MAX_SPEED = 1100;
/** how long a dropped task stays at its drop position waiting for the move to apply */
const DROP_SETTLE_TIMEOUT = 1500;

interface TaskListDragGroup {
  key: string;
  tasks: readonly FlattenedTask[];
}

/** where the list's rows are, read on every frame of a drag */
export interface TaskListDragMeasurements {
  getRowSize: (row: TaskListRow) => number;
  /** viewport top of the element the rows are positioned in */
  getContentTop: () => number | null;
  scrollElement: HTMLElement | null;
}

export interface TaskListDrop {
  task: FlattenedTask;
  groupKey: string;
  /** the task was dropped into another group than its own */
  groupChanged: boolean;
  /** where it goes in the task tree; null for a drop on a collapsed group */
  placement: TaskPlacement | null;
}

interface UseTaskListDragOptions<G extends TaskListDragGroup> {
  /** every group in display order, collapsed ones included */
  groups: readonly G[];
  collapsedGroupKeys: ReadonlySet<string>;
  showGroupHeaders: boolean;
  /** whether a task may be dropped into a group other than its own */
  canDropInGroup: (task: FlattenedTask, groupKey: string) => boolean;
  measurementsRef: RefObject<TaskListDragMeasurements | null>;
  onDrop: (drop: TaskListDrop) => void;
}

interface DragSession {
  task: FlattenedTask;
  originGroupKey: string;
  originIndex: number;
  target: TaskDropTarget;
  /** false after the drop, while the moved task waits for the data to catch up */
  isDragging: boolean;
  /** the task shown above the drop target, to recognize the move once it's in the data */
  expectedAboveId: string | null;
}

interface Point {
  x: number;
  y: number;
}

const isSameTarget = (a: TaskDropTarget, b: TaskDropTarget) =>
  a.groupKey === b.groupKey && a.index === b.index && a.depth === b.depth;

/** the drag overlay follows the pointer vertically; its indent shows the target depth instead */
export const lockTaskDragOverlayToColumn: Modifier = ({ transform }) => ({ ...transform, x: 0 });

const getAutoscrollVelocity = (pointer: Point, start: Point, scrollElement: HTMLElement) => {
  const rect = scrollElement.getBoundingClientRect();
  const edge = Math.min(AUTOSCROLL_EDGE, rect.height / 4);
  if (edge <= 0) return 0;
  // only scroll toward where the pointer has moved since the drag started, so picking up a
  // task near an edge doesn't immediately scroll the list away from under it
  const ease = (depth: number) => AUTOSCROLL_MAX_SPEED * Math.min(1, depth / edge) ** 2;
  if (pointer.y < start.y && pointer.y < rect.top + edge) {
    return -ease(rect.top + edge - pointer.y);
  }
  if (pointer.y > start.y && pointer.y > rect.bottom - edge) {
    return ease(pointer.y - (rect.bottom - edge));
  }
  return 0;
};

/**
 * Dragging tasks in the virtualized task list.
 *
 * dnd-kit only activates and ends the drag and draws the overlay. Where the task lands is
 * worked out on every animation frame from the pointer and the list's row sizes (see
 * `$lib/dnd/taskListDrag`), and the list shows it by moving the dragged task's own row there,
 * so rows that scroll into view mid-drag are already in the right place.
 */
export const useTaskListDrag = <G extends TaskListDragGroup>({
  groups,
  collapsedGroupKeys,
  showGroupHeaders,
  canDropInGroup,
  measurementsRef,
  onDrop,
}: UseTaskListDragOptions<G>) => {
  const [session, setSession] = useState<DragSession | null>(null);
  const [blockedGroupKey, setBlockedGroupKeyState] = useState<string | null>(null);
  const blockedGroupKeyRef = useRef<string | null>(null);
  const setBlockedGroupKey = useCallback((key: string | null) => {
    blockedGroupKeyRef.current = key;
    setBlockedGroupKeyState(key);
  }, []);

  const sensors = useSensors(
    useSensor(RecoverablePointerSensor, { activationConstraint: { distance: 8 } }),
  );

  const activeTask = session?.task ?? null;
  const activeId = activeTask?.id ?? null;
  const originGroupKey = session?.originGroupKey ?? null;

  // the list without the dragged task, which is what drop targets are measured against
  const restRows = useMemo(
    () =>
      activeTask && originGroupKey !== null
        ? buildTaskListRows({
            groups,
            collapsedGroupKeys,
            showGroupHeaders,
            drag: { task: activeTask, originGroupKey, isDragging: true },
          })
        : [],
    [activeTask, collapsedGroupKeys, groups, originGroupKey, showGroupHeaders],
  );
  const restGroupTasks = useMemo(() => {
    const tasksByGroup = new Map<string, FlattenedTask[]>();
    if (!activeId) return tasksByGroup;
    for (const group of groups) {
      tasksByGroup.set(group.key, getTasksWithoutDragged(group.tasks, activeId));
    }
    return tasksByGroup;
  }, [activeId, groups]);

  const rows = useMemo(
    () =>
      buildTaskListRows({
        groups,
        collapsedGroupKeys,
        showGroupHeaders,
        drag: session
          ? {
              task: session.task,
              originGroupKey: session.originGroupKey,
              target: session.target,
              isDragging: session.isDragging,
            }
          : null,
      }),
    [collapsedGroupKeys, groups, session, showGroupHeaders],
  );

  // everything the per-frame loop and the drop read, kept current without restarting the loop
  const latest = useRef({ session, restRows, restGroupTasks, canDropInGroup, onDrop });
  useLayoutEffect(() => {
    latest.current = { session, restRows, restGroupTasks, canDropInGroup, onDrop };
  });

  const pointerRef = useRef<Point>({ x: 0, y: 0 });
  const startPointerRef = useRef<Point>({ x: 0, y: 0 });
  const grabOffsetRef = useRef(0);
  const requestedTargetRef = useRef<TaskDropTarget | null>(null);
  const frameRef = useRef<number | null>(null);
  const stopTrackingRef = useRef<() => void>(() => {});

  const stopTracking = useCallback(() => {
    stopTrackingRef.current();
    stopTrackingRef.current = () => {};
  }, []);

  const updateTarget = useCallback(() => {
    const { session: current, restRows: rest, restGroupTasks: groupTasks } = latest.current;
    const measurements = measurementsRef.current;
    const contentTop = measurements?.getContentTop();
    if (!current?.isDragging || !measurements || contentTop == null) return;

    const layoutRows = getTaskDragLayoutRows(rest, measurements.getRowSize);
    const pointer = pointerRef.current;
    const dragTop = pointer.y - grabOffsetRef.current - contentTop;
    const depthOffset = Math.round(
      (pointer.x - startPointerRef.current.x) / TASK_LIST_INDENT_SHIFT_SIZE,
    );
    const canDrop = (groupKey: string) => latest.current.canDropInGroup(current.task, groupKey);

    const target = projectTaskDrop({
      rows: layoutRows,
      groupTasks,
      originGroupKey: current.originGroupKey,
      dragTop,
      preferredDepth: current.task.depth + depthOffset,
      canDropInGroup: canDrop,
    });
    // compared against the last requested target too, since React may not have rendered it yet
    const requested = requestedTargetRef.current;
    if (!isSameTarget(target, requested ?? current.target)) {
      requestedTargetRef.current = target;
      setSession((session) =>
        session?.isDragging && session.task.id === current.task.id
          ? { ...session, target }
          : session,
      );
    }

    // the group under the pointer, when the task can't be dropped there
    const hoveredGroupKey = getTaskDragGroupAt(layoutRows, pointer.y - contentTop);
    const blocked =
      hoveredGroupKey &&
      hoveredGroupKey !== target.groupKey &&
      hoveredGroupKey !== current.originGroupKey &&
      !canDrop(hoveredGroupKey)
        ? hoveredGroupKey
        : null;
    if (blocked !== blockedGroupKeyRef.current) setBlockedGroupKey(blocked);
  }, [measurementsRef, setBlockedGroupKey]);

  const startTracking = useCallback(() => {
    stopTracking();
    let lastFrame: number | null = null;
    let scrollRemainder = 0;

    const handlePointerMove = (event: PointerEvent) => {
      pointerRef.current = { x: event.clientX, y: event.clientY };
    };

    const frame = (now: number) => {
      const scrollElement = measurementsRef.current?.scrollElement;
      const elapsed = lastFrame === null ? 0 : Math.min(50, now - lastFrame);
      lastFrame = now;
      if (scrollElement && elapsed > 0) {
        const velocity = getAutoscrollVelocity(
          pointerRef.current,
          startPointerRef.current,
          scrollElement,
        );
        const distance = (velocity * elapsed) / 1000 + scrollRemainder;
        const whole = Math.trunc(distance);
        scrollRemainder = velocity === 0 ? 0 : distance - whole;
        if (whole !== 0) scrollElement.scrollTop += whole;
      }
      updateTarget();
      frameRef.current = requestAnimationFrame(frame);
    };

    document.addEventListener('pointermove', handlePointerMove, { capture: true, passive: true });
    frameRef.current = requestAnimationFrame(frame);
    document.documentElement.classList.add('is-dragging');

    stopTrackingRef.current = () => {
      document.removeEventListener('pointermove', handlePointerMove, { capture: true });
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
      document.documentElement.classList.remove('is-dragging');
    };
  }, [measurementsRef, stopTracking, updateTarget]);

  useEffect(() => stopTracking, [stopTracking]);

  const reset = useCallback(() => {
    stopTracking();
    setSession(null);
    setBlockedGroupKey(null);
  }, [setBlockedGroupKey, stopTracking]);

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      const originGroup = groups.find((group) =>
        group.tasks.some((task) => task.id === event.active.id),
      );
      const task = originGroup?.tasks.find((t) => t.id === event.active.id);
      if (!originGroup || !task) return;

      // its descendants follow it, so every task before it stays in the list without it
      const originIndex = originGroup.tasks.indexOf(task);

      const activator = event.activatorEvent as PointerEvent | null;
      const start = { x: activator?.clientX ?? 0, y: activator?.clientY ?? 0 };
      startPointerRef.current = start;
      pointerRef.current = start;

      // how far below the task's top it was grabbed, measured against the list without it,
      // where its slot starts exactly where the task does
      const measurements = measurementsRef.current;
      const contentTop = measurements?.getContentTop();
      if (measurements && contentTop != null) {
        const rest = buildTaskListRows({
          groups,
          collapsedGroupKeys,
          showGroupHeaders,
          drag: { task, originGroupKey: originGroup.key, isDragging: true },
        });
        const slot = getTaskDropSlots(getTaskDragLayoutRows(rest, measurements.getRowSize)).find(
          (candidate) => candidate.groupKey === originGroup.key && candidate.index === originIndex,
        );
        grabOffsetRef.current = start.y - contentTop - (slot?.top ?? 0);
      }

      setBlockedGroupKey(null);
      requestedTargetRef.current = null;
      setSession({
        task,
        originGroupKey: originGroup.key,
        originIndex,
        target: { groupKey: originGroup.key, index: originIndex, depth: task.depth },
        isDragging: true,
        expectedAboveId: null,
      });
      startTracking();
    },
    [
      collapsedGroupKeys,
      groups,
      measurementsRef,
      setBlockedGroupKey,
      showGroupHeaders,
      startTracking,
    ],
  );

  const handleDragEnd = useCallback(
    (_event: DragEndEvent) => {
      stopTracking();
      setBlockedGroupKey(null);
      const { session: current, restGroupTasks: groupTasks } = latest.current;
      if (!current?.isDragging) return;

      const { task, target, originGroupKey, originIndex } = current;
      const isUnmoved =
        target.groupKey === originGroupKey &&
        target.index === originIndex &&
        target.depth === task.depth;
      if (isUnmoved) {
        setSession(null);
        return;
      }

      const targetTasks = groupTasks.get(target.groupKey) ?? [];
      const placement =
        target.index === null ? null : getTaskPlacement(targetTasks, target.index, target.depth);
      // keep the task where it was dropped until the move shows up in the data, rather than
      // letting it flash back to its old place for a frame
      setSession({
        ...current,
        isDragging: false,
        expectedAboveId:
          target.index === null || target.index === 0
            ? null
            : (targetTasks[target.index - 1]?.id ?? null),
      });
      latest.current.onDrop({
        task,
        groupKey: target.groupKey,
        groupChanged: target.groupKey !== originGroupKey,
        placement,
      });
    },
    [setBlockedGroupKey, stopTracking],
  );

  const handleDragCancel = useCallback(() => reset(), [reset]);

  // a settling drop ends once the dropped task shows up where it was dropped, or gives up
  // after a while (e.g. when the move failed) and lets the list show the data as it is
  const settling = session && !session.isDragging ? session : null;
  useEffect(() => {
    if (!settling) return;
    const { task, target, expectedAboveId } = settling;
    const group = groups.find((candidate) => candidate.key === target.groupKey);
    const index = group?.tasks.findIndex((candidate) => candidate.id === task.id) ?? -1;
    const isApplied =
      !!group &&
      index !== -1 &&
      (target.index === null ||
        (group.tasks[index].depth === target.depth &&
          (index === 0 ? null : group.tasks[index - 1].id) === expectedAboveId));
    if (isApplied) setSession((current) => (current === settling ? null : current));
  }, [groups, settling]);
  useEffect(() => {
    if (!settling) return;
    const timeout = setTimeout(
      () => setSession((current) => (current === settling ? null : current)),
      DROP_SETTLE_TIMEOUT,
    );
    return () => clearTimeout(timeout);
  }, [settling]);

  // drop the drag if its task goes away, e.g. deleted by a sync
  useEffect(() => {
    if (!activeId) return;
    if (!groups.some((group) => group.tasks.some((task) => task.id === activeId))) reset();
  }, [activeId, groups, reset]);

  const targetParentName = useMemo(() => {
    if (!session?.isDragging || session.target.index === null) return null;
    const parent = getTaskDropParent(
      restGroupTasks.get(session.target.groupKey) ?? [],
      session.target.index,
      session.target.depth,
    );
    return parent ? parent.title || 'Untitled' : null;
  }, [restGroupTasks, session]);

  return {
    rows,
    sensors,
    /** the task being dragged; null once it's dropped */
    activeTask: session?.isDragging ? session.task : null,
    originGroupKey,
    target: session?.isDragging ? session.target : null,
    targetParentName,
    blockedGroupKey,
    handleDragStart,
    handleDragEnd,
    handleDragCancel,
  };
};
