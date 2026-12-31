import { PointerSensor, type PointerSensorProps } from "@dnd-kit/core";
import { flushSync } from "react-dom";

const pointerOf = (event: Event) =>
  "pointerId" in event ? event.pointerId : undefined;

/**
 * dnd-kit ends a drag on the last move React rendered, which a quick release
 * outruns. This one renders where the pointer let go first. Read the target
 * from the drop's `collisions`: its `over` is set an effect later.
 *
 * dnd-kit follows every pointer and ends a drag when any of them lets go. Only
 * the one that started this drag can drop it; another's release cancels it.
 */
export class ReleasePointerSensor extends PointerSensor {
  constructor(props: PointerSensorProps) {
    let own = true;
    const release = (event: PointerEvent) => {
      own = pointerOf(event) === pointerOf(props.event);
      if (!own) return;
      flushSync(() => props.onMove({ x: event.clientX, y: event.clientY }));
    };
    const stop = () => document.removeEventListener("pointerup", release, true);
    super({
      ...props,
      onStart: (at) => {
        // A move counts only once the start has rendered.
        flushSync(() => props.onStart(at));
        // Capture runs before dnd-kit's own listener ends the drag.
        document.addEventListener("pointerup", release, true);
      },
      onEnd: () => {
        stop();
        if (own) props.onEnd();
        else props.onCancel();
      },
      onCancel: () => {
        stop();
        props.onCancel();
      },
    });
  }
}
