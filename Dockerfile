FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY kb ./kb
COPY assets ./assets
ENV NODE_ENV=production PORT=8080 MEDIA_DIR=/data/media
EXPOSE 8080
CMD ["node", "src/index.js"]
