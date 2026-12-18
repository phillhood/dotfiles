import { panes, spaces, terminals, exec, hc, run } from "herdr";

const PER_TAB = 3;
const STRIP = 0.25;
const HOLDER = ["sh", "-c", ": herdr-workers; exec sleep infinity"];
const HOLDER_GRACE = 10000;
const OPEN_GRACE = 5000;

const pending = new Map();
const opening = new Map();
const handled = new Set();
const evened = new Map();
const owners = new Map();
const renamed = new Set();
const evening = new Set();

const isHolder = k => Boolean(k?.argv?.includes(HOLDER[2]));
export const isService = k => Boolean(k) && !isHolder(k) && !k.template && !k.status && !k.program?.agent
  && !k.argv?.some(a => String(a).includes("herdr-subagent"));
const machineOf = address => address.includes("/") ? address.slice(0, address.indexOf("/")) : null;
const localId = id => id.slice(id.indexOf("/") + 1);
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function rootOf(k, byAddress) {
  const seen = new Set();
  while (k?.parent && byAddress.has(k.parent) && !seen.has(k.address)) {
    seen.add(k.address);
    k = byAddress.get(k.parent);
  }
  return k?.address ?? null;
}

function leadPane(start, byAddress, paneOf) {
  const seen = new Set();
  for (let k = start; k && !seen.has(k.address); k = byAddress.get(k.parent)) {
    seen.add(k.address);
    const pane = paneOf.get(k.address);
    if (pane && !isHolder(k)) return pane;
  }
  return null;
}

async function core(method, params, on = null) {
  const request = JSON.stringify({ jsonrpc: "2.0", id: "1", method, params });
  const r = await exec("sh", ["-c", 'printf "%s\\n" "$1" | hc connect', "sh", request], { timeout: 5000, on });
  const reply = JSON.parse(r.stdout.split("\n").find(line => line.trim()) ?? "{}");
  if (reply.error || !reply.result) throw new Error(reply.error?.message ?? "no reply from herdr-core");
  return reply.result;
}

function leaves(node) {
  if (node?.type === "block") return [node];
  if (node?.type !== "row" && node?.type !== "column") return null;
  const found = (node.children ?? []).map(leaves);
  return found.includes(null) ? null : found.flat();
}

const even = nodes => nodes.map(n => ({ ...n, size: { ...n.size, weight: 1 / nodes.length } }));
const row = (id, nodes, weight) => ({ id, type: "row", ...(weight ? { size: { weight } } : {}), children: even(nodes) });

function arranged(tab, services) {
  const blocks = leaves(tab.root);
  if (!blocks?.length) return null;
  const strip = blocks.filter(b => services.has(b.content?.terminal));
  const main = blocks.filter(b => !strip.includes(b));
  if (!strip.length || !main.length) return row(tab.id, blocks);
  const bottom = strip.length === 1 ? { ...strip[0], size: { weight: STRIP } } : row(`strip:${tab.id}`, strip, STRIP);
  return { id: tab.id, type: "column", children: [row(`top:${tab.id}`, main, 1 - STRIP), bottom] };
}

async function arrange(due, on) {
  const doc = await core("doc.get", { name: "herdr-app" }, on);
  let changed = false;
  for (const space of doc.value?.spaces ?? []) for (const tab of space.tabs ?? []) {
    if (!due.has(tab.id)) continue;
    const root = arranged(tab, due.get(tab.id));
    if (!root || JSON.stringify(root) === JSON.stringify(tab.root)) continue;
    tab.root = root;
    changed = true;
  }
  if (changed) await core("doc.set", { name: "herdr-app", value: doc.value, version: doc.version }, on);
}

function arrangeTabs(tabs, list, byAddress) {
  const due = new Map();
  const shapes = new Map();
  for (const tab of tabs) {
    const machine = tab.space.machine ?? null;
    if (evening.has(machine)) continue;
    if (!/ Workers \d+$/.test(tab.name) || [...pending.values()].includes(tab.id)) continue;
    const here = list.filter(p => p.tab === tab.id);
    if (!here.length || here.some(p => isHolder(byAddress.get(p.terminal)))) continue;
    const services = new Set(here.map(p => p.terminal).filter(t => isService(byAddress.get(t))));
    const shape = here.filter(p => byAddress.get(p.terminal)?.parent)
      .map(p => `${p.terminal}${services.has(p.terminal) ? "*" : ""}`).sort().join(" ");
    if (evened.get(tab.id) === shape) continue;
    if (!due.has(machine)) due.set(machine, new Map());
    due.get(machine).set(machine ? localId(tab.id) : tab.id, new Set([...services].map(t => machine ? localId(t) : t)));
    shapes.set(tab.id, { machine, shape });
  }
  for (const id of evened.keys()) if (!tabs.some(t => t.id === id)) evened.delete(id);
  for (const [machine, tabsDue] of due) {
    evening.add(machine);
    arrange(tabsDue, machine)
      .then(() => { for (const [id, s] of shapes) if (s.machine === machine) evened.set(id, s.shape); })
      .catch(() => {})
      .finally(() => { evening.delete(machine); });
  }
}

const WORKERS = /^(.*) Workers (\d+)$/;
const prefixFor = (name, space) => /^[^\p{L}\p{N}]*([A-Z][A-Z0-9]*-\d+)(?![\w-])/u.exec(name)?.[1] ?? space.name;

function taskName(tab, space) {
  return prefixFor(tab.named ? tab.name.replace(/ Workers \d+$/, "") : space.name, space);
}

