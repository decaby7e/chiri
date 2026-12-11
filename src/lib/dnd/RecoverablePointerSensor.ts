import { PointerSensor, type PointerSensorProps } from '@dnd-kit/core';
import { loggers } from '$lib/logger';

/** Keep dnd-kit's cancellation/teardown path intact when a WebView loses a release. */
export class RecoverablePointerSensor extends PointerSensor {
  constructor(props: PointerSensorProps) {
    let removeRecoveryListeners = () => {};
    super({
      ...props,
      onEnd: () => {
        removeRecoveryListeners();
        props.onEnd();
      },
      onCancel: () => {
        removeRecoveryListeners();
        props.onCancel();
      },
    });

    const activator = props.event as PointerEvent;
    const target = activator.target as Node;
    const ownerDocument = target.ownerDocument ?? document;
    const ownerWindow = ownerDocument.defaultView ?? window;
    let finished = false;

    // Dispatch the standard cancellation event rather than just clearing the
    // hook's activeItem. Otherwise dnd-kit would retain its active sensor,
    // autoscroll and document listeners even though the grabbing CSS is gone.
    const cancel = (reason: string) => {
      if (finished) return;
      loggers.taskList.info('Cancelling interrupted pointer drag', { reason });
      ownerDocument.dispatchEvent(new ownerWindow.Event('pointercancel', { bubbles: true }));
    };
    const handleBlur = () => cancel('window focus lost');
    const handleMove = (event: PointerEvent) => {
      if (
        event.pointerId === activator.pointerId &&
        (event.pointerType === 'mouse' || event.pointerType === 'pen') &&
        (event.buttons & 1) === 0
      ) {
        cancel('pointer moved with primary button released');
      }
    };
    const handleVisibilityChange = () => {
      if (ownerDocument.hidden) cancel('document hidden');
    };

    ownerDocument.addEventListener('pointermove', handleMove, true);
    ownerDocument.addEventListener('visibilitychange', handleVisibilityChange);
    ownerWindow.addEventListener('blur', handleBlur);
    removeRecoveryListeners = () => {
      if (finished) return;
      finished = true;
      ownerDocument.removeEventListener('pointermove', handleMove, true);
      ownerDocument.removeEventListener('visibilitychange', handleVisibilityChange);
      ownerWindow.removeEventListener('blur', handleBlur);
    };
  }
}
