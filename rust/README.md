# rust/

Workspace Cargo dos serviços em Rust (ADR-0012): o núcleo de dados e o cofre de credenciais. O Cargo é para o Rust o que os workspaces do Bun são para o TypeScript: um workspace, vários crates.

| Crate | O que é |
| --- | --- |
| `crates/core` (`agora-core`) | O Core: data sources, documentos divididos em trechos e com embeddings, e a busca só dentro do filtro (#238, ADR-0042). |
| `crates/credentials` (`agora-credentials`) | Connection Credentials: o cofre dos tokens OAuth de cada Connection, cifrados com a chave do ambiente até a #99 (#243, ADR-0043); monta o endereço de autorização, troca o código e renova o token (#247). |

O que vale para todos:

- Cada serviço é dono do seu banco Postgres e o conhece por uma variável de ambiente própria (`CORE_DATABASE_URL`, `CREDENTIALS_DATABASE_URL`). Ninguém mais lê ou grava nessas tabelas.
- O lado TypeScript fala com eles por HTTP, com tipos gerados a partir do Rust (`bun run core:schemas`, para o Core e o cofre), por uma porta em `packages/domain/src/ports/`.
- Cada serviço tem a própria imagem de contêiner, construída com `rust/` como contexto, e recebe toda a configuração por variáveis de ambiente.
- O `rust/Cargo.lock` é versionado: o CI roda o Cargo com `--locked`.

## Comandos

De dentro de `rust/`, com Postgres e Qdrant de pé (`bun run infra:up` na raiz):

```
cargo test -p agora-core <nome>        # um teste; os de integração leem TEST_DATABASE_ADMIN_URL e TEST_QDRANT_URL do .env
cargo test -p agora-credentials <nome> # os do cofre leem só TEST_DATABASE_ADMIN_URL
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo run -p agora-core --bin agora-core                # o serviço, com as variáveis CORE_* do .env exportadas
cargo run -p agora-credentials --bin agora-credentials  # o cofre, com as variáveis CREDENTIALS_* do .env exportadas
```

Mudou `contract.rs` ou `ids.rs` de `crates/core` ou de `crates/credentials`? Rode `bun run core:schemas` na raiz e versione os dois arquivos gerados; o `bun run verify` falha até isso. Sem `cargo` instalado, aponte `CARGO` para um programa que faça o papel dele.

## Código derivado da Dust

O Core e o cofre partem do core da Dust (MIT); o cofre, do serviço `oauth` dele. Todo arquivo derivado começa com o aviso, o arquivo de origem e o commit, e entra em `dust-derived.txt`; o crate guarda a licença da Dust em `LICENSE-DUST`. `bun run check:dust` confere os três. Ao trazer código novo da Dust, registre o commit de origem no aviso e na lista.

## Padrões (ADR-0015)

- Toolchain 1.90 (`rust-version` no `Cargo.toml` desta pasta; o CI instala a mesma).
- No `Cargo.toml` de cada crate, escreva `[lints]` com `workspace = true`: é o que liga as regras do workspace.
- `unwrap` e `expect` são negados fora de teste (`[workspace.lints.clippy]` e `clippy.toml`): falha vira erro devolvido, não pânico. Os arquivos de `tests/` começam com `#![cfg(test)]`, que é o que o `clippy` reconhece como teste nos helpers fora de uma função `#[test]`.
- Formatação por `rustfmt.toml`.
- Os testes de integração rodam contra Postgres e Qdrant reais (ADR-0007): cada teste cria o próprio banco (e, no Core, a própria collection do Qdrant) e os apaga no fim.
- O Qdrant cria uma collection por vez e termina a criação mesmo quando o cliente desiste de esperar, o que o cliente gRPC relata como `Cancelled` depois de 5 s. Com muitos Cores subindo juntos numa máquina carregada, a fila passa disso; por isso a partida espera a collection aparecer, por até 60 s (#273). Sem Qdrant, a partida sai com `qdrant at <endereço> did not answer`, só com esquema, host e porta.
