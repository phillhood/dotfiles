#!/usr/bin/env bash
[[ $(cat "$XDG_RUNTIME_DIR/hypr-profile" 2>/dev/null) == work ]] || exec brave "$@"

state="$HOME/.config/BraveSoftware/Brave-Browser/Local State"
dir=$(jq -r '.profile.info_cache | to_entries[] | select(.value.name | ascii_downcase == "aethon") | .key' "$state" 2>/dev/null | head -n1)

if [[ -n $dir ]]; then
	exec brave --profile-directory="$dir" "$@"
fi

notify-send -a Brave "No Brave profile named \"Aethon\"" "Opening the default profile instead."
exec brave "$@"
