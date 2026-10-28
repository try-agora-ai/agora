# #460 · Entrega da pintura da entrada

A forma aprovada continua sendo `Brand / Scene`, Layout=Top|Side, de
[`design/170-sign-in-brand`](../../../../design/170-sign-in-brand/README.md).
A mudança só afeta a entrega da imagem. Nenhuma classe, texto, cor, sombra,
posição ou recorte foi alterado.

## Reprodução

Na raiz do repositório:

```sh
bun run measure:web --profile mobile
node scripts/prove-entry-image.mjs
bun run --filter @agora/web test src/components/agora/scene.test.tsx
```

`measure:web` usa build de produção, gzip, Chromium, API falsa na borda,
390 × 844, DPR 1, slow 4G (150 ms, 1,6 Mbps), CPU 4× e mediana de cinco
execuções. O próprio comando limita a carga a metade dos núcleos e cada perfil
a cinco minutos; encerra navegador e servidor e remove o build temporário.
Os resultados brutos e a identificação do ambiente estão em
[`measurements.json`](measurements.json). A primeira passagem depois da mudança
teve outros testes desta sessão concorrendo pela CPU; ela foi preservada e
repetida sem esses testes.

| Passagem | LCP mobile da entrada (mediana de 5) |
| --- | ---: |
| Antes, `cfe3e84b` | 1.600 ms |
| Depois, primeira passagem | 2.084 ms |
| Depois, repetição sem outros testes desta sessão | 1.784 ms |

A repetição ficou 184 ms (11,5%) acima do antes, ainda dentro da meta de
2.500 ms do épico. Portanto, estas medidas **não demonstram melhora de LCP**.
A redução de bytes e a descoberta anterior ao JS estão comprovadas
separadamente; a máquina é compartilhada e a auditoria registra ruído de
aproximadamente ±30%. Não se atribui toda a diferença ao ruído nem se promete
ganho que a medição não mostrou.

O segundo comando faz asserções sobre o build entregue: só uma imagem pedida,
prioridade `High`, descoberta pelo parser e início anterior ao fim do JS de
entrada, nas duas larguras. Também segura todas as respostas de JS: a pintura
pequena termina de baixar enquanto `#root` ainda está vazio. Os números ficam
em [`delivery.json`](delivery.json). O comando usa as mesmas fixtures de API
do roteiro de performance; as capturas são do app real em produção com essa
API de medida, sem dados de pessoas.

## Variantes e nitidez

| Largura | Altura | Formato | Bytes |
| --- | --- | --- | ---: |
| 640 | 320 | WebP | 33.814 |
| 1200 | 600 | WebP | 102.342 |
| 1774 | 887 | WebP original, intacto | 181.966 |

As duas variantes vieram exclusivamente da original, por Pillow, com resize
Lanczos, quality=82 e method=6. A pequena reduz a transferência em 81,4%.

`sizes` considera o `object-cover`: a pintura 2:1 precisa cobrir uma faixa de
184 px no mobile ou a altura inteira do painel desktop. Por isso usa
`(min-width: 768px) max(50vw, 200vh), max(100vw, 368px)`, idêntico no HTML e no
componente. Só `50vw` no desktop escolheria uma imagem insuficiente para cobrir
900 px de altura. Em 1440 × 900, o navegador usa a original. Em DPR acima de 1,
ele pode escolher variantes maiores para preservar a nitidez.

## Fidelidade visual

| Largura | Antes | Depois |
| --- | --- | --- |
| 390 | ![Antes, 390](before-390.png) | ![Depois, 390](after-390.png) |
| 1440 | ![Antes, 1440](before-1440.png) | ![Depois, 1440](after-1440.png) |

O desktop é idêntico pixel a pixel. No mobile, a diferença fica exclusivamente
na faixa da pintura (390 × 184), por redimensionamento e compressão; o restante
da página é idêntico pixel a pixel. O recorte e a composição permanecem iguais.
O cálculo está em [`visual-comparison.json`](visual-comparison.json).

## Testes e mutações

Os dois testes anteriores foram preservados. Quatro testes novos cobrem
candidatos/larguras, área de cobertura, prioridade, decoding, carregamento,
preload correspondente e orçamento de 40.000 bytes. O teste dos candidatos
falhou inicialmente com `srcset=null`; o de prioridade com
`fetchpriority=null`; o de descoberta antecipada, sem o preload, com
`expected length 1, received 0`.

Cada uma das 12 mutações foi aplicada isoladamente e detectada por uma
asserção; todas foram desfeitas. A lista com o teste que detectou cada uma
está em [`mutations.json`](mutations.json).

## Limitações

O HTML é compartilhado pelas rotas da SPA: o preload também pode transferir a
pintura numa abertura a frio de uma rota autenticada. Não foi introduzida uma
segunda estratégia de HTML por rota nesta issue. Os números das outras
jornadas permanecem no resultado bruto para expor esse custo.

Sem alteração de dependência, schema, contrato, arte, arquitetura ou fluxo
de produto. Sem revisão independente solicitada, conforme a instrução desta
execução.
