import {
  createClient,
  type SupabaseClient,
  type User,
} from "@supabase/supabase-js";
import { useEffect, useMemo, useState } from "preact/hooks";
import AozoraRubyText from "../components/AozoraRubyText.tsx";
import LoginForm, { type AuthProfile } from "./LoginForm.tsx";

type Props = {
  roomId: string;
  supabaseUrl: string;
  supabaseAnonKey: string;
  isConfigured: boolean;
};

type ViewState =
  | "checking"
  | "needs-auth"
  | "joining"
  | "ready"
  | "saving"
  | "error";

type RoomState = {
  id: string;
  ownerId: string;
  status: "waiting" | "started";
  pageCount: number;
  currentPhase: "waiting" | "title" | "page" | "finished";
  currentPage: number;
  timerMinutes: number | null;
  phaseStartedAt: string | null;
  assignmentMode: "fixed" | "random";
};

type Member = {
  userId: string;
  username: string;
  joinedAt: string;
  hasSubmitted: boolean;
};

type Assignment = {
  novelId: string;
  title: string;
  previousPage: string | null;
};

type GameState = {
  room: RoomState;
  members: Member[];
  assignment: Assignment | null;
  hasSubmitted: boolean;
  ownTitle: string | null;
  ownPageBody: string | null;
  results: FinishedNovel[];
};

type FinishedNovel = {
  novelId: string;
  title: string;
  ownerUsername: string;
  pages: FinishedPage[];
};

type FinishedPage = {
  pageNumber: number;
  body: string;
  authorUsername: string;
};

function makeClient(
  supabaseUrl: string,
  supabaseAnonKey: string,
): SupabaseClient | null {
  if (!supabaseUrl || !supabaseAnonKey) return null;

  return createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      autoRefreshToken: true,
      detectSessionInUrl: false,
      persistSession: true,
    },
  });
}

function clampPageCount(value: number) {
  return Math.min(20, Math.max(1, value));
}

