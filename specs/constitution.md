# Constituição do projeto

Regras que valem para todo o trabalho neste repositório. Toda spec, plano e implementação devem respeitá-las.

Mantenha este arquivo curto: registre apenas o que um agente não conseguiria deduzir lendo o código.

## Produto

Planning poker web, projeto pessoal de aprendizagem. Os times estimam entregas em salas próprias, identificadas por um código de 6 caracteres e um link compartilhável, sem cadastro. As cartas seguem Fibonacci com a analogia de veículos (de skate a avião).

O app roda nos planos gratuitos da Vercel (Hobby) e do Upstash. Estourar um limite da Vercel pausa o projeto até o fim do ciclo; no Upstash, o limite que pesa é o de 500 mil comandos por mês. Toda mudança deve manter o custo por pessoa na mesa baixo (ver `changes/001-free-tier-vercel`).

## Stack

- Next.js 16 (App Router), React 19 e TypeScript.
- Material UI 9 com Emotion; SWR no cliente.
- Upstash Redis para o estado das salas, com deploy na Vercel: funções em `gru1` (São Paulo), Fluid compute e um cron diário (`vercel.json`).
- KLIPY para os GIFs exibidos ao revelar os votos.
- Vitest e Playwright para os testes.

## Arquitetura

- `src/app`: páginas e rotas de API (`/api/rooms`, `/api/rooms/[code]`, `/api/keepalive`). A página da sala é estática: `/sala/<código>` é reescrito para `/sala` em `next.config.ts`.
- `src/components`: interface. `src/lib`: regras, persistência e integrações. `src/styles/tokens.css`: tokens visuais.
- A sincronização é por polling (1,5 s; 5 s com a sala quieta), sem conexão persistente com o servidor.
- A leitura da sala (GET) é pública, igual para todos e fica 1 s no cache da CDN. O que só a pessoa sabe (`selfId`, `seated`, `myVote`) vem só nas respostas das ações (POST).
- O campo `ver` sobe a cada escrita que muda a mesa. A tela descarta leituras com versão menor que a que já tem, então uma leitura do cache nunca desfaz uma ação.
- Cada sala é um único hash no Redis, para que cada leitura custe um comando.
- O Upstash cobra cada `redis.call` dentro dos scripts, além do próprio EVAL. O custo de cada operação tem orçamento testado em `route.test.ts` ("custo no Upstash").
- Toda regra que depende do estado atual é atômica, em script Lua: ler e depois escrever perde corridas entre instâncias.
- `getAll` nunca escreve e nenhuma operação recria uma sala expirada.
- O armazenamento em memória serve apenas para desenvolvimento local. Na Vercel sem Redis, a API responde 503 em vez de parecer funcionar.

## Padrões de código

- Textos de interface, mensagens de erro, comentários e commits são em português do Brasil. Identificadores são em inglês.
- Commits têm o título no presente da terceira pessoa ("Corrige...", "Adiciona...") e o corpo explica o motivo da mudança.
- Importe de `src` pelo alias `@/`.
- Nos estilos de componente, use as variáveis `--sp-*` de `src/styles/tokens.css`. Os hex de `src/theme.ts` existem só porque a paleta do MUI os exige e devem espelhar os tokens.
- Regras visuais: tema sempre escuro, elevação por borda de 1 px e nunca por sombra, uma família de cor por tela, sem cores funcionais (o nível do resultado é indicado por ícone e título) e texto branco dentro dos cartões.

## Testes e qualidade

Uma mudança só é aceita com as três verificações abaixo passando. O repositório não tem CI, então elas são executadas localmente:

- `npm run lint`: checagem de tipos com `tsc --noEmit`. Não há ESLint.
- `npm test`: regras e API com Vitest. O cliente Upstash é o real e os scripts Lua são executados de verdade em `test/fake-upstash.mjs`.
- `npm run build && npm run test:e2e`: navegador com várias pessoas na mesa. O teste roda sobre o build, então refaça-o antes.

O teste de carga é opcional: `node test/load.mjs <url> <pessoas> <segundos>`.

Cada teste cria a própria sala, para poder rodar contra uma URL em uso.

## Restrições

- O `pid` é o segredo de cada navegador e nunca sai do servidor: a mesa só recebe o id público derivado.
- Revelar e limpar são exclusivos do admin da sala, e o servidor valida isso. O cargo passa a quem entrou primeiro quando o admin sai (ver `domains/salas`).
- O valor de um voto só é enviado aos demais participantes depois da revelação.
- A busca de GIFs sai do navegador, por exigência dos termos do KLIPY, por isso `KLYPY_KEY` fica no bundle do cliente.
- O servidor guarda apenas a URL do GIF, nunca a mídia, e aceita somente URLs de `static*.klipy.com`.
- O filtro de conteúdo do KLIPY é o mais restrito (`content_filter=high`).
- O Redis fica na região das funções (Upstash em `sa-east-1`) e sem réplicas de leitura, que podem devolver dados atrasados. O único atraso aceito é o de até 1 s do cache da CDN na leitura pública, coberto por `ver`.
- Só a leitura pública com sucesso vai para o cache da CDN. Os erros do GET saem com `Cache-Control: no-store`, e as respostas das ações, as únicas com estado próprio de alguém, são POST, que a CDN nunca guarda.

## Questões em aberto

Nenhuma no momento.
