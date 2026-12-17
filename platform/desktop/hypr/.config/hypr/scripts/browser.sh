#!/usr/bin/env bash
if [[ $(cat "$XDG_RUNTIME_DIR/hypr-profile" 2>/dev/null) == work ]]; then
	name=Aethon
else
	name=Personal
fi

state="$HOME/.config/BraveSoftware/Brave-Browser/Local State"
dir=$(jq -r --arg n "${name,,}" '.profile.info_cache | to_entries[] | select(.value.name | ascii_downcase == $n) | .key' "$state" 2>/dev/null | head -n1)

if [[ -n $dir ]]; then
	exec brave --profile-directory="$dir" "$@"
fi

notify-send -a Brave "No Brave profile named \"$name\"" "Opening the default profile instead."
exec brave "$@"
