# syntax=docker/dockerfile:1
# Build context: the rust/ folder (the repository's .dockerignore leaves rust/ out of the other images).
#   docker build -f rust/crates/credentials/Dockerfile -t agora-credentials rust
# Every setting comes from the environment (rust/crates/credentials/src/config.rs); the migrations are built in.
FROM rust:1.90-slim-bookworm@sha256:64232e656c058f4468e8d024e990acff04f0fd5a5c0a88a574dc37773d7325c9 AS build
WORKDIR /rust
COPY . .
# The target cache is shared by every build on the machine, and Cargo takes a crate as built when its sources are
# older than the last build of it: a build of another checkout after these files changed would hand over its binary
# (#504). Touching the workspace's sources makes Cargo rebuild its own crates; the dependencies stay cached.
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/rust/target \
    find crates -type f -exec touch {} + \
    && cargo build --release --locked -p agora-credentials --bin agora-credentials \
    && cp target/release/agora-credentials /agora-credentials

# Debian 12 with glibc and the CA certificates, and nothing else: no shell, no package manager.
FROM gcr.io/distroless/cc-debian12:nonroot@sha256:9dac0a79194e45a7da0158a9c6da57b217585af0786db3845d1f0ec1a0dd182f
COPY --from=build /agora-credentials /usr/local/bin/agora-credentials
USER nonroot
EXPOSE 3200
ENTRYPOINT ["/usr/local/bin/agora-credentials"]
