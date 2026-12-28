// Scenarios: a stand, its clients and named steps. The same definition runs under hub's test
// runner (`runScenario`, one test per step) and under the stand host of `harness-test up`, which
// stops between steps for an operator or an agent to look and act. A step boundary is where
// captures and reports are taken; a failure writes the report (report.ts) before it fails.

import { after, before, describe, test } from "node:test";
import { HubConnection } from "#client/connection.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import { TuiDriver } from "../drivers/tui.ts";
import { RawDriver } from "../drivers/raw.ts";
import { WebDriver } from "../drivers/web.ts";
import { createStand, type Stand, type StandOptions } from "../stand/stand.ts";
import { Holds } from "../stand/holds.ts";
import { Report } from "../report/report.ts";
import { agentKey } from "#client/model/client-model.ts";
import { readLogs } from "#hub/log-files.ts";
import { until } from "../wait.ts";
import { watched } from "../watchdog.ts";

export type ClientKind = "tui" | "raw" | "web";

/** `graphics`: the TUI's terminal shows images by the kitty graphics protocol (as kitty and Ghostty do). */
export type ClientSpec = { kind: ClientKind; columns?: number; rows?: number; graphics?: "kitty" };

export type Driver = TuiDriver | RawDriver | WebDriver;

export type Clients = Record<string, Driver>;

export type ScenarioContext<C extends Record<string, ClientSpec>> = {
  stand: Stand;
  clients: { [K in keyof C]: C[K]["kind"] extends "tui" ? TuiDriver : C[K]["kind"] extends "web" ? WebDriver : RawDriver };
  /** The step's scratch space for values later steps need. */
  memo: Record<string, unknown>;
  /** Requests of a client held on their way to the hub until the step lets them go (holds.ts). */
  holds: Holds;
};

export type Step<C extends Record<string, ClientSpec>> = {
  name: string;
  run(context: ScenarioContext<C>): Promise<void>;
  /**
   * Errors the step provokes on purpose (a missing file, a refused code): `error` records of the
   * log matching one of these (`<source> <event> <the record as JSON>`) do not fail it.
   */
  errors?: RegExp[];
};

export type Scenario<C extends Record<string, ClientSpec> = Record<string, ClientSpec>> = {
  name: string;
  stand?: StandOptions;
  clients: C;
  steps: Step<C>[];
};

export function defineScenario<C extends Record<string, ClientSpec>>(scenario: Scenario<C>): Scenario<C> {
  return scenario;
}

/** A scenario brought up: its stand and clients, run step by step. */
export class ScenarioRun<C extends Record<string, ClientSpec> = Record<string, ClientSpec>> {
  readonly scenario: Scenario<C>;
  readonly context: ScenarioContext<C>;
  readonly report: Report;
  next = 0;

  private constructor(scenario: Scenario<C>, context: ScenarioContext<C>, report: Report) {
    this.scenario = scenario;
    this.context = context;
    this.report = report;
  }

