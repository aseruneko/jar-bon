import type { ComponentChildren } from "preact";

type Props = {
  text: string;
};

const implicitRubyBasePattern = /[\p{Script=Han}々仝〆〇ヶ〻A-Za-z0-9]/u;

function isImplicitRubyBase(char: string) {
  return implicitRubyBasePattern.test(char);
}

function findImplicitBaseStart(text: string, openIndex: number) {
  let index = openIndex;

  while (index > 0) {
    const char = text[index - 1];
    if (!isImplicitRubyBase(char)) break;
    index -= 1;
  }

  return index;
}

function parseAozoraRuby(text: string): ComponentChildren[] {
  const nodes: ComponentChildren[] = [];
  let cursor = 0;
  let key = 0;

  while (cursor < text.length) {
    const openIndex = text.indexOf("《", cursor);
    if (openIndex === -1) {
      nodes.push(text.slice(cursor));
      break;
    }

    const closeIndex = text.indexOf("》", openIndex + 1);
    if (closeIndex === -1) {
      nodes.push(text.slice(cursor));
      break;
    }

    const markerIndex = Math.max(
      text.lastIndexOf("｜", openIndex),
      text.lastIndexOf("|", openIndex),
    );
    const hasExplicitMarker = markerIndex >= cursor;
    const baseStart = hasExplicitMarker
      ? markerIndex
      : findImplicitBaseStart(text, openIndex);

    if (baseStart === openIndex) {
      nodes.push(text.slice(cursor, openIndex + 1));
      cursor = openIndex + 1;
      continue;
    }

    const prefixEnd = hasExplicitMarker ? markerIndex : baseStart;
    const baseStartContent = hasExplicitMarker ? markerIndex + 1 : baseStart;
    const base = text.slice(baseStartContent, openIndex);
    const ruby = text.slice(openIndex + 1, closeIndex);

    if (!base || !ruby) {
      nodes.push(text.slice(cursor, openIndex + 1));
      cursor = openIndex + 1;
      continue;
    }

    nodes.push(text.slice(cursor, prefixEnd));
    nodes.push(
      <ruby key={`ruby-${key++}`}>
        {base}
        <rp>《</rp>
        <rt>{ruby}</rt>
        <rp>》</rp>
      </ruby>,
    );
    cursor = closeIndex + 1;
  }

  return nodes;
}

export default function AozoraRubyText({ text }: Props) {
  return <>{parseAozoraRuby(text)}</>;
}
