FROM ubuntu@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd

ARG TARGETARCH
# TARGETARCH is either amd64 or arm64
# amd64 is mapped to x64
ARG ARCH=${TARGETARCH/amd64/x64}
ARG VERSION="v3.9.9" # x-release-please-version

RUN echo "${ARCH}-${VERSION}"

# Install git
RUN apt update -y && apt install -y curl unzip

# Create app directory
WORKDIR /app

RUN curl -LO https://github.com/OptimistikSAS/OIBus/releases/download/${VERSION}/oibus-linux_${ARCH}-${VERSION}.zip
RUN unzip -a oibus-linux_${ARCH}-${VERSION}.zip -d OIBus/
WORKDIR /app/OIBus
RUN mkdir OIBusData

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

# Start OIBus
CMD ["./oibus-launcher", "--config", "./OIBusData", "--ignoreIpFilters", "true", "--ignoreRemoteUpdate", "true"]