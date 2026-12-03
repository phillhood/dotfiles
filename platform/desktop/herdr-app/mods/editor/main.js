import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, InputState, Input, TextView, Popup } from "gpui-base";
import { kindOf, imagePreview, pdfPreview, sweep, formatBytes } from "./preview.js";
import { fileIcon, folderIcon, loadIconTheme, showArrows } from "./icons.js";
import { spaces, panes, props, theme, settings, watchFolder, nextCommand, exec, readTextFile, home, layout } from "herdr";
import * as fsx from "./fsops.js";
import { fuzzy } from "./fuzzy.js";

const ICON = (n) => `mods/editor/icons/${n}.svg`;
const LANG = {
  ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", cjs: "js",
  toml: "yaml", yml: "yaml", lock: "yaml", ini: "yaml", cfg: "yaml", conf: "bash", env: "bash",
  jsonc: "json", json5: "json", webmanifest: "json",
  svelte: "html", vue: "html", htm: "html", xhtml: "html", svg: "xml", plist: "xml", xaml: "xml", csproj: "xml",
  sh: "bash", zsh: "bash", fish: "bash", ksh: "bash", nix: "bash", dockerfile: "bash", containerfile: "bash",
  kt: "java", kts: "java", cs: "java", swift: "java", dart: "java", groovy: "java", gradle: "java",
  zig: "rust", h: "c", hpp: "cpp", cc: "cpp", cxx: "cpp", hh: "cpp", scss: "css", sass: "css", less: "css",
  mk: "make", rake: "ruby", gemspec: "ruby", psql: "sql",
};
const NAMES = {
  makefile: "make", gnumakefile: "make", dockerfile: "bash", containerfile: "bash", justfile: "make",
  ".bashrc": "bash", ".zshrc": "bash", ".zprofile": "bash", ".profile": "bash", ".bash_profile": "bash", ".zshenv": "bash",
  ".env": "bash", ".gitignore": "bash", ".dockerignore": "bash", ".editorconfig": "yaml", ".gitconfig": "yaml",
  gemfile: "ruby", rakefile: "ruby", "cargo.lock": "yaml",
};
const EXPLORER_MIN = 160, EXPLORER_MAX = 700, EXPLORER_DEFAULT = 250;
const copies = new Set();
let activeCopy = null;

const base = (rel) => rel.slice(rel.lastIndexOf("/") + 1);
const parent = (rel) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
const join = (dir, name) => (dir ? `${dir}/${name}` : name);
const under = (rel, dir) => rel === dir || rel.startsWith(dir + "/");
const langOf = (rel) => {
  const name = base(rel).toLowerCase();
  if (NAMES[name]) return NAMES[name];
  if (name.startsWith(".env.")) return "bash";
  if (name.startsWith("dockerfile.") || name.endsWith(".dockerfile")) return "bash";
  const ext = name.includes(".") ? name.split(".").pop() : name;
  return LANG[ext] ?? ext;
};

function editorVisible(node, shown = true) {
  if (!node || node.hidden) return false;
  if (node.content?.mod === "editor") return shown;
  const kids = node.children ?? [];
  if (node.type === "stack") {
    const active = node.active ?? kids[0]?.id;
    return kids.some((k) => editorVisible(k, shown && k.id === active));
  }
  return kids.some((k) => editorVisible(k, shown));
}

function guessFolder(space) {
  const tabIds = new Set(space.tabs.map((t) => t.id));
  const active = space.tabs.find((t) => t.active)?.id;
  const ps = panes().filter((p) => tabIds.has(p.tab) && p.cwd);
  return (ps.find((p) => p.tab === active) ?? ps[0])?.cwd || space.folder || home();
}

