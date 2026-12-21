#!/usr/bin/env bash
# Pull-the-plug test for a running NightTrace night.
# It waits, then waits until Tirion has been fixing a job for a full minute, then kills the night process
# and every program under it (Tirion and the command Tirion runs, which have their own process groups)
# at once with SIGKILL: no clean shutdown and nothing saved, like a power cut.
# Whatever started the night (scripts/run-night.sh, or a person) starts it again, and NightTrace
# goes on from its last Omega checkpoint. Every step goes to a log file, to check in the morning.
#
# Usage: scripts/pull-the-plug.sh [minutes to wait first] [log file]
#   defaults: 90 minutes, runs/pull-the-plug.log
set -u
wait_min="${1:-90}"
log="${2:-runs/pull-the-plug.log}"
night_log="${NIGHTTRACE_RUNS_DIR:-runs}/night-shift.log"

say() { echo "$(date -Iseconds) $*" | tee -a "$log"; }
night_pid() { pgrep -f "node .*dist/cli.js" | head -1; }
# The Tirion that fixes a job: a child of the night process. The Reviewer's Tirion works in review/pr-<n>.
fixer_of() { ps -eo pid=,ppid=,args= | awk -v p="$1" '$2 == p && /tirion/ && !/review\/pr-/ {print $1}' | head -1; }
# Every program under a process, at any depth.
under() { local c; for c in $(ps -eo pid=,ppid= | awk -v p="$1" '$2 == p {print $1}'); do echo "$c"; under "$c"; done; }

say "pull-the-plug test: waiting $wait_min minutes"
sleep $((wait_min * 60))

if [ -z "$(night_pid)" ]; then
  say "no night process is running, so there is nothing to kill"
  exit 1
fi

# Wait up to 60 minutes for Tirion to fix one job for a full minute, so the kill lands in the middle of real work.
fixer=""
for _ in $(seq 1 360); do
  pid=$(night_pid)
  fixer=""
  [ -n "$pid" ] && fixer=$(fixer_of "$pid")
  if [ -n "$fixer" ]; then
    sleep 60
    [ "$(fixer_of "$pid")" = "$fixer" ] && break
    fixer=""
  fi
  sleep 10
done
pid=$(night_pid)
if [ -z "$pid" ]; then
  say "the night process ended while this test waited, so there is nothing to kill"
  exit 1
fi
[ -z "$fixer" ] && say "Tirion did not fix a job for a full minute within 60 minutes, so the kill lands while the night waits"

pids="$pid $(under "$pid" | tr '\n' ' ')"
list=$(echo $pids | tr ' ' ',')
say "night process $pid${fixer:+, Tirion fixing a job as process $fixer}. Running now:"
ps -o pid=,pgid=,args= -p "$list" | cut -c1-160 | tee -a "$log"
say "last lines of the night log before the kill:"
tail -3 "$night_log" | tee -a "$log"

kill -9 $pids 2>/dev/null
say "PLUG PULLED: sent SIGKILL to the night process and the $(( $(echo $pids | wc -w) - 1 )) programs under it, at once"
sleep 2
say "programs still running after the kill: $(ps -o pid= -p "$list" | wc -l)"

# Watch for the night to start again (up to 10 minutes).
for _ in $(seq 1 40); do
  sleep 15
  new=$(night_pid)
  if [ -n "$new" ] && [ "$new" != "$pid" ]; then
    say "the night started again as process $new"
    sleep 60
    say "night log after the restart:"
    tail -5 "$night_log" | tee -a "$log"
    exit 0
  fi
done
say "the night did not start again within 10 minutes"
exit 1