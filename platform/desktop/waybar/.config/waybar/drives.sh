#!/usr/bin/env bash

set -u

media_root="${DRIVES_ROOT:-/run/media/${USER}}"

mounted() {
  findmnt -rn -o TARGET,SOURCE,SIZE |
    awk -v root="$media_root/" 'index($1, root) == 1'
}

decode() {
  printf '%b' "$1"
}

emit() {
  local rows count text tooltip
  rows=$(mounted)
  if [ -z "$rows" ]; then
    printf '{"text":"","tooltip":"","class":"empty"}\n'
    return
  fi
  count=$(printf '%s\n' "$rows" | wc -l)
  text="<span color='#8bd5ca'>󰕓</span>"
  [ "$count" -gt 1 ] && text="$text $count"
  tooltip=$(printf '%s\n' "$rows" | while read -r target source size; do
    printf '%s  %s  %s\n' "$(basename "$(decode "$target")")" "$source" "$size"
  done)
  jq -cn --arg text "$text" --arg tooltip "$tooltip" \
    '{text: $text, tooltip: ($tooltip | @html), class: "mounted"}'
}

watch() {
  emit
  udisksctl monitor 2>/dev/null | while read -r _; do
    while read -r -t 0.5 _; do :; done
    emit || exit 0
  done
}

pick() {
  local targets
  targets=$(mounted | while read -r target _; do decode "$target"; printf '\n'; done)
  [ -z "$targets" ] && return 1
  if [ "$(printf '%s\n' "$targets" | wc -l)" -eq 1 ]; then
    printf '%s\n' "$targets"
    return
  fi
  printf '%s\n' "$targets" | walker --dmenu -n -H -p "$1"
}

open() {
  local target
  target=$(pick "Open drive") || return 0
  [ -n "$target" ] && nemo "$target" >/dev/null 2>&1 &
}

eject() {
  local target out
  target=$(pick "Eject drive") || return 0
  [ -z "$target" ] && return 0
  if out=$(udiskie-umount --detach "$target" 2>&1); then
    notify-send -i drive-removable-media "Drive ejected" "$(basename "$target") is safe to remove"
  else
    notify-send -u critical -i drive-removable-media "Eject failed" "$(basename "$target"): ${out##*$'\n'}"
  fi
}

case "${1:-watch}" in
  watch) watch ;;
  open) open ;;
  eject) eject ;;
  *)
    printf 'usage: %s {watch|open|eject}\n' "$0" >&2
    exit 2
    ;;
esac
