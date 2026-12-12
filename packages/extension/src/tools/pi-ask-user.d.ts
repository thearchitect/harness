// pi-ask-user compiled for harness (nix/package.nix): its extension's factory, as harness uses it.
// Its own TypeScript is not type-checked as part of harness.
declare module "pi-ask-user/harness.js" {
  import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
  const askUserExtension: (pi: ExtensionAPI) => void;
  export default askUserExtension;
}
