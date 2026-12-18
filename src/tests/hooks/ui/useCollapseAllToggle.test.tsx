import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskGroupMode } from '$types/sort';
import type { Task } from '$types/task/model';
import { makeTask } from '../../fixtures';

const { mockUpdateTask, uiState } = vi.hoisted(() => ({
  mockUpdateTask: vi.fn().mockResolvedValue(undefined),
  uiState: { groupMode: 'none' as TaskGroupMode },
}));

vi.mock('$lib/database', () => ({
  db: { updateTask: mockUpdateTask, subscribe: vi.fn(() => vi.fn()) },
}));

vi.mock('$context/settingsContext', () => ({
  settingsStore: { getState: vi.fn(() => ({})) },
}));

vi.mock('$lib/toast-manager', () => ({
  toastManager: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('$lib/ical/vtodo', () => ({
  toAppleEpoch: vi.fn((ms: number) => ms),
}));

vi.mock('$lib/task/recurrence', () => ({
  getNextOccurrence: vi.fn(),
  parseRRule: vi.fn(() => ({})),
}));

vi.mock('$hooks/queries/useUIState', () => ({
  useUIState: () => ({
    data: {
      activeView: 'tasks',
      showCompletedTasks: true,
      taskGroupConfig: { mode: uiState.groupMode, direction: 'asc' },
      activeCalendarId: null,
    },
  }),
}));

import { useTaskGroupCollapse } from '$context/taskGroupCollapseContext';
import { getVisibleTaskGroups } from '$hooks/queries/useVisibleTasks';
import { useCollapseAllToggle } from '$hooks/ui/useCollapseAllToggle';
import { dataStore, defaultDataStore, defaultUIState } from '$lib/store';
import { getFilteredTasks } from '$lib/store/tasks';
import { TaskGroupCollapseProvider } from '$providers/TaskGroupCollapseProvider';

const Probe = () => {
  const groups = getVisibleTaskGroups({
    activeView: 'tasks',
    filteredTasks: getFilteredTasks(),
    showCompletedTasks: true,
    moveCompletedTasksToBottom: false,
    sortConfig: defaultUIState.sortConfig,
    taskGroupConfig: { mode: uiState.groupMode, direction: 'asc' },
  });
  const { collapsedGroupKeys } = useTaskGroupCollapse();
  const { canToggle, willCollapse, toggleCollapseAll } = useCollapseAllToggle(groups);

  return createElement('button', {
    type: 'button',
    onClick: toggleCollapseAll,
    'data-can-toggle': String(canToggle),
    'data-will-collapse': String(willCollapse),
    'data-collapsed-groups': [...collapsedGroupKeys].sort().join(','),
  });
};

const collapsedTaskIds = () =>
  dataStore
    .load()
    .tasks.filter((task) => task.isCollapsed)
    .map((task) => task.id)
    .sort();

describe('useCollapseAllToggle', () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = () =>
    act(() => {
      root.render(createElement(TaskGroupCollapseProvider, null, createElement(Probe)));
    });
  const button = () => container.querySelector('button') as HTMLButtonElement;
  const click = () => {
    act(() => button().click());
    render();
  };

  const seed = (tasks: Task[]) =>
    dataStore.save({ ...defaultDataStore, tasks, ui: { ...defaultUIState, activeView: 'tasks' } });

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    uiState.groupMode = 'none';
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('collapses every parent, including ones nested under a collapsed parent, then expands them', () => {
    seed([
      makeTask({ id: 'parent', uid: 'parent' }),
      makeTask({ id: 'child', uid: 'child', parentUid: 'parent', isCollapsed: true }),
      makeTask({ id: 'grandchild', uid: 'grandchild', parentUid: 'child' }),
      makeTask({ id: 'nested-parent', uid: 'nested-parent', parentUid: 'grandchild' }),
      makeTask({ id: 'leaf', uid: 'leaf', parentUid: 'nested-parent' }),
      makeTask({ id: 'lone', uid: 'lone' }),
    ]);
    render();

    expect(button().dataset.canToggle).toBe('true');
    expect(button().dataset.willCollapse).toBe('true');

    click();
    expect(collapsedTaskIds()).toEqual(['child', 'grandchild', 'nested-parent', 'parent']);
    expect(button().dataset.willCollapse).toBe('false');

    click();
    expect(collapsedTaskIds()).toEqual([]);
    expect(button().dataset.willCollapse).toBe('true');
  });

  it('is disabled when nothing in the view is collapsible', () => {
    seed([makeTask({ id: 'a', uid: 'a' }), makeTask({ id: 'b', uid: 'b' })]);
    render();

    expect(button().dataset.canToggle).toBe('false');
    click();
    expect(mockUpdateTask).not.toHaveBeenCalled();
  });

  it('collapses and expands group sections along with tasks', () => {
    uiState.groupMode = 'priority';
    seed([
      makeTask({ id: 'high', uid: 'high', priority: 'high' }),
      makeTask({ id: 'high-child', uid: 'high-child', parentUid: 'high', priority: 'high' }),
      makeTask({ id: 'low', uid: 'low', priority: 'low' }),
    ]);
    render();

    click();
    expect(button().dataset.collapsedGroups).toBe('priority:high,priority:low');
    expect(collapsedTaskIds()).toEqual(['high']);
    expect(button().dataset.willCollapse).toBe('false');

    click();
    expect(button().dataset.collapsedGroups).toBe('');
    expect(collapsedTaskIds()).toEqual([]);
  });

  it('offers expand all when every group is collapsed even if tasks inside are expanded', () => {
    uiState.groupMode = 'priority';
    seed([
      makeTask({ id: 'high', uid: 'high', priority: 'high' }),
      makeTask({ id: 'high-child', uid: 'high-child', parentUid: 'high', priority: 'high' }),
    ]);
    render();
    click();
    // re-expand the task behind the collapsed group
    act(() => {
      dataStore.save({
        ...dataStore.load(),
        tasks: dataStore.load().tasks.map((task) => ({ ...task, isCollapsed: false })),
      });
    });
    render();

    expect(button().dataset.willCollapse).toBe('false');
  });
});
