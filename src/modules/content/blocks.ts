import { createHash } from "node:crypto";
import { marked, type Token } from "marked";

export type Block = { id: string; type: string; data: Record<string, any> };
const kinds = new Set([
  "paragraph",
  "heading",
  "quote",
  "list",
  "code",
  "image",
  "table",
  "divider",
  "markdown",
]);
let parserPromise: Promise<(typeof import("mermaid"))["default"]> | undefined;
async function flowchartParser() {
  parserPromise ??= (async () => {
    const [{ default: DOMPurify }, { JSDOM }] = await Promise.all([
      import("dompurify"),
      // Keep the pinned CJS-compatible version: some serverless loaders disable require(ESM).
      import("jsdom"),
    ]);
    // Mermaid's Node parser still sanitizes labels. Supply a real DOM sanitizer,
    // without exposing a browser global to the rest of the API.
    if (!DOMPurify.addHook) Object.assign(DOMPurify, DOMPurify(new JSDOM("").window as any));
    const { default: mermaid } = await import("mermaid");
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict" });
    return mermaid;
  })();
  return parserPromise;
}
export const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Used once for legacy imports; authoring endpoints accept native block arrays. */
export function markdownToBlocks(source: string, prefix = "legacy"): Block[] {
  const blocks: Block[] = [];
  const add = (type: string, data: Record<string, any>) =>
    blocks.push({ id: `${prefix}-${blocks.length}-${hash(data).slice(0, 10)}`, type, data });
  for (const raw of marked.lexer(source)) {
    const token = raw as Token & Record<string, any>;
    switch (token.type) {
      case "space":
        break;
      case "heading":
        add("heading", { level: token.depth, text: token.text });
        break;
      case "hr":
        add("divider", {});
        break;
      case "code": {
        if (token.lang === "mermaid")
          add("markdown", {
            markdown: `\`\`\`mermaid\n${sequenceToFlowchart(token.text)}\n\`\`\``,
          });
        else add("code", { language: token.lang || "text", code: token.text });
        break;
      }
      case "list":
        add("list", {
          listType: token.ordered ? "number" : "bullet",
          items: token.items.map((item: any) => item.text),
        });
        break;
      case "table":
        add("table", {
          headers: token.header.map((c: any) => c.text),
          rows: token.rows.map((row: any[]) => row.map((c) => c.text)),
        });
        break;
      case "blockquote":
        add("quote", { text: token.text });
        break;
      default: {
        const image = /^!\[([^\]]*)\]\(([^\s)]+)(?:\s+"[^"]*")?\)$/.exec(
          (token.text || token.raw).trim(),
        );
        if (image) add("image", { url: image[2], alt: image[1], caption: "" });
        else add("paragraph", { text: token.text || token.raw.trim() });
      }
    }
  }
  return blocks;
}

