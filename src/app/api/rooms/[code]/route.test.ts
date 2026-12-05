// @ts-expect-error módulo de teste em JS puro
import { startFakeUpstash } from "../../../../../test/fake-upstash.mjs";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { publicId } from "@/lib/participant";
import { createMemoryStore, createRedisStore, type RoomDirectory } from "@/lib/store";
import { POST as createRoom } from "../route";
import { GET, POST } from "./route";

type Fake = { url: string; billed: () => number; close: () => void };

const URL_ = "http://localhost/api/room";
const STALE_MS = 150_000;
const GRACE_MS = 20_000;

let code = "";
const context = (room = code) => ({ params: Promise.resolve({ code: room }) });

const post = async (body: unknown, raw = false, room = code) => {
  const res = await POST(
    new NextRequest(URL_, { method: "POST", body: raw ? (body as string) : JSON.stringify(body) }),
    context(room),
  );
  return { status: res.status, json: res.status === 204 ? null : await res.json() };
};
/** Leitura pública da sala: igual para todos, sem o estado de quem pede. */
const get = async (room = code) => (await GET(new NextRequest(URL_), context(room))).json();
/** O que a tela de `pid` deduz da leitura pública: quem ela é na mesa e se votou. */
const view = async (pid: string, room = code) => {
  const state = await get(room);
  const selfId = publicId(pid);
  const seat = state.participants.find((p: { id: string }) => p.id === selfId);
  return { ...state, selfId, seated: seat !== undefined, voted: Boolean(seat?.voted) };
};
const createRequest = (body: unknown = { pid: "ana" }) =>
  new NextRequest(URL_, { method: "POST", body: JSON.stringify(body) });
/** Toda sala de teste é criada por "ana". */
const newRoom = async () => (await (await createRoom(createRequest())).json()).code as string;
const join = (pid: string, name = pid) => post({ action: "join", pid, name });
const vote = (pid: string, round: number, value: string | null) => post({ action: "vote", pid, round, value });
const clear = (pid: string, round: number) => post({ action: "clear", pid, round });
const reveal = (pid: string, round: number) => post({ action: "reveal", pid, round });
const gif = (url: string) => ({ url, width: 100, height: 100, title: "t" });

let fake: Fake | undefined;

