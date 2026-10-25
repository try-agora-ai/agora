# ADR-0062: A mensagem leva o `seq` da leitura da Room em que foi escrita, e a escrita a recusa se o autor foi suspenso depois dele

Status: proposta
Data: 2026-10-24
Origem: #365 (a 4ª rodada da revisão do #364, #310). Aplica o épico #3 (P5) e o ADR-0010. Emenda o ADR-0054.

## Contexto

A web guarda no outbox o que a pessoa escreveu e a Room ainda não guardou (#13), e o #310 descarta esse texto quando ela perde o acesso: pelo fim do stream com `suspended`, pela lista e pelo 404 de um envio, só até o período de acesso do texto recusado. Numa ordem rara (a Room reaberta com acesso e o histórico pendente, o texto B escrito, o grant retirado e devolvido antes de o histórico e o 404 de um envio antigo chegarem), nada que chega à aba distingue B, escrito antes da suspensão, de um texto escrito depois do retorno: o histórico e o 404 chegam iguais nos dois casos. B era enviado depois do retorno.

## Decisão

- **O texto escrito antes de uma suspensão não é enviado depois dela**, mesmo escrito e enviado com acesso. A regra do #310 ("a Room que perde o acesso esquece o que tinha na memória") vale em qualquer ordem de chegada das respostas.
- **Quem decide é a escrita, no servidor.** `GET /rooms/:roomId` traz `lastSeq`, lido na mesma consulta que a participação da pessoa (`findRoomWithMembership`): se ela estava ativa, toda suspensão dela que essa leitura não viu tem `seq` maior. `POST /rooms/:roomId/messages` aceita `openedAtSeq`, o `lastSeq` da leitura que abriu a vista em que o texto foi escrito. Sob a trava da Room, no passo `change` do `appendEvent`, um `member.suspended` do autor nessa Room com `seq` maior que `openedAtSeq` recusa a mensagem com 409 `suspended_since_opened`. A recusa vem antes da conferência das menções e de qualquer escrita.
- **A web manda o `seq` da abertura em que o texto foi escrito, não o da abertura atual.** O outbox guarda, por mensagem, o período de acesso e o `openedAtSeq` dele; ao receber `suspended_since_opened`, descarta a mensagem e as do mesmo período ou de antes, como já faz com o 404 (#310). Uma releitura da Room com a vista aberta não muda o `openedAtSeq` do período. Se a mensagem recusada é do período atual, a vista aberta relê a Room na hora e abre um período novo: o que a pessoa escreve depois do 409 sai com o `lastSeq` dessa releitura, e o envio espera por ela; uma releitura que falha pela rede ou pela API é pedida de novo pelo próximo envio, e uma com 404 descarta o que foi escrito no período que ela abriu e antes dele e encerra a Room, como o 404 de um envio.
- **Toda resposta age só sobre a abertura em que foi pedida.** O envio, a releitura e o histórico levam o período em que saíram; uma resposta que chega depois de a Room abrir de novo descarta, no máximo, o que foi escrito até esse período, nunca o que foi escrito na abertura atual, e só encerra a Room se a vista que a pediu ainda está aberta (2ª rodada da revisão do #378).
- **Sem `openedAtSeq`, nada muda**: a escrita é aceita como antes. É o caso da web publicada antes desta decisão e de quem escreve fora da web.
- **`openedAtSeq` não é fronteira de segurança.** Ele existe para o cliente honesto não reenviar um rascunho de antes da suspensão; quem forja o número só envia o próprio texto enquanto tem acesso à Room, porque a participação ativa continua conferida em todo envio (`room-suspension.routes.int.test.ts` › "a suspended member who sends any openedAtSeq gets 404, and nothing is stored").

## Alternativas rejeitadas

- **Manter o texto, porque foi escrito e enviado com acesso:** nada vaza, mas o texto entraria na Room depois de uma suspensão que a pessoa nem viu, e a regra do #310 teria uma exceção que depende da ordem da rede.
- **Resolver só na web, pelo histórico:** o `member.suspended` da pessoa aparece no histórico nos dois roteiros (B escrito antes da suspensão e B escrito depois do retorno); sem saber em que ponto do log a vista abriu, a aba não distingue um do outro. E o 404 do envio antigo pode chegar antes do histórico, com B enviado em seguida.
- **Desabilitar o compositor até o histórico responder:** fecha este roteiro, mas não o texto que fica parado sem rede durante a suspensão e o retorno e sai depois, nem a 3ª rodada do #364, que pediu o compositor pronto assim que a Room é legível.
- **Responder 404, como a um não membro:** a pessoa lê a Room de novo; um 404 diria que ela não existe para quem a vê.
- **Uma coluna de "época de acesso" em `room_member`:** pediria migration para guardar o que o log já tem; a consulta ao log é limitada à Room e aos `seq` depois da abertura.

## Consequências

- Mais fácil: a regra vale para toda ordem de respostas e para o texto parado sem rede, porque a escrita confere o log sob a trava da Room, onde a suspensão também é escrita (ADR-0054).
- Mais difícil: cada envio com `openedAtSeq` faz uma leitura a mais no log da Room, dentro da transação do `appendEvent`.
- A remoção da Room seguida de nova adição não entra na regra: a pessoa removida volta por outra participação, e o texto antigo dela já é descartado pelo 404 enquanto está fora.
- Fica aberto um caso mais raro: uma segunda suspensão e um segundo retorno entre o 409 e a resposta da releitura, com a mensagem escrita nesse meio. Ela sai com o `lastSeq` de depois do segundo retorno.
- Proibido: a web enviar o `lastSeq` da abertura atual para um texto escrito numa abertura anterior.

## Como é conferido

- `apps/api/src/routes/room-suspension.routes.int.test.ts` › "a message written in an opening read before the author's suspension is refused after the return" (a recusa com o `seq` de antes da suspensão; a aceitação com o de depois do retorno e sem `openedAtSeq`) e "only the author's own suspension in that Room refuses a message written in an opening read before it" (outro membro, outra Room).
- `apps/api/src/routes/room-suspension.routes.int.test.ts` › "a suspended member who sends any openedAtSeq gets 404, and nothing is stored": um número forjado (999999, 0 ou nenhum) não dá acesso a quem está suspenso.
- `apps/web/src/screens/Work.test.tsx` › "a message written before a suspension is never sent after it, in the order …": o roteiro da 4ª rodada do #364, nas ordens histórico → 404, 404 → histórico e histórico → nova abertura → 404.
- `apps/web/src/screens/Work.test.tsx` › "after a message written before a suspension is refused (…), and the Room's reading … (…), one written after the return is sent": tabela com as ordens histórico → 404 e 404 → histórico antes do 409, e, depois dele, a releitura que responde, a que falha uma vez (503) e a que responde 404 só depois de a Room abrir de novo, nas seis ordens entre esse 404, o histórico da nova abertura e a resposta ao envio. A mensagem escrita depois do retorno sai com `openedAtSeq: 5` e fica (1ª e 2ª rodadas da revisão do #378).
- `apps/web/src/screens/Work.test.tsx` › "a 404 to the Room's reading after a refusal drops what was written waiting for it, and it does not show again": a releitura com 404, ainda da abertura atual, descarta o que esperava por ela.

## Quando rever

Quando outra perda de acesso além da suspensão (remoção e nova adição, saída do workspace e volta) precisar da mesma garantia, ou quando a leitura do log no envio aparecer na latência do `appendEvent`.

## Em linguagem simples

Se alguém escreve numa Room, perde o acesso e o recupera antes de a mensagem sair do navegador, essa mensagem não é mais publicada: o navegador diz ao servidor em que momento da conversa ela foi escrita, e o servidor confere se a pessoa foi suspensa depois disso. O custo é uma consulta a mais em cada mensagem; o risco é perder um texto que a pessoa escreveu com acesso, o que a regra do produto já aceita para tudo o que foi escrito antes de uma suspensão.
