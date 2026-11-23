# Avaliação da voz fala-a-fala (GPT-Live)

Harness do spike do #1043 (track C), trazido pela #1218 como a avaliação do [ADR-0139](../../docs/adr/0139-voz-fala-a-fala-da-call-com-delegacao-ao-run.md). Dirige uma sessão do GPT-Live com falas gravadas em pt-BR, no ritmo de um microfone real, e mede a vez de falar, a confirmação, a delegação e a interrupção. É código de investigação: a implementação de verdade é a porta `VoiceSession` em `apps/call-bridge`.

## Como rodar

Precisa de `OPENAI_API_KEY` no ambiente (cobra por minuto de sessão, US$ 0,05).

```sh
bun experiments/gpt-live/gen-audio.ts /tmp/gpt-live-audio          # gera as falas (PCM16 mono 24 kHz)
GATE=1 bun experiments/gpt-live/harness.ts group stub /tmp/gpt-live-audio /tmp/gpt-live-out
bun experiments/gpt-live/summarize.ts /tmp/gpt-live-out             # resume as rodadas
```

- Cenas: `smalltalk`, `delegate`, `interrupt`, `group`, `hard`.
- Backend: `stub` (resposta fixa em 1,5 s) ou `luna` (GPT-6 Luna `effort: none`, no lugar do Run).
- `GATE=1` liga o portão do ADR-0117 (`callsByName`): a voz só sai com a agent chamada pelo nome, como no bridge.
- `ACK_DELAY` muda a espera do modelo antes da confirmação (`CALL_VOICE_SESSION_ACK_DELAY_MS` no bridge).

## Limites (ADR-0139)

- Zero entrada audível indevida nas cenas `group` e `hard` (`suppressedSegments` mede o que o portão segurou).
- p95 da confirmação abaixo de 2 s do fim da fala.
- p95 da resposta delegada abaixo de 5 s, sem contar o Run.

`results.jsonl` tem as rodadas do spike (2026-11-14), com áudio sintético.
