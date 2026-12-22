// The harness panel's size, the same in every client, in columns of its font: never narrower than
// PANEL_MIN_COLUMNS; a row's content (label, a space, hint) never wider than PANEL_ROW_COLUMNS
// (the border and the selection marker take the rest). Workbench's rows are made to fit it
// (workbench.test.ts checks every one).

export const PANEL_MIN_COLUMNS = 32;
export const PANEL_ROW_COLUMNS = 28;
