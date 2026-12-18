// @vitest-environment jsdom
import type { DragEndEvent, DragStartEvent } from '@dnd-kit/core';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type TaskListDragMeasurements,
  type TaskListDrop,
  useTaskListDrag,
} from '$hooks/ui/useTaskListDrag';
import type { TaskListRow } from '$lib/task/listRows';
import type { FlattenedTask } from '$types/store/tasks';
import { makeTask } from '../../fixtures';

const task = (id: string, depth = 0, ancestorIds: string[] = []): FlattenedTask => ({
  ...makeTask({ id, uid: `${id}-uid`, title: id }),
  depth,
  ancestorIds,
});

type Group = { key: string; tasks: FlattenedTask[] };

// rows are 30px headers and 50px tasks, laid out from a content top at 100px:
// today header 0-30, a 30-80, b 80-130, c 130-180, later header 180-210, d 210-260
const a = task('a');
const b = task('b');
const c = task('c');
const d = task('d');
const initialGroups: Group[] = [
  { key: 'today', tasks: [a, b, c] },
  { key: 'later', tasks: [d] },
];
const CONTENT_TOP = 100;

const scrollElement = {
  scrollTop: 500,
  getBoundingClientRect: () => ({ top: 100, bottom: 600, height: 500 }),
} as unknown as HTMLElement;
const measurementsRef: { current: TaskListDragMeasurements } = {
  current: {
    getRowSize: (row: TaskListRow) => (row.type === 'group-header' ? 30 : 50),
    getContentTop: () => CONTENT_TOP,
    scrollElement,
  },
};

let drag: ReturnType<typeof useTaskListDrag<Group>>;
let onDrop: ReturnType<typeof vi.fn<(drop: TaskListDrop) => void>>;
let canDropInGroup: (task: FlattenedTask, groupKey: string) => boolean;

const Probe = ({ groups }: { groups: Group[] }) => {
  drag = useTaskListDrag({
    groups,
    collapsedGroupKeys: new Set<string>(),
    showGroupHeaders: true,
    canDropInGroup: (dragged, groupKey) => canDropInGroup(dragged, groupKey),
    measurementsRef,
    onDrop,
  });
  return null;
};

let root: Root;
let container: HTMLDivElement;
let frames = new Map<number, FrameRequestCallback>();
let nextFrameId = 1;
let now = 0;

const render = (groups: Group[]) => act(() => root.render(createElement(Probe, { groups })));
const runFrame = (elapsed = 16) =>
  act(() => {
    now += elapsed;
    const pending = [...frames.values()];
    frames = new Map();
    for (const callback of pending) callback(now);
  });
const start = (id: string, y: number, x = 20) =>
  act(() =>
    drag.handleDragStart({
      active: { id },
      activatorEvent: { clientX: x, clientY: y },
    } as unknown as DragStartEvent),
  );
const moveTo = (x: number, y: number) => {
  document.dispatchEvent(new MouseEvent('pointermove', { clientX: x, clientY: y }));
  runFrame();
};
const end = () => act(() => drag.handleDragEnd({} as DragEndEvent));
const rowIds = () =>
  drag.rows.map((row) =>
    row.type === 'group-header'
      ? `#${row.group.key}`
      : `${row.isDragSlot ? '*' : ''}${row.task.id}${row.depth ? `@${row.depth}` : ''}`,
  );

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = nextFrameId++;
    frames.set(id, callback);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  scrollElement.scrollTop = 500;
  onDrop = vi.fn();
  canDropInGroup = () => false;
  container = document.createElement('div');
  root = createRoot(container);
  render(initialGroups);
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  frames.clear();
});

