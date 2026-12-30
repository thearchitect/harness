// Mermaid's SVG tree made fit for react-native-svg: entities decoded, describing attributes gone, the
// root's size left to the client — on the tree's shape as react-native-svg's parser gives it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanSvgTree, decodeEntities, type SvgNode } from "./svg-ast.ts";

test("entities: the named ones of XML and numeric ones decoded, an unknown one as written", () => {
  assert.equal(decodeEntities("a &amp; b &lt; c &gt; d &quot;e&quot; &apos;f&apos;"), `a & b < c > d "e" 'f'`);
  assert.equal(decodeEntities("&#1046; &#x416; &amp;amp;"), "Ж Ж &amp;");
  assert.equal(decodeEntities("&nbsp; stays"), "&nbsp; stays");
});

test("the tree: texts and values decoded, data-*, aria-*, role, class, xml:space gone, the root's size and style the client's", () => {
  const label: SvgNode = { tag: "text", props: { x: 0, textAnchor: "middle", xmlSpace: "preserve", class: "label" }, children: ["a &amp; b &lt; c"] };
  const group: SvgNode = { tag: "g", props: { dataId: "A", dataAst: "node", fill: "#21252c" }, children: [label] };
  const root: SvgNode = {
    tag: "svg",
    props: { xmlns: "http://www.w3.org/2000/svg", viewBox: "0 0 381 422", width: "100%", style: { maxWidth: "381px" }, role: "img", ariaRoledescription: "flowchart", dataMermaidVersion: "13.0.0", fontFamily: "Arimo, Arial, &quot;Liberation Sans&quot;, sans-serif", fontSize: 16 },
    children: [group],
  };
  assert.equal(cleanSvgTree(root), root);
  assert.deepEqual(root.props, { xmlns: "http://www.w3.org/2000/svg", viewBox: "0 0 381 422", fontFamily: 'Arimo, Arial, "Liberation Sans", sans-serif', fontSize: 16 });
  assert.deepEqual(group.props, { fill: "#21252c" });
  assert.deepEqual(label.props, { x: 0, textAnchor: "middle" });
  assert.deepEqual(label.children, ["a & b < c"]);
});

test("an inner element keeps its own width and height", () => {
  const rect: SvgNode = { tag: "rect", props: { width: 40, height: 20 }, children: [] };
  cleanSvgTree({ tag: "svg", props: { width: "100%" }, children: [rect] });
  assert.deepEqual(rect.props, { width: 40, height: 20 });
});
