FROM node:24-alpine AS compile
WORKDIR /srv
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --ignore-scripts
COPY src ./src
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:24-alpine
WORKDIR /srv
ENV NODE_ENV=production HOST=0.0.0.0
COPY --from=compile /srv/package.json ./
COPY --from=compile /srv/node_modules ./node_modules
COPY --from=compile /srv/build ./build
USER node
EXPOSE 8787
CMD ["node", "build/main.js"]
