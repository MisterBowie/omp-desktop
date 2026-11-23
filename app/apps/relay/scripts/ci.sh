#!/usr/bin/env bash
# Modified by OMP Desktop, 2026-11-22. Apache-2.0.
set -euo pipefail
cd "$(dirname "$0")/.."
# The socket is accessed only by this host script. Build and test containers
# have no Docker socket, host source mount, published registry or fixed host port.
d() { DOCKER_CONTEXT=desktop-linux docker "$@"; }
run() {
  local rc=0
  printf '+'; printf ' %q' "$@"; printf '\n'
  "$@" || rc=$?
  printf 'exit %s\n' "$rc"
  return "$rc"
}
scratch=$(mktemp -d)
readonly scratch
export BUILDX_CONFIG="$scratch/buildx"
id="omp-mr2-$(basename "$scratch" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9')"
builder="$id-build"
tool_image="omp-relay-toolchain:$id"
image="omp-relay:$id"
net="$id-net"
containers=()
images=()
created_network=false
cleanup() {
  for name in ${containers[@]+"${containers[@]}"}; do d rm -fv "$name" >/dev/null 2>&1 || true; done
  if [[ "$created_network" == true ]]; then d network rm "$net" >/dev/null 2>&1 || true; fi
  for tag in ${images[@]+"${images[@]}"}; do d image rm "$tag" >/dev/null 2>&1 || true; done
  rm -rf -- "$scratch"
}
trap cleanup EXIT

ops() {
  local name=$1 port=$2 url metrics
  url="http://$(d port "$name" "$port/tcp")"
  for _ in $(seq 1 100); do
    if curl -fsS --noproxy '*' "$url/ready" >/dev/null 2>&1; then break; fi
    sleep 0.2
  done
  [[ "$(curl -fsS --noproxy '*' "$url/health")" == '{"status":"ok"}' ]] || return 1
  [[ "$(curl -fsS --noproxy '*' "$url/ready")" == '{"status":"ready"}' ]] || return 1
  metrics=$(curl -fsS --noproxy '*' "$url/metrics") || return 1
  grep -q '^paseo_relay_ready 1$' <<<"$metrics"
}

run d version
base=$(awk '/^FROM hexpm/ {print $2; exit}' Dockerfile)
if ! d image inspect "$base" >/dev/null 2>&1; then
  run d pull "$base"
fi
run d image inspect --format '{{.Id}} {{json .RepoDigests}}' "$base"
run d build --target toolchain -t "$tool_image" .
images+=("$tool_image")
run d network create "$net"
created_network=true
run d run -d --name "$builder" --network "$net" --ulimit nofile=100000:100000 \
  -e 'ERL_FLAGS=+S 4:4' -e ERL_CRASH_DUMP=/dev/null -p 127.0.0.1::4400 "$tool_image" sleep infinity
containers+=("$builder")
for item in .formatter.exs mix.exs mix.lock config lib test; do run d cp "$item" "$builder:/work/"; done
mix_in() { d exec -w /work "$builder" "$@"; }
run mix_in elixir --version
run mix_in mix deps.get
run mix_in mix hex.audit
run mix_in mix format --check-formatted
run mix_in env MIX_ENV=test mix compile --warnings-as-errors
run mix_in mix deps.unlock --check-unused
run mix_in mix test
run mix_in env MIX_ENV=prod mix compile --warnings-as-errors
run mix_in env MIX_ENV=prod mix release --overwrite
run d exec -d -e PASEO_RELAY_HOST=0.0.0.0 -e PASEO_RELAY_PORT=4400 \
  -e OMP_RELAY_STORE_DIR=/tmp/relay-ci-store "$builder" /work/_build/prod/rel/paseo_relay/bin/paseo_relay start
run ops "$builder" 4400
run d buildx build --load --metadata-file "$scratch/release.json" -t "$image" .
images+=("$image")
# Classic Docker may return the config digest when loading a local image.
run awk -F'"' '/"containerimage.digest"/ {print "Buildx local export digest " $4; found=1} END {exit !found}' "$scratch/release.json"
run d image inspect --format '{{.Id}} {{json .RepoDigests}}' "$image"
run d image inspect --format '{{.Id}} {{json .RepoDigests}}' debian:bookworm-slim

start_candidate() {
  local profile=$1 bytes=$2 window=$3
  candidate="$id-$profile"
  run d run -d --name "$candidate" --network "$net" --ulimit nofile=100000:100000 \
    -p 127.0.0.1::4000 -e 'ERL_FLAGS=+S 2:2' -e OMP_RELAY_SLOTS=2 -e OMP_RELAY_PENDING=1 \
    -e OMP_RELAY_ATTACH_MS=1000 -e OMP_RELAY_WINDOW_BYTES="$bytes" -e OMP_RELAY_WINDOW_SECONDS="$window" \
    -e PASEO_RELAY_OWNERSHIP_TARGET="$profile" "$image"
  containers+=("$candidate")
  run ops "$candidate" 4000
}

scenario() {
  run d exec -w /work -e OMP_RELAY_CANDIDATE_HOST="$candidate" -e OMP_RELAY_CANDIDATE_PORT=4000 \
    -e OMP_RELAY_MARKER_FILE=/tmp/mr2-test-markers "$builder" mix test --no-start \
    --only "scenario:$1" test/mobile/relay_e2e_test.exs
}

check_logs() {
  # Do not echo log lines or marker patterns, even on failure.
  d logs "$candidate" 2>&1 | d exec -i "$builder" sh -ec '
    test -s /tmp/mr2-test-markers
    cat > /tmp/mr2-candidate-log
    grep -q "relay HTTP 101" /tmp/mr2-candidate-log
    grep -q "relay runtime event" /tmp/mr2-candidate-log
    if grep -F -q -f /tmp/mr2-test-markers /tmp/mr2-candidate-log; then exit 1; fi
    rm /tmp/mr2-candidate-log /tmp/mr2-test-markers'
}

for profile in official self-hosted; do
  if [[ "$profile" == official ]]; then bytes=65536; else bytes=32768; fi
  start_candidate "$profile" "$bytes" 86400
  run d exec "$candidate" test '!' -e /app/lib/paseo_relay-0.1.0/ebin/Elixir.PaseoRelay.UpstreamSocket.beam
  run d exec "$candidate" test -s /usr/share/doc/omp-relay/LICENSE
  scenario route
  scenario blindness
  run d exec "$candidate" /app/bin/paseo_relay rpc ':logger.error("fixture-racp-content-only")'
  run check_logs
  run d restart "$candidate"
  run ops "$candidate" 4000
done
start_candidate quota 12 10
scenario quota

restart_probe() {
  run d exec -w /work -e MIX_ENV=test -e OMP_RELAY_CANDIDATE_HOST="$candidate" "$builder" \
    sh -ec 'umask 077; exec mix run --no-start test/mobile/restart_probe.exs "$1"' _ "$1"
}
start_candidate persistence 12 2000000000
restart_probe before
run d restart "$candidate"
run ops "$candidate" 4000
restart_probe after
