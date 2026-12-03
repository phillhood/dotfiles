import { readTextFile, appHome } from "herdr";

const BASE = "mods/editor/icons/theme";

const LANG_BY_EXT = {
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascriptreact", ts: "typescript", mts: "typescript", cts: "typescript", tsx: "typescriptreact",
  py: "python", pyi: "python", rs: "rust", go: "go", json: "json", jsonc: "jsonc", md: "markdown", mdx: "markdown",
  html: "html", htm: "html", css: "css", scss: "scss", less: "less", yaml: "yaml", yml: "yaml", toml: "toml",
  sh: "shellscript", bash: "shellscript", zsh: "shellscript", fish: "shellscript", c: "c", h: "c", cpp: "cpp", cc: "cpp", cxx: "cpp", hpp: "cpp",
  java: "java", cs: "csharp", swift: "swift", rb: "ruby", lua: "lua", sql: "sql", php: "php", xml: "xml", ps1: "powershell",
  dart: "dart", vue: "vue", svelte: "svelte", txt: "plaintext", ini: "ini", hs: "haskell", ex: "elixir", exs: "elixir",
  scala: "scala", diff: "diff", patch: "diff", graphql: "graphql", gql: "graphql", nix: "nix", pl: "perl", r: "r", tex: "latex",
};

let theme = null;
let loading = null;

const lowerKeys = (o) => Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [k.toLowerCase(), v]));

export function loadIconTheme() {
  loading ??= readTextFile(`${appHome()}/${BASE}/theme.json`).then((text) => {
    const t = JSON.parse(text);
    theme = {
      defs: t.iconDefinitions ?? {},
      arrows: !t.hidesExplorerArrows,
      file: t.file, folder: t.folder, folderOpen: t.folderExpanded ?? t.folder,
      names: lowerKeys(t.fileNames), exts: lowerKeys(t.fileExtensions), langs: t.languageIds ?? {},
      folders: lowerKeys(t.folderNames), foldersOpen: lowerKeys(t.folderNamesExpanded),
    };
    return theme;
  }).catch(() => null);
  return loading;
}

const DEFAULT_FILE = `${BASE}/icons/files/document.svg`;
const DEFAULT_FOLDER = `${BASE}/icons/folders/folder.svg`;

function path(id, fallback) {
  const p = theme?.defs[id]?.iconPath;
  return p ? `${BASE}/${p.replace(/^\.\//, "")}` : fallback;
}

export function showArrows() {
  return theme?.arrows ?? true;
}

export function fileIcon(name) {
  if (!theme) return DEFAULT_FILE;
  const lower = name.toLowerCase();
  if (theme.names[lower]) return path(theme.names[lower], DEFAULT_FILE);
  for (let i = lower.indexOf("."); i >= 0; i = lower.indexOf(".", i + 1)) {
    const ext = lower.slice(i + 1);
    if (ext && theme.exts[ext]) return path(theme.exts[ext], DEFAULT_FILE);
  }
  const lang = LANG_BY_EXT[lower.includes(".") ? lower.split(".").pop() : ""];
  if (lang && theme.langs[lang]) return path(theme.langs[lang], DEFAULT_FILE);
  return path(theme.file, DEFAULT_FILE);
}

export function folderIcon(name, open = false) {
  if (!theme) return DEFAULT_FOLDER;
  const lower = name.toLowerCase();
  const id = (open ? theme.foldersOpen[lower] : null) ?? theme.folders[lower] ?? (open ? theme.folderOpen : theme.folder);
  return path(id, DEFAULT_FOLDER);
}
