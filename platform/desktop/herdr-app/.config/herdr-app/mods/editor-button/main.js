import { View, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { run, theme, layout, nextCommand } from "herdr";

const PANEL_PX = 760;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

function panelState() {
  const root = layout();
  const panel = find(root, "panel"), body = find(root, "panel-body");
  return { panel, on: Boolean(panel && !panel.hidden && body?.active === "editor") };
}

function toggle() {
  const { panel, on } = panelState();
  if (!panel) return;
  if (on) return run("layout.hide", { id: "panel" });
  run("layout.select", { stack: "panel-body", child: "editor" });
  if ((panel.size?.px ?? 0) < PANEL_PX) run("layout.resize", { id: "panel", px: PANEL_PX });
  run("layout.show", { id: "panel" });
}

export default class EditorButton extends View {
  init(_props, cx) {
    cx.spawn(async (cx) => {
      for (;;) {
        const c = String(await nextCommand()).replace(/^editor-button[.:]/, "");
        if (c === "toggle") toggle();
        cx.notify();
      }
    });
  }

  render() {
    const t = theme();
    const { on } = panelState();
    return h_flex().size_full().pr(10).items_center().justify_end().bg(t.chrome).border_b(1).border_color(t.border)
      .child(h_flex().id("panel-editor").h(26).px(8).gap(5).flex_none().items_center().rounded(6).cursor_pointer()
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover))
        .on_click(() => toggle())
        .child(svg("mods/editor/icons/code.svg").size(14))
        .child("Editor"));
  }
}
