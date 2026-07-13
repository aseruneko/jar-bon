import {
  createClient,
  type SupabaseClient,
  type User,
} from "@supabase/supabase-js";
import { useEffect, useMemo, useState } from "preact/hooks";
import AozoraRubyText from "../components/AozoraRubyText.tsx";
import FinishedNovels, {
  type FinishedNovel,
} from "../components/FinishedNovels.tsx";
import RichTextEditor from "../components/RichTextEditor.tsx";
import RichTextRenderer from "../components/RichTextRenderer.tsx";
import {
  emptyRichTextDocument,
  type RichTextNode,
} from "../components/richTextConfig.ts";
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
  | "public-ready"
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
  writingMode: "standard" | "rich";
  votingEnabled: boolean;
  aiGenerationEnabled: boolean;
  aiParticipantCount: number;
  isPublic: boolean;
};

type Member = {
  userId: string;
  aiParticipantId?: string | null;
  username: string;
  joinedAt: string;
  isAi?: boolean;
  hasSubmitted: boolean;
};

type Assignment = {
  novelId: string;
  title: string;
  previousPage: string | null;
  previousPageFormat: "standard" | "rich";
  previousPageRichContent: RichTextNode | null;
};

type GameState = {
  room: RoomState;
  members: Member[];
  assignment: Assignment | null;
  hasSubmitted: boolean;
  ownTitle: string | null;
  ownPageBody: string | null;
  ownPageBodyFormat: "standard" | "rich";
  ownPageRichContent: RichTextNode | null;
  results: FinishedNovel[];
  ownVotes: Partial<Record<VoteCategory, string>>;
  voteResults: Partial<Record<VoteCategory, VoteResult[]>>;
  nudges: ProgressNudge[];
};

type PublicRoomState = {
  room: {
    id: string;
    currentPhase: "finished";
    isPublic: boolean;
  };
  results: FinishedNovel[];
};

type VoteCategory = "favorite" | "want_sequel" | "chaos";

type VoteResult = {
  novelId: string;
  voteCount: number;
};

type ProgressNudge = {
  id: string;
  message: string;
  createdAt: string;
};

type AiPersonality =
  | "normal"
  | "weird"
  | "wild"
  | "romance"
  | "battle"
  | "detective"
  | "space"
  | "surveillance";

type AiParticipantSetting = {
  id: string;
  slot: number;
  personality: AiPersonality;
};

const voteCategories: { category: VoteCategory; label: string }[] = [
  { category: "favorite", label: "一番好き" },
  { category: "want_sequel", label: "続きが読みたい" },
  { category: "chaos", label: "一番カオス" },
];

