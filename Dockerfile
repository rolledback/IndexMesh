FROM --platform=$BUILDPLATFORM node:24-alpine AS web
WORKDIR /web
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM --platform=$BUILDPLATFORM golang:1.25-alpine AS build
WORKDIR /src
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ ./
ARG TARGETOS TARGETARCH
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags="-s -w" -o /out/indexmesh ./cmd/indexmesh \
    && mkdir -m 0700 /out/config && chown 10001:10001 /out/config

FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /out/ /
COPY frontend/index.html frontend/app.js frontend/styles.css frontend/icon.svg /frontend/
COPY --from=web /web/dist/ /frontend/dist/
COPY --from=web /web/node_modules/@babylonjs/core/license.md /web/node_modules/@babylonjs/core/NOTICE.md /licenses/babylonjs/
USER 10001:10001
VOLUME ["/config"]
EXPOSE 8080/tcp 9697/tcp 51820/udp
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 CMD ["/indexmesh", "-healthcheck"]
ENTRYPOINT ["/indexmesh", "-config", "/config", "-static", "/frontend", "-listen", ":8080", "-newznab", ":9697"]
