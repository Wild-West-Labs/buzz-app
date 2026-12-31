// @vitest-environment jsdom
import {
  PointerSensor,
  type PointerSensorProps,
  useDraggable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DndContext } from "./DndContext";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Card() {
  const { setNodeRef, listeners, attributes } = useDraggable({ id: "card" });
  return (
    <button ref={setNodeRef} type="button" {...listeners} {...attributes}>
      Card
    </button>
  );
}

/** Starts a drag after a pull of 6 px, as the sidebar does. */
function PulledDndContext(props: ComponentProps<typeof DndContext>) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );
  return <DndContext {...props} sensors={sensors} />;
}

/** Renders the start before the move that caused it reaches the window. */
class SyncPointerSensor extends PointerSensor {
  constructor(props: PointerSensorProps) {
    super({ ...props, onStart: (at) => flushSync(() => props.onStart(at)) });
  }
}

function SyncDndContext(props: ComponentProps<typeof DndContext>) {
  const sensors = useSensors(
    useSensor(SyncPointerSensor, { activationConstraint: { distance: 6 } }),
  );
  return <DndContext {...props} sensors={sensors} />;
}

/** A 200 by 400 list at the window's corner, holding 2000 px of rows. */
function list(
  options: Pick<
    ComponentProps<typeof DndContext>,
    "autoScroll" | "modifiers"
  > = {},
  width = 200,
  Context = DndContext,
) {
  render(
    <Context {...options}>
      <div data-testid="list" style={{ overflow: "auto" }}>
        <Card />
      </div>
    </Context>,
  );
  const element = screen.getByTestId("list");
  // jsdom lays nothing out.
  element.getBoundingClientRect = () => new DOMRect(0, 0, 200, 400);
  for (const [name, value] of Object.entries({
    clientWidth: 200,
    clientHeight: 400,
    scrollWidth: width,
    scrollHeight: 2000,
  }))
    Object.defineProperty(element, name, { value });
  return element;
}

function press(x: number, y: number) {
  const down = new MouseEvent("pointerdown", {
    bubbles: true,
    button: 0,
    clientX: x,
    clientY: y,
  });
  Object.defineProperty(down, "isPrimary", { value: true });
  fireEvent(screen.getByRole("button", { name: "Card" }), down);
}

const move = (x: number, y: number) =>
  fireEvent.pointerMove(document, { clientX: x, clientY: y });

/** One auto-scroll step. */
const step = () => act(() => vi.advanceTimersByTime(5));

it("scrolls the list by whole pixels while a drag is held toward its edge", () => {
  const element = list();
  // The bottom fifth of the list is its edge band. A press there does not
  // scroll, and neither does a move along it.
  press(100, 385);
  move(110, 385);
  step();
  expect(element.scrollTop).toBe(0);

  // 70 px into the 80 px band is 8.75 px a step, rounded away from zero.
  move(110, 390);
  step();
  expect(element.scrollTop).toBe(9);
  step();
  expect(element.scrollTop).toBe(18);

  fireEvent.pointerUp(document);
  step();
  expect(element.scrollTop).toBe(18);
});

it("leaves an axis alone when its step is not finite", () => {
  // The sidebar's options, on a list with 100 px of room sideways.
  const element = list(
    { autoScroll: { threshold: { x: 0, y: 0.15 }, acceleration: 20 } },
    300,
  );
  element.scrollLeft = 30;
  element.scrollTop = 500;
  // Past the right edge, where a band of no width divides by zero, and 29 px
  // into the top edge's 60 px band: 9.67 px a step.
  press(150, 200);
  move(250, 31);
  step();
  expect(element.scrollLeft).toBe(30);
  expect(element.scrollTop).toBe(490);
});

it("does not let a zero-threshold outer ancestor block an inner list from scrolling", () => {
  render(
    <DndContext autoScroll={{ threshold: { x: 0, y: 0.15 }, acceleration: 20 }}>
      <div data-testid="outer" style={{ overflow: "auto" }}>
        <div data-testid="inner" style={{ overflow: "auto" }}>
          <Card />
        </div>
      </div>
    </DndContext>,
  );
  const outer = screen.getByTestId("outer");
  outer.getBoundingClientRect = () => new DOMRect(0, 0, 200, 400);
  for (const [name, value] of Object.entries({
    clientWidth: 200,
    clientHeight: 400,
    scrollWidth: 300,
    scrollHeight: 400,
  }))
    Object.defineProperty(outer, name, { value });
  outer.scrollLeft = 30;

  const inner = screen.getByTestId("inner");
  inner.getBoundingClientRect = () => new DOMRect(0, 0, 200, 400);
  for (const [name, value] of Object.entries({
    clientWidth: 200,
    clientHeight: 400,
    scrollWidth: 200,
    scrollHeight: 2000,
  }))
    Object.defineProperty(inner, name, { value });
  inner.scrollTop = 500;

  // Past the outer container's right edge while inside the inner list's top
  // band: outer has horizontal room only, which must not claim the loop.
  press(150, 200);
  move(250, 31);
  step();
  expect(outer.scrollLeft).toBe(30);
  expect(inner.scrollTop).toBe(490);
});

it("tracks the live pointer even when a DndContext modifier clamps transform", () => {
  const element = list({
    modifiers: [({ transform }) => ({ ...transform, y: 0 })],
  });
  press(100, 385);
  move(100, 390);
  step();
  expect(element.scrollTop).toBe(9);
});

it.each([
  ["later", PulledDndContext],
  ["at once", SyncDndContext],
])(
  "scrolls when the one move that starts a drag also reaches the edge, rendering it %s",
  (_, Context) => {
    const element = list({}, 200, Context);
    press(100, 200);
    // The pointer then rests there.
    move(100, 390);
    step();
    expect(element.scrollTop).toBe(9);
    step();
    expect(element.scrollTop).toBe(18);
  },
);

it.each([
  ["release", () => fireEvent.pointerUp(document, { pointerId: 1 })],
  ["pointercancel", () => fireEvent.pointerCancel(document, { pointerId: 1 })],
  ["Escape", () => fireEvent.keyDown(document, { code: "Escape" })],
])("ignores an ended drag's pointer in the next drag, after %s", (_, end) => {
  const element = list({}, 200, PulledDndContext);
  const point = (type: string, pointerId: number, clientY: number) =>
    fireEvent(
      type === "pointerdown" ? screen.getByRole("button") : document,
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        isPrimary: true,
        button: 0,
        pointerId,
        clientX: 100,
        clientY,
      }),
    );
  // One drag ends before its first render, the other after it.
  point("pointerdown", 1, 200);
  act(() => {
    point("pointermove", 1, 390);
    end();
  });
  step();
  expect(element.scrollTop).toBe(0);
  point("pointerdown", 1, 200);
  point("pointermove", 1, 210);
  end();
  // The next drag rests mid-list while the first pointer goes to the edge.
  point("pointerdown", 2, 200);
  point("pointermove", 2, 210);
  point("pointermove", 1, 390);
  step();
  expect(element.scrollTop).toBe(0);
  point("pointermove", 2, 390);
  step();
  expect(element.scrollTop).toBe(9);
});

it("hears a move whose propagation something under the pointer stops", () => {
  const element = list({}, 200, PulledDndContext);
  press(100, 200);
  move(100, 390);
  step();
  expect(element.scrollTop).toBe(9);
  element.addEventListener("pointermove", (event) => event.stopPropagation());
  fireEvent.pointerMove(element, { clientX: 100, clientY: 200 });
  step();
  expect(element.scrollTop).toBe(9);
});
