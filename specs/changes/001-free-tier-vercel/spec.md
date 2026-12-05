# 001: Caber nos planos gratuitos da Vercel e do Upstash

**Status:** Implementada, aguardando validação na Vercel (cache da CDN e região).
**Aprovação:** pedida pelo dono do projeto em 05/12/2026.

## Por quê

O app roda no plano Hobby da Vercel e no plano gratuito do Upstash. Os limites mensais que importam são:

| Limite | Plano gratuito |
| --- | --- |
| Comandos no Upstash | 500 mil (cada `redis.call` dentro de um script Lua conta como um comando, além do próprio `EVAL`) |
| Invocações de função na Vercel | 1 milhão |
| Requisições na CDN da Vercel | 1 milhão |

Medido antes desta mudança, cada pessoa na mesa custava por hora cerca de 4.200 comandos no Upstash e 2.660 invocações. Isso dá cerca de 119 pessoa-hora por mês, e o Upstash estoura antes da Vercel. As partes caras:

- leitura (polling) a cada 1,5 s: 2.400 por hora, um comando cada;
- sinal de vida a cada 15 s: 240 por hora, **7 comandos** cada;
- uma aba visível esquecida o dia inteiro gastava sozinha mais que o mês do Upstash; uma aba escondida continuava mandando sinal de vida para sempre.

Ao estourar um limite, a Vercel pausa o projeto por 30 dias e o Upstash recusa comandos até o mês virar.

## O que muda

### 1. Leitura da sala pública e cacheada na CDN

- `GET /api/rooms/<código>` deixa de depender de quem pede: devolve só o estado público (rodada, revelação, participantes presentes, admin, GIF e uma versão). Ignora o cabeçalho `x-participant`.
- A resposta 200 fica 1 s no cache da CDN da Vercel. 404 e 503 nunca são cacheados.
- O estado de cada pessoa (`selfId`, `seated` e `myVote`) vem só nas respostas das ações (`POST`). A tela guarda esses campos e os combina com cada leitura: `seated` é estar na lista de participantes, e o voto próprio vale enquanto a rodada for a mesma e a mesa mostrar que a pessoa votou.
- Toda escrita que muda o que a mesa mostra incrementa a versão da sala. A tela descarta leituras com versão menor que a que já tem, para que uma resposta cacheada não desfaça na tela uma ação recente.
- Como a leitura não traz o voto de ninguém antes de revelar, uma aba não saberia o voto dado em outra aba da mesma pessoa. Por isso cada aba repassa a resposta das suas ações às outras abas da mesma pessoa, na mesma sala (`BroadcastChannel`), que passam a mostrar o mesmo estado, com o voto. *(Incluído durante a implementação.)*
- Efeito: uma sala faz no máximo cerca de uma leitura por segundo no Redis e na função, qualquer que seja o número de pessoas.
- Custo aceito: as mudanças podem chegar aos outros até 1 s mais tarde.

### 2. Sinal de vida a cada 30 s

- O intervalo passa de 15 s para 30 s.
- Os 15 s existiam por causa da aba duplicada: quem fecha uma aba sai em 20 s se nenhuma outra aba der sinal. Agora a aba que fecha avisa as outras abas da mesma pessoa, na mesma sala (`BroadcastChannel`), e elas dão sinal logo em seguida. O resultado para quem usa não muda.

### 3. Inatividade

- **Sala quieta:** depois de 5 min sem nenhuma mudança na sala e sem interação na página (mouse, toque, teclado, rolagem, foco), a leitura passa a ser a cada 5 s. Qualquer interação ou mudança volta para 1,5 s na hora.
- **Pessoa inativa:** depois de 30 min sem mudança na sala e sem interação, incluindo o tempo com a aba escondida, a tela para de ler a sala e de mandar sinal de vida. Ela avisa o servidor como ao fechar a aba, e a pessoa sai da mesa depois da tolerância de 20 s. Se a pessoa usa a sala em outra aba, a aba pausada avisa as outras como ao fechar, e a pessoa continua na mesa. *(Incluído durante a implementação.)*
- A tela mostra "Você saiu da mesa por inatividade. Mexa o mouse ou toque na tela para voltar." Ao interagir ou ao voltar para a aba, a pessoa entra na mesa de novo, com as mesmas regras de quem volta depois de ficar sem sinal: mantém o voto da rodada e vai para o fim da fila do admin.