/** As regras valem igual para o Redis (scripts Lua) e para a memória usada no dev. */
describe.each([
  ["Redis", () => startFakeUpstash().then((f: Fake) => ((fake = f), createRedisStore(f.url, "t")))],
  ["memória", async () => createMemoryStore()],
])("sala com %s", (_label, makeStore: () => Promise<RoomDirectory>) => {
  const round = 0;
  const id = (name: string) => name;

  // Sala nova a cada teste: alguns adiantam o relógio, o que contaminaria os seguintes.
  beforeEach(async () => {
    vi.useRealTimers();
    (globalThis as { scrumPokerStore?: RoomDirectory }).scrumPokerStore = await makeStore();
    code = await newRoom();
  });

  afterEach(() => fake?.close());

  describe("T02 ciclo completo", () => {
    it("entrar, votar, revelar e limpar refletem na leitura", async () => {
      const [ana, bia] = [id("ana"), id("bia")];
      await join(ana);
      await join(bia);
      await vote(ana, round, "5");

      let state = await view(bia);
      expect(state.participants.map((p: { name: string }) => p.name)).toEqual(expect.arrayContaining([ana, bia]));
      expect(state.participants.find((p: { name: string }) => p.name === ana)).toMatchObject({ voted: true, vote: null });
      expect(state.seated).toBe(true);

      await reveal(ana, round);
      state = await view(bia);
      expect(state.revealed).toBe(true);
      expect(state.participants.find((p: { name: string }) => p.name === ana).vote).toBe("5");

      expect((await clear(ana, round)).json).toMatchObject({ round: round + 1, revealed: false, myVote: null, gif: null });
      expect(await get()).toMatchObject({ round: round + 1, revealed: false, gif: null });
    });
  });

  describe("concorrência da rodada", () => {
    it("T05 Limpar com rodada antiga não apaga os votos da rodada nova", async () => {
      const ana = id("ana");
      await join(ana);
      await clear(ana, round);
      await vote(ana, round + 1, "5");

      const late = await clear(ana, round);

      expect(late.status).toBe(409);
      expect(late.json.state).toMatchObject({ round: round + 1, myVote: "5" });
      expect((await view(ana)).voted).toBe(true);
    });

    it("T06 vários Limpar simultâneos avançam uma rodada só", async () => {
      const results = await Promise.all(Array.from({ length: 5 }, () => clear(id("ana"), round)));
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      expect((await get()).round).toBe(round + 1);
    });

    it("T08 Revelar com rodada antiga não desfaz a revelação atual", async () => {
      const ana = id("ana");
      await join(ana);
      await reveal(ana, round);

      await clear(ana, round);
      await reveal(ana, round + 1);

      const stale = await reveal(ana, round);

      expect(stale.status).toBe(409);
      expect((await get()).revealed).toBe(true);
    });

    it("T09 voto depois de revelar ou de limpar é recusado com o estado atual", async () => {
      const ana = id("ana");
      await join(ana);
      await reveal(ana, round);
      expect((await vote(ana, round, "5")).status).toBe(409);

      await clear(ana, round);
      const stale = await vote(ana, round, "5");
      expect(stale.status).toBe(409);
      expect(stale.json.state.round).toBe(round + 1);
    });

    it("T09 voto em corrida com Limpar nunca fica válido na rodada errada", async () => {
      const ana = id("ana");
      await join(ana);
      await Promise.all([vote(ana, round, "5"), clear(ana, round)]);
      expect((await view(ana)).voted).toBe(false);
    });

    it("T10 revelações simultâneas ficam com um só GIF, o primeiro", async () => {
      const ana = id("ana");
      await join(ana);
      await reveal(ana, round);

      const first = "https://static.klipy.com/1.webp";
      await post({ action: "gif", pid: ana, round, gif: gif(first) });
      await Promise.all(
        ["2", "3", "4"].map((n) =>
          post({ action: "gif", pid: ana, round, gif: gif(`https://static.klipy.com/${n}.webp`) }),
        ),
      );

      expect((await get()).gif.url).toBe(first);
    });

    it("T10 GIF de rodada antiga ou não revelada é ignorado", async () => {
      const ana = id("ana");
      await join(ana);
      await post({ action: "gif", pid: ana, round, gif: gif("https://static.klipy.com/1.webp") });
      await reveal(ana, round);
      expect((await get()).gif).toBeNull();
    });
  });

  describe("presença", () => {
    it("T14/T15 fechar a aba e voltar mantém o voto", async () => {
      const ana = id("ana");
      await join(ana);
      await vote(ana, round, "8");

      await post({ action: "away", pid: ana });

      expect((await join(ana)).json).toMatchObject({ myVote: "8", seated: true });
    });

    it("T15 quem fechou a aba continua na mesa durante a tolerância e sai depois", async () => {
      const ana = id("ana");
      await join(ana);
      await post({ action: "away", pid: ana });
      expect((await view(ana)).seated).toBe(true);

      vi.useFakeTimers({ now: Date.now() + GRACE_MS + 1000, toFake: ["Date"] });
      expect((await view(ana)).seated).toBe(false);
    });

    it("T15 o heartbeat de outra aba desfaz o aviso de saída", async () => {
      const ana = id("ana");
      await join(ana);
      await post({ action: "away", pid: ana });
      await post({ action: "heartbeat", pid: ana });

      vi.useFakeTimers({ now: Date.now() + GRACE_MS + 1000, toFake: ["Date"] });
      expect((await view(ana)).seated).toBe(true);
    });

    it("T16 heartbeat atrasado depois de Sair não recoloca a pessoa", async () => {
      const ana = id("ana");
      await join(ana);
      await post({ action: "leave", pid: ana });

      const late = await post({ action: "heartbeat", pid: ana });

      expect(late.json).toEqual({ seated: false });
      expect((await view(ana)).seated).toBe(false);
    });

    it("T16 Sair apaga o voto", async () => {
      const ana = id("ana");
      await join(ana);
      await vote(ana, round, "5");
      await post({ action: "leave", pid: ana });
      expect((await join(ana)).json.myVote).toBeNull();
    });

    it("T19 quem some mais de 150 s sai da mesa e recupera o voto ao voltar", async () => {
      const ana = id("ana");
      await join(ana);
      await vote(ana, round, "13");

      vi.useFakeTimers({ now: Date.now() + STALE_MS + 1000, toFake: ["Date"] });
      expect((await view(ana)).seated).toBe(false);

      expect((await join(ana)).json).toMatchObject({ seated: true, myVote: "13" });
    });

    it("T23 mesa vazia com rodada revelada começa rodada nova para quem entra", async () => {
      const ana = id("ana");
      await join(ana);
      await reveal(ana, round);
      await post({ action: "leave", pid: ana });

      const state = (await join(id("bia"))).json;

      expect(state).toMatchObject({ round: round + 1, revealed: false });
    });

    it("T23 recarregar sozinho com a rodada revelada não apaga o resultado", async () => {
      const ana = id("ana");
      await join(ana);
      await vote(ana, round, "5");
      await reveal(ana, round);

      await post({ action: "away", pid: ana });
      const state = (await join(ana)).json;

      expect(state).toMatchObject({ round, revealed: true, myVote: "5" });
    });
  });

  describe("segurança", () => {
    it("T30 o id público não revela nem permite ler o voto", async () => {
      const ana = id("ana");
      await join(ana);
      const mine = (await vote(ana, round, "21")).json;

      const room = await get();
      const seat = room.participants.find((p: { name: string }) => p.name === ana);
      // Nem com o pid de verdade a leitura muda: ela não olha quem pede.
      const asAna = await (await GET(new NextRequest(URL_, { headers: { "x-participant": ana } }), context())).json();

      expect(seat.id).not.toBe(ana);
      expect(JSON.stringify(room)).not.toContain(`"id":"${ana}"`);
      expect(seat.vote).toBeNull();
      expect(room).not.toHaveProperty("myVote");
      expect(asAna).toEqual(room);
      expect((await post({ action: "heartbeat", pid: seat.id })).json).toEqual({ seated: false });
      expect(mine.selfId).toBe(seat.id);
    });

    it("T31 o id público não permite agir pela pessoa", async () => {
      const ana = id("ana");
      await join(ana);
      await vote(ana, round, "21");
      const seat = (await get()).participants.find((p: { name: string }) => p.name === ana);

      await post({ action: "leave", pid: seat.id });

      expect(await view(ana)).toMatchObject({ seated: true, voted: true });
    });
  });

  describe("admin da sala", () => {
    it("O01 só quem criou revela", async () => {
      await join("ana");
      await join("bia");
      await vote("bia", round, "5");

      const denied = await reveal("bia", round);

      expect(denied.status).toBe(403);
      expect(denied.json.error).toMatch(/admin da sala/);
      expect((await get()).revealed).toBe(false);
      expect((await reveal("ana", round)).status).toBe(200);
    });

    it("O02 só quem criou limpa, e os votos ficam intactos na recusa", async () => {
      await join("ana");
      await join("bia");
      await vote("bia", round, "5");

      const denied = await clear("bia", round);

      expect(denied.status).toBe(403);
      expect(await view("bia")).toMatchObject({ round, voted: true });
      expect((await clear("ana", round)).status).toBe(200);
    });

    it("O03 o id público de quem criou não dá o mesmo poder", async () => {
      await join("ana");
      const { adminId } = await get();

      expect((await reveal(adminId, round)).status).toBe(403);
      expect((await clear(adminId, round)).status).toBe(403);
    });

    it("O04 quem estava só continua admin depois de sair e voltar", async () => {
      await join("ana");
      await post({ action: "leave", pid: "ana" });
      await join("ana");

      expect((await reveal("ana", round)).status).toBe(200);
    });

    it("O05 o admin e os outros se reconhecem pelo estado", async () => {
      const admin = (await join("ana")).json;
      const guest = (await join("bia")).json;

      expect(admin.adminId).toBe(admin.selfId);
      expect(guest.adminId).toBe(admin.selfId);
      expect(guest.selfId).not.toBe(admin.selfId);
    });

    it("O06 cada sala tem o próprio admin", async () => {
      const other = (await (await createRoom(createRequest({ pid: "bia" }))).json()).code;

      expect((await post({ action: "reveal", pid: "ana", round: 0 }, false, other)).status).toBe(403);
      expect((await post({ action: "reveal", pid: "bia", round: 0 }, false, other)).status).toBe(200);
    });

    it.each([[{}], [{ pid: "a b" }], [null]])("O07 criar sala sem identificador válido responde 400 (%j)", async (body) => {
      expect((await createRoom(createRequest(body))).status).toBe(400);
    });

    it("O08 revelar e limpar em sala inexistente respondem 404, não 403", async () => {
      expect((await post({ action: "reveal", pid: "bia", round: 0 }, false, "ZZZZZZ")).status).toBe(404);
      expect((await post({ action: "clear", pid: "bia", round: 0 }, false, "ZZZZZZ")).status).toBe(404);
    });
  });

  describe("transferência de admin", () => {
    const stale = STALE_MS + 1000;
    const advance = (ms: number) => vi.useFakeTimers({ now: Date.now() + ms, toFake: ["Date"] });
    const adminName = async (_pid: string) => {
      const { participants, adminId } = await get();
      return participants.find((p: { id: string }) => p.id === adminId)?.name;
    };

    it("A01 ao sair, o admin passa para quem entrou logo depois", async () => {
      for (const pid of ["ana", "bia", "carla"]) await join(pid);

      await post({ action: "leave", pid: "ana" });

      expect(await adminName("carla")).toBe("bia");
      expect((await reveal("bia", round)).status).toBe(200);
      expect((await clear("bia", round)).status).toBe(200);
    });

    it("A02 vale a ordem de entrada, não a do nome", async () => {
      for (const pid of ["ana", "zeca", "bia"]) await join(pid);

      await post({ action: "leave", pid: "ana" });

      expect(await adminName("bia")).toBe("zeca");
    });

    it("A03 o cargo segue a fila a cada saída", async () => {
      for (const pid of ["ana", "bia", "carla", "davi"]) await join(pid);

      await post({ action: "leave", pid: "ana" });
      await post({ action: "leave", pid: "bia" });

      expect(await adminName("davi")).toBe("carla");
    });

    it("A04 quem não é admin sair não muda nada", async () => {
      for (const pid of ["ana", "bia", "carla"]) await join(pid);

      await post({ action: "leave", pid: "bia" });

      expect(await adminName("carla")).toBe("ana");
    });

    it("A05 o admin que volta entra como participante comum, no fim da fila", async () => {
      for (const pid of ["ana", "bia", "carla"]) await join(pid);

      await post({ action: "leave", pid: "ana" });
      await join("ana");

      expect(await adminName("ana")).toBe("bia");
      expect((await reveal("ana", round)).status).toBe(403);

      await post({ action: "leave", pid: "bia" });
      expect(await adminName("ana")).toBe("carla");
    });

    it("A06 recarregar não muda o lugar na fila", async () => {
      for (const pid of ["ana", "bia", "carla"]) await join(pid);

      await join("bia");
      await post({ action: "leave", pid: "ana" });

      expect(await adminName("carla")).toBe("bia");
    });

    it("A07 quem sai e volta perde o lugar na fila", async () => {
      for (const pid of ["ana", "bia", "carla"]) await join(pid);

      await post({ action: "leave", pid: "bia" });
      await join("bia");
      await post({ action: "leave", pid: "ana" });

      expect(await adminName("bia")).toBe("carla");
    });

    it("A08 admin sem sinal perde o cargo, que aparece antes de qualquer escrita", async () => {
      await join("ana");
      await join("bia");
      advance(100_000);
      await post({ action: "heartbeat", pid: "bia" });
      advance(60_000);

      expect(await adminName("bia")).toBe("bia");
      expect((await reveal("bia", round)).status).toBe(200);
    });

    it("A09 a transferência fica gravada: o admin antigo não recupera ao voltar", async () => {
      await join("ana");
      await join("bia");
      advance(100_000);
      await post({ action: "heartbeat", pid: "bia" });
      advance(60_000);
      await post({ action: "heartbeat", pid: "bia" });

      await join("ana");

      expect(await adminName("ana")).toBe("bia");
      expect((await clear("ana", round)).status).toBe(403);
    });

    it("A09 quem volta depois de ficar sem sinal vai para o fim da fila, com o voto", async () => {
      for (const pid of ["ana", "bia", "carla"]) await join(pid);
      await vote("ana", round, "8");
      advance(100_000);
      await post({ action: "heartbeat", pid: "bia" });
      await post({ action: "heartbeat", pid: "carla" });
      advance(60_000);

      expect((await post({ action: "heartbeat", pid: "ana" })).json).toEqual({ seated: false });
      expect((await join("ana")).json.myVote).toBe("8");

      await post({ action: "leave", pid: "bia" });
      expect(await adminName("ana")).toBe("carla");
    });

    it("A10 admin que fechou a aba perde o cargo só depois da tolerância", async () => {
      await join("ana");
      await join("bia");

      await post({ action: "away", pid: "ana" });
      expect(await adminName("bia")).toBe("ana");

      advance(GRACE_MS - 5000);
      await post({ action: "heartbeat", pid: "bia" });
      expect(await adminName("bia")).toBe("ana");

      advance(10_000);
      expect(await adminName("bia")).toBe("bia");
    });

    it("A11 admin que recarrega dentro da tolerância mantém o cargo", async () => {
      await join("ana");
      await join("bia");

      await post({ action: "away", pid: "ana" });
      await join("ana");
      advance(GRACE_MS + 1000);

      expect(await adminName("bia")).toBe("ana");
    });

    it("A12 quem chega depois de a mesa esvaziar assume o cargo", async () => {
      await join("ana");
      await post({ action: "leave", pid: "ana" });

      await join("bia");

      expect(await adminName("bia")).toBe("bia");
      expect((await reveal("bia", round)).status).toBe(200);
    });

    it("A13 participantes sem sinal não recebem o cargo", async () => {
      await join("ana");
      await join("bia");
      advance(100_000);
      await join("carla");
      await post({ action: "heartbeat", pid: "ana" });
      advance(60_000);
      await post({ action: "heartbeat", pid: "carla" });
      await post({ action: "leave", pid: "ana" });

      expect(await adminName("carla")).toBe("carla");
    });

    it("A14 várias saídas e entradas simultâneas terminam com um admin presente", async () => {
      for (const pid of ["ana", "bia", "carla", "davi"]) await join(pid);

      await Promise.all([
        post({ action: "leave", pid: "ana" }),
        post({ action: "leave", pid: "bia" }),
        join("edu"),
      ]);

      expect(await adminName("carla")).toBe("carla");
    });

    it("A15 Limpar remove da fila quem sumiu", async () => {
      await join("ana");
      await join("bia");
      await join("carla");
      advance(100_000);
      await post({ action: "heartbeat", pid: "ana" });
      await post({ action: "heartbeat", pid: "carla" });
      advance(60_000);
      await post({ action: "heartbeat", pid: "ana" });
      await post({ action: "heartbeat", pid: "carla" });
      await clear("ana", round);

      await join("bia");
      await post({ action: "leave", pid: "ana" });

      expect(await adminName("bia")).toBe("carla");
    });
  });

  describe("salas", () => {
    it("S01 cada sala tem participantes, rodada e votos próprios", async () => {
      const other = await newRoom();
      await join("ana");
      await vote("ana", 0, "5");
      await reveal("ana", 0);

      const state = await view("ana", other);

      expect(other).not.toBe(code);
      expect(state).toMatchObject({ participants: [], revealed: false, seated: false, voted: false });
    });

    it("S01 limpar uma sala não afeta outra", async () => {
      const other = await newRoom();
      await post({ action: "join", pid: "bia", name: "Bia" }, false, other);
      await post({ action: "vote", pid: "bia", round: 0, value: "8" }, false, other);

      await clear("ana", 0);

      expect(await view("bia", other)).toMatchObject({ round: 0, voted: true });
    });

    it("S04 sala inexistente responde 404 e nenhuma ação a cria", async () => {
      const missing = "ZZZZZZ";
      const bodies = [
        { action: "join", pid: "ana", name: "Ana" },
        { action: "heartbeat", pid: "ana" },
        { action: "away", pid: "ana" },
        { action: "vote", pid: "ana", round: 0, value: "5" },
        { action: "reveal", pid: "ana", round: 0 },
        { action: "clear", pid: "ana", round: 0 },
        { action: "gif", pid: "ana", round: 0, gif: gif("https://static.klipy.com/1.webp") },
      ];

      for (const body of bodies) {
        const { status, json } = await post(body, false, missing);
        if (status !== 404) throw new Error(`${body.action}: ${status}`);
        expect(json.error).toMatch(/não encontrada/);
      }
      const res = await GET(new NextRequest(URL_), context(missing));
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("vercel-cdn-cache-control")).toBeNull();
    });

    it.each([["curto"], ["ABC12O"], ["abc234"], ["ABCDEFG"], ["../../x"]])("S04 código inválido %s responde 404", async (bad) => {
      const res = await GET(new NextRequest(URL_), context(bad));
      expect(res.status).toBe(404);
    });
  });

  describe("leitura pública", () => {
    it("C01 a leitura fica 1 s na CDN da Vercel e não no navegador", async () => {
      const res = await GET(new NextRequest(URL_), context());

      expect(res.status).toBe(200);
      expect(res.headers.get("vercel-cdn-cache-control")).toBe("max-age=1");
      // `no-store`, `no-cache` ou `private` impediriam também a CDN de guardar.
      expect(res.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
    });

    it("C02 a leitura não traz o estado de ninguém", async () => {
      await join("ana");
      await vote("ana", round, "5");

      const state = await get();

      expect(Object.keys(state).sort()).toEqual(["adminId", "gif", "participants", "revealed", "round", "ver"]);
    });

    it("C03 toda escrita que muda a mesa sobe a versão; o sinal de vida não", async () => {
      const versions: number[] = [(await get()).ver];
      const step = async (action: () => Promise<unknown>) => {
        await action();
        versions.push((await get()).ver);
      };

      await step(() => join("ana"));
      await step(() => join("bia"));
      await step(() => vote("ana", round, "5"));
      await step(() => vote("ana", round, null));
      await step(() => reveal("ana", round));
      await step(() => post({ action: "gif", pid: "ana", round, gif: gif("https://static.klipy.com/1.webp") }));
      await step(() => clear("ana", round));
      await step(() => post({ action: "leave", pid: "bia" }));
      for (let i = 1; i < versions.length; i++) expect(versions[i]).toBeGreaterThan(versions[i - 1]);

      const before = (await get()).ver;
      await post({ action: "heartbeat", pid: "ana" });
      await post({ action: "away", pid: "ana" });
      expect((await get()).ver).toBe(before);
    });

    it("C04 retirar o voto deixa a pessoa sem voto na mesa", async () => {
      await join("ana");
      await vote("ana", round, "8");

      const retracted = (await vote("ana", round, null)).json;

      expect(retracted.myVote).toBeNull();
      expect((await view("ana")).voted).toBe(false);
    });
  });

  describe("T28 entradas inválidas", () => {
    it.each([
      ["corpo não JSON", "isso não é json", true],
      ["corpo null", "null", true],
      ["corpo numérico", "42", true],
      ["sem pid", { action: "join", name: "x" }, false],
      ["pid inválido", { action: "join", pid: "a b", name: "x" }, false],
      ["ação desconhecida", { action: "x", pid: "a" }, false],
      ["nome vazio", { action: "join", pid: "a", name: "   " }, false],
      ["nome não texto", { action: "join", pid: "a", name: 1 }, false],
      ["carta inválida", { action: "vote", pid: "a", round: 0, value: "4" }, false],
      ["rodada negativa", { action: "vote", pid: "a", round: -1, value: "5" }, false],
      ["rodada fracionária", { action: "reveal", pid: "a", round: 1.5 }, false],
      ["clear sem rodada", { action: "clear", pid: "a" }, false],
      ["GIF de outro domínio", { action: "gif", pid: "a", round: 0, gif: gif("https://evil.com/a.gif") }, false],
    ])("%s responde 400", async (_name, body, raw) => {
      expect((await post(body, raw)).status).toBe(400);
    });

    it("corta nomes longos em 30 caracteres", async () => {
      const pid = id("longo");
      const { json } = await post({ action: "join", pid, name: `${pid}${"x".repeat(60)}` });
      const self = json.participants.find((p: { id: string }) => p.id === json.selfId);
      expect(self.name).toHaveLength(30);
    });
  });
});

