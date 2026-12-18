import { describe, expect, it } from 'vitest';
import { buildTaskListRows, getTaskDragLayoutRows, type TaskListRow } from '$lib/task/listRows';
import type { FlattenedTask } from '$types/store/tasks';
import { makeTask } from '../../fixtures';

const task = (id: string, depth = 0, ancestorIds: string[] = []): FlattenedTask => ({
  ...makeTask({ id, uid: `${id}-uid`, title: id }),
  depth,
  ancestorIds,
});

const a = task('a');
const a1 = task('a1', 1, ['a']);
const b = task('b');
const c = task('c');
const d = task('d');
const groups = [
  { key: 'today', tasks: [a, a1, b] },
  { key: 'tomorrow', tasks: [c] },
  { key: 'later', tasks: [d] },
];

const describeRows = (rows: TaskListRow[]) =>
  rows.map((row) =>
    row.type === 'group-header'
      ? `# ${row.group.key}${row.isCollapsed ? ' (collapsed)' : ''}${row.isFirst ? ' first' : ''}`
      : `${row.isDragSlot ? '[slot] ' : ''}${row.task.id}@${row.depth}:${row.groupIndex}`,
  );

describe('buildTaskListRows', () => {
  it('lists each group header followed by its tasks, skipping collapsed groups', () => {
    const rows = buildTaskListRows({
      groups,
      collapsedGroupKeys: new Set(['tomorrow']),
      showGroupHeaders: true,
    });
    expect(describeRows(rows)).toEqual([
      '# today first',
      'a@0:0',
      'a1@1:1',
      'b@0:2',
      '# tomorrow (collapsed)',
      '# later',
      'd@0:0',
    ]);
  });

  it('moves the dragged task to its target and leaves its descendants out', () => {
    const rows = buildTaskListRows({
      groups,
      collapsedGroupKeys: new Set(),
      showGroupHeaders: true,
      drag: {
        task: a,
        originGroupKey: 'today',
        target: { groupKey: 'later', index: 1, depth: 1 },
        isDragging: true,
      },
    });
    expect(describeRows(rows)).toEqual([
      '# today first',
      'b@0:0',
      '# tomorrow',
      'c@0:0',
      '# later',
      'd@0:0',
      '[slot] a@1:1',
    ]);
  });

  it("keeps the dragged task's group while it's emptied, and shows drops on collapsed groups", () => {
    const rows = buildTaskListRows({
      groups,
      collapsedGroupKeys: new Set(['later']),
      showGroupHeaders: true,
      drag: {
        task: c,
        originGroupKey: 'tomorrow',
        target: { groupKey: 'later', index: null, depth: 0 },
        isDragging: true,
      },
    });
    expect(describeRows(rows)).toEqual([
      '# today first',
      'a@0:0',
      'a1@1:1',
      'b@0:2',
      '# tomorrow',
      '# later (collapsed)',
      '[slot] c@0:0',
    ]);
  });

  it('lays the list out without the dragged task when there is no target', () => {
    const rows = buildTaskListRows({
      groups,
      collapsedGroupKeys: new Set(),
      showGroupHeaders: false,
      drag: { task: b, originGroupKey: 'today', isDragging: true },
    });
    expect(describeRows(rows)).toEqual(['a@0:0', 'a1@1:1', 'c@0:0', 'd@0:0']);
  });

  it('shows a dropped task as a regular row while its move is applied', () => {
    const rows = buildTaskListRows({
      groups,
      collapsedGroupKeys: new Set(),
      showGroupHeaders: false,
      drag: {
        task: d,
        originGroupKey: 'later',
        target: { groupKey: 'today', index: 0, depth: 0 },
        isDragging: false,
      },
    });
    expect(describeRows(rows).slice(0, 2)).toEqual(['d@0:0', 'a@0:0']);
  });
});

describe('getTaskDragLayoutRows', () => {
  it('stacks rows by their sizes like the virtualizer does', () => {
    const rows = buildTaskListRows({
      groups: groups.slice(0, 2),
      collapsedGroupKeys: new Set(['tomorrow']),
      showGroupHeaders: true,
    });
    const layout = getTaskDragLayoutRows(rows, (row) => (row.type === 'group-header' ? 30 : 50));
    expect(layout).toEqual([
      { type: 'group-header', groupKey: 'today', isCollapsed: false, start: 0, end: 30 },
      { type: 'task', groupKey: 'today', index: 0, start: 30, end: 80 },
      { type: 'task', groupKey: 'today', index: 1, start: 80, end: 130 },
      { type: 'task', groupKey: 'today', index: 2, start: 130, end: 180 },
      { type: 'group-header', groupKey: 'tomorrow', isCollapsed: true, start: 180, end: 210 },
    ]);
  });
});
