# ADR-0111: A memória pessoal do Metis só nasce do clique do dono num cartão, só o dono a lê e ela nunca entra numa Room

Status: proposta (#983); regras de produto D8, D9 e D10 do épico #982 aceitas pelo fundador em 2026-11-07
Data: 2026-11-07
Origem: #983, épico #982 (a fatia #991 aplica), sobre `discovery-room-memory.md` (2026-11-07). Aplica o ADR-0083 ("sugere, nunca grava") e o ADR-0110; preenche uma lacuna do ADR-0086 (conversa pessoal apagada).

## Contexto

O fundador quer que o Metis lembre o que a pessoa pediu para ele lembrar (preferências de trabalho, o contexto dela, decisões que ela quer guardar), com os mesmos portões contra poluição da memória da Room, e que isso nunca vaze para uma Room. O ADR-0083 diz que o Metis sugere e nunca grava. O ADR-0086 apaga os eventos da conversa pessoal apagada, mas não diz o que acontece com o que foi lembrado a partir dela.

## Decisão

- **Mesma tabela, outro escopo.** A memória pessoal é `memory_item` com `scope = 'personal'`, `owner_user_id` = a pessoa e sem Room (ADR-0110). Valem o modelo bi-temporal, a substituição, os estados, o ciclo de vida, os eventos só com ids no log da conversa pessoal e o Delete permanently como `UPDATE` que esvazia a cadeia.
- **Só o dono.** Só o dono lê, confirma, esquece e apaga, enquanto membro ativo do workspace. Qualquer outra pessoa, inclusive o Owner, recebe 404, como na conversa pessoal (ADR-0086). A leitura do Owner (ADR-0031) não a alcança.
- **Cartão, nunca gravação automática (D8).** O Metis propõe com `propose_memory` na conversa pessoal, e o item só passa a `active` quando o dono clica Remember (ou Edit) no cartão; a pessoa também pode marcar uma mensagem dela com "Remember". Gravar sozinho com desfazer foi recusado: contradiz o ADR-0083. Nenhuma extração em segundo plano.
- **O que entra.** `preference` (só no escopo pessoal), `fact`, `decision` e `commitment`, com as fontes na conversa pessoal do dono. Conteúdo de Room não é copiado para a memória pessoal: o que o Metis sabe das Rooms ele lê na hora, pelo ADR-0112.
- **Portões.** Os do ADR-0110, com o dono no lugar da Room: 1 proposta por run, 3 cartões pendentes por pessoa, **100 itens ativos por pessoa**, tamanhos, dedupe exato e por semelhança, e o filtro de dado sensível ampliado (saúde, documento, salário).
- **Nunca entra numa Room.** Nenhum caminho automático leva memória pessoal a uma Room:
  - o run de agent numa Room nunca a recebe (o G1 recusa, ADR-0112);
  - `recall_memory` pessoal só existe para o Metis na conversa do dono;
  - os agents usados no chat pessoal não a recebem;
  - o rascunho para a Room não cita item pessoal.

  O que a pessoa escrever por conta própria numa Room é mensagem dela.
- **Leitura no run do Metis.** Um índice curto dos itens ativos do dono na posição estável do prompt e a tool `recall_memory`, com citação; a origem no contexto é `personal_memory` (ADR-0112).
- **Apagar a conversa pessoal (D9, lacuna do ADR-0086).** Apagar a conversa não apaga sozinho a memória que veio dela: a memória é da pessoa, não da conversa. A confirmação de "Delete" avisa quantos itens vieram dali e oferece apagá-los junto. Se a pessoa aceita, cada cadeia é esvaziada pelo Delete permanently (`UPDATE`, ADR-0110), na transação que marca a conversa apagada; os itens não entram no caminho de exclusão física do ADR-0086, que continua só para eventos, runs e anexos. Se recusa, os itens ficam e a fonte aparece como "deleted conversation".
- **Retenção.** Fica enquanto o dono não a esquece nem apaga, como a conversa pessoal. Ninguém a lê enquanto a pessoa não for membro ativo do workspace.
- **Observabilidade (ADR-0014).** As métricas do ADR-0110 com `scope = personal`, sem texto nem id de pessoa como atributo.

## Alternativas rejeitadas

- **Gravar com desfazer:** mais rápido para a pessoa, mas é o Metis gravando sozinho, contra o ADR-0083, e enche a memória de itens que ninguém escolheu.
- **Apagar sempre a memória junto com a conversa:** a pessoa perderia preferências que pediu para guardar só porque limpou uma conversa antiga.
- **Nunca oferecer apagar junto:** a pessoa que apaga a conversa por privacidade ficaria com cópias dela sem saber.
- **Copiar decisões das Rooms para a memória pessoal:** a cópia sobreviveria à saída da Room e vazaria o que a pessoa deixou de poder ler; a leitura na hora (ADR-0112) não.
- **Uma tabela só para a memória pessoal:** duplicaria portões, ciclo de vida e exclusão sem diferença de regra além do dono.

## Consequências

- O Metis lembra preferências e contexto entre conversas sem que a pessoa repita.
- A confirmação de apagar a conversa ganha uma contagem e uma escolha.
- Proibido: item pessoal no contexto de qualquer run que não seja o do Metis na conversa do dono; leitura por outra pessoa; gravação sem o clique do dono.

## Como é conferido

Ainda não está no código; entra na #991, com testes de integração: item pessoal recusado no run de agent numa Room em que o dono está; outra pessoa e o Owner recebem 404; apagar a conversa com e sem apagar a memória. A eval noturna (#985) tem o canário pessoal → Room, que bloqueia a release com uma falha.

## Quando rever

Se a taxa de aceite dos cartões pessoais ficar abaixo de 0,4, se as pessoas baterem no teto de 100, ou se o fundador quiser gravar com desfazer (pede emendar o ADR-0083).

## Em linguagem simples

O Metis pode guardar coisas que você pediu para ele lembrar, como "prefiro respostas curtas" ou "cuido das vendas do Sul". Ele sempre pergunta antes, num cartão, e só guarda se você clicar. Só você vê essa memória, nem o dono do workspace, e ela nunca aparece numa Room. Se você apagar uma conversa, o Ágora pergunta se quer apagar também o que foi lembrado a partir dela.
