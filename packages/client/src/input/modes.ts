// Who owns the keyboard: exactly one mode at a time.
//   chat     a session is open: typing and editing in its field, its own keys (actions.ts CHAT_ACTIONS);
//            while its completion is open, the completion's keys are the field's (completing)
//   dialog   something asks in the editor's place (a question, a login, a choice, a list, the folder
//            of a new session), a picture is shown over the window, a command's output takes the
//            window (its keys scroll it, Esc goes back to the session), or the name of a lane's
//            separator is typed in its line (a click opened it): its keys are its own
//   panel    the panel
//   capture  the terminal, the prompt editor, an extension's component, the keys dialog (/cfg:keys:
//            a key pressed there is set, not done): every key is theirs but the one that leaves
//            (the terminal's own toggle; the others leave by themselves)
// Global actions act in every mode but capture.

export type Capture = "terminal" | "prompt" | "component" | "keys";

export type Mode = { kind: "chat"; completing: boolean } | { kind: "dialog" } | { kind: "panel" } | { kind: "capture"; owner: Capture };

/** What the UI knows of itself; `input` is the workbench's (Screen.input). */
export type ModeInputs = {
  input: "editor" | "dialog" | "picker" | "component" | "keys" | "search" | "task" | "subagent" | "newSession" | "image";
  panel: boolean;
  /** A separator's name is being typed in the lane (Screen.naming). */
  naming: boolean;
  terminal: boolean;
  prompt: boolean;
  /** The chat's field shows its completion. */
  completing: boolean;
};

export function modeOf(inputs: ModeInputs): Mode {
  if (inputs.terminal) {
    return { kind: "capture", owner: "terminal" };
  } else if (inputs.prompt) {
    return { kind: "capture", owner: "prompt" };
  } else if (inputs.input === "component") {
    return { kind: "capture", owner: "component" };
  } else if (inputs.input === "keys") {
    return { kind: "capture", owner: "keys" };
  } else if (inputs.panel) {
    return { kind: "panel" };
  } else if (inputs.naming) {
    return { kind: "dialog" };
  } else if (inputs.input === "dialog" || inputs.input === "picker" || inputs.input === "newSession" || inputs.input === "search" || inputs.input === "image" || inputs.input === "task") {
    return { kind: "dialog" };
  } else {
    return { kind: "chat", completing: inputs.completing };
  }
}
