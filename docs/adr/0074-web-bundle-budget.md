# ADR-0074: O build da web tem orçamento de JavaScript imposto no verify

Status: proposta
Data: 2026-10-28
Origem: #458, épico #449

## Contexto

O aviso de tamanho do Vite não impedia regressões. Depois do splitting (#492), a entrada mede cerca de 487 KB minificados e 142 KB gzip; o épico fixa 180 KB gzip para a entrada e 500 KB minificados por chunk. A leitura do `.env` já foi corrigida (#487), mas um build com React de desenvolvimento precisa continuar sendo recusado. Esta decisão acrescenta uma verificação à lista do ADR-0015, sem alterar as telas.

## Decisão

- `bun run check:bundle` gera um build novo da web com `NODE_ENV=production`, em diretório temporário exclusivo, e o remove no fim. Também aceita um diretório de build com `.vite/manifest.json` para diagnóstico.
- Os tetos em bytes ficam em `apps/web/bundle-budget.json`: 180.000 gzip para cada entrada com seus imports estáticos transitivos, 180.000 gzip por chunk e 500.000 minificados por chunk. Imports compartilhados são contados uma vez por entrada; imports dinâmicos ficam fora da carga inicial. kB significa 1.000 bytes.
- O gzip é calculado por arquivo com `node:zlib` no nível padrão (6), somando os arquivos da carga inicial como transferências separadas. Não se soma CSS, fonte, imagem nem source map ao orçamento de JavaScript. Não se usa a estimativa de tamanho comprimido do log do Vite.
- Todo chunk JavaScript do manifest é conferido, inclusive lazy. A marca `Download the React DevTools` recusa React de desenvolvimento. Manifest sem entrada falha; manifest ausente, ilegível ou com import ausente também impede sucesso.
- A falha informa o nome do chunk, o tamanho e o teto, com orientação para dividir por rota, mover import pesado para lazy e consultar o relatório de chunks; React de desenvolvimento tem mensagem própria. O check roda no `verify` e no job de verificação do CI. O aviso minificado do Vite usa o mesmo teto versionado.
- **Exceção nomeada para o chunk sob demanda `livekit-client` (#1215, 2026-11-22).** O `livekit-client`, dependência obrigatória do `@livekit/components-react` que a call interna usa ([ADR-0138](0138-call-interna-na-room-por-livekit.md)), é um módulo único de 1,4 MB que minifica para 532,31 kB e não pode ser dividido. Ele fica num chunk próprio (`codeSplitting` no `vite.config.ts`), baixado só quando alguém entra numa call. `onDemandChunkBytes` em `bundle-budget.json` dá a esse chunk, pelo nome, o teto de 560.000 minificados; o de gzip continua 180.000 (ele mede 137,10 kB). A exceção só vale enquanto nenhuma entrada o importa estaticamente: se ele entrar na carga inicial, o check falha. Medida pelo `bun run check:bundle`: antes, o chunk da call tinha 581,73 kB minificados (o LiveKit junto com os componentes) e a carga inicial, 126,32 kB gzip; depois, `livekit-client` com 532,31 kB, `livekit-call-audio` com 49,25 kB e a carga inicial inalterada, 126,32 kB gzip. Decisão do orquestrador por delegação do fundador, revisável por ele; não muda o teto dos outros chunks nem as metas do épico #449.
- Mudar um teto exige pull request com medida anterior e posterior pelo mesmo comando, motivo, impacto nas metas do épico e aprovação do fundador. Não se eleva o teto só para desbloquear um build.

## Alternativas rejeitadas

- **Só o aviso do Vite:** não falha e não considera a carga inicial transitiva nem gzip.
- **Medir só o arquivo de entrada:** mover um import para um chunk compartilhado contornaria a trava.
- **Confiar no `dist` existente:** pode medir saída antiga, de desenvolvimento ou de outro comando.
- **Adicionar uma biblioteca de orçamento:** o manifest do Vite e o gzip do Node bastam, sem dependência nova.
- **Travar LCP e INP aqui:** ruído de CPU e rede exige o roteiro de medição da #456.

## Consequências

O build pode falhar por regressão antes silenciosa. O `verify` faz um build adicional curto, separado do build dos pacotes. Há margem de aproximadamente 38 KB gzip na carga inicial, mas só 13 KB no maior chunk minificado. A margem minificada de 2,7% é intencional: 500 KB é a meta explícita do épico #449, e elevá-la para cerca de 536 KB só para obter 10% adiaria o próximo splitting e relaxaria essa meta sem ganho medido. Novos imports devem respeitar ambos os tetos; o próximo crescimento pode exigir outro corte por rota ou import lazy. A imagem continua comprimindo assets no build com gzip nível 9 (#491), independentemente da medida conservadora deste check.

## Como é conferido

- `scripts/check-bundle.test.mjs`: fixtures abaixo e acima dos tetos, grafo estático com ciclo e import duplicado, chunk lazy, marca de desenvolvimento, ausência de entrada, status de saída da CLI e build real.
- `bun run check:bundle`, `bun run verify` e o passo `Production web bundle budgets` no CI.
- `scripts/smoke-images.sh`: a análise de `nginx -T` expande includes e seleciona o location exato ou o prefixo mais longo de `/api/realtime`, que deve conter `proxy_buffering off`. Routing com regex ou locations aninhados exige ampliar a análise e falha de modo conservador. Um `off` somente na Library não satisfaz a checagem. O SSE também entrega seu evento sem gzip; conferir só o evento pequeno não detecta toda remoção de buffering (#491).

## Quando rever

- Mudar o modo de compressão, o formato do manifest ou a marca de React de desenvolvimento numa atualização.
- Uma necessidade de produto exceder os tetos mesmo com splitting, com medidas e aprovação do fundador.
- O build adicional levar mais de 10 segundos de forma recorrente no CI.

## Em linguagem simples

O teste automático recusa uma entrada pesada demais e impede usar, sem perceber, a versão de desenvolvimento do React. O limite fica escrito num arquivo e só muda com justificativa e aprovação. Isso custa um build curto extra e preserva os ganhos de carregamento sem mudar a aparência das telas.
