#!/usr/bin/env bash
class=herdr-app
if [[ $(cat "$XDG_RUNTIME_DIR/hypr-profile" 2>/dev/null) == work ]]; then
	class=herdr-app-work
	export HC_SESSION=work HERDR_APP_HOME="$HOME/.config/herdr-app-work" HERDR_APP_ID=herdr-app-work
fi

if hyprctl clients -j | jq -e --arg c "$class" 'any(.[]; .class == $c)' >/dev/null; then
	exec hyprctl dispatch "hl.dsp.focus({ window = \"class:^$class\$\" })"
fi
exec "$HOME/.local/bin/herdr-app"
