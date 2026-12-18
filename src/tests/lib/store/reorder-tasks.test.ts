import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SORT_CONFIG } from '$constants';
import {
  getRemoveFromParentMoves,
  moveTask,
  moveTaskInList,
  reorderTaskList,
  reorderTasks,
} from '$lib/store/reorder/tasks';
import type { FlattenedTask } from '$types/store/tasks';
import type { Task } from '$types/task/model';
import { flattenTasks } from '$utils/sortable';
import { makeTask } from '../../fixtures';

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  save: vi.fn(),
  addPendingDeletion: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('$lib/store', () => ({ dataStore: { load: mocks.load, save: mocks.save } }));
vi.mock('$lib/database', () => ({ db: { addPendingDeletion: mocks.addPendingDeletion } }));

const makeOrderedTask = (id: string, sortOrder: number, overrides: Partial<Task> = {}) =>
  makeTask({
    id,
    uid: `${id}-uid`,
    title: id,
    sortOrder,
    ...overrides,
  });

const flatten = (tasks: Task[]): FlattenedTask[] => {
  const topLevelTasks = tasks.filter((task) => !task.parentUid);
  return flattenTasks(
    [...topLevelTasks].sort((a, b) => a.sortOrder - b.sortOrder),
    (parentUid) => tasks.filter((task) => task.parentUid === parentUid),
    (items) => [...items].sort((a, b) => a.sortOrder - b.sortOrder),
  );
};

describe('reorderTaskList', () => {
  it('lets a task be reordered after nesting and moving it back to root', () => {
    const taskA = makeOrderedTask('a', 100);
    const taskB = makeOrderedTask('b', 200);
    const taskC = makeOrderedTask('c', 300);
    const tasks = [taskA, taskB, taskC];

    const nested = reorderTaskList(
      tasks,
      taskC.id,
      taskC.id,
      flatten(tasks),
      DEFAULT_SORT_CONFIG,
      1,
    );

    expect(nested?.find((task) => task.id === taskC.id)?.parentUid).toBe(taskB.uid);

    const unnested = reorderTaskList(
      nested ?? [],
      taskC.id,
      taskC.id,
      flatten(nested ?? []),
      DEFAULT_SORT_CONFIG,
      0,
    );

    expect(unnested?.find((task) => task.id === taskC.id)?.parentUid).toBeUndefined();

    const movedBelowC = reorderTaskList(
      unnested ?? [],
      taskB.id,
      taskC.id,
      flatten(unnested ?? []),
      DEFAULT_SORT_CONFIG,
      0,
    );

    expect(flatten(movedBelowC ?? []).map((task) => task.id)).toEqual(['a', 'c', 'b']);
  });

  it('lands after the last child when moved up to the end of a subtree', () => {
    // a > [a1, a2], b, c: dragging c up past b displaces b, at the children's indent
    const tasks = [
      makeOrderedTask('a', 100),
      makeOrderedTask('a1', 100, { parentUid: 'a-uid' }),
      makeOrderedTask('a2', 200, { parentUid: 'a-uid' }),
      makeOrderedTask('b', 200),
      makeOrderedTask('c', 300),
    ];

    const reordered = reorderTaskList(tasks, 'c', 'b', flatten(tasks), DEFAULT_SORT_CONFIG, 1);

    expect(flatten(reordered ?? []).map((task) => task.id)).toEqual(['a', 'a1', 'a2', 'c', 'b']);
  });

  it('only rewrites the moved task instead of re-uploading the whole list', () => {
    const tasks = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) =>
      makeOrderedTask(id, (i + 1) * 100, { synced: true }),
    );

    // move E to between B and C
    const reordered =
      reorderTaskList(tasks, 'e', 'c', flatten(tasks), DEFAULT_SORT_CONFIG, 0) ?? [];

    expect(flatten(reordered).map((task) => task.id)).toEqual(['a', 'b', 'e', 'c', 'd', 'f']);

    // only the moved task should be marked for re-upload
    expect(reordered.filter((task) => !task.synced).map((task) => task.id)).toEqual(['e']);

    const byId = (id: string) => reordered.find((task) => task.id === id)!;
    // untouched siblings keep their existing sort order (and stay synced)
    expect(byId('b').sortOrder).toBe(200);
    expect(byId('c').sortOrder).toBe(300);
    // moved task slots strictly between them
    expect(byId('e').sortOrder).toBeGreaterThan(byId('b').sortOrder);
    expect(byId('e').sortOrder).toBeLessThan(byId('c').sortOrder);
  });

  it('clears the old CalDAV address when nesting into another calendar', () => {
    const parent = makeOrderedTask('parent', 100, {
      calendarId: 'destination',
      accountId: 'destination-account',
    });
    const moved = makeOrderedTask('moved', 200, {
      calendarId: 'source',
      accountId: 'source-account',
      href: '/source/moved.ics',
      etag: 'source-etag',
      synced: true,
    });
    const tasks = [parent, moved];

    const reordered = reorderTaskList(
      tasks,
      moved.id,
      moved.id,
      flatten(tasks),
      DEFAULT_SORT_CONFIG,
      1,
    );

    expect(reordered?.find((task) => task.id === moved.id)).toMatchObject({
      calendarId: 'destination',
      accountId: 'destination-account',
      href: undefined,
      etag: undefined,
      synced: false,
    });
  });

  it('queues deletion of the old resource when dragging into another calendar', () => {
    const parent = makeOrderedTask('parent', 100, {
      calendarId: 'destination',
      accountId: 'destination-account',
    });
    const moved = makeOrderedTask('moved', 200, {
      calendarId: 'source',
      accountId: 'source-account',
      href: '/source/moved.ics',
      etag: 'source-etag',
      synced: true,
    });
    const tasks = [parent, moved];
    mocks.load.mockReturnValue({
      tasks,
      pendingDeletions: [],
      ui: { sortConfig: DEFAULT_SORT_CONFIG },
    });

    reorderTasks(moved.id, moved.id, flatten(tasks), 1);

    expect(mocks.addPendingDeletion).toHaveBeenCalledWith(
      expect.objectContaining({
        uid: moved.uid,
        href: '/source/moved.ics',
        accountId: 'source-account',
        calendarId: 'source',
        etag: 'source-etag',
      }),
    );
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({
        pendingDeletions: [expect.objectContaining({ uid: moved.uid })],
      }),
    );
  });
});

