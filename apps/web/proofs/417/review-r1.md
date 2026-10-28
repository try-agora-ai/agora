# Revisão independente — rodada 1 do PR #563

A revisão do commit `4005ad4f` aprovou o comportamento e encontrou um bloqueante de cobertura: remover somente `bg-current` de `RoomMarkIcon` deixava os pontos transparentes, mas os testes continuavam verdes.

## Correção

As jornadas existentes verificam agora o próprio `span` do ponto, além do contêiner: visibilidade, largura e altura computadas de `8px`, e cor de fundo computada. Trabalho exige `rgb(127, 207, 159)`; aprovação exige `rgb(240, 180, 41)`. A igualdade com essas cores também rejeita fundo transparente. O helper `expectRoomDot` é usado pelos dois estados. Nenhum código de produção precisou mudar.

## Automutação

Primeiro foram escritas as asserções. Com o componente original, as duas jornadas passaram: **2 passed (54.8s)**, exit 0.

Em seguida, foi retirado somente `bg-current` do ponto, sem alterar os testes. Comando, limitado a oito dos dezesseis núcleos:

```sh
taskset -c 0-7 bun run test:e2e qa-agents.spec.ts tools-and-agents.spec.ts --grep 'presence tracks|six steps' --workers=1
```

Resultado: **2 failed**, exit 1, ambos por asserção de `background-color` em `expectRoomDot`:

```text
presence tracks each browser and the sidebar marks an agent working in another Room
Error: expect(locator).toHaveCSS(expected) failed
Locator: ...getByRole('img', { name: 'Agent working', exact: true }).locator('span')
Expected: "rgb(127, 207, 159)"
Received: "rgba(0, 0, 0, 0)"

the six steps of the actions and several agents demo
  2. Ana requests an issue, Bruno approves the exact arguments, and Linear creates it once
Error: expect(locator).toHaveCSS(expected) failed
Locator: ...getByRole('img', { name: 'Approval needed', exact: true }).locator('span')
Expected: "rgb(240, 180, 41)"
Received: "rgba(0, 0, 0, 0)"
```

A mutação foi restaurada antes da validação final. As cinco jornadas afetadas passaram com as novas asserções: **18 passed (3.2m)**, exit 0:

```sh
taskset -c 0-7 bun run test:e2e qa-agents.spec.ts tools-and-agents.spec.ts suspension-announce.spec.ts read-across-tabs.spec.ts room-colaboracao-conversa.spec.ts --workers=1
```

O achado da rodada 1 foi corrigido pelo autor; uma nova revisão não foi solicitada, conforme o pedido do fundador.
