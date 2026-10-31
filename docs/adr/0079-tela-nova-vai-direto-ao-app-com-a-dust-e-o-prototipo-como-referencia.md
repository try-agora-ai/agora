# ADR-0079: Na v1 interna, a tela nova vai direto ao app, com a Dust e o protótipo como referência, sem aprovação prévia no protótipo

Status: aceita (fundador, 2026-10-31)
Data: 2026-10-31
Origem: decisão do fundador de 2026-10-31, durante a revisão das jornadas contra a Dust. Suspende o passo de aprovação do ADR-0065.

## Contexto

O ADR-0065 pôs a aprovação da tela antes do código: a tela nasce no `agora-design-system`, o fundador navega e aprova no pull request do protótipo, e só então a web a implementa. Na v1 interna, o time vai usar o Ágora no dia a dia e iterar rápido no staging, copiando os padrões de UX da Dust. Esse passo prévio estava travando as entregas, e o worker do protótipo chegou a parar uma noite inteira esperando aprovação. O fundador pediu: "nada precisa parar no protótipo, pode tudo subir para staging direto, sem retrabalho".

## Decisão

- A issue que cria ou muda uma tela vai direto a um implementador do app. Não existe mais issue de design `needs: design` nem pull request no protótipo como pré-requisito.
- **Referência da tela:** a Dust, pelo padrão de UX capturado por jornada, e as telas que já existem no protótipo, quando houver. A descrição do pull request diz qual referência seguiu e mostra a captura do app.
- **Iteração no app:** o fundador avalia no staging, e o ajuste vira a próxima issue.
- **Regras que continuam:** tokens e escala tipográfica (`bun run check:tokens`), os nomes do glossário, as regras de diálogo, Sheet e página do `docs/DESIGN.md` e a acessibilidade.
- **Duração:** vale para a v1 interna. Voltar a aprovar antes do código pede um ADR novo.

## Alternativas rejeitadas

- **Manter o protótipo com o orquestrador aprovando em nome do fundador:** o passo continua existindo, custa uma rodada inteira por tela e travou por causa do próprio ambiente do protótipo.
- **Aprovar só as telas grandes no protótipo:** a fronteira entre grande e pequena viraria discussão em cada issue.

## Consequências

- Mais rápido: a tela sai junto com o servidor, no mesmo pull request ou na issue seguinte.
- Mais difícil: a coerência visual entre as telas passa a depender da revisão do pull request e das iterações no staging. O protótipo deixa de ser a fonte da verdade da tela e vira referência.
