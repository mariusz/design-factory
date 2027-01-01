export function splitFrontmatter(markdown: string) {
  const normalized = markdown.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  if (!normalized.startsWith("---\n")) {
    throw new Error("worker.md must start with a --- frontmatter fence");
  }

  let end = -1;
  let searchFrom = 3;

  while (searchFrom < normalized.length) {
    const candidate = normalized.indexOf("\n---", searchFrom);

    if (candidate === -1) break;

    const afterFence = candidate + 4;

    if (afterFence === normalized.length || normalized[afterFence] === "\n") {
      end = candidate;
      break;
    }

    searchFrom = afterFence;
  }

  if (end === -1) {
    throw new Error("worker.md is missing the closing --- frontmatter fence");
  }

  const afterFence = end + 4;

  return {
    frontmatter: end === 3 ? "" : normalized.slice(4, end),
    body: afterFence === normalized.length ? "" : normalized.slice(end + 5),
  };
}
