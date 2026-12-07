# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
# check=skip=SecretsUsedInArgOrEnv
# (the ADMIN_* variables below are empty defaults, not secrets baked into the image)
# The images are pinned by digest (of their multi-arch index), so that a tag moved in a registry cannot change what is
# built; Renovate updates the digests

# ── Fetch stage ──────────────────────────────────────────────────────────────────────────────────────
# Downloads and unpacks the release archive of the target architecture. It runs on the platform of the
# machine doing the build (no emulation when building arm64 on amd64), and only the unpacked files reach
# the final image: curl, unzip and the archive itself stay behind.
FROM --platform=$BUILDPLATFORM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS fetch

ARG TARGETARCH
# TARGETARCH is either amd64 or arm64
# amd64 is mapped to x64
ARG ARCH=${TARGETARCH/amd64/x64}
ARG VERSION="v3.9.8" # x-release-please-version

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl unzip

WORKDIR /fetch
RUN curl -fsSL --retry 5 -o oibus.zip "https://github.com/OptimistikSAS/OIBus/releases/download/${VERSION}/oibus-linux_${ARCH}-${VERSION}.zip" \
    && unzip -q oibus.zip -d OIBus \
    # The installer scripts are for Linux hosts, not for a container
    && rm -f OIBus/oibus-setup.sh OIBus/oibus-uninstall.sh \
    && mkdir OIBus/OIBusData

# ── Runtime image ────────────────────────────────────────────────────────────────────────────────────
# OIBus binaries embed Node.js and load native modules linked against glibc and libstdc++: the distroless
# "cc" image ships just those (plus CA certificates and time zones), with no shell or package manager.
FROM gcr.io/distroless/cc-debian13@sha256:2ff50a5ca32d33e00b1889977ea63e1baec14ae20cc6e0d4eb7559cf788934a0

WORKDIR /app/OIBus
COPY --link --from=fetch /fetch/OIBus ./

# Expose port 2223 for OIBus
EXPOSE 2223

# Override default admin credentials, port and protocol (DEFAULT_HTTPS=false serves HTTP) on first run (applied only when the DB has no user/settings yet).
# Use ADMIN_USERNAME_FILE / ADMIN_PASSWORD_FILE to point to a Docker Secret file path instead of passing plain values.
ENV ENGINE_NAME=""
ENV ADMIN_USERNAME=""
ENV ADMIN_PASSWORD=""
ENV ADMIN_USERNAME_FILE=""
ENV ADMIN_PASSWORD_FILE=""
ENV DEFAULT_PORT=""
ENV DEFAULT_HTTPS=""

# The launcher runs as PID 1 and only stops OIBus gracefully on SIGINT: with the default SIGTERM, `docker stop`
# would wait for its timeout and kill OIBus without letting it flush its caches
STOPSIGNAL SIGINT

# Start OIBus
CMD ["./oibus-launcher", "--config", "./OIBusData", "--ignoreIpFilters", "true", "--ignoreRemoteUpdate", "true"]
