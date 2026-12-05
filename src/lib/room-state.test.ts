import { describe, expect, it } from "vitest";
import { withPrivate } from "./room-state";
import type { Participant, PublicRoomState, RoomState } from "./types";

const seat = (id: string, voted = false, vote: Participant["vote"] = null): Participant => ({
  id,
  name: id,
  voted,
  vote,
});

const pub = (over: Partial<PublicRoomState> = {}): PublicRoomState => ({
  ver: 5,
  round: 2,
  revealed: false,
  participants: [seat("eu", true), seat("ela")],
  adminId: "eu",
  gif: null,
  ...over,
});

const mine = (over: Partial<RoomState> = {}): RoomState => ({
  ...pub(),
  selfId: "eu",
  seated: true,
  myVote: "8",
  ...over,
});

describe("withPrivate: leitura pública mais o estado de quem está na tela", () => {
  it("mantém o próprio voto enquanto a rodada é a mesma e a mesa mostra o voto", () => {
    expect(withPrivate(pub({ ver: 6 }), mine())).toMatchObject({ selfId: "eu", seated: true, myVote: "8", ver: 6 });
  });

  it("descarta a leitura mais antiga que a tela, por exemplo vinda do cache da CDN", () => {
    const current = mine({ ver: 7 });
    expect(withPrivate(pub({ ver: 6, participants: [] }), current)).toBe(current);
  });

  it("aceita a leitura da mesma versão, que traz a presença atualizada", () => {
    expect(withPrivate(pub({ ver: 5, participants: [seat("ela")] }), mine()).seated).toBe(false);
  });

  it("esquece o voto quando a rodada muda ou a mesa mostra que ele foi retirado", () => {
    expect(withPrivate(pub({ ver: 6, round: 3, participants: [seat("eu")] }), mine()).myVote).toBeNull();
    expect(withPrivate(pub({ ver: 6, participants: [seat("eu", false)] }), mine()).myVote).toBeNull();
  });

  it("depois de revelar, o voto vem da própria mesa", () => {
    const revealed = pub({ ver: 6, revealed: true, participants: [seat("eu", true, "13")] });
    expect(withPrivate(revealed, mine({ myVote: null })).myVote).toBe("13");
  });

  it("antes da primeira ação não sabe quem é e não pede para entrar de novo", () => {
    expect(withPrivate(pub(), undefined)).toMatchObject({ selfId: null, seated: true, myVote: null });
  });

  it("voto dado em outra aba aparece como votado, sem a carta, até a aba saber o valor", () => {
    expect(withPrivate(pub({ ver: 6 }), mine({ myVote: null })).myVote).toBeNull();
  });
});
