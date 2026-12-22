// Markdown frontmatter: splits a leading `---` (YAML) or `+++` (TOML) block off a document
// and reads its top-level fields well enough to show them. Not a full YAML parser: nested
// maps and anything unusual come back as their source lines (kind "block").

const FENCE = /^\uFEFF?(---|\+\+\+)[ \t]*\r?\n([\s\S]*?)\r?\n?\1[ \t]*(?:\r?\n|$)/;

/** { lang, fields, body } for a document that starts with frontmatter, else null. */
export function splitFrontmatter(src) {
  const m = FENCE.exec(src);
  if (!m) return null;
  const lang = m[1] === "+++" ? "toml" : "yaml";
  return { lang, fields: parseFields(m[2], lang), body: src.slice(m[0].length) };
}

const unquote = (s) => {
  const v = s.trim();
  return /^(['"]).*\1$/.test(v) ? v.slice(1, -1) : v;
};

const dedent = (lines) => {
  const pad = Math.min(...lines.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)[0].length));
  return lines.map((l) => l.slice(Number.isFinite(pad) ? pad : 0));
};

function parseFields(raw, lang) {
  const head = lang === "toml" ? /^([A-Za-z0-9_."-]+)\s*=\s*(.*)$/ : /^([^\s:#-][^:]*?):(?:[ \t]+(.*)|[ \t]*$)/;
  const fields = [];
  let cur = null;
  for (const line of raw.split(/\r?\n/)) {
    if (!cur && (!line.trim() || /^\s*#/.test(line))) continue;
    const m = !/^\s/.test(line) && head.exec(line);
    if (m) { cur = { key: unquote(m[1]), value: (m[2] ?? "").trim(), more: [] }; fields.push(cur); }
    else if (cur) cur.more.push(line);
  }
  return fields.map(shape);
}

/** One field as { key, kind, value }: kind is "list" (value: string[]), "text", "bool", "empty" or "block". */
function shape({ key, value, more }) {
  const rest = more.filter((l) => l.trim() && !/^\s*#/.test(l));
  // A trailing comment ("x: 1 # note") is noise here.
  const v = /^['"[{]/.test(value) ? value : value.replace(/\s+#.*$/, "");
  if (!v && rest.length && rest.every((l) => /^\s*-(\s|$)/.test(l))) {
    return { key, kind: "list", value: rest.map((l) => unquote(l.replace(/^\s*-\s*/, ""))).filter(Boolean) };
  }
  if (/^\[.*\]$/.test(v)) {
    const inner = v.slice(1, -1).trim();
    return { key, kind: "list", value: inner ? inner.split(",").map(unquote).filter(Boolean) : [] };
  }
  if (/^[|>][+-]?\d*$/.test(v)) {
    const lines = dedent(more);
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    return { key, kind: "text", value: v[0] === "|" ? lines.join("\n") : lines.map((l) => l.trim()).join(" ").replace(/\s{2,}/g, " ") };
  }
  if (!v && rest.length) return { key, kind: "block", value: dedent(rest).join("\n") };
  if (!v || v === "~" || v === "null") return { key, kind: "empty", value: "" };
  if (/^(true|false|yes|no)$/i.test(v)) return { key, kind: "bool", value: /^(true|yes)$/i.test(v) };
  const text = rest.length && !/^['"]/.test(v) ? [v, ...rest.map((l) => l.trim())].join(" ") : unquote(v);
  return { key, kind: "text", value: text };
}