const aiPersonalityOptions: { value: AiPersonality; label: string }[] = [
  { value: "normal", label: "ふつうAI" },
  { value: "weird", label: "へんなAI" },
  { value: "wild", label: "あばれAI" },
  { value: "romance", label: "恋愛AI" },
  { value: "battle", label: "バトルAI" },
  { value: "detective", label: "探偵AI" },
  { value: "space", label: "宇宙AI" },
  { value: "surveillance", label: "監視AI" },
];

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
  const [writingModeInput, setWritingModeInput] = useState<
    "standard" | "rich"
  >("standard");
  const [votingEnabledInput, setVotingEnabledInput] = useState(false);
  const [aiGenerationEnabledInput, setAiGenerationEnabledInput] = useState(
    true,
  );
  const [aiParticipantCountInput, setAiParticipantCountInput] = useState(0);
  const [aiParticipants, setAiParticipants] = useState<
    AiParticipantSetting[]
  >([]);
  const [aiPersonalitySavingId, setAiPersonalitySavingId] = useState("");
  const [voteSelection, setVoteSelection] = useState<
    Partial<Record<VoteCategory, string>>
  >({});
  const [titleInput, setTitleInput] = useState("");
  const [bodyInput, setBodyInput] = useState("");
  const [richBodyText, setRichBodyText] = useState("");
  const [richBodyContent, setRichBodyContent] = useState<RichTextNode>(
    emptyRichTextDocument(),
  );
  const [message, setMessage] = useState("");
  const [nudgeSaving, setNudgeSaving] = useState(false);
  const [publishSaving, setPublishSaving] = useState(false);
  const [deleteSaving, setDeleteSaving] = useState(false);
  const [aiReviewingNovelId, setAiReviewingNovelId] = useState("");
  const [aiIllustratingNovelId, setAiIllustratingNovelId] = useState("");
  const [aiWritingRunning, setAiWritingRunning] = useState(false);
  const [aiWritingBlockedKey, setAiWritingBlockedKey] = useState("");
  const [publicRoomState, setPublicRoomState] = useState<
    PublicRoomState | null
  >(null);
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
  const isWritingPhase = room?.currentPhase === "title" ||
    room?.currentPhase === "page";
  const pendingMembers = isWritingPhase
    ? members.filter((member) => !member.hasSubmitted)
    : [];
  const pendingHumanMembers = pendingMembers.filter((member) => !member.isAi);
  const pendingAiMembers = pendingMembers.filter((member) => member.isAi);
  const aiWritingRunKey = room && pendingAiMembers.length > 0
    ? [
      room.currentPhase,
      room.currentPage,
      pendingAiMembers.map((member) => member.userId).join(","),
    ].join(":")
    : "";
  const canNudge = Boolean(
    gameState?.hasSubmitted && pendingHumanMembers.length > 0,
  );
  const visibleNudges = gameState?.hasSubmitted ? [] : gameState?.nudges ?? [];
  const timerRemainingMs = room?.currentPhase === "page" &&
      room.timerMinutes && room.phaseStartedAt
    ? new Date(room.phaseStartedAt).getTime() +
      room.timerMinutes * 60 * 1000 - now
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
    const { data: roomSettings } = await client
      .from("rooms")
      .select("ai_generation_enabled")
      .eq("id", roomId)
      .maybeSingle<{ ai_generation_enabled: boolean }>();
    const { data: aiParticipantRows, error: aiParticipantRowsError } =
      await client
        .from("room_ai_participants")
        .select("id,slot,personality")
        .eq("room_id", roomId)
        .order("slot")
        .returns<AiParticipantSetting[]>();

    if (aiParticipantRowsError) setMessage(aiParticipantRowsError.message);

    nextState.room.aiGenerationEnabled = roomSettings?.ai_generation_enabled ??
      true;
    setGameState(nextState);
    setAiParticipants(aiParticipantRows ?? []);
    setPageCountInput(nextState.room.pageCount);
    setAssignmentModeInput(nextState.room.assignmentMode);
    setWritingModeInput(nextState.room.writingMode);
    setVotingEnabledInput(nextState.room.votingEnabled);
    setAiGenerationEnabledInput(nextState.room.aiGenerationEnabled);
    setAiParticipantCountInput(nextState.room.aiParticipantCount ?? 0);
    setVoteSelection(nextState.ownVotes ?? {});
    setTimerInput(
      nextState.room.timerMinutes === null
        ? ""
        : String(nextState.room.timerMinutes),
    );
    setViewState("ready");
  }

  async function loadPublicRoom(client: SupabaseClient) {
    const { data, error } = await client.rpc("get_public_finished_room", {
      target_room_id: roomId,
    });

    if (error || !data) return false;

    setPublicRoomState(data as PublicRoomState);
    setMessage("");
    setViewState("public-ready");
    return true;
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
      JSON.stringify(gameState.ownPageRichContent ?? null),
    ].join(":");

    if (draftKey === loadedDraftKey) return;

    if (gameState.room.currentPhase === "title") {
      setTitleInput(gameState.ownTitle ?? "");
    }

    if (gameState.room.currentPhase === "page") {
      setBodyInput(gameState.ownPageBody ?? "");
      setRichBodyText(gameState.ownPageBody ?? "");
      setRichBodyContent(
        gameState.ownPageRichContent ?? emptyRichTextDocument(),
      );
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
        const loadedPublicRoom = await loadPublicRoom(client);
        if (loadedPublicRoom || !isMounted) return;

        setViewState("needs-auth");
        return;
      }

      setUser(sessionUser);
      setViewState("joining");
      const joined = await joinRoom(client);
      if (!joined || !isMounted) {
        const loadedPublicRoom = await loadPublicRoom(client);
        if (!loadedPublicRoom && isMounted) setViewState("error");
        return;
      }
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
          event: "*",
          schema: "public",
          table: "room_ai_participants",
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
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "novel_votes",
          filter: `room_id=eq.${roomId}`,
        },
        reload,
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "progress_nudges",
          filter: `room_id=eq.${roomId}`,
        },
        reload,
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "novel_ai_reviews",
          filter: `room_id=eq.${roomId}`,
        },
        reload,
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "novel_ai_illustrations",
          filter: `room_id=eq.${roomId}`,
        },
        reload,
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [supabase, user, roomId, viewState]);

  useEffect(() => {
    if (!supabase || !user || !gameState || aiWritingRunning) return;
    if (
      gameState.room.currentPhase !== "title" &&
      gameState.room.currentPhase !== "page"
    ) return;
    if (pendingAiMembers.length === 0) return;
    if (aiWritingBlockedKey && aiWritingBlockedKey === aiWritingRunKey) return;

    runAiParticipants();
  }, [
    supabase,
    user,
    gameState,
    aiWritingRunning,
    pendingAiMembers.length,
    aiWritingBlockedKey,
    aiWritingRunKey,
  ]);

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

  async function handleSetWritingMode() {
    if (!supabase) return;

    setMessage("");
    setViewState("saving");
    const { error } = await supabase.rpc("set_room_writing_mode", {
      target_room_id: roomId,
      next_writing_mode: writingModeInput,
    });

    if (error) {
      setMessage(error.message);
      setViewState("ready");
      return;
    }

    await loadGameState(supabase);
  }

  async function handleSetVotingEnabled() {
    if (!supabase) return;

    setMessage("");
    setViewState("saving");
    const { error } = await supabase.rpc("set_room_voting_enabled", {
      target_room_id: roomId,
      next_voting_enabled: votingEnabledInput,
    });

    if (error) {
      setMessage(error.message);
      setViewState("ready");
      return;
    }

    await loadGameState(supabase);
  }

  async function handleSetAiGenerationEnabled() {
    if (!supabase) return;

    setMessage("");
    setViewState("saving");
    const { error } = await supabase.rpc("set_room_ai_generation_enabled", {
      target_room_id: roomId,
      next_ai_generation_enabled: aiGenerationEnabledInput,
    });

    if (error) {
      setMessage(error.message);
      setViewState("ready");
      return;
    }

    await loadGameState(supabase);
  }

  async function handleSetAiParticipantCount() {
    if (!supabase) return;

    setMessage("");
    setViewState("saving");
    const { error } = await supabase.rpc("set_room_ai_participant_count", {
      target_room_id: roomId,
      next_ai_participant_count: Math.min(
        4,
        Math.max(0, aiParticipantCountInput),
      ),
    });

    if (error) {
      setMessage(error.message);
      setViewState("ready");
      return;
    }

    await loadGameState(supabase);
  }

  async function handleSetAiPersonality(
    participant: AiParticipantSetting,
  ) {
    if (!supabase) return;

    setMessage("");
    setAiPersonalitySavingId(participant.id);
    const { error } = await supabase.rpc(
      "set_room_ai_participant_personality",
      {
        target_room_id: roomId,
        target_ai_participant_id: participant.id,
        next_personality: participant.personality,
      },
    );

    setAiPersonalitySavingId("");
    if (error) {
      setMessage(error.message);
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
    if (!supabase || !room) return;

    setMessage("");
    setViewState("saving");
    const { error } = room.writingMode === "rich"
      ? await supabase.rpc("submit_rich_page", {
        target_room_id: roomId,
        next_body: richBodyText,
        next_body_rich: richBodyContent,
      })
      : await supabase.rpc("submit_page", {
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

  async function handleSubmitVote(category: VoteCategory) {
    if (!supabase) return;

    const selectedNovelId = voteSelection[category];
    if (!selectedNovelId) {
      setMessage("投票する作品を選んでください。");
      return;
    }

    setMessage("");
    setViewState("saving");
    const { error } = await supabase.rpc("submit_novel_vote", {
      target_room_id: roomId,
      vote_category: category,
      target_novel_id: selectedNovelId,
    });

    if (error) {
      setMessage(error.message);
      setViewState("ready");
      return;
    }

    await loadGameState(supabase);
  }

  async function handleSendNudge() {
    if (!supabase) return;

    setMessage("");
    setNudgeSaving(true);
    const { error } = await supabase.rpc("send_progress_nudge", {
      target_room_id: roomId,
    });

    setNudgeSaving(false);

    if (error) {
      setMessage(error.message);
      return;
    }

    await loadGameState(supabase);
  }

  async function runAiParticipants() {
    if (!supabase || aiWritingRunning || pendingAiMembers.length === 0) return;

    const runKey = aiWritingRunKey;
    setAiWritingRunning(true);

    const { data: sessionData, error: sessionError } = await supabase.auth
      .getSession();
    const token = sessionData.session?.access_token ?? "";

    if (sessionError || !token) {
      setAiWritingRunning(false);
      setAiWritingBlockedKey(runKey);
      setMessage(sessionError?.message ?? "Authentication is required");
      return;
    }

    const response = await fetch(
      `/api/rooms/${encodeURIComponent(roomId)}/ai-participants/run`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
        },
      },
    );

    const responseJson = await response.json().catch(() => null) as
      | { error?: string }
      | null;

    setAiWritingRunning(false);

    if (!response.ok) {
      setAiWritingBlockedKey(runKey);
      setMessage(responseJson?.error ?? "AI参加者の執筆に失敗しました。");
      return;
    }

    setAiWritingBlockedKey("");
    await loadGameState(supabase);
  }

  async function handleCreateAiReview(novelId: string) {
    if (!supabase) return;

    setMessage("");
    setAiReviewingNovelId(novelId);

    const { data: sessionData, error: sessionError } = await supabase.auth
      .getSession();
    const token = sessionData.session?.access_token ?? "";

    if (sessionError || !token) {
      setAiReviewingNovelId("");
      setMessage(sessionError?.message ?? "Authentication is required");
      return;
    }

    const response = await fetch(
      `/api/rooms/${encodeURIComponent(roomId)}/novels/${
        encodeURIComponent(novelId)
      }/ai-review`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
        },
      },
    );

    const responseJson = await response.json().catch(() => null) as
      | { error?: string }
      | null;

    setAiReviewingNovelId("");

    if (!response.ok) {
      setMessage(responseJson?.error ?? "AI感想を生成できませんでした。");
      return;
    }

    await loadGameState(supabase);
  }

  async function handleCreateAiIllustration(novelId: string) {
    if (!supabase) return;

    setMessage("");
    setAiIllustratingNovelId(novelId);

    const { data: sessionData, error: sessionError } = await supabase.auth
      .getSession();
    const token = sessionData.session?.access_token ?? "";

    if (sessionError || !token) {
      setAiIllustratingNovelId("");
      setMessage(sessionError?.message ?? "Authentication is required");
      return;
    }

    const response = await fetch(
      `/api/rooms/${encodeURIComponent(roomId)}/novels/${
        encodeURIComponent(novelId)
      }/ai-illustration`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
        },
      },
    );

    const responseJson = await response.json().catch(() => null) as
      | { error?: string }
      | null;

    setAiIllustratingNovelId("");

    if (!response.ok) {
      setMessage(responseJson?.error ?? "AI挿絵を生成できませんでした。");
      return;
    }

    await loadGameState(supabase);
  }

  async function handlePublishRoom() {
    if (!supabase) return;

    setMessage("");
    setPublishSaving(true);
    const { error } = await supabase.rpc("publish_finished_room", {
      target_room_id: roomId,
    });

    setPublishSaving(false);

    if (error) {
      setMessage(error.message);
      return;
    }

    await loadGameState(supabase);
  }

  async function handleDeleteRoom() {
    if (!supabase) return;

    const confirmed = globalThis.confirm(
      "この部屋を削除します。小説、ページ、投票、AI感想もすべて削除されます。この操作は元に戻せません。",
    );
    if (!confirmed) return;

    setMessage("");
    setDeleteSaving(true);
    const { error } = await supabase.rpc("delete_owned_room", {
      target_room_id: roomId,
    });

    setDeleteSaving(false);

    if (error) {
      setMessage(error.message);
      return;
    }

    handleBackHome();
  }

  function handleBackHome() {
    globalThis.location.href = "/";
  }

  function formatRemaining(ms: number) {
    const isOver = ms < 0;
    const totalSeconds = Math.ceil(Math.abs(ms) / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${isOver ? "-" : ""}${minutes}:${String(seconds).padStart(2, "0")}`;
  }

  function renderTextBody(
    body: string | null,
    format: "standard" | "rich",
    richContent: RichTextNode | null,
  ) {
    if (format === "rich" && richContent) {
      return <RichTextRenderer content={richContent} />;
    }

    return <AozoraRubyText text={body ?? ""} />;
  }

  function getVoteCount(category: VoteCategory, novelId: string) {
    return gameState?.voteResults?.[category]?.find((result) =>
      result.novelId === novelId
    )?.voteCount ?? 0;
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

  if (viewState === "public-ready" && publicRoomState) {
    return (
      <div class="auth-card lobby-card">
        <p class="status-label">公開中</p>
        <h2>完成作品</h2>
        <p class="muted">
          この部屋は全体に公開されています。
        </p>
        <div class="results-block public-results-block">
          <FinishedNovels novels={publicRoomState.results} />
        </div>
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
        <div class="room-mode-summary">
          <p class="muted">
            執筆順: {room.assignmentMode === "random" ? "ランダム順" : "固定順"}
          </p>
          <p class="muted">
            執筆モード:{" "}
            {room.writingMode === "rich" ? "リッチ執筆" : "標準執筆"}
          </p>
          <p class="muted">
            投票: {room.votingEnabled ? "あり" : "なし"}
          </p>
          <p class="muted">
            AI生成: {room.aiGenerationEnabled ? "許可" : "禁止"}
          </p>
          <p class="muted">
            AI参加者: {room.aiParticipantCount ?? 0}人
          </p>
          {room.currentPhase === "finished" && (
            <p class="muted">
              公開: {room.isPublic ? "公開中" : "非公開"}
            </p>
          )}
        </div>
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

          <label class="field-label setting-label" htmlFor="writing-mode">
            執筆モード
          </label>
          <div class="share-row">
            <select
              id="writing-mode"
              value={writingModeInput}
              disabled={!isOwner || viewState === "saving"}
              onChange={(event) =>
                setWritingModeInput(
                  (event.currentTarget as HTMLSelectElement).value as
                    | "standard"
                    | "rich",
                )}
            >
              <option value="standard">標準執筆</option>
              <option value="rich">リッチ執筆</option>
            </select>
            <button
              type="button"
              class="secondary-button compact-button"
              disabled={!isOwner || viewState === "saving"}
              onClick={handleSetWritingMode}
            >
              保存
            </button>
          </div>

          <label class="field-label setting-label" htmlFor="voting-enabled">
            読了後の投票
          </label>
          <div class="share-row">
            <select
              id="voting-enabled"
              value={votingEnabledInput ? "true" : "false"}
              disabled={!isOwner || viewState === "saving"}
              onChange={(event) =>
                setVotingEnabledInput(
                  (event.currentTarget as HTMLSelectElement).value === "true",
                )}
            >
              <option value="false">なし</option>
              <option value="true">あり</option>
            </select>
            <button
              type="button"
              class="secondary-button compact-button"
              disabled={!isOwner || viewState === "saving"}
              onClick={handleSetVotingEnabled}
            >
              保存
            </button>
          </div>

          <label
            class="field-label setting-label"
            htmlFor="ai-generation-enabled"
          >
            AI感想とAI挿絵の生成
          </label>
          <div class="share-row">
            <select
              id="ai-generation-enabled"
              value={aiGenerationEnabledInput ? "true" : "false"}
              disabled={!isOwner || viewState === "saving"}
              onChange={(event) =>
                setAiGenerationEnabledInput(
                  (event.currentTarget as HTMLSelectElement).value === "true",
                )}
            >
              <option value="true">許可する</option>
              <option value="false">許可しない</option>
            </select>
            <button
              type="button"
              class="secondary-button compact-button"
              disabled={!isOwner || viewState === "saving"}
              onClick={handleSetAiGenerationEnabled}
            >
              保存
            </button>
          </div>

          <label class="field-label setting-label" htmlFor="ai-participants">
            AI参加者
          </label>
          <div class="share-row">
            <select
              id="ai-participants"
              value={String(aiParticipantCountInput)}
              disabled={!isOwner || viewState === "saving"}
              onChange={(event) =>
                setAiParticipantCountInput(
                  Number((event.currentTarget as HTMLSelectElement).value),
                )}
            >
              {[0, 1, 2, 3, 4].map((count) => (
                <option key={count} value={String(count)}>
                  {count}人
                </option>
              ))}
            </select>
            <button
              type="button"
              class="secondary-button compact-button"
              disabled={!isOwner || viewState === "saving"}
              onClick={handleSetAiParticipantCount}
            >
              保存
            </button>
          </div>

          {aiParticipants.length > 0 && (
            <div class="ai-personality-settings">
              {aiParticipants.map((participant) => (
                <div key={participant.id}>
                  <label
                    class="field-label"
                    htmlFor={`ai-personality-${participant.id}`}
                  >
                    AI {participant.slot} の個性
                  </label>
                  <div class="share-row">
                    <select
                      id={`ai-personality-${participant.id}`}
                      value={participant.personality}
                      disabled={!isOwner || aiPersonalitySavingId !== ""}
                      onChange={(event) => {
                        const personality =
                          (event.currentTarget as HTMLSelectElement)
                            .value as AiPersonality;
                        setAiParticipants((current) =>
                          current.map((currentParticipant) =>
                            currentParticipant.id === participant.id
                              ? { ...currentParticipant, personality }
                              : currentParticipant
                          )
                        );
                      }}
                    >
                      {aiPersonalityOptions.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      class="secondary-button compact-button"
                      disabled={!isOwner || aiPersonalitySavingId !== ""}
                      onClick={() => handleSetAiPersonality(participant)}
                    >
                      {aiPersonalitySavingId === participant.id
                        ? "保存中"
                        : "保存"}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div class="member-block">
        <p class="field-label">参加者 {members.length}人</p>
        <ul class="member-list">
          {members.map((member) => (
            <li key={member.userId}>
              <span>{member.username}</span>
              <span class="member-badges">
                {member.isAi && <b>AI</b>}
                {!member.isAi && room.ownerId === member.userId && (
                  <b>オーナー</b>
                )}
                {(room.currentPhase === "title" ||
                  room.currentPhase === "page") && (
                  <b>{member.hasSubmitted ? "提出済み" : "執筆中"}</b>
                )}
              </span>
            </li>
          ))}
        </ul>
      </div>

      {canNudge && (
        <div class="nudge-send-block">
          <button
            type="button"
            class="secondary-button"
            disabled={nudgeSaving}
            onClick={handleSendNudge}
          >
            {nudgeSaving ? "送っています" : "進捗どうですか？"}
          </button>
        </div>
      )}

      {aiWritingRunning && <p class="muted">AI参加者が執筆しています。</p>}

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
          {visibleNudges.length > 0 && (
            <div class="nudge-list" aria-live="polite">
              {visibleNudges.map((nudge) => (
                <p key={nudge.id}>{nudge.message}</p>
              ))}
            </div>
          )}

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
          {visibleNudges.length > 0 && (
            <div class="nudge-list" aria-live="polite">
              {visibleNudges.map((nudge) => (
                <p key={nudge.id}>{nudge.message}</p>
              ))}
            </div>
          )}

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
                <div class="reference-content">
                  {renderTextBody(
                    gameState.assignment.previousPage,
                    gameState.assignment.previousPageFormat,
                    gameState.assignment.previousPageRichContent,
                  )}
                </div>
              )
              : <p class="muted">1ページ目です。タイトルから書き始めます。</p>}
          </div>

          <label class="field-label" htmlFor="body-input">
            本文
          </label>
          {room.writingMode === "rich"
            ? (
              <RichTextEditor
                disabled={viewState === "saving"}
                initialContent={richBodyContent}
                resetKey={loadedDraftKey}
                onChange={(nextText, nextContent) => {
                  setRichBodyText(nextText);
                  setRichBodyContent(nextContent);
                }}
              />
            )
            : (
              <textarea
                id="body-input"
                maxLength={4000}
                value={bodyInput}
                disabled={viewState === "saving"}
                onInput={(event) =>
                  setBodyInput(
                    (event.currentTarget as HTMLTextAreaElement).value,
                  )}
                placeholder="続きを書く"
              />
            )}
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

          {isOwner && !room.isPublic && (
            <button
              type="button"
              class="secondary-button"
              disabled={publishSaving}
              onClick={handlePublishRoom}
            >
              {publishSaving ? "公開しています" : "全体に公開する"}
            </button>
          )}

          {room.isPublic && (
            <p class="published-note">この部屋は公開中です。</p>
          )}

          {gameState && (
            <FinishedNovels
              novels={gameState.results}
              renderAiReviewAction={(novel) => (
                <>
                  {room.aiGenerationEnabled && !novel.aiReview?.reviewText && (
                    <button
                      type="button"
                      class="secondary-button"
                      disabled={aiReviewingNovelId === novel.novelId}
                      onClick={() => handleCreateAiReview(novel.novelId)}
                    >
                      {aiReviewingNovelId === novel.novelId
                        ? "感想を書いています"
                        : "AIに感想を書いてもらう"}
                    </button>
                  )}
                </>
              )}
              renderAiIllustrationAction={(novel) => (
                <>
                  {room.aiGenerationEnabled &&
                    !novel.aiIllustration?.imageBase64 && (
                    <button
                      type="button"
                      class="secondary-button"
                      disabled={aiIllustratingNovelId === novel.novelId}
                      onClick={() => handleCreateAiIllustration(novel.novelId)}
                    >
                      {aiIllustratingNovelId === novel.novelId
                        ? "挿絵を描いています"
                        : "AIに挿絵を描いてもらう"}
                    </button>
                  )}
                </>
              )}
            />
          )}

          {room.votingEnabled && gameState && (
            <section class="voting-block">
              <p class="status-label">読了後の投票</p>
              {voteCategories.map(({ category, label }) => {
                const ownVote = gameState.ownVotes?.[category] ?? "";
                const selectedNovelId = voteSelection[category] ?? ownVote;

                return (
                  <div class="vote-category" key={category}>
                    <div class="vote-heading">
                      <h3>{label}</h3>
                      {ownVote && <span>投票済み</span>}
                    </div>
                    <div class="share-row">
                      <select
                        value={selectedNovelId}
                        disabled={viewState === "saving"}
                        aria-label={`${label}に投票する作品`}
                        onChange={(event) =>
                          setVoteSelection((current) => ({
                            ...current,
                            [category]:
                              (event.currentTarget as HTMLSelectElement).value,
                          }))}
                      >
                        <option value="">作品を選ぶ</option>
                        {gameState.results.map((novel) => (
                          <option key={novel.novelId} value={novel.novelId}>
                            {novel.title} / {novel.ownerUsername}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        class="secondary-button compact-button"
                        disabled={viewState === "saving" || !selectedNovelId}
                        onClick={() => handleSubmitVote(category)}
                      >
                        {ownVote ? "変更" : "投票"}
                      </button>
                    </div>

                    {ownVote
                      ? (
                        <div class="vote-result-list">
                          {gameState.results.map((novel) => (
                            <div class="vote-result-row" key={novel.novelId}>
                              <span>
                                <AozoraRubyText text={novel.title} />
                              </span>
                              <b>{getVoteCount(category, novel.novelId)}票</b>
                            </div>
                          ))}
                        </div>
                      )
                      : (
                        <p class="muted">
                          投票すると、このカテゴリの途中結果が見られます。
                        </p>
                      )}
                  </div>
                );
              })}
            </section>
          )}
        </div>
      )}

      {message && <p class="form-message" role="status">{message}</p>}

      {isOwner && (
        <section class="danger-zone">
          <p class="status-label">危険な操作</p>
          <p class="muted">
            この部屋と、関連する小説・ページ・投票・AI感想を削除します。
          </p>
          <button
            type="button"
            class="danger-button"
            disabled={deleteSaving}
            onClick={handleDeleteRoom}
          >
            {deleteSaving ? "削除しています" : "部屋を削除する"}
          </button>
        </section>
      )}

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
