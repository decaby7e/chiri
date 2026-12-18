import { describe, expect, it } from 'vitest';
import {
  getTaskDragGroupAt,
  getTaskDropDepthRange,
  getTaskDropParent,
  getTaskDropSlots,
  getTaskPlacement,
  projectTaskDrop,
  type TaskDragLayoutRow,
} from '$lib/dnd/taskListDrag';
import type { FlattenedTask } from '$types/store/tasks';
import { makeTask } from '../../fixtures';

const task = (id: string, depth = 0, ancestorIds: string[] = []): FlattenedTask => ({
  ...makeTask({ id, uid: `${id}-uid`, title: id }),
  depth,
  ancestorIds,
});

const header = (groupKey: string, start: number, isCollapsed = false): TaskDragLayoutRow => ({
  type: 'group-header',
  groupKey,
  isCollapsed,
  start,
  end: start + 30,
});
const row = (groupKey: string, index: number, start: number, size = 50): TaskDragLayoutRow => ({
  type: 'task',
  groupKey,
  index,
  start,
  end: start + size,
});

// today: [a, b], (tomorrow collapsed), later: [c]
const rows = [
  header('today', 0),
  row('today', 0, 30),
  row('today', 1, 80),
  header('tomorrow', 130, true),
  header('later', 160),
  row('later', 0, 190),
];
const groupTasks = new Map([
  ['today', [task('a'), task('b')]],
  ['tomorrow', []],
  ['later', [task('c')]],
]);

const project = (dragTop: number, options: Partial<Parameters<typeof projectTaskDrop>[0]> = {}) =>
  projectTaskDrop({
    rows,
    groupTasks,
    originGroupKey: 'today',
    dragTop,
    preferredDepth: 0,
    canDropInGroup: () => true,
    ...options,
  });

describe('getTaskDropSlots', () => {
  it('offers a slot before every task, after each group, and on collapsed groups', () => {
    expect(getTaskDropSlots(rows)).toEqual([
      { groupKey: 'today', index: 0, top: 30 },
      { groupKey: 'today', index: 1, top: 80 },
      { groupKey: 'today', index: 2, top: 130 },
      { groupKey: 'tomorrow', index: null, top: 160 },
      { groupKey: 'later', index: 0, top: 190 },
      { groupKey: 'later', index: 1, top: 240 },
    ]);
  });

  it('keeps a slot in a group whose only task is the one being dragged', () => {
    expect(
      getTaskDropSlots([header('today', 0), header('later', 30), row('later', 0, 60)]),
    ).toEqual([
      { groupKey: 'today', index: 0, top: 30 },
      { groupKey: 'later', index: 0, top: 60 },
      { groupKey: 'later', index: 1, top: 110 },
    ]);
  });

  it('works without group headers', () => {
    expect(getTaskDropSlots([row('all', 0, 0), row('all', 1, 50)])).toEqual([
      { groupKey: 'all', index: 0, top: 0 },
      { groupKey: 'all', index: 1, top: 50 },
      { groupKey: 'all', index: 2, top: 100 },
    ]);
  });
});

describe('projectTaskDrop', () => {
  it('puts the slot where the dragged task is, switching at the middle of each row', () => {
    expect(project(30)).toMatchObject({ groupKey: 'today', index: 0 });
    expect(project(54)).toMatchObject({ groupKey: 'today', index: 0 });
    expect(project(56)).toMatchObject({ groupKey: 'today', index: 1 });
    expect(project(110)).toMatchObject({ groupKey: 'today', index: 2 });
    expect(project(-500)).toMatchObject({ groupKey: 'today', index: 0 });
  });

  it('moves into other groups, including collapsed ones, when they accept the task', () => {
    expect(project(158)).toEqual({ groupKey: 'tomorrow', index: null, depth: 0 });
    expect(project(1000)).toMatchObject({ groupKey: 'later', index: 1 });
  });

  it("keeps the task in its own group when the others don't accept it", () => {
    const canDropInGroup = () => false;
    expect(project(158, { canDropInGroup })).toMatchObject({ groupKey: 'today', index: 2 });
    expect(project(1000, { canDropInGroup })).toMatchObject({ groupKey: 'today', index: 2 });
  });

  it('keeps the slot under a dragged task that sits exactly where the slot is drawn', () => {
    // the layout leaves the dragged task out, so showing its slot can't move the slot again
    for (const slot of getTaskDropSlots(rows)) {
      expect(project(slot.top)).toMatchObject({ groupKey: slot.groupKey, index: slot.index });
    }
  });

  it('nests when asked to and clamps to depths the neighbours allow', () => {
    expect(project(80, { preferredDepth: 1 })).toEqual({ groupKey: 'today', index: 1, depth: 1 });
    expect(project(80, { preferredDepth: 5 })).toEqual({ groupKey: 'today', index: 1, depth: 1 });
    expect(project(30, { preferredDepth: 1 })).toEqual({ groupKey: 'today', index: 0, depth: 0 });
  });
});

