FROM node:24.15.0-alpine AS base

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

RUN for i in 1 2 3 4 5; do apk add --no-cache libc6-compat openssl && break || sleep 2; done

FROM base AS deps

COPY package.json yarn.lock ./
COPY prisma ./prisma
RUN set -e && \
    installed=false && \
    for i in 1 2 3 4 5; do \
      if yarn install --frozen-lockfile --network-timeout 600000 --cache-folder /tmp/yarn-cache; then \
        installed=true; break; \
      fi; \
      echo "Yarn install failed (attempt $i/5), retrying in 5s..." && sleep 5; \
    done && \
    rm -rf /tmp/yarn-cache && \
    if [ "$installed" = false ]; then echo "All yarn install attempts failed" && exit 1; fi

FROM base AS dev

ENV NODE_ENV=development

COPY --from=deps /app/node_modules ./node_modules
COPY . .

EXPOSE 3000
CMD ["yarn", "dev"]

FROM base AS build

ENV SKIP_ENV_VALIDATION=1

COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN yarn build

FROM base AS prod-deps

ENV YARN_IGNORE_SCRIPTS=1

COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile --production --network-timeout 600000 --cache-folder /tmp/yarn-cache && rm -rf /tmp/yarn-cache

FROM base AS production

ENV NODE_ENV=production

RUN addgroup -g 1001 -S nodejs && adduser -S nextjs -u 1001

COPY --from=prod-deps --chown=nextjs:nodejs /app/node_modules ./node_modules
COPY --from=build --chown=nextjs:nodejs /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build --chown=nextjs:nodejs /app/.next ./.next
COPY --from=build --chown=nextjs:nodejs /app/prisma ./prisma
COPY --from=build --chown=nextjs:nodejs /app/public ./public
# Fonts embedded in invoice and receipt PDFs (src/backend/services/pdf).
COPY --from=build --chown=nextjs:nodejs /app/assets ./assets
COPY --from=build --chown=nextjs:nodejs /app/package.json ./package.json
COPY --from=build --chown=nextjs:nodejs /app/next.config.js ./next.config.js
COPY --from=build --chown=nextjs:nodejs /app/src/env.js ./src/env.js

USER nextjs
EXPOSE 3000
CMD ["yarn", "start"]
