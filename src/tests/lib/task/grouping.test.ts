import { describe, expect, it } from 'vitest';
import { getDueDateForGroup, groupTasks } from '$lib/task/grouping';
import { makeTask } from '../../fixtures';

describe('groupTasks', () => {
  it('groups tasks by priority in the configured direction', () => {
    const tasks = [
      makeTask({ id: 'low', priority: 'low' }),
      makeTask({ id: 'high', priority: 'high' }),
    ];

    const groups = groupTasks(tasks, 'priority', new Map(), false, 'desc');

    expect(groups.map((group) => group.label)).toEqual(['Low Priority', 'High Priority']);
    expect(groups.flatMap((group) => group.tasks.map((task) => task.id))).toEqual(['low', 'high']);
  });

  it('keeps completed tasks in a final collapsed group when requested', () => {
    const groups = groupTasks(
      [
        makeTask({ id: 'active', priority: 'none' }),
        makeTask({ id: 'completed', status: 'completed', priority: 'none' }),
        makeTask({ id: 'cancelled', status: 'cancelled', priority: 'none' }),
      ],
      'priority',
      new Map(),
      true,
    );

    expect(groups[groups.length - 1]).toMatchObject({
      key: 'completed',
      label: 'Completed & Cancelled',
      defaultCollapsed: true,
    });
  });
});

describe('getDueDateForGroup', () => {
  it('clears the due date for the No Due Date group', () => {
    expect(
      getDueDateForGroup('due-date:none', {
        dueDate: new Date(2026, 11, 18, 9, 30),
        dueDateAllDay: false,
      }),
    ).toEqual({ dueDate: undefined, dueDateAllDay: false });
  });

  it('moves an undated task to the all-day date of a day group', () => {
    expect(getDueDateForGroup('due-date:2026-12-25', {})).toEqual({
      dueDate: new Date(2026, 11, 25),
      dueDateAllDay: true,
    });
  });

  it('keeps an all-day due date all-day', () => {
    expect(
      getDueDateForGroup('due-date:2027-01-02', {
        dueDate: new Date(2026, 11, 18),
        dueDateAllDay: true,
      }),
    ).toEqual({ dueDate: new Date(2027, 0, 2), dueDateAllDay: true });
  });

  it('keeps the time of day of a timed due date', () => {
    const result = getDueDateForGroup('due-date:2026-12-19', {
      dueDate: new Date(2026, 11, 10, 14, 45, 30),
      dueDateAllDay: undefined,
    });

    expect(result).toEqual({ dueDate: new Date(2026, 11, 19, 14, 45, 30), dueDateAllDay: false });
  });

  it('matches the date of the group the task lands in', () => {
    const update = getDueDateForGroup('due-date:2099-03-04', {});
    const [group] = groupTasks([makeTask({ id: 'moved', ...update })], 'due-date');

    expect(group.key).toBe('due-date:2099-03-04');
  });

  it.each([
    'due-date:overdue',
    'completed',
    'priority:high',
    'start-date:2026-12-25',
    'due-date:2026-02-30',
  ])('rejects %s, which has no single due date', (groupKey) => {
    expect(getDueDateForGroup(groupKey, {})).toBeNull();
  });
});
