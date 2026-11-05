# Rótulos

As skills instaladas falam em papéis de triagem. Este arquivo diz que rótulo do GitHub corresponde a cada papel. Nenhum rótulo de triagem novo é criado; os rótulos `wayfinder:*` da skill `wayfinder` são a exceção (veja `docs/agents/issue-tracker.md`).

| Papel nas skills | Rótulo no Ágora | Significado |
| --- | --- | --- |
| `ready-for-agent` | `mode: afk` | Especificada por inteiro; um agente faz sozinho |
| `ready-for-human` | `mode: hitl` | Precisa do fundador durante o trabalho (decisão, acesso, teste à mão) |
| `needs-triage` | sem rótulo de modo | Ainda não avaliada: falta decidir o modo |
| `needs-info` | sem rótulo de modo, com um comentário dizendo o que falta | Esperando informação |
| `wontfix` | fechada com motivo "not planned" | Não será feita |

Os outros rótulos do Ágora continuam: `type: epic` ou `type: issue`, `size: P`, `size: M` ou `size: G`, e `area: <área>`. `needs: design` identifica as issues de design do fluxo anterior (ADR-0065). Na v1 interna, a tela vai direto ao app, sem issue de design nem merge no protótipo como pré-requisito ([ADR-0079](../adr/0079-tela-nova-vai-direto-ao-app-com-a-dust-e-o-prototipo-como-referencia.md)); o fluxo vigente e as regras visuais estão em [DESIGN](../DESIGN.md#feature-com-tela).

**Um épico nunca recebe `mode:`.** Ele não é trabalho que um agente pega: é a spec que as issues filhas implementam. Quando uma skill mandar aplicar `ready-for-agent` à spec, não aplique.
