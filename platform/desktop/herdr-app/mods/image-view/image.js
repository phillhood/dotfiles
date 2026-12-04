import { exec, appHome, readTextFile, writeTextFile } from "herdr";

const DIR = "data/image-view";
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

const extOf = (abs) => abs.slice(abs.lastIndexOf(".") + 1).toLowerCase();

export async function load(abs) {
  const st = await exec("stat", ["-L", "-c", "%Y %s", abs]);
  if (st.code !== 0) throw new Error(`Not found: ${abs}`);
  const [mtime, bytes] = st.stdout.trim().split(" ").map(Number);
  const ext = extOf(abs);
  const stem = `${DIR}/${hash(abs)}-${mtime}`;
  await exec("mkdir", ["-p", `${appHome()}/${DIR}`]);
  await exec("find", [`${appHome()}/${DIR}`, "-mindepth", "1", "-mmin", "+720", "-delete"]).catch(() => null);
  if (ext === "svg") {
    const svg = await parseSvg(abs);
    if (svg) return { stem, width: svg.width, height: svg.height, bytes, svg };
  }
  const rel = `${stem}.${ext}`;
  await exec("ln", ["-sfn", abs, `${appHome()}/${rel}`]);
  const [width, height] = await rasterSize(abs);
  return { stem, rel, width: width || null, height: height || null, bytes, svg: null };
}

async function rasterSize(abs) {
  const id = await exec("identify", ["-format", "%w %h\n", `${abs}[0]`]).catch(() => null);
  return (id?.code === 0 ? id.stdout.trim().split("\n")[0] : "").split(" ").map(Number);
}

async function parseSvg(abs) {
  const text = await readTextFile(abs).catch(() => null);
  const tag = text?.match(/<svg\b[^>]*>/i)?.[0];
  if (!tag) return null;
  const [width, height] = svgSize(tag);
  if (!width || !height) return null;
  let root = tag.replace(/\s(width|height)\s*=\s*("[^"]*"|'[^']*')/gi, "");
  if (!/\sviewBox\s*=/i.test(root)) root = root.replace(/^<svg\b/i, `<svg viewBox="0 0 ${width} ${height}"`);
  return { text, tag, root, width, height };
}

function svgSize(tag) {
  const attr = (name) => tag.match(new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "i"))?.[1];
  const px = (v) => (v && /^\s*[\d.]+\s*(px)?\s*$/i.test(v) ? parseFloat(v) : null);
  const box = (attr("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  const [bw, bh] = box.length === 4 && box[2] > 0 && box[3] > 0 ? [box[2], box[3]] : [null, null];
  let w = px(attr("width")), h = px(attr("height"));
  if (w && !h && bw) h = (w * bh) / bw;
  if (h && !w && bh) w = (h * bw) / bh;
  w ??= bw;
  h ??= bh;
  return w && h ? [Math.round(w), Math.round(h)] : [null, null];
}

export async function renderSvg(pic, bucket, color) {
  const { svg } = pic;
  const up = bucket / Math.max(svg.width, svg.height);
  const root = svg.root.replace(/^<svg\b/i, `<svg width="${Math.round(svg.width * up)}" height="${Math.round(svg.height * up)}"`);
  const out = svg.text.replace(svg.tag, () => root).replace(/currentColor/g, color);
  const rel = `${pic.stem}-x${bucket}.svg`;
  const dest = `${appHome()}/${rel}`;
  if ((await exec("test", ["-e", dest])).code !== 0) await writeTextFile(dest, out, null);
  return rel;
}
