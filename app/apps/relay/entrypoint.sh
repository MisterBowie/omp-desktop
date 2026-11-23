#!/bin/sh
set -eu

case "${1:-start}" in
  start|start_iex|daemon|daemon_iex)
    mkdir -p "$OMP_RELAY_STORE_DIR"
    exec flock --no-fork --nonblock "$OMP_RELAY_STORE_DIR/.writer" /app/bin/paseo_relay "$@"
    ;;
  *) exec /app/bin/paseo_relay "$@" ;;
esac
