# No install step: the app has no runtime dependencies.
FROM node:24-slim
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY data ./data
ENV NODE_ENV=production DB_PATH=/app/var/twiggy.db
RUN mkdir var && chown node var
USER node
EXPOSE 3000
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.ts"]
