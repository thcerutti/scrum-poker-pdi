import type { CardValue } from "./deck";

export interface Participant {
  id: string;
  name: string;
  voted: boolean;
  /** Só é preenchido depois que a rodada é revelada. */
  vote: CardValue | null;
}

/** GIF do KLIPY sorteado por quem revelou; todos veem o mesmo. */
export interface RevealGif {
  url: string;
  width: number;
  height: number;
  title: string;
}

/**
 * O que a leitura da sala (GET) devolve: igual para todos, por isso a CDN pode
 * guardar a resposta e servi-la a todos da sala.
 */
export interface PublicRoomState {
  /** Sobe a cada escrita que muda a mesa: a tela descarta leituras mais antigas. */
  ver: number;
  round: number;
  revealed: boolean;
  participants: Participant[];
  /** Id público do admin: só essa pessoa revela e limpa a votação. */
  adminId: string | null;
  /** Só existe depois de revelada a rodada atual. */
  gif: RevealGif | null;
}

/** O que as ações (POST) devolvem: o estado público mais o de quem fez a ação. */
export interface RoomState extends PublicRoomState {
  /** Id público de quem fez a requisição, para se reconhecer na mesa. */
  selfId: string | null;
  /** Se quem fez a requisição está na mesa. */
  seated: boolean;
  /** Voto de quem fez a requisição na rodada atual (mesmo antes de revelar). */
  myVote: CardValue | null;
}

export type RoomAction =
  | { action: "join"; pid: string; name: string }
  | { action: "heartbeat"; pid: string }
  | { action: "away"; pid: string }
  | { action: "leave"; pid: string }
  | { action: "vote"; pid: string; round: number; value: CardValue | null }
  | { action: "reveal"; pid: string; round: number }
  | { action: "gif"; pid: string; round: number; gif: RevealGif }
  | { action: "clear"; pid: string; round: number };