function renameOld(tabs) {
  for (const tab of tabs) {
    const m = WORKERS.exec(tab.name);
    if (!m || renamed.has(tab.id)) continue;
    const prefix = prefixFor(m[1], tab.space);
    if (prefix === m[1]) continue;
    renamed.add(tab.id);
    const taken = new Set(tabs.filter(t => t.space.id === tab.space.id).map(t => t.name));
    let n = Number(m[2]);
    if (taken.has(`${prefix} Workers ${n}`)) for (n = 1; taken.has(`${prefix} Workers ${n}`) || opening.has(`${prefix} Workers ${n}`); n++);
    tab.name = `${prefix} Workers ${n}`;
    run("tab.rename", { id: tab.id, name: tab.name });
  }
}

export function placeWorkers() {
  const now = Date.now();
  const live = terminals().filter(k => k.state === "live");
  const byAddress = new Map(live.map(k => [k.address, k]));
  const list = panes();
  const paneOf = new Map(list.filter(p => p.terminal).map(p => [p.terminal, p]));
  const tabs = spaces().flatMap(s => s.tabs.map(t => ({ ...t, space: s })));

  for (const [address] of pending) if (!byAddress.has(address) || paneOf.has(address)) pending.delete(address);
  for (const [name, o] of opening) {
    const made = tabs.find(t => t.space.id === o.space && t.name === name);
    if (made && !owners.has(made.id)) owners.set(made.id, o.root);
    if (made || now - o.at > OPEN_GRACE) opening.delete(name);
  }

  for (const id of owners.keys()) if (!tabs.some(t => t.id === id)) owners.delete(id);
  renameOld(tabs);

  const waiting = tab => [...pending.values()].filter(id => id === tab).length;
  const counts = k => !isHolder(k) && !isService(k);
  const load = tab => list.filter(p => p.tab === tab && counts(byAddress.get(p.terminal))).length
    + [...pending].filter(([address, id]) => id === tab && counts(byAddress.get(address))).length;
  const rootsIn = new Map();
  const occupy = (tab, address) => {
    const root = rootOf(byAddress.get(address), byAddress);
    if (root) (rootsIn.get(tab) ?? rootsIn.set(tab, new Set()).get(tab)).add(root);
  };
  for (const p of list) if (p.terminal && !isHolder(byAddress.get(p.terminal))) occupy(p.tab, p.terminal);
  for (const [address, tab] of pending) occupy(tab, address);
  const ownedBy = (tab, root) => {
    const found = rootsIn.get(tab);
    const owner = owners.get(tab);
    if (owner) return owner === root;
    return Boolean(found) && found.size === 1 && found.has(root);
  };

  for (const p of list) {
    const k = byAddress.get(p.terminal);
    if (!isHolder(k)) continue;
    const others = list.some(o => o.tab === p.tab && o.pane !== p.pane);
    if (others || (!waiting(p.tab) && now - (k.created_ms ?? now) > HOLDER_GRACE)) run("pane.close", { pane: p.pane });
  }

  for (const k of live) {
    if (!k.parent || isHolder(k) || handled.has(k.address)) continue;
    if (paneOf.has(k.address) || k.labels?.["herdr.tab"]) { handled.add(k.address); continue; }
    const lead = leadPane(byAddress.get(k.parent), byAddress, paneOf);
    const home = lead && tabs.find(t => t.id === lead.tab);
    if (!home || (home.space.machine ?? null) !== machineOf(k.address)) continue;
    const root = rootOf(k, byAddress);
    const first = list.find(p => p.tab === home.id && p.terminal);
    const task = WORKERS.test(home.name) || first?.pane === lead.pane
      ? taskName(home, home.space)
      : prefixFor(lead.name ?? lead.title ?? "", home.space);
    const pattern = new RegExp(`^${escape(task)} Workers (\\d+)$`);
    const named = tabs.filter(t => t.space.id === home.space.id && pattern.test(t.name))
      .map(t => ({ tab: t, n: Number(pattern.exec(t.name)[1]) }))
      .sort((a, b) => a.n - b.n);
    const fits = tab => isService(k) || load(tab.id) < PER_TAB;
    let target = named.find(({ tab }) => ownedBy(tab.id, root) && fits(tab))?.tab;
    if (!target) {
      const used = new Set(named.map(({ n }) => n));
      let n = 1;
      while (used.has(n) || opening.has(`${task} Workers ${n}`)) n++;
      const name = `${task} Workers ${n}`;
      if ([...opening.values()].some(o => o.root === root && o.task === task)) continue;
      opening.set(name, { at: now, root, task, space: home.space.id });
      run("tab.new", { name, space: home.space.id, folder: k.cwd ?? undefined, argv: HOLDER, focus: false });
      const made = spaces().find(s => s.id === home.space.id)?.tabs.find(t => t.name === name && !tabs.some(x => x.id === t.id));
      if (!made) continue;
      target = { ...made, space: home.space };
      tabs.push(target);
      owners.set(made.id, root);
    }
    handled.add(k.address);
    pending.set(k.address, target.id);
    occupy(target.id, k.address);
    hc(["label", k.address, `herdr.space=${localId(target.space.id)}`, `herdr.tab=${localId(target.id)}`])
      .then(r => { if (r.code !== 0) pending.delete(k.address); })
      .catch(() => pending.delete(k.address));
  }

  arrangeTabs(tabs, list, byAddress);
}
