# ~/.zshrc — managed by stow (~/Dev/phillhood/dotfiles)

# ---- PATH ----
export PATH="$HOME/go/bin:$PATH"
export BUN_INSTALL="$HOME/.bun"
export PATH="$BUN_INSTALL/bin:$PATH"
export PATH="$HOME/.local/share/fnm:$PATH"
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"

# ---- OS-specific configs + utils ----
# Sourced before the tool evals below: on macOS this is where brew puts
# starship/fnm/fzf/etc on PATH, so moving it later breaks every one of them.
if [ -f /etc/os-release ]; then
  . /etc/os-release
  os_utils="$HOME/.config/utils/distro/$ID"
else
  os_utils="$HOME/.config/utils/distro/$(uname -s | tr '[:upper:]' '[:lower:]')"
fi
[ -r "$os_utils" ] && source "$os_utils"
unset os_utils

export PATH="$HOME/.local/bin:$HOME/go/bin:$PATH"

# ---- zinit (plugin manager) ----
ZINIT_HOME="${XDG_DATA_HOME:-${HOME}/.local/share}/zinit/zinit.git"
[ ! -d "$ZINIT_HOME" ] && mkdir -p "$(dirname "$ZINIT_HOME")"
[ ! -d "$ZINIT_HOME/.git" ] && git clone https://github.com/zdharma-continuum/zinit.git "$ZINIT_HOME"
source "${ZINIT_HOME}/zinit.zsh"

# Plugins
zinit light zsh-users/zsh-syntax-highlighting
zinit light zsh-users/zsh-completions
zinit light zsh-users/zsh-autosuggestions
zinit light Aloxaf/fzf-tab

# Oh-My-Zsh snippets
zinit snippet OMZP::git
zinit snippet OMZP::sudo
zinit snippet OMZP::docker
zinit snippet OMZP::command-not-found
zinit snippet OMZP::kubectl
zinit snippet OMZP::kubectx

# ---- Lazy fallback PATH ----
# Dirs stashed in $winpath (WSL's Windows PATH, see distro/ubuntu) are only searched
# when a command isn't found, before falling back to command-not-found's suggestions.
if (( ${#winpath} )); then
  (( $+functions[command_not_found_handler] )) &&
    functions[_cnf_fallback_handler]=$functions[command_not_found_handler]
  command_not_found_handler() {
    local dir
    for dir in $winpath; do
      [[ -x $dir/$1 && ! -d $dir/$1 ]] && { "$dir/$1" "${@:2}"; return }
    done
    if (( $+functions[_cnf_fallback_handler] )); then
      _cnf_fallback_handler "$@"
    else
      print -u2 "zsh: command not found: $1"
      return 127
    fi
  }
fi

# ---- Completions ----
autoload -Uz compinit && compinit
zinit cdreplay -q

zstyle ':completion:*' matcher-list 'm:{a-z}={A-Za-z}'
zstyle ':completion:*' list-colors "${(s.:.)LS_COLORS}"
zstyle ':completion:*' menu no
zstyle ':fzf-tab:complete:cd:*' fzf-preview 'eza --icons --color=always $realpath'
zstyle ':fzf-tab:complete:__zoxide_z:*' fzf-preview 'eza --icons --color=always $realpath'

# ---- History ----
HISTFILE=~/.zsh_history
HISTSIZE=10000
SAVEHIST=10000
setopt appendhistory sharehistory hist_ignore_space \
       hist_ignore_all_dups hist_save_no_dups hist_ignore_dups hist_find_no_dups

# ---- Keybindings ----
bindkey '\t\t' autosuggest-accept   # double-Tab accepts autosuggestion
bindkey '^p' history-search-backward
bindkey '^n' history-search-forward

# ---- Prompt ----
command -v starship >/dev/null && eval "$(starship init zsh)"
_prompt_spacer() { (( _prompt_drawn++ )) && print }
autoload -Uz add-zsh-hook && add-zsh-hook precmd _prompt_spacer
clear() { command clear "$@"; _prompt_drawn=0 }
_cursor_bar() { print -n '\e[5 q' }
add-zsh-hook precmd _cursor_bar

# ---- Shell integrations ----
command -v fnm >/dev/null && eval "$(fnm env --use-on-cd --shell zsh)"
# uv's completion script is large; cache it and regenerate when uv is updated
if command -v uv >/dev/null; then
  _uv_comp="${XDG_CACHE_HOME:-$HOME/.cache}/uv-completion.zsh"
  [[ ! -s $_uv_comp || $commands[uv] -nt $_uv_comp ]] && uv generate-shell-completion zsh >| $_uv_comp
  source $_uv_comp
  unset _uv_comp
fi
command -v fzf >/dev/null && eval "$(fzf --zsh)"
command -v atuin >/dev/null && eval "$(atuin init zsh --disable-up-arrow)"
command -v direnv >/dev/null && eval "$(direnv hook zsh)"
command -v zoxide >/dev/null && eval "$(zoxide init zsh --cmd cd)"

# ---- Aliases ----
alias c='clear'
alias ~='cd ~'
alias ..='cd ..'
alias ls='eza --icons'
alias ll='eza -lb --icons --git'
alias la='eza -lba --icons --git'
alias lls='eza -lb --icons --git --sort=size --reverse'
alias las='eza -lba --icons --git --sort=size --reverse'
alias tree='eza --tree --icons'
alias cat='bat --paging=never'
alias grep='rg'
alias vim='nvim'
alias py='uv run python'
alias pyr='uv run'
alias pip='uv pip'
alias loadenv="setopt allexport ; . ./.env ; unsetopt allexport"
alias loadenv-staging="setopt allexport ; . ./.env.staging ; unsetopt allexport"
alias edit="spiceedit"
# Kubernetes
alias k='kubectl'
alias kctx='kubectx'
alias kns='kubens'
# Herdr
hs() { herdr --session "${1:-default}" }
alias hsl='herdr session list'
alias hsk='herdr session stop'
alias hsd='herdr session delete'

# ---- Environment ----
export SOPS_AGE_KEY_FILE="$HOME/.age/dev.txt"
# Speed up fzf walking
export FZF_DEFAULT_OPTS="${FZF_DEFAULT_OPTS} --walker-skip=.git,node_modules,target"
# Read/write herdr's config straight out of the repo, so an in-app settings write
# can never detach ~/.config/herdr/config.toml (still stowed) from the dotfiles copy
herdr_config=$HOME/.config/herdr/config.toml
[[ -L $herdr_config ]] && export HERDR_CONFIG_PATH=${herdr_config:A}
unset herdr_config

# ---- Personal shell utils ----
for file in $HOME/.config/utils/*(-.N); do
  [ -r "$file" ] && source "$file"
done

# ---- Installer wasteland ----

# ---- dotnet ----
export DOTNET_ROOT=$HOME/.dotnet
export PATH=$HOME/.dotnet:$HOME/.dotnet/tools:$PATH
export DOTNET_CLI_TELEMETRY_OPTOUT=1

# ---- pen.dev ----
penopen() {
  if (( $# == 0 )); then
    echo "usage: penopen <file.pen>..." >&2
    return 1
  fi
  local f
  for f in "$@"; do
    if [[ ! -f $f ]]; then
      echo "penopen: not a file: $f" >&2
      return 1
    fi
    /opt/pen-dev-appimage/pen-dev.AppImage --no-sandbox "${f:A}" >/dev/null 2>&1 &!
  done
}