/**
 * O Upstash gratuito tem 500 mil comandos por mês e cobra cada redis.call dentro dos
 * scripts. Estes números são o orçamento de cada operação, contando a leitura do
 * estado que as ações devolvem. Se um deles subir, a capacidade do plano cai.
 */
describe("custo no Upstash", () => {
  const BUDGET = {
    create: 4,
    get: 1,
    join: 5,
    heartbeat: 4,
    away: 4,
    vote: 5,
    reveal: 5,
    gif: 4,
    clear: 6,
    leave: 5,
  };

  it("cada operação cabe no orçamento de comandos", async () => {
    const server: Fake = await startFakeUpstash();
    (globalThis as { scrumPokerStore?: RoomDirectory }).scrumPokerStore = createRedisStore(server.url, "t");
    const cost: Record<string, number> = {};
    const measure = async (name: keyof typeof BUDGET, action: () => Promise<unknown>) => {
      const before = server.billed();
      await action();
      cost[name] = Math.max(cost[name] ?? 0, server.billed() - before);
    };

    await measure("create", async () => (code = await newRoom()));
    for (const pid of ["ana", "bia", "carla"]) await measure("join", () => join(pid));
    await measure("join", () => join("bia")); // recarregar
    await measure("get", () => get());
    await measure("heartbeat", () => post({ action: "heartbeat", pid: "bia" }));
    await measure("heartbeat", () => post({ action: "heartbeat", pid: "ana" }));
    await measure("away", () => post({ action: "away", pid: "carla" }));
    await measure("join", () => join("carla"));
    for (const pid of ["ana", "bia", "carla"]) await measure("vote", () => vote(pid, 0, "5"));
    await measure("vote", () => vote("carla", 0, null));
    await measure("reveal", () => reveal("ana", 0));
    await measure("gif", () => post({ action: "gif", pid: "ana", round: 0, gif: gif("https://static.klipy.com/1.webp") }));
    await measure("clear", () => clear("ana", 0));
    await measure("leave", () => post({ action: "leave", pid: "ana" })); // o admin sai: o cargo passa
    await measure("leave", () => post({ action: "leave", pid: "carla" }));
    server.close();

    expect(Object.keys(cost).sort()).toEqual(Object.keys(BUDGET).sort());
    for (const [name, budget] of Object.entries(BUDGET)) {
      expect(cost[name], `${name} custou ${cost[name]} comandos`).toBeLessThanOrEqual(budget);
    }
  });
});

describe("T27 Redis indisponível", () => {
  it("responde 503 em JSON com mensagem em português", async () => {
    const server = await startFakeUpstash();
    (globalThis as { scrumPokerStore?: RoomDirectory }).scrumPokerStore = createRedisStore(server.url, "t");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await fetch(`${server.url}/__down`);

    const res = await GET(new NextRequest(URL_), context("ABC234"));
    const write = await post({ action: "join", pid: "ana", name: "Ana" }, false, "ABC234");
    const created = await createRoom(createRequest());

    expect(res.status).toBe(503);
    expect(created.status).toBe(503);
    expect((await res.json()).error).toMatch(/indisponível/);
    expect(write.status).toBe(503);
    error.mockRestore();
    server.close();
  });
});

describe("T01 produção sem Redis", () => {
  it("falha de forma visível em vez de usar memória", async () => {
    (globalThis as { scrumPokerStore?: RoomDirectory }).scrumPokerStore = undefined;
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("KV_REST_API_URL", "");
    vi.stubEnv("KV_REST_API_TOKEN", "");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await GET(new NextRequest(URL_), context("ABC234"));

    expect(res.status).toBe(503);
    error.mockRestore();
    vi.unstubAllEnvs();
  });
});