describe('moveTaskInList', () => {
  const order = (tasks: Task[] | null) => flatten(tasks ?? []).map((task) => task.id);

  it('moves a task right after its new previous sibling, rewriting only that task', () => {
    const tasks = ['a', 'b', 'c', 'd'].map((id, i) =>
      makeOrderedTask(id, (i + 1) * 100, { synced: true }),
    );

    const moved = moveTaskInList(
      tasks,
      'd',
      { parentUid: undefined, previousSiblingId: 'a', nextSiblingId: 'b' },
      DEFAULT_SORT_CONFIG,
    );

    expect(order(moved)).toEqual(['a', 'd', 'b', 'c']);
    expect(moved?.filter((task) => !task.synced).map((task) => task.id)).toEqual(['d']);
  });

  it('moves a task before its next sibling when it lands first', () => {
    const tasks = ['a', 'b', 'c'].map((id, i) => makeOrderedTask(id, (i + 1) * 100));

    const moved = moveTaskInList(
      tasks,
      'c',
      { parentUid: undefined, nextSiblingId: 'a' },
      DEFAULT_SORT_CONFIG,
    );

    expect(order(moved)).toEqual(['c', 'a', 'b']);
  });

  it('lands at the end of a subtree when moved up after its last child', () => {
    // a > [a1, a2], b, c: moving c up into a, after a2
    const tasks = [
      makeOrderedTask('a', 100),
      makeOrderedTask('a1', 100, { parentUid: 'a-uid' }),
      makeOrderedTask('a2', 200, { parentUid: 'a-uid' }),
      makeOrderedTask('b', 200),
      makeOrderedTask('c', 300),
    ];

    const moved = moveTaskInList(
      tasks,
      'c',
      { parentUid: 'a-uid', previousSiblingId: 'a2' },
      DEFAULT_SORT_CONFIG,
    );

    expect(order(moved)).toEqual(['a', 'a1', 'a2', 'c', 'b']);
    expect(moved?.find((task) => task.id === 'c')?.parentUid).toBe('a-uid');
  });

  it('nests a task as the first child of a task without visible children', () => {
    const tasks = [makeOrderedTask('a', 100), makeOrderedTask('b', 200)];

    const moved = moveTaskInList(tasks, 'b', { parentUid: 'a-uid' }, DEFAULT_SORT_CONFIG);

    expect(moved?.find((task) => task.id === 'b')?.parentUid).toBe('a-uid');
  });

  it('returns null when the task is already in place', () => {
    const tasks = ['a', 'b', 'c'].map((id, i) => makeOrderedTask(id, (i + 1) * 100));

    expect(
      moveTaskInList(
        tasks,
        'b',
        { parentUid: undefined, previousSiblingId: 'a', nextSiblingId: 'c' },
        DEFAULT_SORT_CONFIG,
      ),
    ).toBeNull();
  });

  it('refuses to nest a task inside itself or its own descendants', () => {
    const tasks = [makeOrderedTask('a', 100), makeOrderedTask('a1', 100, { parentUid: 'a-uid' })];

    expect(moveTaskInList(tasks, 'a', { parentUid: 'a-uid' }, DEFAULT_SORT_CONFIG)).toBeNull();
    expect(moveTaskInList(tasks, 'a', { parentUid: 'a1-uid' }, DEFAULT_SORT_CONFIG)).toBeNull();
  });

  it('moves a task into the calendar of the parent it is nested under', () => {
    const parent = makeOrderedTask('parent', 100, {
      calendarId: 'destination',
      accountId: 'destination-account',
    });
    const child = makeOrderedTask('child', 300, {
      calendarId: 'source',
      href: '/source/child.ics',
    });
    const tasks = [parent, child];
    mocks.load.mockReturnValue({
      tasks,
      pendingDeletions: [],
      ui: { sortConfig: DEFAULT_SORT_CONFIG },
    });

    moveTask(child.id, { parentUid: parent.uid });

    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({
        tasks: expect.arrayContaining([
          expect.objectContaining({ id: 'child', calendarId: 'destination', href: undefined }),
        ]),
        pendingDeletions: [expect.objectContaining({ uid: child.uid, href: '/source/child.ics' })],
      }),
    );
  });
});

