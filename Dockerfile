# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
#
# The TOSSI NMS as one plain image: the UI built with node, embedded in the Go backend (one static binary).
#   docker build -t docker.io/tossi/nms:<version> .
# The TossiCore chart starts it as its webui (its own script runs `webconsole -cfg ...`); on its own it reads
# /config/webuicfg.yaml.
# Go modules from a local module cache when the build gives one (docker buildx build --build-context
# goproxy=<GOMODCACHE>/cache/download .): a slow line never breaks the build (live 2026-12-06: proxy.golang.org reset
# its streams after 13 min). Without it this stage is empty and the modules come from the internet as before.
FROM scratch AS goproxy

FROM node:22-alpine AS ui
RUN apk add --no-cache python3 make g++          # native UI dependencies (tree-sitter) build here only
WORKDIR /src
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM golang:1.27.1-alpine AS backend
WORKDIR /src
# Tossi-libs (backend/go.mod: replace => ../tossi-libs); the build script copies it into tossi-libs/ first
COPY tossi-libs/ /tossi-libs/
COPY backend/go.mod backend/go.sum ./
RUN --mount=type=bind,from=goproxy,target=/goproxy GOPROXY=file:///goproxy,https://proxy.golang.org,direct go mod download
COPY backend/ ./
COPY --from=ui /src/out/ ./ui/frontend_files/
# the version and build the NMS's TossiCore start line names (set by the image build)
ARG TOSSI_LDFLAGS
RUN CGO_ENABLED=0 go build -tags ui -trimpath -ldflags "-s -w ${TOSSI_LDFLAGS}" -o /webconsole ./server.go

FROM alpine:3.22
RUN apk add --no-cache ca-certificates
COPY --from=backend /webconsole /usr/local/bin/webconsole
EXPOSE 5000 5001
ENTRYPOINT ["webconsole", "-cfg", "/config/webuicfg.yaml"]
