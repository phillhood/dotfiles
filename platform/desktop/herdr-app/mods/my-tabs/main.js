import { View, div, svg, image } from "gpui-kit";
import { Button, h_flex, Scrollbar, ScrollHandle } from "gpui-base";
import { spaces, panes, checking, run, openOverlay, theme, window, shared, setShared, layout, settings, nextCommand } from "herdr";
import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH, expanded, findNode, railWidth, sidebarMode, sidebarWidthKey, resizeSidebar, rememberWidth, toggleSidebar, hideSidebar, showSidebar } from "./sidebar.js";
import { misplaced, shownPanel, showPanel } from "./place.js";


// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();
const TAB_HEIGHT = 35;

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

// Black or white text, whichever reads better on a program's background.
function inkOn(hex) {
  const lin = v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  const [r, g, b] = [1, 3, 5].map(i => lin(parseInt(hex.slice(i, i + 2), 16)));
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? "#000000" : "#ffffff";
}

function mix(background, foreground, weight) {
  return "#" + [1, 3, 5].map(i => {
    const base = parseInt(background.slice(i, i + 2), 16);
    const ink = parseInt(foreground.slice(i, i + 2), 16);
    return Math.round(base + (ink - base) * weight).toString(16).padStart(2, "0");
  }).join("");
}

function savedPanels() {
  try {
    const panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    if (panels && typeof panels === "object" && !Array.isArray(panels)) return panels;
  } catch {}
  return {};
}

export default class Tabs extends View {
  init(_props, cx) {
    if (!checking()) cx.spawn(async (cx) => {
      for (;;) {
        const c = String(await nextCommand()).replace(/^my-tabs[.:]/, "");
        if (c === "editor") {
          this.choosePanel(spaces().find(p => p.active), shownPanel() === "editor" ? null : "editor", cx);
        }
        cx.notify();
      }
    });
    this.scroll = ScrollHandle.new();
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    this.widths = {};
    this.drag = null;
  }

  // Where each tab sits while one is dragged: the dragged tab follows the
  // pointer, the ones it has passed slide over by its width.
  dragLayout(shown) {
    const d = this.drag;
    if (!d?.started) return null;
    const ids = shown.map(tab => tab.id);
    const from = ids.indexOf(d.id);
    if (from < 0) return null;
    const w = ids.map(id => this.widths[id] ?? 0);
    const lefts = [];
    let x = 0;
    for (const v of w) { lefts.push(x); x += v; }
    const mine = w[from];
    const dx = Math.max(-lefts[from], Math.min(x - lefts[from] - mine, d.dx));
    const center = lefts[from] + dx + mine / 2;
    let target = from;
    for (let j = from + 1; j < ids.length; j++) if (center > lefts[j] + w[j] / 2) target = j;
    for (let j = from - 1; j >= 0; j--) if (center < lefts[j] + w[j] / 2) target = j;
    const home = target > from ? lefts[target] + w[target] - mine - lefts[from] : lefts[target] - lefts[from];
    const offsets = ids.map((id, j) => {
      if (j === from) return d.phase === "drag" ? dx : home;
      if (j > from && j <= target) return -mine;
      if (j < from && j >= target) return mine;
      return 0;
    });
    return { from, target, offsets };
  }

  dragMove(e, cx) {
    const d = this.drag;
    if (!d || d.phase !== "drag") return;
    if (e.pressed_button !== "left") { this.drag = null; cx.notify(); return; }
    const dx = (e.position.x - d.startX) / settings().zoom;
    if (!d.started && Math.abs(dx) < 4) return;
    d.started = true;
    d.dx = dx;
    cx.notify();
  }

  dragEnd(shown, cx) {
    const d = this.drag;
    if (!d || d.phase !== "drag") return;
    const placed = this.dragLayout(shown);
    if (!placed) {
      this.drag = null;
      if (!d.started) this.goTab(d.id);
      return;
    }
    d.phase = "settle";
    cx.notify();
    cx.timer.after(130, cx => {
      if (this.drag !== d) return;
      if (placed.target === placed.from) { this.drag = null; cx.notify(); return; }
      d.phase = "commit";
      d.target = placed.target;
      run("tab.move", { id: d.id, index: placed.target + 1 });
      cx.notify();
      cx.timer.after(600, cx => { if (this.drag === d) { this.drag = null; cx.notify(); } });
    });
  }

  savePanel(tab, value) {
    const panels = savedPanels();
    if (checking() || panels[tab] === value) return;
    localStorage.setItem("panels", JSON.stringify({ ...panels, [tab]: value }));
  }

