"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import Alert from "@mui/material/Alert";
import AppBar from "@mui/material/AppBar";
import Avatar from "@mui/material/Avatar";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import CircularProgress from "@mui/material/CircularProgress";
import Container from "@mui/material/Container";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogContentText from "@mui/material/DialogContentText";
import DialogTitle from "@mui/material/DialogTitle";
import IconButton from "@mui/material/IconButton";
import LinearProgress from "@mui/material/LinearProgress";
import Paper from "@mui/material/Paper";
import Snackbar from "@mui/material/Snackbar";
import Stack from "@mui/material/Stack";
import Toolbar from "@mui/material/Toolbar";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { keyframes } from "@mui/material/styles";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import LogoutIcon from "@mui/icons-material/Logout";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import StyleIcon from "@mui/icons-material/Style";
import VisibilityIcon from "@mui/icons-material/Visibility";
import { analyzeVotes, CARD_VALUES, type CardValue } from "@/lib/deck";
import { fetchRevealGif } from "@/lib/klipy";
import { withPrivate } from "@/lib/room-state";
import { openTabChannel, type TabChannel } from "@/lib/tab-channel";
import type { PublicRoomState, RoomAction, RoomState } from "@/lib/types";
import { SelectableCard } from "./PokerCard";
import { GifCard } from "./GifCard";
import { ResultPanel } from "./ResultPanel";
import { Seat } from "./Seat";

const POLL_INTERVAL_MS = 1500;
/** Sala quieta (sem mudança nem interação há QUIET_AFTER_MS): lê a cada 5 s. */
const QUIET_POLL_INTERVAL_MS = 5000;
const QUIET_AFTER_MS = 5 * 60_000;
/** Sem mudança nem interação por esse tempo, a pessoa sai da mesa e a tela para de ler a sala. */
const IDLE_AFTER_MS = 30 * 60_000;
/** Bem abaixo dos 150 s de tolerância do servidor, mesmo com o navegador limitando os
 *  timers de abas em segundo plano a um por minuto. */
const HEARTBEAT_INTERVAL_MS = 30_000;
/** Outra aba da mesma pessoa fechou e avisou o servidor ("away"): a pessoa sairia em
 *  20 s. Estes sinais chegam depois do aviso e a mantêm na mesa. */
const SIBLING_CLOSED_BEATS_MS = [3_000, 12_000];
const RETRY_INTERVAL_MS = 3000;
const ACTIVITY_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "focus"] as const;

// Halo no acento chamando para revelar; não é sombra de elevação.
const pulse = keyframes`
  0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--sp-acento) 55%, transparent); }
  70% { box-shadow: 0 0 0 12px color-mix(in srgb, var(--sp-acento) 0%, transparent); }
  100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--sp-acento) 0%, transparent); }
`;

/** A sala expirou ou o link está errado. */
class RoomGoneError extends Error {}

class ConflictError extends Error {
  constructor(message: string, public state: RoomState) {
    super(message);
  }
}

/** A leitura é pública e pode vir do cache da CDN (até 1 s de atraso). */
async function fetchPublicState(url: string): Promise<PublicRoomState> {
  const res = await fetch(url, { cache: "no-store" });
  if (res.status === 404) throw new RoomGoneError();
  if (!res.ok) throw new Error("Falha ao carregar a sala.");
  return res.json();
}

async function postAction<T = RoomState>(url: string, payload: RoomAction): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error("Sem conexão com a sala. Tente novamente.");
  }
  const json = await res.json().catch(() => null);
  if (res.status === 409 && json?.state) throw new ConflictError(json.error, json.state);
  if (!res.ok) throw new Error(json?.error ?? "Algo deu errado. Tente novamente.");
  return json;
}

interface PokerRoomProps {
  room: string;
  user: { id: string; name: string };
  onLeave: () => void;
}

