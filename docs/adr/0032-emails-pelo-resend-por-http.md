# ADR-0032: Os emails saem pelo Resend, chamado por HTTP atrás da porta Mailer, e a produção não sobe sem a chave

Status: proposta
Data: 2026-10-16
Origem: #134

## Contexto

O convite para o workspace e o link de entrada por email passam pela porta `Mailer` (#10), que até aqui só tinha a implementação que registra no log. O fundador escolheu o Resend (2026-10-15) e verificou o domínio `tryagora.ai` nele. Em desenvolvimento e nos testes nenhuma chave real pode existir, e nenhum log pode levar destinatário, texto, token ou a chave (ADR-0014).

## Decisão

- `createResendMailer` (`packages/domain/src/adapters/resend/`) implementa a porta com um `POST https://api.resend.com/emails` por `fetch`, sem o SDK do Resend. Só esse arquivo conhece o Resend.
- A chamada tem prazo de 10 s. Uma recusa vira um erro com `code` `HTTP_<status>`; prazo esgotado, `TIMEOUT`; sem conexão, `UNREACHABLE`. A mensagem do Resend, que pode citar o endereço, não entra no erro.
- `sendEmail` registra `email sent` e `email send failed` só com o tipo do email e, na falha, o `errorCode`: são as fontes dos contadores de enviados e de falhas por motivo.
- A API lê `RESEND_API_KEY` e `RESEND_FROM` no `config.ts`. Com `NODE_ENV=production` (o padrão quando falta) ela recusa subir sem a chave; com a chave, recusa sem o remetente. Fora de produção, sem a chave, fica a implementação de log, e o convite devolve o link para copiar (#127).
- O `.env.example` traz `NODE_ENV=development`, para a máquina local continuar subindo sem chave.

## Alternativas rejeitadas

- **O SDK `resend`:** a chamada é um `POST` com quatro campos; o SDK traria uma dependência e os tipos dela para resolver isso.
- **Cair na implementação de log quando falta a chave em produção:** a API subiria sem conseguir mandar nenhum convite nem link de entrada, e só se perceberia quando alguém não recebesse o email.
- **Repetir o envio dentro do adaptador:** quem espera é a pessoa que convidou, e um convite que não saiu já devolve o link para copiar; uma nova tentativa automática ficaria para uma fila, se um dia houver.

## Consequências

- Trocar de provedor é escrever outra implementação da porta e mudar uma linha em `apps/api/src/deps.ts`.
- Todo ambiente com `NODE_ENV=production` (a imagem, o staging, o teste das imagens no CI) precisa das duas variáveis; o `scripts/smoke-images.sh` usa valores falsos, porque a API só chama o Resend ao enviar.
- O email sai durante a requisição do convite: um Resend lento segura a resposta por até 10 s.

## Como é conferido

- `resend-mailer.adapter.int.test.ts` (domain): o formato do pedido contra um Resend falso na borda de rede, as recusas, o prazo esgotado, a falta de conexão e as linhas de log sem endereço, texto, token nem chave.
- `config.unit.test.ts` e `production-guard.int.test.ts` (api): a configuração e o processo recusam produção sem `RESEND_API_KEY`, e a chave sem `RESEND_FROM`.

## Quando rever

Se o volume passar do plano contratado, se o Resend ficar fora com frequência que justifique uma fila com nova tentativa, ou se os emails precisarem de HTML (#123).

## Em linguagem simples

Os emails de convite e de entrada passam a sair de verdade, pelo Resend, do endereço `no-reply@tryagora.ai`. Na máquina de quem desenvolve nada é enviado, e o convite mostra o link para copiar. Em produção, o servidor se recusa a ligar sem a chave do Resend, para ninguém descobrir só depois que os convites não chegavam. O plano gratuito cobre 3.000 emails por mês (100 por dia); o Pro custa US$ 20 por mês para 50.000.
