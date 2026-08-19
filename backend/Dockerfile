FROM node:22-bookworm-slim

# build tools for native modules (node-datachannel, utp-native, bufferutil, ...)
# + ffmpeg/mpv/yt-dlp for the media features server.js shells out to
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ \
    ffmpeg mpv curl ca-certificates \
    && curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
    && chmod a+rx /usr/local/bin/yt-dlp \
    && apt-get purge -y --auto-remove curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

# actual media library, lives on the host, mounted as a volume
RUN mkdir -p /app/movies

EXPOSE 5000
CMD ["node", "server.js"]
