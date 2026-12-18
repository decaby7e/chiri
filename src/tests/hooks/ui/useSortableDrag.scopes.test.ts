// @vitest-environment jsdom
import type { DragEndEvent, DragMoveEvent, DragStartEvent } from '@dnd-kit/core';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSortableDrag } from '$hooks/ui/useSortableDrag';
import type { FlattenedTask } from '$types/store/tasks';
import { makeTask } from '../../fixtures';

const { mutate } = vi.hoisted(() => ({ mutate: vi.fn() }));
vi.mock('$hooks/queries/useTasks', () => ({ useReorderTasks: () => ({ mutate }) }));

const item = (id: string, scope: string, depth = 0, ancestorIds: string[] = []) => ({
  ...makeTask({ id, uid: id, dueDate: scope === 'none' ? undefined : new Date(2026, 0, 1) }),
  depth,
  ancestorIds,
  scope,
});

// a: [a1 > a1-child], b: [b1, b2], overdue: [o1]
const items = [
  item('a1', 'a'),
  item('a1-child', 'a', 1, ['a1']),
  item('a2', 'a'),
  item('b1', 'b'),
  item('b2', 'b'),
  item('o1', 'overdue'),
];
const scopeById = new Map(items.map((t) => [t.id, t.scope]));
const flattenedItems: FlattenedTask[] = items;

type Drag = ReturnType<typeof useSortableDrag>;
let drag: Drag;
let onDropInScope: ReturnType<typeof vi.fn<(item: FlattenedTask, scope: string) => unknown>>;

const Probe = () => {
  drag = useSortableDrag({
    flattenedItems,
    getDragScope: (t) => scopeById.get(t.id) ?? t.id,
    canDropInScope: (_t, scope) => scope !== 'overdue',
    onDropInScope: (t, scope) => onDropInScope(t, scope) as Promise<boolean>,
  });
  return null;
};

const over = (id: string, data: Record<string, unknown> = {}) => ({ id, data: { current: data } });
const start = (id: string) =>
  act(() => drag.handleDragStart({ active: { id } } as unknown as DragStartEvent));
const move = (activeId: string, overTarget: ReturnType<typeof over>) =>
  act(() =>
    drag.handleDragMove({
      active: { id: activeId },
      over: overTarget,
      delta: { x: 0, y: 0 },
    } as unknown as DragMoveEvent),
  );
const end = async (activeId: string, overTarget: ReturnType<typeof over>) => {
  await act(async () => {
    drag.handleDragEnd({ active: { id: activeId }, over: overTarget } as unknown as DragEndEvent);
  });
};

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  mutate.mockClear();
  onDropInScope = vi.fn(async () => true);
  container = document.createElement('div');
  root = createRoot(container);
  act(() => root.render(createElement(Probe)));
});
afterEach(() => act(() => root.unmount()));

describe('useSortableDrag drops into other scopes', () => {
  it('applies the scope change, then reorders at the root next to the item dropped on', async () => {
    start('a1-child');
    move('a1-child', over('b2'));
    expect(drag.dropScopeTarget).toEqual({ scope: 'b', isAllowed: true });
    expect(drag.targetIndent).toBe(0);

    await end('a1-child', over('b2'));

    expect(onDropInScope).toHaveBeenCalledWith(expect.objectContaining({ id: 'a1-child' }), 'b');
    expect(mutate).toHaveBeenCalledWith({
      activeId: 'a1-child',
      overId: 'b2',
      flattenedItems: items,
      targetIndent: 0,
    });
    expect(drag.dropScopeTarget).toBeNull();
  });

  it('only applies the scope change when dropped on a scope droppable such as a group header', async () => {
    start('a2');
    move('a2', over('group-header:b', { dropScope: 'b' }));
    expect(drag.dropScopeTarget).toEqual({ scope: 'b', isAllowed: true });

    await end('a2', over('group-header:b', { dropScope: 'b' }));

    expect(onDropInScope).toHaveBeenCalledWith(expect.objectContaining({ id: 'a2' }), 'b');
    expect(mutate).not.toHaveBeenCalled();
  });

  it('ignores drops into a scope that rejects the item', async () => {
    start('b1');
    move('b1', over('o1'));
    expect(drag.dropScopeTarget).toEqual({ scope: 'overdue', isAllowed: false });

    await end('b1', over('o1'));

    expect(onDropInScope).not.toHaveBeenCalled();
    expect(mutate).not.toHaveBeenCalled();
  });

  it('skips the reorder when the scope change fails', async () => {
    onDropInScope = vi.fn(async () => false);
    start('a2');

    await end('a2', over('b1'));

    expect(onDropInScope).toHaveBeenCalled();
    expect(mutate).not.toHaveBeenCalled();
  });

  it('keeps reordering within a scope on the scoped items', async () => {
    start('b2');
    move('b2', over('b1'));
    expect(drag.dropScopeTarget).toBeNull();

    await end('b2', over('b1'));

    expect(onDropInScope).not.toHaveBeenCalled();
    expect(mutate).toHaveBeenCalledWith({
      activeId: 'b2',
      overId: 'b1',
      flattenedItems: items.filter((t) => t.scope === 'b'),
      targetIndent: 0,
    });
  });
});
