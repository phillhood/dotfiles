import { exec, appHome } from "herdr";

/** Space name -> file in mods/my-side/icons/. Wins over a logo found in the repo. */
export const OVERRIDES = {
  Lab: "shy.png",
  dotfiles: "dotfiles.png",
  helios: "helios.svg",
  homelab: "homelab.png",
  pault: "pault.png",
};

const CACHE = "space-icons";
const MAX_B64 = 120000;
const PRUNE = ["node_modules", ".git", "target", "dist", "build", "out", ".next", "coverage", ".venv", "venv", "vendor", "__pycache__", "fixtures", "testdata"];
const FIND = `top=$(git rev-parse --show-toplevel 2>/dev/null) || exit 3
printf '%s\\n' "$top"
find "$top" -maxdepth 4 \\( ${PRUNE.map(n => `-name '${n}'`).join(" -o ")} \\) -prune -o -type f \\( -iname '*.svg' -o -iname '*.png' -o -iname '*.webp' \\) \\( -iname 'logo*' -o -iname 'icon*' -o -iname 'favicon*' -o -iname 'apple-touch-icon*' -o -iname 'app-icon*' -o -path '*/.herdr/*' \\) -size -200k -printf '%p\\t%s.%T@\\n' 2>/dev/null | head -300`;
const MISS_TTL = 30000;
const HIT_TTL = 300000;
const STEM = /^(logo|icon|favicon|apple-touch-icon|app-icon)(?:[-_@.]?(?:\d+(?:x\d+)?|light|dark|square|mark|color|colou?r|full|small|large))*\.(svg|png|webp)$/i;
const KIND = { icon: 0, "app-icon": 0, favicon: 1, "apple-touch-icon": 2, logo: 3 };
const EXT = { svg: 0, png: 1, webp: 2 };
const NOISY = /(^|\/)(tests?|examples?|samples?|e2e|stories|storybook|mocks?|templates?)(\/|$)/i;

const byCwd = new Map();
let version = 0;

/** Bumps whenever a lookup finishes; a list redraws when the number it last saw is behind. */
export const iconVersion = () => version;

const stale = e => !e.pending && Date.now() - e.at > (e.icon ? HIT_TTL : MISS_TTL);

/** True when a folder is due another look, so an idle list redraws and asks again. */
export const iconsStale = () => [...byCwd.values()].some(stale);

/**
 * The image path (relative to the app home) to show for a space, or null when none is
 * known yet or the repo has none. Looks on the space's machine the first time a folder is
 * asked for, then again after 30 s while none is found, or 5 min once one is.
 */
export function spaceIcon(space, cwd) {
  const own = OVERRIDES[space.name];
  if (own) return `mods/my-side/icons/${own}`;
  if (!cwd) return null;
  const machine = space.machine ?? null;
  const key = JSON.stringify([machine, cwd]);
  const seen = byCwd.get(key);
  if (seen === undefined || stale(seen)) {
    const icon = seen?.icon ?? null;
    byCwd.set(key, { pending: true, icon, at: seen?.at ?? 0 });
    lookup(machine, cwd)
      .then(found => byCwd.set(key, { icon: found, at: Date.now() }), () => byCwd.set(key, { icon, at: Date.now() }))
      .finally(() => version++);
    return icon;
  }
  return seen.icon;
}

async function lookup(on, cwd) {
  const r = await exec("sh", ["-c", FIND], { cwd, on, timeout: 15000 });
  if (r.code !== 0) return null;
  const [top, ...found] = r.stdout.split("\n").filter(Boolean);
  const best = rank(top, found.map(line => line.split("\t")));
  return best ? await fetchIcon(on, best).catch(() => null) : null;
}

function rank(top, entries) {
  const scored = [];
  for (const [path, stamp = ""] of entries) {
    const rel = path.slice(top.length + 1);
    const file = rel.split("/").pop();
    const own = rel.startsWith(".herdr/");
    const m = STEM.exec(file);
    if (!own && !m) continue;
    const ext = file.split(".").pop().toLowerCase();
    if (!(ext in EXT)) continue;
    const px = Number(/(\d+)(?:x\d+)?\.\w+$/.exec(file)?.[1] ?? 0);
    const score = (own ? -1e6 : 0) + (NOISY.test(rel) ? 1e5 : 0) + (m ? KIND[m[1].toLowerCase()] : 0) * 1000
      + EXT[ext] * 100 + rel.split("/").length * 10 - Math.min(px, 512) / 64;
    scored.push([score, path, ext, stamp]);
  }
  scored.sort((a, b) => a[0] - b[0]);
  return scored[0] ? { path: scored[0][1], ext: scored[0][2], stamp: scored[0][3] } : null;
}

const hash = s => [...s].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7).toString(36);

async function fetchIcon(on, { path, ext, stamp }) {
  const dir = `${appHome()}/${CACHE}`;
  const name = `${hash(`${on ?? ""}:${path}:${stamp}`)}.${ext}`;
  await exec("mkdir", ["-p", dir]);
  if ((await exec("test", ["-s", `${dir}/${name}`])).code === 0) return `${CACHE}/${name}`;
  if (!on) {
    const c = await exec("cp", [path, `${dir}/${name}`]);
    if (c.code !== 0) return null;
  } else {
    const b = await exec("base64", ["-w0", path], { on });
    const data = b.stdout.trim();
    if (b.code !== 0 || !data || data.length > MAX_B64) return null;
    const w = await exec("sh", ["-c", 'printf %s "$1" | base64 -d > "$2"', "sh", data, `${dir}/${name}`]);
    if (w.code !== 0) return null;
  }
  return `${CACHE}/${name}`;
}
