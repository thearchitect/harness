// Mermaid's SVG made fit for react-native-svg's parser (the web's and the app's drawing): that parser
// keeps XML's entities as they are (`a &amp; b` would show so) and passes every attribute on as a
// prop, so the tree it reads is cleaned before it becomes elements — entities decoded in texts and
// values; the attributes that only describe (data-*, aria-*, role, class, xml:space) gone; the
// root's size and style left to the client, which shrinks the diagram to its width. Pure over the
// tree's shape (react-native-svg's `XmlAST`, its attribute names camel-cased).

export type SvgNode = { tag: string; props: Record<string, unknown>; children: (SvgNode | string)[] };

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** A text or value with XML's entities decoded; an unknown one stays as written. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (entity, name: string) => {
    if (name.startsWith("#x")) {
      return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
    } else if (name.startsWith("#")) {
      return String.fromCodePoint(Number.parseInt(name.slice(1), 10));
    } else {
      return NAMED[name] ?? entity;
    }
  });
}

/** An attribute that only describes the drawing (by its camel-cased name). */
function describes(name: string): boolean {
  return /^(data|aria)[A-Z]/.test(name) || name === "role" || name === "class" || name === "xmlSpace";
}

/** The root's own size and style: the client's to set. */
const ROOT_SIZE = new Set(["width", "height", "style"]);

/** Cleans the tree in place (react-native-svg's parse middleware) and returns it. */
export function cleanSvgTree<N extends SvgNode>(root: N): N {
  const clean = (node: SvgNode, isRoot: boolean): void => {
    for (const [name, value] of Object.entries(node.props)) {
      if (describes(name) || (isRoot && ROOT_SIZE.has(name))) {
        delete node.props[name];
      } else if (typeof value === "string") {
        node.props[name] = decodeEntities(value);
      } else {
        // a number or a style already read: nothing to decode
      }
    }
    node.children = node.children.map((child) => {
      if (typeof child === "string") {
        return decodeEntities(child);
      } else {
        clean(child, false);
        return child;
      }
    });
  };
  clean(root, true);
  return root;
}
