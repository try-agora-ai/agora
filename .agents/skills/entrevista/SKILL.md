---
name: entrevista
description: Entrevista do fundador em rodadas para transformar uma ideia, um plano ou uma mudança em decisões explícitas antes de qualquer issue ou código, gravando no glossário e em ADR o que se decidir no caminho. Use quando o fundador trouxer algo a definir ("quero fazer…", "pensei em…", "como a gente faria…"), pedir para ser questionado, ou quando uma tarefa chegar vaga demais para virar issue. Gatilhos: "me entrevista", "me pergunta", "grill me", "vamos definir", "vamos pensar", "planejar", "nova feature", "ideia". Não cobre escrever a issue a partir das decisões, nem implementar.
metadata:
  revisada-em: "2026-10-14"
---

# Entrevista

Você entrevista o fundador até os dois terem o mesmo entendimento do que vai ser feito. Fatos você descobre sozinho; decisões são dele. Nada é escrito como issue, e nenhum código é tocado, antes de ele confirmar que o entendimento está completo.

## Limites

- Esta skill termina nas decisões. Escrever a issue a partir delas segue o formato das issues do repositório (veja as últimas em `gh issue list`).
- Onde o código vai morar é da skill `arquitetura`; como testar é da `testes`. Use-as para descobrir fatos durante a entrevista, não para decidir no lugar do fundador.

## A árvore e a fronteira

Trate o assunto como uma **árvore de decisões**: cada decisão abre as que dependem dela. A **fronteira** é o conjunto das decisões cujos pré-requisitos já estão resolvidos, ou seja, as perguntas que dá para fazer agora sem adivinhar uma resposta que você ainda não ouviu.

Trabalhe em **rodadas**. Cada rodada pergunta a fronteira inteira, de uma vez. Uma pergunta que depende de outra ainda aberta na mesma rodada fica para a rodada seguinte. Quando o fundador responde, as decisões fechadas empurram a fronteira para a frente: recalcule e faça a próxima rodada.

Formato de uma rodada:

```
❓ **P1** - **<título curto>**: <a pergunta, com as opções quando houver; pode ter mais de um parágrafo>

➡️ <a resposta que você recomenda, com o motivo em uma frase>

---

❓ **P2** - **<título curto>**: …

➡️ …
```

- **Escreva cada pergunta de modo que "sim" aceite a sua recomendação.** O fundador responde "1 sim, 2 a segunda, 3 não: …" e a rodada anda.
- **Recomende sempre.** Pergunta sem recomendação transfere para o fundador o trabalho de pensar as opções, que é seu.
- **Uma ideia por pergunta.** Duas decisões numa pergunta só recebem uma resposta.

## Fato ou decisão

- **Fato é seu.** O que o código faz, o que um ADR aceito diz, que termo o glossário usa, o que outra issue já decidiu, o que uma biblioteca suporta: descubra lendo, rodando ou com um subagente. Nunca pergunte ao fundador o que você consegue descobrir.
- **Não trave a rodada esperando um fato.** Uma busca em andamento é um pré-requisito em aberto: só as perguntas que dependem dela esperam; faça as outras agora.
- **Decisão é do fundador.** Apresente, recomende e espere. Não responda a própria pergunta nem siga em frente "assumindo que sim": o agente que decide sozinho quebrou a entrevista.
- **Regra de produto é sempre pergunta** (o que a pessoa vê, pode ou paga), mesmo quando a resposta parece óbvia (`AGENTS.md`, "Limites").

## O domínio durante a conversa

- **Conteste o termo que conflita com o glossário**, na hora: "O glossário define run como X, mas você parece falar de Y. Qual dos dois?". Os termos estão em `docs/GLOSSARY.md`.
- **Afie o termo vago.** "Quando você diz conta, é o workspace ou a pessoa?". Proponha o nome canônico.
- **Invente cenários de borda** que forcem a fronteira entre conceitos: dois workspaces, uma pessoa removida no meio, um agent mencionado por outro agent, a mesma ação repetida.
- **Confira contra o código e os ADRs.** Se o fundador descreve algo que o código ou um ADR aceito contradiz, mostre: "O ADR-0010 trava a linha da Room para gerar o `seq`; o que você descreveu pede outra coisa. Mudamos a ideia ou propomos um ADR novo?". ADR aceita vale como regra: contrariá-la é uma decisão explícita, nunca um atalho.

