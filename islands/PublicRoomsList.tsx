import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { useEffect, useMemo, useState } from "preact/hooks";
import AozoraRubyText from "../components/AozoraRubyText.tsx";

type Props = {
  supabaseUrl: string;
  supabaseAnonKey: string;
  isConfigured: boolean;
};

type PublicRoomSummary = {
  roomId: string;
  createdAt: string;
  publishedAt: string;
  novelCount: number;
  novels: PublicNovelSummary[];
};

type PublicNovelSummary = {
  title: string | null;
  ownerUsername: string;
};

type ListState = "loading" | "ready" | "error";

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

function formatDate(value: string) {
  return new Intl.DateTimeFormat("ja-JP", {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function formatRoomHeading(room: PublicRoomSummary) {
  const firstTitle = room.novels.find((novel) => novel.title)?.title;
  if (!firstTitle) return "公開された部屋";
  if (room.novelCount <= 1) return firstTitle;
  return `${firstTitle} ほか ${room.novelCount - 1}作品`;
}

export default function PublicRoomsList(
  { supabaseUrl, supabaseAnonKey, isConfigured }: Props,
) {
  const [state, setState] = useState<ListState>(
    isConfigured ? "loading" : "error",
  );
  const [rooms, setRooms] = useState<PublicRoomSummary[]>([]);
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

    async function loadRooms() {
      const { data, error } = await client.rpc("list_public_finished_rooms");
      if (!isMounted) return;

      if (error) {
        setMessage(error.message);
        setState("error");
        return;
      }

      setRooms((data ?? []) as PublicRoomSummary[]);
      setState("ready");
    }

    loadRooms();

    return () => {
      isMounted = false;
    };
  }, [isConfigured, supabase]);

  if (state === "loading") {
    return (
      <div class="auth-card public-list-card" aria-live="polite">
        <p class="status-text">公開された部屋を読み込んでいます。</p>
      </div>
    );
  }

  return (
    <div class="auth-card public-list-card">
      <p class="status-label">公開作品</p>
      <h2>公開された部屋</h2>
      <p class="muted">
        全体に公開された完成作品を読めます。
      </p>

      {message && <p class="form-message" role="alert">{message}</p>}

      {state === "ready" && rooms.length === 0 && (
        <p class="muted">まだ公開された部屋はありません。</p>
      )}

      {rooms.length > 0 && (
        <ul class="public-room-list">
          {rooms.map((room) => (
            <li key={room.roomId}>
              <a href={`/rooms/${room.roomId}`}>
                <span class="public-room-title">
                  <AozoraRubyText text={formatRoomHeading(room)} />
                </span>
                <span class="public-room-meta">
                  {room.novelCount}作品 / 公開 {formatDate(room.publishedAt)}
                </span>
                <span class="public-novel-list">
                  {room.novels.map((novel) => (
                    <small key={`${room.roomId}:${novel.ownerUsername}`}>
                      <AozoraRubyText text={novel.title ?? "無題"} /> /{" "}
                      {novel.ownerUsername}
                    </small>
                  ))}
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}

      <a class="secondary-link-button" href="/">
        トップページに戻る
      </a>
    </div>
  );
}
