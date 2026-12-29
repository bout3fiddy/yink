FROM node:22-bookworm-slim

RUN node -e 'new (require("node:sqlite").DatabaseSync)(":memory:").close()'

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates curl git jq less openssh-client procps ripgrep rsync unzip \
  && rm -rf /var/lib/apt/lists/*

COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /usr/local/bin/

RUN npm install -g @anthropic-ai/claude-code @openai/codex && npm cache clean --force
ENV DISABLE_AUTOUPDATER=1

LABEL org.tldraw-sync.board=1
WORKDIR /opt/tldraw-sync
COPY lib ./lib
COPY dist ./dist
COPY tools ./tools
COPY package.json ./
RUN printf '#!/bin/sh\nexec node /opt/tldraw-sync/lib/yink.mjs "$@"\n' \
    >/usr/local/bin/yink \
  && chmod 755 /usr/local/bin/yink \
  && ln -s yink /usr/local/bin/tldraw-sync

ENTRYPOINT ["yink"]
CMD ["serve"]
