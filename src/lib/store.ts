import "server-only";
import { Redis } from "@upstash/redis";

/**
 * Cada sala mora em um único hash, para que cada leitura custe um comando:
 *   createdAt     -> quando a sala foi criada; sem este campo, a sala não existe
 *   admin         -> id público de quem pode revelar e limpar (no início, quem criou)
 *   seq           -> contador da ordem de entrada na sala
 *   ver           -> versão: sobe a cada escrita que muda o que a mesa mostra
 *   round         -> número da rodada atual
 *   revealed      -> número da rodada que foi revelada (revelada se == round)
 *   p:{id}        -> nome do participante
 *   s:{id}        -> último sinal de vida (epoch em ms)
 *   j:{id}        -> ordem de entrada; quem volta depois de sair da mesa recebe outra
 *   v:{id}        -> "{round}:{valor}"; valor vazio é voto retirado, e votos de
 *                    rodadas antigas são ignorados
 *   gif:{round}   -> JSON do GIF da rodada
 *
 * Toda regra que depende do estado atual precisa ser atômica: com vários clientes
 * em várias instâncias, ler e depois escrever perde corridas. Por isso as escritas
 * condicionais são scripts Lua, e `getAll` nunca escreve. Nenhum deles recria
 * uma sala que expirou: quem ainda estiver nela recebe RoomNotFoundError.
 *
 * O Upstash cobra cada `redis.call` dentro do script, além do próprio EVAL. Por
 * isso cada script lê o hash em uma chamada (HMGET ou HGETALL) e escreve em uma.
 * O custo de cada operação é testado em route.test.ts ("custo no Upstash").
 */
export class RoomNotFoundError extends Error {}

/** Revelar e limpar são exclusivos do admin da sala. */
export class NotRoomAdminError extends Error {}

export interface RoomStore {
  getAll(): Promise<Record<string, string>>;
  /** Senta na mesa. Se ela estava vazia com a rodada revelada, começa uma rodada nova. */
  join(id: string, name: string, now: number, activeSince: number): Promise<void>;
  /** Atualiza o sinal de vida de quem está na mesa; `false` se a pessoa já saiu e precisa entrar de novo. */
  touch(id: string, lastSeen: number, activeSince: number): Promise<boolean>;
  leave(id: string, activeSince: number): Promise<void>;
  /** `value` nulo retira o voto. `false` se a rodada mudou ou já foi revelada. */
  vote(id: string, round: number, value: string | null): Promise<boolean>;
  /** `false` se `round` não é a rodada atual. */
  reveal(id: string, round: number, activeSince: number): Promise<boolean>;
  /** Fica o primeiro GIF de uma rodada revelada; `false` nos demais casos. */
  setGif(round: number, gif: string): Promise<boolean>;
  /** Inicia a rodada seguinte, se `round` ainda é a atual; recolhe quem sumiu da mesa. */
  clear(id: string, round: number, activeSince: number): Promise<boolean>;
}

export interface RoomDirectory {
  /** `false` se o código já está em uso. */
  create(code: string, admin: string, now: number): Promise<boolean>;
  room(code: string): RoomStore;
  /** Um comando barato, para o Upstash não arquivar o banco gratuito por falta de uso. */
  keepAlive(now: number): Promise<void>;
}

/** A sala some sozinha depois de um dia sem uso. */
const ROOM_TTL_SECONDS = 60 * 60 * 24;
/** A chave do keep-alive dura o bastante para sobreviver a um cron diário atrasado. */
const KEEPALIVE_TTL_SECONDS = 60 * 60 * 48;
const ROOM_MISSING = -1;
const NOT_ADMIN = -2;

/**
 * Funções comuns aos scripts. `successor` é o admin em vigor: o registrado, se está
 * na mesa, senão quem entrou primeiro entre os presentes; sem ninguém presente, nada
 * muda. Precisa dar o mesmo resultado que `currentAdmin`, usada na leitura.
 * `unpack` mudou de lugar no Lua 5.2; o Redis usa o 5.1, e o Redis falso dos testes, o 5.3.
 */
const LIB = `local unpack = unpack or table.unpack
local function load()
  local flat = redis.call('HGETALL', KEYS[1])
  local h = {}
  for i = 1, #flat, 2 do h[flat[i]] = flat[i + 1] end
  return h
end
local function present(h, id, since)
  return tonumber(h['s:' .. id] or '0') >= since
end
local function successor(h, since)
  if h.admin and present(h, h.admin, since) then return h.admin end
  local nextAdmin, first
  for field, entry in pairs(h) do
    if string.sub(field, 1, 2) == 'j:' then
      local id = string.sub(field, 3)
      local order = tonumber(entry)
      if present(h, id, since) and (not first or order < first) then nextAdmin, first = id, order end
    end
  end
  return nextAdmin or h.admin
end
local function bump(ver)
  return tostring((tonumber(ver or '0') or 0) + 1)
end`;

