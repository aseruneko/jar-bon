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

type AiPersonality =
  | "normal"
  | "weird"
  | "wild"
  | "romance"
  | "battle"
  | "detective"
  | "space"
  | "surveillance";

type AiParticipantRow = {
  id: string;
  slot: number;
  personality: AiPersonality;
};

type ExistingTitleRow = {
  title: string | null;
};

type PersonalityPrompt = {
  label: string;
  titleDirection: string;
  pageDirection: string;
};

const missingOpenAiKeyMessage = "OPENAI_API_KEY がありません";

const personalityPrompts: Record<AiPersonality, PersonalityPrompt> = {
  normal: {
    label: "ふつうAI",
    titleDirection:
      "特定ジャンルへ偏りすぎず、自然で読みやすく、続きを想像しやすい題材にしてください。",
    pageDirection:
      "自然で読みやすい流れを作り、登場人物と出来事を無理なく前へ進めてください。",
  },
  weird: {
    label: "へんなAI",
    titleDirection:
      "日常の中に少し意外な発想や不思議な違和感を1つ混ぜてください。",
    pageDirection:
      "筋を壊さない範囲で、少し意外な発想や妙な違和感を1つ加えてください。",
  },
  wild: {
    label: "あばれAI",
    titleDirection:
      "大胆で予想外の事件が始まりそうな、勢いのある題材にしてください。",
    pageDirection:
      "前ページの事実を覆さずに、唐突で大胆な事件や要素を投入してください。ただし支離滅裂にはしないでください。",
  },
  romance: {
    label: "恋愛AI",
    titleDirection:
      "好意、すれ違い、秘密など、人間関係が動き出しそうな全年齢向けの題材にしてください。",
    pageDirection:
      "全年齢向けの範囲で、好意、すれ違い、秘密などの人間関係を物語の中心へ寄せてください。",
  },
  battle: {
    label: "バトルAI",
    titleDirection:
      "対立、能力、勝負や冒険を予感させる、動きのある題材にしてください。",
    pageDirection:
      "対立、能力、勝負やアクションを積極的に導入してください。過度に残酷な描写は避けてください。",
  },
  detective: {
    label: "探偵AI",
    titleDirection: "謎、手掛かり、秘密や事件を予感させる題材にしてください。",
    pageDirection:
      "謎、手掛かり、秘密や推理を物語に加えてください。最終ページでなければ核心を安易に解決しないでください。",
  },
  space: {
    label: "宇宙AI",
    titleDirection:
      "科学技術、宇宙、未来や未知の存在を感じさせるSFの題材にしてください。",
    pageDirection:
      "科学技術、宇宙、未来や未知の存在など、SFらしい方向へ物語を寄せてください。",
  },
  surveillance: {
    label: "監視AI",
    titleDirection:
      "監視、統制、厳しい規則や管理社会を感じさせるディストピアの題材にしてください。",
    pageDirection:
      "監視、統制、規則や管理社会など、ディストピアらしい緊張を物語に加えてください。",
  },
};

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

function normalizeTitle(value: string) {
  return value.normalize("NFKC").replace(/\s+/g, "").toLocaleLowerCase();
}

