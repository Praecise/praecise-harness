// A small, tolerant HTML reader: enough of the parsing rules to build the tree a browser
// would build for ordinary pages, with no dependency and no script run. It never throws
// on bad markup; what it cannot place it closes or drops, as a browser does.

export interface Element {
  type: "el";
  tag: string;
  attrs: Record<string, string>;
  children: Node[];
  parent?: Element;
}
export interface Text {
  type: "text";
  text: string;
  parent?: Element;
}
export interface Comment {
  type: "comment";
  text: string;
  parent?: Element;
}
export type Node = Element | Text | Comment;

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const RAW = new Set(["script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes"]);
// Opening one of these closes an open paragraph, as the parsing rules say.
const CLOSES_P = new Set([
  "address", "article", "aside", "blockquote", "details", "div", "dl", "fieldset", "figcaption", "figure", "footer", "form",
  "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "main", "menu", "nav", "ol", "p", "pre", "section", "table", "ul",
]);

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", shy: "­", zwj: "‍", zwnj: "‌",
  lrm: "‎", rlm: "‏", copy: "©", reg: "®", trade: "™", hellip: "…", mdash: "—",
  ndash: "–", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", euro: "€", pound: "£",
  middot: "·", bull: "•", times: "×", rarr: "→", larr: "←", laquo: "«", raquo: "»",
};

/** Character references decoded; an unknown name is left as written. */
export function decodeEntities(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);?/gi, (whole, ref: string) => {
    if (ref[0] === "#") {
      const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "�";
      return String.fromCodePoint(code === 0 ? 0xfffd : code);
    }
    const named = NAMED[ref.toLowerCase()];
    return named ?? whole;
  });
}

function parseAttrs(src: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const name = m[1]!.toLowerCase();
    if (name in attrs) continue;
    attrs[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return attrs;
}

/** The document as a tree under a synthetic root element named "#root". */
export function parseHtml(html: string): Element {
  const root: Element = { type: "el", tag: "#root", attrs: {}, children: [] };
  const stack: Element[] = [root];
  const top = (): Element => stack[stack.length - 1]!;
  const add = (node: Node): void => {
    node.parent = top();
    top().children.push(node);
  };
  const closeTo = (tag: string): boolean => {
    for (let i = stack.length - 1; i > 0; i--) {
      if (stack[i]!.tag === tag) {
        stack.length = i;
        return true;
      }
    }
    return false;
  };
  let i = 0;
  const n = html.length;
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      add({ type: "text", text: decodeEntities(html.slice(i)) });
      break;
    }
    if (lt > i) add({ type: "text", text: decodeEntities(html.slice(i, lt)) });
    i = lt;
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      add({ type: "comment", text: html.slice(i + 4, end < 0 ? n : end) });
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (html[i + 1] === "!" || html[i + 1] === "?") {
      const end = html.indexOf(">", i);
      // A CDATA section or a bogus comment: kept as a comment so nothing is lost.
      if (html.startsWith("<![CDATA[", i)) {
        const close = html.indexOf("]]>", i);
        add({ type: "text", text: html.slice(i + 9, close < 0 ? n : close) });
        i = close < 0 ? n : close + 3;
        continue;
      }
      if (!/^<!doctype/i.test(html.slice(i, i + 9))) add({ type: "comment", text: html.slice(i + 2, end < 0 ? n : end) });
      i = end < 0 ? n : end + 1;
      continue;
    }
    const close = /^<\/([a-zA-Z][^\s\/>]*)[^>]*>/.exec(html.slice(i, i + 300));
    if (close) {
      const tag = close[1]!.toLowerCase();
      if (tag === "p" && !closeTo("p")) add({ type: "el", tag: "p", attrs: {}, children: [] });
      else closeTo(tag);
      i += close[0].length;
      continue;
    }
    const open = /^<([a-zA-Z][^\s\/>]*)/.exec(html.slice(i, i + 200));
    if (!open) {
      add({ type: "text", text: "<" });
      i += 1;
      continue;
    }
    // Find the end of the tag, stepping over quoted attribute values.
    let j = i + open[0].length;
    let quote = "";
    for (; j < n; j++) {
      const c = html[j]!;
      if (quote) {
        if (c === quote) quote = "";
      } else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
    }
    const inner = html.slice(i + open[0].length, j);
    const selfClosing = inner.trimEnd().endsWith("/");
    i = j + 1;
    const tag = open[1]!.toLowerCase();
    const el: Element = { type: "el", tag, attrs: parseAttrs(selfClosing ? inner.trimEnd().slice(0, -1) : inner), children: [] };
    if (CLOSES_P.has(tag) && stack.some((e) => e.tag === "p")) closeTo("p");
    if (tag === "li") {
      for (let k = stack.length - 1; k > 0; k--) {
        const t = stack[k]!.tag;
        if (t === "li") {
          stack.length = k;
          break;
        }
        if (t === "ul" || t === "ol") break;
      }
    }
    if ((tag === "td" || tag === "th") && (top().tag === "td" || top().tag === "th")) stack.pop();
    if (tag === "tr") closeTo("tr");
    if (tag === "option" && top().tag === "option") stack.pop();
    add(el);
    if (VOID.has(tag) || selfClosing) continue;
    if (RAW.has(tag)) {
      const endRe = new RegExp(`</${tag}\\s*>`, "i");
      const rest = html.slice(i);
      const m = endRe.exec(rest);
      const body = m ? rest.slice(0, m.index) : rest;
      el.children.push({ type: "text", text: tag === "script" || tag === "style" ? body : decodeEntities(body), parent: el });
      i += m ? m.index + m[0].length : rest.length;
      continue;
    }
    stack.push(el);
  }
  return root;
}

export function* walk(node: Node): Generator<Node> {
  yield node;
  if (node.type === "el") for (const child of node.children) yield* walk(child);
}

export function textOf(node: Node): string {
  if (node.type === "text") return node.text;
  if (node.type === "comment") return "";
  return node.children.map(textOf).join("");
}
