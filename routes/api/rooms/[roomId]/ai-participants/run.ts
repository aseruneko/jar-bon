import type { Handlers } from "$fresh/server.ts";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

type Member = {
  userId: string;
  aiParticipantId?: string | null;
  username: string;
  isAi?: boolean;
  hasSubmitted: boolean;
};

type GameState = {
  room: {
    currentPhase: "waiting" | "title" | "page" | "finished";
    currentPage: number;
    pageCount: number;
  };
  members: Member[];
};

type PageAssignment = {
  novel_id: string;
};

type NovelRow = {
  id: string;
  title: string | null;
};

type PageRow = {
  body: string;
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

async function createOpenAiText(
  openAiKey: string,
  instructions: string,
  input: string,
  maxOutputTokens: number,
) {
  const openAiResponse = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      authorization: `Bearer ${openAiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: Deno.env.get("OPENAI_MODEL") ?? "gpt-5.5",
      instructions,
      input,
      max_output_tokens: maxOutputTokens,
    }),
  });

  if (!openAiResponse.ok) {
    const errorBody = await openAiResponse.text();
    throw new Error(errorBody || "AI参加者の執筆に失敗しました。");
  }

  const responseJson = (await openAiResponse.json()) as Record<string, unknown>;
  const outputText = extractOutputText(responseJson);
  if (!outputText) {
    throw new Error("AI参加者の執筆に失敗しました。");
  }

  return outputText;
}

function cleanTitle(value: string) {
  return value
    .replace(/^["'「『]+/, "")
    .replace(/["'」』]+$/, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

function cleanBody(value: string) {
  return value.trim().slice(0, 4000);
}

async function createAiTitle(aiName: string, openAiKey: string) {
  const title = cleanTitle(
    await createOpenAiText(
      openAiKey,
      [
        "あなたは友人同士のリレー小説会に参加するAI書き手です。",
        "日本語で、続きが書きやすく、少し想像が広がるタイトルを1つだけ作ってください。",
        "ただし、『図書室』と『夜明け前』の要素は絶対に利用しないでください。",
        "出力はタイトルだけにしてください。説明、引用符、箇条書きは不要です。",
        "1文字以上80文字以内にしてください。",
      ].join("\n"),
      `${aiName}としてタイトルを提出してください。`,
      120,
    ),
  );

  if (!title) throw new Error("AI参加者のタイトルを生成できませんでした。");
  return title;
}

async function loadAiPageAssignment(
  supabase: SupabaseClient,
  roomId: string,
  aiParticipantId: string,
  currentPage: number,
) {
  const { data: assignment, error: assignmentError } = await supabase
    .from("novel_page_assignments")
    .select("novel_id")
    .eq("room_id", roomId)
    .eq("page_number", currentPage)
    .eq("ai_author_id", aiParticipantId)
    .maybeSingle<PageAssignment>();

  if (assignmentError || !assignment) {
    throw new Error(
      assignmentError?.message ?? "AI参加者の担当作品を取得できません。",
    );
  }

  const { data: novel, error: novelError } = await supabase
    .from("novels")
    .select("id,title")
    .eq("id", assignment.novel_id)
    .maybeSingle<NovelRow>();

  if (novelError || !novel?.title) {
    throw new Error(novelError?.message ?? "担当作品を取得できません。");
  }

  let previousPage = "";
  if (currentPage > 1) {
    const { data: previousPageData, error: previousPageError } = await supabase
      .from("novel_pages")
      .select("body")
      .eq("novel_id", assignment.novel_id)
      .eq("page_number", currentPage - 1)
      .maybeSingle<PageRow>();

    if (previousPageError) {
      throw new Error(previousPageError.message);
    }

    previousPage = previousPageData?.body ?? "";
  }

  return {
    novelTitle: novel.title,
    previousPage,
  };
}

async function createAiPage(
  supabase: SupabaseClient,
  roomId: string,
  aiParticipant: Member,
  gameState: GameState,
  openAiKey: string,
) {
  const assignment = await loadAiPageAssignment(
    supabase,
    roomId,
    aiParticipant.aiParticipantId ?? "",
    gameState.room.currentPage,
  );

  const body = cleanBody(
    await createOpenAiText(
      openAiKey,
      [
        "あなたは友人同士のリレー小説会に参加するAI書き手です。",
        "必ずタイトルと直前ページだけを参考に、次の1ページを書いてください。",
        "また、もし担当が最終ページなら、必ず物語を終わらせてください。",
        "他のページや結末は想像で補いすぎず、次の人が続きを書きやすい余白を残してください。",
        "日本語で、本文だけを出力してください。見出し、説明、箇条書きは不要です。",
        "1文字以上1500文字以内にしてください。",
      ].join("\n"),
      truncateForPrompt(
        [
          `AI書き手: ${aiParticipant.username}`,
          `現在ページ: ${gameState.room.currentPage} / ${gameState.room.pageCount}`,
          `タイトル: ${assignment.novelTitle}`,
          "",
          gameState.room.currentPage > 1
            ? `直前ページ:\n${assignment.previousPage}`
            : "1ページ目です。タイトルから物語を始めてください。",
        ].join("\n"),
        6000,
      ),
      1600,
    ),
  );

  if (!body) throw new Error("AI参加者の本文を生成できませんでした。");
  return body;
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
    const supabase = makeSupabaseClient(token);

    const { data: userData, error: userError } =
      await supabase.auth.getUser(token);
    if (userError || !userData.user) {
      return jsonResponse({ error: "Authentication is required" }, 401);
    }

    const { data: gameStateData, error: gameStateError } = await supabase.rpc(
      "get_room_game_state",
      { target_room_id: roomId },
    );
    if (gameStateError || !gameStateData) {
      return jsonResponse(
        {
          error: gameStateError?.message ?? "ゲーム状態を取得できません。",
        },
        403,
      );
    }

    const gameState = gameStateData as GameState;
    if (
      gameState.room.currentPhase !== "title" &&
      gameState.room.currentPhase !== "page"
    ) {
      return jsonResponse({ submitted: 0 });
    }

    const pendingAiParticipants = gameState.members.filter(
      (member) => member.isAi && member.aiParticipantId && !member.hasSubmitted,
    );
    if (pendingAiParticipants.length === 0) {
      return jsonResponse({ submitted: 0 });
    }

    let submitted = 0;
    try {
      for (const aiParticipant of pendingAiParticipants) {
        if (!aiParticipant.aiParticipantId) continue;

        if (gameState.room.currentPhase === "title") {
          const title = await createAiTitle(aiParticipant.username, openAiKey);
          const { error } = await supabase.rpc("submit_ai_title", {
            target_room_id: roomId,
            target_ai_participant_id: aiParticipant.aiParticipantId,
            next_title: title,
          });
          if (error) throw new Error(error.message);
          submitted += 1;
          continue;
        }

        const body = await createAiPage(
          supabase,
          roomId,
          aiParticipant,
          gameState,
          openAiKey,
        );
        const { error } = await supabase.rpc("submit_ai_page", {
          target_room_id: roomId,
          target_ai_participant_id: aiParticipant.aiParticipantId,
          next_body: body,
        });
        if (error) throw new Error(error.message);
        submitted += 1;
      }
    } catch (error) {
      return jsonResponse(
        {
          error:
            error instanceof Error
              ? error.message
              : "AI参加者の執筆に失敗しました。",
        },
        500,
      );
    }

    return jsonResponse({ submitted });
  },
};
