// @vitest-environment jsdom
import { PointerSensor, type PointerSensorProps } from '@dnd-kit/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RecoverablePointerSensor } from '$lib/dnd/RecoverablePointerSensor';

const pointerEvent = (
  type: string,
  { buttons = 1, pointerId = 1, pointerType = 'mouse', clientX = 0 } = {},
) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, buttons, clientX });
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    pointerType: { value: pointerType },
  });
  return event;
};

const createSensor = (Sensor = RecoverablePointerSensor, pending = false) => {
  const event = pointerEvent('pointerdown');
  document.body.dispatchEvent(event);
  const callbacks = {
    onStart: vi.fn(),
    onMove: vi.fn(),
    onEnd: vi.fn(),
    onCancel: vi.fn(),
    onAbort: vi.fn(),
    onPending: vi.fn(),
  };
  new Sensor({
    ...callbacks,
    active: 'task',
    activeNode: {} as PointerSensorProps['activeNode'],
    context: {} as PointerSensorProps['context'],
    event,
    options: pending ? { activationConstraint: { distance: 8 } } : {},
  });
  return callbacks;
};

const move = (options: Parameters<typeof pointerEvent>[1] = {}) => {
  document.dispatchEvent(pointerEvent('pointermove', { clientX: 20, ...options }));
};

afterEach(() => {
  document.dispatchEvent(new Event('pointercancel'));
  vi.restoreAllMocks();
});

describe('RecoverablePointerSensor', () => {
  it('cancels a lost release through dnd-kit and removes its movement listeners', () => {
    const callbacks = createSensor();
    move();
    expect(callbacks.onMove).toHaveBeenCalledTimes(1);
    move({ buttons: 0 });
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1);
    expect(callbacks.onEnd).not.toHaveBeenCalled();
    move();
    expect(callbacks.onMove).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('blur'));
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1);
  });

  it('preserves normal release and removes recovery listeners', () => {
    const callbacks = createSensor();
    move();
    document.dispatchEvent(pointerEvent('pointerup', { buttons: 0 }));
    expect(callbacks.onEnd).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('blur'));
    move({ buttons: 0 });
    expect(callbacks.onCancel).not.toHaveBeenCalled();
  });

  it('cancels on window focus loss', () => {
    const callbacks = createSensor();
    window.dispatchEvent(new Event('blur'));
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1);
    move();
    expect(callbacks.onMove).not.toHaveBeenCalled();
  });

  it('cancels on document visibility loss, but not a visible visibilitychange', () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const callbacks = createSensor();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(callbacks.onCancel).not.toHaveBeenCalled();
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1);
  });

  it('does not mistake a different pointer or a touch move for a lost mouse release', () => {
    const callbacks = createSensor();
    move({ buttons: 0, pointerId: 2 });
    move({ buttons: 0, pointerType: 'touch' });
    expect(callbacks.onCancel).not.toHaveBeenCalled();
    move({ buttons: 0, pointerType: 'pen' });
    expect(callbacks.onCancel).toHaveBeenCalledTimes(1);
  });

  it('aborts a pending drag instead of activating after a missed release', () => {
    const callbacks = createSensor(RecoverablePointerSensor, true);
    move({ buttons: 0 });
    expect(callbacks.onAbort).toHaveBeenCalledWith('task');
    expect(callbacks.onStart).not.toHaveBeenCalled();
    move();
    expect(callbacks.onStart).not.toHaveBeenCalled();
  });

  it('keeps Escape and native pointercancel working', () => {
    const first = createSensor();
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape' }));
    expect(first.onCancel).toHaveBeenCalledTimes(1);
    const second = createSensor();
    document.dispatchEvent(pointerEvent('pointercancel'));
    expect(second.onCancel).toHaveBeenCalledTimes(1);
  });

  it('can start a fresh drag after repeated lost releases', () => {
    for (let i = 0; i < 100; i++) {
      const callbacks = createSensor();
      move({ buttons: 0 });
      expect(callbacks.onCancel).toHaveBeenCalledTimes(1);
      expect(callbacks.onStart).toHaveBeenCalledTimes(1);
    }
    const final = createSensor();
    move();
    expect(final.onMove).toHaveBeenCalledTimes(1);
    document.dispatchEvent(pointerEvent('pointerup', { buttons: 0 }));
    expect(final.onEnd).toHaveBeenCalledTimes(1);
  });

  it('retains the standard pointer activators', () => {
    expect(RecoverablePointerSensor.activators).toBe(PointerSensor.activators);
  });
});
