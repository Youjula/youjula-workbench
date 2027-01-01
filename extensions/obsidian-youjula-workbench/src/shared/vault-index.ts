/** The in-memory folder index exposed by Obsidian and by the demo vault. */
export interface IndexedFolder {
  path: string;
  children: readonly { path: string }[];
}

export function* indexedFolderFiles(
  root: IndexedFolder | null,
  skipFolder: (path: string) => boolean,
): Generator<{ path: string }> {
  if (!root || !root.path || root.path === "/" || skipFolder(root.path)) return;
  const folders = [root];
  for (let i = 0; i < folders.length; i++) {
    const folder = folders[i];
    for (const item of folder.children) {
      if (!item.path.startsWith(`${folder.path}/`)) continue;
      if ("children" in item && Array.isArray(item.children)) {
        if (!skipFolder(item.path)) folders.push({ path: item.path, children: item.children });
      } else {
        yield item;
      }
    }
  }
}
