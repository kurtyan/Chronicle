#!/usr/bin/env bash
# Linux / Node 24 fallback when the Playwright browser CDN is unavailable.
set -euo pipefail
cd "$(dirname "$0")/.."

image='apify/actor-node-playwright-webkit:24-1.60.0-slim@sha256:434fd63740a2e6f99ea9d1da1ac11a67c30dc1c608da69be0260489acc1ca770'
if [[ " $* " != *" --skip-build "* ]]; then
  ./scripts/with-node.sh npm --prefix web run build
  ./scripts/with-node.sh npm --prefix server run build
fi

# Only copy test inputs. No workspace mount, host network, or production data.
tar -cf - package.json node_modules playwright.work-outline.config.ts scripts/test-work-outline.mjs \
    server/package.json server/node_modules server/dist server/public tests shared |
  env -u DOCKER_HOST -u DOCKER_CONTEXT -u DOCKER_TLS -u DOCKER_TLS_VERIFY -u DOCKER_CERT_PATH \
    docker --host=unix:///var/run/docker.sock run --rm -i --network none --cap-drop ALL \
    --security-opt no-new-privileges --shm-size=1g --tmpfs /tmp:exec,mode=1777 \
    -e CHRONICLE_WEBKIT_ONLY=1 --entrypoint /bin/sh "$image" -ec '
      mkdir /tmp/chronicle && cd /tmp/chronicle
      tar -xf -
      node -e "console.log(require(\"playwright\").webkit.executablePath())"
      exec node scripts/test-work-outline.mjs --skip-build "$@"
    ' sh "$@"