### 4. Scripts Lua mais baratos, sem mudar comportamento

- Cada script lê o hash em uma chamada (`HMGET` ou `HGETALL`) e escreve no menor número de chamadas possível (um `HSET`, mais um `HDEL` em sair e limpar).
- O sinal de vida não promove mais o admin: a promoção já é calculada na leitura (`currentAdmin`) e gravada na próxima entrada, saída, revelação ou limpeza, com o mesmo resultado.
- Retirar o voto grava um voto vazio (`"{rodada}:"`) em vez de apagar o campo.
- Orçamento por operação, testado: leitura 1, sinal de vida 4, votar 5, entrar 5, revelar 5, GIF 4, limpar 6, sair 5, criar sala 4.

### 5. Página da sala estática

`/sala/<código>` é reescrita para uma página estática (`/sala`), que lê o código da URL no navegador. Abrir o link deixa de invocar uma função.

### 6. Plataforma

- `vercel.json` fixa as funções em `gru1` (São Paulo) e liga o Fluid compute. O Redis precisa ser criado em `sa-east-1`. Como as salas expiram em 24 h, recriar o banco não perde nada que importe.
- O Upstash arquiva bancos gratuitos depois de 14 dias sem uso. Um cron diário da Vercel chama `/api/keepalive`, que grava uma chave com validade de 2 dias: cerca de 30 comandos por mês. Se `CRON_SECRET` estiver definido, a rota exige `Authorization: Bearer <CRON_SECRET>`.

## Resultado medido

Comandos cobrados por operação, medidos com o Redis falso de `test/fake-upstash.mjs`, que conta como o Upstash (o `EVAL` mais cada `redis.call`):

| Operação | Antes | Depois |
| --- | --- | --- |
| Entrar (admin, mesa vazia) | 16 | 5 |
| Entrar (8ª pessoa) | 12 | 5 |
| Leitura | 1 | 1 |
| Sinal de vida | 7 | 4 |
| Fechar a aba (`away`) | 7 | 4 |
| Votar | 7 | 5 |
| Revelar | 9 | 5 |
| GIF | 6 | 4 |
| Limpar (8 votos) | 19 | 6 |
| Sair | 6 | 5 |

Falta validar num deploy de preview: `x-vercel-cache: HIT` na leitura e a região das funções.

## Critérios de aceite

1. `GET` devolve o mesmo corpo para qualquer pessoa, sem `selfId`, `seated` nem `myVote`, com `Vercel-CDN-Cache-Control: max-age=1` no 200. 404 e 503 saem com `Cache-Control: no-store`.
2. As respostas de `POST` continuam trazendo `selfId`, `seated` e `myVote`.
3. Uma leitura com versão menor que a da tela não altera a tela.
4. Recarregar a página mantém o lugar, o voto e o cargo de admin.
5. Fechar uma aba duplicada, esperar mais que a tolerância de 20 s e menos que o intervalo de sinal de vida: a pessoa continua na mesa, com o voto e o cargo.
6. Depois de 30 min de inatividade, a pessoa sai da mesa e a tela mostra o aviso. Ao mexer o mouse, ela volta.
7. Votar ou retirar o voto numa aba muda a carta marcada nas outras abas da mesma pessoa, sem esperar a revelação.
8. Os custos por operação ficam dentro do orçamento do item 4.
9. Todos os comportamentos de `domains/` que esta spec não altera continuam valendo, com os testes existentes passando.

## Fora de escopo

- Conexão persistente (WebSocket, SSE) ou serviço de tempo real de terceiros.
- Limite de criação de salas.
