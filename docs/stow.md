# Stow layout

Packages live in layers. A package is a directory named after its tool that mirrors `$HOME`; the
deployed files are symlinks back into this repo, so editing a file here changes the live config
immediately.

```
platform/
  shared/    every machine, Windows included
  unix/      Linux, WSL and macOS
  desktop/   Linux with a compositor (not WSL)
  darwin/    macOS
  windows/   Windows (linked by install.ps1)
profile/
  personal/  personal machines
  work/      work machines
```

A machine links its platform layers plus its profile layer. The same tool can have a package in
several layers, each adding its own files: `platform/shared/git` holds the shared git settings,
`profile/personal/git` and `profile/work/git` the identity.

## Platform layers

`layers.conf` maps each OS to its platform layers, and both `Makefile` and `install.ps1` read it:

```
linux    shared unix desktop
wsl      shared unix
darwin   shared unix darwin
windows  shared windows
```

`Makefile` picks the OS on `uname -s` plus a WSL check (`microsoft` in `/proc/sys/kernel/osrelease`).
`desktop` holds the Wayland rice and GUI apps, which WSL skips: it has no compositor, and the terminal
runs on the Windows side.

`make packages` prints the current host's package folders, and `make packages OS=darwin PROFILE=work`
any other. A new package is a new folder in the right layer; nothing else lists it.
`tests/test_packages.py` fails when `layers.conf` and the folders disagree, when two packages linked on
the same machine ship the same file, or when `make` and `install.ps1` pick differently
(`uv run python -m unittest tests/test_packages.py`).

## Profiles

Each machine is `personal` or `work`. Work machines get the same shell, editor and tools, without
personal identities, hosts and keys:

| | personal | work |
| --- | --- | --- |
| git identity | `git`: phillhood by default, shychedelic and Aethon by directory | `git`: Aethon by default, phillhood name and email under `~/Dev/phillhood/` with no key |
| SSH hosts | `ssh`: forge and homelab | none |
| homelab helpers | `zsh`, `pwsh`: `kdeploy` | none |

A profile package is linked when the machine also links a platform package with the same name, or when
no platform layer has a package by that name at all. So `profile/personal/zsh` extends `zsh` and is
skipped on Windows, `profile/personal/pwsh` is the reverse, and `profile/personal/ssh`, with no
platform counterpart, goes to every personal machine. Personal machines without the homelab key (the
mac) still get the homelab hosts; `ssh` to them fails authentication, as it would with no entry.

`platform/shared/git/.gitconfig` carries the shared settings and includes `~/.gitconfig-profile`, which
each profile's `git` supplies. `.gitconfig-aethon` stays in `platform/shared/git`, since both profiles
use it. `tests/test_git_ssh.py` checks the identity and key per directory for both profiles.

The profile is saved in `~/.config/dotfiles/profile`; unset means `personal`. `make install
PROFILE=work` (or `.\install.ps1 -Profile work`) sets it, and later runs reuse it. Switching an
existing machine:

```sh
make unstow                  # with the old profile, so its packages' links go
make install PROFILE=work
```

Moving a file between packages leaves its old link dangling, and stow won't clean it up. Unstow before
pulling such a change, or list the dangling links afterwards and delete them before restowing:

```sh
find ~ -xtype l -lname '*phillhood/dotfiles*' -not -path "$HOME/Dev/*"
```

## Per-OS overlays

Where one config file needs a few different lines per OS, the shared file stays in the common layer
and the divergent keys go in the OS layer's package of the same name, loaded through the tool's own
optional include. `ghostty` is the worked example: `platform/unix/ghostty/.config/ghostty/config` ends
with `config-file = ?os.conf`, and `platform/desktop/ghostty` and `platform/darwin/ghostty` each supply
an `os.conf`. The `?` makes a missing overlay a no-op.

Two layers rather than both overlays shipped side by side, because Ghostty parses the full key schema
on every platform: a macOS-only key like `macos-option-as-alt` is accepted, and inert, on Linux. With
both files stowed, a key added to one overlay and forgotten in the other would apply on both OSes.

