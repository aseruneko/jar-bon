import type { Handlers } from "$fresh/server.ts";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

type FinishedPage = {
  pageNumber: number;
  body: string;
  authorUsername: string;
};

type AiIllustration = {
  imageBase64: string;
  mimeType: string;
  promptText: string;
  createdAt: string;
};

type FinishedNovel = {
  novelId: string;
  title: string;
  ownerUsername: string;
  pages: FinishedPage[];
  aiIllustration?: AiIllustration | null;
};

type GameState = {
  room: {
    currentPhase: string;
    aiGenerationEnabled?: boolean;
  };
  results: FinishedNovel[];
};

type RoomAiSettings = {
  ai_generation_enabled: boolean;
};

const missingOpenAiKeyMessage = "OPENAI_API_KEY がありません";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
    },
  });
}

function getBearerToken(req: Request) {
  const authorization = req.headers.get("authorization") ?? "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  return match?.[1] ?? "";
}

function makeSupabaseClient(token: string): SupabaseClient {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";

  return createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
    global: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });
}

function truncateForPrompt(value: string, maxLength: number) {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength)}...`;
}

function buildIllustrationPrompt(novel: FinishedNovel) {
  const pages = novel.pages
    .map((page) =>
      [
        `${page.pageNumber}ページ目 / ${page.authorUsername}`,
        truncateForPrompt(page.body, 700),
      ].join("\n")
    )
    .join("\n\n");

  return truncateForPrompt(
    [
      "次のリレー小説の完成作品について、挿絵を1枚描いてください。",
      "",
      "スタイル:",
      "- 日本の小中高生向けアニメーション風のイラスト",
      "- 全年齢向け",
      "- 作品全体の雰囲気を1枚で表現",
      "- 明るすぎず、物語性のある構図",
      "- 文字、ロゴ、署名、吹き出しは入れない",
      "- 暴力表現、性的表現、実在人物風、既存キャラクター風は避ける",
      "",
      `タイトル: ${novel.title}`,
      `タイトル作成者: ${novel.ownerUsername}`,
      "",
      pages,
    ].join("\n"),
    3900,
  );
}

function extractImageBase64(responseJson: Record<string, unknown>) {
  const data = responseJson.data;
  if (!Array.isArray(data)) return "";

  const first = data[0];
  if (!first || typeof first !== "object") return "";

  const imageBase64 = (first as { b64_json?: unknown }).b64_json;
  return typeof imageBase64 === "string" ? imageBase64 : "";
}

async function createAiIllustration(novel: FinishedNovel, openAiKey: string) {
  const prompt = buildIllustrationPrompt(novel);
  const openAiResponse = await fetch(
    "https://api.openai.com/v1/images/generations",
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${openAiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: Deno.env.get("OPENAI_IMAGE_MODEL") ?? "gpt-image-2",
        prompt,
        n: 1,
        size: "1024x1024",
        quality: "low",
      }),
    },
  );

  if (!openAiResponse.ok) {
    const errorBody = await openAiResponse.text();
    throw new Error(errorBody || "AI挿絵を生成できませんでした。");
  }

  const responseJson = await openAiResponse.json() as Record<string, unknown>;
  const imageBase64 = extractImageBase64(responseJson);
  if (!imageBase64) {
    throw new Error("AI挿絵を生成できませんでした。");
  }

  return {
    imageBase64,
    mimeType: "image/png",
    promptText: prompt,
  };
}

export const handler: Handlers = {
  async POST(req, ctx) {
    const openAiKey = Deno.env.get("OPENAI_API_KEY") ?? "";
    if (!openAiKey) {
      return jsonResponse({ error: missingOpenAiKeyMessage }, 400);
    }

    const token = getBearerToken(req);
    if (!token) {
      return jsonResponse({ error: "Authentication is required" }, 401);
    }

    const roomId = ctx.params.roomId;
    const novelId = ctx.params.novelId;
    const supabase = makeSupabaseClient(token);

    const { data: userData, error: userError } = await supabase.auth.getUser(
      token,
    );
    if (userError || !userData.user) {
      return jsonResponse({ error: "Authentication is required" }, 401);
    }

    const { data: gameStateData, error: gameStateError } = await supabase.rpc(
      "get_room_game_state",
      { target_room_id: roomId },
    );
    if (gameStateError || !gameStateData) {
      return jsonResponse({
        error: gameStateError?.message ?? "ゲーム状態を取得できません。",
      }, 403);
    }

    const gameState = gameStateData as GameState;
    if (gameState.room.currentPhase !== "finished") {
      return jsonResponse({ error: "Room is not finished" }, 400);
    }

    const { data: aiSettings, error: aiSettingsError } = await supabase
      .from("rooms")
      .select("ai_generation_enabled")
      .eq("id", roomId)
      .maybeSingle<RoomAiSettings>();

    if (aiSettingsError) {
      return jsonResponse({ error: aiSettingsError.message }, 403);
    }

    if (aiSettings?.ai_generation_enabled === false) {
      return jsonResponse({
        error: "AI generation is disabled for this room",
      }, 403);
    }

    const novel = gameState.results.find((result) =>
      result.novelId === novelId
    );
    if (!novel) {
      return jsonResponse({ error: "Novel does not belong to this room" }, 404);
    }

    if (novel.aiIllustration?.imageBase64) {
      return jsonResponse({ aiIllustration: novel.aiIllustration });
    }

    let illustration: {
      imageBase64: string;
      mimeType: string;
      promptText: string;
    };
    try {
      illustration = await createAiIllustration(novel, openAiKey);
    } catch (error) {
      return jsonResponse({
        error: error instanceof Error
          ? error.message
          : "AI挿絵を生成できませんでした。",
      }, 500);
    }

    const { data: savedIllustration, error: saveError } = await supabase.rpc(
      "save_novel_ai_illustration",
      {
        target_room_id: roomId,
        target_novel_id: novelId,
        next_image_base64: illustration.imageBase64,
        next_mime_type: illustration.mimeType,
        next_prompt_text: illustration.promptText,
      },
    );

    if (saveError || !savedIllustration) {
      return jsonResponse({
        error: saveError?.message ?? "AI挿絵を保存できませんでした。",
      }, 500);
    }

    return jsonResponse({ aiIllustration: savedIllustration });
  },
};
