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
# Small builders can limit compiler concurrency without limiting the server.
ARG GOMAXPROCS
RUN --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags="-s -w" -o /lunaris .

FROM scratch
COPY --from=backend /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=backend /lunaris /lunaris
WORKDIR /app
USER 1000:1000
ENV LUNARIS_LISTEN=0.0.0.0:8080
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 CMD ["/lunaris", "healthcheck"]
ENTRYPOINT ["/lunaris"]