Tools that load a single file use their own per-OS switch instead. `fastfetch` has no include, so its
modules carry `"condition": { "system": ... }`.

The shell picks per OS at runtime instead: `.zshrc` sources `~/.config/utils/distro/<os>`, keyed on
`/etc/os-release`'s `$ID` where it exists and lowercased `uname -s` otherwise. It runs before the
`starship`/`fnm`/`fzf`/`atuin` init evals so Homebrew's `shellenv` is on `PATH` in time, and each eval is
guarded by `command -v` so a host missing a tool still gets a working shell. Ubuntu/WSL gets `distro/ubuntu`,
which starts an `ssh-agent` on a fixed socket (Ubuntu's user unit only runs under X) and moves WSL's
Windows `PATH` entries into `$winpath`, searched only from `command_not_found_handler`.

## --no-folding

Always pass `--no-folding` when calling `stow` directly; `make` already does. Without it, stowing
`ssh/` or `claude/` onto a host lacking `~/.ssh` or `~/.claude` symlinks that whole directory to
this repo, so a key or credential written there later lands inside it.

## Gitignore does not stop stow

`.gitignore` keeps build output, backups and runtime state out of git, but stow still links anything
sitting in a package directory. Stow's built-in ignore list doesn't cover `*.bak`, so a stray backup
inside a package is symlinked by `make stow`.

A package that needs its own exclusions gets a `.stow-local-ignore`. Its patterns are anchored at
both ends and matched per path segment, so `.*\.bak.*` is required; `\.bak.*$` matches nothing. It
also replaces stow's default ignore list for that package. Because stow plans every package before
applying any, one conflicting file prints `All operations aborted` and leaves every package unlinked.

## herdr-app mods are folder links

herdr-app refuses a mod's `import` when the imported file's real path is outside that mod's folder.
Stowed file by file, a mod's `icons.js` resolves into this repo and the mod fails to load with
"resolves outside the application directory". A single file mod such as `close-pane-confirm` loads,
which hides the problem until a mod imports something.

So mod sources live in `platform/desktop/herdr-app/mods/`, which the package's `.stow-local-ignore`
keeps out of `$HOME`. Each home's `mods/<name>` is a relative link committed in the package, pointing
at that folder. Stow links the link, so the whole folder resolves into the repo and imports stay
inside it. Add a new mod there and link it from each home; don't put mod files under `.config`.

There are two homes. `~/.config/herdr-app` is the personal window. `~/.config/herdr-app-work` is
the work window, started with `HC_SESSION=work HERDR_APP_HOME=~/.config/herdr-app-work
HERDR_APP_ID=herdr-app-work` by `~/.config/hypr/scripts/herdr.sh` when the Hyprland profile is work.
The separate herdr-core session keeps the work machines out of the personal window. The work
home links keys, layout, theme and mods from the personal home and keeps its own `settings.json`,
which differs only in `theme` and its saved layout choices. Change font or size in both.

The `phill` layout is a clone of Herdr's `main` (0.1.20), so its Settings › Look options keep
working. Its sidebar is `my-side`, a clone of `sheet-side` that adds an Icon choice to Space marks
(the default). A space's icon is, in order: its name in `OVERRIDES` in `my-side/icons.js` (files in
`my-side/icons/`), a repo's `.herdr/icon.svg` or `.png`, or the best `icon`/`favicon`/`logo` file
within four levels of the repo root of the space's first terminal, found on the space's machine.
Spaces with none show a letter. A space without an icon is looked at again every 30 seconds, one
with an icon every 5 minutes. Found icons are copied to `<app home>/space-icons/`, which is not
tracked.

The top bar is `my-tabs`, a clone of `sheet-tabs` with an Editor button beside Files and Changes.
It shows the custom `editor` mod in the right panel's stack, widens the panel to at least 760px,
and is also bound to `alt-shift-e` (`my-tabs.editor`).