export function PokerRoom({ room, user, onLeave }: PokerRoomProps) {
  const api = `/api/rooms/${room}`;
  const { cache } = useSWRConfig();
  const current = useCallback(() => cache.get(api)?.data as RoomState | undefined, [cache, api]);
  /** Última interação na página ou mudança na sala: decide o ritmo da leitura e a inatividade. */
  const lastActivity = useRef(Date.now());
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  const channel = useRef<TabChannel | null>(null);

  // A leitura é igual para todos; o que só esta pessoa sabe (selfId, voto) vem do cache,
  // preenchido pelas respostas das ações.
  const fetcher = useCallback(
    async (url: string) => withPrivate(await fetchPublicState(url), current()),
    [current],
  );

  // A identidade muda junto com `paused`: é o que faz o SWR religar o polling ao voltar.
  const refreshInterval = useCallback(() => {
    if (pausedRef.current) return 0;
    return Date.now() - lastActivity.current >= QUIET_AFTER_MS ? QUIET_POLL_INTERVAL_MS : POLL_INTERVAL_MS;
  }, [paused]);

  const { data, error, mutate } = useSWR<RoomState>(api, fetcher, {
    refreshInterval,
    // Tem que ser menor que o polling; igual ao padrão (2 s), um a cada dois ciclos seria descartado.
    dedupingInterval: POLL_INTERVAL_MS - 500,
    // Sem isso, offline o polling só pararia, sem erro nem aviso na tela.
    refreshWhenOffline: true,
    keepPreviousData: true,
    onErrorRetry: (retryError, _key, _config, revalidate, { retryCount }) => {
      if (retryError instanceof RoomGoneError) return;
      // Pausada por inatividade, a tela não insiste: volta a ler quando a pessoa voltar.
      setTimeout(() => !pausedRef.current && revalidate({ retryCount }), RETRY_INTERVAL_MS);
    },
  });
  const [confirmClear, setConfirmClear] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  /** Mostra o estado vindo de uma ação e o repassa às outras abas da mesma pessoa. */
  const share = useCallback((state: RoomState) => channel.current?.post({ type: "state", state }), []);

  const join = useCallback(async () => {
    const state = await postAction(api, { action: "join", pid: user.id, name: user.name });
    mutate(state, { revalidate: false });
    share(state);
  }, [api, user.id, user.name, mutate, share]);

  // Presença: entra ao abrir, renova periodicamente, avisa ao fechar a aba e sai da
  // mesa depois de muito tempo sem uso.
  useEffect(() => {
    const enter = () => join().catch(() => {});
    const beat = () => {
      if (pausedRef.current) return;
      postAction<{ seated: boolean }>(api, { action: "heartbeat", pid: user.id })
        .then(({ seated }) => (seated || pausedRef.current ? undefined : join()))
        .catch(() => {});
    };

    /** Avisa as outras abas da mesma pessoa que esta deixou de dar sinal de vida. */
    const announceClosing = () => {
      const selfId = current()?.selfId;
      if (selfId) channel.current?.post({ type: "closing", selfId });
    };
    const pause = () => {
      pausedRef.current = true;
      setPaused(true);
      // Como fechar a aba: a pessoa sai depois da tolerância, com o voto guardado, a
      // menos que esteja usando a sala em outra aba.
      postAction(api, { action: "away", pid: user.id }).catch(() => {});
      announceClosing();
    };
    const resume = () => {
      pausedRef.current = false;
      setPaused(false);
      enter();
    };
    const onActivity = () => {
      const wasQuiet = Date.now() - lastActivity.current >= QUIET_AFTER_MS;
      lastActivity.current = Date.now();
      if (pausedRef.current) resume();
      // Sai do ritmo lento na hora, sem esperar o próximo ciclo de 5 s.
      else if (wasQuiet) mutate();
    };
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      const wasPaused = pausedRef.current;
      onActivity();
      if (!wasPaused) enter();
    };
    const onPageShow = (event: PageTransitionEvent) => event.persisted && enter();
    // "away" e não "leave": isto também dispara ao recarregar ou fechar uma aba
    // duplicada, e nesses casos a pessoa continua na mesa com o voto.
    const onPageHide = () => {
      navigator.sendBeacon(api, JSON.stringify({ action: "away", pid: user.id } satisfies RoomAction));
      announceClosing();
    };
    const onTick = () => {
      if (Date.now() - lastActivity.current < IDLE_AFTER_MS) beat();
      else if (!pausedRef.current) pause();
    };

    const siblingBeats: ReturnType<typeof setTimeout>[] = [];
    channel.current = openTabChannel(room, (message) => {
      const mine = current();
      if (message.type === "closing") {
        if (message.selfId !== mine?.selfId) return;
        for (const delay of SIBLING_CLOSED_BEATS_MS) siblingBeats.push(setTimeout(beat, delay));
      } else if (message.state.selfId === mine?.selfId && message.state.ver >= (mine?.ver ?? 0)) {
        mutate(message.state, { revalidate: false });
      }
    });

    enter();
    const interval = setInterval(onTick, HEARTBEAT_INTERVAL_MS);
    for (const name of ACTIVITY_EVENTS) window.addEventListener(name, onActivity, { passive: true });
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      clearInterval(interval);
      siblingBeats.forEach(clearTimeout);
      channel.current?.close();
      channel.current = null;
      for (const name of ACTIVITY_EVENTS) window.removeEventListener(name, onActivity);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [api, room, join, user.id, mutate, current]);

  // Uma mudança na sala também conta como atividade: quem acompanha sem mexer não sai.
  const ver = data?.ver;
  useEffect(() => {
    lastActivity.current = Date.now();
  }, [ver]);

  // Se saímos da mesa (ex.: aba ficou muito tempo suspensa), volta sozinho.
  const seated = data?.seated ?? true;
  useEffect(() => {
    if (!seated && !paused) join().catch(() => {});
  }, [seated, paused, join]);

  // A rodada mudou com o diálogo aberto: confirmar agora limparia a rodada seguinte.
  const currentRound = data?.round;
  useEffect(() => setConfirmClear(false), [currentRound]);

  const isAdmin = data?.selfId != null && data.selfId === data.adminId;
  const wasAdmin = useRef<boolean | null>(null);
  useEffect(() => {
    if (!data) return;
    if (wasAdmin.current === false && isAdmin) setToast("Agora você é admin da sala.");
    wasAdmin.current = isAdmin;
  }, [data, isAdmin]);

  const run = useCallback(
    async (payload: RoomAction, optimisticData?: (current: RoomState) => RoomState) => {
      try {
        const state = await mutate(postAction(api, payload), {
          optimisticData: optimisticData && ((current) => (current ? optimisticData(current) : current!)),
          rollbackOnError: true,
          revalidate: false,
        });
        if (state) share(state);
        return state;
      } catch (e) {
        if (e instanceof ConflictError) mutate(e.state, { revalidate: false });
        setToast(e instanceof Error ? e.message : "Algo deu errado.");
        return undefined;
      }
    },
    [api, mutate, share],
  );

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setToast("Link da sala copiado.");
    } catch {
      setToast(`Copie o link: ${window.location.href}`);
    }
  };

  const analysis = useMemo(
    () =>
      data?.revealed
        ? analyzeVotes(
            data.participants.flatMap((p) => (p.vote ? [p.vote] : [])),
            data.participants.length,
          )
        : null,
    [data],
  );

  if (error instanceof RoomGoneError) {
    return (
      <Box sx={{ minHeight: "100dvh", display: "grid", placeItems: "center", p: 2, textAlign: "center" }}>
        <Stack spacing={2} sx={{ alignItems: "center" }}>
          <Typography variant="h5" component="h1" sx={{ fontWeight: 700 }}>
            Sala não encontrada
          </Typography>
          <Typography sx={{ color: "text.secondary" }}>
            O código {room} não existe ou a sala expirou depois de um dia sem uso.
          </Typography>
          <Button variant="contained" onClick={onLeave}>
            Voltar ao início
          </Button>
        </Stack>
      </Box>
    );
  }

  if (!data) {
    return (
      <Box sx={{ minHeight: "100dvh", display: "grid", placeItems: "center" }}>
        {error ? <Typography>Não foi possível conectar à sala.</Typography> : <CircularProgress />}
      </Box>
    );
  }

  const { round, revealed, participants, myVote, selfId, adminId } = data;
  const votedCount = participants.filter((p) => p.voted).length;
  const allVoted = participants.length > 0 && votedCount === participants.length;
  const admin = participants.find((p) => p.id === adminId);

  const vote = (value: CardValue) => {
    const next = myVote === value ? null : value;
    run({ action: "vote", pid: user.id, round, value: next }, (current) => ({
      ...current,
      myVote: next,
      participants: current.participants.map((p) => (p.id === selfId ? { ...p, voted: next !== null } : p)),
    }));
  };

  const reveal = async () => {
    // Sem atualização otimista: os valores só existem na resposta, e a tela mostraria "Nenhum voto".
    const state = await run({ action: "reveal", pid: user.id, round });
    if (!state?.revealed || state.gif) return;
    // Quem revela busca o GIF (o KLIPY exige a busca no navegador) e o compartilha com a sala.
    const votes = state.participants.flatMap((p) => (p.vote ? [p.vote] : []));
    const { level } = analyzeVotes(votes, state.participants.length);
    const gif = await fetchRevealGif(level, user.id).catch(() => null);
    if (gif) run({ action: "gif", pid: user.id, round: state.round, gif });
  };

  const clear = () => {
    setConfirmClear(false);
    run({ action: "clear", pid: user.id, round }, (current) => ({
      ...current,
      round: current.round + 1,
      revealed: false,
      myVote: null,
      gif: null,
      participants: current.participants.map((p) => ({ ...p, voted: false, vote: null })),
    }));
  };

  const leave = () => {
    postAction(api, { action: "leave", pid: user.id }).catch(() => {});
    onLeave();
  };

  const extremeOf = (v: CardValue | null) =>
    analysis?.level !== "divergent" ? null : v === analysis.min ? "min" : v === analysis.max ? "max" : null;

  return (
    <Box sx={{ minHeight: "100dvh" }}>
      <AppBar position="sticky" elevation={2}>
        <Toolbar>
          <StyleIcon sx={{ mr: 1.5 }} />
          <Typography variant="h6" component="h1" noWrap sx={{ flexGrow: 1, fontWeight: 700 }}>
            Scrum Poker
          </Typography>
          <Tooltip title="Copiar link da sala">
            <Button
              color="inherit"
              onClick={copyLink}
              endIcon={<ContentCopyIcon />}
              aria-label={`Copiar link da sala ${room}`}
              sx={{ mr: 1, flexShrink: 0 }}
            >
              {room}
            </Button>
          </Tooltip>
          <Chip
            avatar={<Avatar>{user.name[0]?.toUpperCase()}</Avatar>}
            label={user.name}
            sx={{ mr: 1, display: { xs: "none", sm: "flex" }, maxWidth: 260 }}
          />
          <Tooltip title="Sair / trocar nome">
            <IconButton color="inherit" onClick={leave} aria-label="Sair">
              <LogoutIcon />
            </IconButton>
          </Tooltip>
        </Toolbar>
      </AppBar>

      <Container maxWidth="lg" sx={{ py: { xs: 2, sm: 4 } }}>
        {/* Seções empilhadas na largura toda: lado a lado, a altura do resultado
            (que cresce com o GIF) deixava um vão embaixo da mesa. */}
        <Stack spacing={3}>
          {paused && (
            <Alert severity="info" variant="outlined">
              Você saiu da mesa por inatividade. Mexa o mouse ou toque na tela para voltar.
            </Alert>
          )}
          {error && !paused && (
            <Alert severity="warning" variant="outlined">
              Sem conexão com a sala. Tentando reconectar…
            </Alert>
          )}

          <Paper sx={{ p: { xs: 2, sm: 3 } }}>
            <Stack direction="row" sx={{ alignItems: "baseline", justifyContent: "space-between", mb: 1 }}>
              <Typography variant="h6" component="h2" sx={{ fontWeight: 700 }}>
                Mesa
              </Typography>
              <Typography variant="body2" sx={{ color: "text.secondary" }}>
                {votedCount} de {participants.length} votaram
              </Typography>
            </Stack>
            <LinearProgress
              variant="determinate"
              value={participants.length ? (votedCount / participants.length) * 100 : 0}
              sx={{ height: 6, borderRadius: 3, mb: 3 }}
            />

            <Box
              sx={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(84px, 1fr))",
                gap: { xs: 2, sm: 3 },
                justifyItems: "center",
                mb: 3,
              }}
            >
              {participants.map((p) => (
                <Seat key={p.id} participant={p} revealed={revealed} isMe={p.id === selfId} isAdmin={p.id === adminId} extreme={extremeOf(p.vote)} />
              ))}
            </Box>

            {isAdmin ? (
              <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5} sx={{ justifyContent: "center" }}>
                <Button
                  variant="contained"
                  size="large"
                  startIcon={<VisibilityIcon />}
                  onClick={reveal}
                  disabled={revealed || votedCount === 0}
                  sx={{ minWidth: 220, animation: allVoted && !revealed ? `${pulse} 1.6s infinite` : "none" }}
                >
                  {revealed
                    ? "Votos revelados"
                    : allVoted
                      ? "Todos votaram: revelar!"
                      : `Revelar votos (${votedCount}/${participants.length})`}
                </Button>
                <Button
                  variant="outlined"
                  size="large"
                  startIcon={<RestartAltIcon />}
                  onClick={() => setConfirmClear(true)}
                >
                  Limpar votação
                </Button>
              </Stack>
            ) : (
              <Typography variant="body2" sx={{ color: "text.secondary", textAlign: "center" }}>
                {!admin
                  ? "Aguardando o admin da sala."
                  : revealed
                    ? `${admin.name} vai iniciar a próxima rodada.`
                    : `${admin.name} vai revelar os votos.`}
              </Typography>
            )}
          </Paper>

          {revealed && analysis && (
            <Paper sx={{ p: { xs: 2, sm: 3 } }}>
              <Typography variant="h6" component="h2" sx={{ fontWeight: 700, mb: 2 }}>
                Resultado
              </Typography>
              <Box
                sx={{
                  display: "grid",
                  gap: 3,
                  gridTemplateColumns: { xs: "1fr", md: data.gif ? "minmax(0, 1fr) minmax(0, 1fr)" : "1fr" },
                  alignItems: "center",
                }}
              >
                <ResultPanel analysis={analysis} />
                {data.gif && <GifCard gif={data.gif} />}
              </Box>
            </Paper>
          )}
        </Stack>

        <Paper sx={{ p: { xs: 2, sm: 3 }, mt: 3 }}>
          <Typography variant="h6" component="h2" sx={{ fontWeight: 700 }}>
            Suas cartas
          </Typography>
          <Typography variant="body2" sx={{ color: "text.secondary", mb: 3 }}>
            {revealed
              ? isAdmin
                ? "Votos revelados. Limpe a votação para começar uma nova rodada."
                : "Votos revelados. Aguarde a próxima rodada."
              : myVote
                ? "Voto registrado. Clique na mesma carta para retirar ou em outra para trocar."
                : "Escolha uma carta: quanto mais partes a entrega tiver, mais pontos."}
          </Typography>
          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: { xs: "repeat(4, 1fr)", md: "repeat(8, 1fr)" },
              gap: { xs: 1.5, sm: 2.5 },
              pt: 2,
              maxWidth: 1000,
              mx: "auto",
            }}
          >
            {CARD_VALUES.map((value) => (
              <SelectableCard
                key={value}
                value={value}
                selected={myVote === value}
                disabled={revealed}
                onSelect={vote}
              />
            ))}
          </Box>
        </Paper>
      </Container>

      <Dialog open={confirmClear} onClose={() => setConfirmClear(false)}>
        <DialogTitle>Limpar votação?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            Os votos desta rodada serão apagados para todos os participantes e uma nova rodada começará.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmClear(false)}>Cancelar</Button>
          {/* desabilitado na animação de saída: um clique duplo não dispara duas vezes */}
          <Button onClick={clear} variant="contained" autoFocus disabled={!confirmClear}>
            Limpar
          </Button>
        </DialogActions>
      </Dialog>

      <Snackbar
        open={toast !== null}
        autoHideDuration={4000}
        onClose={() => setToast(null)}
        message={toast}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
      />
    </Box>
  );
}
