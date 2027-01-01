/** Use the owning window's Obsidian factory, including in detached panes.
 * The standalone web demo has only the standard HTML DOM. */
export function createDetachedElement<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
): HTMLElementTagNameMap[K] {
  const owner: (Window & { createEl?: (name: K) => HTMLElementTagNameMap[K] }) | null =
    doc.defaultView;
  if (owner?.createEl) {
    const element = owner.createEl(tag);
    return element.ownerDocument === doc ? element : doc.adoptNode(element);
  }
  return doc.createElementNS("http://www.w3.org/1999/xhtml", tag) as HTMLElementTagNameMap[K];
}
