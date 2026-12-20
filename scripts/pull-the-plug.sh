#!/usr/bin/env bash
# Pull-the-plug test for a running NightTrace night.
# It waits, then kills the night's whole process group at once with SIGKILL while Tirion is
# fixing a job: no clean shutdown and nothing saved, like a power cut.
# Whatever started the night (a watchdog loop, or a person) starts it again, and NightTrace
# resumes from its last Omega checkpoint. Every step goes to a log file, to check in the morning.
#
# Usage: scripts/pull-the-plug.sh [minutes to wait first] [log file]
#   defaults: 90 minutes, runs/pull-the-plug.log
set -u
wait_min="${1:-90}"
log="${2:-runs/pull-the-plug.log}"
night_log="${NIGHTTRACE_RUNS_DIR:-runs}/night-shift.log"

say() { echo "$(date -Iseconds) $*" | tee -a "$log"; }
night_pid() { pgrep -f "node .*dist/cli.js" | head -1; }

say "pull-the-plug test: waiting $wait_min minutes"
sleep $((wait_min * 60))

pid=$(night_pid)
if [ -z "$pid" ]; then
  say "no night process is running, so there is nothing to kill"
  exit 1
fi
pgid=$(ps -o pgid= -p "$pid" | tr -d ' ')

# Wait up to 60 minutes for Tirion to work on a fix, so the kill lands in the middle of real work.
for _ in $(seq 1 120); do
  if ps -eo pgid=,args= | awk -v g="$pgid" '$1 == g && /tirion/ && !/review\/pr-/' | grep -q .; then
    break
  fi
  sleep 30
done

say "night process $pid, process group $pgid. Running now:"
ps -eo pid=,pgid=,args= | awk -v g="$pgid" '$2 == g' | cut -c1-160 | tee -a "$log"
say "last lines of the night log before the kill:"
tail -3 "$night_log" | tee -a "$log"

kill -9 -- "-$pgid"
say "PLUG PULLED: sent SIGKILL to process group $pgid"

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