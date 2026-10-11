# rust/ (lugar reservado)

Workspace Cargo dos serviços em Rust: o núcleo de dados e o cofre de credenciais. Nenhum dos dois existe ainda; esta pasta reserva o lugar. O Cargo é para o Rust o que o pnpm é para o TypeScript: um workspace, vários crates.

O que já está decidido:

- Cada serviço é dono do seu banco Postgres e o conhece por uma variável de ambiente própria. Ninguém mais lê ou grava nessas tabelas.
- O lado TypeScript fala com eles por HTTP, com tipos gerados a partir do Rust, por uma porta em `packages/domain/src/ports/`.
- Cada serviço tem a própria imagem de contêiner e recebe toda a configuração por variáveis de ambiente.

## Como criar o primeiro crate

O `Cargo.toml` desta pasta já declara o workspace, sem membros. Para o primeiro serviço:

```
cd rust
cargo new --bin crates/<nome>
```

e acrescente `"crates/<nome>"` a `members` no `Cargo.toml`. O teste de um crate roda com `cargo test -p <crate> <nome>`. O CI ainda não tem job de Rust: ele entra junto com o primeiro crate.
