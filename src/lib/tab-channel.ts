import type { RoomState } from "./types";

/**
 * Mensagens entre as abas do mesmo navegador na mesma sala. O `selfId` identifica a
 * pessoa: com o localStorage bloqueado, cada aba é uma pessoa diferente e ignora as
 * mensagens das outras.
 */
export type TabMessage =
  /** A aba está fechando ou pausou por inatividade: as outras dão sinal de vida logo,
   *  para a pessoa não sair da mesa enquanto usa a sala nelas. */
  | { type: "closing"; selfId: string }
  /** Resposta de uma ação (votar, entrar...): as outras abas mostram o mesmo estado,
   *  inclusive o voto, que a leitura pública não traz antes de revelar. */
  | { type: "state"; state: RoomState };

export interface TabChannel {
  post(message: TabMessage): void;
  close(): void;
}

export function openTabChannel(room: string, onMessage: (message: TabMessage) => void): TabChannel {
  try {
    const channel = new BroadcastChannel(`scrum-poker:${room}`);
    channel.onmessage = (event: MessageEvent<TabMessage>) => onMessage(event.data);
    return { post: (message) => channel.postMessage(message), close: () => channel.close() };
  } catch {
    // Sem BroadcastChannel, cada aba segue sozinha: no pior caso, fechar uma aba
    // duplicada faz a pessoa sair e entrar de novo no próximo sinal de vida.
    return { post: () => {}, close: () => {} };
  }
}