  static async up<C extends Record<string, ClientSpec>>(scenario: Scenario<C>): Promise<ScenarioRun<C>> {
    const stand = await createStand(scenario.stand);
    const report = new Report(scenario.name, stand);
    const holds = new Holds();
    const clients: Clients = {};
    try {
      for (const [name, spec] of Object.entries(scenario.clients)) {
        const open = (): Promise<HubConnection> => HubConnection.open(holds.wrap(name, report.record(name, inProcessTransport(stand.hub))), { client: name, ...(spec.kind === "tui" ? { capabilities: ["component-bridge" as const] } : {}) });
        switch (spec.kind) {
          case "tui":
            clients[name] = await TuiDriver.start(open, { cwd: stand.project, columns: spec.columns, rows: spec.rows, ...(spec.graphics !== undefined ? { graphics: spec.graphics } : {}) });
            break;
          case "raw":
            clients[name] = await RawDriver.open(open);
            break;
          case "web":
            // the page's connections go through the web app's relay, recorded like the others
            clients[name] = await WebDriver.start(async () => holds.wrap(name, report.record(name, inProcessTransport(stand.hub))), { width: spec.columns, height: spec.rows });
            break;
          default:
            throw new Error(`unknown client kind: ${String(spec.kind satisfies never)}`);
        }
      }
    } catch (error) {
      // a client that did not start: what did start goes down, or it keeps the test process alive
      for (const client of Object.values(clients) as Driver[]) {
        client.stop();
      }
      await stand.down();
      throw new Error(`${scenario.name}: its clients did not start: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    report.clients = clients;
    return new ScenarioRun(scenario, { stand, clients: clients as ScenarioContext<C>["clients"], memo: {}, holds }, report);
  }

  get done(): boolean {
    return this.next >= this.scenario.steps.length;
  }

  /** Runs the next step; on failure writes the report and rethrows. */
  async step(): Promise<Step<C>> {
    const step = this.scenario.steps[this.next];
    if (step === undefined) {
      throw new Error(`${this.scenario.name}: no steps left`);
    } else {
      try {
        // a hang fails the step's wait (the watchdog, with its report): the step's report is written here
        await step.run(this.context);
        await this.healthy(step);
        this.next += 1;
        await this.report.passed(step.name);
        return step;
      } catch (error) {
        await this.report.failed(step.name, error);
        throw error;
      }
    }
  }

  /** Where the log was read up to: each step answers for the errors after it. */
  private loggedSince = new Date().toISOString();

  /**
   * After every step, what no scenario may leave behind: a window whose active session (its editor
   * shown) has no live agent — the session no agent serves of af6df52 — and errors in the log the
   * step did not provoke on purpose.
   */
  private async healthy(step: Step<C>): Promise<void> {
    const problems: string[] = [];
    for (const [name, client] of Object.entries(this.context.clients) as [string, Driver][]) {
      if (client instanceof TuiDriver) {
        const live = (): boolean => {
          const tab = client.workbench.activeTab();
          return client.screen().input !== "editor" || tab === undefined || tab.unavailable !== undefined || (tab.agent !== undefined && client.client.full.has(agentKey(tab.hub, tab.agent.id)));
        };
        // its agent coming up (a tab opened by the step): waited for; one that never comes is a hang, the watchdog's to tell
        const tab = client.workbench.activeTab();
        await until(live, `${name}: the active session ${tab?.sessionId ?? "?"} shows its editor: its agent live (agent ${tab?.agent?.id ?? "none"})`);
      } else {
        // the web's and a raw client's state is checked by their own steps
      }
    }
    const since = this.loggedSince;
    this.loggedSince = new Date().toISOString();
    const errors = readLogs(this.context.stand.layout.log, { since: Date.parse(since) })
      .filter((record) => record.level === "error")
      .map((record) => `${record.source} ${record.event} ${JSON.stringify(record)}`)
      .filter((line) => !(step.errors ?? []).some((allowed) => allowed.test(line)));
    problems.push(...errors.map((line) => `the log: ${line.slice(0, 400)}`));
    if (problems.length > 0) {
      throw new Error(`step "${step.name}" left the product unhealthy:\n${problems.join("\n")}`);
    } else {
      // healthy
    }
  }

  async until(name: string | undefined): Promise<void> {
    while (!this.done && this.scenario.steps[this.next]?.name !== name) {
      await this.step();
    }
  }

  async down(): Promise<void> {
    for (const client of Object.values(this.context.clients) as Driver[]) {
      client.stop();
    }
    // a teardown that never ends is a hang too: the watchdog names it
    await watched(this.context.stand.down(), `${this.scenario.name}: the stand's teardown`);
  }
}

/** The scenario under hub's test runner: a suite with one test per step. */
export function runScenario<C extends Record<string, ClientSpec>>(scenario: Scenario<C>): void {
  if (process.env.HARNESS_TEST_HOST === "1") {
    return; // loaded by the stand host of `harness-test up`, which runs the steps itself
  } else {
    // under the test runner
  }
  describe(scenario.name, () => {
    let run: ScenarioRun<C>;
    before(async () => {
      run = await ScenarioRun.up(scenario);
    });
    after(async () => {
      await run?.down();
    });
    for (const step of scenario.steps) {
      // no timeout: a step waits for events, never for time; a hang is the watchdog's (wait.ts)
      test(step.name, async () => {
        if (run.scenario.steps[run.next] !== step) {
          throw new Error(`skipped: an earlier step failed (${run.scenario.steps[run.next]?.name ?? "?"})`);
        } else {
          await run.step();
        }
      });
    }
  });
}
