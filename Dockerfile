# No install step: the app has no runtime dependencies.
FROM node:24-slim
WORKDIR /app
COPY package.json ./
COPY backend/src ./backend/src
COPY backend/data ./backend/data
COPY frontend ./frontend
ENV NODE_ENV=production DB_PATH=/app/var/twiggy.db
RUN mkdir var && chown node var
USER node
EXPOSE 3000
CMD ["node", "--disable-warning=ExperimentalWarning", "backend/src/server.ts"]
