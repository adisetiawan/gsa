#!/usr/bin/env bash
# T36: bring up the test stack, run Playwright, tear it down. The stack is
# rebuilt and the database reseeded on every run, so tests are deterministic.
set -euo pipefail
cd "$(dirname "$0")/.."

COMPOSE=(docker compose -f deploy/compose.test.yml)

"${COMPOSE[@]}" up -d --build --wait
trap '"${COMPOSE[@]}" down -v' EXIT

bunx playwright test "$@"
