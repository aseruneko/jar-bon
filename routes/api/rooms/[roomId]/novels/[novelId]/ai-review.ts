import type { Handlers } from "$fresh/server.ts";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

type FinishedPage = {
  pageNumber: number;
  body: string;
  authorUsername: string;
};

type FinishedNovel = {
  novelId: string;
  title: string;
  ownerUsername: string;
  pages: FinishedPage[];
  aiReview?: {
    reviewText: string;
    createdAt: string;
  } | null;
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

function buildReviewInput(novel: FinishedNovel) {
  const pages = novel.pages
    .map((page) =>
      [
        `${page.pageNumber}ページ目 / ${page.authorUsername}`,
        page.body,
      ].join("\n")
    )
    .join("\n\n");

  return [
    `タイトル: ${novel.title}`,
    `タイトル作成者: ${novel.ownerUsername}`,
    "",
    pages,
  ].join("\n");
}

function extractOutputText(responseJson: Record<string, unknown>) {
  const directText = responseJson.output_text;
  if (typeof directText === "string" && directText.trim()) {
    return directText.trim();
  }

  const output = responseJson.output;
  if (!Array.isArray(output)) return "";

  const texts: string[] = [];
  for (const item of output) {
    if (!item || typeof item !== "object") continue;

    const content = (item as { content?: unknown }).content;
    if (!Array.isArray(content)) continue;

    for (const part of content) {
      if (!part || typeof part !== "object") continue;

      const text = (part as { text?: unknown }).text;
      if (typeof text === "string") texts.push(text);
    }
  }

  return texts.join("\n").trim();
}

async function createAiReview(novel: FinishedNovel, openAiKey: string) {
  const openAiResponse = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      authorization: `Bearer ${openAiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: Deno.env.get("OPENAI_MODEL") ?? "gpt-5.5",
      instructions: [
        "あなたは友人同士のリレー小説会に参加している読者です。",
        "作品の良いところを中心に、あたたかく、少し遊び心のある日本語の感想を書いてください。",
        "批評や添削ではなく、読後コメントとして自然にしてください。",
        "180文字から320文字程度で、1から2段落にしてください。",
      ].join("\n"),
      input: buildReviewInput(novel),
      max_output_tokens: 500,
    }),
  });

  if (!openAiResponse.ok) {
    const errorBody = await openAiResponse.text();
    throw new Error(errorBody || "AI感想を生成できませんでした。");
  }

  const responseJson = await openAiResponse.json() as Record<string, unknown>;
  const reviewText = extractOutputText(responseJson);
  if (!reviewText) {
    throw new Error("AI感想を生成できませんでした。");
  }

  return reviewText;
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

    if (novel.aiReview?.reviewText) {
      return jsonResponse({ aiReview: novel.aiReview });
    }

    let reviewText = "";
    try {
      reviewText = await createAiReview(novel, openAiKey);
    } catch (error) {
      return jsonResponse({
        error: error instanceof Error
          ? error.message
          : "AI感想を生成できませんでした。",
      }, 500);
    }

    const { data: savedReview, error: saveError } = await supabase.rpc(
      "save_novel_ai_review",
      {
        target_room_id: roomId,
        target_novel_id: novelId,
        next_review_text: reviewText,
      },
    );

    if (saveError || !savedReview) {
      return jsonResponse({
        error: saveError?.message ?? "AI感想を保存できませんでした。",
      }, 500);
    }

    return jsonResponse({ aiReview: savedReview });
  },
};
