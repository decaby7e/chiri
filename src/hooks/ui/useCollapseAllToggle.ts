import { useCallback, useMemo } from 'react';
import { DEFAULT_TASK_GROUP_CONFIG } from '$constants';
import { useTaskGroupCollapse } from '$context/taskGroupCollapseContext';
import { useUIState } from '$hooks/queries/useUIState';
import {
  createVisibleChildTaskGetter,
  type VisibleTaskGroup,
} from '$hooks/queries/useVisibleTasks';
import { setTasksCollapsed } from '$lib/store/tasks';
import { getEffectiveTaskGroupConfig } from '$lib/task/grouping';
import type { Task } from '$types/task/model';

interface CollapsibleTask {
  id: string;
  groupKey: string;
  isCollapsed: boolean;
}

/**
 * every task in the view that has subtasks, including ones nested under collapsed parents
 */
const getCollapsibleTasks = (
  groups: readonly VisibleTaskGroup[],
  getChildTasks: (parentUid: string) => Task[],
) => {
  const result: CollapsibleTask[] = [];
  const visited = new Set<string>();

  for (const group of groups) {
    const stack: Task[] = group.tasks.filter((task) => task.depth === 0);
    while (stack.length > 0) {
      const task = stack.pop();
      if (!task || visited.has(task.id)) continue;
      visited.add(task.id);

      const children = getChildTasks(task.uid);
      if (children.length === 0) continue;
      result.push({ id: task.id, groupKey: group.key, isCollapsed: !!task.isCollapsed });
      stack.push(...children);
    }
  }

  return result;
};

/**
 * collapse/expand everything in the current task list: group sections and tasks with subtasks.
 * if anything the user can see is expanded the toggle collapses all, otherwise it expands all.
 */
export const useCollapseAllToggle = (visibleTaskGroups: readonly VisibleTaskGroup[]) => {
  const { data: uiState } = useUIState();
  const { collapsedGroupKeys, setGroupsCollapsed } = useTaskGroupCollapse();

  const activeView = uiState?.activeView ?? 'tasks';
  const showCompletedTasks = uiState?.showCompletedTasks ?? true;
  const taskGroupConfig = uiState?.taskGroupConfig ?? DEFAULT_TASK_GROUP_CONFIG;
  const activeCalendarId = uiState?.activeCalendarId ?? null;
  const showGroupHeaders =
    getEffectiveTaskGroupConfig(taskGroupConfig, activeCalendarId).mode !== 'none';

  // without group headers there is no way to re-expand a group, so groups only count when shown
  const groupKeys = useMemo(
    () =>
      showGroupHeaders
        ? visibleTaskGroups.filter((group) => group.tasks.length > 0).map((group) => group.key)
        : [],
    [showGroupHeaders, visibleTaskGroups],
  );

  const collapsibleTasks = useMemo(
    () =>
      getCollapsibleTasks(
        visibleTaskGroups,
        createVisibleChildTaskGetter(activeView, showCompletedTasks),
      ),
    [activeView, showCompletedTasks, visibleTaskGroups],
  );

  const canToggle = groupKeys.length > 0 || collapsibleTasks.length > 0;
  // tasks hidden inside a collapsed group don't count, so the action matches what's on screen
  const hasExpanded =
    groupKeys.some((key) => !collapsedGroupKeys.has(key)) ||
    collapsibleTasks.some(
      (task) => !task.isCollapsed && (!showGroupHeaders || !collapsedGroupKeys.has(task.groupKey)),
    );
  // with nothing collapsible the (disabled) button still presents as "Collapse all"
  const willCollapse = hasExpanded || !canToggle;

  const toggleCollapseAll = useCallback(() => {
    if (!canToggle) return;
    setGroupsCollapsed(groupKeys, willCollapse);
    setTasksCollapsed(
      collapsibleTasks.map((task) => task.id),
      willCollapse,
    );
  }, [canToggle, collapsibleTasks, groupKeys, setGroupsCollapsed, willCollapse]);

  return { canToggle, willCollapse, toggleCollapseAll };
};
