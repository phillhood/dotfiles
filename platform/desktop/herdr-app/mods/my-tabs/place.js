import { layout, run, shared, setShared, spaces } from "herdr";

export const EDITOR_PX = 760;

export function findNode(node, id) {
  if (!node) return null;
  if (node.id === id) return node;
  for (const k of node.children ?? []) { const f = findNode(k, id); if (f) return f; }
  return null;
}

const shownTab = () => spaces().find((s) => s.active)?.tabs.find((t) => t.active)?.id;
const place = (tab) => shared("editor.places")?.[tab] ?? {};

/** Where the editor goes in a herdr tab (default: the shown one): each has its own side, and its own floating or docked. */
export const dock = (tab = shownTab()) => (place(tab).dock === "below" ? "below" : "right");
export const floating = (tab = shownTab()) => place(tab).float !== false;
export const floatOpen = () => floating() && shared("editor.open") === true;

/** Changes the shown herdr tab's place: `{ dock }` or `{ float }`. */
export function setPlacement(change) {
  const tab = shownTab();
  if (tab) setShared("editor.places", { ...shared("editor.places"), [tab]: { dock: dock(), float: floating(), ...change } });
}

/** The slot the editor is open in now, whichever tab opened it: "float", "below", "right" or null. */
function openSlot(root) {
  if (shared("editor.open") === true) return "float";
  const below = findNode(root, "editor-below");
  if (below && !below.hidden) return "below";
  const panel = findNode(root, "panel");
  return panel && !panel.hidden && findNode(root, "panel-body")?.active === "editor" ? "right" : null;
}

/** Whether the editor is open somewhere other than the shown herdr tab's place, as after a tab switch. */
export function misplaced(root = layout()) {
  const at = openSlot(root), want = floating() ? "float" : dock();
  return at !== null && at !== want && (want !== "below" || findNode(root, "editor-below") !== null);
}

/** The panel on screen: "files", "changes", "editor" (docked or floating) or null. */
export function shownPanel(root = layout()) {
  if (openSlot(root)) return "editor";
  const panel = findNode(root, "panel");
  return panel && !panel.hidden ? findNode(root, "panel-body")?.active ?? null : null;
}

/** The docked size in px saved for a herdr tab, or null when it has none. */
const savedSize = (side, tab) => shared("editor.sizes")?.[tab]?.[side] ?? null;

/** Shows one panel, the editor wherever `tab` (default: the shown herdr tab) has it, and hides the others. */
export function showPanel(value, tab = shownTab()) {
  const root = layout(), editor = value === "editor", float = floating(tab);
  const below = editor && !float && dock(tab) === "below";
  const side = Boolean(value) && (!editor || (!float && !below));
  const open = editor && float;
  if ((shared("editor.open") === true) !== open) setShared("editor.open", open);
  if (side) {
    run("layout.select", { stack: "panel-body", child: value });
    const now = findNode(root, "panel")?.size?.px ?? 0;
    const px = editor ? savedSize("right", tab) ?? (openSlot(root) === "right" ? now : Math.max(now, EDITOR_PX)) : now;
    if (px !== now) run("layout.resize", { id: "panel", px });
  }
  if (below) {
    const px = savedSize("below", tab);
    if (px && px !== findNode(root, "editor-below")?.size?.px) run("layout.resize", { id: "editor-below", px });
  }
  run(side ? "layout.show" : "layout.hide", { id: "panel" });
  if (findNode(root, "editor-below")) run(below ? "layout.show" : "layout.hide", { id: "editor-below" });
}
