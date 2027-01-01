import { memo, useMemo, type SyntheticEvent } from "react";
import { renderConsoleMarkdownHtml } from "./ai-sse.ts";

function stopLinkPropagation(e: SyntheticEvent<HTMLDivElement>) {
  const view = e.currentTarget.ownerDocument.defaultView;
  if (view && e.target instanceof view.Element && e.target.closest("a")) e.stopPropagation();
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
      onClick={stopLinkPropagation}
      onKeyDown={stopLinkPropagation}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});
