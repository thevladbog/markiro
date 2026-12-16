ARG LEGAL_PDFA_PLATFORM=linux/amd64
FROM --platform=${LEGAL_PDFA_PLATFORM} docker.io/verapdf/cli@sha256:d5ee329657cf9bc4b2400392dd54c7d0a0ce9980ff6fa2da5590eebeec007cdb AS legal-pdfa-runtime

FROM node:24.19.0-bookworm-slim AS build-base
WORKDIR /workspace
RUN corepack enable && corepack prepare pnpm@11.10.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY patches ./patches
COPY apps/saas-admin/package.json ./apps/saas-admin/package.json
COPY apps/landing/package.json ./apps/landing/package.json
COPY packages/db/package.json ./packages/db/package.json
COPY packages/domain/package.json ./packages/domain/package.json
COPY packages/platform-contracts/package.json ./packages/platform-contracts/package.json
COPY packages/legal-documents/package.json ./packages/legal-documents/package.json
COPY packages/ui/package.json ./packages/ui/package.json
RUN pnpm install --frozen-lockfile
COPY apps/saas-admin ./apps/saas-admin
COPY apps/landing ./apps/landing
COPY packages/db ./packages/db
COPY packages/domain ./packages/domain
COPY packages/platform-contracts ./packages/platform-contracts
COPY packages/legal-documents ./packages/legal-documents
COPY packages/ui ./packages/ui
COPY deploy/production/cli-main.mjs ./deploy/production/cli-main.mjs
COPY deploy/production/verify-legal-artifacts.mjs ./deploy/production/verify-legal-artifacts.mjs
COPY deploy/production/legal-artifacts-attestation.json ./deploy/production/legal-artifacts-attestation.json

FROM build-base AS application-build
ENV VITE_SERVER_PROFILE=platform-only
RUN pnpm turbo build --filter @markiro/saas-admin...

FROM build-base AS legal-documents-build
RUN pnpm --filter @markiro/domain build
RUN pnpm --filter @markiro/legal-documents build

FROM --platform=${LEGAL_PDFA_PLATFORM} node:24.19.0-alpine AS legal-artifact-verification
WORKDIR /workspace
ENV JAVA_HOME=/opt/java/openjdk
ENV PATH=/opt/java/openjdk/bin:${PATH}
COPY --from=legal-pdfa-runtime /opt/java/openjdk /opt/java/openjdk
COPY --from=legal-pdfa-runtime /opt/verapdf /opt/verapdf
COPY --from=legal-documents-build /workspace/packages/legal-documents/dist ./packages/legal-documents/dist
COPY --from=legal-documents-build /workspace/apps/landing/public/legal ./apps/landing/public/legal
COPY --from=legal-documents-build /workspace/deploy/production/cli-main.mjs ./deploy/production/cli-main.mjs
COPY --from=legal-documents-build /workspace/deploy/production/verify-legal-artifacts.mjs ./deploy/production/verify-legal-artifacts.mjs
COPY --from=legal-documents-build /workspace/deploy/production/legal-artifacts-attestation.json ./deploy/production/legal-artifacts-attestation.json
RUN --network=none VERAPDF_BIN=/opt/verapdf/verapdf node deploy/production/verify-legal-artifacts.mjs apps/landing/public/legal deploy/production/legal-artifacts-attestation.json && touch /tmp/legal-artifacts.verified

FROM legal-documents-build AS landing-build
ARG PUBLIC_DEMO_SUBMISSION_ENABLED=false
ARG PUBLIC_SMARTCAPTCHA_CLIENT_KEY=
ARG PUBLIC_PHONE=
ARG PUBLIC_INDEXNOW_KEY=
ENV PUBLIC_DEMO_SUBMISSION_ENABLED=${PUBLIC_DEMO_SUBMISSION_ENABLED}
ENV PUBLIC_SMARTCAPTCHA_CLIENT_KEY=${PUBLIC_SMARTCAPTCHA_CLIENT_KEY}
ENV PUBLIC_PHONE=${PUBLIC_PHONE}
ENV PUBLIC_INDEXNOW_KEY=${PUBLIC_INDEXNOW_KEY}
RUN pnpm turbo build --filter @markiro/ui...
COPY --from=legal-artifact-verification /tmp/legal-artifacts.verified /tmp/legal-artifacts.verified
RUN pnpm --filter @markiro/landing build

FROM scratch AS landing-export
COPY --from=landing-build /workspace/apps/landing/dist /

FROM golang:1.26.5-alpine@sha256:111d79159b2326f7e80c4a4706e1ba166acb0e2611df853955f3621828cd49e8 AS landing-publisher
WORKDIR /src
COPY deploy/platform/landing-publisher/main.go deploy/platform/landing-publisher/main_test.go ./
ENV CGO_ENABLED=0
RUN --network=none go test main.go main_test.go && go build -trimpath -ldflags="-s -w" -o /tmp/markiro-landing main.go

FROM caddy:2.11.4-alpine AS runtime
COPY --from=landing-publisher /tmp/markiro-landing /usr/bin/markiro-landing
COPY deploy/platform/Caddyfile /etc/caddy/Caddyfile
COPY deploy/platform/edge-entrypoint.sh /usr/bin/edge-entrypoint
COPY --from=application-build /workspace/apps/saas-admin/dist /srv/saas-admin
COPY --from=landing-build /workspace/apps/landing/dist /srv/landing
RUN echo bundled > /srv/landing/landing-version.txt \
 && addgroup -S -g 10001 markiro \
 && adduser -S -D -H -u 10001 -G markiro markiro \
 && chmod 0555 /usr/bin/edge-entrypoint \
 && setcap -r /usr/bin/caddy \
 && chown -R 10001:10001 /srv /data /config
ENV SERVER_PROFILE=platform-only VITE_SERVER_PROFILE=platform-only
COPY deploy/platform/retired.html /srv/retired/index.html
EXPOSE 8080 8443
USER 10001:10001
ENTRYPOINT ["/usr/bin/edge-entrypoint"]
