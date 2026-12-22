#!/usr/bin/env bash
# measure-concurrency.sh — operator measurement tool for risk R-36 (MO-10).
# Aggregates run build/test durations grouped by concurrent run count (1, 2, 3) from either:
#   - a local runs JSON file (--runs-json <path>, e.g. saved output of GET /api/runs),
#   - Control Center read-only API (--api-url https://<host>[:port][/<prefix>], GET /runs), or
#   - a local structured log file (--log-file <path>, lines with concurrency=<1|2|3> duration_ms=<N> [status=<S>]).
#
# Read-only: writes nothing to Control Center or runner directories; prints a summary table to stdout.
#
# Usage:
#   measure-concurrency.sh --runs-json <file> [--org <slug>] [--worker <slug>]
#   measure-concurrency.sh --api-url https://<host>[:port][/<prefix>] [--cookie-file <file>] [--limit 100] [--worker <slug>]
#   measure-concurrency.sh --log-file <file>

set -euo pipefail

usage() { sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; }
die_arg() { echo "ERROR: $1" >&2; exit 2; }
die_err() { echo "ERROR: $1" >&2; exit 1; }

RUNS_JSON=""
API_URL=""
LOG_FILE=""
COOKIE_FILE=""
WORKER_FILTER=""
ORG_FILTER=""
LIMIT="100"

