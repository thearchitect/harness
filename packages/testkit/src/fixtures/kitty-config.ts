// kitty's own reading of the Harness app's configuration (`kitty +runpy`, the configuration's path
// its last argument): the values the smoke tests check, and the variables it removes from its
// windows' programs (an `env NAME` line).

export const READ_KITTY_CONFIG = [
  "import json, sys",
  "from kitty.config import load_config",
  "o = load_config(sys.argv[-1])",
  "print(json.dumps({'font_size': o.font_size, 'tab_bar_min_tabs': o.tab_bar_min_tabs, 'enable_audio_bell': o.enable_audio_bell, 'shell': o.shell, 'deleted': sorted(k for k, v in o.env.items() if v == '_delete_this_env_var_')}))",
].join("\n");

export type KittyConfigRead = { font_size: number; tab_bar_min_tabs: number; enable_audio_bell: boolean; shell: string; deleted: string[] };