Sub-agents (workers an orchestrator starts with `hc run --bg`) start with no pane, so Herdr would
only show them in its peek float. `my-side/workers.js` gives each one a pane instead: once a second
the agent list looks for live sub-agents without a pane and labels each into a background tab named
`<task> Workers 1`, `<task> Workers 2` and so on, three panes to a tab, in the space of its nearest
ancestor that has a pane. `<task>` is the ticket key that ancestor's tab name starts with
(`PAU-65 Workers 1`), or else the space name (`pault Workers 1`), so a worker's own sub-agents join
the same tabs. Workers tabs named the older way, after the whole tab name, are renamed to match. A
terminal labelled `herdr.space` and `herdr.tab` is adopted into that tab without taking focus. A new
tab starts with a placeholder terminal, because `tab.new` always makes one; its pane closes as soon
as a worker lands beside it, or after ten seconds with nothing on the way. A sub-agent with no
template, no agent status and no agent program, such as a `preview-*` dev server, is a service: it
joins one of its orchestrator's workers tabs whatever that tab holds, and does not count toward the
three. Adopting a terminal halves the last pane, so once a workers tab's panes settle, the mod
rewrites the tab's tree in core's `herdr-app` document with `doc.get` and a versioned `doc.set`,
since no command sizes panes by weight: agents and any pane opened by hand share the top row
evenly, and services sit in a full-width strip a quarter high underneath. That happens again only
when a sub-agent comes or goes, so a resize or split by hand holds until then. In the sidebar, an
orchestrator whose sub-agents span more than one workers tab shows a `Workers N` heading over each
tab's group, and clicking one shows that tab. Each sub-agent is placed
once per app start, so a worker sent back with `terminal.park` stays parked until the app restarts.
Sub-agents on other machines are left alone. Closing a workers tab ends the workers in it.

The workers themselves are herdr-core templates in `platform/unix/herdr-core`, linked on every Unix
machine: `implementer`, `precise` (pi), `reviewer` (Codex), `reviewer-claude`, `scout`, `verifier`
and `designer`. Each writes its report to the file its brief names, under `/tmp/claude-*`, then
sends the path to its parent with `hc send`. The Codex reviewer runs in a `workspace-write` sandbox
in the report folder, with network access so `hc send` can reach the core: a read-only sandbox can
neither write the report nor send it. This repo is mirrored publicly, so the templates stay free of
anything specific to an employer; work-only rules live on the work machine.

