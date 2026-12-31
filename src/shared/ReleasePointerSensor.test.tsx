// @vitest-environment jsdom
import { useDraggable, useSensor, useSensors } from "@dnd-kit/core";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DndContext } from "./DndContext";
import { ReleasePointerSensor } from "./ReleasePointerSensor";

afterEach(cleanup);

function Card() {
  const { setNodeRef, listeners } = useDraggable({ id: "card" });
  return (
    <button ref={setNodeRef} type="button" {...listeners}>
      Card
    </button>
  );
}

function setup() {
  const onDragEnd = vi.fn();
  const onDragCancel = vi.fn();
  function Drag() {
    const sensors = useSensors(
      useSensor(ReleasePointerSensor, {
        activationConstraint: { distance: 6 },
      }),
    );
    return (
      <DndContext
        sensors={sensors}
        onDragEnd={onDragEnd}
        onDragCancel={onDragCancel}
      >
        <Card />
      </DndContext>
    );
  }
  render(<Drag />);
  return { onDragEnd, onDragCancel };
}

const pointer = (type: string, y: number, pointerId = 1) =>
  (type === "pointerdown"
    ? screen.getByRole("button")
    : document
  ).dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      isPrimary: true,
      button: 0,
      pointerId,
      clientX: 100,
      clientY: y,
    }),
  );

/** Drags the card 50 px, then lets `released` go 30 px further on. */
function drag(released: number) {
  act(() => {
    pointer("pointerdown", 100);
    pointer("pointermove", 120);
  });
  act(() => {
    pointer("pointermove", 150);
  });
  act(() => {
    pointer("pointerup", 180, released);
  });
}

it("drops where its own pointer let go", () => {
  const { onDragEnd, onDragCancel } = setup();
  drag(1);
  expect(onDragEnd).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      delta: expect.objectContaining({ x: 0, y: 80 }),
    }),
  );
  expect(onDragCancel).not.toHaveBeenCalled();
});

it("cancels when another pointer lets go", () => {
  const { onDragEnd, onDragCancel } = setup();
  drag(2);
  expect(onDragCancel).toHaveBeenCalledOnce();
  expect(onDragEnd).not.toHaveBeenCalled();
  // The next drag still drops.
  drag(1);
  expect(onDragEnd).toHaveBeenCalledOnce();
});
