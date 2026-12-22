const inside = (root) => (root.endsWith("/") ? root : `${root}/`);
const lead = (path) => /^([a-z]:)?\//i.exec(path)?.[0] ?? "/";

/** An absolute path: "/x" or a Windows drive path "C:/x". */
export const isAbs = (path) => path.startsWith("/") || /^[a-z]:[\\/]/i.test(path);

/** Folds "." and ".." out of an absolute path ("/a/b" or "C:/a/b"). */
export function normalize(path) {
  const top = lead(path), out = [];
  for (const part of path.slice(top.length).split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop(); else out.push(part);
  }
  return top + out.join("/");
}

/** `rel` (relative to `from`, or absolute) as the tree at `to` names it: absolute when outside `to`. */
export function rebase(rel, from, to) {
  const abs = isAbs(rel) ? rel : inside(from) + rel;
  return abs.startsWith(inside(to)) ? abs.slice(inside(to).length) : abs;
}

/** `abs` relative to the innermost of `roots` that holds it; unchanged when none does. */
export function relativeToNearest(abs, roots) {
  const home = roots.filter((root) => abs.startsWith(inside(root))).sort((a, b) => b.length - a.length)[0];
  return home ? abs.slice(inside(home).length) : abs;
}

/** Typed text as an absolute folder, plus the folder to list and the name prefix to complete in it. */
export function typedFolder(text, root, homeDir) {
  const raw = text.trim(), q = /^[a-z]:\\/i.test(raw) ? raw.replace(/\\/g, "/") : raw;
  const full = q === "~" || q.startsWith("~/") ? homeDir + q.slice(1) : isAbs(q) ? q : inside(root) + q;
  const path = normalize(full), top = lead(path);
  if (/(^|\/)(\.\.?|~)?$/.test(q)) return { path, dir: path, prefix: "" };
  const cut = path.lastIndexOf("/");
  return { path, dir: cut < top.length ? top : path.slice(0, cut), prefix: path.slice(cut + 1) };
}
