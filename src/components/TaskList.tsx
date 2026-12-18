import { DndContext, DragOverlay } from '@dnd-kit/core';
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
  useLayoutEffect,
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
import { useTaskGroupCollapse } from '$context/taskGroupCollapseContext';
import { useTaskHighlight } from '$context/taskHighlightContext';
import { useCreateTask, useMoveTask, useUpdateTask } from '$hooks/queries/useTasks';
import { useUIState } from '$hooks/queries/useUIState';
import { useVisibleTaskGroups } from '$hooks/queries/useVisibleTasks';
import { truncateName } from '$hooks/ui/useSortableDrag';
import {
  lockTaskDragOverlayToColumn,
  type TaskListDragMeasurements,
  type TaskListDrop,
  useTaskListDrag,
} from '$hooks/ui/useTaskListDrag';
import { useTaskListSelection } from '$hooks/ui/useTaskListSelection';
import { useTaskRowScroll } from '$hooks/ui/useTaskRowScroll';
import { loggers } from '$lib/logger';
import { getDueDateForGroup, getEffectiveTaskGroupConfig } from '$lib/task/grouping';
import type { TaskListRow } from '$lib/task/listRows';
import type { LucideIcon } from '$types/lucide';
import type { KeyboardShortcut } from '$types/shortcuts';
import type { FlattenedTask } from '$types/store/tasks';

const TASK_ROW_ESTIMATED_HEIGHT = 104;
const GROUP_HEADER_ESTIMATED_HEIGHT = 36;
const TASK_LIST_OVERSCAN = 6;
/** horizontal offset per nesting level of a task row */
const TASK_DEPTH_INDENT = 24;

const log = loggers.taskList;

