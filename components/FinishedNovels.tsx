import type { ComponentChildren } from "preact";
import AozoraRubyText from "./AozoraRubyText.tsx";
import RichTextRenderer from "./RichTextRenderer.tsx";
import type { RichTextNode } from "./richTextConfig.ts";

export type AiReview = {
  reviewText: string;
  createdAt: string;
};

export type AiIllustration = {
  imageBase64: string;
  mimeType: string;
  promptText: string;
  createdAt: string;
};

export type FinishedPage = {
  pageNumber: number;
  body: string;
  bodyFormat: "standard" | "rich";
  bodyRich: RichTextNode | null;
  authorUsername: string;
};

export type FinishedNovel = {
  novelId: string;
  title: string;
  ownerUsername: string;
  pages: FinishedPage[];
  aiReview: AiReview | null;
  aiIllustration: AiIllustration | null;
};

type Props = {
  novels: FinishedNovel[];
  renderAiReviewAction?: (novel: FinishedNovel) => ComponentChildren;
  renderAiIllustrationAction?: (novel: FinishedNovel) => ComponentChildren;
};

function renderTextBody(
  body: string | null,
  format: "standard" | "rich",
  richContent: RichTextNode | null,
) {
  if (format === "rich" && richContent) {
    return <RichTextRenderer content={richContent} />;
  }

  return <AozoraRubyText text={body ?? ""} />;
}

export default function FinishedNovels(
  { novels, renderAiReviewAction, renderAiIllustrationAction }: Props,
) {
  return (
    <>
      {novels.map((novel) => {
        const aiReviewAction = renderAiReviewAction?.(novel);
        const aiIllustrationAction = renderAiIllustrationAction?.(novel);

        return (
          <article class="result-novel" key={novel.novelId}>
            <p class="status-label">{novel.ownerUsername} の小説</p>
            <h3>
              <AozoraRubyText text={novel.title} />
            </h3>
            {novel.pages.map((page) => (
              <section class="result-page" key={page.pageNumber}>
                <p class="field-label">
                  {page.pageNumber}ページ目 / {page.authorUsername}
                </p>
                <div class="result-page-body">
                  {renderTextBody(page.body, page.bodyFormat, page.bodyRich)}
                </div>
              </section>
            ))}
            {(novel.aiReview?.reviewText || aiReviewAction) && (
              <section class="ai-review-block">
                <p class="status-label">AI感想</p>
                {novel.aiReview?.reviewText
                  ? <p class="ai-review-text">{novel.aiReview.reviewText}</p>
                  : aiReviewAction}
              </section>
            )}
            {(novel.aiIllustration?.imageBase64 || aiIllustrationAction) && (
              <section class="ai-illustration-block">
                <p class="status-label">AI挿絵</p>
                {novel.aiIllustration?.imageBase64
                  ? (
                    <img
                      class="ai-illustration-image"
                      src={`data:${novel.aiIllustration.mimeType};base64,${novel.aiIllustration.imageBase64}`}
                      alt={`${novel.title} のAI挿絵`}
                    />
                  )
                  : aiIllustrationAction}
              </section>
            )}
          </article>
        );
      })}
    </>
  );
}
