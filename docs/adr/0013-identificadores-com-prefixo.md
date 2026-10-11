# ADR-0013: Identificadores têm prefixo legível na borda e formato ordenado pelo tempo no banco

Status: aceita
Data: 2026-10-11
Origem: decisão do fundador sobre padrões de engenharia. Ainda sem issue de implementação.

## Contexto

Um identificador solto, como um UUID, não diz do que é. Num log, numa URL ou no código escrito por um agente, é fácil passar o id de um run onde se esperava o de uma Room, e nada acusa. No banco, um id aleatório espalha as gravações pelo índice; um id ordenado pelo tempo mantém as linhas novas juntas.

## Decisão

- Na API, nos endereços e nos logs, todo id de entidade leva um prefixo que diz o tipo: `room_…`, `run_…`, `agent_…`, `user_…`.
- No banco, o id é guardado sem prefixo, num formato ordenado pelo tempo (UUID versão 7).
- A conversão entre as duas formas acontece num lugar só, em `packages/contracts`, junto da lista de prefixos.
- Entidade nova ganha prefixo próprio, acrescentado a essa lista no pull request que a cria.
- A API recusa um id com o prefixo errado para o lugar em que foi usado.
- O id não é segredo: ele embute o instante de criação. Convite e link de compartilhamento usam um valor aleatório separado.
- Não são ids de entidade e ficam como estão: o `event_id` gerado pelo cliente para idempotência e o id de requisição (`x-request-id`).

## Alternativas rejeitadas

- **UUID sem prefixo em todo lugar:** é o estado atual; não distingue um tipo de outro.
- **Prefixo guardado no banco, em coluna de texto:** ocupa mais espaço e perde o tipo `uuid` e as chaves estrangeiras baratas.
- **Inteiro sequencial:** revela volume, é adivinhável e não pode ser gerado fora do banco.
- **UUID aleatório (versão 4) no banco:** espalha as inserções pelo índice.

## Consequências

- Um id errado é reconhecido à primeira vista por uma pessoa e recusado pela API.
- Todo ponto de entrada e de saída passa pela conversão; esquecer um deixa vazar o formato do banco.
- O instante de criação fica visível para quem tem o id.
- A codificação do valor depois do prefixo (UUID por extenso ou uma forma compacta) é escolhida no pull request que implementar, e registrada num ADR se houver mais de um caminho razoável.

## Como é conferido

- **Ainda não implementado.** Não há tabela de domínio, nem lista de prefixos, nem conversão em `packages/contracts`. O único id que existe hoje é o de requisição, um UUID sem prefixo, que está fora desta regra.
- Falta abrir a issue. A implementação precisa entrar antes da primeira tabela de domínio (#9), para nenhum id nascer no formato antigo.
- Quando entrar: teste de unidade da conversão (ida e volta, prefixo errado recusado) e um teste que lê o schema Drizzle e exige que toda chave primária use o tipo de id do projeto.

## Quando rever

Se o instante embutido no id virar problema de privacidade para algum tipo de entidade, ou quando houver API pública, que congela o formato.

## Em linguagem simples

Todo código de identificação passa a começar com uma palavra que diz do que ele é: `room_` para uma Room, `run_` para um pedido a um agent. Assim, pessoas e agentes não confundem uma coisa com outra ao ler um endereço ou um registro. O custo é pequeno e único, se for feito antes das primeiras tabelas. O risco é fazer depois: aí seria preciso converter o que já existir.
