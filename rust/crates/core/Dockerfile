# syntax=docker/dockerfile:1
# Build context: the rust/ folder (the repository's .dockerignore leaves rust/ out of the other images).
#   docker build -f rust/crates/core/Dockerfile -t agora-core rust
# Every setting comes from the environment (rust/crates/core/src/config.rs); the migrations are built in.
FROM rust:1.90-slim-bookworm@sha256:64232e656c058f4468e8d024e990acff04f0fd5a5c0a88a574dc37773d7325c9 AS build
WORKDIR /rust
COPY . .
# A target shared across checkouts can return another build's binary: source timestamps alone do not identify it
# (#504). Keep each build's artifacts private through the copy. No cache mount either: not every builder accepts one
# without an id of its own, and that id would tie this file to one provider (ADR-0097).
RUN build_target=$(mktemp -d) \
    && cargo build --release --locked --target-dir "$build_target" -p agora-core --bin agora-core \
    && cp "$build_target/release/agora-core" /agora-core \
    && rm -rf -- "$build_target"

# Debian 12 with glibc and the CA certificates, and nothing else: no shell, no package manager.
FROM gcr.io/distroless/cc-debian12:nonroot@sha256:9dac0a79194e45a7da0158a9c6da57b217585af0786db3845d1f0ec1a0dd182f
COPY --from=build /agora-core /usr/local/bin/agora-core
USER nonroot
EXPOSE 3100
ENTRYPOINT ["/usr/local/bin/agora-core"]
