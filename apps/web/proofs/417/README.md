# Provas da #417 — marcas da lista de Rooms

Referência aprovada: [PR #3 do protótipo](https://github.com/try-agora-ai/agora-design-system/pull/3), merge `cb5e3cfab3624465714a191cc8868af5190c254e`, aprovado em 2026-10-27. O componente correspondente é `RoomMarkIcon`, com a prop `mark` (`no-access`, `approval`, `mention`, `working`). A prioridade vem de `sidebar-model.ts`.

## Medição antes e depois

Método de `consist.md`: build com `NODE_ENV=production`, Chromium a 1440 × 900, API controlada com respostas validadas pelos contratos, `getBoundingClientRect()` e `getComputedStyle()`. A comparação restaura `Item` e `RoomList` de `3691c6dd` para o build anterior e usa a implementação final no seguinte, com as mesmas cinco Rooms e os mesmos sinais. Não é uma medição de latência do modelo nem de LCP.

[Medições brutas de produção](production-measurements.json).

| Caso | Antes | Depois |
| --- | --- | --- |
| Room com run trabalhando | Nenhuma marca | Uma marca de 16 × 16 px; ponto de 8 px; `rgb(127, 207, 159)` |
| Aprovação + menção + trabalho | Pílula Approval needed e @ simultâneos | Apenas Approval needed; 16 × 16 px; ponto de 8 px; `rgb(240, 180, 41)` |
| Menção + trabalho | @ em texto | Apenas Mentioned; 16 × 16 px; `rgb(140, 169, 255)` |
| Suspensão | Cadeado à esquerda e No access em texto | Apenas a marca No access à direita; 16 × 16 px; `rgb(163, 170, 165)` |
| Altura da linha | 36 px | 36 px |

O pulso do trabalho dura 2,4 s e é desligado com movimento reduzido. A jornada Chromium verifica ambos, além da cor, do tamanho e do tooltip; retirar cada regra faz a jornada falhar.

## Capturas da aplicação real

As capturas abaixo vêm da pilha E2E real: Postgres, Valkey, API, Temporal e Run Worker; somente terceiros são falsos. O build E2E é de desenvolvimento, pois o login direto só existe nele (ADR-0027). A medida acima usa builds de produção separados, como a auditoria.

A jornada original do QA, achado 4 de `plans/qa/agents.md`, foi incorporada a `e2e/qa-agents.spec.ts`. Ela confere presença, saída e retorno à Room, uma resposta retida, a marca enquanto a pessoa está fora, um segundo run iniciado quando ela já está em outra Room e o desaparecimento da marca ao terminar, sem recarregar. A [execução anterior falha pela ausência da marca](before.txt).

| Estado | Protótipo aprovado | Aplicação real |
| --- | --- | --- |
| Trabalho em outra Room | ![Protótipo: trabalho](prototype-working.png) | ![Web: trabalho](web-working.png) |
| Aprovação | ![Protótipo: aprovação](prototype-approval.png) | ![Web: aprovação](web-approval.png) |
| Menção | ![Protótipo: menção](prototype-mention.png) | ![Web: menção](web-mention.png) |
| Suspensão | ![Protótipo: suspensão](prototype-suspended.png) | ![Web: suspensão](web-suspended.png) |

[Captura anterior da aplicação real, sem a marca](web-before.png).

Estados abertos no protótipo:

- `/screens/room/sidebar-working?as=owner`
- `/screens/room/sidebar-approval?as=owner`
- `/screens/room/sidebar-mention?as=owner`
- `/screens/room/sidebar-no-access?as=suspended`

As diferenças da casca da barra pertencem à #416 / PR #557, ainda fora de `development` nesta base. Estas provas atestam as marcas da #417; não apresentam a navegação da #416 como entregue.

Para repetir as jornadas e suas medidas na aplicação real:

```sh
bun run test:e2e qa-agents.spec.ts tools-and-agents.spec.ts suspension-announce.spec.ts --workers=1
```

## Testes vermelhos e mutações

- `room-working.int.test.ts`: a primeira leitura falhou com `expected ... to match object { agentWorking: false }`; o teste do aviso falhou com listas vazias em vez dos dois avisos aos membros ativos. A extensão de isolamento falhou ao entregar ao mesmo canal com outro workspace no contexto.
- `room-marks.test.tsx`: cinco estados falharam antes da apresentação nova, sem uma marca acessível; o estado sem sinais já passava.
- A jornada original do QA falhou por `expect(locator).toBeVisible()`, sem a imagem Agent working, antes da implementação da barra. Depois passou, inclusive com um run iniciado após a saída da outra pessoa.
- [Registro das 28 mutações](mutations.json): cada uma isolada, detectada por asserção e restaurada. Inclui prioridade, dados, contrato, entrega, isolamento, reenvio, snapshot, cores, tamanho, tooltip, pulso e movimento reduzido.
- [Rodada 1 da revisão independente](review-r1.md): as jornadas passaram a conferir o próprio ponto de trabalho e aprovação, com 8 × 8 px, visível e com fundo preenchido. Remover somente `bg-current` derrubou ambas por asserção de cor de fundo transparente.

Nenhuma migration, dependência nova ou mudança em workflow foi necessária. A tela inicial sem Room aberta conserva a releitura periódica existente de 30 s; uma Room aberta mantém a atualização por SSE de todas as Rooms da pessoa.
