#!/usr/bin/env bash
# Region snip, Windows Snipping Tool style (bound to Super+Shift+S).
#   1. slurp region selection
#   2. grim captures it, copied to clipboard immediately
#   3. with --edit (Ctrl+Super+Shift+S), opens in satty; Enter saves, copies and closes
#
# Gaming-aware: a true-fullscreen window (e.g. WoW) renders on top of floating
# windows, so satty would be hidden behind the game. When something is
# fullscreen we open satty on a monitor that isn't hosting it (the side
# monitor), leaving the game untouched.

tmp="$(mktemp --suffix=.png)"
full="$(mktemp --suffix=.ppm)"
picker=""
trap 'rm -f "$tmp" "$full"; [ -n "$picker" ] && kill "$picker" 2>/dev/null' EXIT

# Must run before slurp: slurp takes pointer focus and transient tooltips close.
grim -t ppm "$full" || exit 0
# hyprpicker -z ignores output transform and stretches rotated monitors.
if command -v hyprpicker >/dev/null &&
    hyprctl monitors -j | jq -e 'all(.transform == 0)' >/dev/null; then
    hyprpicker -r -z -d >/dev/null 2>&1 &
    picker=$!
    # slurp must map after hyprpicker or the frozen frame covers it.
    for _ in $(seq 1 40); do
        hyprctl layers -j | jq -e '[.. | objects | select(.namespace? == "hyprpicker")] | length > 0' >/dev/null && break
        sleep 0.005
    done
fi

# Region selection; cancel (Esc) -> empty output -> exit quietly.
geom="$(slurp)" || exit 0
[ -n "$geom" ] || exit 0
[ -n "$picker" ] && kill "$picker" 2>/dev/null
picker=""

# Assumes every monitor is at scale 1.
read -r ox oy < <(hyprctl monitors -j | jq -r '[min_by(.x).x, min_by(.y).y] | @tsv')
read -r gx gy gw gh < <(tr ',x' '  ' <<<"$geom")
magick "$full" -crop "${gw}x${gh}+$((gx - ox))+$((gy - oy))" +repage "png:$tmp" || exit 0

# Bail if the result is truncated: a partial PNG (no trailing IEND chunk) on the
# clipboard renders cut off and freezes whatever you paste into.
if [ ! -s "$tmp" ] || ! tail -c 8 "$tmp" | grep -qa IEND; then
    exit 0
fi

# Initial clip straight to the clipboard (wl-copy buffers it in memory).
wl-copy --type image/png < "$tmp"
[ "$1" = "--edit" ] || exit 0

# Annotation sizes are image pixels; shrink them for snips smaller than the 1000x700 editor window.
scale="$(jq -n --argjson w "$gw" --argjson h "$gh" '[1, ([0.4, $w / 1000, $h / 600] | max)] | min')"

# If a visible workspace has a fullscreen window, open the editor on another monitor.
mons="$(hyprctl monitors -j)"
target_mon="$(hyprctl clients -j | jq -r --argjson mons "$mons" '
    ([$mons[].activeWorkspace.id]) as $visible
    | first(.[] | select(.fullscreen != 0 and (.workspace.id | IN($visible[])))) | .monitor as $fs
    | first($mons[] | select(.id != $fs)) | .name')"

if [ -n "$target_mon" ]; then
    # Placement rules apply before the window maps; moving it afterwards flashes over the game.
    trap 'rm -f "$full"' EXIT
    hyprctl dispatch "hl.dsp.exec_cmd(\"satty --annotation-size-factor $scale -f '$tmp'; rm -f '$tmp'\", { monitor = \"$target_mon\", center = true })" >/dev/null
else
    satty --annotation-size-factor "$scale" -f "$tmp"
fi
