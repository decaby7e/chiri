import {
  type DragEndEvent,
  type DragMoveEvent,
  type DragOverEvent,
  type DragStartEvent,
  type UniqueIdentifier,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TASK_LIST_INDENT_SHIFT_SIZE } from '$constants';
import { useReorderTasks } from '$hooks/queries/useTasks';
import { RecoverablePointerSensor } from '$lib/dnd/RecoverablePointerSensor';
import type { FlattenedTask } from '$types/store/tasks';

export const truncateName = (name: string, maxLength = 20) => {
  if (name.length <= maxLength) return name;
  return `${name.substring(0, maxLength - 1)}…`;
};

interface UseSortableDragOptions {
  flattenedItems: FlattenedTask[];
  /** minimum allowed indent level. 0 for root-level lists, 1 for subtask editors */
  minIndent?: number;
  /** called with the new parent task's ID when an item is dropped into a parent that is itself in the list */
  onDropIntoParent?: (parentId: string) => void;
  /** limits an active drag to items sharing the same scope */
  getDragScope?: (item: FlattenedTask) => string;
  /** whether an item may be dropped into a different scope; drops into other scopes are ignored without it */
  canDropInScope?: (item: FlattenedTask, scope: string) => boolean;
  /**
   * applies a drop into another scope. the item is then moved to the root level next to the
   * item it was dropped on, unless this resolves to false or it was dropped on a bare scope
   * droppable (one whose data carries `dropScope` instead of being an item)
   */
  onDropInScope?: (item: FlattenedTask, scope: string) => Promise<boolean> | boolean;
}

/** a hovered scope other than the dragged item's own */
export interface DropScopeTarget {
  scope: string;
  isAllowed: boolean;
}

