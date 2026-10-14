# Issue tracker: GitHub

As skills instaladas (`to-spec`, `to-tickets`, `wayfinder` e as outras listadas em `skills-lock.json`) leem e publicam trabalho nas issues do GitHub deste repositório, pelo `gh`. A issue é a fonte da verdade do trabalho (`AGENTS.md`).

## Operações

- **Criar:** `gh issue create --title "..." --body-file <arquivo>`, com o corpo no modelo abaixo, os rótulos de `docs/agents/triage-labels.md` e o Milestone do épico.
- **Ler:** `gh issue view <n> --json number,title,body,labels,comments`.
- **Listar:** `gh issue list --state open --json number,title,labels`, com `--label` para filtrar.
- **Sub-issue de um épico:** `gh issue create --parent <épico> ...`, ou `gh issue edit <épico> --add-sub-issue <n>` depois.
- **Bloqueio:** `gh issue create --blocked-by <n>,<n> ...`, ou a dependência nativa pela API (`repos/<owner>/<repo>/issues/<n>/dependencies/blocked_by`, com o id de banco do bloqueador). Uma issue está livre quando todos os bloqueadores estão fechados.
- **Comentar e fechar:** `gh issue comment <n> --body-file <arquivo>`; `gh issue close <n> --comment "..."`. Uma issue fecha pelo `Closes #N` do pull request que entra em `development`, não à mão, salvo quando é descartada.

Pull requests não são fila de pedidos neste repositório.

## O que é publicado onde

- **Spec (`to-spec`):** é o corpo do **épico**, uma issue com o rótulo `type: epic`, nas seções Resultado, Demonstração, O que entra, O que não entra e Decisões já tomadas. Para trabalho que cabe numa issue só, não há spec.
- **Tickets (`to-tickets`):** uma issue por fatia, com `type: issue`, sub-issue do épico, bloqueios nativos em ordem de dependência, publicadas só depois do "sim" do fundador à quebra.
- **Mapa do `wayfinder`:** uma issue com `type: epic` e os tickets-pergunta como sub-issues.

## Modelo da issue

Toda issue de trabalho segue este corpo (o mesmo das issues já publicadas):

```markdown
**Épico:** #<n> · **Área:** <área> · **Modo:** afk | hitl · **Tamanho:** P | M | G
**Bloqueada por:** #<n>, ou nada

## Contexto
## Estado atual
## Estado desejado
## O que construir
## Critérios de aceite
- [ ] <um por linha; cada um diz o que o mostraria falso e falha no commit de partida>
- [ ] `pnpm verify` passa.
## Testes
## Observabilidade
## Fora do escopo
```

Sem caminho de arquivo nem trecho de código no que se espera do comportamento: eles envelhecem. Tipos, nomes de módulos e termos do glossário servem.
