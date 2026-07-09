import {
  Editor,
  Extension,
  type JSONContent,
  mergeAttributes,
  Node as TiptapNode,
} from "@tiptap/core";
import Color from "@tiptap/extension-color";
import { TextStyle } from "@tiptap/extension-text-style";
import StarterKit from "@tiptap/starter-kit";
import { useEffect, useRef, useState } from "preact/hooks";
import {
  emptyRichTextDocument,
  richTextColors,
  richTextFontSizes,
  type RichTextNode,
} from "./richTextConfig.ts";

type Props = {
  disabled: boolean;
  initialContent: RichTextNode | null;
  resetKey: string;
  onChange: (nextText: string, nextContent: RichTextNode) => void;
};

const Ruby = TiptapNode.create({
  name: "ruby",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      base: {
        default: "",
      },
      text: {
        default: "",
      },
    };
  },

  parseHTML() {
    return [{ tag: "ruby" }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "ruby",
      mergeAttributes(HTMLAttributes),
      HTMLAttributes.base ?? "",
      ["rp", "《"],
      ["rt", HTMLAttributes.text ?? ""],
      ["rp", "》"],
    ];
  },

  renderText({ node }) {
    return node.attrs.base ?? "";
  },
});

const FontSize = Extension.create({
  name: "fontSize",

  addGlobalAttributes() {
    return [
      {
        types: ["textStyle"],
        attributes: {
          fontSize: {
            default: null,
            parseHTML: (element) => element.style.fontSize || null,
            renderHTML: (attributes) => {
              if (!attributes.fontSize) return {};
              return { style: `font-size: ${attributes.fontSize}` };
            },
          },
        },
      },
    ];
  },
});

function runCommand(editor: Editor | null, command: () => void) {
  if (!editor) return;
  command();
  editor.commands.focus();
}

function richChain(editor: Editor) {
  return editor.chain().focus() as unknown as {
    toggleBold: () => { run: () => boolean };
    toggleItalic: () => { run: () => boolean };
    toggleHeading: (attrs: { level: 2 | 3 }) => { run: () => boolean };
    toggleBlockquote: () => { run: () => boolean };
    toggleBulletList: () => { run: () => boolean };
    toggleOrderedList: () => { run: () => boolean };
    setMark: (
      name: string,
      attrs: Record<string, string>,
    ) => { run: () => boolean };
    undo: () => { run: () => boolean };
    redo: () => { run: () => boolean };
  };
}

export default function RichTextEditor(
  { disabled, initialContent, resetKey, onChange }: Props,
) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!hostRef.current) return;

    const editor = new Editor({
      element: hostRef.current,
      editable: !disabled,
      extensions: [
        StarterKit.configure({
          heading: {
            levels: [2, 3],
          },
        }),
        TextStyle,
        Color.configure({ types: ["textStyle"] }),
        FontSize,
        Ruby,
      ],
      content: (initialContent ?? emptyRichTextDocument()) as JSONContent,
      onSelectionUpdate: () => setVersion((current) => current + 1),
      onUpdate: ({ editor }) => {
        setVersion((current) => current + 1);
        onChange(editor.getText(), editor.getJSON() as RichTextNode);
      },
    });

    editorRef.current = editor;
    onChange(editor.getText(), editor.getJSON() as RichTextNode);

    return () => {
      editor.destroy();
      editorRef.current = null;
    };
  }, [resetKey]);

  useEffect(() => {
    editorRef.current?.setEditable(!disabled);
  }, [disabled]);

  const editor = editorRef.current;

  function insertRuby() {
    if (!editor) return;

    const selection = editor.state.selection;
    const selectedText = editor.state.doc.textBetween(
      selection.from,
      selection.to,
      "",
    );
    const base = selectedText || globalThis.prompt("親文字")?.trim() || "";
    const ruby = globalThis.prompt("ルビ")?.trim() || "";

    if (!base || !ruby) return;

    editor
      .chain()
      .focus()
      .insertContent({
        type: "ruby",
        attrs: { base, text: ruby },
      })
      .run();
  }

  return (
    <div class="rich-editor-shell" data-version={version}>
      <div class="rich-editor-toolbar" aria-label="リッチテキスト操作">
        <button
          type="button"
          class={editor?.isActive("bold") ? "is-active" : ""}
          disabled={disabled}
          onClick={() =>
            runCommand(
              editor,
              () => editor && richChain(editor).toggleBold().run(),
            )}
        >
          B
        </button>
        <button
          type="button"
          class={editor?.isActive("italic") ? "is-active" : ""}
          disabled={disabled}
          onClick={() =>
            runCommand(
              editor,
              () => editor && richChain(editor).toggleItalic().run(),
            )}
        >
          I
        </button>
        <button
          type="button"
          class={editor?.isActive("heading", { level: 2 }) ? "is-active" : ""}
          disabled={disabled}
          onClick={() =>
            runCommand(
              editor,
              () =>
                editor && richChain(editor).toggleHeading({ level: 2 }).run(),
            )}
        >
          H2
        </button>
        <button
          type="button"
          class={editor?.isActive("heading", { level: 3 }) ? "is-active" : ""}
          disabled={disabled}
          onClick={() =>
            runCommand(
              editor,
              () =>
                editor && richChain(editor).toggleHeading({ level: 3 }).run(),
            )}
        >
          H3
        </button>
        <button
          type="button"
          class={editor?.isActive("blockquote") ? "is-active" : ""}
          disabled={disabled}
          onClick={() =>
            runCommand(
              editor,
              () => editor && richChain(editor).toggleBlockquote().run(),
            )}
        >
          引用
        </button>
        <button
          type="button"
          class={editor?.isActive("bulletList") ? "is-active" : ""}
          disabled={disabled}
          onClick={() =>
            runCommand(
              editor,
              () => editor && richChain(editor).toggleBulletList().run(),
            )}
        >
          箇条
        </button>
        <button
          type="button"
          class={editor?.isActive("orderedList") ? "is-active" : ""}
          disabled={disabled}
          onClick={() =>
            runCommand(
              editor,
              () => editor && richChain(editor).toggleOrderedList().run(),
            )}
        >
          番号
        </button>
        <button type="button" disabled={disabled} onClick={insertRuby}>
          ルビ
        </button>
        <select
          aria-label="文字サイズ"
          disabled={disabled}
          onChange={(event) =>
            runCommand(editor, () =>
              editor &&
              richChain(editor).setMark("textStyle", {
                fontSize: (event.currentTarget as HTMLSelectElement).value,
              }).run())}
        >
          <option value="">サイズ</option>
          {richTextFontSizes.map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </select>
        <select
          aria-label="文字色"
          disabled={disabled}
          onChange={(event) =>
            runCommand(editor, () =>
              editor &&
              richChain(editor).setMark("textStyle", {
                color: (event.currentTarget as HTMLSelectElement).value,
              }).run())}
        >
          <option value="">色</option>
          {richTextColors.map((color) => (
            <option key={color} value={color}>
              {color}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={disabled}
          onClick={() =>
            runCommand(editor, () => editor && richChain(editor).undo().run())}
        >
          戻す
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() =>
            runCommand(editor, () => editor && richChain(editor).redo().run())}
        >
          進む
        </button>
      </div>
      <div ref={hostRef} class="rich-editor-host" />
    </div>
  );
}
