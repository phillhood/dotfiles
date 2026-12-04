import { run, setShared, layout, exec } from "herdr";

const PASS = /\.(png|jpe?g|gif|webp|bmp|ico|avif|tiff?|zip|tar|gz|tgz|bz2|xz|zst|7z|rar|mp[34]|m4a|mkv|mov|avi|webm|wav|flac|ogg|docx?|xlsx?|pptx?|odt|ods|odp|exe|dll|so|dylib|a|o|bin|iso|dmg|woff2?|ttf|otf|sqlite3?|db)$/i;
const SUFFIX = /(?:#L\d+(?:-L?\d+)?|:\d+(?:-\d+)?(?::\d+)?)$/;
const EDITOR_PX = 760;

function normalize(path) {
  const out = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop(); else out.push(part);
  }
  return "/" + out.join("/");
}

function find(node, id) {
  if (!node) return null;
  if (node.id === id) return node;
  for (const k of node.children ?? []) { const f = find(k, id); if (f) return f; }
  return null;
}

/**
 * Opens text files clicked in a terminal in the editor panel, at the clicked line.
 * Passes images (image-view takes them), binaries, folders and unresolvable `~` paths.
 */
export async function handleLink({ link, source }) {
  const on = source?.machine ?? null;
  let path = link.path;
  if (!path) {
    const raw = (link.raw ?? "").replace(/^file:\/\/[^/]*/, "").replace(SUFFIX, "");
    if (!raw || raw.startsWith("~") || /^[a-z]+:\/\//i.test(raw)) return "pass";
    if (!raw.startsWith("/") && !source?.cwd) return "pass";
    path = raw.startsWith("/") ? raw : `${source.cwd}/${raw}`;
  }
  path = normalize(path);
  if (PASS.test(path)) return "pass";
  const isFile = await exec("test", ["-f", path], { on }).then((r) => r.code === 0).catch(() => false);
  if (!isFile) return "pass";
  setShared("editor.link", { path, line: link.line ?? null, column: link.column ?? null, space: source?.space ?? null, machine: on, at: Date.now() });
  run("layout.select", { stack: "panel-body", child: "editor" });
  run("layout.show", { id: "panel" });
  const panel = find(layout(), "panel");
  if ((panel?.size?.px ?? 0) < EDITOR_PX) run("layout.resize", { id: "panel", px: EDITOR_PX });
  return "handled";
}