const estimateRowSize = (row: TaskListRow | undefined) =>
  row?.type === 'group-header' ? GROUP_HEADER_ESTIMATED_HEIGHT : TASK_ROW_ESTIMATED_HEIGHT;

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
  const { collapsedGroupKeys, toggleGroupCollapsed, applyDefaultCollapsedGroups } =
    useTaskGroupCollapse();
  useEffect(() => {
    applyDefaultCollapsedGroups(visibleTaskGroups);
  }, [applyDefaultCollapsedGroups, visibleTaskGroups]);
  const createTaskMutation = useCreateTask();
  const updateTaskMutation = useUpdateTask();
  const moveTaskMutation = useMoveTask();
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
        visibleTaskGroups.flatMap((group) => group.tasks.map((task) => [task.id, group.key])),
      ),
    [visibleTaskGroups],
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
  const handleTaskDrop = useCallback(
    async ({ task, groupKey, groupChanged, placement }: TaskListDrop) => {
      if (groupChanged && !(await handleDropInGroup(task, groupKey))) return;
      if (placement) moveTaskMutation.mutate({ activeId: task.id, placement });
    },
    [handleDropInGroup, moveTaskMutation],
  );

  const showGroupHeaders = effectiveTaskGroupConfig.mode !== 'none';
  const dragMeasurementsRef = useRef<TaskListDragMeasurements | null>(null);
  const {
    rows: taskListRows,
    sensors,
    activeTask,
    originGroupKey,
    target: dragTarget,
    targetParentName,
    blockedGroupKey,
    handleDragStart,
    handleDragEnd,
    handleDragCancel,
  } = useTaskListDrag({
    groups: visibleTaskGroups,
    collapsedGroupKeys,
    showGroupHeaders,
    canDropInGroup,
    measurementsRef: dragMeasurementsRef,
    onDrop: handleTaskDrop,
  });

  const getGroupLabel = (groupKey: string) =>
    visibleTaskGroups.find((group) => group.key === groupKey)?.label ?? groupKey;
  // a header lights up when the dragged task is headed into its group from another one
  const dropGroupKey =
    activeTask && dragTarget && dragTarget.groupKey !== originGroupKey ? dragTarget.groupKey : null;

  const visibleTasks = useMemo(
    () => taskListRows.flatMap((row) => (row.type === 'task' ? [row.task] : [])),
    [taskListRows],
  );

  const taskRowIndexById = useMemo(() => {
    const indexes = new Map<string, number>();
    for (const [index, row] of taskListRows.entries()) {
      if (row.type === 'task') indexes.set(row.task.id, index);
    }
    return indexes;
  }, [taskListRows]);

  const activeRowIndex = activeTask ? taskRowIndexById.get(activeTask.id) : undefined;
  const taskListVirtualizer = useVirtualizer({
    count: taskListRows.length,
    getScrollElement: () => taskListRef.current,
    estimateSize: (index) => estimateRowSize(taskListRows[index]),
    getItemKey: (index) => taskListRows[index]?.key ?? index,
    // keep the dragged row mounted even if its slot is scrolled out of view, so dnd-kit's
    // active node stays in the document for the whole drag
    rangeExtractor: (range) => {
      const indexes = defaultRangeExtractor(range);
      if (activeRowIndex === undefined || indexes.includes(activeRowIndex)) return indexes;
      return [...indexes, activeRowIndex].sort((a, b) => a - b);
    },
    overscan: TASK_LIST_OVERSCAN,
    directDomUpdates: true,
    directDomUpdatesMode: 'position',
  });

  // a drag reads row positions from the virtualizer's sizes, the same ones it lays rows out
  // with, rather than from the DOM, where rows come and go as the list scrolls
  useLayoutEffect(() => {
    dragMeasurementsRef.current = {
      getRowSize: (row) => taskListVirtualizer.itemSizeCache.get(row.key) ?? estimateRowSize(row),
      getContentTop: () => taskVirtualContentRef.current?.getBoundingClientRect().top ?? null,
      scrollElement: taskListRef.current,
    };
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

  const {
    clearSelection,
    handleSelectionCheckboxClick,
    handleTaskClick,
    handleTaskContextMenu,
    isSelectionMode,
    selectedTaskIdSet,
  } = useTaskListSelection({ visibleTasks });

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
        <div className={`px-4 pt-1.5 ${showGroupHeaders ? 'pb-6.5' : 'pb-4'}`}>
          <DndContext
            sensors={sensors}
            autoScroll={false}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
            onDragCancel={handleDragCancel}
          >
            <div ref={setTaskVirtualContentRef} className="relative">
              {taskListVirtualizer.getVirtualItems().map((virtualRow) => {
                const row = taskListRows[virtualRow.index];
                if (!row) return null;

                // spacing lives on headers rather than on the last task of each group, so a
                // row's size doesn't depend on where it is, which a drag relies on
                return (
                  <div
                    key={row.key}
                    data-index={virtualRow.index}
                    ref={taskListVirtualizer.measureElement}
                    className="absolute left-0 w-full"
                  >
                    {row.type === 'group-header' ? (
                      <div
                        className={`${row.isFirst ? '' : 'pt-2.5'} ${row.isCollapsed ? 'pb-1.5' : ''}`}
                      >
                        <TaskGroupHeader
                          group={row.group}
                          isCollapsed={row.isCollapsed}
                          isDropTarget={row.group.key === dropGroupKey}
                          onToggleCollapsed={() => toggleGroupCollapsed(row.group.key)}
                        />
                      </div>
                    ) : (
                      <div className="pb-1.5">
                        <TaskItem
                          task={row.task}
                          depth={row.depth}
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

            <DragOverlay dropAnimation={null} modifiers={[lockTaskDragOverlayToColumn]}>
              {activeTask && dragTarget ? (
                <div
                  className="drag-overlay relative"
                  style={{
                    marginLeft: `${(dragTarget.depth - activeTask.depth) * TASK_DEPTH_INDENT}px`,
                    width: `calc(100% - ${(dragTarget.depth - activeTask.depth) * TASK_DEPTH_INDENT}px)`,
                  }}
                >
                  <TaskDragLabel
                    dropGroup={
                      dropGroupKey
                        ? { label: getGroupLabel(dropGroupKey), isAllowed: true }
                        : blockedGroupKey && canLeaveGroup(activeTask)
                          ? { label: getGroupLabel(blockedGroupKey), isAllowed: false }
                          : null
                    }
                    targetIndent={dragTarget.depth}
                    originalIndent={activeTask.depth}
                    targetParentName={targetParentName}
                  />
                  <TaskItem task={activeTask} depth={0} isDragEnabled={false} isOverlay />
                </div>
              ) : null}
            </DragOverlay>
          </DndContext>
        </div>
      </div>
    </div>
  );
};
