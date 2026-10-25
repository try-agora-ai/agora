# Rótulos

As skills instaladas falam em papéis de triagem. Este arquivo diz que rótulo do GitHub corresponde a cada papel. Nenhum rótulo de triagem novo é criado; os rótulos `wayfinder:*` da skill `wayfinder` são a exceção (veja `docs/agents/issue-tracker.md`).

| Papel nas skills | Rótulo no Ágora | Significado |
| --- | --- | --- |
| `ready-for-agent` | `mode: afk` | Especificada por inteiro; um agente faz sozinho |
| `ready-for-human` | `mode: hitl` | Precisa do fundador durante o trabalho (decisão, acesso, teste à mão) |
| `needs-triage` | sem rótulo de modo | Ainda não avaliada: falta decidir o modo |
| `needs-info` | sem rótulo de modo, com um comentário dizendo o que falta | Esperando informação |
| `wontfix` | fechada com motivo "not planned" | Não será feita |

Os outros rótulos do Ágora continuam: `type: epic` ou `type: issue`, `size: P`, `size: M` ou `size: G`, e `area: <área>`. `needs: design` marca a issue de design de uma tela: ela monta a tela no protótipo, o `agora-design-system`, e termina com o merge do pull request do protótipo aprovado pelo fundador, antes do código (`docs/DESIGN.md`, ADR-0065).

**Um épico nunca recebe `mode:`.** Ele não é trabalho que um agente pega: é a spec que as issues filhas implementam. Quando uma skill mandar aplicar `ready-for-agent` à spec, não aplique.
