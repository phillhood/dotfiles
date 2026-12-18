# ~/.zshenv — managed by stow (~/Dev/phillhood/dotfiles)

# Ubuntu's /etc/zsh/zshrc runs compinit before ~/.zshrc does; the two runs see
# different fpaths and rewrite ~/.zcompdump on every startup (~1s).
skip_global_compinit=1

typeset -U path
path=(
  $HOME/.local/bin(N-/)
  $HOME/.local/share/fnm/aliases/default/bin(N-/)
  $HOME/.local/share/fnm(N-/)
  $HOME/.cargo/bin(N-/)
  $HOME/go/bin(N-/)
  $HOME/.bun/bin(N-/)
  $HOME/.dotnet/tools(N-/)
  $path
)
export PATH
