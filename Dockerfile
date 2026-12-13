FROM golang:1.25-alpine AS build
WORKDIR /src
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/indexmesh ./cmd/indexmesh \
    && mkdir -m 0700 /out/config && chown 10001:10001 /out/config

FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /out/ /
COPY frontend/ /frontend/
USER 10001:10001
VOLUME ["/config"]
EXPOSE 8080/tcp 9697/tcp 51820/udp
ENTRYPOINT ["/indexmesh", "-config", "/config", "-static", "/frontend", "-listen", ":8080", "-newznab", ":9697"]
