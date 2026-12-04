import { panes, run, shared, setShared } from "herdr";

export const WORKERS = "Workers";
const PLACEHOLDER = ["sh", "-c", "printf '\\033[2mPick a worker above.\\033[0m\\n'; exec sleep infinity"];

export function workersPane(tab) {
  return panes().find(p => p.tab === tab && p.name === WORKERS && p.terminal);
}

export function showIn(pane, worker) {
  run("terminal.show", { terminal: worker, pane });
  setShared("workers.shown", { ...(shared("workers.shown") ?? {}), [pane]: worker });
}

export function showWorker(lead, worker) {
  const home = panes().find(p => p.terminal === lead);
  if (!home) return run("terminal.peek", { terminal: worker });
  let target = workersPane(home.tab);
  if (!target) {
    const before = new Set(panes().map(p => p.pane));
    run("pane.focus", { pane: home.pane });
    run("terminal.open", { argv: PLACEHOLDER, place: "right" });
    target = panes().find(p => p.tab === home.tab && !before.has(p.pane));
    if (!target) return run("terminal.peek", { terminal: worker });
    run("pane.rename", { pane: target.pane, name: WORKERS });
  }
  showIn(target.pane, worker);
  run("pane.focus", { pane: target.pane });
}
