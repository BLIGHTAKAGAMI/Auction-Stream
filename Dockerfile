FROM node:22-bookworm-slim

WORKDIR /app/server

COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

COPY server/src ./src
COPY server/sql ./sql

RUN mkdir -p /app/server/data/uploads && chown -R node:node /app/server

USER node

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=7860

EXPOSE 7860

CMD ["node", "src/index.js"]
