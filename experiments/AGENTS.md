# experiments — instruções para agentes

Valem as regras do [`AGENTS.md`](../AGENTS.md) da raiz. Aqui fica só o que é desta pasta.

- É código de investigação, fora do workspace: passa pelo formatador e pelo lint (menos as regras de `as`, de bloco vazio e de `process.env`), mas não pelas regras de código morto, de fronteiras e do catálogo de versões.
- Não vira dependência de `apps/` nem de `packages/`.
