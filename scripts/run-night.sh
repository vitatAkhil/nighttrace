#!/usr/bin/env bash
# Run one NightTrace night unattended, the way our own nights ran.
# - The night stops at NIGHT_STOP (default 07:00), but never earlier than NIGHT_MIN_MINUTES
#   (default 370, which is 6 h 10 min) after this script starts.
# - New jobs start only until one hour before the stop time (NIGHT_LAST_JOB).
# - If the night process stops early (a crash, or a kill like the pull-the-plug test), this script
#   starts it again after 30 seconds, and NightTrace goes on from its saved state. At most 6 starts.
# - A second night cannot start while one is running (NightTrace's lock file, exit code 2).
# - Each start and stop goes to runs/<night>-watch.log with its time.
# - Ctrl+C, a closed terminal or a kill of this script stops the night too: NightTrace stops Tirion and the
#   command Tirion runs, then exits. Start the same command again to go on from the saved state.
#
# Usage: scripts/run-night.sh <path to the target repository>
# Set TARGET_REPO and SONAR_PROJECT_KEY in the environment or in .env (see .env.example).
# The script itself reads NIGHT_NAME, NIGHT_STOP, NIGHT_TZ, NIGHTTRACE_RUNS_DIR and NIGHT_MIN_MINUTES
# from the environment only. PLUG_TEST_MINUTES=90 also runs scripts/pull-the-plug.sh after 90 minutes.
set -u
target="${1:?usage: scripts/run-night.sh <path to the target repository>}"
target="$(cd "$target" && pwd)" || exit 1
cd "$(dirname "$0")/.." || exit 1

tz="${NIGHT_TZ:-Asia/Kolkata}"
runs="${NIGHTTRACE_RUNS_DIR:-runs}"
export NIGHT_NAME="${NIGHT_NAME:-$(TZ="$tz" date +%F)}"
log="$runs/$NIGHT_NAME-watch.log"
mkdir -p "$runs"
say() { echo "$(TZ="$tz" date -Iseconds) $*" | tee -a "$log"; }

now=$(date +%s)
stop_at=$(TZ="$tz" date -d "${NIGHT_STOP:-07:00}" +%s) || exit 1
[ "$stop_at" -le "$now" ] && stop_at=$(TZ="$tz" date -d "tomorrow ${NIGHT_STOP:-07:00}" +%s)
min_end=$((now + ${NIGHT_MIN_MINUTES:-370} * 60))
[ "$stop_at" -lt "$min_end" ] && stop_at=$min_end
export NIGHT_STOP="$(TZ="$tz" date -d "@$stop_at" +%H:%M)"
export NIGHT_LAST_JOB="${NIGHT_LAST_JOB:-$(TZ="$tz" date -d "@$((stop_at - 3600))" +%H:%M)}"

say "night $NIGHT_NAME: target $target, stop $NIGHT_STOP, last new job $NIGHT_LAST_JOB"
npm run -s build || { say "build failed"; exit 1; }

# Run the night in its own process group, so a pull-the-plug kill does not stop this runner.
run=()
command -v setsid >/dev/null && run=(setsid --wait)

if [ -n "${PLUG_TEST_MINUTES:-}" ]; then
  "${run[@]}" bash scripts/pull-the-plug.sh "$PLUG_TEST_MINUTES" "$runs/$NIGHT_NAME-plug.log" >/dev/null 2>&1 < /dev/null &
  say "pull-the-plug test armed: SIGKILL after $PLUG_TEST_MINUTES minutes, while Tirion is fixing a job"
fi

# The night runs in its own session and would go on without this script, so pass a stop on to it.
stop_night() {
  pid=$(cat "$runs/night.lock" 2>/dev/null)
  if [ -n "$pid" ] && grep -q "cli.js" "/proc/$pid/cmdline" 2>/dev/null && kill -TERM "$pid"; then
    for _ in $(seq 1 20); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
  fi
  say "stopped by $1; start the same command again to go on from the saved state"
  exit 130
}
trap 'stop_night Ctrl+C' INT
trap 'stop_night "a closed terminal"' HUP
trap 'stop_night SIGTERM' TERM

tries=0
while [ "$(date +%s)" -lt "$stop_at" ]; do
  tries=$((tries + 1))
  say "starting the night process (start $tries)"
  # In the background with wait, so a stop signal reaches this script at once.
  "${run[@]}" node --env-file-if-exists=.env dist/cli.js --target "$target" >> "$runs/$NIGHT_NAME.out" 2>&1 &
  wait $!
  code=$?
  say "the night process ended with code $code"
  if [ "$code" = 2 ]; then say "another night is running, so this runner stops"; break; fi
  if [ "$code" = 4 ]; then say "the guard drill failed, so this runner stops and the night does not start"; break; fi
  # Exit code 0 and the night's own last line. All nights share the log, so an older "Night finished" alone proves nothing.
  if [ "$code" = 0 ] && tail -3 "$runs/night-shift.log" 2>/dev/null | grep -q "Night finished"; then say "the night finished normally"; break; fi
  if [ "$tries" -ge 6 ]; then say "stopping after 6 starts"; break; fi
  sleep 30
done
say "runner done"