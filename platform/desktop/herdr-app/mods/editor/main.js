import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, InputState, Input, TextView, Popup, Scrollbar, ScrollHandle } from "gpui-base";
import { kindOf, imagePreview, pdfPreview, sweep, formatBytes } from "./preview.js";
import { fileIcon, folderIcon, loadIconTheme, showArrows } from "./icons.js";
import { spaces, panes, props, theme, settings, watchFolder, nextCommand, exec, readTextFile, home, layout, agents, hc, run, shared, setShared, placement } from "herdr";
import { findNode, dock, floating, floatOpen, setPlacement, shownPanel, showPanel, EDITOR_PX } from "./place.js";
import * as fsx from "./fsops.js";
import { fuzzy } from "./fuzzy.js";
import { splitFrontmatter } from "./frontmatter.js";
import { isAbs, normalize, rebase, relativeToNearest, typedFolder } from "./root.js";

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
const SIDES = {
  right: { node: "panel", cfg: "panel", min: 280, max: 1400, start: EDITOR_PX },
  below: { node: "editor-below", cfg: "panelH", min: 160, max: 1400, start: 360 },
};
const WT_ROW = 44, WT_LIST_MAX = 400;
const FLOAT_INSET = 12, FLOAT_BORDER = 1, FLOAT_PAD_Y = 5, SHEET_MARGIN = 8;
const FONT_MIN = 8, FONT_MAX = 32, FONT_DEFAULT = 13;
const tilde = (p) => (p === home() || p.startsWith(home() + "/") ? "~" + p.slice(home().length) : p);
const mono = () => { const s = settings(); return String(s.font_family ?? s.font ?? "monospace"); };
const hex = (c) => (typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c) ? c : undefined);
const syntaxColors = (t) => Object.fromEntries(Object.entries({
  keyword: t.ansi5, string: t.ansi2, "string.escape": t.ansi6, comment: t.dim, function: t.ansi4, type: t.ansi3,
  number: t.ansi1, constant: t.ansi1, boolean: t.ansi1, variable: t.foreground, operator: t.ansi6, punctuation: t.muted,
  heading: t.ansi4, strong: t.ansi3, emphasis: t.ansi5, code: t.ansi2, quote: t.dim, list: t.ansi6, link: t.ansi4,
}).filter(([, c]) => hex(c)));
const readJSON = (store, key, fallback) => { try { return JSON.parse(store.getItem(key) ?? "null") ?? fallback; } catch { return fallback; } };
const writeJSON = (store, key, value) => { try { store.setItem(key, JSON.stringify(value)); } catch {} };

/** Storage for the layout's slots. Herdr gives a floating slot its own `localStorage`, so they share this instead. */
const slotStore = {
  getItem: (key) => shared("editor.saved")?.[key] ?? null,
  setItem: (key, value) => { if (slotStore.getItem(key) !== value) setShared("editor.saved", { ...shared("editor.saved"), [key]: value }); },
  removeItem: (key) => { const { [key]: old, ...rest } = shared("editor.saved") ?? {}; if (old !== undefined) setShared("editor.saved", rest); },
  /** Takes over what the docked editor kept in `localStorage`, once. */
  adopt: () => {
    if (shared("editor.saved") || placement()) return;
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
    setShared("editor.saved", Object.fromEntries(keys.map((key) => [key, localStorage.getItem(key)])));
  },
};
const copies = new Set();
let activeCopy = null;

/** The layout's editor slots (right, below, floating) are copies that share these workspaces; `front` is the one on screen. */
const followed = new Map();
let front = null, changes = 0, handOver = null;

const base = (rel) => rel.slice(rel.lastIndexOf("/") + 1);
const parent = (rel) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
const join = (dir, name) => (dir ? `${dir}/${name}` : name);
const under = (rel, dir) => rel === dir || rel.startsWith(dir + "/");
const usable = (trees) => trees.map((x, i) => ({ ...x, main: i === 0 })).filter((x) => !x.bare && !x.prunable);
const branchOf = (wt) => wt.branch ?? (wt.head ? `detached @ ${wt.head}` : "detached");
const langOf = (rel) => {
  const name = base(rel).toLowerCase();
  if (NAMES[name]) return NAMES[name];
  if (name.startsWith(".env.")) return "bash";
  if (name.startsWith("dockerfile.") || name.endsWith(".dockerfile")) return "bash";
  const ext = name.includes(".") ? name.split(".").pop() : name;
  return LANG[ext] ?? ext;
};

const editorShown = () => shownPanel() === "editor";

function guessFolder(space) {
  const tabIds = new Set(space.tabs.map((t) => t.id));
  const active = space.tabs.find((t) => t.active)?.id;
  const ps = panes().filter((p) => tabIds.has(p.tab) && p.cwd);
  return (ps.find((p) => p.tab === active) ?? ps[0])?.cwd || space.folder || home();
}

/** The live folder of the shown tab's first terminal, or null while it is unknown. */
function terminalFolder(space) {
  const active = space?.tabs.find((t) => t.active)?.id;
  return (active && panes().find((p) => p.tab === active && p.cwd)?.cwd) || null;
}

