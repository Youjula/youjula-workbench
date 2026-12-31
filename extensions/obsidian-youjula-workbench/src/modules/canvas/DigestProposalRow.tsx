import { uiText } from "../../shared/index.ts";
import { AlertTriangle, Check, CheckCircle2 } from "lucide-react";
import type { DigestProposal } from "../../core/domain.ts";

export function DigestProposalRow({
  proposal,
  conflictReason,
  scoreTag,
  checked,
  disabled,
  onToggle,
}: {
  proposal: DigestProposal;
  conflictReason?: string;
  scoreTag?: string;
  checked: boolean;
  disabled: boolean;
  onToggle: (id: string) => void;
}) {
  const verified = proposal.quoteVerified;
  return (
    <label className={`yj-digest-item ${checked ? "is-selected" : ""} ${verified ? "" : "is-unverified"} ${conflictReason ? "is-conflict" : ""}`}>
      <span className="yj-digest-checkbox">
        <input type="checkbox" className="yj-digest-item-input" checked={checked} disabled={disabled} onChange={() => onToggle(proposal.id)} />
        {checked && <Check size={10} strokeWidth={2.8} aria-hidden="true" />}
      </span>
      <span className="yj-digest-item-main">
        <span className="yj-digest-item-top">
          <span className="yj-digest-item-summary">{proposal.summary}</span>
          <span className="yj-digest-badges">
            {scoreTag && <span className="yj-digest-badge is-score tnum">{scoreTag}</span>}
            {conflictReason && (
              <span className="yj-digest-badge is-conflict" title={conflictReason}>
                <AlertTriangle size={10.5} strokeWidth={2.1} aria-hidden="true" /><span>{uiText("可能冲突:")} {conflictReason}</span>
              </span>
            )}
            <span className={`yj-digest-badge ${verified ? "is-verified" : "is-unverified"}`}>
              {verified ? <CheckCircle2 size={10.5} strokeWidth={2.1} aria-hidden="true" /> : <AlertTriangle size={10.5} strokeWidth={2.1} aria-hidden="true" />}
              <span>{verified ? uiText("已核对") : uiText("未匹配原话")}</span>
            </span>
          </span>
        </span>
        {proposal.verbatimQuote && <blockquote className="yj-digest-quote">{proposal.verbatimQuote}</blockquote>}
      </span>
    </label>
  );
}
