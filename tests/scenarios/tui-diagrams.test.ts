// Mermaid blocks in the TUI as text (a terminal without images): drawn while the answer is written
// (ui.mermaid streaming, the default), the code not shown; a broken source is its code while written
// and its failure's line once it ended; ui.mermaid.source puts the code above the diagram; final
// draws only once the answer ended. The diagrams run on the window's own thread (tui-diagram-worker):
// the window is idle only once what it asked is drawn. Kitty's images: tui-images.test.ts.

import assert from "node:assert/strict";
import { prepare, text as drawText } from "#client/diagrams/mermaid.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";

const fence = (lines: string[]): string => ["```mermaid", ...lines, "```"].join("\n");

/** The diagram drawn in cells: its labels in boxes, the source's lines not shown. */
const drawn = (screen: string, labels: string[], source: string): boolean => labels.every((label) => screen.includes(label)) && screen.includes("─") && !screen.includes(source);

export const scenario = defineScenario({
  name: "tui diagrams",
  clients: { tui: { kind: "tui", columns: 100, rows: 40 } },
  steps: [
    {
      name: "a Mermaid block as text: drawn while the answer streams, its failure's line once it ended; ui.mermaid.source, final",
      async run({ stand, clients: { tui } }) {
        // streaming (the default): the diagram while written, the code not shown
        stand.script([{ text: `the flow:\n\n${fence(["flowchart TD", "  A[Client] --> B[Hub]"])}\n\nthe flow above`, pause: "flow written" }]);
        await tui.type("draw the flow");
        await tui.submit();
        await tui.waitForText((screen) => screen.includes("the flow above") && drawn(screen, ["Client", "Hub"], "A[Client] --> B[Hub]"));
        stand.open("flow written");
        await tui.waitForText((screen) => !tui.app.waitingNow().includes("diagrams") && screen.includes("the flow above"));
        assert.ok(drawn(tui.text(), ["Client", "Hub"], "A[Client] --> B[Hub]"), `drawn once it ended:\n${tui.text()}`);

        // a broken source: its code while written, no failure's line; the line once it ended
        const broken = ["flowchart TD", "  A[Cli"];
        await prepare();
        const failed = drawText(broken.join("\n"), { width: 80, charset: "unicode", live: false });
        const failure = "failure" in failed ? failed.failure : assert.fail("the broken source drew");
        stand.script([{ text: `${fence(broken)}\n\nthe broken one`, pause: "broken written" }]);
        await tui.type("draw a broken one");
        await tui.submit();
        await tui.waitForText((screen) => screen.includes("the broken one") && screen.includes("A[Cli"));
        assert.ok(!tui.text().includes(failure), "no failure's line while written");
        stand.open("broken written");
        await tui.waitForText((screen) => screen.includes("A[Cli") && screen.includes(failure));

        // with its source: the code, then the diagram
        await tui.client.ui.set("ui.mermaid.source", true);
        stand.script([{ text: `${fence(["flowchart LR", "  S[Source] --> D[Drawn]"])}\n\nthe sourced one` }]);
        await tui.type("draw it with its source");
        await tui.submit();
        await tui.waitForText((screen) => screen.includes("the sourced one") && screen.includes("S[Source] --> D[Drawn]") && /│ Drawn │/.test(screen));
        const sourced = tui.text();
        assert.ok(sourced.indexOf("S[Source] --> D[Drawn]") < sourced.lastIndexOf("Source"), "the code above its diagram");
        await tui.client.ui.set("ui.mermaid.source", undefined);

        // final: the code while written, the diagram once it ended
        await tui.client.ui.set("ui.mermaid", "final");
        stand.script([{ text: `${fence(["flowchart LR", "  X[Final] --> Y[Shown]"])}\n\nthe final one`, pause: "final written" }]);
        await tui.type("draw it at the end");
        await tui.submit();
        await tui.waitForText((screen) => screen.includes("the final one") && screen.includes("X[Final] --> Y[Shown]"));
        stand.open("final written");
        await tui.waitForText((screen) => drawn(screen, ["Final", "Shown"], "X[Final] --> Y[Shown]"));
        await tui.client.ui.set("ui.mermaid", undefined);
      },
    },
  ],
});

runScenario(scenario);
