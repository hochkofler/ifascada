# central-server/Dockerfile
#
# Rust fijo, no `rust:1-bookworm`: ese tag sigue a la ultima version, y en diciembre de 2026 una
# version nueva dejo de compilar redis 0.25.4 (error E0277 en Cmd::query). Mismo toolchain que
# las maquinas de desarrollo y el runner; subirlo a proposito, junto con `cargo update` de redis.
ARG RUST_VERSION=1.90
FROM rust:${RUST_VERSION}-bookworm AS builder
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
RUN cargo build --release --package central-server

FROM debian:bookworm
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=builder /app/target/release/central-server /usr/local/bin/central-server
COPY crates/edge-agent/config /app/config
ENTRYPOINT ["/usr/local/bin/central-server"]
