import { exec, appHome, home } from "herdr";

const DIR = "data/editor/preview";
const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "ico", "avif", "tif", "tiff"]);
const MAX_PDF_PAGES = 30;

export function kindOf(rel) {
  const name = rel.slice(rel.lastIndexOf("/") + 1).toLowerCase();
  const ext = name.includes(".") ? name.split(".").pop() : "";
  if (IMAGE.has(ext)) return "image";
  if (ext === "pdf") return "pdf";
  if (ext === "md" || ext === "markdown" || ext === "mdx") return "markdown";
  if (ext === "html" || ext === "htm") return "html";
  return "text";
}

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

async function prepareDir() {
  await exec("mkdir", ["-p", `${appHome()}/${DIR}`]);
}

/** True on Windows, where exec has no POSIX tools: local file work goes through fs/promises there. */
const onWindows = () => /^[A-Za-z]:/.test(home());

export async function sweep() {
  if (!onWindows()) return exec("find", [`${appHome()}/${DIR}`, "-mindepth", "1", "-mmin", "+720", "-delete"]).catch(() => null);
  // No modification times through fs/promises: start each session with an empty cache.
  try {
    const fs = await import("fs/promises");
    for (const name of await fs.readdir(`${appHome()}/${DIR}`)) await fs.unlink(`${appHome()}/${DIR}/${name}`).catch(() => null);
  } catch {}
}

async function stamp(abs, on = null) {
  const r = await exec("stat", ["-L", "-c", "%Y-%s", abs], { on });
  if (r.code !== 0) throw new Error("File not found");
  const [mtime, size] = r.stdout.trim().split("-");
  return { key: `${hash(on ? `${on}:${abs}` : abs)}-${mtime}`, size: Number(size) };
}

const extOf = (abs) => abs.slice(abs.lastIndexOf(".") + 1).toLowerCase();

/** Raw bytes per remote read (1 MiB: larger exec outputs stall in the app). */
const CHUNK = 1024 * 1024;
/** Above this, a remote file is only copied once the person says so. */
export const REMOTE_LIMIT = 50 * 1024 * 1024;

/** Image sizes already read, by preview path (null: unknown). */
const sizes = new Map();
const dimsOut = (d) => ({ width: d?.width || null, height: d?.height || null });
const sizeOf = (bytes, ext) => (ext === "svg" ? svgSize(bytes) : rasterSize(bytes));

/**
 * An image ready for `image()`: a path under the app folder, its pixel size and byte count.
 * On another machine (`on`) the file is copied here first, base64 over exec, and kept in the
 * preview folder under its machine, path and modified time, so an unchanged file is copied once.
 * Throws an error with `big` (its size) for a remote file over REMOTE_LIMIT unless `allowBig`.
 */
export async function imagePreview(abs, on = null, opts = {}) {
  const fs = await import("fs/promises");
  await fs.mkdir(`${appHome()}/${DIR}`, { recursive: true });
  const ext = extOf(abs);
  if (on) return remoteImage(fs, abs, on, ext, opts);
  if (onWindows()) return windowsImage(fs, abs, ext);
  const { key, size } = await stamp(abs);
  const rel = `${DIR}/${key}.${ext}`;
  await exec("ln", ["-sfn", abs, `${appHome()}/${rel}`]);
  if (!sizes.has(rel)) {
    const r = await exec("sh", ["-c", 'head -c 262144 "$1" | base64 -w0', "editor", abs]).catch(() => null);
    sizes.set(rel, r?.code === 0 ? sizeOf(fromBase64(r.stdout), ext) : null);
  }
  return { path: rel, ...dimsOut(sizes.get(rel)), bytes: size };
}

async function remoteImage(fs, abs, on, ext, { allowBig = false, progress = null }) {
  const { key, size } = await stamp(abs, on);
  const rel = `${DIR}/${key}.${ext}`, local = `${appHome()}/${rel}`;
  if (!(await fs.exists(local))) {
    if (size > REMOTE_LIMIT && !allowBig) throw Object.assign(new Error(`${formatBytes(size)} on ${on}`), { big: size });
    const bytes = await fetchRemote(abs, on, size, progress);
    const dims = sizeOf(bytes, ext);
    await fs.writeFile(`${local}.json`, JSON.stringify(dims)).catch(() => null);
    await writeBig(fs, local, bytes);
    sizes.set(rel, dims);
  } else if (!sizes.has(rel)) {
    const saved = await fs.readFile(`${local}.json`, "utf8").then(JSON.parse).catch(() => undefined);
    sizes.set(rel, saved !== undefined ? saved : size <= FS_MAX ? sizeOf(await fs.readFile(local), ext) : null);
  }
  return { path: rel, ...dimsOut(sizes.get(rel)), bytes: size, remote: on };
}

