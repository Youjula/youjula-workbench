export type Anchor = {
  start: number;
  end: number;
  page?: number;
  paragraph?: number;
  startMs?: number;
  endMs?: number;
};
export type SourceExcerpt = {
  sourceId: string;
  versionId: string;
  text: string;
  trust: "untrusted";
  anchor: Anchor;
  artifactId?: string;
  attachmentHash?: string;
  draft?: true;
};
export type Citation =
  | { kind: "source-excerpt"; excerpt: SourceExcerpt }
  | {
      kind: "ai-excerpt";
      messageId: string;
      snapshotId: string;
      taskId: string;
      anchor: Anchor;
      text: string;
    }
  | { kind: "user-note"; text: string; derivedFrom: string[] };