describe('getTaskDropDepthRange', () => {
  // p > [p1 > p1a], q
  const tree = [task('p'), task('p1', 1, ['p']), task('p1a', 2, ['p', 'p1']), task('q')];

  it('allows nesting one level below the task above', () => {
    expect(getTaskDropDepthRange(tree, 3)).toEqual({ min: 0, max: 3 });
    expect(getTaskDropDepthRange(tree, 4)).toEqual({ min: 0, max: 1 });
  });

  it("doesn't let a task go shallower than the one below, which would become its child", () => {
    expect(getTaskDropDepthRange(tree, 1)).toEqual({ min: 1, max: 1 });
    expect(getTaskDropDepthRange(tree, 2)).toEqual({ min: 2, max: 2 });
  });

  it('only allows the root level at the top of a group', () => {
    expect(getTaskDropDepthRange(tree, 0)).toEqual({ min: 0, max: 0 });
  });
});

describe('getTaskPlacement', () => {
  // p > [p1, p2 > p2a], q
  const tree = [
    task('p'),
    task('p1', 1, ['p']),
    task('p2', 1, ['p']),
    task('p2a', 2, ['p', 'p2']),
    task('q'),
  ];

  it('places a root task between its root neighbours', () => {
    expect(getTaskPlacement(tree, 4, 0)).toEqual({
      parentUid: undefined,
      previousSiblingId: 'p',
      nextSiblingId: 'q',
    });
    expect(getTaskPlacement(tree, 0, 0)).toEqual({
      parentUid: undefined,
      previousSiblingId: undefined,
      nextSiblingId: 'p',
    });
    expect(getTaskPlacement(tree, 5, 0)).toEqual({
      parentUid: undefined,
      previousSiblingId: 'q',
      nextSiblingId: undefined,
    });
  });

  it('places a task at the end of a subtree after the last sibling, not before it', () => {
    expect(getTaskPlacement(tree, 4, 1)).toEqual({
      parentUid: 'p-uid',
      previousSiblingId: 'p2',
      nextSiblingId: undefined,
    });
  });

  it('places a task as the first child of the task above', () => {
    expect(getTaskPlacement(tree, 1, 1)).toEqual({
      parentUid: 'p-uid',
      previousSiblingId: undefined,
      nextSiblingId: 'p1',
    });
    expect(getTaskPlacement(tree, 5, 1)).toEqual({
      parentUid: 'q-uid',
      previousSiblingId: undefined,
      nextSiblingId: undefined,
    });
  });

  it('names the parent the task would be nested under', () => {
    expect(getTaskDropParent(tree, 4, 2)?.id).toBe('p2');
    expect(getTaskDropParent(tree, 4, 1)?.id).toBe('p');
    expect(getTaskDropParent(tree, 4, 0)).toBeUndefined();
  });
});

describe('getTaskDragGroupAt', () => {
  it('finds the group whose rows contain an offset', () => {
    expect(getTaskDragGroupAt(rows, -10)).toBeNull();
    expect(getTaskDragGroupAt(rows, 100)).toBe('today');
    expect(getTaskDragGroupAt(rows, 140)).toBe('tomorrow');
    expect(getTaskDragGroupAt(rows, 900)).toBe('later');
  });
});
