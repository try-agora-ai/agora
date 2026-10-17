# rust/ (lugar reservado)

Workspace Cargo dos serviços em Rust: o núcleo de dados e o cofre de credenciais. Nenhum dos dois existe ainda; esta pasta reserva o lugar. O Cargo é para o Rust o que os workspaces do Bun são para o TypeScript: um workspace, vários crates.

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

e acrescente `"crates/<nome>"` a `members` no `Cargo.toml`. O teste de um crate roda com `cargo test -p <crate> <nome>`.

O `rust/Cargo.lock` é versionado e entra no mesmo pull request do primeiro crate: o CI roda o Cargo com `--locked`, que falha sem ele (`cannot create the lock file ... because --locked was passed`). O `.gitignore` não o ignora; não o acrescente lá.

## Padrões (ADR-0015)

- No `Cargo.toml` de cada crate, escreva `[lints]` com `workspace = true`: é o que liga as regras do workspace. Sem essa linha o crate fica fora delas.
- `unwrap` e `expect` são negados fora de teste (`[workspace.lints.clippy]` no `Cargo.toml` desta pasta e `clippy.toml`): falha vira erro devolvido, não pânico.
- Formatação por `rustfmt.toml`.
- O job "Rust (fmt, clippy and tests)" do CI roda `cargo fmt --check`, `cargo clippy -- -D warnings` e `cargo test` quando existir ao menos um crate em `rust/crates/`. Até lá ele só registra que não há crate.

Nada disto foi executado ainda: não há crate, e os arquivos foram escritos sem Cargo instalado. O pull request que criar o primeiro crate confere se o job passa e se o crate herdou as regras.
