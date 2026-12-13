import { describe, expect, it } from "vitest";

import { isFramed, mountFramedRefusal } from "../framing";

describe("isFramed", () => {
  it("is false for a top-level window", () => {
    const win = {} as { self: unknown; top: unknown };
    win.self = win;
    win.top = win;
    expect(isFramed(win)).toBe(false);
    expect(isFramed()).toBe(false);
  });

  it("is true when embedded in another window", () => {
    const parent = {};
    const child = {};
    expect(isFramed({ self: child, top: parent })).toBe(true);
  });

  it("is true when reading window.top throws a cross-origin error", () => {
    const restricted = {
      self: {},
      get top(): unknown {
        throw new DOMException("Blocked a frame with origin", "SecurityError");
      },
    };
    expect(isFramed(restricted)).toBe(true);
  });
});

describe("mountFramedRefusal", () => {
  it("replaces root contents with a plain refusal paragraph", () => {
    const root = document.createElement("div");
    root.innerHTML = "<button>click</button>";

    mountFramedRefusal(root, "Schmeide cannot be opened inside another site.");

    expect(root.children).toHaveLength(1);
    expect(root.firstElementChild?.tagName).toBe("P");
    expect(root.textContent).toBe("Schmeide cannot be opened inside another site.");
  });
});
