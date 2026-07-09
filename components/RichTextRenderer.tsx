import type { ComponentChildren, JSX } from "preact";
import {
  isRichTextColor,
  isRichTextFontSize,
  type RichTextMark,
  type RichTextNode,
} from "./richTextConfig.ts";

type Props = {
  content: RichTextNode | null;
};

function getTextStyle(mark: RichTextMark): JSX.CSSProperties | null {
  if (mark.type !== "textStyle") return null;

  const style: JSX.CSSProperties = {};
  const color = mark.attrs?.color;
  const fontSize = mark.attrs?.fontSize;

  if (isRichTextColor(color)) {
    style.color = color;
  }

  if (isRichTextFontSize(fontSize)) {
    style.fontSize = fontSize;
  }

  return Object.keys(style).length === 0 ? null : style;
}

function applyMarks(
  node: RichTextNode,
  child: ComponentChildren,
  keyPrefix: string,
): ComponentChildren {
  return (node.marks ?? []).reduce<ComponentChildren>(
    (current, mark, index) => {
      if (mark.type === "bold") {
        return <strong key={`${keyPrefix}-bold-${index}`}>{current}</strong>;
      }

      if (mark.type === "italic") {
        return <em key={`${keyPrefix}-italic-${index}`}>{current}</em>;
      }

      const style = getTextStyle(mark);
      if (style) {
        return (
          <span key={`${keyPrefix}-style-${index}`} style={style}>
            {current}
          </span>
        );
      }

      return current;
    },
    child,
  );
}

function renderChildren(nodes: RichTextNode[] | undefined, keyPrefix: string) {
  return (nodes ?? []).map((node, index) =>
    renderNode(node, `${keyPrefix}-${index}`)
  );
}

function renderNode(node: RichTextNode, key: string): ComponentChildren {
  if (node.type === "text") {
    return applyMarks(node, node.text ?? "", key);
  }

  if (node.type === "hardBreak") {
    return <br key={key} />;
  }

  if (node.type === "paragraph") {
    return <p key={key}>{renderChildren(node.content, key)}</p>;
  }

  if (node.type === "heading") {
    const level = node.attrs?.level === 2 ? 2 : 3;
    return level === 2
      ? <h2 key={key}>{renderChildren(node.content, key)}</h2>
      : <h3 key={key}>{renderChildren(node.content, key)}</h3>;
  }

  if (node.type === "blockquote") {
    return (
      <blockquote key={key}>{renderChildren(node.content, key)}</blockquote>
    );
  }

  if (node.type === "bulletList") {
    return <ul key={key}>{renderChildren(node.content, key)}</ul>;
  }

  if (node.type === "orderedList") {
    return <ol key={key}>{renderChildren(node.content, key)}</ol>;
  }

  if (node.type === "listItem") {
    return <li key={key}>{renderChildren(node.content, key)}</li>;
  }

  if (node.type === "ruby") {
    const baseText = typeof node.attrs?.base === "string"
      ? node.attrs.base
      : "";
    const rubyText = typeof node.attrs?.text === "string"
      ? node.attrs.text
      : "";
    const base = baseText || renderChildren(node.content, key);

    if (!rubyText) return <>{base}</>;

    return (
      <ruby key={key}>
        {base}
        <rp>《</rp>
        <rt>{rubyText}</rt>
        <rp>》</rp>
      </ruby>
    );
  }

  return <>{renderChildren(node.content, key)}</>;
}

export default function RichTextRenderer({ content }: Props) {
  if (!content) return null;

  return (
    <div class="rich-text-renderer">
      {renderChildren(content.content, "rich")}
    </div>
  );
}