describe('getRemoveFromParentMoves', () => {
  // a > [a1 > [a1x], a2], b
  const tasks = [
    makeOrderedTask('a', 100),
    makeOrderedTask('a1', 100, { parentUid: 'a-uid' }),
    makeOrderedTask('a1x', 100, { parentUid: 'a1-uid' }),
    makeOrderedTask('a2', 200, { parentUid: 'a-uid' }),
    makeOrderedTask('b', 200),
  ];
  const byId = (id: string) => tasks.find((task) => task.id === id)!;
  const removeFromParents = (ids: string[]) =>
    getRemoveFromParentMoves(tasks, ids.map(byId)).reduce(
      (current, { activeId, placement }) =>
        moveTaskInList(current, activeId, placement, DEFAULT_SORT_CONFIG) ?? current,
      tasks,
    );
  const outline = (result: Task[]) =>
    flatten(result).map((task) => `${'  '.repeat(task.depth)}${task.id}`);

  it('moves a subtask up a level, right after the parent it left', () => {
    expect(getRemoveFromParentMoves(tasks, [byId('a1')])).toEqual([
      { activeId: 'a1', placement: { parentUid: undefined, previousSiblingId: 'a' } },
    ]);
    expect(outline(removeFromParents(['a2']))).toEqual(['a', '  a1', '    a1x', 'a2', 'b']);
    expect(outline(removeFromParents(['a1x']))).toEqual(['a', '  a1', '  a1x', '  a2', 'b']);
  });

  it('keeps siblings in order when several leave the same parent', () => {
    expect(outline(removeFromParents(['a1', 'a2']))).toEqual(['a', 'a1', '  a1x', 'a2', 'b']);
    expect(outline(removeFromParents(['a2', 'a1']))).toEqual(['a', 'a1', '  a1x', 'a2', 'b']);
  });

  it('lets a selected parent and child each leave their own parent', () => {
    expect(outline(removeFromParents(['a1', 'a1x']))).toEqual(['a', '  a1x', '  a2', 'a1', 'b']);
  });

  it('skips top-level tasks and frees tasks whose parent is missing', () => {
    const orphan = makeOrderedTask('orphan', 300, { parentUid: 'missing-uid' });
    expect(getRemoveFromParentMoves([...tasks, orphan], [byId('b'), orphan])).toEqual([
      { activeId: 'orphan', placement: { parentUid: undefined } },
    ]);
  });
});
