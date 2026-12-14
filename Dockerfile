FROM node:24.24-alpine

ENV NODE_ENV=production \
    DATA_DIR=/usr/src/app/data
WORKDIR /usr/src/app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY public ./public
COPY migrations ./migrations
RUN mkdir -p /usr/src/app/data && chown -R node:node /usr/src/app/data

USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:3000/health || exit 1
CMD ["node", "src/index.js"]
