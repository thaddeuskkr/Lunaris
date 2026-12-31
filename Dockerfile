FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS frontend
WORKDIR /web
COPY web/package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY web/index.html web/tsconfig.json web/vite.config.ts ./
COPY web/src/ src/
COPY web/public/ public/
RUN npm run build

FROM --platform=$BUILDPLATFORM golang:1.27-bookworm AS backend
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY main.go THIRD_PARTY.md ./
COPY internal/ internal/
COPY --from=frontend /web/dist/ web/dist/
ARG TARGETOS
ARG TARGETARCH
ARG GIT_COMMIT
# Small builders can limit compiler concurrency without limiting the server.
ARG GOMAXPROCS
RUN --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath \
        -ldflags="-s -w -X lunaris/internal/server.gitCommit=${GIT_COMMIT}" -o /lunaris .

FROM alpine:3.25
# The ffmpeg package includes ffprobe.
RUN apk add --no-cache ca-certificates exiftool ffmpeg
WORKDIR /app
USER 1000:1000
# Exercise seekable input and all three encoders on each target platform.
RUN ffmpeg -v error -f lavfi -i color=s=64x64 -f lavfi -i anullsrc \
        -t 0.1 -c:v libx264 -c:a aac /tmp/check.mp4 \
    && ffprobe -v error -i fd: < /tmp/check.mp4 \
    && ffmpeg -v error -i fd: -vn -c:a libmp3lame -f mp3 pipe:1 < /tmp/check.mp4 > /dev/null \
    && exiftool -config "" -FileType - < /tmp/check.mp4 \
    && rm /tmp/check.mp4
COPY --from=backend /lunaris /lunaris
ENV LUNARIS_LISTEN=0.0.0.0:8080
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 CMD ["/lunaris", "healthcheck"]
ENTRYPOINT ["/lunaris"]
