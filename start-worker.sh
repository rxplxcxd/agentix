#!/usr/bin/env sh
# Agentix – Worker im Dauerbetrieb (macOS/Linux). Liest agentix-local.env (in Agentix: Einstellungen → Worker-Umgebungen).
set -e
cd "$(dirname "$0")"
command -v node >/dev/null 2>&1 || { echo "Node.js 22 oder neuer fehlt: https://nodejs.org/"; exit 1; }
ENV_FILE="agentix-local.env"; [ -f "$ENV_FILE" ] || ENV_FILE="$HOME/Downloads/agentix-local.env"
[ -f "$ENV_FILE" ] || { echo "agentix-local.env nicht gefunden."; exit 1; }
set -a; . "$ENV_FILE"; set +a
export AGENTIX_DAEMON="${AGENTIX_DAEMON:-1}" AGENTIX_WORKSPACE="${AGENTIX_WORKSPACE:-$HOME/AgentixWorkspace}"
mkdir -p "$AGENTIX_WORKSPACE"
echo "Agentix Worker läuft (Arbeitsordner: $AGENTIX_WORKSPACE). Strg+C beendet."
exec node public/runner/agentix-runner.mjs
