# リポジトリのルートから組み立てる。1つのイメージに、account/、admin/、drive/ のコードも入る。
#   docker build --file notes/Dockerfile .
FROM node:24.24.0-trixie-slim AS build
WORKDIR /src
RUN npm install --global pnpm@12.31.0
COPY . .
RUN pnpm install --frozen-lockfile --filter '@brainoid/api...' --filter '@brainoid/web...'
RUN pnpm build
# APIが動くのに要る依存だけを集める。
RUN pnpm --filter @brainoid/api deploy --prod --legacy /out

# API、同期、AI、管理画面のサーバーと、定期ジョブは同じイメージを使い、起動するファイルだけを変える。
FROM node:24.24.0-trixie-slim
# 録音の形をそろえるのに使う。証明書は、ffmpegが録音の置き場を確かめるのに要る。
# 日付を変えると、部品を取り直す。直った部品が出た週に、.github/workflows/notes-updates.yml が書き換える。
ARG PACKAGES_DATE=2027-01-02
RUN apt-get update \
  && apt-get upgrade --yes \
  && apt-get install --yes --no-install-recommends ca-certificates ffmpeg \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /out/package.json ./
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/dist ./dist
COPY --from=build /out/migrations ./migrations
COPY --from=build /src/notes/apps/web/dist ./web
ARG APP_VERSION=dev
ENV NODE_ENV=production NODE_OPTIONS=--enable-source-maps WEB_DIST=/app/web APP_VERSION=$APP_VERSION
USER node
EXPOSE 8080
CMD ["node", "dist/server.js"]
