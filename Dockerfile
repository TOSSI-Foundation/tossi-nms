# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0
#
# The TOSSI NMS as one plain image: the UI built with node, embedded in the Go backend (one static binary).
#   docker build -t docker.io/tossi/nms:<version> .
# The TossiCore chart starts it as its webui (its own script runs `webconsole -cfg ...`); on its own it reads
# /config/webuicfg.yaml.
FROM node:22-alpine AS ui
RUN apk add --no-cache python3 make g++          # native UI dependencies (tree-sitter) build here only
WORKDIR /src
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM golang:1.24-alpine AS backend
WORKDIR /src
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ ./
COPY --from=ui /src/out/ ./ui/frontend_files/
RUN CGO_ENABLED=0 go build -tags ui -trimpath -ldflags "-s -w" -o /webconsole ./server.go

FROM alpine:3.22
RUN apk add --no-cache ca-certificates
COPY --from=backend /webconsole /usr/local/bin/webconsole
EXPOSE 5000 5001
ENTRYPOINT ["webconsole", "-cfg", "/config/webuicfg.yaml"]
