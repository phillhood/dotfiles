import { panes, spaces, terminals, exec, hc, run } from "herdr";

const PER_TAB = 3;
const HOLDER = ["sh", "-c", ": herdr-workers; exec sleep infinity"];
const HOLDER_GRACE = 10000;
const OPEN_GRACE = 5000;

const pending = new Map();
const opening = new Map();
const handled = new Set();
const evened = new Map();
const owners = new Map();
let evening = false;

const isHolder = k => Boolean(k?.argv?.includes(HOLDER[2]));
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

async function core(method, params) {
  const request = JSON.stringify({ jsonrpc: "2.0", id: "1", method, params });
  const r = await exec("sh", ["-c", 'printf "%s\\n" "$1" | hc connect', "sh", request], { timeout: 5000 });
  const reply = JSON.parse(r.stdout.split("\n").find(line => line.trim()) ?? "{}");
  if (reply.error || !reply.result) throw new Error(reply.error?.message ?? "no reply from herdr-core");
  return reply.result;
}

async function evenOut(ids) {
  const doc = await core("doc.get", { name: "herdr-app" });
  let changed = false;
  for (const space of doc.value?.spaces ?? []) for (const tab of space.tabs ?? []) {
    const kids = tab.root?.children;
    if (!ids.has(tab.id) || !kids?.length) continue;
    const weight = 1 / kids.length;
    for (const kid of kids) {
      if (kid.size?.weight === weight) continue;
      kid.size = { ...kid.size, weight };
      changed = true;
    }
  }
  if (changed) await core("doc.set", { name: "herdr-app", value: doc.value, version: doc.version });
}

function evenTabs(tabs, list, byAddress) {
  if (evening) return;
  const due = new Map();
  for (const tab of tabs) {
    if (!/ Workers \d+$/.test(tab.name) || [...pending.values()].includes(tab.id)) continue;
    const here = list.filter(p => p.tab === tab.id);
    if (!here.length || here.some(p => isHolder(byAddress.get(p.terminal)))) continue;
    const shape = here.map(p => p.pane).sort().join(" ");
    if (evened.get(tab.id) !== shape) due.set(tab.id, shape);
  }
  for (const id of evened.keys()) if (!tabs.some(t => t.id === id)) evened.delete(id);
  if (!due.size) return;
  evening = true;
  evenOut(new Set(due.keys()))
    .then(() => { for (const [id, shape] of due) evened.set(id, shape); })
    .catch(() => {})
    .finally(() => { evening = false; });
}

function taskName(tab, space) {
  const name = tab.named ? tab.name : space.name;
  return name.replace(/ Workers \d+$/, "");
}

export function placeWorkers() {
  const now = Date.now();
  const live = terminals().filter(k => k.state === "live");
  const byAddress = new Map(live.map(k => [k.address, k]));
  const list = panes();
  const paneOf = new Map(list.filter(p => p.terminal).map(p => [p.terminal, p]));
  const local = spaces().filter(s => !s.machine);
  const tabs = local.flatMap(s => s.tabs.map(t => ({ ...t, space: s })));

  for (const [address] of pending) if (!byAddress.has(address) || paneOf.has(address)) pending.delete(address);
  for (const [name, o] of opening) {
    const made = tabs.find(t => t.space.id === o.space && t.name === name);
    if (made && !owners.has(made.id)) owners.set(made.id, o.root);
    if (made || now - o.at > OPEN_GRACE) opening.delete(name);
  }

  for (const id of owners.keys()) if (!tabs.some(t => t.id === id)) owners.delete(id);

  const waiting = tab => [...pending.values()].filter(id => id === tab).length;
  const load = tab => list.filter(p => p.tab === tab && !isHolder(byAddress.get(p.terminal))).length + waiting(tab);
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
    if (!k.parent || isHolder(k) || k.address.includes("/") || handled.has(k.address)) continue;
    if (paneOf.has(k.address) || k.labels?.["herdr.tab"]) { handled.add(k.address); continue; }
    const lead = leadPane(byAddress.get(k.parent), byAddress, paneOf);
    const home = lead && tabs.find(t => t.id === lead.tab);
    if (!home) continue;
    const root = rootOf(k, byAddress);
    const task = taskName(home, home.space);
    const pattern = new RegExp(`^${escape(task)} Workers (\\d+)$`);
    const named = tabs.filter(t => t.space.id === home.space.id && pattern.test(t.name))
      .map(t => ({ tab: t, n: Number(pattern.exec(t.name)[1]) }))
      .sort((a, b) => a.n - b.n);
    let target = named.find(({ tab }) => ownedBy(tab.id, root) && load(tab.id) < PER_TAB)?.tab;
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
    hc(["label", k.address, `herdr.space=${target.space.id}`, `herdr.tab=${target.id}`])
      .then(r => { if (r.code !== 0) pending.delete(k.address); })
      .catch(() => pending.delete(k.address));
  }

  evenTabs(tabs, list, byAddress);
}
