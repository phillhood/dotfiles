import { exec, readTextFile, writeTextFile } from "herdr";

const LIST = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 1000 ] && break; done; test -d "$1"';

export async function listDir(path, on) {
  const r = await exec("sh", ["-c", LIST, "editor", path], { on });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Cannot list this folder");
  const f = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < f.length; i += 2) out.push({ name: f[i + 1], dir: f[i] === "d" });
  return out.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
}

/** "dir", "file", or null when nothing is at `path`. */
export async function kindAt(path, on) {
  const r = await exec("sh", ["-c", 'if [ -d "$1" ]; then echo d; elif [ -e "$1" ]; then echo f; fi', "editor", path], { on }).catch(() => null);
  const k = r?.stdout.trim();
  return k === "d" ? "dir" : k === "f" ? "file" : null;
}

export async function gitTop(cwd, on) {
  const r = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
  return r?.code === 0 ? r.stdout.trim() : null;
}

/**
 * The repo's worktrees from `git worktree list`: the main checkout first, then linked ones.
 * Each is { path, branch, head, detached, bare, prunable }. Empty outside a repo.
 */
export async function worktrees(cwd, on) {
  const r = await exec("git", ["worktree", "list", "--porcelain"], { cwd, on }).catch(() => null);
  if (r?.code !== 0) return [];
  const out = [];
  for (const block of r.stdout.replace(/\r/g, "").split(/\n\n+/)) {
    const wt = {};
    for (const line of block.split("\n")) {
      const sp = line.indexOf(" ");
      const k = sp < 0 ? line : line.slice(0, sp), v = sp < 0 ? "" : line.slice(sp + 1);
      if (k === "worktree") wt.path = v;
      else if (k === "branch") wt.branch = v.replace(/^refs\/heads\//, "");
      else if (k === "HEAD") wt.head = v.slice(0, 7);
      else if (k === "detached") wt.detached = true;
      else if (k === "bare") wt.bare = true;
      else if (k === "prunable") wt.prunable = true;
    }
    if (wt.path) out.push(wt);
  }
  return out;
}

export async function gitMarks(root, on) {
  const top = await gitTop(root, on);
  if (!top) return { files: {}, dirs: {}, ignored: new Set() };
  const [r, ig] = await Promise.all([
    exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on }).catch(() => null),
    exec("git", ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"], { cwd: root, on }).catch(() => null),
  ]);
  const files = {}, dirs = {};
  const ignored = new Set(ig?.code === 0 ? ig.stdout.split("\0").filter(Boolean).slice(0, 20000).map((p) => p.replace(/\/$/, "")) : []);
  if (r?.code !== 0) return { files, dirs, ignored };
  const rank = { D: 3, U: 3, M: 2, A: 1 };
  for (const entry of r.stdout.split("\0").filter(Boolean).slice(0, 20000)) {
    const xy = entry.slice(0, 2);
    const mark = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
    const abs = `${top}/${entry.slice(3)}`;
    if (!abs.startsWith(root + "/")) continue;
    const rel = abs.slice(root.length + 1);
    files[rel] = mark;
    const parts = rel.split("/");
    for (let i = 1; i < parts.length; i++) {
      const d = parts.slice(0, i).join("/");
      if (!dirs[d] || rank[mark] > rank[dirs[d]]) dirs[d] = mark;
    }
  }
  return { files, dirs, ignored };
}

export function isIgnored(marks, rel) {
  const set = marks?.ignored;
  if (!set?.size) return false;
  for (let p = rel; p; p = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "") if (set.has(p)) return true;
  return false;
}

