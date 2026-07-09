import {
  createClient,
  type SupabaseClient,
  type User,
} from "@supabase/supabase-js";
import { useEffect, useMemo, useState } from "preact/hooks";
import LoginForm, { type AuthProfile } from "./LoginForm.tsx";

type Props = {
  supabaseUrl: string;
  supabaseAnonKey: string;
  isConfigured: boolean;
};

type HomeState = "checking" | "needs-auth" | "ready" | "creating" | "error";

type Profile = {
  id: string;
  username: string;
};

type JoinedRoom = {
  id: string;
  ownerId: string;
  title: string | null;
  currentPhase: "waiting" | "title" | "page" | "finished";
  currentPage: number;
  pageCount: number;
  createdAt: string;
  joinedAt: string;
};

type RoomMemberRow = {
  room_id: string;
  joined_at: string;
};

type RoomRow = {
  id: string;
  owner_id: string;
  current_phase: "waiting" | "title" | "page" | "finished";
  current_page: number;
  page_count: number;
  created_at: string;
};

type NovelRow = {
  room_id: string;
  title: string | null;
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

export default function HomeApp(
  { supabaseUrl, supabaseAnonKey, isConfigured }: Props,
) {
  const [state, setState] = useState<HomeState>(
    isConfigured ? "checking" : "error",
  );
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [joinedRooms, setJoinedRooms] = useState<JoinedRoom[]>([]);
  const [isEditingUsername, setIsEditingUsername] = useState(false);
  const [usernameInput, setUsernameInput] = useState("");
  const [message, setMessage] = useState("");

  const supabase = useMemo(
    () => makeClient(supabaseUrl, supabaseAnonKey),
    [supabaseUrl, supabaseAnonKey],
  );

  useEffect(() => {
    if (!isConfigured || !supabase) {
      setMessage("SUPABASE_URL と SUPABASE_ANON_KEY を設定してください。");
      setState("error");
      return;
    }

    let isMounted = true;
    const client = supabase;

    async function loadJoinedRooms(sessionUser: User) {
      const { data: memberRows, error: memberError } = await client
        .from("room_members")
        .select("room_id, joined_at")
        .eq("user_id", sessionUser.id)
        .order("joined_at", { ascending: false })
        .returns<RoomMemberRow[]>();

      if (memberError) {
        throw memberError;
      }

      const roomIds = memberRows?.map((row) => row.room_id) ?? [];
      if (roomIds.length === 0) return [];

      const { data: roomRows, error: roomError } = await client
        .from("rooms")
        .select(
          "id, owner_id, current_phase, current_page, page_count, created_at",
        )
        .in("id", roomIds)
        .returns<RoomRow[]>();

      if (roomError) {
        throw roomError;
      }

      const roomsById = new Map(
        (roomRows ?? []).map((room) => [room.id, room]),
      );

      const { data: novelRows, error: novelError } = await client
        .from("novels")
        .select("room_id, title")
        .eq("owner_id", sessionUser.id)
        .in("room_id", roomIds)
        .returns<NovelRow[]>();

      if (novelError) {
        throw novelError;
      }

      const titlesByRoomId = new Map(
        (novelRows ?? []).map((novel) => [novel.room_id, novel.title]),
      );

      return (memberRows ?? []).flatMap((memberRow) => {
        const room = roomsById.get(memberRow.room_id);
        if (!room) return [];

        return [{
          id: room.id,
          ownerId: room.owner_id,
          title: titlesByRoomId.get(room.id) ?? null,
          currentPhase: room.current_phase,
          currentPage: room.current_page,
          pageCount: room.page_count,
          createdAt: room.created_at,
          joinedAt: memberRow.joined_at,
        }];
      });
    }

    async function loadSession() {
      const { data, error } = await client.auth.getSession();
      if (!isMounted) return;

      if (error) {
        setMessage(error.message);
        setState("error");
        return;
      }

      const sessionUser = data.session?.user ?? null;
      if (!sessionUser) {
        setState("needs-auth");
        return;
      }

      const { data: profileData, error: profileError } = await client
        .from("profiles")
        .select("id, username")
        .eq("id", sessionUser.id)
        .single<Profile>();

      if (!isMounted) return;

      if (profileError || !profileData) {
        setMessage(profileError?.message ?? "プロフィールを取得できません。");
        setState("error");
        return;
      }

      let nextJoinedRooms: JoinedRoom[] = [];
      try {
        nextJoinedRooms = await loadJoinedRooms(sessionUser);
      } catch (roomsError) {
        if (!isMounted) return;
        setMessage(
          roomsError instanceof Error
            ? roomsError.message
            : "参加した部屋を取得できません。",
        );
      }

      setUser(sessionUser);
      setProfile(profileData);
      setUsernameInput(profileData.username);
      setJoinedRooms(nextJoinedRooms);
      setState("ready");
    }

    loadSession();

    return () => {
      isMounted = false;
    };
  }, [isConfigured, supabase]);

  function handleAuthenticated(authProfile: AuthProfile) {
    setUser(authProfile.user);
    setProfile({ id: authProfile.user.id, username: authProfile.username });
    setUsernameInput(authProfile.username);
    setJoinedRooms([]);
    setMessage("");
    setState("ready");
  }

  async function handleUpdateUsername(event: Event) {
    event.preventDefault();
    if (!supabase || !user) return;

    const nextUsername = usernameInput.trim();
    if (nextUsername.length < 2 || nextUsername.length > 24) {
      setMessage("ユーザネームは2〜24文字で入力してください。");
      return;
    }

    setMessage("");
    const { error } = await supabase
      .from("profiles")
      .update({ username: nextUsername, updated_at: new Date().toISOString() })
      .eq("id", user.id);

    if (error) {
      setMessage(error.message);
      return;
    }

    setProfile({ id: user.id, username: nextUsername });
    setIsEditingUsername(false);
  }

  async function handleCreateRoom() {
    if (!supabase || !user) return;

    setMessage("");
    setState("creating");

    const { data: room, error: roomError } = await supabase
      .from("rooms")
      .insert({ owner_id: user.id })
      .select("id")
      .single<{ id: string }>();

    if (roomError || !room) {
      setMessage(roomError?.message ?? "部屋を作成できませんでした。");
      setState("error");
      return;
    }

    const { error: memberError } = await supabase.rpc("join_room", {
      target_room_id: room.id,
    });

    if (memberError) {
      setMessage(memberError.message);
      setState("error");
      return;
    }

    globalThis.location.href = `/rooms/${room.id}`;
  }

  async function handleSignOut() {
    if (!supabase) return;

    await supabase.auth.signOut();
    setUser(null);
    setProfile(null);
    setJoinedRooms([]);
    setIsEditingUsername(false);
    setUsernameInput("");
    setMessage("");
    setState("needs-auth");
  }

  function formatRoomDate(value: string) {
    return new Intl.DateTimeFormat("ja-JP", {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(value));
  }

  function formatRoomPhase(room: JoinedRoom) {
    if (room.currentPhase === "waiting") return "待合中";
    if (room.currentPhase === "title") return "タイトル提出";
    if (room.currentPhase === "page") {
      return `${room.currentPage} / ${room.pageCount}ページ`;
    }
    return "完了";
  }

  function formatRoomTitle(room: JoinedRoom) {
    if (room.title) return room.title;
    if (room.currentPhase === "waiting") return "待合中の部屋";
    return "タイトル未提出";
  }

  if (state === "checking") {
    return (
      <div class="auth-card" aria-live="polite">
        <p class="status-text">セッションを確認しています。</p>
      </div>
    );
  }

  if (state === "needs-auth") {
    return (
      <LoginForm
        supabaseUrl={supabaseUrl}
        supabaseAnonKey={supabaseAnonKey}
        isConfigured={isConfigured}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  return (
    <div class="auth-card">
      <p class="status-label">ログイン中</p>
      <div class="profile-heading">
        <h2>{profile?.username ?? "名無しの書き手"}</h2>
        <button
          type="button"
          class="secondary-button compact-button"
          onClick={() => {
            setUsernameInput(profile?.username ?? "");
            setIsEditingUsername((current) => !current);
          }}
        >
          {isEditingUsername ? "閉じる" : "名前変更"}
        </button>
      </div>
      {isEditingUsername && (
        <form class="username-edit-form" onSubmit={handleUpdateUsername}>
          <label class="field-label" htmlFor="username-edit">
            ユーザネーム
          </label>
          <div class="share-row">
            <input
              id="username-edit"
              type="text"
              maxLength={24}
              value={usernameInput}
              onInput={(event) =>
                setUsernameInput(
                  (event.currentTarget as HTMLInputElement).value,
                )}
            />
            <button type="submit" class="compact-button">
              保存
            </button>
          </div>
        </form>
      )}
      <p class="muted">
        部屋を作ると待合 URL
        が発行されます。友だちに共有して同じ部屋へ招待できます。
      </p>
      {message && <p class="form-message" role="alert">{message}</p>}
      <button
        type="button"
        onClick={handleCreateRoom}
        disabled={state === "creating" || state === "error"}
      >
        {state === "creating" ? "部屋を作っています" : "部屋を作る"}
      </button>
      <a class="secondary-link-button" href="/public-rooms">
        公開された作品を読む
      </a>

      <section class="joined-rooms-block">
        <p class="field-label">参加した部屋</p>
        {joinedRooms.length === 0
          ? <p class="muted">まだ参加した部屋はありません。</p>
          : (
            <ul class="joined-room-list">
              {joinedRooms.map((room) => (
                <li key={room.id}>
                  <a href={`/rooms/${room.id}`}>
                    <span>{formatRoomTitle(room)}</span>
                    <b>{formatRoomPhase(room)}</b>
                    <small>
                      参加 {formatRoomDate(room.joinedAt)}
                    </small>
                  </a>
                </li>
              ))}
            </ul>
          )}
      </section>

      <button
        type="button"
        class="secondary-button"
        onClick={handleSignOut}
      >
        サインアウト
      </button>
    </div>
  );
}