/** fs.writeFile's ceiling per call. */
const FS_MAX = 8 * 1024 * 1024;
const winPath = (p) => p.replace(/\//g, "\\");

/** Writes `bytes` to `dest`; above FS_MAX, as pieces joined by `copy /b` (Windows) or `cat`. */
async function writeBig(fs, dest, bytes) {
  if (bytes.length <= FS_MAX) return fs.writeFile(dest, bytes);
  const parts = [];
  try {
    for (let o = 0; o < bytes.length; o += FS_MAX) {
      const part = `${dest}.part${parts.length}`;
      // slice, not subarray: fs.writeFile ignores a view's byte offset.
      await fs.writeFile(part, bytes.slice(o, o + FS_MAX));
      parts.push(part);
    }
    const r = onWindows()
      ? await exec("cmd", ["/d", "/c", "copy", "/b", "/y", parts.map(winPath).join("+"), winPath(dest)])
      : await exec("sh", ["-c", 'out="$1"; shift; cat "$@" > "$out"', "editor", dest, ...parts]);
    if (r.code !== 0) throw new Error(`${r.stdout} ${r.stderr}`.trim() || "Couldn't join the copy");
  } catch (e) {
    await fs.unlink(dest).catch(() => null);
    throw e;
  } finally {
    for (const part of parts) await fs.unlink(part).catch(() => null);
  }
}

/** Windows, this machine: no ln or stat, so copy the bytes in, keyed by path, length and a content sample. */
async function windowsImage(fs, abs, ext) {
  const bytes = await fs.readFile(abs);
  const rel = `${DIR}/${hash(abs)}-${bytes.length.toString(36)}-${sample(bytes)}.${ext}`, local = `${appHome()}/${rel}`;
  if (!(await fs.exists(local))) await fs.writeFile(local, bytes);
  return { path: rel, ...dimsOut(sizeOf(bytes, ext)), bytes: bytes.length };
}

/** A quick fingerprint: FNV over at most 64K evenly spaced bytes. */
function sample(bytes) {
  let h = 2166136261;
  const step = Math.max(1, Math.floor(bytes.length / 65536));
  for (let i = 0; i < bytes.length; i += step) h = Math.imul(h ^ bytes[i], 16777619);
  return (h >>> 0).toString(36);
}

/** Reads `abs` on machine `on` in CHUNK pieces (base64 over exec); `progress(done, total)` after each. */
async function fetchRemote(abs, on, size, progress) {
  const count = Math.max(1, Math.ceil(size / CHUNK));
  const read = (i) => exec("sh", ["-c", '[ -r "$1" ] || { echo "Cannot read $1" >&2; exit 1; }; dd if="$1" bs=1048576 skip="$2" count=1 2>/dev/null | base64 -w0', "editor", abs, String(i)], { on, timeout: 120000 });
  const out = new Uint8Array(size);
  let at = 0, next = read(0);
  for (let i = 0; i < count; i++) {
    const r = await next;
    if (i + 1 < count) next = read(i + 1); // fetch the next piece while this one decodes
    if (r.code !== 0) throw new Error(r.stderr.trim() || `Couldn't read it on ${on}`);
    const part = fromBase64(r.stdout);
    if (at + part.length > size) throw new Error("The file grew while it was copied; try again");
    out.set(part, at);
    at += part.length;
    progress?.(at, size);
  }
  if (at !== size) throw new Error("The file changed while it was copied; try again");
  return out;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_INDEX = (() => { const t = new Uint8Array(128); for (let i = 0; i < 64; i++) t[B64.charCodeAt(i)] = i; return t; })();
function fromBase64(str) {
  const s = str.trim(), T = B64_INDEX;
  let len = s.length;
  while (len && s.charCodeAt(len - 1) === 61) len--;
  const out = new Uint8Array((len * 3) >> 2);
  let o = 0, i = 0;
  for (; i + 4 <= len; i += 4) {
    const n = (T[s.charCodeAt(i)] << 18) | (T[s.charCodeAt(i + 1)] << 12) | (T[s.charCodeAt(i + 2)] << 6) | T[s.charCodeAt(i + 3)];
    out[o++] = n >> 16; out[o++] = (n >> 8) & 255; out[o++] = n & 255;
  }
  if (len - i >= 2) {
    const n = (T[s.charCodeAt(i)] << 18) | (T[s.charCodeAt(i + 1)] << 12) | (len - i === 3 ? T[s.charCodeAt(i + 2)] << 6 : 0);
    out[o++] = n >> 16;
    if (len - i === 3) out[o++] = (n >> 8) & 255;
  }
  return out.subarray(0, o);
}

/** Width and height from an image header (PNG, GIF, JPEG, WebP, BMP, ICO); null if unknown. */
export function rasterSize(b) {
  const be16 = (i) => (b[i] << 8) | b[i + 1], le16 = (i) => b[i] | (b[i + 1] << 8);
  const be32 = (i) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
  const le32 = (i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24));
  const le24 = (i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
  const str = (i, n) => String.fromCharCode(...b.subarray(i, i + n));
  if (b.length < 30) return null;
  if (b[0] === 0x89 && str(1, 3) === "PNG") return { width: be32(16), height: be32(20) };
  if (str(0, 3) === "GIF") return { width: le16(6), height: le16(8) };
  if (str(0, 2) === "BM") return { width: le32(18), height: Math.abs(le32(22)) };
  if (b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return { width: b[6] || 256, height: b[7] || 256 };
  if (str(0, 4) === "RIFF" && str(8, 4) === "WEBP") {
    const kind = str(12, 4);
    if (kind === "VP8 ") return { width: le16(26) & 0x3fff, height: le16(28) & 0x3fff };
    if (kind === "VP8L") return { width: 1 + (((b[22] & 0x3f) << 8) | b[21]), height: 1 + (((b[24] & 0xf) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6)) };
    if (kind === "VP8X") return { width: 1 + le24(24), height: 1 + le24(27) };
    return null;
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { width: be16(i + 7), height: be16(i + 5) };
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      i += 2 + be16(i + 2);
    }
  }
  return null;
}

function svgSize(b) {
  const text = String.fromCharCode(...b.subarray(0, 8192));
  const tag = /<svg\b[^>]*>/i.exec(text)?.[0];
  if (!tag) return null;
  const attr = (n) => new RegExp(`\\s${n}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag)?.[1];
  const px = (v) => (v && /^\s*[\d.]+\s*(px)?\s*$/.test(v) ? parseFloat(v) : null);
  const vb = attr("viewBox")?.trim().split(/[\s,]+/).map(Number);
  const width = px(attr("width")) ?? (vb?.length === 4 ? vb[2] : null);
  const height = px(attr("height")) ?? (vb?.length === 4 ? vb[3] : null);
  return width && height ? { width: Math.round(width), height: Math.round(height) } : null;
}

export async function pdfPreview(abs) {
  await prepareDir();
  const { key, size } = await stamp(abs);
  const prefix = `${DIR}/${key}`;
  let list = await exec("sh", ["-c", 'ls -1 "$1"-*.png 2>/dev/null', "x", `${appHome()}/${prefix}`]);
  if (!list.stdout.trim()) {
    const r = await exec("pdftoppm", ["-png", "-r", "110", "-f", "1", "-l", String(MAX_PDF_PAGES), abs, `${appHome()}/${prefix}`], { timeout: 60000 });
    if (r.code !== 0) throw new Error(r.stderr.trim() || "Could not render this PDF");
    list = await exec("sh", ["-c", 'ls -1 "$1"-*.png 2>/dev/null', "x", `${appHome()}/${prefix}`]);
  }
  const home = appHome() + "/";
  const pages = list.stdout.trim().split("\n").filter(Boolean).sort((a, b) => Number(a.match(/-(\d+)\.png$/)[1]) - Number(b.match(/-(\d+)\.png$/)[1])).map((p) => p.slice(home.length));
  const id = pages.length ? await exec("identify", ["-format", "%w %h", home + pages[0]]).catch(() => null) : null;
  const [w, h] = (id?.code === 0 ? id.stdout.trim() : "").split(" ").map(Number);
  const info = await exec("pdfinfo", [abs]).catch(() => null);
  const total = Number(info?.stdout.match(/^Pages:\s+(\d+)/m)?.[1]) || pages.length;
  return { pages, width: w || 850, height: h || 1100, bytes: size, total };
}

export function formatBytes(n) {
  if (!n && n !== 0) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