const KEEP_ALIVE = `redis.call('EXPIRE', KEYS[1], ${ROOM_TTL_SECONDS})`;

const SCRIPTS = {
  create: `if redis.call('HSETNX', KEYS[1], 'createdAt', ARGV[1]) == 0 then return 0 end
redis.call('HSET', KEYS[1], 'admin', ARGV[2])
${KEEP_ALIVE}
return 1`,

  // ARGV: id, nome, agora, activeSince
  join: `${LIB}
local h = load()
if not h.createdAt then return ${ROOM_MISSING} end
local id, since = ARGV[1], tonumber(ARGV[4])
local writes = {}
local function set(field, value)
  h[field] = value
  writes[#writes + 1] = field
  writes[#writes + 1] = value
end
-- Promove antes de sentar: quem volta não recupera um cargo que já passou.
local admin = successor(h, since)
if admin ~= h.admin then set('admin', admin) end
local occupied = false
for field, value in pairs(h) do
  if string.sub(field, 1, 2) == 's:' and tonumber(value) >= since then occupied = true end
end
local round = h.round or '0'
if not occupied and h.revealed == round then set('round', bump(round)) end
local wasPresent = present(h, id, since)
set('p:' .. id, ARGV[2])
set('s:' .. id, ARGV[3])
if not wasPresent then
  local seq = bump(h.seq)
  set('seq', seq)
  set('j:' .. id, seq)
end
-- Com a mesa vazia, quem chega assume, salvo se o admin é o próprio.
admin = successor(h, since)
if admin ~= h.admin then set('admin', admin) end
set('ver', bump(h.ver))
redis.call('HSET', KEYS[1], unpack(writes))
${KEEP_ALIVE}
return 1`,

  // ARGV: id, último sinal, activeSince. Não promove o admin: a leitura já mostra o
  // admin em vigor (currentAdmin), e a próxima entrada, saída, revelação ou limpeza
  // grava a promoção, com o mesmo resultado.
  touch: `local f = redis.call('HMGET', KEYS[1], 'createdAt', 's:' .. ARGV[1])
if not f[1] then return ${ROOM_MISSING} end
if not f[2] or tonumber(f[2]) < tonumber(ARGV[3]) then return 0 end
redis.call('HSET', KEYS[1], 's:' .. ARGV[1], ARGV[2])
${KEEP_ALIVE}
return 1`,

  // ARGV: id, activeSince
  leave: `${LIB}
local h = load()
if not h.createdAt then return ${ROOM_MISSING} end
local id = ARGV[1]
redis.call('HDEL', KEYS[1], 'p:' .. id, 's:' .. id, 'v:' .. id, 'j:' .. id)
h['p:' .. id], h['s:' .. id], h['v:' .. id], h['j:' .. id] = nil, nil, nil, nil
local writes = { 'ver', bump(h.ver) }
local admin = successor(h, tonumber(ARGV[2]))
if admin ~= h.admin then
  writes[3] = 'admin'
  writes[4] = admin
end
redis.call('HSET', KEYS[1], unpack(writes))
return 1`,

  // ARGV: id, rodada, valor ('' retira o voto, gravado como voto vazio)
  vote: `${LIB}
local f = redis.call('HMGET', KEYS[1], 'createdAt', 'round', 'revealed', 'ver')
if not f[1] then return ${ROOM_MISSING} end
local round = f[2] or '0'
if round ~= ARGV[2] or f[3] == round then return 0 end
redis.call('HSET', KEYS[1], 'v:' .. ARGV[1], round .. ':' .. ARGV[3], 'ver', bump(f[4]))
${KEEP_ALIVE}
return 1`,

  // ARGV: rodada, id, activeSince
  reveal: `${LIB}
local h = load()
if not h.createdAt then return ${ROOM_MISSING} end
local writes = {}
local admin = successor(h, tonumber(ARGV[3]))
if admin ~= h.admin then
  writes[1] = 'admin'
  writes[2] = admin
end
local round = h.round or '0'
local result = 1
if admin ~= ARGV[2] then
  result = ${NOT_ADMIN}
elseif round ~= ARGV[1] then
  result = 0
else
  writes[#writes + 1] = 'revealed'
  writes[#writes + 1] = round
  writes[#writes + 1] = 'ver'
  writes[#writes + 1] = bump(h.ver)
end
if #writes > 0 then redis.call('HSET', KEYS[1], unpack(writes)) end
if result == 1 then ${KEEP_ALIVE} end
return result`,

  // ARGV: rodada, JSON do GIF
  setGif: `${LIB}
local f = redis.call('HMGET', KEYS[1], 'createdAt', 'round', 'revealed', 'gif:' .. ARGV[1], 'ver')
if not f[1] then return ${ROOM_MISSING} end
local round = f[2] or '0'
if round ~= ARGV[1] or f[3] ~= round or f[4] then return 0 end
redis.call('HSET', KEYS[1], 'gif:' .. round, ARGV[2], 'ver', bump(f[5]))
return 1`,

  // ARGV: rodada, activeSince, id
  clear: `${LIB}
local h = load()
if not h.createdAt then return ${ROOM_MISSING} end
local since = tonumber(ARGV[2])
local writes = {}
local admin = successor(h, since)
if admin ~= h.admin then
  writes[1] = 'admin'
  writes[2] = admin
end
local round = h.round or '0'
if admin ~= ARGV[3] or round ~= ARGV[1] then
  if #writes > 0 then redis.call('HSET', KEYS[1], unpack(writes)) end
  if admin ~= ARGV[3] then return ${NOT_ADMIN} end
  return 0
end
local drop = {}
for field, value in pairs(h) do
  if string.sub(field, 1, 2) == 'v:' or string.sub(field, 1, 4) == 'gif:' then
    drop[#drop + 1] = field
  elseif string.sub(field, 1, 2) == 's:' and tonumber(value) < since then
    local id = string.sub(field, 3)
    drop[#drop + 1] = field
    drop[#drop + 1] = 'p:' .. id
    drop[#drop + 1] = 'j:' .. id
  end
end
if #drop > 0 then redis.call('HDEL', KEYS[1], unpack(drop)) end
writes[#writes + 1] = 'round'
writes[#writes + 1] = bump(round)
writes[#writes + 1] = 'ver'
writes[#writes + 1] = bump(h.ver)
redis.call('HSET', KEYS[1], unpack(writes))
${KEEP_ALIVE}
return 1`,
} as const;

