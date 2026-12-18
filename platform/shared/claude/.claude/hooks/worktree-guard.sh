#!/bin/bash

input=$(cat)
if ! tool=$(jq -r '.tool_name // empty' <<<"$input" 2>/dev/null); then
  echo "worktree-guard: could not parse the hook payload." >&2
  exit 2
fi
tool=${tool//$'\r'/}
cwd=$(jq -r '.cwd // empty' <<<"$input")
cwd=${cwd//$'\r'/}
[ -n "$cwd" ] || cwd=$PWD

main_checkout() {
  local dir=$1 git_dir common_dir
  [ -d "$dir" ] || return 1
  git_dir=$(git -C "$dir" rev-parse --path-format=absolute --git-dir 2>/dev/null) || return 1
  common_dir=$(git -C "$dir" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || return 1
  [ "$git_dir" = "$common_dir" ] || return 1
  [ "$(git -C "$dir" rev-parse --is-bare-repository 2>/dev/null)" = "false" ] || return 1
  git -C "$dir" rev-parse --verify -q HEAD >/dev/null || return 1
  [ "$(git -C "$dir" config --bool claude.requireWorktree 2>/dev/null)" = "true" ] || return 1
  return 0
}

refuse() {
  echo "$1 is refused in a repo's main checkout, which other sessions share. Call EnterWorktree (or git worktree add under .claude/worktrees/) and do the work there; push from the worktree." >&2
  exit 2
}

case $tool in
  Edit|Write|MultiEdit|NotebookEdit)
    path=$(jq -r '.tool_input.file_path // .tool_input.notebook_path // empty' <<<"$input")
    path=${path//$'\r'/}
    [ -n "$path" ] || exit 0
    [[ $path == /* ]] || path=$cwd/$path
    if [ -e "$path" ]; then
      path=$(realpath "$path")
    fi
    dir=$(dirname "$path")
    while [ ! -d "$dir" ] && [ "$dir" != / ]; do dir=$(dirname "$dir"); done
    real=$(cd "$dir" && pwd -P) || exit 0
    path=$real${path#"$dir"}
    dir=$real
    main_checkout "$dir" || exit 0
    git -C "$dir" check-ignore -q "$path" 2>/dev/null && exit 0
    refuse "Editing a file"
    ;;
  Bash)
    cmd=$(jq -r '.tool_input.command // empty' <<<"$input")
    cmd=${cmd//$'\r'/}
    [[ $cmd == *git* ]] || exit 0
    targets=$(CMD="$cmd" CWD="$cwd" HOME="$HOME" perl -MFile::Spec -e '
      sub blank { /\G(?:[ \t]|[\\`]\n)*/gc }
      sub word {
        blank();
        return undef unless /\G((?:"(?:\\.|[^"\\])*"|\x27[^\x27]*\x27|\\.|[^\s"\x27;&|()<>])+)/gcs;
        my $w = $1;
        $w =~ s/^"(.*)"$/$1/s or $w =~ s/^\x27(.*)\x27$/$1/s;
        return $w;
      }
      sub resolve {
        my ($base, $p) = @_;
        return undef if !defined $base || !defined $p || $p =~ /[\$`*?]/;
        $p =~ s/^~(?=\/|$)/$ENV{HOME}/;
        return File::Spec->file_name_is_absolute($p) ? $p : File::Spec->catdir($base, $p);
      }
      my %write = map { $_ => 1 } qw(add am apply checkout cherry-pick clean commit merge mv pull push rebase reset restore revert rm stash switch);
      sub git {
        my $dir = $here;
        my $w;
        while (defined($w = word())) {
          last unless $w =~ /^-/;
          if ($w eq "-C") { $dir = resolve($dir, word()) }
          elsif ($w =~ /^(?:-c|--git-dir|--work-tree|--namespace|--config-env|--super-prefix)$/) { word() }
        }
        return unless defined $w && $write{$w};
        my $sub = $w;
        if ($sub eq "pull" || $sub eq "merge") {
          while (1) {
            blank();
            last if /\G(?=[;&|\n()#]|\z)/;
            my $a = word();
            if (!defined $a) { /\G./gcs; next }
            return if $a eq "--ff-only";
          }
        }
        print "$sub\t$dir\n" if defined $dir;
      }
      $_ = $ENV{CMD};
      $here = $ENV{CWD};
      $at = 1;
      my $stmt = $here;
      my (@pending, @stack);
      while ((pos() // 0) < length) {
        next if /\G(?:[ \t]|[\\`]\n)+/gc;
        if (/\G#[^\n]*/gc) { next }
        if (/\G<<(?!<)(-?)[ \t]*(?:"([^"\n]*)"|\x27([^\x27\n]*)\x27|\\?([^\s;&|<>()]+))/gc) {
          push @pending, [$2 // $3 // $4, $1];
          next;
        }
        next if /\G(?:&>>?|\d*(?:>>|<>|>\||[<>])(?:&(?:\d+|-))?)/gc;
        if (/\G\n/gc) {
          $at = 1;
          while (@pending) {
            my ($d, $dash) = @{ shift @pending };
            while (pos() < length && /\G([^\n]*)(?:\n|\z)/gc) {
              my $l = $1;
              $l =~ s/^\t+// if $dash;
              last if $l eq $d;
            }
          }
          $stmt = $here;
          next;
        }
        if (/\G\(/gc) { push @stack, $here; $stmt = $here; $at = 1; next }
        if (/\G\)/gc) { $here = pop @stack if @stack; $stmt = $here; $at = 1; next }
        if (/\G(?:&&|\|\||;)/gc) { $stmt = $here; $at = 1; next }
        if (/\G[&|]/gc) { $here = $stmt; $at = 1; next }
        my $w = word();
        if (!defined $w) { /\G./gcs; next }
        next unless $at;
        next if $w =~ /^[A-Za-z_][A-Za-z0-9_]*=/;
        next if $w =~ /^(?:sudo|env|command|exec|time|then|do|else|\{)$/;
        $at = 0;
        if ($w eq "cd" || $w eq "pushd") {
          my $t = word();
          $t = word() while defined $t && $t =~ /^-[LPe@]+$/;
          $t = word() if defined $t && $t eq "--";
          $here = (defined $t && $t eq "-") ? undef : resolve($here, $t // $ENV{HOME});
        }
        elsif ($w eq "git") { git() }
      }
    ')
    while IFS=$'\t' read -r sub dir; do
      [ -n "$sub" ] || continue
      main_checkout "$dir" && refuse "git $sub"
    done <<<"$targets"
    ;;
esac

exit 0
