import { NextResponse, type NextRequest } from "next/server";
import { getStore } from "@/lib/store";

export const dynamic = "force-dynamic";

/**
 * Chamada uma vez por dia pelo cron da Vercel (vercel.json). O Upstash arquiva bancos
 * gratuitos depois de 14 dias sem uso, e um time que só estima a cada sprint ficaria
 * no limite. Custa um comando por dia.
 *
 * Com CRON_SECRET definido, a Vercel envia `Authorization: Bearer <CRON_SECRET>` e a
 * rota recusa quem não o tiver.
 */
export async function GET(request: NextRequest) {
  const headers = { "Cache-Control": "no-store" };
  const secret = process.env.CRON_SECRET;
  if (secret && request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401, headers });
  }
  try {
    await getStore().keepAlive(Date.now());
    return new NextResponse(null, { status: 204, headers });
  } catch (error) {
    console.error("[scrum-poker]", error);
    return NextResponse.json({ error: "Redis indisponível." }, { status: 503, headers });
  }
}