export default class EditorMod extends View {
  init(_props, cx) {
    copies.add(this);
    activeCopy ??= this;
    const p = props() ?? {};
    this.follow = p.follow === true;
    this.fixedFolder = p.folder ?? null;
    this.spaceId = this.follow ? null : spaces().find((s) => s.active)?.id ?? null;
    this.ws = this.follow ? followed : new Map();
    this.store = this.follow ? slotStore : localStorage;
    this.sizing = null;
    this.showExplorer = true;
    this.quick = null;
    this.prompt = null;
    this.menu = null;
    this.tabMenu = null;
    this.treeScroll = ScrollHandle.new();
    this.folderScroll = ScrollHandle.new();
    this.scrollTo = null;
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
    this.find = null;
    this.found = null;
    this.findToken = 0;
    this.fInput = InputState.new({ placeholder: "Search in files…" });
    this.fInput.on("change", (_e, cx) => this.queueFind(cx));
    this.fInput.on("submit", (_e, cx) => this.pickFind(cx));
    this.send = null;
    this.sendInput = InputState.new({ placeholder: "What should the agent do with it?" });
    this.sendInput.on("submit", (_e, cx) => this.doSend(cx));
    this.trackFocus(this.fInput);
    this.trackFocus(this.sendInput);
    this.inner = false;
    this.bodySize = null;
    this.drag = null;
    this.explorerW = EXPLORER_DEFAULT;
    this.cfg = { explorer: true, explorerW: EXPLORER_DEFAULT, wrap: false, panel: null, tabs: [], active: -1 };
    this.cfgFor = null;
    this.due = null;
    this.goto = null;
    this.gInput = InputState.new({ placeholder: "Line, or line:column" });
    this.gInput.on("submit", (_e, cx) => this.pickGoto(cx));
    this.trackFocus(this.gInput);
    this.folder = null;
    this.dInput = InputState.new({ placeholder: "Folder path" });
    this.dInput.on("change", (_e, cx) => this.updateFolder(cx));
    this.dInput.on("submit", (_e, cx) => this.pickFolder(cx));
    this.trackFocus(this.dInput);
    this.filterInput = InputState.new({ placeholder: "Filter files" });
    this.filterInput.on("change", (_e, cx) => this.updateFilter(cx));
    this.filterInput.on("submit", (_e, cx) => this.pickFilter(cx));
    this.trackFocus(this.filterInput);
    this.cursor = -1;
    this.fontSize = FONT_DEFAULT;
    this.loadFontSize();
    this.wheel = 0;
    sweep();
    cx.timer.every(250, (cx) => {
      if (this.follow && front !== this) return;
      if (this.message !== this.shownMessage) { this.shownMessage = this.message; this.messageAt = Date.now(); }
      else if (this.message && !/…$/.test(this.message) && Date.now() - this.messageAt > 6000) { this.message = this.shownMessage = null; cx.notify(); }
      const w = this.follow ? this.current(cx) : this.here();
      if (w?.root && (this.due || this.cfgFor !== this.cfgId(w) || !w.restored)) { this.applyCfg(w, cx); cx.notify(); }
      const tab = w?.tabs[w.active];
      if (tab?.state && this.inner) {
        const at = tab.state.selected_range().start;
        if (at !== this.cursor) { this.cursor = at; cx.notify(); }
      }
      this.takeLink(cx);
      this.followTerminal(w, cx);
      const shown = editorShown();
      if (shown && !this.wasShown) this.fitPanel();
      else if (w) this.notePanel(w);
      this.wasShown = shown;
      this.shareSize(w);
    });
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
      if (this.follow && front !== this) return;
      const w = this.current(cx);
      if (!w?.root) return;
      if (!this.visible()) { w.stale = true; return; }
      cx.spawn(async (cx) => {
        await this.refresh(w, cx);
        if (w.on) for (const tab of w.tabs) await this.checkDisk(w, tab, cx);
        cx.notify();
      });
    });
    this.shownFocus = false;
    this.seen = changes;
    cx.timer.every(30, (cx) => {
      if (front === this) {
        if (handOver) this.takeFocus();
        this.focusOpened();
        if (this.seen !== changes) { this.seen = changes; cx.notify(); }
      }
      if (this.shownFocus && !(this.inner || this.handle.is_focused())) cx.notify();
    });
  }

  async close() {
    copies.delete(this);
    if (activeCopy === this) activeCopy = [...copies][0] ?? null;
    if (front === this) front = null;
    const last = !this.follow || ![...copies].some((c) => c.follow);
    for (const w of this.ws.values()) {
      if (w.watcher === this) { w.watching = false; w.watcher = null; }
      for (const tab of w.tabs) {
        if (!tab.state || (!last && tab.owner !== this)) continue;
        if (!last) try { tab.text = tab.state.value(); } catch { tab.text = tab.disk; }
        tab.state.release();
        tab.state = null;
      }
    }
    if (last) this.ws.clear();
    changes++;
  }

  claim() { activeCopy = this; }

  /** Repaints whichever copy is on screen: work started by one copy can finish after another took over. */
  touch(cx) {
    changes++;
    cx.notify();
  }

  /** Whether this copy is the slot the editor is set to show in. */
  inPlace() {
    if (!this.follow) return true;
    const spot = placement();
    if (!spot) return !floatOpen();
    return floatOpen() && spot.edge === (dock() === "below" ? "bottom" : "right");
  }

  /** Makes this copy the one on screen, with the settings the previous one saved. */
  comeForward(w) {
    if (!this.follow || front === this) return;
    front = this;
    slotStore.adopt();
    this.claim();
    this.cfgFor = w?.root ? this.cfgId(w) : null;
    if (w?.root) this.loadCfg(w);
    this.wasShown = false;
    this.loadFontSize();
  }

  takeFocus() {
    const was = handOver;
    handOver = null;
    const w = this.here(), tab = w?.tabs[w.active];
    if (was === "text" && tab?.state && tab.mode === "source") { this.inner = true; tab.state.focus(); }
    else this.handle.focus();
  }

  /** Takes the keyboard when the person opens the editor: at once, then in the open file's text once it has loaded. */
  focusOpened() {
    const at = shared("editor.focus");
    if (!at) return;
    if (Date.now() - at > 2000) return setShared("editor.focus", null);
    if (!this.inPlace() || !editorShown()) return;
    const w = this.here(), tab = w?.tabs[w.active];
    if (this.opening === at && !this.handle.is_focused()) return setShared("editor.focus", null);
    if (this.opening !== at) { this.opening = at; this.claim(); this.handle.focus(); }
    const loading = !w?.restored || (tab && tab.mode === "source" && !tab.state && !tab.error && tab.kind !== "image" && tab.kind !== "pdf");
    if (loading) return;
    setShared("editor.focus", null);
    if (tab?.state && tab.mode === "source") { this.inner = true; tab.state.focus(); }
  }

  /** Swaps where the editor shows ("dock": right or below) or how ("float": over the panes or beside them). */
  setPlace(what, cx) {
    if (!this.follow) { this.message = "Only the editor panel can move"; return cx.notify(); }
    const w = this.here();
    if (w && !floating()) this.notePanel(w);
    handOver = this.inner ? "text" : "chrome";
    this.inner = false;
    this.drag = this.sizing = null;
    setPlacement(what === "dock" ? { dock: dock() === "below" ? "right" : "below" } : { float: !floating() });
    showPanel("editor");
    this.wasShown = false;
    this.touch(cx);
  }

  visible() {
    return this.fixedFolder !== null || !this.follow ? true : editorShown();
  }

  trackFocus(state) {
    const holder = () => (this.follow && front ? front : this);
    state.on("focus", (_e, cx) => { const c = holder(); c.claim(); c.inner = true; this.touch(cx); });
    state.on("blur", (_e, cx) => { holder().inner = false; this.touch(cx); });
  }

  loadFontSize() {
    try { this.fontSize = Math.min(FONT_MAX, Math.max(FONT_MIN, Number(this.store.getItem("fontSize")) || FONT_DEFAULT)); } catch {}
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

  /** The herdr tab the editor follows: the shown space's active tab. */
  herdrTab() {
    const space = this.space();
    if (!space) return null;
    return space.tabs.find((t) => t.active)?.id ?? space.tabs[0]?.id ?? space.id;
  }

  /**
   * The workspace of the herdr tab being shown: its own open files, with the tree rooted at
   * the folder saved for that tab, else the repo of its terminals.
   */
  current(cx) {
    const space = this.space(), id = this.herdrTab();
    if (!space || !id) return null;
    let w = this.ws.get(id);
    if (w) {
      if (w.tabs.length && !(w.active >= 0 && w.active < w.tabs.length)) w.active = w.tabs.length - 1;
      return w;
    }
    const on = space.machine ?? null;
    w = { id, root: null, repo: null, worktrees: [], pinned: false, followed: null, on, error: null, entries: new Map(), expanded: new Set(), pending: new Set(), marks: { files: {}, dirs: {}, ignored: new Set() }, tabs: [], active: -1, files: null, filesAt: 0, loading: false, watching: false, restored: false };
    this.ws.set(id, w);
    const saved = this.fixedFolder ? null : readJSON(this.store, this.tabsKey(w), null);
    w.guess = this.savedFolder(on, saved?.root ?? this.fixedFolder ?? guessFolder(space));
    cx.spawn(async (cx) => {
      try {
        let root;
        if (saved?.root && (await fsx.isFolder(saved.root, on))) {
          w.pinned = saved.pinned === true;
          root = saved.root;
        } else {
          const folder = this.fixedFolder ?? guessFolder(space);
          root = (await fsx.gitTop(folder, on)) ?? folder;
        }
        Object.assign(w, await this.repoOf(w, root), { root });
        await this.refresh(w, cx);
      } catch (e) { w.error = String(e); }
      this.touch(cx);
    });
    return w;
  }

  /** The worktrees of the repo at `root`; `repo` is its main checkout when `root` is one of them, else `root`. */
  async repoOf(w, root) {
    const all = await fsx.worktrees(root, w.on).catch(() => []);
    return { worktrees: usable(all), repo: all.some((x) => x.path === root) ? all[0].path : root };
  }

  /** Moves the tree to the terminal's folder after a `cd`, unless a folder was picked or files are open. */
  followTerminal(w, cx) {
    if (!w?.root || !w.restored || w.pinned || w.tabs.length || w.following || this.fixedFolder) return;
    if (this.folder?.id === w.id || this.prompt || this.menu || this.quick || this.find || this.filterInput.value()) return;
    const folder = terminalFolder(this.space());
    if (!folder || folder === w.followed) return;
    w.following = true;
    cx.spawn(async (cx) => {
      try {
        const root = (await fsx.gitTop(folder, w.on)) ?? folder;
        const repo = root === w.root ? null : await this.repoOf(w, root);
        if (w.pinned || w.tabs.length) return;
        w.followed = folder;
        if (repo) this.setRoot(w, root, false, cx, repo);
      } finally { w.following = false; }
    });
  }

  /**
   * Roots the tree at `root`, with `repo` from repoOf. Open files stay open on the same paths;
   * `pinned` stops it following the terminal.
   */
  setRoot(w, root, pinned, cx, repo) {
    w.pinned = pinned;
    if (root !== w.root) {
      const from = w.root;
      for (const tab of w.tabs) tab.rel = rebase(tab.rel, from, root);
      w.watch?.cancel();
      w.movedFrom = this.cfgId(w);
      Object.assign(w, {
        root, error: null, entries: new Map(), expanded: new Set(), pending: new Set(), marks: { files: {}, dirs: {}, ignored: new Set() },
        files: null, filesAt: 0, recent: null, recentAt: 0, loading: false, watching: false, watch: null, ...repo,
      });
      this.selected = this.menu = this.tabMenu = this.scrollTo = this.prompt = this.confirm = this.quick = this.find = this.found = null;
      this.findToken++;
      this.filterInput.set_value("");
      cx.spawn(async (cx) => { await this.refresh(w, cx); });
    }
    this.saveTabs(w);
    this.touch(cx);
  }

  /** Roots the tree at another worktree of the same repo; open files reopen at the same paths there. */
  switchWorktree(w, root, cx, repo) {
    const roots = w.worktrees.map((x) => x.path);
    const open = w.tabs.map((tab, i) => ({ rel: relativeToNearest(this.abs(w, tab.rel), roots), temp: tab.temp, active: i === w.active }));
    for (const tab of w.tabs) tab.state?.release();
    Object.assign(w, { tabs: [], active: -1 });
    this.setRoot(w, root, true, cx, { ...repo, expanded: new Set(w.expanded) });
    for (const { rel, temp } of open) {
      this.open(w, rel, cx, null, false, true);
      if (temp) w.tabs.find((tab) => tab.rel === rel).temp = true;
    }
    w.active = w.tabs.findIndex((tab) => tab.rel === open.find((x) => x.active)?.rel);
    this.saveTabs(w);
    this.message = root === repo.repo ? "Back on the main checkout" : `Switched to worktree ${base(root)}`;
  }

  openFolder(w, cx) {
    this.quick = this.goto = this.send = this.menu = this.tabMenu = null;
    this.closeFind(cx, false);
    const space = this.space(), here = this.fixedFolder ? null : terminalFolder(space);
    const box = this.folder = { id: w.id, typing: false, sel: -1, query: "", results: [], places: [], follow: here && { path: here, follow: true, pending: true }, home: home(), loading: true };
    this.dInput.set_value("");
    this.handle.focus();
    if (!this.showExplorer) this.setExplorer(true);
    this.updateFolder(cx);
    const ids = new Set(space?.tabs.map((x) => x.id));
    const others = [...new Set([...panes().filter((p) => ids.has(p.tab) && p.cwd).map((p) => p.cwd), space?.folder].filter(Boolean))];
    cx.spawn(async (cx) => {
      const top = async (path) => (await fsx.gitTop(path, w.on)) ?? path;
      try {
        if (w.on) box.home = await fsx.homeFolder(w.on);
        const root = w.root, { worktrees } = await this.repoOf(w, root);
        if (w.root === root) w.worktrees = worktrees;
        if (here) box.follow = { path: await top(here), follow: true };
        const seen = new Set([root, box.follow?.path, ...worktrees.map((wt) => wt.path)]);
        const up = normalize(`${root}/..`);
        for (const path of [here, ...(await Promise.all(others.map(top))), up]) if (path && !seen.has(path)) { seen.add(path); box.places.push({ path }); }
      } catch (e) { this.message = String(e?.message ?? e); }
      box.loading = false;
      if (this.folder === box) this.updateFolder(cx);
    });
  }

  updateFolder(cx) {
    const box = this.folder, w = this.here();
    if (!box || !w?.root || w.id !== box.id) return;
    const text = this.dInput.value().trim();
    const show = (results, sel = 0) => { Object.assign(box, { results, query: text, sel }); this.touch(cx); };
    if (!box.typing) {
      const main = w.worktrees.find((wt) => wt.main);
      return show([...w.worktrees.map((wt) => ({ path: wt.path, wt })), ...(main && main.path !== w.root ? [{ path: main.path, back: true }] : []), ...(box.follow ? [box.follow] : []), { other: true }], box.sel);
    }
    if (!text) return show(box.places);
    const { path, dir, prefix } = typedFolder(text, w.root, box.home);
    const low = prefix.toLowerCase();
    cx.spawn(async (cx) => {
      if (box.dir !== dir) {
        const names = await fsx.listDir(dir, w.on).then((all) => all.filter((e) => e.dir).map((e) => e.name), () => null);
        if (this.folder !== box || this.dInput.value().trim() !== text) return;
        Object.assign(box, { dir, names });
      }
      const at = (name) => ({ path: dir.endsWith("/") ? dir + name : `${dir}/${name}` });
      const names = (box.names ?? []).filter((n) => n.toLowerCase().startsWith(low) && (low.startsWith(".") || !n.startsWith(".")));
      if (prefix) names.sort((a, b) => Number(b === prefix) - Number(a === prefix));
      show([...(prefix || !box.names ? [] : [{ path }]), ...names.slice(0, 100).map(at)]);
    });
  }

  pickFolder(cx, i) {
    const box = this.folder, w = this.here();
    if (!box || !w?.root || w.id !== box.id) return;
    const text = this.dInput.value().trim();
    const fresh = box.query === text ? box.results[i ?? box.sel] : null;
    const pick = fresh ?? (text ? { path: typedFolder(text, w.root, box.home).path } : null);
    if (!pick || pick.pending) return;
    if (pick.other) {
      box.typing = true;
      this.dInput.focus();
      return this.updateFolder(cx);
    }
    if (pick.path === w.root && !pick.follow) return this.closeFolder(cx);
    this.chooseRoot(w, pick.path, !pick.follow, cx);
  }

  folderKey(e, cx) {
    const box = this.folder, k = e.keystroke;
    const move = (by) => {
      box.sel = Math.max(0, Math.min(box.results.length - 1, box.sel + by));
      if (box.typing || box.results[box.sel]?.wt) this.folderScroll.scroll_to_item(box.sel);
      cx.notify();
    };
    if (k === "escape") this.closeFolder(cx);
    else if (k === "down" || k === "ctrl-n") move(1);
    else if (k === "up") move(-1);
    else if (k === "enter" && !box.typing) this.pickFolder(cx);
    else return;
    cx.stop_propagation();
  }

  chooseRoot(w, path, pinned, cx) {
    cx.spawn(async (cx) => {
      const ok = await fsx.isFolder(path, w.on).catch(() => false);
      if (!ok) { this.message = `No folder at ${tilde(path)}`; return cx.notify(); }
      const repo = await this.repoOf(w, path);
      const worktree = pinned && path !== w.root && w.worktrees.some((x) => x.path === path);
      if (worktree && w.tabs.some((tab) => tab.dirty)) { this.message = "Save or close unsaved files before switching worktree"; return this.touch(cx); }
      this.folder = null;
      this.handle.focus();
      w.followed = null;
      if (worktree) this.switchWorktree(w, path, cx, repo);
      else this.setRoot(w, path, pinned, cx, repo);
    });
  }

  closeFolder(cx) {
    this.folder = null;
    this.handle.focus();
    cx.notify();
  }

  /** The shown herdr tab's workspace if it exists; never starts a lookup. */
  here() {
    return this.ws.get(this.herdrTab()) ?? null;
  }

  abs(w, rel) { return isAbs(rel) ? rel : `${w.root}/${rel}`; }

  /**
   * Per folder (machine + root, with a repo's worktrees sharing its main checkout's): explorer shown
   * and width, wrap, and the panel size new herdr tabs start with.
   */
  key(w) { return `ws:${w.on ?? ""}:${w.repo ?? w.root ?? w.guess}`; }

  /** The innermost folder with saved settings that holds `path`, else `path`: the likely root while git is still being asked. */
  savedFolder(on, path) {
    for (let at = path; at; at = parent(at)) if (this.store.getItem(`ws:${on ?? ""}:${at}`)) return at;
    return path;
  }

  /** The herdr tab and folder the loaded settings belong to. */
  cfgId(w) { return `${w.id} ${this.key(w)}`; }

  /** Per herdr tab: open files and the active one. */
  tabsKey(w) { return `tabs:${w.id}`; }

  loadCfg(w) {
    const c = readJSON(this.store, this.key(w), {}), own = this.follow ? shared("editor.sizes")?.[w.id] : null;
    this.cfg = {
      explorer: c.explorer ?? true,
      explorerW: Math.min(EXPLORER_MAX, Math.max(EXPLORER_MIN, Number(c.explorerW) || Number(this.store.getItem("explorerW")) || EXPLORER_DEFAULT)),
      wrap: c.wrap ?? false,
      panel: own?.right || Number(c.panel) || null,
      panelH: own?.below || Number(c.panelH) || null,
    };
    this.legacyTabs = Array.isArray(c.tabs) && c.tabs.length ? { tabs: c.tabs, active: c.active } : null;
    this.showExplorer = this.cfg.explorer;
    this.explorerW = this.cfg.explorerW;
  }

  saveCfg(w) {
    if (!w?.root || !this.cfg || this.cfgFor !== this.cfgId(w)) return;
    Object.assign(this.cfg, { explorer: this.showExplorer, explorerW: this.explorerW });
    writeJSON(this.store, this.key(w), this.cfg);
    this.shareSize(w);
  }

  saveTabs(w) {
    if (!w?.root || !w.restored) return;
    const kept = w.tabs.filter((t) => !t.temp || t === w.tabs[w.active]);
    if (!kept.length && !w.pinned) { try { this.store.removeItem(this.tabsKey(w)); } catch {} return; }
    writeJSON(this.store, this.tabsKey(w), { tabs: kept.map((t) => t.rel), active: kept.indexOf(w.tabs[w.active]), root: w.root, pinned: w.pinned });
  }

  /**
   * Loads the shown workspace's settings when it or its folder changes. Safe while drawing: saving or
   * resizing to match is left `due` for applyCfg. The panel size holds through a move or a wrong guess.
   */
  syncCfg(w) {
    if (!w || this.cfgFor === this.cfgId(w)) return;
    const { panel, panelH } = this.cfg, was = this.cfgFor;
    const moved = Boolean(was) && w.movedFrom === was, guessed = Boolean(was) && w.guessedFor === was;
    this.cfgFor = this.cfgId(w);
    this.loadCfg(w);
    if (moved || guessed) Object.assign(this.cfg, { panel, panelH });
    this.due = moved ? "save" : "fit";
    w.guessedFor = w.root ? null : this.cfgFor;
    if (w.root) w.movedFrom = null;
  }

  /** Applies the folder's saved setup when the shown folder changes, and restores a herdr tab's files once. */
  applyCfg(w, cx) {
    if (!w?.root) return;
    this.syncCfg(w);
    if (this.due === "save") this.saveCfg(w);
    else if (this.due === "fit") this.fitPanel();
    this.due = null;
    for (const tab of w.tabs) tab.state?.set_soft_wrap(this.cfg.wrap);
    if (w.restored) return;
    w.restored = true;
    let saved = readJSON(this.store, this.tabsKey(w), null);
    if (!saved && this.legacyTabs) {
      saved = this.legacyTabs;
      this.legacyTabs = null;
      const c = readJSON(this.store, this.key(w), {});
      delete c.tabs; delete c.active;
      writeJSON(this.store, this.key(w), c);
    }
    const rels = Array.isArray(saved?.tabs) ? saved.tabs.slice(0, 20).map((rel) => rebase(rel, saved.root ?? w.root, w.root)) : [];
    for (const rel of rels) this.open(w, rel, cx, null, false, true);
    if (rels.length) { w.active = Math.min(Math.max(0, Number(saved.active) || 0), w.tabs.length - 1); this.saveTabs(w); }
  }

  /** Saves the shown herdr tab's own sizes, which showing the editor starts at (place.js). */
  shareSize(w) {
    if (!this.follow || !w?.root || this.cfgFor !== this.cfgId(w)) return;
    const at = (side) => { const s = SIDES[side], px = this.cfg[s.cfg]; return px ? Math.min(s.max, Math.max(s.min, px)) : null; };
    const next = { right: at("right"), below: at("below") }, all = shared("editor.sizes"), old = all?.[w.id];
    if (old?.right !== next.right || old.below !== next.below) setShared("editor.sizes", { ...all, [w.id]: next });
  }

  fitPanel() {
    const side = SIDES[dock()], want = this.cfg?.[side.cfg];
    if (!want || floating() || !editorShown()) return;
    const panel = findNode(layout(), side.node);
    const px = Math.min(side.max, Math.max(side.min, want));
    if (panel && Math.abs((panel.size?.px ?? 0) - px) > 2) { this.fitUntil = Date.now() + 1500; run("layout.resize", { id: side.node, px }); }
  }

  /** Remembers the panel size this workspace was last shown at. */
  notePanel(w) {
    if (!w?.root || this.cfgFor !== this.cfgId(w) || floating() || !editorShown() || Date.now() < (this.fitUntil ?? 0)) return;
    const side = SIDES[dock()], node = findNode(layout(), side.node), px = node?.size?.px;
    if (px && !node.hidden && px !== this.cfg[side.cfg]) { this.cfg[side.cfg] = px; this.saveCfg(w); }
  }

  /** The floating editor's size: its docked width (or height), and all of the area's other side. */
  floatSize() {
    const side = SIDES[dock()], below = dock() === "below";
    const margins = 2 * (FLOAT_INSET + FLOAT_BORDER), left = findNode(layout(), "sheet-left-margin");
    const room = {
      width: (shared("editor.room.width") ?? 1200) - SHEET_MARGIN * (left && !left.hidden ? 2 : 1) - margins,
      height: (shared("editor.room.height") ?? 800) - margins,
    };
    const along = below ? room.height : room.width;
    const size = Math.round(Math.min(along, Math.max(side.min, Math.min(side.max, this.cfg[side.cfg] ?? side.start))));
    return below ? { width: room.width, height: size } : { width: size, height: room.height };
  }

  floatDrag(e, cx) {
    const d = this.sizing;
    if (!d) return;
    if (e.pressed_button !== "left") return this.endSizing(cx);
    const side = SIDES[dock()], at = dock() === "below" ? e.position.y : e.position.x;
    const px = Math.round(Math.max(side.min, Math.min(side.max, d.size + (d.at - at) / settings().zoom)));
    if (px !== this.cfg[side.cfg]) { this.cfg[side.cfg] = px; cx.notify(); }
  }

  endSizing(cx) {
    if (!this.sizing) return;
    this.sizing = null;
    this.saveCfg(this.here());
    cx.notify();
  }

  /** The floating editor's inner edge, dragged to resize it (docked, the layout's own divider does this). */
  floatHandle(t) {
    const below = dock() === "below";
    return div().id("float-resize").absolute().left(0).top(0)
      .map((el) => (below ? el.right(0).h(6).cursor_row_resize() : el.bottom(0).w(6).cursor_col_resize()))
      .hover((s) => s.bg(t.accent))
      .when(Boolean(this.sizing), (el) => el.bg(t.accent))
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        this.claim();
        const size = this.floatSize();
        this.sizing = { at: below ? e.position.y : e.position.x, size: below ? size.height : size.width };
        cx.notify();
      });
  }

  async refresh(w, cx) {
    if (w.loading || !w.root) return;
    w.loading = true;
    const { root, entries, expanded } = w, moved = () => w.entries !== entries;
    try {
      for (const rel of ["", ...expanded]) {
        try { entries.set(rel, await fsx.listDir(rel ? join(root, rel) : root, w.on)); }
        catch (e) { if (rel) { expanded.delete(rel); entries.delete(rel); } else throw e; }
        if (moved()) return;
      }
      const [marks, trees] = await Promise.all([fsx.gitMarks(root, w.on), fsx.worktrees(root, w.on)]);
      if (moved()) return;
      w.marks = marks;
      if (trees.length) w.worktrees = usable(trees);
      w.error = null;
      this.watch(w, cx);
    } catch (e) { if (!moved()) w.error = String(e); }
    finally { if (!moved()) w.loading = false; this.touch(cx); }
  }

  watch(w, cx) {
    if (w.on || w.watching) return;
    w.watching = true;
    w.watcher = this;
    const entries = w.entries;
    cx.spawn(async (cx) => {
      try {
        while (copies.has(this) && w.entries === entries) {
          w.watch = watchFolder(w.root);
          const paths = await w.watch;
          if (w.entries !== entries) return;
          if (!this.visible()) { w.stale = true; continue; }
          const all = paths.includes(w.root);
          await this.refresh(w, cx);
          for (const tab of w.tabs) if (all || paths.includes(this.abs(w, tab.rel))) await this.checkDisk(w, tab, cx);
          this.touch(cx);
        }
      } catch { if (w.entries === entries) w.watching = false; }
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
    if (tab.mode === "diff" && cx) this.loadDiff(w, tab, cx);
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
    const { entries, expanded, pending } = w, path = this.abs(w, rel);
    pending.add(rel);
    cx.spawn(async (cx) => {
      try { entries.set(rel, await fsx.listDir(path, w.on)); }
      catch (e) { this.message = String(e); expanded.delete(rel); }
      finally { pending.delete(rel); cx.notify(); }
    });
  }

  reveal(w, rel, cx) {
    const parts = rel.split("/");
    for (let i = 1; i < parts.length; i++) {
      const d = parts.slice(0, i).join("/");
      if (!w.expanded.has(d)) this.expand(w, d, cx);
    }
    this.selected = rel;
    this.scrollTo = { rel, until: Date.now() + 5000 };
  }

  jump(tab, at) {
    if (!tab?.state || !at) return;
    if (tab.mode === "preview") tab.mode = "source";
    const text = tab.state.value();
    let offset = 0;
    for (let line = 1; line < at.line; line++) {
      const nl = text.indexOf("\n", offset);
      if (nl < 0) break;
      offset = nl + 1;
    }
    const end = text.indexOf("\n", offset);
    const start = Math.min(offset + Math.max(0, (at.col ?? 1) - 1), end < 0 ? text.length : end);
    tab.state.set_selected_range({ start, end: start + (at.length ?? 0) });
    tab.state.focus();
  }

  /**
   * Opens `rel` (or an absolute path) in a tab. `temp` opens a preview tab that the next
   * preview replaces until it is kept (edited, double-clicked). `quiet` restores without focus.
   */
  open(w, rel, cx, at = null, temp = false, quiet = false) {
    if (!quiet) this.selected = rel;
    const i = w.tabs.findIndex((t) => t.rel === rel);
    if (i >= 0) {
      if (!quiet) w.active = i;
      if (!temp) w.tabs[i].temp = false;
      if (at) { if (w.tabs[i].state) this.jump(w.tabs[i], at); else w.tabs[i].at = at; }
      this.saveTabs(w);
      return cx.notify();
    }
    const kind = kindOf(rel);
    const tab = { rel, kind, mode: kind === "markdown" && !at ? "preview" : "source", preview: null, state: null, disk: null, dirty: false, error: null, conflict: false, gone: false, at, temp };
    const old = temp ? w.tabs.findIndex((t) => t.temp && !t.dirty) : -1;
    if (old >= 0) {
      w.tabs[old].state?.release();
      w.tabs.splice(old, 1, tab);
      w.active = old;
    } else {
      w.tabs.push(tab);
      if (!quiet) w.active = w.tabs.length - 1;
    }
    this.saveTabs(w);
    cx.notify();
    if (kind === "image" || kind === "pdf") return this.loadPreview(w, tab, cx);
    cx.spawn(async (cx) => {
      try {
        const text = await fsx.readFile(this.abs(w, rel), w.on);
        tab.disk = text;
        this.makeState(w, tab, text);
        if (tab.at) { this.jump(tab, tab.at); tab.at = null; }
      } catch (e) {
        tab.error = String(e).includes("Binary") ? "Binary file: can't edit here" : `Can't open: ${String(e).replace(/^Error: /, "")}`;
      }
      this.touch(cx);
    });
  }

  /** Builds the tab's editor at the current font size. Rebuilding keeps text and cursor, not undo history. */
  makeState(w, tab, text, refocus = false) {
    const old = tab.state, range = old?.selected_range();
    const sample = tab.disk ?? text;
    const indent = /^( +)\S/m.exec(sample)?.[1].length;
    tab.state = EditorState.new({
      language: langOf(tab.rel), value: text,
      font_family: mono(), font_size: this.fontSize,
      soft_wrap: this.cfg.wrap,
      tab_size: /^\t/m.test(sample) ? 4 : indent && indent <= 8 ? indent : 2,
      hard_tabs: /^\t/m.test(sample) && !/^ {2,}\S/m.test(sample),
      syntax: syntaxColors(theme()),
    });
    tab.fontSize = this.fontSize;
    tab.owner = this;
    tab.state.on("change", (_e, cx) => {
      const dirty = tab.state.value() !== tab.disk;
      if (dirty && tab.temp) { tab.temp = false; this.saveTabs(w); }
      if (dirty !== tab.dirty) { tab.dirty = dirty; this.touch(cx); }
    });
    this.trackFocus(tab.state);
    if (old) {
      const focused = refocus && this.inner;
      old.release();
      if (range) tab.state.set_selected_range(range);
      if (focused) tab.state.focus();
    }
  }

  setFontSize(size) {
    const next = Math.min(FONT_MAX, Math.max(FONT_MIN, Math.round(size)));
    if (next === this.fontSize) return;
    this.fontSize = next;
    try { this.store.setItem("fontSize", String(next)); } catch {}
    this.message = `Text size ${next}px`;
  }

  /** Ctrl+scroll, Ctrl+=/-/0: text size for files, zoom for images. */
  zoom(w, tab, dir, cx, at = null) {
    if (tab?.kind === "image") this.zoomImage(tab, dir === 0 ? null : dir > 0 ? 1.25 : 0.8, at);
    else {
      this.setFontSize(dir === 0 ? FONT_DEFAULT : this.fontSize + dir);
      if (tab?.state && tab.fontSize !== this.fontSize) this.makeState(w, tab, tab.state.value(), true);
    }
    cx.notify();
  }

  imageFit(tab) {
    const p = tab.preview, avail = this.bodySize ?? { width: 700, height: 500 };
    if (!p) return 1;
    const maxW = Math.max(40, avail.width - 48), maxH = Math.max(40, avail.height - 48);
    return Math.min(1, maxW / (p.width ?? maxW * 0.8), maxH / (p.height ?? maxH * 0.8));
  }

  /** Multiplies the image scale by `k` around `at` (a point in the body), or back to fit when `k` is null. */
  zoomImage(tab, k, at) {
    if (!k) { tab.view = null; return; }
    const v = tab.view ?? { scale: this.imageFit(tab), x: 0, y: 0 };
    const scale = Math.min(32, Math.max(0.02, v.scale * k));
    const real = scale / v.scale;
    const avail = this.bodySize ?? { width: 700, height: 500 };
    const px = at ? at.x - avail.width / 2 : 0, py = at ? at.y - avail.height / 2 : 0;
    tab.view = { scale, x: px - (px - v.x) * real, y: py - (py - v.y) * real };
  }

  /** Loads an image or PDF preview; a remote image is copied here first (see imagePreview). */
  loadPreview(w, tab, cx) {
    if (w.on && tab.kind === "pdf") { tab.error = "PDF previews work for files on this computer only"; return cx.notify(); }
    if (tab.previewing) return;
    tab.previewing = true;
    cx.spawn(async (cx) => {
      try {
        const abs = this.abs(w, tab.rel);
        const progress = (done, total) => { tab.progress = `Copying from ${w.on}… ${formatBytes(done)} of ${formatBytes(total)}`; this.touch(cx); };
        tab.preview = tab.kind === "pdf" ? await pdfPreview(abs) : await imagePreview(abs, w.on, { allowBig: tab.allowBig, progress });
        tab.error = null;
        tab.big = null;
      } catch (e) {
        if (e?.big) tab.big = e.big;
        else tab.error = `Can't preview: ${String(e?.message ?? e).replace(/^Error: /, "")}`;
      } finally { tab.previewing = false; tab.progress = null; }
      this.touch(cx);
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
    this.saveTabs(w);
    cx.notify();
  }

  async save(w, tab, cx) {
    if (!tab?.state || tab.saving) return false;
    const value = tab.state.value();
    tab.saving = true;
    if (w.on) { this.message = `Saving to ${w.on}…`; cx.notify(); }
    try {
      await fsx.writeFile(this.abs(w, tab.rel), value, tab.gone ? null : tab.disk, w.on);
      Object.assign(tab, { disk: value, dirty: tab.state.value() !== value, conflict: false, gone: false });
      this.message = `Saved ${base(tab.rel)}${w.on ? ` on ${w.on}` : ""}`;
      const root = w.root, marks = await fsx.gitMarks(root, w.on);
      if (w.root === root) w.marks = marks;
      w.recentAt = 0;
      return true;
    } catch (e) {
      if (e?.stale) { tab.conflict = true; this.message = "The file changed on disk since it was opened"; }
      else this.message = `Save failed: ${String(e?.message ?? e)}`;
      return false;
    } finally { tab.saving = false; this.touch(cx); }
  }

  async overwrite(w, tab, cx) {
    const value = tab.state.value();
    const cur = await readTextFile(this.abs(w, tab.rel), { on: w.on }).catch(() => null);
    try {
      await fsx.writeFile(this.abs(w, tab.rel), value, cur, w.on);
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
    if (this.follow && (front !== this || !this.inPlace())) return;
    if (c === "dock" || c === "float") return this.setPlace(c, cx);
    if (c === "focus") { this.claim(); this.handle.focus(); return; }
    if (activeCopy && activeCopy !== this && copies.has(activeCopy)) return;
    const w = this.current(cx);
    if (!w?.root) return;
    const tab = w.tabs[w.active];
    if (c === "save") cx.spawn(async (cx) => { await this.save(w, tab, cx); });
    else if (c === "quick") this.quick ? this.closeQuick(cx) : this.openQuick(w, cx);
    else if (c === "close") this.closeTab(w, w.active, false, cx);
    else if (c === "explorer") this.setExplorer(!this.showExplorer);
    else if (c === "wrap") this.toggleWrap(w);
    else if (c === "zoom_in") this.zoom(w, tab, 1, cx);
    else if (c === "zoom_out") this.zoom(w, tab, -1, cx);
    else if (c === "zoom_reset") this.zoom(w, tab, 0, cx);
    else if (c === "folder" || c === "worktree") this.folder?.id === w.id ? this.closeFolder(cx) : this.openFolder(w, cx);
    else if (c === "goto") this.goto ? (this.goto = null) : this.openGoto(w, cx);
    else if (c === "format") this.format(w, tab, cx);
    else if (c === "diff") this.toggleDiff(w, tab, cx);
    else if (c === "keep" && tab) { tab.temp = false; this.saveTabs(w); }
    else if (c === "reveal" && tab) this.revealTab(w, tab, cx);
    else if (c === "new") this.startPrompt(w, "new-file", this.targetDir(w));
    else if (c === "vscode") this.openVSCode(w, tab?.rel, cx);
    else if (c === "preview") this.togglePreview(tab);
    else if (c === "search") this.find ? this.closeFind(cx) : this.openFind(w, cx);
    else if (c.startsWith("search:")) { this.openFind(w, cx); this.fInput.set_value(c.slice(7)); this.runFind(cx); }
    else if (c === "send") this.openSend(w, cx);
    else if (c.startsWith("open:")) {
      const m = /^(.*?)(?::(\d+)(?::(\d+))?)?$/.exec(c.slice(5));
      let rel = m[1];
      if (rel.startsWith(w.root + "/")) rel = rel.slice(w.root.length + 1);
      const at = m[2] ? { line: Number(m[2]), col: Number(m[3] ?? 1) } : null;
      if (rel) { if (!isAbs(rel)) this.reveal(w, rel, cx); this.open(w, rel, cx, at); }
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
    this.closeFind(cx, false);
    this.folder = null;
    this.quick = { results: [], sel: 0 };
    this.qInput.set_value("");
    this.qInput.focus();
    if (!w.recent || Date.now() - (w.recentAt ?? 0) > 5000) {
      cx.spawn(async (cx) => {
        const root = w.root, recent = await fsx.recentChanges(root, w.on).catch(() => []);
        if (w.root !== root) return;
        w.recent = recent;
        w.recentAt = Date.now();
        this.updateQuick(cx);
      });
    }
    if (w.files && Date.now() - w.filesAt < 30000) return this.updateQuick(cx);
    cx.spawn(async (cx) => {
      const root = w.root;
      let files = [];
      try { files = await fsx.allFiles(root, w.on); }
      catch (e) { this.message = `Can't list files: ${e}`; }
      if (w.root !== root) return;
      Object.assign(w, { files, filesAt: Date.now() });
      this.updateQuick(cx);
    });
  }

  updateQuick(cx) {
    if (!this.quick) return;
    const w = this.current(cx);
    const recent = w?.recent ?? [];
    const q = this.qInput.value();
    if (!q.trim()) {
      const first = recent.map((r) => r.rel);
      const seen = new Set(first);
      this.quick.results = [...first, ...(w?.files ?? []).filter((f) => !seen.has(f))].slice(0, 80);
      this.quick.recentCount = first.length;
    } else {
      const rank = new Map(recent.map((r, i) => [r.rel, 12 - Math.min(10, i / 2)]));
      this.quick.results = fuzzy(w?.files ?? [], q, 60, (f) => rank.get(f) ?? 0);
      this.quick.recentCount = 0;
    }
    this.quick.sel = 0;
    cx.notify();
  }

  pickQuick(cx) {
    const w = this.current(cx);
    const rel = this.quick?.results[this.quick.sel];
    this.closeQuick(cx);
    if (w && rel) { this.reveal(w, rel, cx); this.open(w, rel, cx, null, true); }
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
        if (p.kind === "new-file") { await fsx.newFile(this.abs(w, target), w.on); await this.refresh(w, cx); this.reveal(w, target, cx); this.open(w, target, cx); }
        else if (p.kind === "new-folder") { await fsx.newFolder(this.abs(w, target), w.on); w.expanded.add(target); this.selected = target; }
        else if (p.kind === "rename" && target !== p.rel) {
          await fsx.rename(this.abs(w, p.rel), this.abs(w, target), w.on);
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
        await fsx.trash(this.abs(w, rel), w.on);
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

  changeStats(t, info) {
    const mins = Math.max(0, Math.round((Date.now() / 1000 - info.mtime) / 60));
    const age = mins < 1 ? "now" : mins < 60 ? `${mins}m` : mins < 1440 ? `${Math.round(mins / 60)}h` : `${Math.round(mins / 1440)}d`;
    return h_flex().flex_none().gap(6).text_size(11).font_family(mono())
      .when(info.add !== null, (el) => el.child(div().text_color(t.ansi2).child(`+${info.add}`)))
      .when(info.del !== null && info.del > 0, (el) => el.child(div().text_color(t.ansi1).child(`−${info.del}`)))
      .when(info.add === null, (el) => el.child(div().text_color(t.ansi2).child("new")))
      .child(div().w(30).text_right().text_color(t.dim).child(age));
  }

  openFind(w, cx) {
    this.quick = this.folder = null;
    this.send = null;
    const tab = w.tabs[w.active];
    const r = tab?.state?.selected_range();
    const picked = r && r.end > r.start ? tab.state.value().slice(r.start, r.end) : "";
    this.find = { sel: 0 };
    if (picked && !picked.includes("\n") && picked.length <= 120) { this.fInput.set_value(picked); this.queueFind(cx); }
    this.fInput.focus();
    cx.notify();
  }

  closeFind(cx, focus = true) {
    if (!this.find) return;
    this.find = null;
    if (focus) this.handle.focus();
    cx.notify();
  }

  queueFind(cx) {
    const token = ++this.findToken;
    cx.timer.after(220, (cx) => { if (token === this.findToken) this.runFind(cx); });
  }

  runFind(cx) {
    const w = this.current(cx);
    const q = this.fInput.value();
    if (!w?.root || q.trim().length < 2) { this.found = { query: q, hits: [], error: null }; return cx.notify(); }
    const token = this.findToken;
    this.found = { ...(this.found ?? { hits: [] }), query: q, running: true, error: null };
    cx.notify();
    cx.spawn(async (cx) => {
      let hits = [], error = null;
      try { hits = await fsx.search(w.root, q, w.on); } catch (e) { error = String(e?.message ?? e); }
      if (token !== this.findToken) return;
      this.found = { query: q, hits, error, running: false };
      if (this.find) this.find.sel = 0;
      cx.notify();
    });
  }

  pickFind(cx, i) {
    const w = this.current(cx);
    const hit = this.found?.hits[i ?? this.find?.sel ?? 0];
    if (!w || !hit) return;
    this.closeFind(cx, false);
    this.reveal(w, hit.rel, cx);
    this.open(w, hit.rel, cx, { line: hit.line, col: hit.col, length: this.found.query.length }, true);
  }

  findBox(t, w) {
    const f = this.find, found = this.found ?? { hits: [] };
    const hits = found.hits;
    const files = new Map();
    hits.forEach((h, i) => { if (!files.has(h.rel)) files.set(h.rel, []); files.get(h.rel).push([h, i]); });
    const q = found.query ?? "";
    const smart = /[A-Z]/.test(q);
    const line = (h) => {
      const text = h.text.replace(/\t/g, "  ");
      const lead = text.length - text.trimStart().length;
      const s = text.trimStart();
      const at = (smart ? s.indexOf(q) : s.toLowerCase().indexOf(q.toLowerCase()));
      const from = Math.max(0, at - 40);
      if (at < 0) return [div().child(s)];
      return [div().flex_none().child((from ? "…" : "") + s.slice(from, at)), div().flex_none().rounded(2).bg(t.selected).text_color(t.foreground).child(s.slice(at, at + q.length)), div().min_w(0).truncate().child(s.slice(at + q.length))];
    };
    const status = found.running ? "Searching…" : found.error ? found.error
      : q.trim().length < 2 ? "Type at least two characters" : !hits.length ? "No results"
      : `${hits.length}${hits.length >= 600 ? "+" : ""} result${hits.length === 1 ? "" : "s"} in ${files.size} file${files.size === 1 ? "" : "s"}`;
    return h_flex().absolute().top(8).left(0).right(0).justify_center()
      .child(v_flex().id("find").w(680).max_h(520).rounded(8).bg(t.popover).border_1().border_color(t.border).shadow_lg().p(6).gap(4)
        .on_key_down((e, cx) => {
          const k = e.keystroke;
          if (k === "escape") { this.closeFind(cx); cx.stop_propagation(); }
          else if (k === "down") { f.sel = Math.min(hits.length - 1, f.sel + 1); cx.notify(); cx.stop_propagation(); }
          else if (k === "up") { f.sel = Math.max(0, f.sel - 1); cx.notify(); cx.stop_propagation(); }
        })
        .child(h_flex().h(30).px(8).gap(8).items_center().rounded(6).bg(t.input).border_1().border_color(t.accent)
          .child(svg(ICON("search")).size(14).flex_none().text_color(t.dim))
          .child(div().flex_1().min_w(0).child(Input.new(this.fInput))))
        .child(div().px(8).text_size(11).text_color(found.error ? t.ansi1 : t.dim).child(`${status}${smart ? " · case-sensitive" : ""}`))
        .child(v_flex().id("find-list").max_h(440).overflow_y_scrollbar()
          .children([...files].flatMap(([rel, list]) => [
            h_flex().id(`fh-${rel}`).h(24).flex_none().px(6).mt(2).gap(6).items_center()
              .child(image(fileIcon(base(rel))).size(16).flex_none())
              .child(div().flex_none().text_size(12.5).font_medium().child(base(rel)))
              .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(parent(rel)))
              .child(div().flex_none().px(6).rounded(8).bg(t.raised).text_size(10.5).text_color(t.muted).child(String(list.length))),
            ...list.map(([h, i]) => h_flex().id(`fr-${i}`).h(22).flex_none().pl(28).pr(8).gap(8).items_center().rounded(5).cursor_pointer()
              .text_size(12).font_family(mono()).text_color(t.muted)
              .when(i === f.sel, (el) => el.bg(t.selected).text_color(t.foreground))
              .when(i !== f.sel, (el) => el.hover((s) => s.bg(t.hover)))
              .on_click((_e, cx) => this.pickFind(cx, i))
              .child(div().w(34).flex_none().text_right().text_color(t.dim).child(String(h.line)))
              .child(h_flex().flex_1().min_w(0).overflow_hidden().children(line(h)))),
          ]))));
  }

  agentsHere() {
    const space = this.space();
    return agents().filter((a) => a.space === space?.id)
      .sort((a, b) => Number(b.focused) - Number(a.focused) || b.seq - a.seq);
  }

  openSend(w, cx, rel = null) {
    const list = this.agentsHere();
    if (!list.length) { this.message = "No agent in this space to send to"; return cx.notify(); }
    const tab = w.tabs[w.active];
    rel ??= tab?.rel ?? this.selected;
    if (!rel) { this.message = "Open or select a file first"; return cx.notify(); }
    let lines = null;
    if (tab?.state && tab.rel === rel) {
      const text = tab.state.value(), r = tab.state.selected_range();
      const lineAt = (off) => text.slice(0, off).split("\n").length;
      const a = lineAt(r.start), b = lineAt(r.end > r.start && text[r.end - 1] === "\n" ? r.end - 1 : r.end);
      lines = a === b ? `${a}` : `${a}-${b}`;
    }
    this.quick = this.folder = null;
    this.find = null;
    this.send = { rel, lines, agents: list, sel: 0, sending: false, error: null };
    this.sendInput.set_value("");
    this.sendInput.focus();
    cx.notify();
  }

  refFor(w, agent) {
    const s = this.send;
    const abs = this.abs(w, s.rel);
    const cwd = panes().find((p) => p.pane === agent.pane)?.cwd;
    const path = cwd && abs.startsWith(cwd + "/") ? abs.slice(cwd.length + 1) : abs;
    return s.lines ? `${path}:${s.lines}` : path;
  }

  doSend(cx) {
    const w = this.current(cx), s = this.send;
    const agent = s?.agents[s.sel];
    if (!w || !agent || s.sending) return;
    const note = this.sendInput.value().trim();
    if (!note) { s.error = "Say what the agent should do with it"; return cx.notify(); }
    s.sending = true;
    s.error = null;
    cx.notify();
    const text = `${this.refFor(w, agent)} ${note}`;
    cx.spawn(async (cx) => {
      const r = await hc(["send", agent.address, text]).catch((e) => ({ code: 1, stderr: String(e) }));
      if (r.code === 0) {
        this.send = null;
        this.handle.focus();
        this.message = `Sent to ${agent.tab_name || agent.address}`;
      } else {
        s.sending = false;
        s.error = (r.stderr || r.stdout || "Couldn't send").trim().split("\n")[0];
      }
      cx.notify();
    });
  }

  sendBox(t, w) {
    const s = this.send;
    const agentLabel = (a) => (a.pane_name || a.title?.replace(/^[^\p{L}\p{N}]+/u, "") || a.tab_name || a.address).replace(/^[^\p{L}\p{N}]+/u, "");
    return h_flex().absolute().top(8).left(0).right(0).justify_center()
      .child(v_flex().id("send").w(560).rounded(8).bg(t.popover).border_1().border_color(t.border).shadow_lg().p(8).gap(8)
        .on_key_down((e, cx) => {
          const k = e.keystroke;
          if (k === "escape") { this.send = null; this.handle.focus(); cx.notify(); cx.stop_propagation(); }
          else if (k === "tab" || k === "down") { s.sel = (s.sel + 1) % s.agents.length; cx.notify(); cx.stop_propagation(); }
          else if (k === "shift-tab" || k === "up") { s.sel = (s.sel - 1 + s.agents.length) % s.agents.length; cx.notify(); cx.stop_propagation(); }
        })
        .child(h_flex().gap(6).items_center().text_size(12).text_color(t.muted)
          .child(svg(ICON("send")).size(14).flex_none())
          .child(div().flex_none().child("Send"))
          .child(div().id("send-ref").flex_shrink(1).min_w(0).truncate().px(6).py(1).rounded(4).bg(t.raised).text_color(t.foreground).font_family(mono()).text_size(11.5)
            .tooltip(this.refFor(w, s.agents[s.sel])).child(((r) => (r.length > 64 ? "…" + r.slice(-63) : r))(tilde(this.refFor(w, s.agents[s.sel])))))
          .child(div().flex_none().child("to")))
        .child(h_flex().flex_wrap().gap(4)
          .children(s.agents.map((a, i) => h_flex().id(`ag-${i}`).h(24).px(8).gap(6).items_center().rounded(5).cursor_pointer().text_size(12)
            .when(i === s.sel, (el) => el.bg(t.selected).text_color(t.foreground).border_1().border_color(t.accent))
            .when(i !== s.sel, (el) => el.bg(t.raised).text_color(t.muted).hover((st) => st.bg(t.hover)))
            .on_click((_e, cx) => { s.sel = i; this.sendInput.focus(); cx.notify(); })
            .when(Boolean(a.program?.icon), (el) => el.child(a.program.tint ? svg(a.program.icon).size(13) : image(a.program.icon).size(13)))
            .child(div().max_w(180).truncate().child(agentLabel(a)))
            .child(div().size(6).rounded(3).bg(t[a.status] ?? t.dim)))))
        .child(div().h(30).px(8).flex().items_center().rounded(6).bg(t.input).border_1().border_color(t.accent).child(Input.new(this.sendInput)))
        .child(h_flex().gap(8).text_size(11).text_color(s.error ? t.ansi1 : t.dim)
          .child(div().flex_1().child(s.error ?? (s.sending ? "Sending…" : "Enter sends · Tab picks the agent · Esc cancels")))));
  }

  format(w, tab, cx) {
    if (!tab?.state || tab.formatting) return;
    tab.formatting = true;
    this.message = "Formatting…";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const before = tab.state.value();
        const { text, tool } = await fsx.format(this.abs(w, tab.rel), before, w.root, w.on);
        if (tab.state.value() !== before) this.message = "Not applied: the file was edited while formatting";
        else if (text === before) this.message = `Already formatted (${tool})`;
        else {
          tab.state.set_selected_range({ start: 0, end: before.length });
          tab.state.replace(text);
          this.message = `Formatted with ${tool}: review, then save`;
        }
      } catch (e) { this.message = String(e?.message ?? e); }
      tab.formatting = false;
      cx.notify();
    });
  }

  toggleDiff(w, tab, cx) {
    if (!tab?.state) return;
    if (tab.mode === "diff") { tab.mode = "source"; return cx.notify(); }
    tab.mode = "diff";
    this.loadDiff(w, tab, cx);
  }

  loadDiff(w, tab, cx) {
    tab.diff = tab.diff ?? null;
    cx.spawn(async (cx) => {
      try { const abs = this.abs(w, tab.rel), inside = abs.startsWith(w.root + "/"); tab.diff = await fsx.diff(inside ? w.root : parent(abs), inside ? abs.slice(w.root.length + 1) : base(abs), w.on); tab.diffError = null; }
      catch (e) { tab.diffError = String(e?.message ?? e); }
      this.touch(cx);
    });
  }

  diffBody(t, w, tab) {
    if (tab.diffError) return div().flex_1().p(16).text_size(13).text_color(t.ansi1).child(tab.diffError);
    if (!tab.diff) return div().flex_1().p(16).text_size(13).text_color(t.dim).child("Loading diff…");
    if (!tab.diff.length) return div().flex_1().p(16).text_size(13).text_color(t.dim).child("No changes against HEAD");
    const tint = (c, a) => (hex(c) ? `${c}${a}` : undefined);
    const font = mono();
    return v_flex().id(`diff-${tab.rel}`).flex_1().min_h(0).overflow_y_scrollbar().py(6).text_size(12.5).font_family(font)
      .children(tab.diff.map((d, i) => {
        if (d.kind === "hunk") return div().id(`d-${i}`).h(24).flex_none().mt(i ? 6 : 0).px(12).flex().items_center().bg(t.raised).text_color(t.accent).text_size(11.5).truncate().child(d.text);
        const bg = d.kind === "add" ? tint(t.ansi2, "22") : d.kind === "del" ? tint(t.ansi1, "22") : null;
        const fg = d.kind === "add" ? t.ansi2 : d.kind === "del" ? t.ansi1 : t.dim;
        return h_flex().id(`d-${i}`).h(20).flex_none().items_center().cursor_pointer()
          .when(Boolean(bg), (el) => el.bg(bg)).hover((s) => s.bg(t.hover))
          .tooltip(d.new ? `Go to line ${d.new}` : "Removed line")
          .on_click((_e, cx) => { if (d.new) { tab.mode = "source"; this.jump(tab, { line: d.new, col: 1 }); cx.notify(); } })
          .child(div().w(40).flex_none().text_right().pr(6).text_color(t.dim).child(d.old ? String(d.old) : ""))
          .child(div().w(40).flex_none().text_right().pr(6).text_color(t.dim).child(d.new ? String(d.new) : ""))
          .child(div().w(16).flex_none().text_color(fg).child(d.kind === "add" ? "+" : d.kind === "del" ? "−" : ""))
          .child(div().flex_1().min_w(0).whitespace_nowrap().text_color(d.kind === "ctx" ? t.muted : t.foreground).child(d.text.replace(/\t/g, "    ")));
      }));
  }

  updateFilter(cx) {
    const w = this.current(cx);
    if (!w) return;
    const q = this.filterInput.value();
    if (q.trim() && (!w.files || Date.now() - w.filesAt > 30000) && !w.listing) {
      w.listing = true;
      cx.spawn(async (cx) => {
        const root = w.root, files = await fsx.allFiles(root, w.on).catch(() => []);
        w.listing = false;
        if (w.root === root) Object.assign(w, { files, filesAt: Date.now() });
        cx.notify();
      });
    }
    this.filterSel = 0;
    cx.notify();
  }

  filterHits(w) {
    const q = this.filterInput.value();
    return q.trim() && w.files ? fuzzy(w.files, q, 200) : null;
  }

  pickFilter(cx) {
    const w = this.current(cx), hits = w && this.filterHits(w);
    const rel = hits?.[this.filterSel ?? 0];
    if (!rel) return;
    this.reveal(w, rel, cx);
    this.open(w, rel, cx);
  }

  copyPath(w, rel, relative, cx) {
    const text = relative ? rel : this.abs(w, rel);
    cx.spawn(async (cx) => {
      try { await fsx.copyText(text); this.message = `Copied ${text}`; }
      catch (e) { this.message = String(e?.message ?? e); }
      cx.notify();
    });
  }

  /** A drop on folder `dir` (repo-relative, "" for the root): moves files from this tree, copies others in. */
  dropInto(w, dir, paths, cx) {
    cx.spawn(async (cx) => {
      let moved = 0, copied = 0;
      for (const p of paths) {
        const inside = p.startsWith(w.root + "/");
        const rel = inside ? p.slice(w.root.length + 1) : null;
        const target = join(dir, base(p));
        try {
          if (inside) {
            if (rel === target || under(dir, rel)) continue;
            await fsx.rename(p, this.abs(w, target), w.on);
            for (const tab of w.tabs) if (under(tab.rel, rel)) tab.rel = target + tab.rel.slice(rel.length);
            moved++;
          } else if (!w.on) {
            if (await fsx.exists(this.abs(w, target))) throw new Error(`${base(p)} already exists there`);
            const r = await exec("cp", ["-R", "-n", "--", p, this.abs(w, target)]);
            if (r.code !== 0) throw new Error(r.stderr.trim() || `Could not copy ${base(p)}`);
            copied++;
          } else throw new Error("Dropping files from this computer onto another machine isn't supported");
        } catch (e) { this.message = String(e?.message ?? e); }
      }
      if (moved || copied) {
        this.message = [moved && `Moved ${moved}`, copied && `Copied ${copied}`].filter(Boolean).join(", ") + ` into ${dir || base(w.root)}`;
        if (dir) w.expanded.add(dir);
        w.files = null;
        this.saveTabs(w);
        await this.refresh(w, cx);
      }
      cx.notify();
    });
  }

  markColor(t, mark) {
    return mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : mark === "M" ? t.ansi3 : null;
  }

  endDrag() {
    if (!this.drag) return;
    this.drag = null;
    this.saveCfg(this.here());
  }

  setExplorer(on) {
    this.showExplorer = on;
    this.saveCfg(this.here());
  }

  toggleWrap(w) {
    this.cfg.wrap = !this.cfg.wrap;
    for (const x of this.ws.values()) if (x.root === w.root && x.on === w.on) for (const tab of x.tabs) tab.state?.set_soft_wrap(this.cfg.wrap);
    this.saveCfg(w);
    this.message = this.cfg.wrap ? "Word wrap on" : "Word wrap off";
  }

  openGoto(w, cx) {
    const tab = w.tabs[w.active];
    if (!tab?.state) { this.message = "Open a file first"; return cx.notify(); }
    this.quick = this.find = this.send = this.folder = null;
    this.goto = {};
    this.gInput.set_value("");
    this.gInput.focus();
    cx.notify();
  }

  pickGoto(cx) {
    const w = this.current(cx), tab = w?.tabs[w.active];
    const m = /^\s*(\d+)(?:\s*[:,]\s*(\d+))?\s*$/.exec(this.gInput.value());
    this.goto = null;
    if (tab?.state && m) this.jump(tab, { line: Number(m[1]), col: Number(m[2] ?? 1) });
    else this.handle.focus();
    cx.notify();
  }

  gotoBox(t) {
    return h_flex().absolute().top(8).left(0).right(0).justify_center()
      .child(v_flex().id("goto").w(300).rounded(8).bg(t.popover).border_1().border_color(t.border).shadow_lg().p(6)
        .on_key_down((e, cx) => { if (e.keystroke === "escape") { this.goto = null; this.handle.focus(); cx.notify(); cx.stop_propagation(); } })
        .child(div().h(30).px(8).flex().items_center().rounded(6).bg(t.input).border_1().border_color(t.accent).child(Input.new(this.gInput))));
  }

  lineCol(tab) {
    if (!tab?.state) return null;
    const text = tab.state.value();
    if (text.length > 4_000_000) return null;
    const r = tab.state.selected_range();
    const before = text.slice(0, r.start);
    const line = before.split("\n").length;
    const col = r.start - before.lastIndexOf("\n");
    const sel = r.end - r.start;
    return `Ln ${line}, Col ${col}${sel ? ` (${sel} selected)` : ""}`;
  }

  /** Takes a file a terminal link click handed over (link.js) and opens it here. */
  takeLink(cx) {
    const pending = shared("editor.link");
    if (!pending || Date.now() - pending.at > 30000) return;
    const space = this.space();
    if (pending.space && space?.id !== pending.space) return;
    const w = this.current(cx);
    if (!w?.root) return;
    setShared("editor.link", null);
    if ((pending.machine ?? null) !== (w.on ?? null)) { this.message = `${pending.path} is on ${pending.machine ?? "this computer"}, not this space's machine`; return cx.notify(); }
    let rel = pending.path;
    if (rel.startsWith(w.root + "/")) rel = rel.slice(w.root.length + 1);
    if (!isAbs(rel)) this.reveal(w, rel, cx);
    this.open(w, rel, cx, pending.line ? { line: pending.line, col: pending.column ?? 1 } : null, true);
    this.fitPanel();
    cx.notify();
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
        : [["file", "Open", (cx) => this.open(w, rel, cx)], this.agentsHere().length > 0 && ["send", "Send to Agent…", (cx) => this.openSend(w, cx, rel)]],
      [["pencil", "Rename", () => this.startPrompt(w, "rename", parent(rel), rel)], !w.on && ["external", "Open in VS Code", (cx) => this.openVSCode(w, dir ? null : rel, cx)]],
      dir ? [["folder", "Open as Root Folder", (cx) => this.chooseRoot(w, this.abs(w, rel), true, cx)]] : [],
      [["file", "Copy Path", (cx) => this.copyPath(w, rel, false, cx)], ["file", "Copy Relative Path", (cx) => this.copyPath(w, rel, true, cx)]],
      [["trash", "Delete", () => { this.menu = { rel, dir, x, y, confirm: true }; }, true]],
    ].map((g) => g.filter(Boolean)).filter((g) => g.length);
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
    return this.menuPopup(t, "ctx", groups, x, y, () => { this.menu = null; });
  }

  /**
   * A right-click menu at (x, y) in its parent: `groups` of [icon, label, fn, danger, hint] items,
   * divided by lines. `close` runs on a pick or a click elsewhere.
   */
  menuPopup(t, id, groups, x, y, close) {
    const item = ([icon, label, fn, danger, hint], key) => h_flex().id(`${id}-${key}`).h(26).px(8).gap(8).items_center().rounded(5).cursor_pointer()
      .text_color(danger ? t.ansi1 : t.foreground).hover((s) => s.bg(danger ? t.raised : t.selected))
      .on_click((_e, cx) => { cx.stop_propagation(); this.claim(); close(); fn(cx); cx.notify(); })
      .child(svg(ICON(icon)).size(14).flex_none().text_color(danger ? t.ansi1 : t.muted))
      .child(div().flex_1().pr(6).whitespace_nowrap().child(label))
      .when(Boolean(hint), (el) => el.child(div().flex_none().pl(12).text_size(11).text_color(t.dim).child(hint)));
    const kids = groups.map((g) => g.filter(Boolean)).filter((g) => g.length)
      .flatMap((g, gi) => [...(gi ? [div().h(1).mx(4).my(3).bg(t.border)] : []), ...g.map((it, i) => item(it, `${gi}-${i}`))]);
    const content = v_flex().id(`${id}-menu`).flex_none().p(4).gap(1).rounded(8).bg(t.popover).border_1().border_color(t.border).shadow_lg().text_size(12.5)
      .on_mouse_down_out((e, cx) => { if (e.button === "left") { close(); cx.notify(); } })
      .children(kids);
    return div().absolute().left(x).top(y).child(Popup.new(id, div().size(0)).anchor("top_left").content(content));
  }

  /** The right-click menu of a file tab. */
  tabContextMenu(t, w, tab) {
    const inside = !isAbs(tab.rel);
    const groups = [
      [inside && ["folder", "Reveal in Explorer", (cx) => this.revealTab(w, tab, cx)],
        tab.temp && ["pencil", "Keep Open", () => { tab.temp = false; this.saveTabs(w); }]],
      [["x", "Close", (cx) => this.closeTab(w, w.tabs.indexOf(tab), false, cx), false, "Ctrl+W"]],
      [["file", "Copy Path", (cx) => this.copyPath(w, tab.rel, false, cx)],
        inside && ["file", "Copy Relative Path", (cx) => this.copyPath(w, tab.rel, true, cx)],
        !w.on && ["external", "Open in VS Code", (cx) => this.openVSCode(w, tab.rel, cx)],
        this.agentsHere().length > 0 && ["send", "Send to Agent…", (cx) => this.openSend(w, cx, tab.rel)]],
    ];
    const { x, y } = this.tabMenu;
    return this.menuPopup(t, "tabctx", groups, x, y, () => { this.tabMenu = null; });
  }

  /** Shows a tab's file in the explorer: opens its folders, selects it and scrolls to it. */
  revealTab(w, tab, cx) {
    if (isAbs(tab.rel)) { this.message = `${tilde(tab.rel)} is outside this folder`; return cx.notify(); }
    this.setExplorer(true);
    this.filterInput.set_value("");
    this.reveal(w, tab.rel, cx);
    cx.notify();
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
      if (this.scrollTo?.rel === rel) { this.treeScroll.scroll_to_item(out.length); this.scrollTo = null; }
      else if (this.scrollTo && Date.now() > this.scrollTo.until) this.scrollTo = null;
      out.push(h_flex().id(`row-${rel}`).relative().h(24).flex_none().pl(10 + depth * 14).pr(8).gap(6).items_center().cursor_pointer()
        .when(sel, (el) => el.bg(t.selected))
        .when(!sel, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click((ev, cx) => { this.claim(); this.menu = null; this.selected = rel; e.dir ? (ev.click_count < 2 && this.toggleDir(w, rel, cx)) : this.open(w, rel, cx, null, ev.click_count < 2); cx.notify(); })
        .drag_paths([this.abs(w, rel)], { on: w.on })
        .when(e.dir, (el) => el.on_drop((ev, cx) => this.dropInto(w, rel, ev.paths, cx)))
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

  filterRows(t, w) {
    const hits = this.filterHits(w) ?? [];
    if (!hits.length) return [div().p(10).text_size(12).text_color(t.dim).child(w.listing ? "Listing files…" : "No matching files")];
    return hits.map((rel, i) => h_flex().id(`flt-${i}`).h(24).flex_none().px(10).gap(6).items_center().cursor_pointer()
      .when(i === (this.filterSel ?? 0), (el) => el.bg(t.selected))
      .when(i !== (this.filterSel ?? 0), (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((ev, cx) => { this.claim(); this.filterSel = i; this.reveal(w, rel, cx); this.open(w, rel, cx, null, ev.click_count < 2); })
      .drag_paths([this.abs(w, rel)], { on: w.on })
      .child(image(fileIcon(base(rel))).size(16).flex_none())
      .child(div().flex_none().text_color(this.markColor(t, w.marks.files[rel]) ?? t.foreground).child(base(rel)))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(parent(rel))));
  }

  explorer(t, w) {
    const rootName = w.root ? base(w.root) || w.root : "";
    return v_flex().id("explorer").w(this.explorerW).flex_none().h_full().min_h(0).bg(t.chrome).border_r(1).border_color(t.border).rounded_tl(9)
      .on_mouse_down("left", (_e, cx) => this.focusChrome(cx))
      .child(h_flex().h(34).flex_none().pl(12).pr(6).gap(2).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(11).font_semibold().text_color(t.dim).child("EXPLORER"))
        .child(this.iconButton(t, "x-newfile", "plus", "New File", () => this.startPrompt(w, "new-file", this.targetDir(w))))
        .child(this.iconButton(t, "x-newfolder", "folder-plus", "New Folder", () => this.startPrompt(w, "new-folder", this.targetDir(w))))
        .child(this.iconButton(t, "x-search", "search", "Search in Files (Ctrl+Shift+F)", (cx) => this.openFind(w, cx)))
        .child(this.iconButton(t, "x-refresh", "refresh", "Refresh Explorer", (cx) => { w.files = null; cx.spawn(async (cx) => { await this.refresh(w, cx); }); }))
        .when(!w.on, (el) => el.child(this.iconButton(t, "x-vscode", "external", "Open in VS Code", (cx) => this.openVSCode(w, null, cx))))
        .child(this.iconButton(t, "x-hide", "panel-left-close", "Hide Explorer (Ctrl+B)", () => this.setExplorer(false))))
      .child(div().px(8).pb(4).flex_none()
        .child(h_flex().h(26).px(6).gap(6).items_center().rounded(5).bg(t.input).border_1().border_color(this.filterInput.value() ? t.accent : t.border)
          .on_key_down((e, cx) => {
            const hits = this.filterHits(w) ?? [];
            if (e.keystroke === "escape") { this.filterInput.set_value(""); this.handle.focus(); cx.notify(); cx.stop_propagation(); }
            else if (e.keystroke === "down") { this.filterSel = Math.min(hits.length - 1, (this.filterSel ?? 0) + 1); cx.notify(); cx.stop_propagation(); }
            else if (e.keystroke === "up") { this.filterSel = Math.max(0, (this.filterSel ?? 0) - 1); cx.notify(); cx.stop_propagation(); }
          })
          .child(svg(ICON("search")).size(12).flex_none().text_color(t.dim))
          .child(div().flex_1().min_w(0).text_size(12).child(Input.new(this.filterInput)))))
      .child(this.rootRow(t, w, rootName))
      .child(v_flex().id("tree").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.treeScroll).pb(8).text_size(13)
        .on_drop((ev, cx) => this.dropInto(w, "", ev.paths, cx))
        .children(this.filterHits(w) ? this.filterRows(t, w) : this.rows(t, w, "", 0, []))
        .when(Boolean(w.error), (el) => el.child(div().p(10).text_size(12).text_color(t.ansi1).child(w.error)))
        .when(!w.error && !w.entries.get("")?.length, (el) => el.child(div().p(10).text_size(12).text_color(t.dim).child(w.root ? (w.loading ? "Loading…" : "Empty folder") : "Finding folder…"))));
  }

  /** The root's name over the tree, with its branch when it is a worktree; opens the folder picker. */
  rootRow(t, w, rootName) {
    const wt = w.worktrees.find((x) => x.path === w.root);
    return h_flex().id("root-folder").h(24).flex_none().px(12).gap(6).items_center().text_size(11).text_color(t.muted).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(`${tilde(w.root ?? "")} · Change Root Folder or Worktree (Ctrl+Alt+R)`)
      .on_click((_e, cx) => { this.claim(); if (w.root && Date.now() - (this.folderShutAt ?? 0) > 250) this.openFolder(w, cx); })
      .child(div().min_w(0).truncate().font_semibold().child(rootName.toUpperCase()))
      .when(Boolean(wt), (el) => el.child(div().min_w(0).truncate().text_color(wt.main ? t.dim : t.accent).child(branchOf(wt))))
      .child(svg(ICON("chevron-down")).size(12).flex_none().text_color(t.dim));
  }

  tabStrip(t, w) {
    const names = w.tabs.map((x) => base(x.rel));
    return h_flex().id("tabs").h(34).flex_none().bg(t.chrome).border_b(1).border_color(t.border).overflow_x_scroll().rounded_tr(9)
      .when(!this.showExplorer, (el) => el.rounded_tl(9))
      .on_mouse_down("left", (_e, cx) => this.focusChrome(cx))
      .when(!this.showExplorer, (el) => el.child(div().pl(6).flex().items_center().child(this.iconButton(t, "show-explorer", "panel-left-open", "Show Explorer (Ctrl+B)", () => this.setExplorer(true)))))
      .children(w.tabs.map((tab, i) => {
        const on = i === w.active;
        const color = this.markColor(t, w.marks.files[tab.rel]) ?? (fsx.isIgnored(w.marks, tab.rel) ? t.dim : null);
        const dup = names.filter((n) => n === names[i]).length > 1;
        return h_flex().id(`tab-${i}`).relative().h_full().flex_none().pl(12).pr(6).gap(6).items_center().cursor_pointer().border_r(1).border_color(t.border)
          .when(on, (el) => el.bg(t.background).text_color(t.foreground).child(div().absolute().left(0).right(0).bottom(0).h(2).bg(t.accent)))
          .when(!on, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover)))
          .on_mouse_down("left", (ev, cx) => { this.claim(); w.active = i; this.selected = tab.rel; if (ev.click_count > 1) tab.temp = false; this.saveTabs(w); cx.notify(); })
          .when(Boolean(tab.temp), (el) => el.tooltip("Preview: double-click or edit to keep"))
          .on_mouse_down("middle", (_e, cx) => { this.claim(); this.closeTab(w, i, false, cx); })
          .on_mouse_down("right", (ev, cx) => { this.claim(); this.menu = null; this.tabMenu = { rel: tab.rel, x: ev.local_position?.x ?? 12, y: ev.local_position?.y ?? 20 }; cx.notify(); })
          .when(this.tabMenu?.rel === tab.rel, (el) => el.child(this.tabContextMenu(t, w, tab)))
          .child(image(fileIcon(names[i])).size(17).flex_none())
          .child(div().text_size(12.5).text_color(color ?? (on ? t.foreground : t.muted)).when(tab.gone, (el) => el.line_through())
            .when(Boolean(tab.temp), (el) => el.opacity(0.7).underline()).child(names[i]))
          .when(dup, (el) => el.child(div().text_size(11).text_color(t.dim).child(parent(tab.rel) || "/")))
          .child(div().id(`tab-x-${i}`).size(18).flex().items_center().justify_center().rounded(4).hover((s) => s.bg(t.raised))
            .on_click((_e, cx) => { this.claim(); this.closeTab(w, i, false, cx); })
            .child(tab.dirty ? div().size(8).rounded(4).bg(t.foreground) : svg(ICON("x")).size(12).text_color(on ? t.muted : t.dim)));
      }))
      .child(div().flex_1())
      .map((el) => {
        const tab = w.tabs[w.active];
        if (!tab?.state || (tab.kind !== "markdown" && tab.kind !== "html")) return el;
        return el.child(div().flex_none().pl(8).child(this.textButton(t, "toggle-preview", tab.mode === "preview" ? "Source" : "Preview", () => this.togglePreview(tab))));
      })
      .map((el) => {
        const tab = w.tabs[w.active];
        if (!tab?.state) return el;
        const changed = Boolean(w.marks.files[tab.rel]) || isAbs(tab.rel) || tab.mode === "diff";
        return el.child(h_flex().flex_none().px(6).gap(2).items_center()
          .when(changed, (r) => r.child(div().flex_none().rounded(5).when(tab.mode === "diff", (d) => d.bg(t.selected))
            .child(this.iconButton(t, "diff", "diff", tab.mode === "diff" ? "Back to Source (Ctrl+Shift+D)" : "Diff against HEAD (Ctrl+Shift+D)", (cx) => this.toggleDiff(w, tab, cx)))))
          .when(tab.mode === "source", (r) => r.child(this.iconButton(t, "format", "format", "Format Document (Shift+Alt+F)", (cx) => this.format(w, tab, cx))))
          .when(this.agentsHere().length > 0, (r) => r.child(this.iconButton(t, "send-agent", "send", "Send to Agent (Ctrl+Shift+A)", (cx) => this.openSend(w, cx)))));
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
    return null;
  }

  info(tab) {
    const p = tab.preview;
    if (tab.mode === "diff") return "diff vs HEAD";
    if (tab.kind === "image") return p ? [p.width && `${p.width} × ${p.height}`, formatBytes(p.bytes), `${Math.round((tab.view?.scale ?? this.imageFit(tab)) * 100)}%`].filter(Boolean).join(" · ") : "image";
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
      if (!p && tab.big) return v_flex().flex_1().p(16).gap(10).text_size(13)
        .child(div().text_color(t.muted).child(`${base(tab.rel)} is ${formatBytes(tab.big)} on ${w.on}. Copy it here to show it?`))
        .child(h_flex().child(this.textButton(t, "copy-big", "Copy and show", (cx) => { tab.allowBig = true; tab.big = null; this.loadPreview(w, tab, cx); }, true)));
      if (!p) return note(tab.progress ?? (w.on ? `Copying from ${w.on}…` : "Loading…"), t.dim);
      const maxW = Math.max(40, avail.width - 48), maxH = Math.max(40, avail.height - 48);
      const nw = p.width ?? maxW * 0.8, nh = p.height ?? maxH * 0.8;
      const v = tab.view ?? { scale: this.imageFit(tab), x: 0, y: 0 };
      const iw = Math.max(1, Math.round(nw * v.scale)), ih = Math.max(1, Math.round(nh * v.scale));
      return div().id(`img-${tab.rel}`).relative().flex_1().min_h(0).size_full().overflow_hidden()
        .map((el) => (this.pan ? el.cursor_grabbing() : el.cursor_grab()))
        .on_scroll_wheel((e, cx) => {
          const steps = this.wheelSteps(e);
          if (!steps) return;
          const at = e.local_position ?? null;
          for (let i = 0; i < Math.abs(steps); i++) this.zoomImage(tab, steps > 0 ? 1.1 : 1 / 1.1, at);
          cx.stop_propagation();
          cx.notify();
        })
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          this.claim();
          if (e.click_count > 1) { this.zoomImage(tab, null); this.pan = null; return cx.notify(); }
          const cur = tab.view ?? { scale: this.imageFit(tab), x: 0, y: 0 };
          tab.view = cur;
          this.pan = { tab, x: e.position.x, y: e.position.y, vx: cur.x, vy: cur.y };
          cx.notify();
        })
        .tooltip("Scroll to zoom · drag to move · double-click to fit")
        .child(image(p.path).absolute().w(iw).h(ih)
          .left(Math.round((avail.width - iw) / 2 + v.x)).top(Math.round((avail.height - ih) / 2 + v.y)));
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
    if (tab.fontSize !== this.fontSize) this.makeState(w, tab, tab.state.value());
    if (tab.mode === "preview") {
      const src = tab.state.value();
      const fm = tab.kind === "markdown" ? splitFrontmatter(src) : null;
      const view = tab.kind === "html" ? TextView.html(`html-${tab.rel}`, src) : TextView.markdown(`md-${tab.rel}`, fm ? fm.body : src);
      view.on_link_click((url, cx) => { this.claim(); this.followLink(w, tab, url, cx); });
      if (!fm) return div().flex_1().min_h(0).px(28).py(20).text_size(this.fontSize + 1).child(view.selectable(true).scrollable(true).size_full());
      // With frontmatter, the card and the document scroll together.
      return v_flex().id(`mdfm-${tab.rel}`).flex_1().min_h(0).overflow_y_scrollbar().px(28).py(20).text_size(this.fontSize + 1)
        .child(this.frontmatterCard(t, w, tab, fm))
        .child(view.selectable(true).scrollable(false).w_full());
    }
    return Editor.new(tab.state).flex_1().min_h(0);
  }

  /**
   * A link clicked in a preview. Web links go to the browser. Paths (relative to the file,
   * "/"-rooted at the repo, or absolute) open as a file tab, or show and expand the folder.
   * "#L12" or "#L12C4" on a file link jumps to that line.
   */
  followLink(w, tab, url, cx) {
    const u = String(url ?? "").trim();
    if (/^https?:\/\//i.test(u)) return cx.open_url(u);
    if (/^[a-z][a-z0-9+.-]+:/i.test(u) && !/^file:/i.test(u)) { this.message = `Can't open ${u}`; return cx.notify(); }
    let path = u.replace(/^file:\/\//i, "");
    const hash = path.indexOf("#"), frag = hash >= 0 ? path.slice(hash + 1) : "";
    if (hash >= 0) path = path.slice(0, hash);
    path = path.replace(/\?.*$/, "");
    try { path = decodeURIComponent(path); } catch {}
    path = path.replace(/\\/g, "/");
    if (!path) return; // an anchor in this document
    const m = /^L(\d+)(?:C(\d+))?/.exec(frag);
    const at = m ? { line: Number(m[1]), col: Number(m[2] ?? 1) } : null;
    const absolute = /^[a-z]:\//i.test(path) || path.startsWith(w.root + "/");
    const tries = absolute ? [path] : path.startsWith("/") ? [w.root + path, path] : [`${parent(this.abs(w, tab.rel))}/${path}`];
    cx.spawn(async (cx) => {
      for (const cand of tries.map(normalize)) {
        const kind = await fsx.kindAt(cand, w.on);
        if (!kind) continue;
        const inside = cand === w.root || cand.startsWith(w.root + "/");
        const rel = cand === w.root ? "" : inside ? cand.slice(w.root.length + 1) : cand;
        if (kind === "dir") {
          if (!inside) { this.message = `${tilde(cand)} is outside this folder`; return cx.notify(); }
          this.setExplorer(true);
          this.filterInput.set_value("");
          if (rel) { this.reveal(w, rel, cx); this.expand(w, rel, cx); }
        } else {
          if (!inside && !cand.startsWith("/")) { this.message = `${tilde(cand)} is outside this folder`; return cx.notify(); }
          if (inside) this.reveal(w, rel, cx);
          this.open(w, rel, cx, at);
        }
        return cx.notify();
      }
      this.message = `Not found: ${u}`;
      cx.notify();
    });
  }

  /** A Markdown file's frontmatter as a collapsible list of properties above its preview. */
  frontmatterCard(t, w, tab, fm) {
    const open = this.store.getItem("fmHidden") !== "1";
    const size = Math.max(FONT_MIN, this.fontSize - 1);
    const chip = (text, i) => div().flex_none().px(7).py(1).rounded(4).bg(t.raised).text_color(t.foreground).child(text);
    const value = (f, i) => {
      if (f.kind === "list") return f.value.length
        ? h_flex().flex_wrap().gap(4).children(f.value.map(chip))
        : div().text_color(t.dim).child("none");
      if (f.kind === "bool") return div().text_color(f.value ? t.ansi2 : t.ansi1).child(f.value ? "true" : "false");
      if (f.kind === "empty") return div().text_color(t.dim).child("—");
      if (f.kind === "block") return v_flex().font_family(mono()).text_size(size - 1).text_color(t.muted).children(f.value.split("\n").map((l) => div().whitespace_nowrap().child(l || " ")));
      if (/^https?:\/\/\S+$/.test(f.value)) return div().id(`fm-link-${i}`).min_w(0).truncate().cursor_pointer().text_color(t.ansi4).hover((s) => s.underline())
        .on_click((_e, cx) => { this.claim(); cx.open_url(f.value); }).child(f.value);
      return v_flex().text_color(t.foreground).children(f.value.split("\n").map((l) => div().whitespace_normal().child(l || " ")));
    };
    return v_flex().id(`fm-${tab.rel}`).flex_none().w_full().mb(18).rounded(8).border_1().border_color(t.border).bg(t.chrome).text_size(size)
      .child(h_flex().id("fm-head").h(30).px(10).gap(6).items_center().cursor_pointer().rounded(8).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.claim(); try { this.store.setItem("fmHidden", open ? "1" : "0"); } catch {} cx.notify(); })
        .child(svg(ICON(`chevron-${open ? "down" : "right"}`)).size(12).flex_none().text_color(t.dim))
        .child(div().text_size(10.5).font_semibold().text_color(t.dim).child("PROPERTIES"))
        .child(div().text_size(10.5).text_color(t.dim).child(`${fm.fields.length}${fm.lang === "toml" ? " · toml" : ""}`)))
      .when(open && fm.fields.length > 0, (el) => el.child(v_flex().px(10).pt(2).pb(10).gap(6).border_t(1).border_color(t.border)
        .children(fm.fields.map((f, i) => h_flex().gap(14).items_start().pt(i ? 0 : 6)
          .child(div().w(150).flex_none().truncate().text_color(t.muted).child(f.key))
          .child(div().flex_1().min_w(0).child(value(f, i)))))));
  }

  /** Whole zoom steps in a wheel event (positive = in): one per line, or per 40px of a trackpad. */
  wheelSteps(e) {
    const dy = e.delta_lines?.y;
    if (dy) return Math.sign(dy) * Math.max(1, Math.round(Math.abs(dy)));
    if (e.touch_phase === "started") this.wheel = 0;
    this.wheel += e.delta.y;
    const steps = Math.trunc(this.wheel / 40);
    this.wheel -= steps * 40;
    return steps;
  }

  emptyState(t) {
    const line = (k, label) => h_flex().gap(16).child(div().w(140).text_right().text_color(t.dim).child(k)).child(div().text_color(t.muted).child(label));
    return v_flex().flex_1().items_center().justify_center().gap(8).text_size(13)
      .child(line("Ctrl+P", "Go to file"))
      .child(line("Ctrl+Shift+F", "Search in files"))
      .child(line("Ctrl+Shift+A", "Send to agent"))
      .child(line("Ctrl+G", "Go to line"))
      .child(line("Shift+Alt+F", "Format document"))
      .child(line("Ctrl+Shift+D", "Diff against HEAD"))
      .child(line("Alt+Z", "Word wrap"))
      .child(line("Ctrl+S", "Save"))
      .child(line("Ctrl+W", "Close tab"))
      .child(line("Ctrl+B", "Toggle explorer"))
      .child(line("Ctrl+Alt+R", "Change root folder"))
      .when(this.follow, (el) => el.child(line("Ctrl+Alt+S", "Move right / below"))
        .child(line("Ctrl+Alt+F", "Float / dock")))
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
          .children(q.results.flatMap((rel, i) => {
            const info = (w.recent ?? []).find((r) => r.rel === rel);
            const header = (label) => div().h(22).flex_none().px(8).pt(4).text_size(10.5).font_semibold().text_color(t.dim).child(label);
            const row = h_flex().id(`q-${i}`).h(26).flex_none().px(8).gap(8).items_center().rounded(5).cursor_pointer()
              .when(i === q.sel, (el) => el.bg(t.selected))
              .when(i !== q.sel, (el) => el.hover((s) => s.bg(t.hover)))
              .on_click((_e, cx) => { q.sel = i; this.pickQuick(cx); })
              .child(image(fileIcon(base(rel))).size(17).flex_none())
              .child(div().flex_none().text_size(13).text_color(this.markColor(t, w.marks.files[rel]) ?? t.foreground).child(base(rel)))
              .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(parent(rel)))
              .when(Boolean(info), (el) => el.child(this.changeStats(t, info)));
            const heads = [];
            if (q.recentCount && i === 0) heads.push(header("RECENTLY CHANGED"));
            if (q.recentCount && i === q.recentCount) heads.push(header("ALL FILES"));
            return [...heads, row];
          }))
          .when(!w.files, (el) => el.child(div().p(8).text_size(12).text_color(t.dim).child("Listing files…")))
          .when(Boolean(w.files) && !q.results.length, (el) => el.child(div().p(8).text_size(12).text_color(t.dim).child("No matching files")))));
  }

  /** The dropdown under the root's name: worktrees and ways to pick another root, or the folder path box. */
  folderMenu(t, w) {
    const f = this.folder, repo = w.worktrees.find((wt) => wt.main)?.path;
    const room = Math.max(90, Math.min(WT_LIST_MAX, (this.bodySize?.height ?? 500) - 150));
    const where = (p) => (repo && p !== repo && p.startsWith(repo + "/") ? p.slice(repo.length + 1) : w.on ? p : tilde(p));
    const row = (i, on) => h_flex().id(`fd-${i}`).flex_none().px(8).gap(8).items_center().rounded(5).cursor_pointer()
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.when(i === f.sel, (x) => x.bg(t.hover)).hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => { cx.stop_propagation(); this.claim(); this.pickFolder(cx, i); });
    const place = (icon, name, line, i, on, main) => row(i, on).h(WT_ROW)
      .child(svg(ICON(icon)).size(14).flex_none().text_color(on ? t.accent : t.muted))
      .child(v_flex().flex_1().min_w(0)
        .child(h_flex().gap(6).items_center()
          .child(div().min_w(0).truncate().text_color(t.foreground).child(name))
          .when(main, (el) => el.child(div().flex_none().px(5).rounded(3).bg(t.raised).text_size(10.5).text_color(t.muted).child("main"))))
        .child(div().truncate().text_size(11).text_color(t.dim).child(line)));
    const list = (rows) => div().relative().flex_none().h(Math.min(room, rows.length * (WT_ROW + 1)))
      .child(v_flex().id("fd-list").size_full().overflow_y_scroll().track_scroll(this.folderScroll).when(rows.length * (WT_ROW + 1) > room, (el) => el.pr(12)).gap(1).children(rows))
      .when(rows.length * (WT_ROW + 1) > room, (el) => el.child(Scrollbar.vertical("fd-list").mode("always").absolute().inset_0()));
    const note = (text) => div().px(8).py(4).text_size(11.5).text_color(t.dim).child(text);
    const action = (r, i) => row(i, false).h(26)
      .child(svg(ICON(r.other ? "folder" : r.back ? "refresh" : "code")).size(14).flex_none().text_color(t.muted))
      .child(div().flex_none().text_color(t.foreground).child(r.other ? "Other folder…" : r.back ? "Back to main checkout" : "Follow the terminal"))
      .when(Boolean(r.follow), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(w.pinned ? base(r.path) : "on")));
    const trees = f.results.filter((r) => r.wt), rest = f.results.slice(trees.length);
    return h_flex().absolute().left(6).right(6).top(90).items_start()
      .child(v_flex().id("folder-menu").min_w(0).max_w(520).when(f.typing, (el) => el.w(Math.max(260, this.explorerW + 80))).p(4).gap(1).rounded(8)
        .bg(t.popover).border_1().border_color(t.border).shadow_lg().text_size(12.5)
        .on_mouse_down_out((e, cx) => { if (e.button === "left") { this.folder = null; this.folderShutAt = Date.now(); cx.notify(); } })
        .on_scroll_wheel((_e, cx) => cx.stop_propagation())
        .map((el) => (f.typing
          ? el.child(div().h(28).mb(3).px(8).flex().flex_none().items_center().rounded(5).bg(t.input).border_1().border_color(t.accent).child(Input.new(this.dInput)))
            .child(list(f.results.map((r, i) => place("folder", base(r.path) || "/", where(r.path), i, i === f.sel, false))))
            .when(!f.results.length, (x) => x.child(note(f.loading ? "Finding folders…" : "No matching folders")))
          : el.when(trees.length > 0, (x) => x
            .child(div().h(22).px(8).pt(4).text_size(10.5).font_semibold().text_color(t.dim).child("WORKTREES"))
            .child(list(trees.map(({ wt }, i) => place(wt.main ? "folder" : "diff", base(wt.path), `${branchOf(wt)} · ${where(wt.path)}`, i, wt.path === w.root, wt.main))))
            .when(trees.length < 2, (y) => y.child(note(f.loading ? "Looking for worktrees…" : "No other worktrees in this repo")))
            .child(div().h(1).mx(4).my(3).bg(t.border)))
            .children(rest.map((r, i) => action(r, trees.length + i))))));
  }

  render(cx) {
    if (!this.inPlace()) return div();
    const t = theme();
    const w = this.current(cx);
    this.comeForward(w);
    this.syncCfg(w);
    const float = this.follow && floatOpen() ? this.floatSize() : null;
    const below = dock() === "below";
    if (w?.stale && w.root && this.visible()) {
      w.stale = false;
      cx.spawn(async (cx) => {
        await this.refresh(w, cx);
        for (const tab of w.tabs) await this.checkDisk(w, tab, cx);
        cx.notify();
      });
    }
    const tab = w?.tabs[w.active];
    if (tab && !tab.state && tab.text != null) { this.makeState(w, tab, tab.text); tab.text = null; }
    const body = tab?.mode === "diff" ? this.diffBody(t, w, tab) : this.body(t, w, tab);
    const banner = w ? this.banner(t, w, tab) : null;
    const focus = this.inner || this.handle.is_focused();
    this.shownFocus = focus;
    const hint = focus && !this.inner && tab?.state && tab.mode === "source" ? "Click in the file to edit" : null;
    const where = tab?.mode === "source" ? this.lineCol(tab) : null;
    return v_flex().id("editor-root").relative().map((el) => (float ? el.w(float.width).h(float.height).my(-FLOAT_PAD_Y) : el.size_full())).min_h(0).bg(t.background).text_color(t.foreground).track_focus(this.handle)
      .rounded(float ? 11 : 10).border_1().border_color(focus ? t.accent : float ? t.background : t.border).overflow_hidden()
      .on_mouse_down("left", (_e, cx) => { this.claim(); this.endDrag(); if (float) cx.stop_propagation(); })
      .when(Boolean(float), (el) => el
        .on_window_mouse_move((e, cx) => this.floatDrag(e, cx))
        .on_window_mouse_up("left", (_e, cx) => this.endSizing(cx)))
      .on_key_down((e, cx) => { if (w && this.folder?.id === w.id) this.folderKey(e, cx); else if ((this.menu || this.tabMenu) && e.keystroke === "escape") { this.menu = this.tabMenu = null; cx.notify(); } })
      .on_mouse_move((e, cx) => {
        if (this.pan) {
          const v = this.pan.tab.view;
          if (v) { v.x = this.pan.vx + e.position.x - this.pan.x; v.y = this.pan.vy + e.position.y - this.pan.y; cx.notify(); }
          return;
        }
        if (!this.drag) return;
        const next = Math.round(Math.min(EXPLORER_MAX, Math.max(EXPLORER_MIN, this.drag.w + e.position.x - this.drag.x)));
        if (next !== this.explorerW) { this.explorerW = next; cx.notify(); }
      })
      .on_mouse_up("left", (_e, cx) => { if (this.pan) { this.pan = null; cx.notify(); } if (this.drag) { this.endDrag(); cx.notify(); } })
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
            .on_scroll_wheel((e, cx) => {
              if (!e.modifiers.control || !tab || tab.kind === "image") return;
              const steps = this.wheelSteps(e);
              if (steps) this.zoom(w, tab, steps, cx);
              cx.stop_propagation();
            })
            .on_size_change((size, cx) => {
              const s = this.bodySize;
              if (!s || Math.abs(s.width - size.width) > 2 || Math.abs(s.height - size.height) > 2) { this.bodySize = size; cx.notify(); }
            })
            .child(body))))
      .child(h_flex().id("status").h(22).flex_none().px(10).gap(12).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.5).text_color(t.dim).rounded_b(9)
        .on_mouse_down("left", (_e, cx) => this.focusChrome(cx))
        .when(Boolean(w?.on), (el) => el.child(div().flex_none().px(5).rounded(3).bg(t.raised).text_color(t.muted).child(w.on)))
        .child(div().flex_1().min_w(0).truncate().child(tilde(tab ? tab.rel : w?.root ?? "")))
        .when(Boolean(hint), (el) => el.child(div().flex_none().text_color(t.accent).child(hint)))
        .when(Boolean(this.message) && !hint, (el) => el.child(div().flex_none().max_w(320).truncate().text_color(t.muted).child(this.message)))
        .when(Boolean(where), (el) => el.child(div().flex_none().child(where)))
        .when(Boolean(tab?.state) && tab.mode === "source", (el) => el.child(div().id("wrap-toggle").flex_none().cursor_pointer().hover((s) => s.text_color(t.foreground))
          .text_color(this.cfg.wrap ? t.muted : t.dim).tooltip("Word wrap (Alt+Z)")
          .on_click((_e, cx) => { this.toggleWrap(w); cx.notify(); }).child(this.cfg.wrap ? "Wrap" : "No wrap")))
        .when(Boolean(tab), (el) => el.child(div().flex_none().child(this.info(tab))))
        .when(Boolean(tab?.dirty), (el) => el.child(div().flex_none().text_color(t.ansi3).child("unsaved")))
        .when(this.follow, (el) => el.child(h_flex().flex_none().gap(2)
          .child(this.iconButton(t, "place-dock", below ? "panel-right" : "panel-bottom", below ? "Move to the Right (Ctrl+Alt+S)" : "Move Below (Ctrl+Alt+S)", (cx) => this.setPlace("dock", cx)))
          .child(this.iconButton(t, "place-float", float ? "dock" : "float", float ? "Dock Beside the Panes (Ctrl+Alt+F)" : "Float Over the Panes (Ctrl+Alt+F)", (cx) => this.setPlace("float", cx))))))
      .when(Boolean(float), (el) => el.child(this.floatHandle(t)))
      .when(Boolean(this.quick && w), (el) => el.child(this.quickBox(t, w)))
      .when(Boolean(w && this.folder?.id === w.id && this.showExplorer), (el) => el.child(this.folderMenu(t, w)))
      .when(Boolean(this.goto && w), (el) => el.child(this.gotoBox(t)))
      .when(Boolean(this.find && w), (el) => el.child(this.findBox(t, w)))
      .when(Boolean(this.send && w), (el) => el.child(this.sendBox(t, w)));
  }
}
