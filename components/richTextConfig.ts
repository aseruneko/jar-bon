export const richTextColors = [
  "#241f1a",
  "#a33f28",
  "#2f7f75",
  "#6b4bb8",
  "#c47b24",
] as const;

export const richTextFontSizes = [
  "0.9rem",
  "1rem",
  "1.2rem",
  "1.5rem",
  "2rem",
] as const;

export type RichTextColor = typeof richTextColors[number];
export type RichTextFontSize = typeof richTextFontSizes[number];

export type RichTextNode = {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: RichTextMark[];
  content?: RichTextNode[];
};

export type RichTextMark = {
  type?: string;
  attrs?: Record<string, unknown>;
};

export function isRichTextColor(value: unknown): value is RichTextColor {
  return typeof value === "string" &&
    richTextColors.includes(value as RichTextColor);
}

export function isRichTextFontSize(value: unknown): value is RichTextFontSize {
  return typeof value === "string" &&
    richTextFontSizes.includes(value as RichTextFontSize);
}

export function emptyRichTextDocument(): RichTextNode {
  return {
    type: "doc",
    content: [{ type: "paragraph" }],
  };
}
