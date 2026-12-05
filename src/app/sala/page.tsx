"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { NameForm } from "@/components/JoinForm";
import { PokerRoom } from "@/components/PokerRoom";
import { normalizeRoomCode } from "@/lib/room-code";
import { announceLeft, loadUser, onLeftElsewhere, saveUser, type StoredUser } from "@/lib/user";

/** `/sala/<código>` é reescrito para esta página estática (next.config.ts), então o
 *  código vem da URL do navegador, e não dos parâmetros da rota. */
const codeFromUrl = () => normalizeRoomCode(window.location.pathname.split("/")[2] ?? "");

export default function RoomPage() {
  const router = useRouter();
  // Carregados só no cliente, depois da hidratação: dependem da URL e do localStorage.
  const [code, setCode] = useState<string | null>(null);
  const [user, setUser] = useState<StoredUser | null>(null);

  useEffect(() => {
    const fromUrl = codeFromUrl();
    if (!fromUrl) return router.replace("/");
    setCode(fromUrl);
    setUser(loadUser());
  }, [router]);

  useEffect(() => (code ? onLeftElsewhere(code, () => router.push("/")) : undefined), [code, router]);

  if (!code || !user) return null;

  if (!user.name) {
    return (
      <NameForm
        room={code}
        onJoin={(name) => {
          const next = { ...user, name };
          saveUser(next);
          setUser(next);
        }}
      />
    );
  }

  return (
    <PokerRoom
      room={code}
      user={user}
      onLeave={() => {
        announceLeft(code);
        router.push("/");
      }}
    />
  );
}
