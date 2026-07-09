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

      setUser(sessionUser);
      setProfile(profileData);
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
    setMessage("");
    setState("ready");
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
    setMessage("");
    setState("needs-auth");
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
      <h2>{profile?.username ?? "名無しの書き手"}</h2>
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
