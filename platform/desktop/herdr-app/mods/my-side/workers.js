import { panes, spaces, terminals, exec, hc, run } from "herdr";

const PER_TAB = 3;
const HOLDER = ["sh", "-c", ": herdr-workers; exec sleep infinity"];
const HOLDER_GRACE = 10000;
const OPEN_GRACE = 5000;

const pending = new Map();
const opening = new Map();
const handled = new Set();
const evened = new Map();
let evening = false;

const isHolder = k => Boolean(k?.argv?.includes(HOLDER[2]));
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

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
  for (const [name, at] of opening) if (now - at > OPEN_GRACE || tabs.some(t => t.name === name)) opening.delete(name);

  const waiting = tab => [...pending.values()].filter(id => id === tab).length;
  const load = tab => list.filter(p => p.tab === tab && !isHolder(byAddress.get(p.terminal))).length + waiting(tab);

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
    const task = taskName(home, home.space);
    const pattern = new RegExp(`^${escape(task)} Workers (\\d+)$`);
    const pool = tabs.filter(t => t.space.id === home.space.id && pattern.test(t.name))
      .map(t => ({ tab: t, n: Number(pattern.exec(t.name)[1]) }))
      .sort((a, b) => a.n - b.n);
    let target = pool.find(({ tab }) => load(tab.id) < PER_TAB)?.tab;
    if (!target) {
      const used = new Set(pool.map(({ n }) => n));
      let n = 1;
      while (used.has(n)) n++;
      const name = `${task} Workers ${n}`;
      if (opening.has(name)) continue;
      const before = new Set(home.space.tabs.map(t => t.id));
      opening.set(name, now);
      run("tab.new", { name, space: home.space.id, folder: k.cwd ?? undefined, argv: HOLDER, focus: false });
      const made = spaces().find(s => s.id === home.space.id)?.tabs.find(t => !before.has(t.id));
      if (!made) continue;
      target = { ...made, space: home.space };
      tabs.push(target);
    }
    handled.add(k.address);
    pending.set(k.address, target.id);
    hc(["label", k.address, `herdr.space=${target.space.id}`, `herdr.tab=${target.id}`])
      .then(r => { if (r.code !== 0) pending.delete(k.address); })
      .catch(() => pending.delete(k.address));
  }

  evenTabs(tabs, list, byAddress);
}
