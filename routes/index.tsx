import type { Handlers, PageProps } from "$fresh/server.ts";
import HomeApp from "../islands/HomeApp.tsx";

export type AuthPageData = {
  supabaseUrl: string;
  supabaseAnonKey: string;
  isConfigured: boolean;
};

export const handler: Handlers<AuthPageData> = {
  GET(_req, ctx) {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";

    return ctx.render({
      supabaseUrl,
      supabaseAnonKey,
      isConfigured: supabaseUrl.length > 0 && supabaseAnonKey.length > 0,
    });
  },
};

export default function Home({ data }: PageProps<AuthPageData>) {
  return (
    <main class="auth-shell">
      <section class="auth-panel" aria-labelledby="page-title">
        <div class="brand-block">
          <p class="eyebrow">Jar Bon</p>
          <h1 id="page-title">今日の名前を決める</h1>
          <p class="lead">
            メールなしで、すぐにリレー小説の部屋へ入れるようにします。
          </p>
        </div>

        <HomeApp
          supabaseUrl={data.supabaseUrl}
          supabaseAnonKey={data.supabaseAnonKey}
          isConfigured={data.isConfigured}
        />
      </section>
    </main>
  );
}
