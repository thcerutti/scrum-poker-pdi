// Teste de carga (T33): simula pessoas na mesa, com o polling e o sinal de vida reais, e
// confere o que importa no uso em grupo. Uso: node test/load.mjs <url> <pessoas> <segundos>
//
// Como a tela, cada pessoa lê a sala pela leitura pública (que pode vir do cache da CDN),
// descarta leituras mais antigas que a versão que já conhece e só sabe o próprio voto
// pelas respostas das ações.
const [base = "http://127.0.0.1:3100", people = "15", seconds = "60"] = process.argv.slice(2);
const prefix = Math.random().toString(36).slice(2, 8);
const { code } = await fetch(`${base}/api/rooms`, {
  method: "POST",
  body: JSON.stringify({ pid: `carga-${prefix}-0` }), // a pessoa 0 cria, revela e limpa
}).then((r) => r.json());
const API = `${base}/api/rooms/${code}`;
const total = Number(people);
const endAt = Date.now() + Number(seconds) * 1000;
const POLL_MS = 1500;
const HEARTBEAT_MS = 30_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const stats = {
  gets: 0,
  cdnHits: 0,
  stale: 0,
  posts: 0,
  errors: 0,
  shrunk: 0,
  roundBack: 0,
  notSeated: 0,
  latencies: [],
};

async function timed(run) {
  const start = performance.now();
  try {
    const res = await run();
    stats.latencies.push(performance.now() - start);
    if (!res.ok && res.status !== 409) stats.errors++;
    if (res.headers.get("x-vercel-cache") === "HIT") stats.cdnHits++;
    return res.status === 204 ? null : await res.json();
  } catch {
    stats.errors++;
    return null;
  }
}
const post = (body) => {
  stats.posts++;
  return timed(() => fetch(API, { method: "POST", body: JSON.stringify(body) }));
};
const get = () => {
  stats.gets++;
  return timed(() => fetch(API, { cache: "no-store" }));
};

async function person(index) {
  const pid = `carga-${prefix}-${index}`;
  if (index > 0) await sleep(1000); // quem cria a sala senta antes dos demais
  const joined = await post({ action: "join", pid, name: `Carga ${index}` });
  const selfId = joined?.selfId;
  let ver = joined?.ver ?? 0;
  let lastRound = 0;
  let votedRound = -1;
  let nextBeat = Date.now() + HEARTBEAT_MS;
  await sleep(3000); // todos sentam antes de começar a medir

  while (Date.now() < endAt) {
    const state = await get();
    if (state && state.ver < ver) stats.stale++;
    else if (state) {
      ver = state.ver;
      if (state.round < lastRound) stats.roundBack++;
      lastRound = state.round;
      if (!state.participants.some((p) => p.id === selfId)) stats.notSeated++;
      if (state.participants.length < total) stats.shrunk++;
      if (!state.revealed && votedRound !== state.round && Math.random() < 0.3) {
        const after = await post({ action: "vote", pid, round: state.round, value: "5" });
        if (after?.myVote) votedRound = after.round;
        if (after?.ver) ver = Math.max(ver, after.ver);
      }
      if (index === 0 && state.participants.every((p) => p.voted)) {
        await post({ action: "reveal", pid, round: state.round });
        await sleep(3000);
        const cleared = await post({ action: "clear", pid, round: state.round });
        if (cleared?.ver) ver = Math.max(ver, cleared.ver);
      }
    }
    if (Date.now() > nextBeat) {
      nextBeat += HEARTBEAT_MS;
      await post({ action: "heartbeat", pid });
    }
    await sleep(POLL_MS);
  }
  await post({ action: "leave", pid });
}

await Promise.all(Array.from({ length: total }, (_, i) => person(i)));
const sorted = stats.latencies.sort((a, b) => a - b);
console.log({
  sala: code,
  leituras: stats.gets,
  leiturasDoCacheDaCdn: stats.cdnHits,
  leiturasAntigasDescartadas: stats.stale,
  escritas: stats.posts,
  erros: stats.errors,
  mesaMenorQueOEsperado: stats.shrunk,
  rodadaVoltou: stats.roundBack,
  pessoaFoiTiradaDaMesa: stats.notSeated,
  p50ms: Math.round(sorted[Math.floor(sorted.length / 2)] ?? 0),
  p95ms: Math.round(sorted[Math.floor(sorted.length * 0.95)] ?? 0),
});