async function runScript(redis: Redis, key: string, script: keyof typeof SCRIPTS, args: string[]) {
  const result = await redis.eval(SCRIPTS[script], [key], args);
  if (result === ROOM_MISSING) throw new RoomNotFoundError();
  if (result === NOT_ADMIN) throw new NotRoomAdminError();
  return result === 1;
}

const roomKey = (code: string) => `scrum-poker:room:${code}`;
const KEEPALIVE_KEY = "scrum-poker:keepalive";

class RedisRoom implements RoomStore {
  constructor(
    private redis: Redis,
    private key: string,
  ) {}

  private run(script: keyof typeof SCRIPTS, ...args: string[]) {
    return runScript(this.redis, this.key, script, args);
  }

  async getAll() {
    // Com automaticDeserialization: false, o hgetall devolve a lista crua
    // [campo, valor, campo, valor...] em vez de um objeto.
    const flat = (await this.redis.hgetall(this.key)) as unknown as string[] | null;
    const fields: Record<string, string> = {};
    for (let i = 0; flat && i < flat.length; i += 2) fields[flat[i]] = flat[i + 1];
    return fields;
  }

  async join(id: string, name: string, now: number, activeSince: number) {
    await this.run("join", id, name, String(now), String(activeSince));
  }

  touch(id: string, lastSeen: number, activeSince: number) {
    return this.run("touch", id, String(lastSeen), String(activeSince));
  }

  async leave(id: string, activeSince: number) {
    await this.run("leave", id, String(activeSince));
  }

  vote(id: string, round: number, value: string | null) {
    return this.run("vote", id, String(round), value ?? "");
  }

  reveal(id: string, round: number, activeSince: number) {
    return this.run("reveal", String(round), id, String(activeSince));
  }

  setGif(round: number, gif: string) {
    return this.run("setGif", String(round), gif);
  }

  clear(id: string, round: number, activeSince: number) {
    return this.run("clear", String(round), String(activeSince), id);
  }
}

class RedisDirectory implements RoomDirectory {
  constructor(private redis: Redis) {}

  create(code: string, admin: string, now: number) {
    return runScript(this.redis, roomKey(code), "create", [String(now), admin]);
  }

  room(code: string) {
    return new RedisRoom(this.redis, roomKey(code));
  }

  async keepAlive(now: number) {
    await this.redis.set(KEEPALIVE_KEY, String(now), { ex: KEEPALIVE_TTL_SECONDS });
  }
}

class MemoryRoom implements RoomStore {
  data = new Map<string, string>();

  private requireRoom() {
    if (!this.data.has("createdAt")) throw new RoomNotFoundError();
  }

  private requireAdmin(id: string, activeSince: number) {
    this.requireRoom();
    this.promote(activeSince);
    if (this.data.get("admin") !== id) throw new NotRoomAdminError();
  }

  private promote(activeSince: number) {
    const admin = currentAdmin(Object.fromEntries(this.data), activeSince);
    if (admin) this.data.set("admin", admin);
  }

  private bump() {
    this.data.set("ver", String(Number(this.data.get("ver") ?? 0) + 1));
  }

