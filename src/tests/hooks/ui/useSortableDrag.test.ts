// @vitest-environment jsdom
import { DndContext } from '@dnd-kit/core';
import { SortableContext, useSortable } from '@dnd-kit/sortable';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSortableDrag } from '$hooks/ui/useSortableDrag';
import { makeTask } from '../../fixtures';

const { mutate } = vi.hoisted(() => ({ mutate: vi.fn() }));
vi.mock('$hooks/queries/useTasks', () => ({ useReorderTasks: () => ({ mutate }) }));
const flattenedItems = ['a', 'b'].map((id) => ({
  ...makeTask({ id }),
  depth: 0,
  ancestorIds: [],
}));

const Row = ({ id }: { id: string }) => {
  const { listeners, attributes, setNodeRef } = useSortable({ id, data: { ancestorIds: [] } });
  return createElement(
    'button',
    { ...attributes, ...listeners, type: 'button', ref: setNodeRef, id },
    id,
  );
};
const Probe = () => {
  const drag = useSortableDrag({ flattenedItems });
  return createElement(
    DndContext,
    {
      sensors: drag.sensors,
      onDragStart: drag.handleDragStart,
      onDragMove: drag.handleDragMove,
      onDragEnd: drag.handleDragEnd,
      onDragCancel: drag.handleDragCancel,
    },
    createElement(SortableContext, {
      items: ['a', 'b'],
      // biome-ignore lint/correctness/noChildrenProp: SortableContext requires children in its createElement props type
      children: flattenedItems.map(({ id }) => createElement(Row, { key: id, id })),
    }),
    createElement('output', { 'data-active': drag.activeItem?.id ?? '' }),
  );
};

const pointer = (target: EventTarget, type: string, x: number, buttons: number) => {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: 10,
    buttons,
    button: 0,
  });
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    pointerType: { value: 'mouse' },
    isPrimary: { value: true },
  });
  act(() => target.dispatchEvent(event));
};

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  mutate.mockClear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(createElement(Probe)));
});
afterEach(() => {
  act(() => document.dispatchEvent(new Event('pointercancel')));
  act(() => root.unmount());
  container.remove();
});
const startDrag = () => {
  pointer(container.querySelector('#a')!, 'pointerdown', 0, 1);
  pointer(document, 'pointermove', 20, 1);
  expect(container.querySelector('output')?.getAttribute('data-active')).toBe('a');
  expect(document.documentElement.classList.contains('is-dragging')).toBe(true);
};
const expectCancelled = () => {
  expect(container.querySelector('output')?.getAttribute('data-active')).toBe('');
  expect(document.documentElement.classList.contains('is-dragging')).toBe(false);
  expect(mutate).not.toHaveBeenCalled();
};

describe('task drag recovery with real dnd-kit context', () => {
  it('removes the global click-blocking state after a lost release and allows a fresh drag', () => {
    for (let i = 0; i < 20; i++) {
      startDrag();
      pointer(document, 'pointermove', 30, 0);
      expectCancelled();
    }
    startDrag();
    pointer(document, 'pointerup', 30, 0);
    expect(document.documentElement.classList.contains('is-dragging')).toBe(false);
  });

  it('cancels the active context and cursor on focus loss', () => {
    startDrag();
    act(() => window.dispatchEvent(new Event('blur')));
    expectCancelled();
    startDrag();
    act(() => document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape' })));
    expectCancelled();
  });
});
