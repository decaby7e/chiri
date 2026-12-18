import { type ReactNode, useCallback, useMemo, useRef, useState } from 'react';
import { type CollapsibleGroup, TaskGroupCollapseContext } from '$context/taskGroupCollapseContext';

// group collapse state lives above the task list so the header can collapse/expand all groups
export const TaskGroupCollapseProvider = ({ children }: { children: ReactNode }) => {
  const [collapsedGroupKeys, setCollapsedGroupKeys] = useState<ReadonlySet<string>>(new Set());
  const initializedDefaultGroupKeys = useRef(new Set<string>());

  const toggleGroupCollapsed = useCallback((key: string) => {
    setCollapsedGroupKeys((keys) => {
      const next = new Set(keys);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const setGroupsCollapsed = useCallback((keys: readonly string[], collapsed: boolean) => {
    setCollapsedGroupKeys((current) => {
      const next = new Set(current);
      for (const key of keys) {
        if (collapsed) next.add(key);
        else next.delete(key);
      }
      return next;
    });
  }, []);

  const applyDefaultCollapsedGroups = useCallback((groups: readonly CollapsibleGroup[]) => {
    const defaults = groups
      .filter(
        (group) => group.defaultCollapsed && !initializedDefaultGroupKeys.current.has(group.key),
      )
      .map((group) => group.key);
    if (defaults.length === 0) return;

    for (const key of defaults) initializedDefaultGroupKeys.current.add(key);
    setCollapsedGroupKeys((keys) => new Set([...keys, ...defaults]));
  }, []);

  const value = useMemo(
    () => ({
      collapsedGroupKeys,
      toggleGroupCollapsed,
      setGroupsCollapsed,
      applyDefaultCollapsedGroups,
    }),
    [applyDefaultCollapsedGroups, collapsedGroupKeys, setGroupsCollapsed, toggleGroupCollapsed],
  );

  return (
    <TaskGroupCollapseContext.Provider value={value}>{children}</TaskGroupCollapseContext.Provider>
  );
};
