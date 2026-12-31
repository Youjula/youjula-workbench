import { memo, useMemo, type KeyboardEvent, type MouseEvent } from "react";
import { renderConsoleMarkdownHtml } from "./ai-sse.ts";

function handleContainerClick(e: MouseEvent<HTMLDivElement>) {
  if (e.target instanceof Element && e.target.closest("a")) {
    e.stopPropagation();
  }
}

function handleContainerKeyDown(e: KeyboardEvent<HTMLDivElement>) {
  if (e.target instanceof Element && e.target.closest("a")) {
    e.stopPropagation();
  }
}

export const ConsoleMarkdown = memo(function ConsoleMarkdown({
  text,
}: {
  text: string;
}) {
  const html = useMemo(() => renderConsoleMarkdownHtml(text), [text]);
  return (
    <div
      className="yj-cn-md"
      onClick={handleContainerClick}
      onKeyDown={handleContainerKeyDown}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});
