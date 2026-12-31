// yj-patch: uiLanguage:ReadonlyTextCard
import { uiText } from "../../../shared/index.ts";
// yj-patch: features/ReadonlyTextCard.tsx:editableTitle
import type { Card } from "../../shared/domain/model";
import { EditableCardTitle } from "./EditableCardTitle";

export function ReadonlyTextCard({ card }: { card: Card }) {
  return (
    <>
      <header>
        <EditableCardTitle card={card} ariaLabel={uiText("只读文本标题")} />
        <small className="yj-card-kind-tag">{uiText("只读文本")}</small>
      </header>
      <div className="note-body nopan" tabIndex={0}>
        {card.text || uiText("暂无正文")}
      </div>
    </>
  );
}