export const useSortableDrag = ({
  flattenedItems,
  minIndent = 0,
  onDropIntoParent,
  getDragScope,
  canDropInScope,
  onDropInScope,
}: UseSortableDragOptions) => {
  const reorderTasksMutation = useReorderTasks();

  const [activeItem, setActiveItem] = useState<FlattenedTask | null>(null);
  const [targetIndent, setTargetIndent] = useState(0);
  const [targetParentName, setTargetParentName] = useState<string | null>(null);
  const [dropScopeTarget, setDropScopeTarget] = useState<DropScopeTarget | null>(null);
  const originalIndentRef = useRef(0);

  const sensors = useSensors(
    useSensor(RecoverablePointerSensor, { activationConstraint: { distance: 8 } }),
  );

  // hide carried children of the dragged item during drag to avoid empty space
  const visibleItems = useMemo(() => {
    if (!activeItem) return flattenedItems;
    return flattenedItems.filter((t) => !t.ancestorIds.includes(activeItem.id));
  }, [flattenedItems, activeItem]);

  const dragItems = useMemo(() => {
    if (!activeItem || !getDragScope) return visibleItems;
    const activeScope = getDragScope(activeItem);
    return visibleItems.filter((item) => getDragScope(item) === activeScope);
  }, [activeItem, getDragScope, visibleItems]);

  // the scope `over` belongs to when it differs from the dragged item's, else null
  const getOtherOverScope = useCallback(
    (over: DragOverEvent['over']) => {
      if (!activeItem || !getDragScope || !over) return null;
      const dropScope = over.data.current?.dropScope;
      const overItem =
        typeof dropScope === 'string' ? undefined : visibleItems.find((t) => t.id === over.id);
      const overScope =
        typeof dropScope === 'string' ? dropScope : overItem && getDragScope(overItem);
      if (overScope === undefined || overScope === getDragScope(activeItem)) return null;
      return { scope: overScope, isAllowed: canDropInScope?.(activeItem, overScope) ?? false };
    },
    [activeItem, canDropInScope, getDragScope, visibleItems],
  );

  // clear active item if it no longer exists (e.g. deleted during drag)
  useEffect(() => {
    if (activeItem && !flattenedItems.find((t) => t.id === activeItem.id)) {
      setActiveItem(null);
      setTargetIndent(0);
      setTargetParentName(null);
      setDropScopeTarget(null);
    }
  }, [activeItem, flattenedItems]);

  // adds `is-dragging`, which suppresses hover states on all child elements
  // TODO: We could optimize this by not relying on useEffect
  useEffect(() => {
    if (activeItem) {
      document.documentElement.classList.add('is-dragging');
      return () => document.documentElement.classList.remove('is-dragging');
    }
  }, [activeItem]);

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      const item = flattenedItems.find((t) => t.id === event.active.id);
      if (item) {
        setActiveItem(item);
        originalIndentRef.current = item.depth;
        setTargetIndent(item.depth);
      }
    },
    [flattenedItems],
  );

  const handleDragMove = useCallback(
    (event: DragMoveEvent) => {
      const { active, over } = event;
      if (!activeItem || !over) return;

      // a drop into another scope lands at the root level, so nesting doesn't apply
      const otherScope = getOtherOverScope(over);
      setDropScopeTarget((current) =>
        current?.scope === otherScope?.scope && current?.isAllowed === otherScope?.isAllowed
          ? current
          : otherScope,
      );
      if (otherScope?.isAllowed) {
        setTargetIndent(minIndent);
        setTargetParentName(null);
        return;
      }

      const activeIndex = dragItems.findIndex((t) => t.id === active.id);
      const overIndex = dragItems.findIndex((t) => t.id === over.id);
      if (activeIndex === -1 || overIndex === -1) return;

      const taskAboveIndex =
        activeIndex < overIndex
          ? overIndex
          : activeIndex > overIndex
            ? overIndex - 1
            : activeIndex - 1;

      let maxIndent = minIndent;
      for (let i = taskAboveIndex; i >= 0; i--) {
        const t = dragItems[i];
        if (t.id !== active.id) {
          maxIndent = t.depth + 1;
          break;
        }
      }

      const indentDelta = Math.round(event.delta.x / TASK_LIST_INDENT_SHIFT_SIZE);
      const newIndent = Math.max(
        minIndent,
        Math.min(maxIndent, originalIndentRef.current + indentDelta),
      );
      setTargetIndent(newIndent);

      let parentName: string | null = null;
      for (let i = taskAboveIndex; i >= 0; i--) {
        const t = dragItems[i];
        if (t.id !== active.id && t.depth === newIndent - 1) {
          parentName = t.title || 'Untitled';
          break;
        }
      }
      setTargetParentName(parentName);
    },
    [activeItem, dragItems, getOtherOverScope, minIndent],
  );

  const handleDragCancel = useCallback(() => {
    setActiveItem(null);
    setTargetIndent(0);
    setTargetParentName(null);
    setDropScopeTarget(null);
  }, []);

  const dropInOtherScope = useCallback(
    (activeId: UniqueIdentifier, overId: UniqueIdentifier, scope: string) => {
      const droppedItem = visibleItems.find((t) => t.id === activeId);
      if (!droppedItem || !onDropInScope) return;
      const overItem = visibleItems.find((t) => t.id === overId);

      // the scope change goes first so the reorder works on the updated task. the reorder
      // uses every visible item, since the neighbors it slots between are in the new scope
      void Promise.resolve(onDropInScope(droppedItem, scope)).then((applied) => {
        if (applied === false || !overItem || overItem.ancestorIds.includes(droppedItem.id)) {
          return;
        }
        reorderTasksMutation.mutate({
          activeId: droppedItem.id,
          overId: overItem.id,
          flattenedItems: visibleItems,
          targetIndent: minIndent,
        });
      });
    },
    [minIndent, onDropInScope, reorderTasksMutation, visibleItems],
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      const finalIndent = targetIndent;
      const otherScope = getOtherOverScope(over);
      setActiveItem(null);
      setTargetIndent(0);
      setTargetParentName(null);
      setDropScopeTarget(null);

      if (!over) return;

      if (otherScope) {
        if (otherScope.isAllowed) dropInOtherScope(active.id, over.id, otherScope.scope);
        return;
      }

      const overAncestorIds = (over.data.current?.ancestorIds as string[]) ?? [];
      if (overAncestorIds.includes(active.id as string)) return;

      const activeIndex = dragItems.findIndex((t) => t.id === active.id);
      const overIndex = dragItems.findIndex((t) => t.id === over.id);
      if (activeIndex === -1 || overIndex === -1) return;

      const activeListItem = dragItems[activeIndex];
      if (active.id === over.id && activeListItem.depth === finalIndent) return;

      reorderTasksMutation.mutate({
        activeId: active.id as string,
        overId: over.id as string,
        flattenedItems: dragItems,
        targetIndent: finalIndent,
      });

      if (onDropIntoParent && finalIndent > minIndent) {
        const taskAboveIndex = activeIndex < overIndex ? overIndex : overIndex - 1;
        for (let i = taskAboveIndex; i >= 0; i--) {
          const t = dragItems[i];
          if (t.id !== active.id && t.depth === finalIndent - 1) {
            onDropIntoParent(t.id);
            break;
          }
        }
      }
    },
    [
      dragItems,
      dropInOtherScope,
      getOtherOverScope,
      minIndent,
      onDropIntoParent,
      reorderTasksMutation,
      targetIndent,
    ],
  );

  return {
    activeItem,
    targetIndent,
    targetParentName,
    dropScopeTarget,
    originalIndentRef,
    visibleItems,
    sensors,
    handleDragStart,
    handleDragMove,
    handleDragEnd,
    handleDragCancel,
  };
};
