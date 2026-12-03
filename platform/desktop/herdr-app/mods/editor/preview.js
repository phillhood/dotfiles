import { exec, appHome } from "herdr";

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

export function sweep() {
  return exec("find", [`${appHome()}/${DIR}`, "-mindepth", "1", "-mmin", "+720", "-delete"]).catch(() => null);
}

async function stamp(abs) {
  const r = await exec("stat", ["-L", "-c", "%Y-%s", abs]);
  if (r.code !== 0) throw new Error("File not found");
  const [mtime, size] = r.stdout.trim().split("-");
  return { key: `${hash(abs)}-${mtime}`, size: Number(size) };
}

export async function imagePreview(abs) {
  await prepareDir();
  const { key, size } = await stamp(abs);
  const ext = abs.slice(abs.lastIndexOf(".") + 1).toLowerCase();
  const rel = `${DIR}/${key}.${ext}`;
  await exec("ln", ["-sfn", abs, `${appHome()}/${rel}`]);
  const id = await exec("identify", ["-format", "%w %h\n", `${abs}[0]`]).catch(() => null);
  const [w, h] = (id?.code === 0 ? id.stdout.trim().split("\n")[0] : "").split(" ").map(Number);
  return { path: rel, width: w || null, height: h || null, bytes: size };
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