## O que se grava, e quando

Grave no momento em que a decisão fecha, sem acumular para o fim.

- **Termo novo ou alterado:** uma linha na tabela de `docs/GLOSSARY.md`, no formato das colunas de lá. Ele entra como proposta e vale com a aprovação do fundador no pull request. O glossário guarda o que o conceito **é**; regra, fluxo e detalhe de implementação ficam fora dele.
- **ADR:** toda decisão de arquitetura nova vira ADR (`AGENTS.md`), no formato de `docs/adr/0000-modelo.md`, com `Status: proposta` e o próximo número do índice, no mesmo pull request que aplica a decisão (`docs/adr/README.md`). Decisão de arquitetura é sobre como o código é construído: estrutura, tecnologia, fronteira entre partes, contrato. Decisão de produto (o que a pessoa vê, pode ou paga) não é ADR, e detalhe de implementação que o código já mostra também não.
- **Todo o resto** (regras, comportamentos, limites, o que fica fora) vai para o resumo do fim, que alimenta a issue.

Os arquivos ficam na branch em que você está trabalhando; se não houver uma, diga ao fundador o que será gravado e grave junto com a issue.

## Quando termina

A entrevista termina quando a fronteira está vazia: todos os ramos visitados, nada assumido em silêncio. Então:

1. Mostre o **resumo**: cada decisão em uma linha, agrupadas por assunto, mais o que ficou **fora do escopo** e o que ficou **em aberto** (com quem decide e quando).
2. Pergunte se o entendimento está completo. Só com o "sim" do fundador a entrevista acabou.
3. Ofereça o próximo passo: escrever a issue (ou as issues) a partir do resumo.

Se a árvore não para de crescer (dezenas de rodadas, ramos que se multiplicam), o assunto é grande demais para uma issue. Diga isso e proponha dividir: um épico com as partes, cada parte com a sua entrevista.

## Armadilhas

- 2026-10-14 — Perguntar ao fundador o que o código responde ("vocês já usam SSE?") → ele perde tempo e desconfia da leitura → descubra antes e transforme em contexto da pergunta.
- 2026-10-14 — Pôr na mesma rodada uma pergunta que depende de outra ainda aberta → a resposta da segunda vem baseada num chute → deixe-a para a rodada seguinte.
- 2026-10-14 — Responder a própria pergunta e seguir → a decisão do fundador vira premissa do agente → pergunte e espere.
- 2026-10-14 — Pergunta sem recomendação, ou com recomendação sem motivo → o fundador tem de pensar as opções do zero → recomende sempre, com o porquê.
- 2026-10-14 — Usar o glossário como rascunho da spec → a tabela incha e perde o papel de dicionário → só o que o conceito é.
- 2026-10-14 — ADR para detalhe de implementação ou para regra de produto → o índice enche de ruído e a regra de produto fica escondida num documento de engenharia → ADR só para decisão de arquitetura; produto vai para o resumo e para a issue.
- 2026-10-14 — Começar a escrever a issue antes do "sim" do fundador → a issue carrega o que ele não decidiu → feche a entrevista primeiro.

## Checklist

- [ ] Cada rodada trouxe só perguntas da fronteira, numeradas, cada uma com a recomendação e o motivo.
- [ ] Nenhuma pergunta foi sobre um fato que eu podia descobrir.
- [ ] Nenhuma decisão do fundador foi tomada por mim; regra de produto foi perguntada.
- [ ] Termos conflitantes ou vagos foram contestados; o que mudou está em `docs/GLOSSARY.md` como proposta.
- [ ] Cada decisão de arquitetura nova tem ADR no formato do modelo, com `Status: proposta`; decisão de produto não virou ADR.
- [ ] O resumo tem decisões, fora do escopo e em aberto, e o fundador confirmou o entendimento.

## Referências

- Adaptada de `grilling` e `domain-modeling`, de Matt Pocock (github.com/mattpocock/skills, commit `49dd158`, lido em 2026-10-14), sob a licença MIT reproduzida em [`references/LICENSE.md`](references/LICENSE.md). Mudou para o Ágora: glossário em tabela com termo novo como proposta; ADR para toda decisão de arquitetura, no modelo do repositório, no lugar do filtro de três condições da origem; regra de produto sempre perguntada; ADR aceita como regra.