  showPanel(value, cx) {
    const pending = { want: value };
    this.pending = pending;
    // The commands and a reset can both land before the next paint.
    cx.timer.after(1000, cx => {
      if (this.pending !== pending) return;
      this.pending = null;
      cx.notify();
    });
    showPanel(value);
  }

  choosePanel(space, value, cx) {
    const tab = space?.tabs.find(x => x.active)?.id;
    if (tab) this.savePanel(tab, value);
    if (value === "editor") setShared("editor.focus", Date.now());
    this.showPanel(value, cx);
  }

  syncSidebar(sidebar) {
    const previous = this.sidebarMode;
    const mode = this.sidebarMode = sidebarMode();
    if (!sidebar) return;

    const width = sidebar.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    // Only on a switch from rail, or while hidden: a visible sidebar being dragged narrow is the user's.
    if (mode === "hide" && !expanded(width) && (previous === "rail" || sidebar.hidden)) {
      if (previous === "rail" && !sidebar.hidden) hideSidebar();
      const remembered = shared(sidebarWidthKey());
      resizeSidebar(expanded(remembered) ? remembered : DEFAULT_SIDEBAR_WIDTH);
    } else if (mode === "rail" && previous === "hide" && sidebar.hidden) {
      if (expanded(width)) setShared(sidebarWidthKey(), width);
      resizeSidebar(railWidth());
      showSidebar();
    }
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) this.stepTab(e.delta_lines.y > 0 ? -1 : 1);
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    this.stepTab(e.delta.y > 0 ? -1 : 1);
  }

  shownTabs() { return spaces().find(s => s.active)?.tabs ?? []; }

  // The tab being switched to, until the app shows it.
  heading() {
    const g = this.going;
    return g && Date.now() - g.at < 300 && !this.shownTabs().find(tab => tab.id === g.tab)?.active ? g.tab : null;
  }

  // The panel a tab was last left with: "files", "changes", "editor" or null.
  panelOf(tab) {
    const stored = savedPanels()[tab];
    return this.enabled?.includes(stored) ? stored : null;
  }

  // Shows a tab with its own panel already in place, so its panes are laid out once.
  goTab(id) {
    if (!id) return;
    this.going = { tab: id, at: Date.now() };
    const want = this.panelOf(id);
    if (this.enabled && (want === "editor" || want !== shownPanel())) showPanel(want, id);
    run("tab.select", { id });
  }

  stepTab(by) {
    const heading = this.heading();
    const tabs = this.shownTabs().filter(tab => !tab.settled || tab.active);
    const at = tabs.findIndex(tab => heading ? tab.id === heading : tab.active);
    if (at >= 0 && tabs.length > 1) this.goTab(tabs[(at + by + tabs.length) % tabs.length].id);
  }

  // Each tab has its own panel. The first tab shown follows the saved layout
  // clicks. Only a tab switch restores a panel from the tab row's own store.
  syncPanel(space, root, enabled, cx) {
    const tab = space?.tabs.find(x => x.active)?.id;
    if (!tab || !findNode(root, "panel")) return;
    this.enabled = enabled;
    if (this.heading()) return;
    const now = shownPanel(root);
    const stored = savedPanels()[tab];
    if (tab !== this.tab) {
      const switching = this.tab !== undefined;
      this.tab = tab;
      this.pending = null;
      const want = this.panelOf(tab);
      if (switching && (want !== now || now === "editor")) {
        this.showPanel(want, cx);
        return;
      }
    }
    if (this.pending && this.pending.want !== now) return;
    if (now === "editor" && misplaced(root)) {
      this.showPanel("editor", cx);
      return;
    }
    this.pending = null;
    // Keep choices for panels available in a different composition.
    if (now !== null || typeof stored !== "string" || enabled.includes(stored)) {
      this.savePanel(tab, now);
    }
  }

  render(cx) {
    const t = theme();
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    if (this.drag?.phase === "commit" && shown.findIndex(tab => tab.id === this.drag.id) === this.drag.target) this.drag = null;
    const placed = this.dragLayout(shown);
    const sliding = placed && this.drag.phase !== "commit";
    const allPanes = panes();
    const root = layout(), sidebar = findNode(root, SIDEBAR.id), w = window();
    rememberWidth(root, sidebar);
    this.syncSidebar(sidebar);
    // With the sidebar gone the sheet would touch the window's edge: give it the same margin as on the right.
    const leftMargin = findNode(root, "sheet-left-margin");
    if (leftMargin && Boolean(leftMargin.hidden) === Boolean(sidebar?.hidden))
      run(sidebar?.hidden ? "layout.show" : "layout.hide", { id: "sheet-left-margin" });
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(0, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 0;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const enabled = [...new Set([...(shared("workspace.panels") ?? ["files", "changes"]), "editor"])];
    const windows = w?.platform === "windows";
    const rowWidth = (this.rowWidth ?? Infinity) / settings().zoom;
    const captions = w?.buttons ? 3 * (windows ? 28 : 22) + 2 * 8 + 16 : 0;
    const restore = sidebar?.hidden ? 28 : 0;
    const compact = rowWidth - Math.max(11, lightsPadding) - 12 - captions - restore - 34 < 90;
    const left = Math.max(compact ? 4 : 11, lightsPadding);
    const right = compact ? 4 : 12;
    const captionWidth = w?.buttons && compact ? 3 * 20 + 2 * 4 : captions;
    const tabRoom = rowWidth - left - right - restore - captionWidth - 34;
    // Keep room for the active tab before giving any of it to the panels.
    const panelWidths = (enabled.includes("files") ? 64 : 0) + (enabled.includes("changes") ? 86 : 0) + 72;
    const iconWidths = enabled.filter(panel => panel === "files" || panel === "changes" || panel === "editor").length * 32;
    const panelLabels = tabRoom >= 110 + panelWidths;
    const panelIcons = panelLabels || tabRoom >= 110 + iconWidths;
    const tabWidth = tabRoom - (panelLabels ? panelWidths : panelIcons ? iconWidths : 0);
    const narrowTab = tabWidth < 145;

    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, icon, label, action, round = false, size = round ? 22 : 28) => div().id(id).size(size).flex_none().flex().items_center().justify_center()
      .rounded(round ? size / 2 : 6).when(round, el => el.bg(t.raised)).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(label).tooltip(label).on_mouse_down("left", stop).on_click(action).child(icon);
    // A full-screen program that paints its own background (black, say) fills the sheet under the
    // active tab: the tab takes that color too, so it still reads as part of the sheet.
    const onSheet = allPanes.filter(p => p.tab === selected);
    const sheetColor = (onSheet.find(p => p.zoomed) ?? (onSheet.length === 1 ? onSheet[0] : null))?.program_background ?? null;
    const sheetInk = sheetColor && inkOn(sheetColor);
    const closeInk = sheetColor && mix(sheetColor, sheetInk, 0.78);
    const flat = !sheetColor && t.background?.toLowerCase() === t.chrome?.toLowerCase();
    const foot = side => svg(`mods/my-tabs/foot-${side}.svg`).size(9).absolute().bottom(0).text_color(sheetColor ?? t.background);
    const item = (c, i) => {
      const lead = allPanes.find(p => p.tab === c.id && p.program?.agent) ?? allPanes.find(p => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      const programSheet = c.active && sheetColor;
      const ink = c.active ? sheetInk ?? t.foreground : t.muted;
      const squeeze = c.active && narrowTab;
      const dragging = placed && i === placed.from;
      const tab = h_flex().id(`tab-${c.id}`).h(TAB_HEIGHT).px(squeeze ? 4 : 13).gap(squeeze ? 4 : 7).rounded_t(9).items_center().flex_none().text_size(12.5)
        .when(flat, el => el.border_t(2).border_color(c.active ? t.accent : "#00000000"))
        .when(c.active, el => el.bg(flat ? t.selected : sheetColor ?? t.background).when(!flat, tab => tab.font_medium())
          .when(Number.isFinite(tabWidth), tab => tab.max_w(Math.max(0, tabWidth - (compact || flat ? 0 : 18))).tooltip(name)))
        .when(!programSheet && !(c.active && flat), el => el.hover(s => s.bg(t.hover)))
        .when(Boolean(dragging) && !c.active, el => el.bg(t.hover))
        .text_color(ink)
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          if (e.click_count === 2) { this.drag = null; run("tab.rename", { id: c.id }); return; }
          this.drag = { id: c.id, startX: e.position.x, dx: 0, started: false, phase: "drag" };
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(div().flex_none().opacity(c.active ? 1 : 0.6)
          .child(program.tint ? svg(program.icon).size(14).text_color(ink) : image(program.icon).size(14))))
        .child(div().min_w(0).max_w(170).truncate().child(name))
        .when(!squeeze && Boolean(c.zoomed), el => el.child(svg("mods/pane/unzoom.svg").size(12).flex_none().text_color(t.accent)))
        .when(!squeeze && c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(!squeeze && (c.status === "blocked" || c.status === "done"), el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active && !squeeze, el => el.child(div().id(`close-${c.id}`).flex_none().size(18).mx(-3).rounded(4).flex().items_center().justify_center()
          .text_color(closeInk ?? t.dim).hover(s => s.text_color(ink).bg(mix(flat ? t.selected : sheetColor ?? t.background, ink, 0.16)))
          .accessibility_label("Close tab").tooltip("Close tab")
          .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
      return h_flex().id(`tab-slot-${c.id}`).relative().h(TAB_HEIGHT).items_start().flex_none()
        .left(placed?.offsets[i] ?? 0)
        .when(Boolean(sliding) && (!dragging || this.drag.phase === "settle"), el => el.transition("left", { duration: 120, easing: "ease-out" }))
        .when(c.active && !compact && !flat, el => el.px(9))
        .on_size_change(({ width }, cx) => {
          this.widths[c.id] = width / settings().zoom;
          // A rename or status dot on this or an earlier tab can push the active one out.
          if (i <= active) { this.scroll.scroll_to_item(active); cx.notify(); }
        })
        .child(tab)
        .when(c.active && !compact && !flat, el => el.child(foot("left").left(0)))
        .when(c.active && !compact && !flat, el => el.child(foot("right").right(0)));
    };
    this.syncPanel(space, root, enabled, cx);
    const showing = shownPanel(root);
    const panelButton = (id, label, icon) => {
      const on = showing === id;
      return h_flex().id(`panel-${id}`).h(28).px(9).gap(6).flex_none().items_center().rounded(7)
        .accessibility_label(label).when(!panelLabels, el => el.tooltip(label))
        .text_size(12.5).when(on, el => el.bg(t.selected)).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click((_e, cx) => this.choosePanel(space, on ? null : id, cx)).child(svg(icon).size(14)).when(panelLabels, el => el.child(label));
    };
    const windowIcon = name => svg(`mods/tabs/win-${name}.svg`).size(windows && !compact ? 16 : 14);
    const captionSize = compact ? 20 : windows ? 28 : 22;
    return h_flex().id("sheet-tab-row").relative().size_full().min_w(0).pl(left).pr(right)
      .on_size_change(({ width }, cx) => {
        if (width === this.rowWidth) return;
        this.rowWidth = width;
        cx.notify();
      })
      .on_window_mouse_move((e, cx) => this.dragMove(e, cx))
      .on_window_mouse_up("left", (_e, cx) => this.dragEnd(shown, cx))
      .when(Boolean(placed), el => el.cursor_grabbing())
      .on_scroll_wheel(e => this.wheel(e))
      .when(Boolean(sidebar?.hidden), el => el.child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()
        .child(Button.new("restore-sidebar").size(28).flex_none().flex().items_center().justify_center().rounded(6)
          .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).focus(s => s.bg(t.selected))
          .accessibility_label("Show sidebar").tooltip("Show sidebar").on_mouse_down("left", stop)
          .on_click(toggleSidebar).child(svg("mods/workspace-chrome/sidebar.svg").size(15)))))
      .child(div().relative().flex_initial().min_w(0).h_full()
        .child(h_flex().id("tab-scroll").h_full().items_end().overflow_x_scroll().track_scroll(this.scroll)
          .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
          .children(shown.map(item)))
        .when(shown.length > 0, el => el.child(Scrollbar.horizontal("tab-scroll").viewport_from_layout().absolute().top(6).left(0).right(0).h(9))))
      .child(div().h(TAB_HEIGHT).self_end().flex_none().flex().items_center().ml(6)
        .child(button("tab-new", svg("mods/workspace-chrome/plus.svg").size(15), "New tab", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }))))
      .child(div().flex_1())
      .child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()
        .when(panelIcons && enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
        .when(panelIcons && enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
        .when(panelIcons, el => el.child(panelButton("editor", "Editor", "mods/editor/icons/code.svg")))
        .when(w?.buttons, el => el.child(h_flex().ml(compact ? 0 : 16).gap(compact ? 4 : 8).flex_none()
          .child(button("minimize", windowIcon("min"), "Minimize", () => run("window.minimize"), !windows, captionSize))
          .child(button("maximize", windowIcon(w.maximized ? "restore" : "max"), w.maximized ? "Restore" : "Maximize", () => run("window.maximize"), !windows, captionSize))
          .child(button("close-window", windowIcon("close"), "Close window", () => run("window.close"), !windows, captionSize)))));
  }
}
