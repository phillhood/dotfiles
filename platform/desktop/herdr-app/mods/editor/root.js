const inside = (root) => (root === "/" ? "/" : `${root}/`);

export function normalize(path) {
  const out = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop(); else out.push(part);
  }
  return "/" + out.join("/");
}

/** `rel` (relative to `from`, or absolute) as the tree at `to` names it: absolute when outside `to`. */
export function rebase(rel, from, to) {
  const abs = rel.startsWith("/") ? rel : inside(from) + rel;
  return abs.startsWith(inside(to)) ? abs.slice(inside(to).length) : abs;
}

/** Typed text as an absolute folder, plus the folder to list and the name prefix to complete in it. */
export function typedFolder(text, root, homeDir) {
  const q = text.trim();
  const full = q === "~" || q.startsWith("~/") ? homeDir + q.slice(1) : q.startsWith("/") ? q : inside(root) + q;
  const path = normalize(full);
  if (/(^|\/)(\.\.?|~)?$/.test(q)) return { path, dir: path, prefix: "" };
  const cut = path.lastIndexOf("/");
  return { path, dir: path.slice(0, cut) || "/", prefix: path.slice(cut + 1) };
}
