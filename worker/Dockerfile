# Agentix Worker im Dauerbetrieb – für eigenen Server, VPS (z. B. Oracle Cloud Always Free), Hugging Face Spaces
# oder Docker auf dem eigenen PC. Holt Aufträge selbst ab (keine GitHub-Actions-Minuten nötig).
#   docker build -t agentix-worker -f worker/Dockerfile .
#   docker run -d --restart unless-stopped --env-file agentix-local.env agentix-worker
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git python3 python3-venv ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/* && useradd -m agentix
WORKDIR /app
COPY public/runner/agentix-runner.mjs /app/agentix-runner.mjs
ENV AGENTIX_DAEMON=1 \
    AGENTIX_WORKER_KIND=self-hosted \
    AGENTIX_WORKSPACE=/home/agentix/workspace \
    AGENTIX_CACHE_DIR=/home/agentix/cache \
    NODE_ENV=production
USER agentix
RUN mkdir -p /home/agentix/workspace /home/agentix/cache
CMD ["node", "/app/agentix-runner.mjs"]
