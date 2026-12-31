// yj-patch: uiLanguage:EditableCardTitle
import { uiText } from "../../../shared/index.ts";
// yj-patch: features/EditableCardTitle.tsx:sharedTitleRename
// yj-patch: features/EditableCardTitle.tsx:selectorDecouple
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pencil } from "lucide-react";
import {
  DEFAULT_CARD_TITLES,
  isDefaultCardTitle,
  type Card,
} from "../../shared/domain/model";
import {
  shallowEqual,
  useWorkspaceHandle,
  useWorkspaceSelector,
} from "../application/context";

export { DEFAULT_CARD_TITLES, isDefaultCardTitle };

export function EditableCardTitle({
  card,
  icon,
  asHeading = "span",
  className = "yj-card-title-wrap",
  titleClassName = "yj-card-title-text",
  inputClassName = "yj-card-title-input",
  buttonClassName = "yj-card-title-btn",
  ariaLabel = uiText("卡片标题"),
  buttonAriaLabel = uiText("修改标题"),
  doubleClickTitle = uiText("双击修改标题"),
  renameOnDoubleClick = true,
}: {
  card: Card;
  icon?: ReactNode;
  asHeading?: "h2" | "span";
  className?: string;
  titleClassName?: string;
  inputClassName?: string;
  buttonClassName?: string;
  ariaLabel?: string;
  buttonAriaLabel?: string;
  doubleClickTitle?: string;
  // yj-patch: EditableCardTitle:renameOnDoubleClick
  renameOnDoubleClick?: boolean;
}) {
  const w = useWorkspaceHandle();
  const [editingTitle, setEditingTitle] = useState(false);
  const { writable, titleValue, titleDirty, titlePending, titleError } =
    useWorkspaceSelector((ws) => {
      if (!editingTitle || card.versionId) {
        return {
          writable: ws.writable,
          titleValue: "",
          titleDirty: false,
          titlePending: false,
          titleError: "",
        };
      }
      const d = ws.peekTitleDraft(card);
      return {
        writable: ws.writable,
        titleValue: d.value,
        titleDirty: d.dirty,
        titlePending: d.pending,
        titleError: d.error,
      };
    }, shallowEqual);
  const readonly = Boolean(card.versionId) || !writable;
  const submittedTitleRef = useRef(false);

  useEffect(() => {
    if (!editingTitle) {
      submittedTitleRef.current = false;
      return;
    }
    if (
      submittedTitleRef.current &&
      !titleDirty &&
      !titlePending &&
      !titleError
    ) {
      submittedTitleRef.current = false;
      setEditingTitle(false);
    }
  }, [editingTitle, titleDirty, titlePending, titleError]);

  const saveTitle = async () => {
    submittedTitleRef.current = true;
    if (await w.saveTitle(card)) {
      submittedTitleRef.current = false;
      setEditingTitle(false);
    } else {
      const latest = w.peekTitleDraft(card);
      if (!latest.intent && !latest.pending) {
        submittedTitleRef.current = false;
      }
    }
  };

  const Container = asHeading === "h2" ? "div" : "span";
  const TitleEl = asHeading === "h2" ? "h2" : "span";

  return (
    <Container className={className}>
      {icon}
      {editingTitle && !readonly ? (
        <>
          <input
            autoFocus
            className={`nodrag nopan nowheel ${inputClassName}`}
            aria-label={ariaLabel}
            aria-invalid={Boolean(titleError)}
            title={titleError || undefined}
            maxLength={200}
            value={titleValue}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onChange={(e) => w.editTitle(card, e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                void saveTitle();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                if (w.cancelTitle(card)) setEditingTitle(false);
              }
            }}
            onBlur={() => void saveTitle()}
          />
          {titleError && (
            <span className="yj-card-title-error" role="alert">
              {titleError}
            </span>
          )}
        </>
      ) : (
        <TitleEl
          className={titleClassName}
          title={readonly || !renameOnDoubleClick ? card.title : doubleClickTitle}
          onDoubleClick={(e) => {
            if (readonly || !renameOnDoubleClick) return;
            e.stopPropagation();
            setEditingTitle(true);
          }}
        >
          {card.title}
        </TitleEl>
      )}
      {!readonly && !editingTitle && (
        <button
          type="button"
          className={`nodrag nopan ${buttonClassName}`}
          aria-label={buttonAriaLabel}
          title={buttonAriaLabel}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            setEditingTitle(true);
          }}
        >
          <Pencil size={11} strokeWidth={1.75} />
        </button>
      )}
    </Container>
  );
}
