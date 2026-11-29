#!/bin/sh
set -eu
: "${ADRIAN_HOSTED_BUILD_STATE_DIR:?Configure a dedicated worker state directory}"
umask 077
[ "$(id -u)" -ne 0 ] || { echo "Do not run the worker as root" >&2; exit 1; }
mkdir -p "$ADRIAN_HOSTED_BUILD_STATE_DIR"
export ADRIAN_HOSTED_BUILD_LOCKED=1
exec flock -n "$ADRIAN_HOSTED_BUILD_STATE_DIR/worker.lock" node "$(dirname "$0")/worker.mjs"
