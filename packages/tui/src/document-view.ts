// One of harness's documents in the transcript (the help, Ctrl+H): its title, its Markdown as
// display_file draws it; a click on a link opens it — another document of harness shows here too,
// any other link opens on this machine.

import type { MarkdownTransformer } from "@earendil-works/pi-coding-agent";
import { Markdown, Text, visibleWidth, type Component, type MarkdownTheme, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";

/** The links of a Markdown text: what each shows and where it goes. */
export function markdownLinks(text: string): { label: string; href: string }[] {
  return [...text.matchAll(/(?<!!)\[([^\]\n]+)\]\(([^)\s]+)\)/g)].map((match) => ({ label: match[1] ?? "", href: match[2] ?? "" })).filter((link) => link.label !== "" && link.href !== "");
}

/** A line without its escapes: what the cells show. */
function plain(line: string): string {
  return line.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "").replace(/\x1b\[[0-9;:?]*[ -/]*[@-~]/g, "");
}

export class DocumentView implements Component {
  private readonly heading: Text;
  private readonly body: Markdown;
  private readonly links: { label: string; href: string }[];
  private readonly open: (href: string) => void;

  constructor(document: { path: string; title: string; text: string }, heading: string, md: [MarkdownTheme, number, readonly MarkdownTransformer[]], open: (href: string) => void) {
    const [theme, pad] = md;
    this.heading = new Text(heading, pad, 0);
    this.body = new Markdown(document.text, pad, 0, theme);
    this.links = markdownLinks(document.text);
    this.open = open;
  }

  invalidate(): void {
    this.heading.invalidate();
    this.body.invalidate();
  }

  render(width: number): string[] {
    return [...this.heading.render(width), ...this.body.render(width)];
  }

  /** A click on a link's text: the link, the leftmost one there when a line shows one text twice. */
  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "click" || event.button !== "left") {
      return undefined;
    } else {
      const line = plain(this.render(event.width)[event.y] ?? "");
      const hit = this.links.find((link) => {
        for (let at = line.indexOf(link.label); at >= 0; at = line.indexOf(link.label, at + 1)) {
          const start = visibleWidth(line.slice(0, at));
          if (event.x >= start && event.x < start + visibleWidth(link.label)) {
            return true;
          } else {
            // another place of the same text
          }
        }
        return false;
      });
      if (hit !== undefined) {
        this.open(hit.href);
        return { handled: true };
      } else {
        return undefined; // not on a link
      }
    }
  }
}
