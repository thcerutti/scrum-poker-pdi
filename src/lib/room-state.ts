import type { PublicRoomState, RoomState } from "./types";

/**
 * Junta a leitura pública da sala (GET, igual para todos e cacheada na CDN) ao que
 * só a própria pessoa sabe, vindo da última resposta de ação (`prev`).
 *
 * - Leitura com versão menor que a da tela é mais antiga (por exemplo, guardada na
 *   CDN antes de uma ação nossa): fica a tela atual, para não desfazer a ação.
 * - `selfId` vem das ações. Antes da primeira resposta, não se sabe quem somos, e
 *   `seated` fica `true` para a tela não entrar de novo à toa.
 * - O próprio voto vale enquanto a rodada for a mesma e a mesa mostrar que a pessoa
 *   votou. Depois de revelar, ele vem da própria mesa.
 */
export function withPrivate(pub: PublicRoomState, prev: RoomState | undefined): RoomState {
  if (prev && pub.ver < prev.ver) return prev;

  const selfId = prev?.selfId ?? null;
  const seat = selfId ? pub.participants.find((p) => p.id === selfId) : undefined;
  const myVote = pub.revealed
    ? (seat?.vote ?? null)
    : seat?.voted && prev?.round === pub.round
      ? prev.myVote
      : null;

  return { ...pub, selfId, seated: selfId ? seat !== undefined : true, myVote };
}