while [ $# -gt 0 ]; do
  case "$1" in
    --runs-json) [ $# -ge 2 ] || die_arg "--runs-json needs a path"; RUNS_JSON="$2"; shift 2 ;;
    --api-url) [ $# -ge 2 ] || die_arg "--api-url needs a URL"; API_URL="$2"; shift 2 ;;
    --log-file) [ $# -ge 2 ] || die_arg "--log-file needs a path"; LOG_FILE="$2"; shift 2 ;;
    --cookie-file) [ $# -ge 2 ] || die_arg "--cookie-file needs a path"; COOKIE_FILE="$2"; shift 2 ;;
    --worker) [ $# -ge 2 ] || die_arg "--worker needs a slug"; WORKER_FILTER="$2"; shift 2 ;;
    --org) [ $# -ge 2 ] || die_arg "--org needs a slug"; ORG_FILTER="$2"; shift 2 ;;
    --limit) [ $# -ge 2 ] || die_arg "--limit needs an integer"; LIMIT="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die_arg "unknown argument: $1" ;;
  esac
done

mode_count=0
[ -n "$RUNS_JSON" ] && mode_count=$((mode_count + 1))
[ -n "$API_URL" ] && mode_count=$((mode_count + 1))
[ -n "$LOG_FILE" ] && mode_count=$((mode_count + 1))
[ "$mode_count" -eq 1 ] || die_arg "specify exactly one of --runs-json, --api-url, or --log-file"

if ! [[ "$LIMIT" =~ ^[1-9][0-9]*$ ]] || [ "$LIMIT" -gt 100 ]; then
  die_arg "--limit must be 1..100"
fi
if [ -n "$WORKER_FILTER" ] && ! [[ "$WORKER_FILTER" =~ ^[a-z0-9][a-z0-9-]{1,62}$ ]]; then
  die_arg "--worker must be a valid slug"
fi
if [ -n "$ORG_FILTER" ] && ! [[ "$ORG_FILTER" =~ ^[a-z0-9][a-z0-9-]{1,62}$ ]]; then
  die_arg "--org must be a valid slug"
fi

if [ -n "$API_URL" ]; then
  if [[ "$API_URL" == *..* ]] || ! [[ "$API_URL" =~ ^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._-]+)*/?$ || "$API_URL" =~ ^http://(127\.0\.0\.1|localhost)(:[0-9]{1,5})?(/[A-Za-z0-9._-]+)*/?$ ]]; then
    die_arg "--api-url must be https://<host>[:port][/<prefix>] (http only for loopback), without '..', credentials, query or fragment"
  fi
  API_URL="${API_URL%/}"
fi

resolve_node() {
  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi
  local runner_node="${RUNNER_HOME:-/opt/aidevteam-runner}/current/node"
  if [ -x "$runner_node" ]; then
    printf '%s\n' "$runner_node"
    return 0
  fi
  return 1
}

if [ -n "$LOG_FILE" ]; then
  [ -f "$LOG_FILE" ] && [ -r "$LOG_FILE" ] || die_arg "log file not readable: $LOG_FILE"
  awk '
    BEGIN {
      for (c = 1; c <= 3; c++) { cnt[c] = 0; ok[c] = 0; fail[c] = 0; sum[c] = 0; min[c] = -1; max[c] = 0; }
    }
    {
      conc = ""; dur_ms = ""; st = "";
      for (i = 1; i <= NF; i++) {
        if ($i ~ /^concurrency=[0-9]+$/) { split($i, a, "="); conc = a[2] + 0; }
        else if ($i ~ /^duration_ms=[0-9]+$/) { split($i, a, "="); dur_ms = a[2] + 0; }
        else if ($i ~ /^duration_s=[0-9]+(\.[0-9]+)?$/) { split($i, a, "="); dur_ms = (a[2] + 0) * 1000; }
        else if ($i ~ /^status=[A-Za-z_]+$/) { split($i, a, "="); st = a[2]; }
      }
      if (conc >= 1 && dur_ms != "") {
        b = (conc > 3) ? 3 : conc;
        s = dur_ms / 1000.0;
        cnt[b]++; sum[b] += s;
        if (min[b] < 0 || s < min[b]) min[b] = s;
        if (s > max[b]) max[b] = s;
        if (st == "SUCCEEDED" || st == "SUCCESS" || st == "passed") ok[b]++;
        else if (st != "") fail[b]++;
      }
    }
    END {
      print "| Concurrency | Runs | Succeeded | Failed | Min (s) | Avg (s) | Max (s) |";
      print "|---|---:|---:|---:|---:|---:|---:|";
      for (c = 1; c <= 3; c++) {
        if (cnt[c] == 0) {
          printf "| %d | 0 | 0 | 0 | - | - | - |\n", c;
        } else {
          printf "| %d | %d | %d | %d | %.2f | %.2f | %.2f |\n", c, cnt[c], ok[c], fail[c], min[c], sum[c] / cnt[c], max[c];
        }
      }
    }
  ' "$LOG_FILE"
  exit 0
fi

NODE_BIN="$(resolve_node)" || die_err "node binary not found (install node or deploy runner release)"

TMP_JSON=""
cleanup() {
  if [ -n "$TMP_JSON" ]; then
    rm -f "$TMP_JSON"
  fi
}
trap cleanup EXIT

if [ -n "$API_URL" ]; then
  command -v curl >/dev/null 2>&1 || die_err "curl not found"
  TMP_JSON="$(mktemp "${TMPDIR:-/tmp}/measure-runs.XXXXXX.json")"
  query="status=SUCCEEDED,FAILED&limit=${LIMIT}"
  [ -n "$WORKER_FILTER" ] && query="${query}&worker=${WORKER_FILTER}"
  curl_args=(-fsS --max-time 15 --proto '=https,http' --max-redirs 0)
  if [ -n "$COOKIE_FILE" ]; then
    [ -f "$COOKIE_FILE" ] && [ -r "$COOKIE_FILE" ] || die_arg "cookie file not readable: $COOKIE_FILE"
    curl_args+=(-b "$COOKIE_FILE")
  fi
  curl "${curl_args[@]}" -o "$TMP_JSON" "${API_URL}/runs?${query}" \
    || die_err "failed to query read-only runs API at ${API_URL}/runs"
  RUNS_JSON="$TMP_JSON"
else
  [ -f "$RUNS_JSON" ] && [ -r "$RUNS_JSON" ] || die_arg "runs JSON file not readable: $RUNS_JSON"
fi

"$NODE_BIN" - "$RUNS_JSON" "$WORKER_FILTER" <<'NODE_EOF'
const fs = require("node:fs");
const [filePath, workerFilter] = process.argv.slice(2);
const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
const items = Array.isArray(raw) ? raw : Array.isArray(raw.items) ? raw.items : [];

const parsed = [];
for (const r of items) {
  if (!r || typeof r !== "object") continue;
  if (workerFilter && r.workerSlug !== workerFilter) continue;
  if (!r.startedAt || !r.finishedAt) continue;
  const start = Date.parse(r.startedAt);
  const end = Date.parse(r.finishedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
  parsed.push({
    start,
    end,
    durationS: (end - start) / 1000,
    status: String(r.status || ""),
  });
}

// Sweep-line to determine peak simultaneous run overlap for each run interval.
const events = [];
for (let i = 0; i < parsed.length; i++) {
  events.push({ t: parsed[i].start, delta: 1 });
  events.push({ t: parsed[i].end, delta: -1 });
}
events.sort((a, b) => a.t - b.t || a.delta - b.delta);

const buckets = { 1: [], 2: [], 3: [] };
for (const run of parsed) {
  let active = 0;
  let peak = 1;
  for (const ev of events) {
    if (ev.t >= run.end) break;
    active += ev.delta;
    if (ev.t >= run.start && active > peak) peak = active;
  }
  const b = Math.min(Math.max(peak, 1), 3);
  buckets[b].push(run);
}

const pct = (sorted, p) => {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
};

console.log("| Concurrency | Runs | Succeeded | Failed | Min (s) | Avg (s) | P95 (s) | Max (s) |");
console.log("|---|---:|---:|---:|---:|---:|---:|---:|");
for (const c of [1, 2, 3]) {
  const list = buckets[c];
  if (list.length === 0) {
    console.log(`| ${c} | 0 | 0 | 0 | - | - | - | - |`);
    continue;
  }
  const durs = list.map((x) => x.durationS).sort((a, b) => a - b);
  const ok = list.filter((x) => x.status === "SUCCEEDED").length;
  const fail = list.filter((x) => x.status === "FAILED").length;
  const avg = durs.reduce((a, b) => a + b, 0) / durs.length;
  console.log(
    `| ${c} | ${list.length} | ${ok} | ${fail} | ${durs[0].toFixed(2)} | ${avg.toFixed(2)} | ${pct(durs, 95).toFixed(2)} | ${durs[durs.length - 1].toFixed(2)} |`,
  );
}
NODE_EOF
