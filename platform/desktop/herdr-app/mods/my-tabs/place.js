import { layout, run, shared, setShared } from "herdr";

export const EDITOR_PX = 760;

export function findNode(node, id) {
  if (!node) return null;
  if (node.id === id) return node;
  for (const k of node.children ?? []) { const f = findNode(k, id); if (f) return f; }
  return null;
}

export const dock = () => (shared("editor.dock") === "below" ? "below" : "right");
export const floating = () => shared("editor.float") === true;
export const floatOpen = () => floating() && shared("editor.open") === true;

/** The panel on screen: "files", "changes", "editor" (docked or floating) or null. */
export function shownPanel(root = layout()) {
  if (floatOpen()) return "editor";
  const below = findNode(root, "editor-below");
  if (below && !below.hidden) return "editor";
  const panel = findNode(root, "panel");
  return panel && !panel.hidden ? findNode(root, "panel-body")?.active ?? null : null;
}

/** Shows one panel, the editor wherever it is set to go, and hides the others. */
export function showPanel(value) {
  const root = layout(), editor = value === "editor";
  const below = editor && !floating() && dock() === "below";
  const side = Boolean(value) && (!editor || (!floating() && !below));
  const open = editor && floating();
  if ((shared("editor.open") === true) !== open) setShared("editor.open", open);
  if (side) {
    run("layout.select", { stack: "panel-body", child: value });
    if (editor && (findNode(root, "panel")?.size?.px ?? 0) < EDITOR_PX) run("layout.resize", { id: "panel", px: EDITOR_PX });
  }
  run(side ? "layout.show" : "layout.hide", { id: "panel" });
  if (findNode(root, "editor-below")) run(below ? "layout.show" : "layout.hide", { id: "editor-below" });
}
