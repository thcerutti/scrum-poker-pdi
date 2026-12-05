// @ts-expect-error módulo de teste em JS puro
import { startFakeUpstash } from "../../../../test/fake-upstash.mjs";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRedisStore, type RoomDirectory } from "@/lib/store";
import { GET } from "./route";

type Fake = { url: string; billed: () => number; close: () => void };

const request = (authorization?: string) =>
  new NextRequest("http://localhost/api/keepalive", { headers: authorization ? { authorization } : {} });

describe("keep-alive diário do Upstash", () => {
  let fake: Fake;

  afterEach(() => {
    vi.unstubAllEnvs();
    fake?.close();
  });

  const useFake = async () => {
    fake = await startFakeUpstash();
    (globalThis as { scrumPokerStore?: RoomDirectory }).scrumPokerStore = createRedisStore(fake.url, "t");
  };

  it("K01 custa um comando e não vai para cache", async () => {
    await useFake();

    const res = await GET(request());

    expect(res.status).toBe(204);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(fake.billed()).toBe(1);
  });

  it("K02 com CRON_SECRET, só aceita o cabeçalho que a Vercel envia", async () => {
    await useFake();
    vi.stubEnv("CRON_SECRET", "segredo");

    expect((await GET(request())).status).toBe(401);
    expect((await GET(request("Bearer outro"))).status).toBe(401);
    expect(fake.billed()).toBe(0);
    expect((await GET(request("Bearer segredo"))).status).toBe(204);
  });
});
