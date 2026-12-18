import { closestCenter, DndContext, DragOverlay, type Modifier } from '@dnd-kit/core';
import {
  SortableContext,
  type SortingStrategy,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import ClipboardPlus from 'lucide-react/icons/clipboard-plus';
import FunnelX from 'lucide-react/icons/funnel-x';
import SearchX from 'lucide-react/icons/search-x';
import Trash2 from 'lucide-react/icons/trash-2';
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { RecentlyDeletedNoticeBanner } from '$components/banners/RecentlyDeletedNoticeBanner';
import { ShortcutKeycaps } from '$components/ShortcutKeycaps';
import { TaskGroupHeader } from '$components/TaskGroupHeader';
import { TaskQuickAddInput } from '$components/TaskQuickAddInput';
import { TaskItem } from '$components/taskItem/TaskItem';
import { DEFAULT_SORT_CONFIG, DEFAULT_TASK_GROUP_CONFIG } from '$constants';
import { useSettingsStore } from '$context/settingsContext';
import { useTaskHighlight } from '$context/taskHighlightContext';
import { useCreateTask, useUpdateTask } from '$hooks/queries/useTasks';
import { useUIState } from '$hooks/queries/useUIState';
import { useVisibleTaskGroups, type VisibleTaskGroup } from '$hooks/queries/useVisibleTasks';
import { truncateName, useSortableDrag } from '$hooks/ui/useSortableDrag';
import { useTaskListSelection } from '$hooks/ui/useTaskListSelection';
import { useTaskRowScroll } from '$hooks/ui/useTaskRowScroll';
import { loggers } from '$lib/logger';
import { getDueDateForGroup, getEffectiveTaskGroupConfig } from '$lib/task/grouping';
import type { LucideIcon } from '$types/lucide';
import type { KeyboardShortcut } from '$types/shortcuts';
import type { FlattenedTask } from '$types/store/tasks';
import { getSortableItemKey } from '$utils/sortable';

const TASK_ROW_ESTIMATED_HEIGHT = 104;
const GROUP_HEADER_ESTIMATED_HEIGHT = 36;
const TASK_LIST_OVERSCAN = 6;

const log = loggers.taskList;

type TaskListRow =
  | {
      key: string;
      type: 'group-header';
      group: VisibleTaskGroup;
      isCollapsed: boolean;
    }
  | {
      key: string;
      type: 'task';
      group: VisibleTaskGroup;
      task: FlattenedTask;
      isLastInGroup: boolean;
    };

/** the hint above the dragged task: the due-date group it moves to, or how it re-nests */
const TaskDragLabel = ({
  dropGroup,
  targetIndent,
  originalIndent,
  targetParentName,
}: {
  dropGroup: { label: string; isAllowed: boolean } | null;
  targetIndent: number;
  originalIndent: number;
  targetParentName: string | null;
}) => {
  if (dropGroup) {
    return (
      <div
        className={`absolute -top-6 left-2 whitespace-nowrap rounded-sm px-2 py-0.5 text-xs shadow-sm ${dropGroup.isAllowed ? 'bg-primary-500 text-primary-contrast' : 'bg-surface-600 text-white'}`}
      >
        {dropGroup.isAllowed ? `→ ${dropGroup.label}` : `Can't move to ${dropGroup.label}`}
      </div>
    );
  }

  if (targetIndent === originalIndent) return null;

  return (
    <div className="absolute -top-6 left-2 whitespace-nowrap rounded-sm bg-primary-500 px-2 py-0.5 text-primary-contrast text-xs shadow-sm">
      {targetIndent > originalIndent
        ? `→ Nest in ${truncateName(targetParentName || 'parent')}`
        : targetIndent === 0
          ? '← Move to root'
          : `← Move under ${truncateName(targetParentName || 'parent')}`}
    </div>
  );
};

const getEmptyState = (
  isRecentlyDeleted: boolean,
  isFilterView: boolean,
  isSearching: boolean,
  newTaskShortcut: KeyboardShortcut | undefined,
): { Icon: LucideIcon; title: string; description: ReactNode } => {
  if (isRecentlyDeleted) {
    return {
      Icon: Trash2,
      title: isSearching ? 'No deleted tasks found' : 'Recently Deleted is empty',
      description: isSearching
        ? 'Try adjusting your search terms.'
        : 'Deleted tasks will appear here until you restore or permanently delete them.',
    };
  }

  if (isSearching) {
    return {
      Icon: SearchX,
      title: 'No tasks found',
      description: 'Try adjusting your search terms.',
    };
  }

  if (isFilterView) {
    return {
      Icon: FunnelX,
      title: 'No tasks match this filter',
      description: 'Tasks will appear here when they match this filter.',
    };
  }

  return {
    Icon: ClipboardPlus,
    title: 'No tasks yet',
    description: (
      <>
        Add a task above
        {newTaskShortcut?.key ? (
          <>
            {' or press '}
            <ShortcutKeycaps shortcut={newTaskShortcut} />
          </>
        ) : null}{' '}
        to create a new task.
      </>
    ),
  };
};

export const TaskList = () => {
  const { data: uiState } = useUIState();
  const { keyboardShortcuts, newTaskReveal } = useSettingsStore();
  const { highlightedTaskId, highlightTask } = useTaskHighlight();
  const visibleTaskGroups = useVisibleTaskGroups();
  const taskListRef = useRef<HTMLDivElement>(null);
  const taskVirtualContentRef = useRef<HTMLDivElement>(null);
  const [collapsedGroupKeys, setCollapsedGroupKeys] = useState<ReadonlySet<string>>(new Set());
  const initializedDefaultGroupKeys = useRef(new Set<string>());
  useEffect(() => {
    const defaults = visibleTaskGroups
      .filter(
        (group) => group.defaultCollapsed && !initializedDefaultGroupKeys.current.has(group.key),
      )
      .map((group) => group.key);
    if (defaults.length === 0) return;

    for (const key of defaults) initializedDefaultGroupKeys.current.add(key);
    setCollapsedGroupKeys((keys) => new Set([...keys, ...defaults]));
  }, [visibleTaskGroups]);
  const displayedTaskGroups = useMemo(
    () => visibleTaskGroups.filter((group) => !collapsedGroupKeys.has(group.key)),
    [collapsedGroupKeys, visibleTaskGroups],
  );
  const flattenedTasks = useMemo(
    () => displayedTaskGroups.flatMap((group) => group.tasks),
    [displayedTaskGroups],
  );
  const createTaskMutation = useCreateTask();
  const updateTaskMutation = useUpdateTask();
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [revealTaskId, setRevealTaskId] = useState<string | null>(null);
  const newTaskInputRef = useRef<HTMLInputElement>(null);

  const sortConfig = uiState?.sortConfig ?? DEFAULT_SORT_CONFIG;
  const taskGroupConfig = uiState?.taskGroupConfig ?? DEFAULT_TASK_GROUP_CONFIG;
  const activeCalendarId = uiState?.activeCalendarId ?? null;
  const effectiveTaskGroupConfig = getEffectiveTaskGroupConfig(taskGroupConfig, activeCalendarId);
  const searchQuery = uiState?.searchQuery ?? '';
  const activeView = uiState?.activeView ?? 'tasks';
  const taskGroupKeys = useMemo(
    () =>
      new Map(
        displayedTaskGroups.flatMap((group) => group.tasks.map((task) => [task.id, group.key])),
      ),
    [displayedTaskGroups],
  );
  const getDragScope = useCallback(
    (task: (typeof flattenedTasks)[number]) =>
      effectiveTaskGroupConfig.mode === 'none' ? 'all' : (taskGroupKeys.get(task.id) ?? task.id),
    [effectiveTaskGroupConfig.mode, taskGroupKeys],
  );

  // with due-date groups, dropping a task into another group moves its due date there.
  // the completed group isn't a date, so its tasks stay put
  const isDueDateGrouping = effectiveTaskGroupConfig.mode === 'due-date';
  const canLeaveGroup = useCallback(
    (task: FlattenedTask) =>
      isDueDateGrouping && !!taskGroupKeys.get(task.id)?.startsWith('due-date:'),
    [isDueDateGrouping, taskGroupKeys],
  );
  const canDropInGroup = useCallback(
    (task: FlattenedTask, groupKey: string) =>
      canLeaveGroup(task) && getDueDateForGroup(groupKey, task) !== null,
    [canLeaveGroup],
  );
  const handleDropInGroup = useCallback(
    async (task: FlattenedTask, groupKey: string) => {
      const updates = getDueDateForGroup(groupKey, task);
      if (!updates) return false;
      try {
        // the same update the due date picker makes, so it's logged and synced like one
        await updateTaskMutation.mutateAsync({ id: task.id, updates });
        return true;
      } catch (error) {
        log.error('Failed to move task to another due date group:', error);
        return false;
      }
    },
    [updateTaskMutation],
  );

  const {
    activeItem: activeTask,
    targetIndent,
    targetParentName,
    dropScopeTarget,
    originalIndentRef,
    visibleItems: visibleFlattenedTasks,
    sensors,
    handleDragStart,
    handleDragMove,
    handleDragEnd,
    handleDragCancel,
  } = useSortableDrag({
    flattenedItems: flattenedTasks,
    minIndent: 0,
    getDragScope,
    canDropInScope: canDropInGroup,
    onDropInScope: handleDropInGroup,
  });

  // group headers accept drops for the other groups the dragged task can move to, which is
  // the only way into a collapsed group
  const isGroupHeaderDroppable = (groupKey: string) =>
    !!activeTask &&
    taskGroupKeys.get(activeTask.id) !== groupKey &&
    canDropInGroup(activeTask, groupKey);
  const isGroupDropTarget = (groupKey: string) =>
    dropScopeTarget?.isAllowed === true && dropScopeTarget.scope === groupKey;
  const getGroupLabel = (groupKey: string) =>
    visibleTaskGroups.find((group) => group.key === groupKey)?.label ?? groupKey;

  const visibleTaskIds = useMemo(
    () => new Set(visibleFlattenedTasks.map((task) => task.id)),
    [visibleFlattenedTasks],
  );
  const sortableTaskIds = useMemo(
    () => visibleFlattenedTasks.map((task) => task.id),
    [visibleFlattenedTasks],
  );

  // rows only make room for the dragged task inside its own group. hovering another group
  // highlights that group instead, since the task can't be shown there until its date changes
  const taskSortingStrategy = useCallback<SortingStrategy>(
    (args) => {
      const activeId = sortableTaskIds[args.activeIndex];
      const overId = sortableTaskIds[args.overIndex];
      if (activeId === undefined || overId === undefined) return null;
      if (taskGroupKeys.get(activeId) !== taskGroupKeys.get(overId)) return null;
      return verticalListSortingStrategy(args);
    },
    [sortableTaskIds, taskGroupKeys],
  );

  const showGroupHeaders = effectiveTaskGroupConfig.mode !== 'none';
  const taskListRows = useMemo(() => {
    const rows: TaskListRow[] = [];

    for (const group of visibleTaskGroups) {
      const isCollapsed = collapsedGroupKeys.has(group.key);
      const tasks = group.tasks.filter((task) => visibleTaskIds.has(task.id));
      if (tasks.length === 0 && !isCollapsed) continue;

      if (showGroupHeaders) {
        rows.push({
          key: `group:${group.key}`,
          type: 'group-header',
          group,
          isCollapsed,
        });
      }

      if (isCollapsed) continue;
      for (const [index, task] of tasks.entries()) {
        rows.push({
          key: getSortableItemKey(task.id, task.parentUid),
          type: 'task',
          group,
          task,
          isLastInGroup: index === tasks.length - 1,
        });
      }
    }

    return rows;
  }, [collapsedGroupKeys, showGroupHeaders, visibleTaskGroups, visibleTaskIds]);

  const taskRowIndexById = useMemo(() => {
    const indexes = new Map<string, number>();
    for (const [index, row] of taskListRows.entries()) {
      if (row.type === 'task') indexes.set(row.task.id, index);
    }
    return indexes;
  }, [taskListRows]);

  const groupTaskRowBounds = useMemo(() => {
    const bounds = new Map<string, { first: number; last: number }>();
    for (const [index, row] of taskListRows.entries()) {
      if (row.type !== 'task') continue;
      const current = bounds.get(row.group.key);
      if (current) current.last = index;
      else bounds.set(row.group.key, { first: index, last: index });
    }
    return bounds;
  }, [taskListRows]);

  const taskListRowOffsets = useMemo(() => {
    const offsets = [0];
    for (const row of taskListRows) {
      const estimatedSize =
        row.type === 'group-header' ? GROUP_HEADER_ESTIMATED_HEIGHT : TASK_ROW_ESTIMATED_HEIGHT;
      offsets.push((offsets[offsets.length - 1] ?? 0) + estimatedSize);
    }
    return offsets;
  }, [taskListRows]);

  const activeRowIndex = activeTask ? taskRowIndexById.get(activeTask.id) : undefined;
  const taskListVirtualizer = useVirtualizer({
    count: taskListRows.length,
    getScrollElement: () => taskListRef.current,
    estimateSize: (index) =>
      taskListRows[index]?.type === 'group-header'
        ? GROUP_HEADER_ESTIMATED_HEIGHT
        : TASK_ROW_ESTIMATED_HEIGHT,
    getItemKey: (index) => taskListRows[index]?.key ?? index,
    // keep the dragged row mounted while a drag scrolls it out of view, so dnd-kit's active
    // node stays in the document on long drags between groups
    rangeExtractor: (range) => {
      const indexes = defaultRangeExtractor(range);
      if (activeRowIndex === undefined || indexes.includes(activeRowIndex)) return indexes;
      return [...indexes, activeRowIndex].sort((a, b) => a - b);
    },
    overscan: TASK_LIST_OVERSCAN,
    directDomUpdates: true,
    directDomUpdatesMode: 'position',
  });

  const setTaskVirtualContentRef = useCallback(
    (node: HTMLDivElement | null) => {
      taskVirtualContentRef.current = node;
      taskListVirtualizer.containerRef(node);
    },
    [taskListVirtualizer],
  );

  const highlightedOrSelectedTaskId = highlightedTaskId ?? uiState?.selectedTaskId ?? null;
  const lastRowIndex = taskListRows.length - 1;
  const rowScrollTarget = {
    lastRowIndex,
    virtualizer: taskListVirtualizer,
    scrollElementRef: taskListRef,
    contentRef: taskVirtualContentRef,
  };
  useTaskRowScroll({
    taskId: highlightedOrSelectedTaskId,
    rowIndex:
      highlightedOrSelectedTaskId === null
        ? undefined
        : taskRowIndexById.get(highlightedOrSelectedTaskId),
    // a highlight is a "look here", so it lands where the task card's own reveal expects it
    align: highlightedTaskId ? 'center' : 'auto',
    ...rowScrollTarget,
  });
  // a task added to the list from the quick-add field is revealed too, without taking
  // the selection or the input's focus away from the next task
  useTaskRowScroll({
    taskId: revealTaskId,
    rowIndex: revealTaskId === null ? undefined : taskRowIndexById.get(revealTaskId),
    ...rowScrollTarget,
  });

  const restrictTaskDragToGroup = useCallback<Modifier>(
    ({ draggingNodeRect, transform }) => {
      // a task that can move to another due-date group may leave its own
      if (!activeTask || canLeaveGroup(activeTask)) return transform;
      const activeGroupKey = taskGroupKeys.get(activeTask.id);
      const rowBounds = activeGroupKey ? groupTaskRowBounds.get(activeGroupKey) : undefined;
      const virtualContent = taskVirtualContentRef.current;
      if (!rowBounds || !virtualContent || !draggingNodeRect) {
        return transform;
      }

      const virtualContentTop = virtualContent.getBoundingClientRect().top;
      const totalEstimatedSize = taskListRowOffsets[taskListRowOffsets.length - 1] ?? 0;
      const measurementScale =
        totalEstimatedSize > 0 ? taskListVirtualizer.getTotalSize() / totalEstimatedSize : 1;
      const groupTop = virtualContentTop + taskListRowOffsets[rowBounds.first] * measurementScale;
      const groupBottom =
        virtualContentTop + taskListRowOffsets[rowBounds.last + 1] * measurementScale;
      return {
        ...transform,
        y: Math.min(
          Math.max(transform.y, groupTop - draggingNodeRect.top),
          groupBottom - draggingNodeRect.bottom,
        ),
      };
    },
    [
      activeTask,
      canLeaveGroup,
      groupTaskRowBounds,
      taskGroupKeys,
      taskListRowOffsets,
      taskListVirtualizer,
    ],
  );

  const {
    clearSelection,
    handleSelectionCheckboxClick,
    handleTaskClick,
    handleTaskContextMenu,
    isSelectionMode,
    selectedTaskIdSet,
  } = useTaskListSelection({ visibleTasks: visibleFlattenedTasks });

  const handleCreateTaskFromInput = () => {
    const title = newTaskTitle.trim();
    if (!title) return;

    clearSelection();
    createTaskMutation.mutate(
      { title },
      {
        onSuccess: (task) => {
          // the highlight provider reveals the row itself, through the same target as a
          // notification click
          if (newTaskReveal === 'highlight') highlightTask(task.id);
          else if (newTaskReveal === 'scroll') setRevealTaskId(task.id);
        },
      },
    );
    setNewTaskTitle('');
  };

  const handleTaskKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      handleCreateTaskFromInput();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setNewTaskTitle('');
    }
  };

  const newTaskShortcut = keyboardShortcuts.find((shortcut) => shortcut.id === 'new-task');

  // group order is derived from task properties; manual drag-reordering applies within each group.
  const isRecentlyDeleted = activeView === 'recently-deleted';
  const isFilterView = activeView === 'filter';
  const isDragEnabled = sortConfig.mode === 'manual' && !isRecentlyDeleted;
  const taskListHeader = isRecentlyDeleted ? (
    <div className="app-task-list shrink-0 bg-surface-50 px-4 py-4 dark:bg-surface-900">
      <RecentlyDeletedNoticeBanner />
    </div>
  ) : (
    <TaskQuickAddInput
      inputRef={newTaskInputRef}
      onCreate={handleCreateTaskFromInput}
      onKeyDown={handleTaskKeyDown}
      onTitleChange={setNewTaskTitle}
      title={newTaskTitle}
    />
  );

  const visibleTaskCount = visibleTaskGroups.reduce(
    (count, group) => count + group.tasks.length,
    0,
  );
  if (visibleTaskCount === 0) {
    const isSearching = searchQuery.trim().length > 0;
    const { Icon, title, description } = getEmptyState(
      isRecentlyDeleted,
      isFilterView,
      isSearching,
      newTaskShortcut,
    );

    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {taskListHeader}
        <div className="app-task-list flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain p-4">
          <div className="flex flex-1 flex-col items-center justify-center p-4 text-center">
            <Icon className="mb-4 h-16 w-16 text-surface-500 dark:text-surface-600" />
            <h3 className="mb-2 font-medium text-lg text-surface-700 dark:text-surface-300">
              {title}
            </h3>
            <p className="mb-6 text-surface-500 dark:text-surface-400">{description}</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {taskListHeader}

      <div
        ref={taskListRef}
        className="app-task-list min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
        <div className="px-4 pt-1.5 pb-4">
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            modifiers={
              effectiveTaskGroupConfig.mode === 'none' ? undefined : [restrictTaskDragToGroup]
            }
            onDragStart={handleDragStart}
            onDragMove={handleDragMove}
            onDragEnd={handleDragEnd}
            onDragCancel={handleDragCancel}
          >
            <SortableContext
              items={sortableTaskIds}
              strategy={taskSortingStrategy}
              disabled={!isDragEnabled}
            >
              <div ref={setTaskVirtualContentRef} className="relative">
                {taskListVirtualizer.getVirtualItems().map((virtualRow) => {
                  const row = taskListRows[virtualRow.index];
                  if (!row) return null;

                  return (
                    <div
                      key={row.key}
                      data-index={virtualRow.index}
                      ref={taskListVirtualizer.measureElement}
                      className="absolute left-0 w-full"
                    >
                      {row.type === 'group-header' ? (
                        <div className={row.isCollapsed ? 'pb-4' : ''}>
                          <TaskGroupHeader
                            group={row.group}
                            isCollapsed={row.isCollapsed}
                            isDroppable={isGroupHeaderDroppable(row.group.key)}
                            isDropTarget={isGroupDropTarget(row.group.key)}
                            onToggleCollapsed={() =>
                              setCollapsedGroupKeys((keys) => {
                                const next = new Set(keys);
                                if (next.has(row.group.key)) next.delete(row.group.key);
                                else next.add(row.group.key);
                                return next;
                              })
                            }
                          />
                        </div>
                      ) : (
                        <div className={row.isLastInGroup && showGroupHeaders ? 'pb-4' : 'pb-1.5'}>
                          <TaskItem
                            task={row.task}
                            depth={row.task.depth}
                            ancestorIds={row.task.ancestorIds}
                            isDragEnabled={isDragEnabled && !isSelectionMode}
                            isMultiSelected={selectedTaskIdSet.has(row.task.id)}
                            isSelectionMode={isSelectionMode}
                            hideDueDateBadge={
                              row.group.key.startsWith('due-date:') &&
                              row.group.key !== 'due-date:overdue' &&
                              !row.task.parentUid
                            }
                            hideStartDateBadge={
                              row.group.key.startsWith('start-date:') && !row.task.parentUid
                            }
                            hideCalendarBadge={row.group.key.startsWith('calendar:')}
                            onTaskClick={handleTaskClick}
                            onSelectionCheckboxClick={handleSelectionCheckboxClick}
                            onTaskContextMenu={handleTaskContextMenu}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </SortableContext>

            <DragOverlay dropAnimation={null}>
              {activeTask ? (
                <div
                  className="drag-overlay relative"
                  style={{ marginLeft: `${targetIndent * 24}px` }}
                >
                  <TaskDragLabel
                    dropGroup={
                      dropScopeTarget && canLeaveGroup(activeTask)
                        ? {
                            label: getGroupLabel(dropScopeTarget.scope),
                            isAllowed: dropScopeTarget.isAllowed,
                          }
                        : null
                    }
                    targetIndent={targetIndent}
                    originalIndent={originalIndentRef.current}
                    targetParentName={targetParentName}
                  />
                  <TaskItem
                    task={activeTask}
                    depth={0}
                    ancestorIds={[]}
                    isDragEnabled={false}
                    isOverlay
                  />
                </div>
              ) : null}
            </DragOverlay>
          </DndContext>
        </div>
      </div>
    </div>
  );
};