describe('useTaskListDrag', () => {
  it('moves the dragged row to where the pointer takes it and drops it there', () => {
    // grabbed 10px into a, which starts at 30
    start('a', CONTENT_TOP + 30 + 10);
    expect(rowIds()).toEqual(['#today', '*a', 'b', 'c', '#later', 'd']);
    expect(document.documentElement.classList.contains('is-dragging')).toBe(true);

    // a's top now at 80, the gap after b in the list without a
    moveTo(20, CONTENT_TOP + 80 + 10);
    expect(rowIds()).toEqual(['#today', 'b', '*a', 'c', '#later', 'd']);

    end();
    expect(onDrop).toHaveBeenCalledWith({
      task: a,
      groupKey: 'today',
      groupChanged: false,
      placement: { parentUid: undefined, previousSiblingId: 'b', nextSiblingId: 'c' },
    });
    expect(document.documentElement.classList.contains('is-dragging')).toBe(false);
  });

  it('keeps a dropped task in place until the move shows up in the data', () => {
    start('a', CONTENT_TOP + 40);
    moveTo(20, CONTENT_TOP + 90);
    end();

    // the data hasn't caught up yet, so the list keeps showing the drop instead of a flash back
    expect(rowIds()).toEqual(['#today', 'b', 'a', 'c', '#later', 'd']);

    render([{ key: 'today', tasks: [b, a, c] }, initialGroups[1]]);
    expect(drag.activeTask).toBeNull();
    expect(rowIds()).toEqual(['#today', 'b', 'a', 'c', '#later', 'd']);
  });

  it("doesn't drop anything for a task let go where it started", () => {
    start('b', CONTENT_TOP + 90);
    moveTo(22, CONTENT_TOP + 95);
    end();

    expect(onDrop).not.toHaveBeenCalled();
    expect(rowIds()).toEqual(['#today', 'a', 'b', 'c', '#later', 'd']);
  });

  it('nests the task under the one above when dragged to the right', () => {
    start('b', CONTENT_TOP + 90);
    moveTo(20 + 30, CONTENT_TOP + 90);
    expect(rowIds()).toEqual(['#today', 'a', '*b@1', 'c', '#later', 'd']);
    expect(drag.targetParentName).toBe('a');

    end();
    expect(onDrop).toHaveBeenCalledWith(
      expect.objectContaining({ placement: { parentUid: 'a-uid' } }),
    );
  });

  it('moves into another group that accepts the task', () => {
    canDropInGroup = (_task, groupKey) => groupKey === 'later';
    start('a', CONTENT_TOP + 40);
    // past d, which ends at 210 in the list without a
    moveTo(20, CONTENT_TOP + 210 + 10);
    expect(rowIds()).toEqual(['#today', 'b', 'c', '#later', 'd', '*a']);

    end();
    expect(onDrop).toHaveBeenCalledWith({
      task: a,
      groupKey: 'later',
      groupChanged: true,
      placement: { parentUid: undefined, previousSiblingId: 'd', nextSiblingId: undefined },
    });
  });

  it("stays in its own group over one that doesn't accept it, and says so", () => {
    start('a', CONTENT_TOP + 40);
    moveTo(20, CONTENT_TOP + 210 + 10);

    expect(rowIds()).toEqual(['#today', 'b', 'c', '*a', '#later', 'd']);
    expect(drag.blockedGroupKey).toBe('later');
  });

  it('scrolls the list when the pointer is dragged toward an edge', () => {
    start('b', CONTENT_TOP + 300);
    moveTo(20, 110);
    runFrame(50);
    expect(scrollElement.scrollTop).toBeLessThan(500);

    end();
    const scrollTop = scrollElement.scrollTop;
    runFrame(50);
    expect(scrollElement.scrollTop).toBe(scrollTop);
  });

  it('only scrolls toward where the pointer has moved since the drag started', () => {
    // picked up inside the top edge zone and not moved up
    start('a', 110);
    moveTo(20, 112);
    runFrame(50);
    expect(scrollElement.scrollTop).toBe(500);
  });

  it('puts everything back when the drag is cancelled', () => {
    start('a', CONTENT_TOP + 40);
    moveTo(20, CONTENT_TOP + 140);
    act(() => drag.handleDragCancel());

    expect(onDrop).not.toHaveBeenCalled();
    expect(rowIds()).toEqual(['#today', 'a', 'b', 'c', '#later', 'd']);
    expect(document.documentElement.classList.contains('is-dragging')).toBe(false);
  });

  it('ends the drag when the dragged task goes away', () => {
    start('a', CONTENT_TOP + 40);
    render([{ key: 'today', tasks: [b, c] }, initialGroups[1]]);

    expect(drag.activeTask).toBeNull();
    expect(rowIds()).toEqual(['#today', 'b', 'c', '#later', 'd']);
  });
});
