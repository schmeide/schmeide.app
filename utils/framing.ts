// GitHub Pages cannot send frame-ancestors headers, so the app checks at startup and refuses to
// mount inside a frame (docs/stage2.md, "Previews and domains").

type FrameWindow = {
  readonly self: unknown;
  readonly top: unknown;
};

export const isFramed = (win: FrameWindow = window): boolean => {
  try {
    return win.self !== win.top;
  } catch {
    return true;
  }
};

export const mountFramedRefusal = (root: HTMLElement, message: string): void => {
  const paragraph = document.createElement("p");
  paragraph.textContent = message;
  root.replaceChildren(paragraph);
};
