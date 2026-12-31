// Test-only copy of the original first-run data. Keep it out of the plugin bundle.
// Generate distinct PNGs without depending on a browser or Obsidian.
import { deflateSync } from "node:zlib";
import { pngChunk as chunk } from "./png-chunk.mjs";

function solidPng(rgb) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(32);
  header.writeUInt32BE(24, 4);
  header[8] = 8;
  header[9] = 6;
  const row = Buffer.alloc(1 + 32 * 4);
  row.fill(Buffer.from([...rgb, 255]), 1);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array(24).fill(row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export async function seedLegacyBoard(store, reuseBlankBoard = false) {
  await store.ensureLoaded();
  const boardId = "board-starter-workbench";
  const snap = store.snapshot();
  const board = snap.boards[0];
  if (
    (board && (!reuseBlankBoard || snap.boards.length !== 1 ||
      board.id !== boardId || board.title !== "我的画板")) ||
    snap.sources.length || snap.placements.length || snap.relations.length ||
    store.listAttachments().length
  ) {
    throw Error("Legacy board fixture requires an empty test vault");
  }

  const cover1 = await store.putAttachment(solidPng([49, 46, 129]), "cover-studio.png");
  const galleryA = await store.putAttachment(solidPng([15, 23, 42]), "gallery-1.png");
  const galleryB = await store.putAttachment(solidPng([76, 29, 149]), "gallery-2.png");
  const galleryC = await store.putAttachment(solidPng([6, 78, 59]), "gallery-3.png");
  const galleryD = await store.putAttachment(solidPng([124, 45, 18]), "gallery-4.png");

  const exec = async (action, expected = {}) => {
    const res = await store.execute({
      commandId: globalThis.crypto.randomUUID(),
      generation: 1,
      expected,
      action,
    });
    if (res.status !== "committed") {
      throw Error(`Starter board seed failed: ${res.error ?? "unknown"}`);
    }
    return res.revisions;
  };

  const title = "示例工作台 · 链接卡与画布";
  const boardKey = `board:${boardId}`;
  const revisions = board
    ? await exec({ type: "board.rename", id: boardId, title }, { [boardKey]: board.revision })
    : await exec({ type: "board.create", id: boardId, title });

  const linkMultiId = "src-link-multi";
  const linkSingleId = "src-link-single";
  const linkTextId = "src-link-text";
  const noteId = "src-note-idea";
  const castId = "src-cast-lead";

  await exec({
    type: "source.create",
    id: linkMultiId,
    kind: "link",
    title: "多图视觉参考卡片 · 创意工作台方案",
    text: "https://example.com/articles/workbench-visual-system",
    link: {
      schemaVersion: 2,
      originalUrl: "https://example.com/articles/workbench-visual-system",
      title: "多图视觉参考卡片 · 创意工作台方案",
      siteName: "example.com",
      author: "Youjula 参考示例",
      description:
        "这是一张带四图画廊、来源作者、可展开收起简介和底部深色「查看原文」按钮的示例链接卡。点击卡片选中后，可使用上方工具栏修改标题、修改简介、替换本地封面或调整适合内容高度；所有信息都会同步保存为 Vault 内的可读 Markdown 笔记与本地图片附件。",
      status: "ready",
      coverId: galleryA.id,
      imageIds: [galleryA.id, galleryB.id, galleryC.id, galleryD.id],
      quality: "complete",
      previewSource: "本地合成示例",
      extractedImageCount: 4,
    },
  });

  await exec({
    type: "source.create",
    id: linkSingleId,
    kind: "link",
    title: "Youjula Workbench · ItemView 单页宿主方案",
    text: "https://docs.obsidian.md/Plugins/Getting+started/Use+React+in+your+plugin",
    link: {
      schemaVersion: 2,
      originalUrl: "https://docs.obsidian.md/Plugins/Getting+started/Use+React+in+your+plugin",
      title: "Youjula Workbench · ItemView 单页宿主方案",
      siteName: "docs.obsidian.md",
      author: "Obsidian 官方 React 指南",
      description:
        "在 Obsidian 自定义 ItemView 中直接挂载 React Flow 与既有卡片组件，保留点阵自由画布与紫色连线体验。",
      status: "ready",
      coverId: cover1.id,
      imageIds: [cover1.id],
      quality: "complete",
      previewSource: "本地合成示例",
      extractedImageCount: 1,
    },
  });

  await exec({
    type: "source.create",
    id: linkTextId,
    kind: "link",
    title: "无封面长摘要链接卡 · 折叠与展开验证",
    text: "https://example.org/notes/vault-markdown-persistence",
    link: {
      schemaVersion: 2,
      originalUrl: "https://example.org/notes/vault-markdown-persistence",
      title: "无封面长摘要链接卡 · 折叠与展开验证",
      siteName: "example.org",
      author: "设计笔记",
      description:
        "当链接没有封面图时，卡片自动隐藏图片区域并直接展示来源、作者、标题和简介。如果简介超过三行，下方会出现「展开完整简介」按钮，点击即可展开查看全部内容，再次点击可以收起，同时保持底部深色查看原文按钮固定可见。",
      status: "ready",
      quality: "partial",
      previewSource: "本地合成示例",
    },
  });

  await exec({
    type: "source.create",
    id: noteId,
    kind: "note",
    title: "阶段 1 体验要点",
    text: "双击此便签可直接编辑文字。\n\n• 拖动卡片或右下角调整尺寸\n• 拖拽卡片左右圆点创建紫色连线\n• Ctrl+Z / Ctrl+Y 支持撤销重做\n• 关闭标签页重开，所有位置与修改保留",
  });

  await exec({
    type: "source.create",
    id: castId,
    kind: "cast",
    title: "Protagonist (主角卡)",
    text: "黑色高对比角色资产卡，用于验证多类型卡片混排与主题一致性。",
  });

  const frameId = "place-frame-showcase";
  const pMulti = "place-link-multi";
  const pSingle = "place-link-single";
  const pText = "place-link-text";
  const pNote = "place-note-idea";
  const pCast = "place-cast-lead";

  await exec(
    {
      type: "layout.patch",
      boardId,
      placements: [
        {
          id: frameId,
          boardId,
          sourceId: "",
          frame: { schemaVersion: 1, title: "灵感收集与链接卡示例区" },
          x: -40,
          y: -40,
          w: 840,
          h: 720,
        },
        {
          id: pMulti,
          boardId,
          sourceId: linkMultiId,
          frameId,
          x: 0,
          y: 36,
          w: 360,
          h: 610,
        },
        {
          id: pSingle,
          boardId,
          sourceId: linkSingleId,
          frameId,
          x: 410,
          y: 36,
          w: 350,
          h: 370,
        },
        {
          id: pText,
          boardId,
          sourceId: linkTextId,
          frameId,
          x: 410,
          y: 430,
          w: 350,
          h: 220,
        },
        {
          id: pNote,
          boardId,
          sourceId: noteId,
          x: 860,
          y: 36,
          w: 310,
          h: 240,
        },
        {
          id: pCast,
          boardId,
          sourceId: castId,
          x: 860,
          y: 316,
          w: 310,
          h: 340,
        },
      ],
      relations: [
        {
          id: "rel-single-to-multi",
          boardId,
          from: pMulti,
          to: pSingle,
          fromPort: "out",
          toPort: "in",
        },
        {
          id: "rel-single-to-note",
          boardId,
          from: pSingle,
          to: pNote,
          fromPort: "out",
          toPort: "in",
        },
        {
          id: "rel-note-to-cast",
          boardId,
          from: pNote,
          to: pCast,
          fromPort: "bottom",
          toPort: "top",
        },
      ],
    },
    {
      [boardKey]: revisions[boardKey] ?? 0,
      [`source:${linkMultiId}`]: 1,
      [`source:${linkSingleId}`]: 1,
      [`source:${linkTextId}`]: 1,
      [`source:${noteId}`]: 1,
      [`source:${castId}`]: 1,
    },
  );
}