async function createAiTitle(
  aiParticipant: AiParticipantRow,
  existingTitles: string[],
  openAiKey: string,
  attempt: number,
) {
  const personality = personalityPrompts[aiParticipant.personality];
  const title = cleanTitle(
    await createOpenAiText(
      openAiKey,
      [
        "あなたは友人同士のリレー小説会に参加するAI書き手です。",
        "日本語で、続きが書きやすく、少し想像が広がるタイトルを1つだけ作ってください。",
        `あなたの個性は「${personality.label}」です。`,
        personality.titleDirection,
        "ただし、『図書室』と『夜明け前』の要素は絶対に利用しないでください。",
        "すでに提出されたタイトルと同じタイトル、主要語、似た構図は避けてください。",
        "出力はタイトルだけにしてください。説明、引用符、箇条書きは不要です。",
        "1文字以上80文字以内にしてください。",
      ].join("\n"),
      truncateForPrompt(
        [
          `AI枠: ${aiParticipant.slot}`,
          `個性: ${personality.label}`,
          `生成試行: ${attempt}`,
          "避けるタイトル:",
          existingTitles.length > 0 ? existingTitles.join("\n") : "なし",
        ].join("\n"),
        4000,
      ),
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
  aiParticipant: AiParticipantRow,
  gameState: GameState,
  openAiKey: string,
) {
  const assignment = await loadAiPageAssignment(
    supabase,
    roomId,
    aiParticipant.id,
    gameState.room.currentPage,
  );
  const personality = personalityPrompts[aiParticipant.personality];

  const body = cleanBody(
    await createOpenAiText(
      openAiKey,
      [
        "あなたは友人同士のリレー小説会に参加するAI書き手です。",
        `あなたの個性は「${personality.label}」です。`,
        personality.pageDirection,
        "個性よりも、以下のリレー小説のルールを優先してください。",
        "必ずタイトルと直前ページだけを参考に、次の1ページを書いてください。",
        "直前ページに書かれた事実、人物、関係性を尊重してください。",
        "また、もし担当が最終ページなら、必ず物語を終わらせてください。",
        "他のページや結末は想像で補いすぎず、次の人が続きを書きやすい余白を残してください。",
        "日本語で、本文だけを出力してください。見出し、説明、箇条書きは不要です。",
        "1文字以上1500文字以内にしてください。",
      ].join("\n"),
      truncateForPrompt(
        [
          `AI枠: ${aiParticipant.slot}`,
          `個性: ${personality.label}`,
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

    const pendingAiParticipantIds = pendingAiParticipants.flatMap((member) =>
      member.aiParticipantId ? [member.aiParticipantId] : []
    );
    const { data: aiParticipantRows, error: aiParticipantError } =
      await supabase
        .from("room_ai_participants")
        .select("id,slot,personality")
        .eq("room_id", roomId)
        .in("id", pendingAiParticipantIds)
        .returns<AiParticipantRow[]>();

    if (aiParticipantError || !aiParticipantRows) {
      return jsonResponse(
        {
          error: aiParticipantError?.message ??
            "AI参加者の個性を取得できません。",
        },
        500,
      );
    }

    const aiParticipantsById = new Map(
      aiParticipantRows.map((participant) => [participant.id, participant]),
    );
    let existingTitles: string[] = [];
    if (gameState.room.currentPhase === "title") {
      const { data: existingTitleRows, error: existingTitlesError } =
        await supabase
          .from("novels")
          .select("title")
          .eq("room_id", roomId)
          .not("title", "is", null)
          .returns<ExistingTitleRow[]>();

      if (existingTitlesError) {
        return jsonResponse({ error: existingTitlesError.message }, 500);
      }

      existingTitles = (existingTitleRows ?? []).flatMap((row) =>
        row.title ? [row.title] : []
      );
    }

    let submitted = 0;
    try {
      for (const pendingAiParticipant of pendingAiParticipants) {
        if (!pendingAiParticipant.aiParticipantId) continue;
        const aiParticipant = aiParticipantsById.get(
          pendingAiParticipant.aiParticipantId,
        );
        if (!aiParticipant || !personalityPrompts[aiParticipant.personality]) {
          throw new Error("AI参加者の個性が正しく設定されていません。");
        }

        if (gameState.room.currentPhase === "title") {
          let title = "";
          for (let attempt = 1; attempt <= 3; attempt += 1) {
            const candidate = await createAiTitle(
              aiParticipant,
              existingTitles,
              openAiKey,
              attempt,
            );
            const normalizedCandidate = normalizeTitle(candidate);
            const isDuplicate = existingTitles.some((existingTitle) =>
              normalizeTitle(existingTitle) === normalizedCandidate
            );
            if (!isDuplicate) {
              title = candidate;
              break;
            }
          }

          if (!title) {
            throw new Error("重複しないAIタイトルを生成できませんでした。");
          }

          const { error } = await supabase.rpc("submit_ai_title", {
            target_room_id: roomId,
            target_ai_participant_id: aiParticipant.id,
            next_title: title,
          });
          if (error) throw new Error(error.message);
          existingTitles.push(title);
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
          target_ai_participant_id: aiParticipant.id,
          next_body: body,
        });
        if (error) throw new Error(error.message);
        submitted += 1;
      }
    } catch (error) {
      return jsonResponse(
        {
          error: error instanceof Error
            ? error.message
            : "AI参加者の執筆に失敗しました。",
        },
        500,
      );
    }

    return jsonResponse({ submitted });
  },
};
