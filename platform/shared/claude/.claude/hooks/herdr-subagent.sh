#!/bin/bash

handback='"name":"SubagentHandback","input"'

follow() {
  local line buf=
  exec 3<"$1"
  while :; do
    if IFS= read -r line <&3; then
      line=$buf$line
      buf=
      printf '%s\n' "$line"
      [[ $line == *"$handback"* ]] && return
    else
      buf+=$line
      sleep 0.3
    fi
  done
}

view() {
  local f=$1 tries=0
  until [ -e "$f" ]; do
    (( tries++ < 300 )) || return
    sleep 0.2
  done
  [ -e "${f%.jsonl}.meta.json" ] && jq -r '"\(.agentType) · \(.model)\n\(.description)\n"' "${f%.jsonl}.meta.json"
  follow "$f" | jq --unbuffered -r '
    select(.type == "assistant") | .message.content[]? |
    if .type == "tool_use" and .name == "SubagentHandback" then
      "\n" + (.input.message // (.input | tostring))
    elif .type == "tool_use" then
      "\u001b[36m▸ \(.name)\u001b[0m " + ((.input.command // .input.file_path // .input.pattern // .input.url // .input.query // .input.prompt // (.input | tostring)) | tostring | gsub("\n"; " ") | .[0:160])
    elif .type == "text" and (.text | length) > 0 then
      "\n" + .text + "\n"
    else empty end'
}

if [ "${1:-}" = view ]; then
  view "$2"
  exit 0
fi

input=$(cat)
[ -n "${HC_TERMINAL_ID:-}" ] || exit 0
command -v hc >/dev/null 2>&1 || exit 0

id=$(jq -r '.agent_id // empty' <<<"$input" 2>/dev/null)
[ -n "$id" ] || exit 0
type=$(jq -r '.agent_type // "agent"' <<<"$input" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9-\n' '-')
type=${type:0:25}
name="${type%-}-${id:0:6}"
transcript="$(dirname "$(jq -r '.transcript_path' <<<"$input")")/$(jq -r '.session_id' <<<"$input")/subagents/agent-$id.jsonl"
handed_back() { grep -qF "$handback" "$transcript" 2>/dev/null; }
paused() { jq -e --arg id "$id" 'any(.background_tasks[]?; .id == $id and .status == "running")' <<<"$input" >/dev/null 2>&1; }

case $(jq -r '.hook_event_name' <<<"$input") in
  SubagentStart)
    handed_back && exit 0
    [ "$(hc get "$name" 2>/dev/null | jq -r '.state // empty' 2>/dev/null)" = live ] && exit 0
    hc rm "$name" >/dev/null 2>&1
    cwd=$(jq -r '.cwd // empty' <<<"$input")
    hc run --bg --no-notify --name "$name" --label "claude.subagent=${type%-}" --cwd "${cwd:-$PWD}" "$0" view "$transcript" >/dev/null 2>&1
    ;;
  SubagentStop)
    handed_back || ! paused || exit 0
    hc kill "$name" >/dev/null 2>&1
    hc rm "$name" >/dev/null 2>&1
    ;;
esac

exit 0
