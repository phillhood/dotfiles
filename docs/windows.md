# Windows

Windows has no `make` or `stow`, so `install.ps1` does the same job: each package mirrors `$HOME`, only
files are linked, and directories are created as real directories (`--no-folding`). A leading
`Documents\` in a package maps to the real Documents folder, which is how `platform/windows/pwsh`
reaches `Documents\PowerShell\profile.ps1`.

```powershell
git clone https://git.lab.phillhood.ca/phillhood/dotfiles.git $HOME\Dev\phillhood\dotfiles
cd $HOME\Dev\phillhood\dotfiles
.\install.ps1 -Profile work   # first run: pick personal or work; later runs remember it
.\install.ps1            # link every Windows package for this machine's profile
.\install.ps1 -Unlink    # remove the links
.\install.ps1 -Adopt     # one-time takeover of existing real files; review git diff after
```

`git.lab.phillhood.ca` only resolves on the home LAN. Off it, clone the read-only GitHub mirror,
`https://github.com/phillhood/dotfiles.git`, instead.

Linking needs Developer Mode (Settings > System > For developers) or an elevated shell. Run it from
Windows PowerShell 5.1 on a bare machine; pwsh 7 isn't required until the profile loads.

Switching an existing machine to another profile: `.\install.ps1 -Unlink` first, while it still has
the old profile, then `.\install.ps1 -Profile <new>`. See [Profiles](stow.md#profiles).

`install.ps1` also locks down `~/.ssh` on a full run. Created plainly, the folder
inherits the profile folder's permissions, and where another account can read the profile, Windows
OpenSSH refuses `~/.ssh/config` with `Bad owner or permissions`. So it removes inheritance and grants
full control only to the current user, SYSTEM and Administrators
(`icacls /inheritance:r /grant:r ...:(OI)(CI)F`), by SID so it works on non-English Windows. Files
inside inherit that and lose any other account's inherited access, including files from before the
change. Explicit grants set directly on a file inside are left alone.

## Packages

`install.ps1` links the `windows` row of `layers.conf` plus the machine's profile layer
(`.\install.ps1 -List` prints the folders):

| Layer | Packages |
| --- | --- |
| `platform/shared` | `bat` `claude` `git` `helm` `k9s` `nvim` `pi` `starship` |
| `platform/windows` | `pwsh` |
| `profile/personal` | `git` `pwsh` `ssh` (its `zsh` is skipped: Windows has no `zsh`) |
| `profile/work` | `git` |

Not on Windows: `platform/unix` (zsh, tmux, herdr, htop, cava live in WSL; `ghostty` has no Windows
build; `btop` on Windows is btop4win with a different config; `fastfetch`'s `command` modules are POSIX
`sh`) and `platform/desktop`.

## XDG_CONFIG_HOME

`install.ps1` sets the user variable `XDG_CONFIG_HOME=%USERPROFILE%\.config` when it's unset. Neovim,
bat, k9s and helm all honour it on Windows, so their packages link to the same `~/.config/...` paths as
on Linux instead of needing Windows-only copies under `AppData`. Starship reads
`~/.config/starship.toml` regardless.

## Shell

`platform/windows/pwsh` is the PowerShell 7 port of `.zshrc`: same prompt (starship, with the blank line
between prompts and the bar cursor), the same aliases as functions (`ls`/`ll`/`la` via eza, `cat` via
bat, `grep` via rg, `py`/`pip` via uv, `k`/`kctx`/`kns`), and the same integrations (fnm, uv
completions, fzf, atuin, direnv, zoxide as `cd`). Each is skipped when the tool is missing.
PSReadLine stands in for the zsh plugins: Emacs keys, inline history suggestions (Ctrl+f or End to
accept), Ctrl+p/Ctrl+n prefix history search, and a leading space keeps a line out of history. With the
PSFzf module, Tab opens fzf completion as fzf-tab does.

Shift+Enter adds a line. A terminal sends Shift+Enter as a plain `\r`, the same as Enter, so Windows
Terminal and Ghostty both send `ESC CR` (Alt+Enter) for it instead, and the profile binds Alt+Enter to
PSReadLine's `AddLine`. ConPTY reliably passes Alt+Enter through, which is what makes it work over
`ssh`. Claude Code and zsh read `ESC CR` as a newline too.

`~/.config/powershell/utils/*.ps1` mirrors `~/.config/utils`: `ask`, `emocode`, `shellbench`,
`dockstats` and `docklogs`, plus `kdeploy` from `profile/personal/pwsh` on personal machines.

The profile is `profile.ps1` (all hosts), so it also loads in the VS Code terminal. It returns
straight away when pwsh only runs a command (`-c`, `-Command`, `-File`, `-EncodedCommand` without
`-NoExit`), as zsh skips `.zshrc` for `ssh host cmd`: a one-off command starts in ~0.5s instead of
~1.9s, and doesn't get the profile's aliases. VS Code starts pwsh with `-NoExit -Command`, so it still
loads there.

### SSH sessions

Windows OpenSSH starts Windows PowerShell 5.1 unless told otherwise, and 5.1 reads
`Documents\WindowsPowerShell\`, not this profile. One-time, per machine, from an elevated shell:

```powershell
winget install --id Microsoft.PowerShell --source winget --scope machine --installer-type wix
Set-ItemProperty HKLM:\SOFTWARE\OpenSSH -Name DefaultShell -Value 'C:\Program Files\PowerShell\7\pwsh.exe'
Set-ItemProperty HKLM:\SOFTWARE\OpenSSH -Name DefaultShellCommandOption -Value '-c'
```

The MSI matters: sshd can't reliably start the Store build, whose real path changes with each update.
`DefaultShellCommandOption` reaches pwsh as a single argument, so `-NoProfile -Command` there fails
every `ssh host cmd`; the profile's early return does that job instead. The setting is machine-wide,
so it changes the shell for every account's SSH sessions.

## Software

`install.ps1` installs nothing. The profile and packages expect:

```powershell
winget install Microsoft.PowerShell Git.Git Starship.Starship eza-community.eza sharkdp.bat `
  BurntSushi.ripgrep.MSVC sharkdp.fd junegunn.fzf ajeetdsouza.zoxide Neovim.Neovim astral-sh.uv `
  Schniz.fnm direnv.direnv GitHub.cli jqlang.jq Helm.Helm Derailed.k9s
Install-Module PSFzf -Scope CurrentUser
```

plus atuin and a Nerd Font (MesloLGS, as Ghostty uses) set in the terminal.

## Line endings

`.gitattributes` forces LF on every checkout. Without it Git for Windows' default `core.autocrlf=true`
writes the Claude hooks and statusline with CRLF, and bash fails on them with `$'\r': command not found`.

## Claude Code

The `claude` package is shared as-is. Claude Code runs its hooks and statusline through Git Bash, so
they need Git for Windows and `jq`. Windows `jq` writes CRLF, so the hooks and statusline strip `\r`
from its output. The `uv-python` and `commit-msg-guard` hooks match `Bash|PowerShell`, and both parse
the PowerShell forms Claude writes: `@'...'@` here-string commit messages, backtick line
continuations, the `&` call operator and `python.exe`. `worktree-guard` covers file edits everywhere
but git commands only in Bash; a PowerShell `git commit` in a main checkout goes through.

Merge the canonical settings into `~/.claude/settings.json` rather than copying them, keeping the
live `permissions.allow` entries (`*` replaces arrays):

```powershell
jq -s '.[0] as $l | .[1] as $c | ($l * $c) | .permissions.allow = ((($l.permissions.allow // []) + ($c.permissions.allow // [])) | unique)' `
  $HOME\.claude\settings.json tools\canonical\.claude\settings.json
```

## git over SSH

Git for Windows runs `core.sshCommand` through its own `sh`, where a bare `ssh` is its bundled
`/usr/bin/ssh`. That ssh can't reach the Windows `ssh-agent` service, so every push would prompt for
the key's passphrase. The `sshCommand` in `.gitconfig`, `.gitconfig-shy` and `.gitconfig-aethon`
therefore names the program as `${DOTFILES_SSH:-ssh}`, keeping each identity's own `-i` key.
`install.ps1` sets the user variable `DOTFILES_SSH=C:/Windows/System32/OpenSSH/ssh.exe` when it's
unset and the OpenSSH client is installed. On Linux, WSL and macOS the variable is unset and git runs
plain `ssh` as before.

`.gitconfig` also sets `ssh.variant = ssh`. Without it git can't tell from `${DOTFILES_SSH:-ssh}`
which ssh it's running and probes with an extra `ssh -G` on every connection.

`install.ps1` won't overwrite a `DOTFILES_SSH` that's already set. `tests/test_git_ssh.py` checks
each identity's key and program, with the variable set and unset.

One-time, per machine, after running `install.ps1` and opening a new shell:

```powershell
ssh-add $HOME\.ssh\id_phill        # and id_shy, id_rsa_aethon where those identities are used
```

A key in the older PEM format also needs its `.pub` beside it, or ssh asks for the passphrase
instead of using the agent's copy.

## Terminal

Windows Terminal stands in for Ghostty: Catppuccin Mocha, MesloLGS Nerd Font, bar cursor, 4px padding,
`ctrl+w` closes the pane, and PowerShell 7 is the default profile. WT rewrites its `settings.json`
whenever a setting changes in its UI, so it's a canonical copy in
`tools/canonical/AppData/Local/Packages/Microsoft.WindowsTerminal_8wekyb3d8bbwe/LocalState/`, not a
link. Copy it over on a new machine, after pwsh is installed:

```powershell
Copy-Item tools\canonical\AppData\Local\Packages\Microsoft.WindowsTerminal_8wekyb3d8bbwe\LocalState\settings.json `
  $env:LOCALAPPDATA\Packages\Microsoft.WindowsTerminal_8wekyb3d8bbwe\LocalState\settings.json
```

When you change a setting in the WT UI that should follow you, copy it back into the canonical file.
