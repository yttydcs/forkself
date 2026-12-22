FROM --platform=$BUILDPLATFORM golang:1.26 AS builder
ARG TARGETOS=linux
ARG TARGETARCH=amd64
ARG APP_VERSION=dev
ARG APP_CHANNEL=dev
ARG APP_COMMIT=""
ARG BUILD_TIME=""
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd ./cmd
COPY internal ./internal
RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} GOAMD64=v1 go build -trimpath \
    -ldflags "-s -w -X main.buildVersion=${APP_VERSION} -X main.buildChannel=${APP_CHANNEL} -X main.buildCommit=${APP_COMMIT} -X main.buildTime=${BUILD_TIME}" \
    -o /node ./cmd/node

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/* && useradd --create-home --uid 10001 node
COPY --from=builder /node /usr/local/bin/forkself-node
RUN ln -s /usr/local/bin/forkself-node /usr/local/bin/forkself && \
    ln -s /usr/local/bin/forkself-node /usr/local/bin/ai-builder-node && \
    ln -s /usr/local/bin/forkself-node /usr/local/bin/aib && \
    mkdir -p /usr/local/lib/forkself/aliases && \
    ln -s /usr/local/bin/forkself-node /usr/local/lib/forkself/aliases/fs
ENV PATH="${PATH}:/usr/local/lib/forkself/aliases"
USER node
WORKDIR /home/node
ENTRYPOINT ["/usr/local/bin/forkself-node"]
# Mount config/private state/workspaces; install desired Harnesses in an owner-built image.
