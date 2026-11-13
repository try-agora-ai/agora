# Convites de agenda por e-mail (#1043, F8)

Cada agent tem um endereço de convite, `<nome>-<12 dígitos do id>@agents.tryagora.ai`. Convidado no Google Calendar, o agent recebe o e-mail do convite. A Cloudflare entrega esse e-mail a este Email Worker, que tira dele o `.ics` e o manda, assinado, para `POST /internal/calendar/invites` da API.

## Como ligar (passo manual, com o ok do fundador)

1. No painel da Cloudflare, em `tryagora.ai` → Email → Email Routing, habilite o roteamento para o subdomínio `agents.tryagora.ai`. A Cloudflare cria os registros MX e SPF.
2. Publique o worker com `wrangler deploy`, nesta pasta. Antes, ajuste `AGORA_API_URL` no `wrangler.toml`.
3. Gere um segredo com `openssl rand -hex 32` e grave-o:
   - no worker, com `wrangler secret put CALENDAR_INVITE_SECRET`;
   - na API, como `CALENDAR_INVITE_SECRET`, junto com `CALENDAR_INVITE_DOMAIN=agents.tryagora.ai`.
4. Em Email Routing → Routing rules, crie a regra *catch-all* de `agents.tryagora.ai` com a ação "Send to a Worker" → `agora-calendar-invites`.

## Testar sem e-mail

Com o `bun run dev` no ar, mande um convite assinado direto para a API local:

```
bun run calls:invite <endereço do agent> <link do Meet> <minutos a partir de agora> <e-mail do organizador>
```

Acrescente `cancel` no fim, com `INVITE_UID=<uid>`, para cancelar.
