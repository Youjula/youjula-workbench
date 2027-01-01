// yj-patch: domain:noteRichTextSerialize
import {
  DEFAULT_HIGHLIGHT_YELLOW,
  isSafeRichColor,
  isSafeRichHref,
  type ListKind,
  type RichDocNode,
} from "./noteRichText.ts";

function stringAttribute(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function wrapCodeSpan(text: string): string {
  if (!text.includes("`")) return `\`${text}\``;
  const maxRun = Math.max(...(text.match(/`+/g) ?? []).map((m) => m.length), 1);
  const fence = "`".repeat(maxRun + 1);
  return `${fence} ${text} ${fence}`;
}

function serializeInlineNodes(nodes?: RichDocNode[]): string {
  if (!nodes || nodes.length === 0) return "";
  return nodes
    .map((node) => {
      if (node.type === "hardBreak") return "\n";
      if (node.type !== "text") {
        return node.content ? serializeInlineNodes(node.content) : "";
      }
      const rawText = node.text ?? "";
      if (!rawText) return "";

      const marks = node.marks ?? [];
      if (marks.some((m) => m.type === "code")) {
        let out = wrapCodeSpan(rawText);
        const link = marks.find((m) => m.type === "link");
        const safeHref = link ? isSafeRichHref(stringAttribute(link.attrs?.href)) : null;
        if (safeHref) out = `[${out}](${safeHref})`;
        return out;
      }

      let out = rawText;
      if (marks.some((m) => m.type === "bold")) out = `**${out}**`;
      if (marks.some((m) => m.type === "italic")) out = `*${out}*`;
      if (marks.some((m) => m.type === "strike")) out = `~~${out}~~`;
      if (marks.some((m) => m.type === "underline")) out = `<u>${out}</u>`;

      const hl = marks.find((m) => m.type === "highlight");
      if (hl) {
        const color = isSafeRichColor(stringAttribute(hl.attrs?.color));
        if (!color || color === DEFAULT_HIGHLIGHT_YELLOW) {
          out = `==${out}==`;
        } else {
          out = `<mark style="background-color:${color}">${out}</mark>`;
        }
      }

      const ts = marks.find((m) => m.type === "textStyle");
      if (ts && ts.attrs?.color) {
        const safeColor = isSafeRichColor(stringAttribute(ts.attrs.color));
        if (safeColor) {
          out = `<span style="color:${safeColor}">${out}</span>`;
        }
      }

      const link = marks.find((m) => m.type === "link");
      if (link) {
        const safeHref = isSafeRichHref(stringAttribute(link.attrs?.href));
        if (safeHref) out = `[${out}](${safeHref})`;
      }

      return out;
    })
    .join("");
}

function serializeListNode(
  listNode: RichDocNode,
  kind: ListKind,
  depth: number,
): string {
  const indent = "  ".repeat(depth);
  const startNum =
    typeof listNode.attrs?.start === "number" && Number.isFinite(listNode.attrs.start)
      ? listNode.attrs.start
      : 1;
  const lines: string[] = [];

  (listNode.content ?? []).forEach((item, idx) => {
    const prefix =
      kind === "task"
        ? `- [${item.attrs?.checked ? "x" : " "}] `
        : kind === "ordered"
          ? `${startNum + idx}. `
          : "- ";
    const children = item.content ?? [];
    let wroteFirst = false;

    for (const child of children) {
      if (child.type === "bulletList") {
        if (!wroteFirst) {
          lines.push(`${indent}${prefix}`);
          wroteFirst = true;
        }
        lines.push(serializeListNode(child, "bullet", depth + 1));
      } else if (child.type === "orderedList") {
        if (!wroteFirst) {
          lines.push(`${indent}${prefix}`);
          wroteFirst = true;
        }
        lines.push(serializeListNode(child, "ordered", depth + 1));
      } else if (child.type === "taskList") {
        if (!wroteFirst) {
          lines.push(`${indent}${prefix}`);
          wroteFirst = true;
        }
        lines.push(serializeListNode(child, "task", depth + 1));
      } else {
        const inline = serializeInlineNodes(child.content);
        if (!wroteFirst) {
          lines.push(`${indent}${prefix}${inline}`);
          wroteFirst = true;
        } else if (inline) {
          lines.push(`${indent}  ${inline}`);
        }
      }
    }

    if (!wroteFirst) {
      lines.push(`${indent}${prefix}`);
    }
  });

  return lines.join("\n");
}

function serializeBlocks(nodes?: RichDocNode[]): string[] {
  if (!nodes || nodes.length === 0) return [];
  const blocks: string[] = [];

  for (const node of nodes) {
    switch (node.type) {
      case "paragraph": {
        blocks.push(serializeInlineNodes(node.content));
        break;
      }
      case "heading": {
        const rawLevel = Number(node.attrs?.level ?? 1);
        const level = Math.max(1, Math.min(3, Number.isFinite(rawLevel) ? rawLevel : 1));
        blocks.push(`${"#".repeat(level)} ${serializeInlineNodes(node.content)}`);
        break;
      }
      case "blockquote": {
        const inner = serializeBlocks(node.content).join("\n\n");
        const quoted = inner
          .split("\n")
          .map((l) => (l ? `> ${l}` : ">"))
          .join("\n");
        blocks.push(quoted);
        break;
      }
      case "codeBlock": {
        const langRaw = typeof node.attrs?.language === "string" ? node.attrs.language.trim() : "";
        const safeLang = /^[a-zA-Z0-9_-]{1,32}$/.test(langRaw) ? langRaw : "";
        const rawCode = (node.content ?? []).map((c) => c.text ?? "").join("");
        const maxBackticks = Math.max(
          ...(rawCode.match(/`{3,}/g) ?? []).map((m) => m.length),
          2,
        );
        const fence = "`".repeat(Math.max(3, maxBackticks + 1));
        blocks.push(`${fence}${safeLang}\n${rawCode}\n${fence}`);
        break;
      }
      case "horizontalRule": {
        blocks.push("---");
        break;
      }
      case "bulletList": {
        blocks.push(serializeListNode(node, "bullet", 0));
        break;
      }
      case "orderedList": {
        blocks.push(serializeListNode(node, "ordered", 0));
        break;
      }
      case "taskList": {
        blocks.push(serializeListNode(node, "task", 0));
        break;
      }
      default: {
        if (node.content) {
          blocks.push(serializeInlineNodes(node.content));
        }
        break;
      }
    }
  }

  return blocks;
}

export function tiptapDocToMarkdown(doc: RichDocNode): string {
  const blocks = serializeBlocks(doc?.content);
  while (blocks.length > 0 && blocks[blocks.length - 1] === "") {
    blocks.pop();
  }
  return blocks.join("\n\n");
}
