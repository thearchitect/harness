// `harness update [status|run|prepare|bump|build|switch|cancel|rollback]`: the update of harness in
// its configuration with no hub and no window (mechanics.ts) — what the panel does, from a terminal,
// and what a harness that does not start any more still has.

import { readRecipe } from "#hub/updates.ts";
import { UPDATE_PHASES, type UpdateRun } from "#protocol/update-run.ts";
import { Update, UpdateRefused } from "./mechanics.ts";

const USAGE = "usage: harness update [status|run|prepare|bump|build|switch|cancel|rollback]";

/** `running`: the revision of harness that runs (a bump to it is up to date). */
export async function updateCommand(home: string, args: string[], running: string): Promise<void> {
  const recipe = readRecipe(process.env.HARNESS_MANIFEST);
  const what = args[0] ?? "status";
  if (recipe === undefined) {
    throw new Error("this harness's configuration declares no update: it updates harness its own way (docs/operations/install.md)");
  } else {
    // a terminal sees the commands' output as they run, and answers what they ask (sudo)
    const terminal = process.stdin.isTTY === true && process.stdout.isTTY === true;
    const update = new Update({ home, recipe, running, terminal, ...(terminal ? { echo: (text: string) => process.stdout.write(text) } : {}) });
    try {
      switch (what) {
        case "status":
          process.stdout.write(statusText(update.state()));
          break;
        case "run":
          if ((await update.prepare()) === "ready") {
            await update.switch();
          } else {
            process.stdout.write(statusText(update.state()));
          }
          break;
        case "prepare":
          if ((await update.prepare()) === "ready") {
            // ready: its switch is the operator's
          } else {
            process.stdout.write(statusText(update.state()));
          }
          break;
        case "bump":
          await update.bump();
          break;
        case "build":
          await update.build();
          break;
        case "switch":
          await update.switch();
          break;
        case "cancel":
          await update.cancel();
          break;
        case "rollback":
          await update.rollback();
          break;
        default:
          throw new Error(USAGE);
      }
    } catch (error) {
      if (error instanceof UpdateRefused) {
        throw error;
      } else if (!terminal && what === "switch") {
        // apart from a terminal nothing can answer a password
        throw new Error(`${error instanceof Error ? error.message : String(error)} (a switch that asks for a password needs a terminal: harness update switch)`);
      } else {
        throw error;
      }
    }
  }
}

/** The update as `harness update status` prints it: each phase, what runs, the versions. */
export function statusText(run: UpdateRun): string {
  if (run.outcome === "current") {
    return `harness ${run.to ?? "?"} is up to date\n`;
  } else {
    return phasesText(run);
  }
}

function phasesText(run: UpdateRun): string {
  const lines: string[] = [];
  if (run.from !== undefined || run.to !== undefined) {
    lines.push(`harness ${run.from ?? "?"} → ${run.to ?? "?"}`);
  } else {
    // not bumped yet
  }
  for (const phase of UPDATE_PHASES) {
    const state = run.phases[phase];
    if (state === undefined) {
      lines.push(`○ ${phase}`);
    } else {
      const glyph = state.state === "done" ? "✓" : state.state === "failed" ? "✗" : "◐";
      const progress = state.progress !== undefined ? ` ${state.progress.done}/${state.progress.total}` : "";
      lines.push(`${glyph} ${phase}${progress}${state.reason !== undefined ? `: ${state.reason}` : ""}`);
    }
  }
  if (run.running !== undefined) {
    lines.push(`running: ${run.running.what} (pid ${run.running.pid})`);
  } else {
    // nothing runs
  }
  if (run.rollbackTo !== undefined) {
    lines.push(`rollback: to ${run.rollbackTo}`);
  } else {
    // nothing to go back to
  }
  return `${lines.join("\n")}\n`;
}
