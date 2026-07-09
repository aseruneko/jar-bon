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
          <img
            class="home-illustration"
            src="/literary-girl.png"
            alt="メガネをかけた文学少女のイラスト"
          />
          <div class="feature-panel">
            <p class="status-label">できること</p>
            <p>
              友だちと部屋を作り、タイトルと本文を順番に受け渡しながら複数の小説を同時に完成させます。
            </p>
            <p>
              完成後は作品閲覧、投票、AI感想、URL限定公開まで楽しめます。
            </p>
          </div>
          <a class="public-rooms-link" href="/public-rooms">
            公開された作品を読む
          </a>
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
