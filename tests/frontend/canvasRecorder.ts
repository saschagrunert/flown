/**
 * A 2D canvas that keeps what was drawn on it, for code that draws
 * pictures: jsdom has no canvas of its own.
 */
import { vi } from "vitest";

/**
 * One call on a context: the method and what it was given. A property that
 * was set is a call too, by its name and "=": ["font=", "600 40px Inter"].
 */
type CanvasCall = [method: string, ...args: unknown[]];

interface RecordedContext {
  canvas: HTMLCanvasElement;
  calls: CanvasCall[];
}

interface CanvasRecorder {
  /** The contexts in the order they were asked for, one per canvas */
  contexts: RecordedContext[];
  /** The calls of `method` on every context, in their order per context */
  calls(method: string): unknown[][];
  /** Every text set on any context */
  texts(): string[];
}

interface CanvasRecorderOptions {
  /** The pixels a context reads back; clear ones left alone */
  pixels?: (data: Uint8ClampedArray, width: number, height: number) => void;
  /** The canvases, counted from 0, that get no context */
  without?: (index: number) => boolean;
}

/**
 * Give every canvas a context that records its calls. Text is as wide as
 * its letters are many: 0.5 em each, of the size the font is set to.
 */
export function recordCanvas(
  options: CanvasRecorderOptions = {},
): CanvasRecorder {
  const contexts: RecordedContext[] = [];
  const known = new WeakMap<HTMLCanvasElement, unknown>();
  let asked = 0;
  const contextOf = (canvas: HTMLCanvasElement): unknown => {
    const calls: CanvasCall[] = [];
    const state: Record<string, unknown> = { canvas, font: "10px sans-serif" };
    const gradient = { addColorStop: vi.fn() };
    const methods: Record<string, (...args: never[]) => unknown> = {
      measureText: (text: string) => ({
        width:
          text.length *
          0.5 *
          Number(/(\d+(?:\.\d+)?)px/.exec(String(state["font"]))?.[1] ?? 10),
      }),
      createLinearGradient: () => gradient,
      createRadialGradient: () => gradient,
      getImageData: (_x: number, _y: number, width: number, height: number) => {
        const data = new Uint8ClampedArray(width * height * 4);
        options.pixels?.(data, width, height);
        return { data, width, height };
      },
    };
    contexts.push({ canvas, calls });
    return new Proxy(state, {
      get(target, name: string) {
        if (name in target) return target[name];
        return (...args: unknown[]): unknown => {
          calls.push([name, ...args]);
          return methods[name]?.(...(args as never[]));
        };
      },
      set(target, name: string, value: unknown) {
        target[name] = value;
        calls.push([name + "=", value]);
        return true;
      },
    });
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    function (this: HTMLCanvasElement) {
      let context = known.get(this);
      if (context === undefined) {
        context = options.without?.(asked++) ? null : contextOf(this);
        known.set(this, context);
      }
      return context as CanvasRenderingContext2D | null;
    },
  );
  const calls = (method: string): unknown[][] =>
    contexts.flatMap((context) =>
      context.calls
        .filter(([name]) => name === method)
        .map(([, ...args]) => args),
    );
  return {
    contexts,
    calls,
    texts: () => calls("fillText").map(([text]) => String(text)),
  };
}
