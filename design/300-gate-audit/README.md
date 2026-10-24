# #300 · O gate e o classificador em Manage → Runs

Telas da [issue #300](https://github.com/try-agora-ai/agora/issues/300), do épico #3 (passo 6 da Demonstração), no fluxo do pen.dev (ADR-0028): arquivos `.pen` feitos pelo editor sem interface (`pen interactive -o`), só com instâncias de `design/spike-pen/agora.lib.pen` e variáveis `$agora:`, revisados pelos PNG no pull request. A base é Manage → Runs como a [#22](../22-runs/README.md) a desenhou e o código a implementou. O fluxo e as armadilhas estão em [`docs/research/pen-dev.md`](../../docs/research/pen-dev.md).

**Aceite do fundador: pendente** (épico #3, P12). Toda tela tem o nome terminado em "pending founder approval", e o `build.mjs` recusa tela sem a marca. A issue de código é a #311.

| Arquivo | Telas |
| --- | --- |
| `runs.pen` | A lista com as colunas Gate e Checker (`Gate and checker`), o filtro de decisão aberto (`Decision filter open`), a lista filtrada por "Held or redone" e por "Flagged", as duas filtradas vazias (`Held or redone · Empty`, `Flagged · Empty`) e a alternativa do filtro em abas (`Alternative · Decision as tabs`) |
| `detail.pen` | O detalhe de um run num Sheet: refeito duas vezes e sinalizado (`Detail · Redone and flagged`), retido (`Detail · Held`) e liberado com erro do classificador (`Detail · Released, checker error`) |

Os PNG ficam em `png/<tela>.png` (escala 1), e os dos componentes novos ou alterados em `png/components/` (escala 2).

## Como refazer

```console
$ node design/spike-pen/build-lib.mjs                # a biblioteca, se mudou
$ node design/300-gate-audit/build.mjs               # as telas, os PNG e os componentes
$ node design/spike-pen/check-pen.mjs design/300-gate-audit/*.pen
```

A saída de cada sessão fica em `logs/<arquivo>.txt` (sem nenhuma linha `problem`) e a do check em `logs/check.txt`.

## Componentes (proposta)

| Componente | Variantes (ids) | Para quê |
| --- | --- | --- |
| `Agents / Run row` (alterado) | `State=Default` (`run-row-default`) | Ganha a decisão do gate (`-gate`) e a do classificador (`-checker`), cada uma um Badge (`-badge`) ou um traço (`-none`, desligado por padrão). Para caber em 1440, o espaço entre colunas cai de 16 para 12, as colunas estreitam (Room 120, Asked by 112, Duration 64, Steps 40, Tokens 88, Cost 64, State 128, Gate 88, Checker 88) e o motivo vai para baixo do estado |
| `Agents / Gate step` | `Decision=Redone`, `Released`, `Held` (`gate-step-…`) | Uma decisão do gate no detalhe: a marca, a decisão, a hora (`-time`) e o motivo em palavras (`-reason`) |
| `Agents / Checker result` | `Result=Flagged`, `Not flagged`, `Error`, `None` (`checker-result-…`) | O que o classificador disse: o Badge, a pontuação ou o erro em palavras (`-detail`) e a hora (`-time`); em `None`, o traço e o porquê (`-note`) |

O filtro usa `Controls / Select` e o popover de `Overlay / Menu item`, como os outros filtros da #22; a alternativa, `Controls / Tab`. O Sheet do detalhe é montado na tela, como o perfil do agent da #178, com `Controls / Badge` e `Controls / Button` (Ghost, ícone).

## Regras do desenho

- **Só para Owners**, como Manage → Runs inteiro (P11). Quem não é Owner não vê Manage.
- **Nada da conversa.** A lista e o detalhe mostram ids, nomes, horas, contagens, decisões e pontuação: nunca o texto da mensagem que pediu o run nem o da resposta, nem mesmo o da resposta retida. O rodapé do detalhe diz isso.
- **Coluna Gate.** "Released" (Secondary) quando a primeira resposta passou; "Redone ×n" (Outline) quando foi refeita n vezes e passou; "Held" (Destructive) quando nem a última refeitura passou e nada foi postado. "—" enquanto o run trabalha e quando ele falhou antes de ter uma resposta (o gate não chegou a decidir).
- **Coluna Checker.** "Flagged" (Destructive), "Not flagged" (Secondary), "Error" (Outline); "—" enquanto o classificador não respondeu e quando o run não postou, porque ele lê a resposta depois do post.
- **Run retido.** O estado do run é Failed com o motivo em palavras, como os outros motivos da #22 ("permissions changed"); a Room viu a linha que já existe, "Atlas couldn't respond" (P2).
- **Filtro de decisão.** Um quinto Select, "All decisions", com "Held or redone" (Gate Redone ou Held) e "Flagged" (Checker Flagged). Combina com os outros filtros, e o total e a contagem passam a ser dos runs filtrados, como na #22.
- **Detalhe.** Clicar numa linha abre um Sheet pela direita, 560 de largura (`docs/DESIGN.md`: conteúdo que complementa a página e pede leitura ao lado), com a linha marcada atrás. Mostra quem pediu, quando começou, a versão do agent e o custo; as decisões do gate em ordem, cada uma com a hora e o motivo ("permissions changed", "citation outside the Room"; na liberação, "posted to the Room"); e o resultado do classificador, com a pontuação de 0 a 1 e a hora, ou o erro em palavras. O texto de cada seção explica o limite de 2 refeituras (P2) e que o classificador só observa (P3).

## Textos

| Onde | Textos |
| --- | --- |
| Cabeçalho | "Runs", "Every run of an agent in Acme: who asked for it, what it cost and what the gate and the checker decided about its answer. Costs are estimates, from the tokens the model's provider reports and the model's prices." |
| Colunas novas | "Gate", "Checker" |
| Gate | "Released", "Redone ×1", "Redone ×2", "Held", "—" |
| Checker | "Flagged", "Not flagged", "Error", "—" |
| Filtro | "All decisions", "Held or redone", "Flagged"; na alternativa, as abas "All runs", "Held or redone", "Flagged" |
| Vazio | "No held or redone runs in this period.", "No flagged runs in this period." |
| Detalhe | "Asked by", "Started", "Agent", "Cost"; "Gate", "Each answer is checked before it reaches the Room. When a check fails, the answer is written again, up to 2 times, and the Room keeps seeing "Atlas is writing…"."; "Redone", "Released", "Held", "permissions changed", "citation outside the Room", "posted to the Room", "permissions changed · no redos left, nothing was posted"; "Checker", "Reads the answer after it's posted and records what it finds. For now it only observes: it never holds or releases an answer."; "Score 0.91", "timeout · no answer in 10 s", "The run posted nothing, so there was nothing to check."; "Only decisions, times and scores are kept here. The text of the answer is never shown." |

## Limites conhecidos

- **As telas da #22 ficam como estavam.** `design/22-runs/` não foi refeito: os PNG de lá são o registro do que foi aprovado e implementado. Reaberto, `runs.pen` da #22 já mostra a linha nova, com as colunas mais estreitas e os Badges padrão nas células novas, sem os títulos de coluna; a #311 muda o código e a tela juntos.
- Sem o detalhe de um run em andamento (as seções mostram "—", como a lista) nem o de um run que falhou antes do gate.
- Sem tela estreita: Manage → Runs só foi desenhado em 1440, como na #22.
- A pontuação vem de 0 a 1, com duas casas, e o limiar a partir do qual o classificador sinaliza não aparece na tela; se o fundador quiser o limiar visível, ele entra no detalhe.
- Os ids de run (`run_01JB…`) são ilustrativos, no formato do ADR-0013.
- Como na #22, tipografia e larguras são literais, e a tela não tem sombra.