export default class EditorMod extends View {
  init(_props, cx) {
    copies.add(this);
    activeCopy ??= this;
    const p = props() ?? {};
    this.follow = p.follow === true;
    this.fixedFolder = p.folder ?? null;
    this.spaceId = this.follow ? null : spaces().find((s) => s.active)?.id ?? null;
    this.ws = new Map();
    this.showExplorer = true;
    this.quick = null;
    this.prompt = null;
    this.menu = null;
    this.confirm = null;
    this.message = null;
    this.selected = null;
    this.handle = cx.focus_handle();
    this.qInput = InputState.new({ placeholder: "Go to file…" });
    this.qInput.on("change", (_e, cx) => this.updateQuick(cx));
    this.qInput.on("submit", (_e, cx) => this.pickQuick(cx));
    this.nameInput = InputState.new({ placeholder: "Name" });
    this.nameInput.on("submit", (_e, cx) => this.commitName(cx));
    this.nameInput.on("blur", (_e, cx) => this.finishPrompt(cx));
    this.inner = false;
    this.bodySize = null;
    this.drag = null;
    this.explorerW = EXPLORER_DEFAULT;
    try { this.explorerW = Math.min(EXPLORER_MAX, Math.max(EXPLORER_MIN, Number(localStorage.getItem("explorerW")) || EXPLORER_DEFAULT)); } catch {}
    sweep();
    cx.spawn(async (cx) => { await loadIconTheme(); cx.notify(); });
    this.trackFocus(this.qInput);
    this.trackFocus(this.nameInput);
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        this.command(String(c).replace(/^editor[.:]/, ""), cx);
        cx.notify();
      }
    });
    cx.timer.every(10000, (cx) => {
      const w = this.current(cx);
      if (!w?.root) return;
      if (this.visible()) this.refresh(w, cx);
      else w.stale = true;
    });
    this.shownFocus = false;
    cx.timer.every(30, (cx) => {
      if (this.shownFocus && !(this.inner || this.handle.is_focused())) cx.notify();
    });
  }

  async close() {
    copies.delete(this);
    if (activeCopy === this) activeCopy = [...copies][0] ?? null;
    for (const w of this.ws.values()) for (const tab of w.tabs) tab.state?.release();
  }

  claim() { activeCopy = this; }

  visible() {
    return this.fixedFolder !== null || !this.follow ? true : editorVisible(layout());
  }

  trackFocus(state) {
    state.on("focus", (_e, cx) => { this.claim(); this.inner = true; cx.notify(); });
    state.on("blur", (_e, cx) => { this.inner = false; cx.notify(); });
  }

  focusChrome(cx) {
    this.claim();
    if (this.prompt) this.finishPrompt(cx);
    if (this.quick) return;
    this.handle.focus();
    cx.notify();
  }

  finishPrompt(cx) {
    const p = this.prompt;
    if (!p) return;
    const name = this.nameInput.value().trim().replace(/^\/+|\/+$/g, "");
    const valid = name && !name.split("/").some((s) => s === ".." || s === ".");
    if (valid && !(p.kind === "rename" && join(p.dir, name) === p.rel)) return this.commitName(cx);
    this.prompt = null;
    cx.notify();
  }

  space() {
    const all = spaces();
    if (!this.follow) return all.find((s) => s.id === this.spaceId) ?? all.find((s) => s.active);
    return all.find((s) => s.active);
  }

  current(cx) {
    const space = this.space();
    if (!space) return null;
    let w = this.ws.get(space.id);
    if (!w) {
      w = { root: null, on: space.machine ?? null, error: null, entries: new Map(), expanded: new Set(), pending: new Set(), marks: { files: {}, dirs: {}, ignored: new Set() }, tabs: [], active: -1, files: null, filesAt: 0, loading: false, watching: false };
      this.ws.set(space.id, w);
      cx.spawn(async (cx) => {
        try {
          const folder = this.fixedFolder ?? guessFolder(space);
          w.root = (await fsx.gitTop(folder, w.on)) ?? folder;
          await this.refresh(w, cx);
        } catch (e) { w.error = String(e); }
        cx.notify();
      });
    }
    return w;
  }

  abs(w, rel) { return `${w.root}/${rel}`; }

  async refresh(w, cx) {
    if (w.loading || !w.root) return;
    w.loading = true;
    try {
      for (const rel of ["", ...w.expanded]) {
        try { w.entries.set(rel, await fsx.listDir(rel ? this.abs(w, rel) : w.root, w.on)); }
        catch (e) { if (rel) { w.expanded.delete(rel); w.entries.delete(rel); } else throw e; }
      }
      w.marks = await fsx.gitMarks(w.root, w.on);
      w.error = null;
      this.watch(w, cx);
    } catch (e) { w.error = String(e); }
    finally { w.loading = false; cx.notify(); }
  }

  watch(w, cx) {
    if (w.on || w.watching) return;
    w.watching = true;
    cx.spawn(async (cx) => {
      try {
        while (copies.has(this)) {
          const paths = await watchFolder(w.root);
          if (!this.visible()) { w.stale = true; continue; }
          const all = paths.includes(w.root);
          await this.refresh(w, cx);
          for (const tab of w.tabs) if (all || paths.includes(this.abs(w, tab.rel))) await this.checkDisk(w, tab, cx);
          cx.notify();
        }
      } catch { w.watching = false; }
    });
  }

  async checkDisk(w, tab, cx) {
    if (tab.kind === "image" || tab.kind === "pdf") { if (cx) this.loadPreview(w, tab, cx); return; }
    if (!tab.state) return;
    const disk = await readTextFile(this.abs(w, tab.rel), { on: w.on }).catch(() => undefined);
    if (disk === undefined) return;
    if (disk === null) { tab.gone = true; return; }
    tab.gone = false;
    if (disk === tab.disk) return;
    if (tab.dirty) { tab.conflict = true; return; }
    tab.disk = disk;
    tab.state.set_value(disk);
  }

  toggleDir(w, rel, cx) {
    if (w.expanded.has(rel)) {
      for (const d of [...w.expanded]) if (under(d, rel)) w.expanded.delete(d);
      cx.notify();
      return;
    }
    this.expand(w, rel, cx);
  }

  expand(w, rel, cx) {
    w.expanded.add(rel);
    if (w.entries.has(rel) || w.pending.has(rel)) return cx.notify();
    w.pending.add(rel);
    cx.spawn(async (cx) => {
      try { w.entries.set(rel, await fsx.listDir(this.abs(w, rel), w.on)); }
      catch (e) { this.message = String(e); w.expanded.delete(rel); }
      finally { w.pending.delete(rel); cx.notify(); }
    });
  }

  reveal(w, rel, cx) {
    const parts = rel.split("/");
    for (let i = 1; i < parts.length; i++) {
      const d = parts.slice(0, i).join("/");
      if (!w.expanded.has(d)) this.expand(w, d, cx);
    }
    this.selected = rel;
  }

  open(w, rel, cx) {
    this.selected = rel;
    const i = w.tabs.findIndex((t) => t.rel === rel);
    if (i >= 0) { w.active = i; return cx.notify(); }
    const kind = kindOf(rel);
    const tab = { rel, kind, mode: kind === "markdown" ? "preview" : "source", preview: null, state: null, disk: null, dirty: false, error: null, conflict: false, gone: false };
    w.tabs.push(tab);
    w.active = w.tabs.length - 1;
    cx.notify();
    if (kind === "image" || kind === "pdf") return this.loadPreview(w, tab, cx);
    cx.spawn(async (cx) => {
      try {
        const text = await fsx.readFile(this.abs(w, rel), w.on);
        const t = theme(), s = settings();
        tab.disk = text;
        tab.state = EditorState.new({
          language: langOf(rel), value: text, readonly: Boolean(w.on),
          font_family: s.font_family ?? s.font, font_size: 13,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6, boolean: t.ansi1, operator: t.ansi6 },
        });
        tab.state.on("change", (_e, cx) => {
          const dirty = tab.state.value() !== tab.disk;
          if (dirty !== tab.dirty) { tab.dirty = dirty; cx.notify(); }
        });
        this.trackFocus(tab.state);
      } catch (e) {
        tab.error = String(e).includes("Binary") ? "Binary file: can't edit here" : `Can't open: ${String(e).replace(/^Error: /, "")}`;
      }
      cx.notify();
    });
  }

  loadPreview(w, tab, cx) {
    if (w.on) { tab.error = "Previews work for files on this computer only"; return cx.notify(); }
    cx.spawn(async (cx) => {
      try {
        const abs = this.abs(w, tab.rel);
        tab.preview = tab.kind === "pdf" ? await pdfPreview(abs) : await imagePreview(abs);
        tab.error = null;
      } catch (e) { tab.error = `Can't preview: ${String(e).replace(/^Error: /, "")}`; }
      cx.notify();
    });
  }

  closeTab(w, i, force, cx) {
    const tab = w.tabs[i];
    if (!tab) return;
    if (tab.dirty && !force) { w.active = i; this.confirm = { kind: "close", rel: tab.rel }; return cx.notify(); }
    if (this.confirm?.rel === tab.rel) this.confirm = null;
    tab.state?.release();
    w.tabs.splice(i, 1);
    if (w.active >= w.tabs.length) w.active = w.tabs.length - 1;
    else if (w.active > i) w.active -= 1;
    cx.notify();
  }

  async save(w, tab, cx) {
    if (!tab?.state || w.on) return false;
    const value = tab.state.value();
    try {
      await fsx.writeFile(this.abs(w, tab.rel), value, tab.gone ? null : tab.disk);
      Object.assign(tab, { disk: value, dirty: false, conflict: false, gone: false });
      this.message = `Saved ${base(tab.rel)}`;
      w.marks = await fsx.gitMarks(w.root, w.on);
      return true;
    } catch (e) {
      tab.conflict = true;
      this.message = "The file changed on disk since it was opened";
      return false;
    } finally { cx.notify(); }
  }

  async overwrite(w, tab, cx) {
    const value = tab.state.value();
    const cur = await readTextFile(this.abs(w, tab.rel)).catch(() => null);
    try {
      await fsx.writeFile(this.abs(w, tab.rel), value, cur);
      Object.assign(tab, { disk: value, dirty: false, conflict: false, gone: false });
      this.message = `Saved ${base(tab.rel)}`;
    } catch (e) { this.message = `Save failed: ${e}`; }
    cx.notify();
  }

  async reload(w, tab, cx) {
    try {
      const disk = await fsx.readFile(this.abs(w, tab.rel), w.on);
      tab.disk = disk;
      tab.state.set_value(disk);
      Object.assign(tab, { dirty: false, conflict: false, gone: false });
    } catch (e) { this.message = String(e); }
    cx.notify();
  }

  command(c, cx) {
    if (c === "focus") { this.claim(); this.handle.focus(); return; }
    if (activeCopy && activeCopy !== this && copies.has(activeCopy)) return;
    const w = this.current(cx);
    if (!w?.root) return;
    const tab = w.tabs[w.active];
    if (c === "save") cx.spawn(async (cx) => { await this.save(w, tab, cx); });
    else if (c === "quick") this.quick ? this.closeQuick(cx) : this.openQuick(w, cx);
    else if (c === "close") this.closeTab(w, w.active, false, cx);
    else if (c === "explorer") this.showExplorer = !this.showExplorer;
    else if (c === "new") this.startPrompt(w, "new-file", this.targetDir(w));
    else if (c === "vscode") this.openVSCode(w, tab?.rel, cx);
    else if (c === "preview") this.togglePreview(tab);
    else if (c.startsWith("open:")) {
      let rel = c.slice(5);
      if (rel.startsWith(w.root + "/")) rel = rel.slice(w.root.length + 1);
      if (rel && !rel.startsWith("/")) { this.reveal(w, rel, cx); this.open(w, rel, cx); }
    }
  }

  togglePreview(tab) {
    if (tab && (tab.kind === "markdown" || tab.kind === "html") && tab.state) tab.mode = tab.mode === "preview" ? "source" : "preview";
  }

  targetDir(w) {
    const s = this.selected;
    if (!s) return "";
    const isDir = (w.entries.get(parent(s)) ?? []).find((e) => e.name === base(s))?.dir;
    return isDir ? s : parent(s);
  }

  openQuick(w, cx) {
    this.quick = { results: [], sel: 0 };
    this.qInput.set_value("");
    this.qInput.focus();
    if (w.files && Date.now() - w.filesAt < 30000) return this.updateQuick(cx);
    cx.spawn(async (cx) => {
      try { w.files = await fsx.allFiles(w.root, w.on); w.filesAt = Date.now(); }
      catch (e) { this.message = `Can't list files: ${e}`; w.files = []; }
      this.updateQuick(cx);
    });
  }

  updateQuick(cx) {
    if (!this.quick) return;
    const w = this.current(cx);
    this.quick.results = fuzzy(w?.files ?? [], this.qInput.value());
    this.quick.sel = 0;
    cx.notify();
  }

  pickQuick(cx) {
    const w = this.current(cx);
    const rel = this.quick?.results[this.quick.sel];
    this.closeQuick(cx);
    if (w && rel) { this.reveal(w, rel, cx); this.open(w, rel, cx); }
  }

  closeQuick(cx) {
    this.quick = null;
    this.handle.focus();
    cx.notify();
  }

  startPrompt(w, kind, dir, rel = null) {
    this.menu = null;
    this.confirm = null;
    this.prompt = { kind, dir, rel };
    if (dir && !w.expanded.has(dir)) w.expanded.add(dir);
    this.nameInput.set_value(kind === "rename" ? base(rel) : "");
    this.nameInput.focus();
  }

  commitName(cx) {
    const w = this.current(cx), p = this.prompt;
    if (!w || !p) return;
    const name = this.nameInput.value().trim().replace(/^\/+|\/+$/g, "");
    if (!name || name.split("/").some((s) => s === ".." || s === ".")) { this.message = "Enter a valid name"; return cx.notify(); }
    const target = join(p.dir, name);
    this.prompt = null;
    this.handle.focus();
    cx.spawn(async (cx) => {
      try {
        if (p.kind === "new-file") { await fsx.newFile(this.abs(w, target)); await this.refresh(w, cx); this.reveal(w, target, cx); this.open(w, target, cx); }
        else if (p.kind === "new-folder") { await fsx.newFolder(this.abs(w, target)); w.expanded.add(target); this.selected = target; }
        else if (p.kind === "rename" && target !== p.rel) {
          await fsx.rename(this.abs(w, p.rel), this.abs(w, target));
          for (const tab of w.tabs) if (under(tab.rel, p.rel)) tab.rel = target + tab.rel.slice(p.rel.length);
          for (const d of [...w.expanded]) if (under(d, p.rel)) { w.expanded.delete(d); w.expanded.add(target + d.slice(p.rel.length)); }
          this.selected = target;
        }
        w.files = null;
        await this.refresh(w, cx);
      } catch (e) { this.message = String(e).replace(/^Error: /, ""); }
      cx.notify();
    });
    cx.notify();
  }

  trash(w, rel, cx) {
    this.confirm = null;
    cx.spawn(async (cx) => {
      try {
        await fsx.trash(this.abs(w, rel));
        for (let i = w.tabs.length - 1; i >= 0; i--) {
          const tab = w.tabs[i];
          if (!under(tab.rel, rel)) continue;
          if (tab.dirty) tab.gone = true; else this.closeTab(w, i, true, cx);
        }
        for (const d of [...w.expanded]) if (under(d, rel)) w.expanded.delete(d);
        if (this.selected && under(this.selected, rel)) this.selected = null;
        this.message = `Moved ${base(rel)} to the trash`;
        w.files = null;
        await this.refresh(w, cx);
      } catch (e) { this.message = String(e).replace(/^Error: /, ""); }
      cx.notify();
    });
  }

  openVSCode(w, rel, cx) {
    if (w.on) { this.message = "VS Code opens local folders only"; return cx.notify(); }
    const args = rel ? [w.root, "-g", this.abs(w, rel)] : [w.root];
    cx.spawn(async (cx) => {
      const r = await exec("code", args).catch((e) => ({ code: 1, stderr: String(e) }));
      this.message = r.code === 0 ? "Opened in VS Code" : `VS Code: ${r.stderr.trim() || "could not start"}`;
      cx.notify();
    });
  }

  markColor(t, mark) {
    return mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : mark === "M" ? t.ansi3 : null;
  }

  endDrag() {
    if (!this.drag) return;
    this.drag = null;
    try { localStorage.setItem("explorerW", String(this.explorerW)); } catch {}
  }

  iconButton(t, id, icon, tip, onClick) {
    return div().id(id).size(22).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
      .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip)
      .on_click((_e, cx) => { this.claim(); onClick(cx); cx.notify(); })
      .child(svg(ICON(icon)).size(14));
  }

  textButton(t, id, label, onClick, primary = false) {
    return div().id(id).px(8).h(22).flex().items_center().rounded(5).cursor_pointer().text_size(12)
      .when(primary, (el) => el.bg(t.accent).text_color(t.accent_foreground))
      .when(!primary, (el) => el.bg(t.raised).text_color(t.foreground).hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => { this.claim(); onClick(cx); cx.notify(); })
      .child(label);
  }

  nameRow(t, depth, icon) {
    return h_flex().id("name-row").h(26).flex_none().pl(10 + depth * 14).pr(6).gap(6).items_center()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_key_down((e, cx) => { if (e.keystroke === "escape") { this.prompt = null; this.handle.focus(); cx.notify(); } })
      .when(showArrows(), (el) => el.child(div().w(12).flex_none()))
      .child(image(icon === "folder" ? folderIcon("") : fileIcon(this.nameInput.value() || "")).size(18).flex_none())
      .child(div().flex_1().min_w(0).h(22).px(6).flex().items_center().rounded(4).bg(t.input).border_1().border_color(t.accent).child(Input.new(this.nameInput)));
  }

  contextMenu(t, w) {
    const { rel, dir, x, y } = this.menu;
    const groups = [
      dir
        ? [["plus", "New File", () => this.startPrompt(w, "new-file", rel)], ["folder-plus", "New Folder", () => this.startPrompt(w, "new-folder", rel)]]
        : [["file", "Open", (cx) => this.open(w, rel, cx)]],
      [["pencil", "Rename", () => this.startPrompt(w, "rename", parent(rel), rel)], !w.on && ["external", "Open in VS Code", (cx) => this.openVSCode(w, dir ? null : rel, cx)]],
      [["trash", "Delete", () => { this.menu = { rel, dir, x, y, confirm: true }; }, true]],
    ].map((g) => g.filter(Boolean));
    if (this.menu.confirm) {
      const btn = (id, label, danger, fn) => div().id(id).px(10).h(24).flex().items_center().rounded(5).cursor_pointer().text_size(12)
        .when(danger, (el) => el.bg(t.ansi1).text_color(t.background))
        .when(!danger, (el) => el.bg(t.raised).text_color(t.foreground).hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => { cx.stop_propagation(); this.claim(); this.menu = null; fn(cx); cx.notify(); })
        .child(label);
      const box = v_flex().id("ctx-menu").flex_none().p(10).gap(8).rounded(8).bg(t.popover).border_1().border_color(t.border).shadow_lg().text_size(12.5)
        .on_mouse_down_out((e, cx) => { if (e.button === "left") { this.menu = null; cx.notify(); } })
        .child(div().whitespace_nowrap().text_color(t.foreground).child(`Delete ${base(rel)}?`))
        .child(h_flex().gap(6).justify_end()
          .child(btn("ctx-cancel", "Cancel", false, () => {}))
          .child(btn("ctx-delete", "Delete", true, (cx) => this.trash(w, rel, cx))));
      return div().absolute().left(x).top(y).child(Popup.new("ctx", div().size(0)).anchor("top_left").content(box));
    }
    const item = ([icon, label, fn, danger], key) => h_flex().id(`ctx-${key}`).h(26).px(8).gap(8).items_center().rounded(5).cursor_pointer()
      .text_color(danger ? t.ansi1 : t.foreground).hover((s) => s.bg(danger ? t.raised : t.selected))
      .on_click((_e, cx) => { cx.stop_propagation(); this.claim(); this.menu = null; fn(cx); cx.notify(); })
      .child(svg(ICON(icon)).size(14).flex_none().text_color(danger ? t.ansi1 : t.muted))
      .child(div().pr(6).whitespace_nowrap().child(label));
    const kids = groups.flatMap((g, gi) => [...(gi ? [div().h(1).mx(4).my(3).bg(t.border)] : []), ...g.map((it, i) => item(it, `${gi}-${i}`))]);
    const content = v_flex().id("ctx-menu").flex_none().p(4).gap(1).rounded(8).bg(t.popover).border_1().border_color(t.border).shadow_lg().text_size(12.5)
      .on_mouse_down_out((e, cx) => { if (e.button === "left") { this.menu = null; cx.notify(); } })
      .children(kids);
    return div().absolute().left(x).top(y).child(Popup.new("ctx", div().size(0)).anchor("top_left").content(content));
  }

  rows(t, w, prefix, depth, out) {
    if (depth > 30 || out.length > 4000) return out;
    if (this.prompt && this.prompt.kind !== "rename" && this.prompt.dir === prefix) out.push(this.nameRow(t, depth, this.prompt.kind === "new-folder" ? "folder" : "file"));
    const tab = w.tabs[w.active];
    for (const e of w.entries.get(prefix) ?? []) {
      const rel = join(prefix, e.name);
      if (this.prompt?.kind === "rename" && this.prompt.rel === rel) { out.push(this.nameRow(t, depth, e.dir ? "folder" : "file")); continue; }
      const open = w.expanded.has(rel);
      const mark = e.dir ? w.marks.dirs[rel] : w.marks.files[rel];
      const color = this.markColor(t, mark) ?? (fsx.isIgnored(w.marks, rel) ? t.dim : null);
      const sel = this.selected === rel || (!e.dir && tab?.rel === rel);
      out.push(h_flex().id(`row-${rel}`).relative().h(24).flex_none().pl(10 + depth * 14).pr(8).gap(6).items_center().cursor_pointer()
        .when(sel, (el) => el.bg(t.selected))
        .when(!sel, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => { this.claim(); this.menu = null; this.selected = rel; e.dir ? this.toggleDir(w, rel, cx) : this.open(w, rel, cx); cx.notify(); })
        .on_mouse_down("right", (ev, cx) => { this.claim(); this.selected = rel; this.menu = { rel, dir: e.dir, x: ev.local_position?.x ?? 24, y: ev.local_position?.y ?? 24 }; cx.notify(); })
        .when(showArrows(), (el) => el.child(e.dir ? svg(ICON(`chevron-${open ? "down" : "right"}`)).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none()))
        .child(image(e.dir ? folderIcon(e.name, open) : fileIcon(e.name)).size(18).flex_none())
        .child(div().flex_1().min_w(0).truncate().text_color(color ?? t.foreground).child(e.name))
        .when(Boolean(mark) && !e.dir, (el) => el.child(div().flex_none().text_size(11).text_color(color).child(mark)))
        .when(Boolean(mark) && e.dir, (el) => el.child(div().flex_none().size(6).rounded(3).bg(color)))
        .when(this.menu?.rel === rel, (el) => el.child(this.contextMenu(t, w))));
      if (e.dir && open) this.rows(t, w, rel, depth + 1, out);
    }
    return out;
  }

  explorer(t, w) {
    const rootName = w.root ? base(w.root) || w.root : "";
    return v_flex().id("explorer").w(this.explorerW).flex_none().h_full().min_h(0).bg(t.chrome).border_r(1).border_color(t.border).rounded_tl(9)
      .on_mouse_down("left", (_e, cx) => this.focusChrome(cx))
      .child(h_flex().h(34).flex_none().pl(12).pr(6).gap(2).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(11).font_semibold().text_color(t.dim).child("EXPLORER"))
        .when(!w.on, (el) => el
          .child(this.iconButton(t, "x-newfile", "plus", "New File", () => this.startPrompt(w, "new-file", this.targetDir(w))))
          .child(this.iconButton(t, "x-newfolder", "folder-plus", "New Folder", () => this.startPrompt(w, "new-folder", this.targetDir(w)))))
        .child(this.iconButton(t, "x-refresh", "refresh", "Refresh Explorer", (cx) => { w.files = null; cx.spawn(async (cx) => { await this.refresh(w, cx); }); }))
        .when(!w.on, (el) => el.child(this.iconButton(t, "x-vscode", "external", "Open in VS Code", (cx) => this.openVSCode(w, null, cx))))
        .child(this.iconButton(t, "x-hide", "panel-left-close", "Hide Explorer (Ctrl+B)", () => { this.showExplorer = false; })))
      .child(h_flex().h(24).flex_none().px(12).items_center().text_size(11).font_semibold().text_color(t.muted).child(div().truncate().child(rootName.toUpperCase())))
      .child(v_flex().id("tree").flex_1().min_h(0).overflow_y_scrollbar().pb(8).text_size(13)
        .children(this.rows(t, w, "", 0, []))
        .when(Boolean(w.error), (el) => el.child(div().p(10).text_size(12).text_color(t.ansi1).child(w.error)))
        .when(!w.error && !w.entries.get("")?.length, (el) => el.child(div().p(10).text_size(12).text_color(t.dim).child(w.root ? (w.loading ? "Loading…" : "Empty folder") : "Finding folder…"))));
  }

  tabStrip(t, w) {
    const names = w.tabs.map((x) => base(x.rel));
    return h_flex().id("tabs").h(34).flex_none().bg(t.chrome).border_b(1).border_color(t.border).overflow_x_scroll().rounded_tr(9)
      .when(!this.showExplorer, (el) => el.rounded_tl(9))
      .on_mouse_down("left", (_e, cx) => this.focusChrome(cx))
      .when(!this.showExplorer, (el) => el.child(div().pl(6).flex().items_center().child(this.iconButton(t, "show-explorer", "panel-left-open", "Show Explorer (Ctrl+B)", () => { this.showExplorer = true; }))))
      .children(w.tabs.map((tab, i) => {
        const on = i === w.active;
        const color = this.markColor(t, w.marks.files[tab.rel]) ?? (fsx.isIgnored(w.marks, tab.rel) ? t.dim : null);
        const dup = names.filter((n) => n === names[i]).length > 1;
        return h_flex().id(`tab-${i}`).relative().h_full().flex_none().pl(12).pr(6).gap(6).items_center().cursor_pointer().border_r(1).border_color(t.border)
          .when(on, (el) => el.bg(t.background).text_color(t.foreground).child(div().absolute().left(0).right(0).bottom(0).h(2).bg(t.accent)))
          .when(!on, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover)))
          .on_mouse_down("left", (_e, cx) => { this.claim(); w.active = i; this.selected = tab.rel; cx.notify(); })
          .on_mouse_down("middle", (_e, cx) => { this.claim(); this.closeTab(w, i, false, cx); })
          .child(image(fileIcon(names[i])).size(17).flex_none())
          .child(div().text_size(12.5).text_color(color ?? (on ? t.foreground : t.muted)).when(tab.gone, (el) => el.line_through()).child(names[i]))
          .when(dup, (el) => el.child(div().text_size(11).text_color(t.dim).child(parent(tab.rel) || "/")))
          .child(div().id(`tab-x-${i}`).size(18).flex().items_center().justify_center().rounded(4).hover((s) => s.bg(t.raised))
            .on_click((_e, cx) => { this.claim(); this.closeTab(w, i, false, cx); })
            .child(tab.dirty ? div().size(8).rounded(4).bg(t.foreground) : svg(ICON("x")).size(12).text_color(on ? t.muted : t.dim)));
      }))
      .child(div().flex_1())
      .map((el) => {
        const tab = w.tabs[w.active];
        if (!tab?.state || (tab.kind !== "markdown" && tab.kind !== "html")) return el;
        return el.child(div().flex_none().px(8).child(this.textButton(t, "toggle-preview", tab.mode === "preview" ? "Source" : "Preview", () => this.togglePreview(tab))));
      });
  }

  banner(t, w, tab) {
    if (!tab) return null;
    const bar = (text, buttons) => h_flex().flex_none().px(12).py(6).gap(8).items_center().bg(t.raised).border_b(1).border_color(t.border).text_size(12)
      .child(div().flex_1().min_w(0).child(text)).children(buttons);
    if (this.confirm?.kind === "close" && this.confirm.rel === tab.rel) {
      return bar(`Save changes to ${base(tab.rel)} before closing?`, [
        this.textButton(t, "c-save", "Save", (cx) => cx.spawn(async (cx) => { if (await this.save(w, tab, cx)) this.closeTab(w, w.tabs.indexOf(tab), true, cx); }), true),
        this.textButton(t, "c-discard", "Don't Save", (cx) => this.closeTab(w, w.tabs.indexOf(tab), true, cx)),
        this.textButton(t, "c-cancel", "Cancel", () => { this.confirm = null; }),
      ]);
    }
    if (tab.conflict) {
      return bar(`${base(tab.rel)} changed on disk.`, [
        this.textButton(t, "k-over", "Overwrite", (cx) => cx.spawn(async (cx) => this.overwrite(w, tab, cx)), true),
        this.textButton(t, "k-reload", "Reload from Disk", (cx) => cx.spawn(async (cx) => this.reload(w, tab, cx))),
      ]);
    }
    if (tab.gone) return bar(`${base(tab.rel)} was deleted on disk. Saving recreates it.`, []);
    if (w.on) return bar(`Read-only: ${w.on} is another machine.`, []);
    return null;
  }

  info(tab) {
    const p = tab.preview;
    if (tab.kind === "image") return p ? [p.width && `${p.width} × ${p.height}`, formatBytes(p.bytes)].filter(Boolean).join(" · ") : "image";
    if (tab.kind === "pdf") return p ? `${p.total} page${p.total === 1 ? "" : "s"} · ${formatBytes(p.bytes)}` : "pdf";
    if (tab.mode === "preview") return `${tab.kind} preview`;
    return langOf(tab.rel);
  }

  body(t, w, tab) {
    if (!w) return div();
    if (!tab) return this.emptyState(t);
    const note = (text, color) => div().flex_1().p(16).text_size(13).text_color(color).child(text);
    if (tab.error) return note(tab.error, t.ansi1);
    const avail = this.bodySize ?? { width: 700, height: 500 };
    if (tab.kind === "image") {
      const p = tab.preview;
      if (!p) return note("Loading…", t.dim);
      const maxW = Math.max(40, avail.width - 48), maxH = Math.max(40, avail.height - 48);
      const nw = p.width ?? maxW * 0.8, nh = p.height ?? maxH * 0.8;
      const scale = Math.min(1, maxW / nw, maxH / nh);
      return div().flex_1().min_h(0).flex().items_center().justify_center()
        .child(image(p.path).w(Math.round(nw * scale)).h(Math.round(nh * scale)));
    }
    if (tab.kind === "pdf") {
      const p = tab.preview;
      if (!p) return note("Rendering PDF…", t.dim);
      const pw = Math.min(p.width, Math.max(120, avail.width - 48));
      const ph = Math.round(pw * p.height / p.width);
      return v_flex().id("pdf-pages").flex_1().min_h(0).overflow_y_scrollbar().items_center().gap(12).p(16)
        .children(p.pages.map((page) => div().flex_none().w(pw).h(ph).bg("#ffffff").child(image(page).w(pw).h(ph))))
        .when(p.total > p.pages.length, (el) => el.child(div().text_size(12).text_color(t.dim).child(`Showing the first ${p.pages.length} of ${p.total} pages`)));
    }
    if (!tab.state) return note("Opening…", t.dim);
    if (tab.mode === "preview") {
      const view = tab.kind === "html" ? TextView.html(`html-${tab.rel}`, tab.state.value()) : TextView.markdown(`md-${tab.rel}`, tab.state.value());
      return div().flex_1().min_h(0).px(28).py(20).text_size(14).child(view.selectable(true).scrollable(true).size_full());
    }
    return Editor.new(tab.state).flex_1().min_h(0);
  }

  emptyState(t) {
    const line = (k, label) => h_flex().gap(16).child(div().w(140).text_right().text_color(t.dim).child(k)).child(div().text_color(t.muted).child(label));
    return v_flex().flex_1().items_center().justify_center().gap(8).text_size(13)
      .child(line("Ctrl+P", "Go to file"))
      .child(line("Ctrl+S", "Save"))
      .child(line("Ctrl+W", "Close tab"))
      .child(line("Ctrl+B", "Toggle explorer"))
      .child(line("Ctrl+N", "New file"))
      .child(line("Ctrl+Alt+O", "Open in VS Code"))
      .child(line("Right-click", "File actions"));
  }

  quickBox(t, w) {
    const q = this.quick;
    return h_flex().absolute().top(8).left(0).right(0).justify_center()
      .child(v_flex().id("quick").w(560).max_h(420).rounded(8).bg(t.popover).border_1().border_color(t.border).shadow_lg().p(6).gap(4)
        .on_key_down((e, cx) => {
          const k = e.keystroke;
          if (k === "escape") { this.closeQuick(cx); cx.stop_propagation(); }
          else if (k === "down" || k === "ctrl-n") { q.sel = Math.min(q.results.length - 1, q.sel + 1); cx.notify(); cx.stop_propagation(); }
          else if (k === "up") { q.sel = Math.max(0, q.sel - 1); cx.notify(); cx.stop_propagation(); }
        })
        .child(div().h(30).px(8).flex().items_center().rounded(6).bg(t.input).border_1().border_color(t.accent).child(Input.new(this.qInput)))
        .child(v_flex().id("quick-list").max_h(360).overflow_y_scrollbar()
          .children(q.results.map((rel, i) => h_flex().id(`q-${i}`).h(26).flex_none().px(8).gap(8).items_center().rounded(5).cursor_pointer()
            .when(i === q.sel, (el) => el.bg(t.selected))
            .when(i !== q.sel, (el) => el.hover((s) => s.bg(t.hover)))
            .on_click((_e, cx) => { q.sel = i; this.pickQuick(cx); })
            .child(image(fileIcon(base(rel))).size(17).flex_none())
            .child(div().flex_none().text_size(13).child(base(rel)))
            .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(parent(rel)))))
          .when(!w.files, (el) => el.child(div().p(8).text_size(12).text_color(t.dim).child("Listing files…")))
          .when(Boolean(w.files) && !q.results.length, (el) => el.child(div().p(8).text_size(12).text_color(t.dim).child("No matching files")))));
  }

  render(cx) {
    const t = theme();
    const w = this.current(cx);
    if (w?.stale && w.root && this.visible()) {
      w.stale = false;
      cx.spawn(async (cx) => {
        await this.refresh(w, cx);
        for (const tab of w.tabs) await this.checkDisk(w, tab, cx);
        cx.notify();
      });
    }
    const tab = w?.tabs[w.active];
    const body = this.body(t, w, tab);
    const banner = w ? this.banner(t, w, tab) : null;
    const focus = this.inner || this.handle.is_focused();
    this.shownFocus = focus;
    const hint = focus && !this.inner && tab?.state && !w?.on ? "Click in the file to edit" : null;
    return v_flex().id("editor-root").relative().size_full().min_h(0).bg(t.background).text_color(t.foreground).track_focus(this.handle)
      .rounded(10).border_1().border_color(focus ? t.accent : t.border).overflow_hidden()
      .on_mouse_down("left", () => { this.claim(); this.endDrag(); })
      .on_key_down((e, cx) => { if (this.menu && e.keystroke === "escape") { this.menu = null; cx.notify(); } })
      .on_mouse_move((e, cx) => {
        if (!this.drag) return;
        const next = Math.round(Math.min(EXPLORER_MAX, Math.max(EXPLORER_MIN, this.drag.w + e.position.x - this.drag.x)));
        if (next !== this.explorerW) { this.explorerW = next; cx.notify(); }
      })
      .on_mouse_up("left", (_e, cx) => { if (this.drag) { this.endDrag(); cx.notify(); } })
      .child(h_flex().relative().flex_1().min_h(0)
        .when(Boolean(w) && this.showExplorer, (el) => el.child(this.explorer(t, w))
          .child(div().id("explorer-resize").absolute().top(0).bottom(0).left(this.explorerW - 4).w(7).cursor_col_resize()
            .on_hover((hovered, cx) => { if (this.resizeHover !== hovered) { this.resizeHover = hovered; cx.notify(); } })
            .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.claim(); this.drag = { x: e.position.x, w: this.explorerW }; cx.notify(); })
            .when(Boolean(this.drag) || this.resizeHover, (h) => h.child(div().absolute().top(0).bottom(0).left(3).w(1).bg(/^#[0-9a-f]{6}$/i.test(t.accent) ? `${t.accent}80` : t.muted)))))
        .child(v_flex().flex_1().min_w(0).h_full()
          .when(Boolean(w?.tabs.length) || !this.showExplorer, (el) => el.child(this.tabStrip(t, w)))
          .when(Boolean(banner), (el) => el.child(banner))
          .child(v_flex().id("body").flex_1().min_h(0)
            .on_size_change((size, cx) => {
              const s = this.bodySize;
              if (!s || Math.abs(s.width - size.width) > 2 || Math.abs(s.height - size.height) > 2) { this.bodySize = size; cx.notify(); }
            })
            .child(body))))
      .child(h_flex().id("status").h(22).flex_none().px(10).gap(12).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.5).text_color(t.dim).rounded_b(9)
        .on_mouse_down("left", (_e, cx) => this.focusChrome(cx))
        .child(div().flex_1().min_w(0).truncate().child(tab ? tab.rel : w?.root ?? ""))
        .when(Boolean(hint), (el) => el.child(div().flex_none().text_color(t.accent).child(hint)))
        .when(Boolean(this.message) && !hint, (el) => el.child(div().flex_none().text_color(t.muted).child(this.message)))
        .when(Boolean(tab), (el) => el.child(div().flex_none().child(this.info(tab))))
        .when(Boolean(tab?.dirty), (el) => el.child(div().flex_none().text_color(t.ansi3).child("unsaved"))))
      .when(Boolean(this.quick && w), (el) => el.child(this.quickBox(t, w)));
  }
}
