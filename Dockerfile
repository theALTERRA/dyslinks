# specify node.js image (tracks latest Node 26 LTS patches)
FROM node:26-alpine

# enforce minimum patched Node.js version (CVE-2026-143945 fixed in 26.15.1)
# and apply latest Alpine OS security patches
ARG MIN_NODE_VERSION=26.15.1
RUN node -e 'const min = (process.env.MIN_NODE_VERSION || "").trim(); if (!/^\d+\.\d+\.\d+$/.test(min)) { console.error("Invalid MIN_NODE_VERSION: " + min); process.exit(1); } const cur = process.versions.node.split("-")[0].split(".").map(Number); const req = min.split(".").map(Number); const ok = cur[0] > req[0] || (cur[0] === req[0] && (cur[1] > req[1] || (cur[1] === req[1] && cur[2] >= req[2]))); if (!ok) { console.error("Refusing to build with vulnerable Node.js " + process.version + " (< v" + min + "). Rebuild with: docker build --pull"); process.exit(1); }' \
    && apk upgrade --no-cache

# use production node environment by default
ENV NODE_ENV=production
ENV DB_FILENAME=/var/lib/dyslinks/data.sqlite

# set working directory.
WORKDIR /dyslinks

# download dependencies while using Docker's caching
# --ignore-scripts prevents npm ci from invoking node-gyp on better-sqlite3's
# bundled N-API prebuilds (linuxmusl-x64/arm64) and hardens the build
RUN --mount=type=bind,source=package.json,target=package.json \
    --mount=type=bind,source=package-lock.json,target=package-lock.json \
    --mount=type=cache,target=/root/.npm \
    npm ci --omit=dev --ignore-scripts

# copy the rest of source files into the image (owned by root so app code is read-only for node)
COPY . .

RUN mkdir -p /var/lib/dyslinks /dyslinks/custom && chown -R node:node /var/lib/dyslinks

# run as non-root user
USER node

# expose the port that the app listens on
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=8s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# initialize database and run the app (exec replaces sh so node receives SIGTERM directly)
CMD ["sh", "-c", "if [ \"${SKIP_MIGRATIONS:-false}\" != \"true\" ]; then ./node_modules/.bin/knex migrate:latest; fi && exec node server/server.js --production"]