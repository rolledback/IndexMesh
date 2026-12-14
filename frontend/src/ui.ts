export type DesktopPreview = (size: { width: number; height: number } | null) => void;

export function ui<T extends HTMLElement = HTMLElement>(id: string) {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing interface element: ${id}`);
  return node as T;
}

export function canvas2d(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This browser could not initialize the drawing canvas.');
  return context;
}

export function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