The editor follows the shown Herdr tab: each tab has its own open files, and its tree is rooted at
the repo of that tab's first terminal. While no files are open the tree moves with that terminal's
`cd`; with files open it stays put. Clicking the root's name (or `ctrl-alt-r`) picks another root,
as does "Open as Root Folder" on a folder's right-click menu, and a picked root stays until "Follow
the terminal" is picked. Files open during a move stay open on the same paths. The picker is a
dropdown under the root's name with the repo's worktrees, "Follow the terminal" and "Other folder…",
which swaps the list for a path box. Picking a worktree reopens the open files at the same paths in that
worktree, and is refused while any has unsaved edits. Open files and the root are saved per Herdr tab
id, which survives restarts.
Each tab also has its own place (right or below, docked or floating) and size, kept when the root
moves. Which panel is open (editor, Files, Changes or none) is per tab too, kept by `my-tabs`. A new
tab starts with none, and its editor floating on the right at the size last used in its folder. Whether
the explorer is shown, explorer width and word wrap are saved per folder (machine and repo root), so
tabs on the same repo share them, as do the repo's worktrees. All of it is kept separately in each
app home. Images on another machine are copied over `exec` into `<app home>/data/editor/preview/`
to be shown, after asking above 50 MB; PDFs preview on this computer only. A preview tab
(opened with a single click, shown underlined) is replaced by the next preview until it is edited
or double-clicked, and only the active preview is restored. Clicking a file path in a terminal opens
it in the editor at the clicked line: `editor/link.js` is a file link handler listed after
`image-view` in the layout's `link_handlers`, so images still open in image-view and binaries,
folders and missing files fall through to Herdr's default. Format (`shift-alt-f`) runs the project's
formatter on the space's machine against a hidden copy beside the file, then applies the result as
an undoable edit without saving. The formatter reads the copy under the file's real path, so the
project's config applies, but ignore files do not: an explicit format always formats. Web files use
the nearest `node_modules` above the file (Biome where a `biome.json` is found, else Prettier), then
a global Prettier or Biome. Other types use `gofmt`, `ruff`/`black`, `rustfmt`, `shfmt`, `taplo`,
`stylua`, `clang-format` (C, C++, CUDA, proto), `tofu`/`terraform fmt` (`.tf`, `.tfvars`, `.hcl`),
CSharpier (pinned in a `dotnet-tools.json`, else the global tool, preferring the SDK in `~/.dotnet`)
and, for PHP, the global Prettier with `@prettier/plugin-php` installed under
`~/.local/share/prettier-plugins` (`npm install --prefix ~/.local/share/prettier-plugins
@prettier/plugin-php`). Formatters are not installed by this repo.
In the editor, `ctrl-=`, `ctrl--` and `ctrl-0` (and Ctrl+scroll) change its text size, which is
kept across workspaces; on an image they zoom instead, as does a plain scroll. Changing the text
size rebuilds the open file's editor, which keeps the text and cursor but clears its undo history.

Edits to a mod's files through the folder link don't hot-reload, and `layout.switch` to the layout
already shown keeps the old code. Switch to another layout and back to load the new code. A clone never updates, so after a Herdr update compare
`sheet-side` against `my-side` and carry its changes over.

## Repo-only files

`tools/` is not stowed. `tools/terminals/` holds terminal colour-scheme tooling, and `tools/canonical/`
holds reference configs that a tool rewrites live (`.claude/settings.json`, `.ssh/config`). Those are
applied by `bootstrap` or `make ssh-config`, not stow. Merge the Claude settings into
`~/.claude/settings.json` (`jq -s '.[0] * .[1]'`) rather than overwriting it.

## Migrating an existing machine

`make adopt` takes over files that already exist as real files at the target. For each one it moves the
local file into the repo, overwriting the tracked copy, then symlinks it back. Run it once, from a clean
tree, and review the result:

```sh
git status     # start clean
make adopt
git diff       # every adopted change shows up here
git restore .  # discard unwanted drift, or commit what you want to keep
```

Re-running it later can silently replace committed config with stale local files.

## herdr-app editor slots

The `phill` layout holds the editor four times: in `panel` (right), `editor-below`, and two floating
blocks. Only one shows. Moving it never uses `layout.set`, which would rewrite the tracked layout file
that both homes share.

- `place.js` decides which slot shows, from shared `editor.places` and `editor.sizes` (both by Herdr tab
  id) and `editor.open`. `my-tabs` restores the shown tab's panel and slot on a tab switch. Clicking or
  scrolling the tab bar does it in the same step as the switch; shortcuts use Herdr's own `tab.*`
  commands, so `my-tabs` corrects it a frame later and the panes can resize twice.
  Mods can't import from each other, so `editor` and `my-tabs` each carry a copy: keep them identical.
- The slots share open files, unsaved text and undo in memory. Saved tabs and folder settings are in
  shared `editor.saved`, because Herdr gives each floating block its own `localStorage`.
- `editor-room` fills the sheet's right and bottom margins to measure the area. A floating block sizes
  to its content and can't use percentages.
- A tab's root is only known once git answers, so its first draw uses the settings of the innermost saved
  folder holding the terminal's folder. Waiting for git instead makes the editor visibly resize on opening.
- Herdr draws a 1px border around a floating block and pads it 5px above and below, with no setting for
  either. The floating editor cancels the padding with a negative margin and shows its own border only
  while focused, so all four sides match.
