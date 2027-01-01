import {
  escapeConsoleHtml,
  renderConsoleMarkdownHtml,
} from "./ai-markdown.ts";

export { escapeConsoleHtml, renderConsoleMarkdownHtml };

export const MAX_SSE_LINE_CHARS = 512 * 1024;
export const MAX_SSE_TEXT_CHARS = 4 * 1024 * 1024;

export function isSseContentType(contentType?: string): boolean {
  return /text\/event-stream/i.test(contentType ?? "");
}

export function looksLikeSseBody(raw: string): boolean {
  return /^\s*(?:event:|data:)/m.test(raw.slice(0, 256));
}

function textOfContent(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  return content
    .map((part) =>
      part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
        ? (part as { text: string }).text
        : "",
    )
    .join("");
}

function extractDeltaPiece(parsed: Record<string, unknown>): string {
  const choices = parsed.choices;
  if (!Array.isArray(choices) || choices.length === 0) return "";
  const first: unknown = choices[0];
  if (!first || typeof first !== "object") return "";
  const choice = first as Record<string, unknown>;

  const delta = choice.delta as Record<string, unknown> | undefined;
  const deltaText = delta ? textOfContent(delta.content) : null;
  if (deltaText !== null) return deltaText;

  if (typeof choice.text === "string") return choice.text;

  const msg = choice.message as Record<string, unknown> | undefined;
  return (msg ? textOfContent(msg.content) : null) ?? "";
}

function extractReasoningPiece(parsed: Record<string, unknown>): string {
  const choices = parsed.choices;
  if (!Array.isArray(choices) || choices.length === 0) return "";
  const first: unknown = choices[0];
  if (!first || typeof first !== "object") return "";
  const delta = (first as Record<string, unknown>).delta as
    | Record<string, unknown>
    | undefined;
  if (!delta) return "";
  const raw = delta.reasoning_content ?? delta.reasoning;
  return textOfContent(raw) ?? "";
}

export class SseStreamAccumulator {
  text = "";
  reasoning = "";
  model: string | undefined;
  done = false;
  eventCount = 0;
  streamError: string | undefined;
  private buffer = "";
  private droppingOversizedLine = false;

  constructor(
    private readonly onDelta?: (delta: string, accumulated: string) => void,
    private readonly onReasoningDelta?: (delta: string, accumulated: string) => void,
  ) {}

  push(chunk: string): void {
    if (!chunk) return;
    let start = 0;

    if (this.droppingOversizedLine) {
      const nlIdx = chunk.indexOf("\n");
      if (nlIdx < 0) return;
      this.droppingOversizedLine = false;
      start = nlIdx + 1;
    }

    const firstNl = chunk.indexOf("\n", start);
    if (firstNl < 0) {
      const remainderLen = chunk.length - start;
      if (this.buffer.length + remainderLen > MAX_SSE_LINE_CHARS) {
        this.buffer = "";
        this.droppingOversizedLine = true;
        return;
      }
      this.buffer += start === 0 ? chunk : chunk.slice(start);
      return;
    }

    if (this.buffer.length + (firstNl - start) <= MAX_SSE_LINE_CHARS) {
      this.processLine(this.buffer + chunk.slice(start, firstNl));
    }
    this.buffer = "";
    start = firstNl + 1;

    while (start < chunk.length) {
      const nextNl = chunk.indexOf("\n", start);
      if (nextNl < 0) {
        const tailLen = chunk.length - start;
        if (tailLen > MAX_SSE_LINE_CHARS) {
          this.droppingOversizedLine = true;
        } else {
          this.buffer = chunk.slice(start);
        }
        return;
      }
      if (nextNl - start <= MAX_SSE_LINE_CHARS) {
        this.processLine(chunk.slice(start, nextNl));
      }
      start = nextNl + 1;
    }
  }

  flush(): void {
    if (!this.droppingOversizedLine && this.buffer.trim()) {
      this.processLine(this.buffer);
    }
    this.buffer = "";
    this.droppingOversizedLine = false;
  }

  private processLine(rawLine: string): void {
    const trimmed = rawLine.trim();
    if (
      !trimmed ||
      trimmed.startsWith(":") ||
      trimmed.startsWith("event:") ||
      trimmed.startsWith("id:") ||
      trimmed.startsWith("retry:")
    ) {
      return;
    }
    if (!trimmed.startsWith("data:")) return;

    const afterPrefix = trimmed.slice(5);
    const payload = afterPrefix.startsWith(" ") ? afterPrefix.slice(1) : afterPrefix;
    const cleaned = payload.trim();
    if (!cleaned) return;

    if (cleaned === "[DONE]") {
      this.done = true;
      this.eventCount++;
      return;
    }

    try {
      const parsed = JSON.parse(cleaned) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object") return;
      this.eventCount++;
      if (typeof parsed.model === "string" && parsed.model) {
        this.model = parsed.model;
      }
      const errObj = parsed.error as { message?: unknown } | undefined;
      if (errObj && typeof errObj.message === "string" && errObj.message.trim()) {
        this.streamError = errObj.message.trim();
      }
      const reasoningPiece = extractReasoningPiece(parsed);
      if (reasoningPiece) {
        const remR = MAX_SSE_TEXT_CHARS - this.reasoning.length;
        if (remR > 0) {
          const accR =
            reasoningPiece.length <= remR ? reasoningPiece : reasoningPiece.slice(0, remR);
          this.reasoning += accR;
          this.onReasoningDelta?.(accR, this.reasoning);
        }
      }
      const piece = extractDeltaPiece(parsed);
      if (piece) {
        const remaining = MAX_SSE_TEXT_CHARS - this.text.length;
        if (remaining > 0) {
          const accepted = piece.length <= remaining ? piece : piece.slice(0, remaining);
          this.text += accepted;
          this.onDelta?.(accepted, this.text);
        }
        if (this.text.length >= MAX_SSE_TEXT_CHARS) {
          this.done = true;
        }
      }
    } catch {
      // Ignore malformed/keepalive SSE frames mid-stream
    }
  }
}
