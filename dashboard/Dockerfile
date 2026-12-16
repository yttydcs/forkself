FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html vite.config.ts tsconfig.json tsconfig.app.json tsconfig.node.json ./
COPY src ./src
ARG VITE_CONTROLLER_URL=""
ARG VITE_APP_VERSION="dev"
ARG VITE_APP_CHANNEL="dev"
ARG VITE_APP_COMMIT=""
ARG BUILD_TIME=""
ENV VITE_CONTROLLER_URL=${VITE_CONTROLLER_URL}
ENV VITE_APP_VERSION=${VITE_APP_VERSION}
ENV VITE_APP_CHANNEL=${VITE_APP_CHANNEL}
ENV VITE_APP_COMMIT=${VITE_APP_COMMIT}
RUN npm run build && printf '{"version":"%s","channel":"%s","commit":"%s","buildTime":"%s"}\n' \
    "${VITE_APP_VERSION}" "${VITE_APP_CHANNEL}" "${VITE_APP_COMMIT}" "${BUILD_TIME}" > /app/dist/version.json

FROM nginx:alpine AS runtime
COPY nginx.conf /etc/nginx/nginx.conf
COPY --from=build --chown=nginx:nginx /app/dist /usr/share/nginx/html
RUN mkdir -p /tmp/nginx/client_temp /tmp/nginx/proxy_temp /tmp/nginx/fastcgi_temp /tmp/nginx/uwsgi_temp /tmp/nginx/scgi_temp \
    && chown -R nginx:nginx /tmp/nginx
USER nginx
EXPOSE 24002
HEALTHCHECK --interval=30s --timeout=3s CMD wget -q -O - http://127.0.0.1:24002/healthz || exit 1
