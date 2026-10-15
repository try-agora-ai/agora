# apps/run-worker (lugar reservado)

Aqui vai morar o worker de execução durável dos agents, sobre o Temporal. Ele não existe ainda: a pasta só reserva o lugar e o nome. Quem o cria é a issue "Agent responde à menção com execução durável".

O que já está decidido:

- É uma casca de transporte, como `apps/api`: os workflows só orquestram e as activities chamam os casos de uso de `@agora/domain`. Sem Hono.
- Roda em Node.js 24, a versão que o SDK do Temporal para TypeScript suporta.
- Recebe a configuração por variáveis de ambiente e tem a própria imagem de contêiner.

Quando for criado, vira um pacote do workspace (`@agora/run-worker`): basta um `package.json` nesta pasta, que o campo `workspaces` do `package.json` da raiz já cobre com `apps/*`. Os padrões estão em `.agents/skills/arquitetura/references/temporal.md`.
