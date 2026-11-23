# Spike #1229: the meet-talk POC on Linux, headed browser under Xvfb (Meet refuses headless).
FROM node:24-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl gnupg patch xvfb tini procps \
     fonts-liberation fonts-noto-color-emoji chromium \
  && curl -fsSL https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg \
  && echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] http://dl.google.com/linux/chrome/deb/ stable main" \
     > /etc/apt/sources.list.d/google-chrome.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends google-chrome-stable \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY vendor.patch package.json package-lock.json .npmrc ./
COPY scripts ./scripts
RUN scripts/fetch-vendor.sh && npm ci --ignore-scripts --omit=dev && npm cache clean --force
COPY src ./src
COPY prices.json ./
# Chrome refuses its sandbox as root; the library keeps the sandbox on, so the browser runs as an ordinary user.
RUN chown -R node:node /app
USER node

ENV DISPLAY=:99 \
    AGORA_SPIKE_SERVER=1
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["/app/scripts/entrypoint.sh"]
