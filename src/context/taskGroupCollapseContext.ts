import { createContext, useContext } from 'react';
import type { TaskGroup } from '$lib/task/grouping';

export type CollapsibleGroup = Pick<TaskGroup, 'key' | 'defaultCollapsed'>;

interface TaskGroupCollapseContextValue {
  collapsedGroupKeys: ReadonlySet<string>;
  toggleGroupCollapsed: (key: string) => void;
  setGroupsCollapsed: (keys: readonly string[], collapsed: boolean) => void;
  // collapses default-collapsed groups (e.g. "Completed") the first time they appear
  applyDefaultCollapsedGroups: (groups: readonly CollapsibleGroup[]) => void;
}

const emptySet: ReadonlySet<string> = new Set();

export const TaskGroupCollapseContext = createContext<TaskGroupCollapseContextValue | null>(null);

export const useTaskGroupCollapse = () => {
  const context = useContext(TaskGroupCollapseContext);

  return (
    context ?? {
      collapsedGroupKeys: emptySet,
      toggleGroupCollapsed: () => {},
      setGroupsCollapsed: () => {},
      applyDefaultCollapsedGroups: () => {},
    }
  );
};
