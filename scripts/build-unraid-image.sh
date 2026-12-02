#!/usr/bin/env bash
# Build the one Unraid image yourself: your Hermes fork, then Studio on top of it.
# Run it on Unraid (or any Docker host). docs/unraid.md.
#
#   scripts/build-unraid-image.sh                 # both from GitHub main
#   AGENT_REF=my-branch scripts/build-unraid-image.sh
#   STUDIO_SRC=. scripts/build-unraid-image.sh    # Studio from this checkout
set -euo pipefail

AGENT_REPO="${AGENT_REPO:-https://github.com/Wizard815/hermes-agent.git}"
AGENT_REF="${AGENT_REF:-main}"
STUDIO_SRC="${STUDIO_SRC:-https://github.com/Wizard815/hermes-studio.git#${STUDIO_REF:-main}}"
BASE_TAG="${BASE_TAG:-hermes-agent:fork}"
TAG="${TAG:-hermes-studio:unraid}"

echo "== Hermes fork: ${AGENT_REPO}#${AGENT_REF} -> ${BASE_TAG}"
docker build -t "$BASE_TAG" "${AGENT_REPO}#${AGENT_REF}"

echo "== Studio: ${STUDIO_SRC} -> ${TAG}"
docker build --build-arg BASE_IMAGE="$BASE_TAG" -t "$TAG" "$STUDIO_SRC"

echo "Done. Set image: ${TAG} in docker-compose.unraid.yml (or the Unraid template) and recreate the container."