  private get round() {
    return this.data.get("round") ?? "0";
  }

  private get revealed() {
    return this.data.get("revealed") === this.round;
  }

  async getAll() {
    return Object.fromEntries(this.data);
  }

  async join(id: string, name: string, now: number, activeSince: number) {
    this.requireRoom();
    this.promote(activeSince);
    const occupied = [...this.data].some(([k, v]) => k.startsWith("s:") && Number(v) >= activeSince);
    if (!occupied && this.revealed) this.data.set("round", String(Number(this.round) + 1));
    const wasPresent = Number(this.data.get(`s:${id}`) ?? 0) >= activeSince;
    this.data.set(`p:${id}`, name);
    this.data.set(`s:${id}`, String(now));
    if (!wasPresent) {
      const entry = String(Number(this.data.get("seq") ?? 0) + 1);
      this.data.set("seq", entry);
      this.data.set(`j:${id}`, entry);
    }
    this.promote(activeSince);
    this.bump();
  }

  async touch(id: string, lastSeen: number, activeSince: number) {
    this.requireRoom();
    if (Number(this.data.get(`s:${id}`) ?? 0) < activeSince) return false;
    this.data.set(`s:${id}`, String(lastSeen));
    return true;
  }

  async leave(id: string, activeSince: number) {
    this.requireRoom();
    for (const prefix of ["p", "s", "v", "j"]) this.data.delete(`${prefix}:${id}`);
    this.promote(activeSince);
    this.bump();
  }

  async vote(id: string, round: number, value: string | null) {
    this.requireRoom();
    if (this.round !== String(round) || this.revealed) return false;
    this.data.set(`v:${id}`, `${round}:${value ?? ""}`);
    this.bump();
    return true;
  }

  async reveal(id: string, round: number, activeSince: number) {
    this.requireAdmin(id, activeSince);
    if (this.round !== String(round)) return false;
    this.data.set("revealed", this.round);
    this.bump();
    return true;
  }

  async setGif(round: number, gif: string) {
    this.requireRoom();
    const field = `gif:${round}`;
    if (this.round !== String(round) || !this.revealed || this.data.has(field)) return false;
    this.data.set(field, gif);
    this.bump();
    return true;
  }

  async clear(id: string, round: number, activeSince: number) {
    this.requireAdmin(id, activeSince);
    if (this.round !== String(round)) return false;
    this.data.set("round", String(round + 1));
    for (const [field, value] of [...this.data]) {
      if (field.startsWith("v:") || field.startsWith("gif:")) this.data.delete(field);
      else if (field.startsWith("s:") && Number(value) < activeSince) {
        this.data.delete(field);
        this.data.delete(`p:${field.slice(2)}`);
        this.data.delete(`j:${field.slice(2)}`);
      }
    }
    this.bump();
    return true;
  }
}

/** Só funciona com um único processo (next dev). Na Vercel é obrigatório usar Redis. */
class MemoryDirectory implements RoomDirectory {
  private rooms = new Map<string, MemoryRoom>();

  async create(code: string, admin: string, now: number) {
    const room = this.room(code);
    if (room.data.has("createdAt")) return false;
    room.data.set("createdAt", String(now));
    room.data.set("admin", admin);
    return true;
  }

  room(code: string) {
    const room = this.rooms.get(code) ?? new MemoryRoom();
    this.rooms.set(code, room);
    return room;
  }

  async keepAlive() {}
}

/** Admin em vigor: o registrado, se presente, senão quem entrou primeiro entre os presentes. */
export function currentAdmin(fields: Record<string, string>, activeSince: number): string | null {
  const isPresent = (id: string) => Number(fields[`s:${id}`] ?? 0) >= activeSince;
  const { admin } = fields;
  if (admin && isPresent(admin)) return admin;

  const present = Object.keys(fields)
    .filter((key) => key.startsWith("j:") && isPresent(key.slice(2)))
    .sort((a, b) => Number(fields[a]) - Number(fields[b]));
  return present[0]?.slice(2) ?? admin ?? null;
}

export function createRedisStore(url: string, token: string): RoomDirectory {
  return new RedisDirectory(new Redis({ url, token, automaticDeserialization: false }));
}

export function createMemoryStore(): RoomDirectory {
  return new MemoryDirectory();
}

function createStore(): RoomDirectory {
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
  if (url && token) return createRedisStore(url, token);
  // Cada instância teria a própria sala: melhor falhar de forma visível do que
  // parecer funcionar e perder votos e participantes ao acaso.
  if (process.env.VERCEL) throw new Error("[scrum-poker] Redis não configurado.");
  return createMemoryStore();
}

const globalForStore = globalThis as unknown as { scrumPokerStore?: RoomDirectory };

export function getStore(): RoomDirectory {
  return (globalForStore.scrumPokerStore ??= createStore());
}
