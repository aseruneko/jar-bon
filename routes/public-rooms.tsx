import type { Handlers, PageProps } from "$fresh/server.ts";
import PublicRoomsList from "../islands/PublicRoomsList.tsx";

type PublicRoomsPageData = {
  supabaseUrl: string;
  supabaseAnonKey: string;
  isConfigured: boolean;
};

export const handler: Handlers<PublicRoomsPageData> = {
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

export default function PublicRooms(
  { data }: PageProps<PublicRoomsPageData>,
) {
  return (
    <main class="auth-shell">
      <section class="single-panel" aria-labelledby="page-title">
        <PublicRoomsList
          supabaseUrl={data.supabaseUrl}
          supabaseAnonKey={data.supabaseAnonKey}
          isConfigured={data.isConfigured}
        />
      </section>
    </main>
  );
}
