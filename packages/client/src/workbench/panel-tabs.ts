// The panel's tabs as a grid of cells one character high, the same in every client (each gives the
// width in its font's characters): cells of one width fill the whole of it, a character between
// them; as many columns as the longest label lets, the rest on the next rows; a last row that is not
// full is stretched. A row's remainder goes to its first cells, a character each.

/** A cell: the tab it is (its index), its text, padded to the cell's width. */
export type TabCell = { index: number; text: string };

export type TabLabel = {
  text: string;
  /** Something of the tab asks for the operator: `●` at the cell's end, in its padding. */
  mark?: boolean;
};

const MARK = "●";

export function tabGrid(labels: readonly TabLabel[], width: number): TabCell[][] {
  const narrowest = Math.max(0, ...labels.map((label) => label.text.length)) + 2;
  const columns = Math.max(1, Math.min(labels.length, Math.floor((width + 1) / (narrowest + 1))));
  const rows: TabCell[][] = [];
  for (let start = 0; start < labels.length; start += columns) {
    const row = labels.slice(start, start + columns);
    const room = Math.max(row.length, width - (row.length - 1));
    const share = Math.floor(room / row.length);
    const rest = room % row.length;
    rows.push(row.map((label, at) => ({ index: start + at, text: cellText(label, share + (at < rest ? 1 : 0)) })));
  }
  return rows;
}

function cellText(label: TabLabel, width: number): string {
  const text = label.text.length <= width ? label.text : `${label.text.slice(0, Math.max(0, width - 1))}…`;
  const left = Math.floor((width - text.length) / 2);
  const right = width - text.length - left;
  return `${" ".repeat(left)}${text}${label.mark === true && right > 0 ? `${" ".repeat(right - 1)}${MARK}` : " ".repeat(right)}`;
}
