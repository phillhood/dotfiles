import { exec, readTextFile, writeTextFile } from "herdr";

const LIST = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 1000 ] && break; done; test -d "$1"';

export async function listDir(path, on) {
  const r = await exec("sh", ["-c", LIST, "editor", path], { on });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Cannot list this folder");
  const f = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < f.length; i += 2) out.push({ name: f[i + 1], dir: f[i] === "d" });
  return out.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
}

export async function gitTop(cwd, on) {
  const r = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
  return r?.code === 0 ? r.stdout.trim() : null;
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

export const writeFile = writeTextFile;

export async function exists(abs) {
  const r = await exec("test", ["-e", abs]);
  return r.code === 0;
}

export async function newFile(abs) {
  if (await exists(abs)) throw new Error("Something with that name already exists");
  await exec("mkdir", ["-p", abs.slice(0, abs.lastIndexOf("/"))]);
  await writeTextFile(abs, "", null);
}

export async function newFolder(abs) {
  if (await exists(abs)) throw new Error("Something with that name already exists");
  const r = await exec("mkdir", ["-p", abs]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Could not create the folder");
}

export async function rename(from, to) {
  if (await exists(to)) throw new Error("Something with that name already exists");
  await exec("mkdir", ["-p", to.slice(0, to.lastIndexOf("/"))]);
  const r = await exec("mv", ["-n", "--", from, to]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Could not rename");
}

export async function trash(abs) {
  const r = await exec("gio", ["trash", "--", abs]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Could not move to trash");
}
