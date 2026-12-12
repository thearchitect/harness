// The process of the shell's completions (app-root.ts `complete`): `<entry> <shell> <index> <words…>`.

import { completeCommand } from "./complete.ts";

completeCommand(process.argv.slice(2)).then(
  () => process.exit(0),
  // a Tab prints only candidates: a failure gives none
  () => {
    process.stdout.write(":none\n");
    process.exit(0);
  },
);