export default function RoomLobby(
  { roomId, supabaseUrl, supabaseAnonKey, isConfigured }: Props,
) {
  const [viewState, setViewState] = useState<ViewState>(
    isConfigured ? "checking" : "error",
  );
  const [user, setUser] = useState<User | null>(null);
  const [gameState, setGameState] = useState<GameState | null>(null);
  const [pageCountInput, setPageCountInput] = useState(8);
  const [timerInput, setTimerInput] = useState("");
  const [assignmentModeInput, setAssignmentModeInput] = useState<
    "fixed" | "random"
  >("fixed");
  const [titleInput, setTitleInput] = useState("");
  const [bodyInput, setBodyInput] = useState("");
  const [message, setMessage] = useState("");
  const [now, setNow] = useState(Date.now());
  const [loadedDraftKey, setLoadedDraftKey] = useState("");

  const supabase = useMemo(
    () => makeClient(supabaseUrl, supabaseAnonKey),
    [supabaseUrl, supabaseAnonKey],
  );

  const roomUrl = typeof location === "undefined" ? "" : location.href;
  const room = gameState?.room ?? null;
  const members = gameState?.members ?? [];
  const isOwner = Boolean(user && room && user.id === room.ownerId);
  const timerRemainingMs = room?.currentPhase === "page" &&
      room.timerMinutes && room.phaseStartedAt
    ? Math.max(
      0,
      new Date(room.phaseStartedAt).getTime() +
        room.timerMinutes * 60 * 1000 - now,
    )
    : null;

  async function joinRoom(client: SupabaseClient) {
    const { error } = await client.rpc("join_room", {
      target_room_id: roomId,
    });

    if (error) {
      setMessage(error.message);
      setViewState("error");
      return false;
    }

    return true;
  }

  async function loadGameState(client: SupabaseClient) {
    const { data, error } = await client.rpc("get_room_game_state", {
      target_room_id: roomId,
    });

    if (error || !data) {
      setMessage(error?.message ?? "ゲーム状態を取得できません。");
      setViewState("error");
      return;
    }

    const nextState = data as GameState;
    setGameState(nextState);
    setPageCountInput(nextState.room.pageCount);
    setAssignmentModeInput(nextState.room.assignmentMode);
    setTimerInput(
      nextState.room.timerMinutes === null
        ? ""
        : String(nextState.room.timerMinutes),
    );
    setViewState("ready");
  }

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!gameState || !user) return;

    const draftKey = [
      user.id,
      gameState.room.currentPhase,
      gameState.room.currentPage,
      gameState.ownTitle ?? "",
      gameState.ownPageBody ?? "",
    ].join(":");

    if (draftKey === loadedDraftKey) return;

    if (gameState.room.currentPhase === "title") {
      setTitleInput(gameState.ownTitle ?? "");
    }

    if (gameState.room.currentPhase === "page") {
      setBodyInput(gameState.ownPageBody ?? "");
    }

    setLoadedDraftKey(draftKey);
  }, [gameState, user, loadedDraftKey]);

  useEffect(() => {
    if (!isConfigured || !supabase) {
      setMessage("SUPABASE_URL と SUPABASE_ANON_KEY を設定してください。");
      setViewState("error");
      return;
    }

    let isMounted = true;
    const client = supabase;

    async function boot() {
      const { data, error } = await client.auth.getSession();
      if (!isMounted) return;

      if (error) {
        setMessage(error.message);
        setViewState("error");
        return;
      }

      const sessionUser = data.session?.user ?? null;
      if (!sessionUser) {
        setViewState("needs-auth");
        return;
      }

      setUser(sessionUser);
      setViewState("joining");
      const joined = await joinRoom(client);
      if (!joined || !isMounted) return;
      await loadGameState(client);
    }

    boot();

    return () => {
      isMounted = false;
    };
  }, [isConfigured, supabase, roomId]);

  useEffect(() => {
    if (!supabase || !user || viewState === "needs-auth") return;

    const reload = () => loadGameState(supabase);
    const channel = supabase
      .channel(`room-game:${roomId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "room_members",
          filter: `room_id=eq.${roomId}`,
        },
        reload,
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "rooms",
          filter: `id=eq.${roomId}`,
        },
        reload,
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "novels",
          filter: `room_id=eq.${roomId}`,
        },
        reload,
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "novel_pages",
          filter: `room_id=eq.${roomId}`,
        },
        reload,
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "novel_page_assignments",
          filter: `room_id=eq.${roomId}`,
        },
        reload,
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [supabase, user, roomId, viewState]);

  async function handleAuthenticated(authProfile: AuthProfile) {
    if (!supabase) return;
    setUser(authProfile.user);
    setViewState("joining");
    const joined = await joinRoom(supabase);
    if (!joined) return;
    await loadGameState(supabase);
  }

  async function handleCopyUrl() {
    await navigator.clipboard.writeText(roomUrl);
    setMessage("URLをコピーしました。");
  }

  async function handleSetPageCount() {
    if (!supabase) return;

    setMessage("");
    setViewState("saving");
    const { error } = await supabase.rpc("set_room_page_count", {
      target_room_id: roomId,
      next_page_count: clampPageCount(pageCountInput),
    });

    if (error) {
      setMessage(error.message);
      setViewState("ready");
      return;
    }

    await loadGameState(supabase);
  }

  async function handleSetTimer() {
    if (!supabase) return;

    setMessage("");
    setViewState("saving");
    const { error } = await supabase.rpc("set_room_writing_timer", {
      target_room_id: roomId,
      next_timer_minutes: timerInput === "" ? null : Number(timerInput),
    });

    if (error) {
      setMessage(error.message);
      setViewState("ready");
      return;
    }

    await loadGameState(supabase);
  }

  async function handleSetAssignmentMode() {
    if (!supabase) return;

    setMessage("");
    setViewState("saving");
    const { error } = await supabase.rpc("set_room_assignment_mode", {
      target_room_id: roomId,
      next_assignment_mode: assignmentModeInput,
    });

    if (error) {
      setMessage(error.message);
      setViewState("ready");
      return;
    }

    await loadGameState(supabase);
  }

  async function handleStartGame() {
    if (!supabase) return;

    setMessage("");
    setViewState("saving");
    const { error } = await supabase.rpc("start_game", {
      target_room_id: roomId,
    });

    if (error) {
      setMessage(error.message);
      setViewState("ready");
      return;
    }

    await loadGameState(supabase);
  }

  async function handleSubmitTitle(event: Event) {
    event.preventDefault();
    if (!supabase) return;

    setMessage("");
    setViewState("saving");
    const { error } = await supabase.rpc("submit_title", {
      target_room_id: roomId,
      next_title: titleInput,
    });

    if (error) {
      setMessage(error.message);
      setViewState("ready");
      return;
    }

    await loadGameState(supabase);
  }

  async function handleSubmitPage(event: Event) {
    event.preventDefault();
    if (!supabase) return;

    setMessage("");
    setViewState("saving");
    const { error } = await supabase.rpc("submit_page", {
      target_room_id: roomId,
      next_body: bodyInput,
    });

    if (error) {
      setMessage(error.message);
      setViewState("ready");
      return;
    }

    await loadGameState(supabase);
  }

  function handleBackHome() {
    globalThis.location.href = "/";
  }

  function formatRemaining(ms: number) {
    const totalSeconds = Math.ceil(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${String(seconds).padStart(2, "0")}`;
  }

  if (viewState === "checking" || viewState === "joining") {
    return (
      <div class="auth-card" aria-live="polite">
        <p class="status-text">
          {viewState === "checking"
            ? "セッションを確認しています。"
            : "部屋に参加しています。"}
        </p>
      </div>
    );
  }

  if (viewState === "needs-auth") {
    return (
      <LoginForm
        supabaseUrl={supabaseUrl}
        supabaseAnonKey={supabaseAnonKey}
        isConfigured={isConfigured}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  if (!room) {
    return (
      <div class="auth-card">
        <p class="form-message" role="alert">
          {message || "部屋を読み込めません。"}
        </p>
      </div>
    );
  }

  return (
    <div class="auth-card lobby-card">
      <p class="status-label">
        {room.currentPhase === "waiting" && "待合中"}
        {room.currentPhase === "title" && "タイトル提出"}
        {room.currentPhase === "page" &&
          `${room.currentPage}ページ目 / ${room.pageCount}ページ`}
        {room.currentPhase === "finished" && "完了"}
      </p>

      <h2>部屋</h2>
      <p class="muted">
        この URL を共有すると、友だちが同じ部屋に参加できます。
      </p>
      {room.currentPhase !== "waiting" && (
        <p class="muted">
          執筆順: {room.assignmentMode === "random" ? "ランダム順" : "固定順"}
        </p>
      )}

      <div class="share-row">
        <input type="text" value={roomUrl} readOnly aria-label="部屋のURL" />
        <button
          type="button"
          class="secondary-button compact-button"
          onClick={handleCopyUrl}
        >
          コピー
        </button>
      </div>

      {room.currentPhase === "waiting" && (
        <div class="setting-row">
          <label class="field-label" htmlFor="page-count">
            ページ数
          </label>
          <div class="share-row">
            <input
              id="page-count"
              type="number"
              min={1}
              max={20}
              value={pageCountInput}
              disabled={!isOwner || viewState === "saving"}
              onInput={(event) =>
                setPageCountInput(
                  clampPageCount(
                    Number((event.currentTarget as HTMLInputElement).value),
                  ),
                )}
            />
            <button
              type="button"
              class="secondary-button compact-button"
              disabled={!isOwner || viewState === "saving"}
              onClick={handleSetPageCount}
            >
              保存
            </button>
          </div>

          <label class="field-label setting-label" htmlFor="timer-minutes">
            執筆タイマー
          </label>
          <div class="share-row">
            <select
              id="timer-minutes"
              value={timerInput}
              disabled={!isOwner || viewState === "saving"}
              onChange={(event) =>
                setTimerInput((event.currentTarget as HTMLSelectElement).value)}
            >
              <option value="">なし</option>
              {Array.from({ length: 60 }, (_, index) => index + 1).map((
                minute,
              ) => (
                <option key={minute} value={String(minute)}>
                  {minute}分
                </option>
              ))}
            </select>
            <button
              type="button"
              class="secondary-button compact-button"
              disabled={!isOwner || viewState === "saving"}
              onClick={handleSetTimer}
            >
              保存
            </button>
          </div>

          <label class="field-label setting-label" htmlFor="assignment-mode">
            執筆順
          </label>
          <div class="share-row">
            <select
              id="assignment-mode"
              value={assignmentModeInput}
              disabled={!isOwner || viewState === "saving"}
              onChange={(event) =>
                setAssignmentModeInput(
                  (event.currentTarget as HTMLSelectElement).value as
                    | "fixed"
                    | "random",
                )}
            >
              <option value="fixed">固定順</option>
              <option value="random">ランダム順</option>
            </select>
            <button
              type="button"
              class="secondary-button compact-button"
              disabled={!isOwner || viewState === "saving"}
              onClick={handleSetAssignmentMode}
            >
              保存
            </button>
          </div>
        </div>
      )}

      <div class="member-block">
        <p class="field-label">参加者 {members.length}人</p>
        <ul class="member-list">
          {members.map((member) => (
            <li key={member.userId}>
              <span>{member.username}</span>
              <span class="member-badges">
                {room.ownerId === member.userId && <b>オーナー</b>}
                {(room.currentPhase === "title" ||
                  room.currentPhase === "page") && (
                  <b>{member.hasSubmitted ? "提出済み" : "執筆中"}</b>
                )}
              </span>
            </li>
          ))}
        </ul>
      </div>

      {room.currentPhase === "waiting" && isOwner && (
        <button
          type="button"
          onClick={handleStartGame}
          disabled={viewState === "saving"}
        >
          {viewState === "saving" ? "処理しています" : "ゲームを開始する"}
        </button>
      )}

      {room.currentPhase === "waiting" && !isOwner && (
        <p class="muted">オーナーがゲームを開始するまで待機しています。</p>
      )}

      {room.currentPhase === "title" && (
        <form class="writing-form" onSubmit={handleSubmitTitle}>
          <label class="field-label" htmlFor="title-input">
            自分の小説のタイトル
          </label>
          <input
            id="title-input"
            type="text"
            maxLength={80}
            value={titleInput}
            disabled={viewState === "saving"}
            onInput={(event) =>
              setTitleInput((event.currentTarget as HTMLInputElement).value)}
            placeholder="例: 真夜中の図書室"
          />
          <button
            type="submit"
            disabled={viewState === "saving"}
          >
            {gameState?.hasSubmitted
              ? "タイトルを再提出する"
              : "タイトルを提出する"}
          </button>
        </form>
      )}

      {room.currentPhase === "page" && gameState?.assignment && (
        <form class="writing-form" onSubmit={handleSubmitPage}>
          <div class="page-progress-block">
            <p class="status-label">現在の執筆</p>
            <strong>{room.currentPage}ページ目</strong>
            <span>{room.pageCount}ページ中</span>
          </div>

          {timerRemainingMs !== null && (
            <div class="timer-block">
              <p class="status-label">執筆タイマー</p>
              <strong>{formatRemaining(timerRemainingMs)}</strong>
            </div>
          )}

          <p class="field-label">執筆中の小説</p>
          <div class="reference-block">
            <h3>
              <AozoraRubyText text={gameState.assignment.title} />
            </h3>
            {gameState.assignment.previousPage
              ? (
                <p>
                  <AozoraRubyText text={gameState.assignment.previousPage} />
                </p>
              )
              : <p class="muted">1ページ目です。タイトルから書き始めます。</p>}
          </div>

          <label class="field-label" htmlFor="body-input">
            本文
          </label>
          <textarea
            id="body-input"
            maxLength={4000}
            value={bodyInput}
            disabled={viewState === "saving"}
            onInput={(event) =>
              setBodyInput((event.currentTarget as HTMLTextAreaElement).value)}
            placeholder="続きを書く"
          />
          <button
            type="submit"
            disabled={viewState === "saving"}
          >
            {gameState.hasSubmitted ? "ページを再提出する" : "ページを提出する"}
          </button>
        </form>
      )}

      {room.currentPhase === "finished" && (
        <div class="results-block">
          <p class="muted">全ページの執筆が完了しました。</p>
          {gameState?.results.map((novel) => (
            <article class="result-novel" key={novel.novelId}>
              <p class="status-label">{novel.ownerUsername} の小説</p>
              <h3>
                <AozoraRubyText text={novel.title} />
              </h3>
              {novel.pages.map((page) => (
                <section class="result-page" key={page.pageNumber}>
                  <p class="field-label">
                    {page.pageNumber}ページ目 / {page.authorUsername}
                  </p>
                  <p>
                    <AozoraRubyText text={page.body} />
                  </p>
                </section>
              ))}
            </article>
          ))}
        </div>
      )}

      {message && <p class="form-message" role="status">{message}</p>}

      <button
        type="button"
        class="secondary-button"
        onClick={handleBackHome}
      >
        トップページに戻る
      </button>
    </div>
  );
}