export async function allFiles(root, on) {
  let r = await exec("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: root, on }).catch(() => null);
  if (r?.code === 0) return r.stdout.split("\0").filter(Boolean).slice(0, 50000);
  r = await exec("rg", ["--files", "--hidden", "-g", "!.git", "--null"], { cwd: root, on }).catch(() => null);
  if (r?.code === 0) return r.stdout.split("\0").filter(Boolean).slice(0, 50000);
  r = await exec("find", [".", "-type", "f", "-not", "-path", "*/.git/*", "-not", "-path", "*/node_modules/*"], { cwd: root, on, timeout: 15000 });
  return r.stdout.split("\n").filter(Boolean).map(p => p.replace(/^\.\//, "")).slice(0, 50000);
}

export async function readFile(abs, on) {
  const text = await readTextFile(abs, { on });
  if (text === null) throw new Error("File not found");
  if (text.includes("\0")) throw new Error("Binary file");
  return text;
}

const CHUNK = 30000;
const sh = (script, args, on, cwd) => exec("sh", ["-c", script, "editor", ...args], { on, cwd });
const stale = () => Object.assign(new Error("The file changed on disk since it was opened"), { stale: true });

/**
 * Writes `text` only if the file still holds `expected` (null: it must not exist yet).
 * Throws an error with `stale: true` when it doesn't. On another machine the text goes
 * to a temp file beside it in chunks, then replaces the file keeping its mode.
 */
export async function writeFile(abs, text, expected, on) {
  if (!on) {
    try { return await writeTextFile(abs, text, expected); }
    catch (e) {
      const now = await readTextFile(abs).catch(() => undefined);
      throw now !== undefined && now !== expected ? stale() : e;
    }
  }
  const before = await readTextFile(abs, { on });
  if (before !== expected) throw stale();
  const tmp = `${abs}.herdr-${Date.now().toString(36)}.tmp`;
  const fail = async (r) => { await sh('rm -f -- "$1"', [tmp], on).catch(() => null); throw new Error(r.stderr?.trim() || "Could not write the file"); };
  let r = await sh(': > "$1"', [tmp], on);
  if (r.code !== 0) await fail(r);
  for (let i = 0; i < text.length; i += CHUNK) {
    r = await sh('printf %s "$1" >> "$2"', [text.slice(i, i + CHUNK), tmp], on);
    if (r.code !== 0) await fail(r);
  }
  if ((await readTextFile(abs, { on })) !== expected) { await sh('rm -f -- "$1"', [tmp], on); throw stale(); }
  r = await sh('[ -e "$2" ] && chmod --reference="$2" "$1" 2>/dev/null; mv -f -- "$1" "$2"', [tmp, abs], on);
  if (r.code !== 0) await fail(r);
}

export async function exists(abs, on) {
  const r = await exec("test", ["-e", abs], { on });
  return r.code === 0;
}

export async function newFile(abs, on) {
  if (await exists(abs, on)) throw new Error("Something with that name already exists");
  await exec("mkdir", ["-p", abs.slice(0, abs.lastIndexOf("/"))], { on });
  await writeFile(abs, "", null, on);
}

export async function newFolder(abs, on) {
  if (await exists(abs, on)) throw new Error("Something with that name already exists");
  const r = await exec("mkdir", ["-p", abs], { on });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Could not create the folder");
}

export async function rename(from, to, on) {
  if (await exists(to, on)) throw new Error("Something with that name already exists");
  await exec("mkdir", ["-p", to.slice(0, to.lastIndexOf("/"))], { on });
  const r = await exec("mv", ["-n", "--", from, to], { on });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Could not rename");
}

const TRASH = 'if command -v gio >/dev/null 2>&1 && gio trash -- "$1" 2>/dev/null; then exit 0; fi; d="${XDG_DATA_HOME:-$HOME/.local/share}/Trash/files"; mkdir -p "$d" && mv -- "$1" "$d/${1##*/}.$(date +%s)"';

export async function trash(abs, on) {
  const r = await sh(TRASH, [abs], on);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Could not move to trash");
}

/**
 * Repo-wide text search: ripgrep, else git grep. Literal and case-insensitive unless the
 * query has a capital letter. At most 40 hits per file and 600 in all.
 * @returns {Promise<{ rel: string, line: number, col: number, text: string }[]>}
 */
export async function search(root, query, on) {
  const smart = /[A-Z]/.test(query) ? [] : ["-i"];
  let r = await exec("rg", ["--line-number", "--column", "--no-heading", "--color=never", "--fixed-strings", "--max-count=40", "--max-columns=300", "--max-columns-preview", "--hidden", "-g", "!.git", ...smart, "--", query, "."], { cwd: root, on, timeout: 15000 }).catch(() => null);
  if (!r || (r.code !== 0 && r.code !== 1)) {
    r = await exec("git", ["grep", "-n", "--column", "-I", "-F", "--untracked", "-m", "40", ...smart, "--", query], { cwd: root, on, timeout: 15000 }).catch(() => null);
  }
  if (!r || r.code > 1) throw new Error(r?.stderr?.trim() || "Search needs ripgrep or git");
  const out = [];
  for (const row of r.stdout.split("\n")) {
    const m = /^(.+?):(\d+):(\d+):(.*)$/.exec(row);
    if (!m) continue;
    out.push({ rel: m[1].replace(/^\.\//, ""), line: Number(m[2]), col: Number(m[3]), text: m[4] });
    if (out.length >= 600) break;
  }
  return out;
}

const FORMAT = `in="$1"; out="$2"; real="$3"; ext="$4"
has() { command -v "$1" >/dev/null 2>&1; }
run() { tool="$1"; shift; "$@" < "$in" > "$out" && echo "$tool"; exit; }
web() {
  dir=$(dirname "$real"); cfg=
  while :; do
    { [ -e "$dir/biome.json" ] || [ -e "$dir/biome.jsonc" ]; } && cfg=1
    if [ -n "$cfg" ] && [ -x "$dir/node_modules/.bin/biome" ]; then cd "$dir" && run biome node_modules/.bin/biome format --stdin-file-path="$real"; fi
    if [ -x "$dir/node_modules/.bin/prettier" ]; then cd "$dir" && run prettier node_modules/.bin/prettier --ignore-path /dev/null --stdin-filepath "$real"; fi
    [ "$dir" = / ] && break
    dir=$(dirname "$dir")
  done
  has prettier && run prettier prettier --ignore-path /dev/null --stdin-filepath "$real"
  has biome && run biome biome format --stdin-file-path="$real"
  exit 97
}
php_fmt() {
  plugin="$HOME/.local/share/prettier-plugins/node_modules/@prettier/plugin-php/src/index.mjs"
  [ -e "$plugin" ] && has prettier && cd "$(dirname "$real")" && run prettier prettier --ignore-path /dev/null --plugin "$plugin" --stdin-filepath "$real"
  exit 97
}
cs_fmt() {
  if [ -z "$DOTNET_ROOT" ] && [ -x "$HOME/.dotnet/dotnet" ]; then export DOTNET_ROOT="$HOME/.dotnet"; fi
  [ -n "$DOTNET_ROOT" ] && PATH="$DOTNET_ROOT:$PATH"
  PATH="$PATH:$HOME/.dotnet/tools"
  dir=$(dirname "$real")
  while :; do
    for m in "$dir/.config/dotnet-tools.json" "$dir/dotnet-tools.json"; do
      [ -e "$m" ] && grep -q '"csharpier"' "$m" || continue
      cd "$dir" || continue
      grep -A3 '"csharpier"' "$m" | grep -q '"version": *"0\\.' && run csharpier dotnet csharpier --write-stdout
      run csharpier dotnet csharpier format --write-stdout --stdin-path "$real"
    done
    [ "$dir" = / ] && break
    dir=$(dirname "$dir")
  done
  has csharpier && run csharpier csharpier format --write-stdout --stdin-path "$real"
  exit 97
}
case "$ext" in
  js|jsx|ts|tsx|mjs|cjs|mts|cts|json|jsonc|css|scss|less|md|mdx|yaml|yml|html|htm|vue|svelte|graphql) web ;;
  php) php_fmt ;;
  cs) cs_fmt ;;
  c|h|cc|cpp|cxx|hpp|hh|hxx|cu|cuh|proto) has clang-format && run clang-format clang-format --assume-filename="$real" ;;
  tf|tfvars|hcl) has tofu && run tofu tofu fmt -
      has terraform && run terraform terraform fmt - ;;
  go) has gofmt && run gofmt gofmt ;;
  py) has ruff && run ruff ruff format --stdin-filename "$real" -
      has black && run black black -q --stdin-filename "$real" - ;;
  rs) has rustfmt && run rustfmt rustfmt --edition 2021 ;;
  sh|bash) has shfmt && run shfmt shfmt --filename "$real" ;;
  toml) has taplo && run taplo taplo fmt --stdin-filepath "$real" - ;;
  lua) has stylua && run stylua stylua --stdin-filepath "$real" - ;;
  *) exit 96 ;;
esac
exit 97`;

/**
 * Formats `text` as the file at `abs` with the project's formatter, run on the file's machine.
 * The nearest node_modules above the file supplies biome or prettier, and every formatter sees
 * the text under the file's real path, so its config, parser and ignore rules apply. Works on
 * hidden temp files beside the file; the file itself is untouched.
 * @returns {Promise<{ text: string, tool: string }>}
 * @throws {Error} when no formatter fits the file type or none is installed, or it fails.
 */
export async function format(abs, text, root, on) {
  const name = abs.slice(abs.lastIndexOf("/") + 1);
  const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  const tmp = `${abs.slice(0, abs.lastIndexOf("/"))}/.${name}.herdr-fmt`;
  const res = `${tmp}.out`;
  await sh('rm -f -- "$1" "$2"', [tmp, res], on);
  await writeFile(tmp, text, null, on);
  try {
    const r = await exec("sh", ["-c", FORMAT, "editor", tmp, res, abs, ext], { cwd: root, on, timeout: 60000 });
    if (r.code === 96) throw new Error(`No formatter for .${ext || name} files`);
    if (r.code === 97) throw new Error(`No formatter installed for .${ext || name} files`);
    if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").slice(-3).join(" ") || "The formatter failed");
    const out = await readTextFile(res, { on });
    if (!out && text) throw new Error("The formatter returned nothing");
    return { text: out ?? "", tool: r.stdout.trim().split("\n").pop() || "formatter" };
  } finally {
    await sh('rm -f -- "$1" "$2"', [tmp, res], on).catch(() => null);
  }
}

/**
 * The file's diff against HEAD as parsed lines. Untracked files come back as all added.
 * @returns {Promise<{ kind: "hunk"|"add"|"del"|"ctx", text: string, old: number|null, new: number|null }[]>}
 */
export async function diff(root, rel, on) {
  const repo = await exec("git", ["rev-parse", "--is-inside-work-tree"], { cwd: root, on });
  if (repo.code !== 0) throw new Error("Not in a git repository");
  let r =await exec("git", ["--no-optional-locks", "diff", "--no-color", "--no-ext-diff", "HEAD", "--", rel], { cwd: root, on });
  if (r.code === 0 && !r.stdout.trim()) {
    const tracked = await exec("git", ["ls-files", "--error-unmatch", "--", rel], { cwd: root, on });
    if (tracked.code !== 0) r = await exec("git", ["diff", "--no-color", "--no-index", "--", "/dev/null", rel], { cwd: root, on });
  }
  if (r.code > 1) throw new Error(/not a git repository/i.test(r.stderr) ? "Not in a git repository" : r.stderr.trim() || "git diff failed");
  const out = [];
  let o = 0, n = 0, body = false;
  for (const line of r.stdout.split("\n")) {
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@\s*(.*)$/.exec(line);
    if (h) {
      o = Number(h[1]); n = Number(h[3]); body = true;
      const len = h[4] === undefined ? 1 : Number(h[4]);
      const text = o === 0 && h[2] === "0" ? `New file · ${len} line${len === 1 ? "" : "s"}`
        : len === 0 ? `Removed after line ${n}` : len === 1 ? `Line ${n}` : `Lines ${n}–${n + len - 1}`;
      out.push({ kind: "hunk", text: h[5] ? `${text} · ${h[5]}` : text, old: null, new: null });
      continue;
    }
    if (!body || line.startsWith("\\")) continue;
    if (line.startsWith("+")) out.push({ kind: "add", text: line.slice(1), old: null, new: n++ });
    else if (line.startsWith("-")) out.push({ kind: "del", text: line.slice(1), old: o++, new: null });
    else if (line.startsWith(" ")) out.push({ kind: "ctx", text: line.slice(1), old: o++, new: n++ });
    if (out.length >= 5000) break;
  }
  return out;
}

/** Puts text on this computer's clipboard (Wayland, else X11). */
export async function copyText(text) {
  const r = await sh('if command -v wl-copy >/dev/null 2>&1; then printf %s "$1" | wl-copy; elif command -v xclip >/dev/null 2>&1; then printf %s "$1" | xclip -selection clipboard; else exit 127; fi', [text]);
  if (r.code === 127) throw new Error("No clipboard tool (wl-copy or xclip)");
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Could not copy");
}

/**
 * Files changed in the working tree, newest first: git's changed and untracked files with
 * their modification time and line counts (`add`/`del` null for untracked or binary).
 */
export async function recentChanges(root, on, limit = 40) {
  const st = await exec("git", ["--no-optional-locks", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "."], { cwd: root, on }).catch(() => null);
  if (st?.code !== 0) return [];
  const top = (await gitTop(root, on)) ?? root;
  const rels = [];
  for (const entry of st.stdout.split("\0").filter(Boolean)) {
    if (entry[0] === "D" || entry[1] === "D") continue;
    const abs = `${top}/${entry.slice(3)}`;
    if (abs.startsWith(root + "/")) rels.push(abs.slice(root.length + 1));
    if (rels.length >= 300) break;
  }
  if (!rels.length) return [];
  const [times, nums] = await Promise.all([
    sh('for f; do stat -c "%Y" -- "$f" 2>/dev/null || echo 0; done', rels, on, root).then(r => r.stdout.split("\n")).catch(() => []),
    exec("git", ["diff", "--numstat", "HEAD", "--", "."], { cwd: root, on }).then(r => r.stdout).catch(() => ""),
  ]);
  const counts = new Map();
  for (const row of nums.split("\n")) {
    const [a, d, p] = row.split("\t");
    if (!p) continue;
    const abs = `${top}/${p}`;
    if (abs.startsWith(root + "/")) counts.set(abs.slice(root.length + 1), [a === "-" ? null : Number(a), d === "-" ? null : Number(d)]);
  }
  return rels.map((rel, i) => ({ rel, mtime: Number(times[i]) || 0, add: counts.get(rel)?.[0] ?? null, del: counts.get(rel)?.[1] ?? null }))
    .sort((a, b) => b.mtime - a.mtime).slice(0, limit);
}

/** False only when `path` is known not to be a folder; throws when the machine can't be asked. */
export async function isFolder(path, on) {
  const r = await exec("test", ["-d", path], { on });
  if (r.code > 1) throw new Error(r.stderr.trim() || `Cannot check ${path}`);
  return r.code === 0;
}

export async function homeFolder(on) {
  const r = await exec("sh", ["-c", 'printf %s "$HOME"'], { on });
  if (r.code !== 0 || !r.stdout) throw new Error(r.stderr.trim() || "Cannot find the home folder");
  return r.stdout;
}