// Preserve ordered interactions in legacy sequence diagrams using flowchart edges.
export function sequenceToFlowchart(source: string): string {
  if (!/^\s*sequenceDiagram\b/.test(source)) return source;
  const lines = source.split("\n").slice(1),
    names = new Map<string, string>();
  for (const line of lines) {
    const p = /^\s*(?:participant|actor)\s+(\w+)(?:\s+as\s+(.+))?/.exec(line);
    if (p) names.set(p[1]!, p[2] || p[1]!);
  }
  const output = ["flowchart TD"],
    descriptions: string[] = [];
  type Point = { id: string; label?: string };
  let frontier: Point[] = [];
  let number = 0;
  const stack: { decision: string; ends: Point[]; hasElse: boolean }[] = [];
  const quote = (value: string) => value.replace(/"/g, "#quot;");
  const connect = (id: string) => {
    for (const from of frontier)
      output.push(
        "  " + from.id + " -->" + (from.label ? '|"' + quote(from.label) + '"| ' : " ") + id,
      );
    frontier = [{ id }];
  };
  for (const line of lines) {
    const text = line.trim();
    if (!text || text.startsWith("%%") || /^(?:participant|actor)\s/.test(text)) continue;
    if (/^acc(?:Title|Descr):/.test(text)) {
      descriptions.push(text);
      continue;
    }
    const branch = /^alt\s+(.+)$/.exec(text);
    if (branch) {
      const id = "Decision" + ++number;
      output.push("  " + id + '{"' + quote(branch[1]!) + '"}');
      connect(id);
      stack.push({ decision: id, ends: [], hasElse: false });
      frontier = [{ id, label: "Yes" }];
      continue;
    }
    const other = /^else(?:\s+(.+))?$/.exec(text);
    if (other) {
      const frame = stack.at(-1);
      if (!frame) throw Error("Invalid sequence branch");
      frame.ends.push(...frontier);
      frame.hasElse = true;
      frontier = [{ id: frame.decision, label: other[1] || "No" }];
      continue;
    }
    if (text === "end") {
      const frame = stack.pop();
      if (!frame) throw Error("Invalid sequence end");
      frontier = [
        ...frame.ends,
        ...frontier,
        ...(!frame.hasElse ? [{ id: frame.decision, label: "No" }] : []),
      ];
      continue;
    }
    const edge = /^(\w+)\s*[-=x.<>]+\s*(\w+)\s*:\s*(.+)$/.exec(text);
    if (edge) {
      const id = "Step" + ++number;
      const label =
        number +
        ". " +
        (names.get(edge[1]!) || edge[1]) +
        " → " +
        (names.get(edge[2]!) || edge[2]) +
        ": " +
        edge[3];
      output.push("  " + id + '["' + quote(label) + '"]');
      connect(id);
      continue;
    }
    const note = /^Note\s+(?:over|left of|right of)\s+([\w,]+)\s*:\s*(.+)$/i.exec(text);
    if (note) {
      const id = "Note" + ++number;
      output.push("  " + id + '["' + quote(note[1] + ": " + note[2]) + '"]');
      for (const from of frontier) output.push("  " + from.id + " -.- " + id);
      continue;
    }
    throw new Error("Legacy sequence construct needs manual flowchart conversion: " + text);
  }
  if (stack.length || !number) throw Error("Invalid legacy sequence diagram");
  return [output[0], ...descriptions, ...output.slice(1)].join("\n");
}

export function normalizeBlocks(content: unknown, prefix = "legacy"): Block[] {
  if (typeof content === "string") {
    if (content.trim().startsWith("{")) {
      try {
        const parsed = JSON.parse(content);
        if (parsed.root) return normalizeBlocks(parsed, prefix);
      } catch {
        /* Plain text is preserved below. */
      }
    }
    return markdownToBlocks(content, prefix);
  }
  if (content && typeof content === "object" && (content as any).root?.children) {
    const inline = (node: any): string => {
      if (typeof node.text === "string") {
        let text = node.text;
        if (node.format & 16) return `\`${text}\``;
        if (node.format & 1) text = `**${text}**`;
        if (node.format & 2) text = `*${text}*`;
        return text;
      }
      const text = (node.children || []).map(inline).join("");
      return node.type === "link" ? `[${text}](${node.url})` : text;
    };
    return normalizeBlocks(
      (content as any).root.children.map((node: any, i: number) => ({
        id: `${prefix}-${i}`,
        type:
          node.type === "list"
            ? "list"
            : node.type === "heading"
              ? "heading"
              : node.type === "code"
                ? "code"
                : node.type === "markdown"
                  ? "markdown"
                  : node.type === "image"
                    ? "image"
                    : node.type === "horizontalrule"
                      ? "divider"
                      : node.type === "quote"
                        ? "quote"
                        : "paragraph",
        data:
          node.type === "list"
            ? {
                listType: node.listType === "number" ? "number" : "bullet",
                items: (node.children || []).map(inline),
              }
            : node.type === "code"
              ? { code: inline(node), language: node.language || "text" }
              : node.type === "markdown"
                ? { markdown: node.source }
                : node.type === "image"
                  ? { url: node.src, alt: node.altText, caption: node.caption }
                  : {
                      text: inline(node),
                      ...(node.type === "heading"
                        ? { level: Number(node.tag?.slice(1)) || 2 }
                        : {}),
                    },
      })),
      prefix,
    );
  }
  if (content && !Array.isArray(content) && Array.isArray((content as any).blocks))
    return normalizeBlocks((content as any).blocks, prefix);
  if (!Array.isArray(content)) return [];
  return content.flatMap((block, i) => {
    if (!block || !kinds.has(block.type)) throw new Error(`Unsupported block at ${i}`);
    const { id: _id, type: _type, ...flat } = block;
    const data = structuredClone(block.data || flat);
    if (block.type === "code" && data.code === undefined) data.code = data.text || "";
    if (block.type === "heading" && !data.level) data.level = 2;
    if (block.type === "markdown") {
      const source = data.markdown || data.text || "";
      if (!/^\s*```mermaid\s*\n[\s\S]*\n```\s*$/.test(source))
        return markdownToBlocks(source, `${prefix}-${i}`);
      const match = /^\s*```mermaid\s*\n([\s\S]*?)\n```\s*$/.exec(source)!;
      return [
        {
          id: block.id || `${prefix}-${i}`,
          type: "markdown",
          data: { markdown: `\`\`\`mermaid\n${sequenceToFlowchart(match[1]!)}\n\`\`\`` },
        },
      ];
    }
    delete data.markdown;
    return [{ id: block.id || `${prefix}-${i}`, type: block.type, data }];
  });
}

export async function validateBlocks(input: unknown): Promise<Block[]> {
  if (!Array.isArray(input) || input.length > 2000)
    throw new Error("Content must be a native block array (maximum 2000 blocks)");
  const ids = new Set<string>();
  for (const b of input) {
    if (!b || !kinds.has(b.type) || !b.data || typeof b.id !== "string" || ids.has(b.id))
      throw new Error("Invalid block type, data or duplicate block ID");
    ids.add(b.id);
    if (b.type === "markdown") {
      const match =
        /^\s*```mermaid\s*\n((?:flowchart|graph)\s+(?:TD|TB|BT|RL|LR)\b[\s\S]*?)\n```\s*$/.exec(
          b.data.markdown || "",
        );
      if (!match || /%%\{|<script|click\s+|javascript:|^\s*---/im.test(match[1]!))
        throw new Error("Markdown blocks may contain only a Mermaid flowchart");
      const mermaid = await flowchartParser();
      const parsed = await mermaid.parse(match[1]!, { suppressErrors: true });
      if (!parsed) throw new Error("Invalid Mermaid flowchart syntax");
    } else if (
      b.type === "heading" &&
      (!Number.isInteger(b.data.level) || b.data.level < 1 || b.data.level > 6)
    )
      throw new Error("Invalid heading level");
    else if (
      b.type === "list" &&
      (!Array.isArray(b.data.items) || b.data.items.some((x: unknown) => typeof x !== "string"))
    )
      throw new Error("Invalid list items");
    else if (
      b.type === "table" &&
      (!Array.isArray(b.data.headers) ||
        !Array.isArray(b.data.rows) ||
        b.data.rows.some(
          (row: unknown) => !Array.isArray(row) || row.some((cell) => typeof cell !== "string"),
        ))
    )
      throw new Error("Invalid table cells");
    else if (["paragraph", "heading", "quote"].includes(b.type) && typeof b.data.text !== "string")
      throw new Error("Invalid block text");
    else if (b.type === "code" && typeof b.data.code !== "string")
      throw new Error("Invalid code block");
  }
  return normalizeBlocks(input);
}

export function blocksToMarkdown(content: Block[]): string {
  return content
    .map(({ type, data: d }) => {
      if (type === "markdown") return d.markdown;
      if (type === "heading") return `${"#".repeat(d.level || 2)} ${d.text || ""}`;
      if (type === "quote")
        return String((d.text || "") + (d.author ? `\n— ${d.author}` : ""))
          .split("\n")
          .map((s) => `> ${s}`)
          .join("\n");
      if (type === "divider") return "---";
      if (type === "code") return `\`\`\`${d.language || ""}\n${d.code || ""}\n\`\`\``;
      if (type === "list")
        return (d.items || [])
          .map(
            (s: string, i: number) =>
              `${d.listType === "number" || d.style === "ordered" ? `${i + 1}.` : "-"} ${s}`,
          )
          .join("\n");
      if (type === "image")
        return `![${d.alt || ""}](${d.url || d.src || ""})${d.caption ? `\n\n*${d.caption}*` : ""}`;
      if (type === "table") {
        const escape = (s: string) => String(s).replace(/\|/g, "\\|").replace(/\n/g, "<br>");
        const row = (r: string[]) => `| ${r.map(escape).join(" | ")} |`;
        return (
          [
            row(d.headers || []),
            row((d.headers || []).map(() => "---")),
            ...(d.rows || []).map(row),
          ].join("\n") + (d.caption ? `\n\n*${d.caption}*` : "")
        );
      }
      return d.text || "";
    })
    .join("\n\n");
}
