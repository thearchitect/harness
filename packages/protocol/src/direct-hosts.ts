// What goes past the providers' proxy while it is on (docs/operations/proxy.md): the machine itself,
// private networks, and the operator's and the system's lists. One rule for the hub's gateway
// (hub/provider-proxy.ts) and for the agent's guard on its own connections
// (extension/core/provider-gate.ts).
//
// It decides by what the connection names, never by looking a name up: a look-up would tell the
// network's DNS which provider is reached. So a private machine reached by a name is named in the list.
//
// An entry: a name (`db.example.com`), a name's subdomains (`*.infra.example.com`, itself not among
// them), an address or a network (`203.0.113.7`, `203.0.113.0/24`, `fd12::/16`).

/**
 * Loopback, private, shared (RFC 6598: overlay networks) and link-local networks. 198.18.0.0/15 is
 * not among them: some VPN clients answer with its addresses in place of real ones.
 */
const PRIVATE = ["127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "169.254.0.0/16", "::1/128", "fc00::/7", "fe80::/10"];

/** Google Cloud's machines get their tokens from it: a name of the machine's own network. */
const PRIVATE_NAMES = new Set(["localhost", "metadata.google.internal"]);

const NAME = /^(?=.{1,253}$)[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*$/;

/** An address as a number of its family's length in bits. */
type Address = { value: bigint; length: 32 | 128 };
/** The first `bits` of an address. */
type Network = Address & { bits: number };

function ipv4(text: string): Address | undefined {
  const parts = text.split(".");
  const valid = parts.length === 4 && parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
  return valid ? { value: parts.reduce((value, part) => (value << 8n) | BigInt(part), 0n), length: 32 } : undefined;
}

function ipv6(text: string): Address | undefined {
  // its last 32 bits may be written as IPv4 does
  const dotted = /^(.*:)(\d+\.[\d.]+)$/.exec(text);
  const tail = dotted !== null ? ipv4(dotted[2] ?? "") : undefined;
  const whole = dotted === null ? text : tail !== undefined ? `${dotted[1]}${(tail.value >> 16n).toString(16)}:${(tail.value & 0xffffn).toString(16)}` : "";
  const halves = whole.split("::").map((half) => (half === "" ? [] : half.split(":")));
  const [head = [], rest = []] = halves;
  const missing = 8 - head.length - rest.length;
  const valid = whole.includes(":") && [...head, ...rest].every((group) => /^[0-9a-f]{1,4}$/.test(group)) && (halves.length === 1 ? missing === 0 : halves.length === 2 && missing > 0);
  if (valid) {
    const groups = [...head, ...Array<string>(missing).fill("0"), ...rest];
    return { value: groups.reduce((value, group) => (value << 16n) | BigInt(`0x${group}`), 0n), length: 128 };
  } else {
    return undefined;
  }
}

const addressOf = (text: string): Address | undefined => ipv4(text) ?? ipv6(text);

function plainHost(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, "$1")
    .replace(/%.*$/, "")
    .replace(/\.$/, "");
}

/** `address[/bits]` as a network; undefined: it is none. */
function networkOf(entry: string): Network | undefined {
  const [text = "", given, ...rest] = entry.split("/");
  const address = addressOf(text);
  if (address === undefined || rest.length > 0) {
    return undefined;
  } else {
    const bits = given === undefined ? address.length : /^\d{1,3}$/.test(given) ? Number(given) : Number.NaN;
    return bits >= 0 && bits <= address.length ? { ...address, bits } : undefined;
  }
}

/** An entry as it is kept; an entry that is none of the forms throws, saying which they are. */
export function directEntry(typed: string): string {
  const entry = plainHost(typed);
  const name = entry.replace(/^\*\./, "");
  // four numbers, or a slash, are an address meant: never taken for a name
  const meantAddress = /^[\d.]+$/.test(name) || /[:/]/.test(entry);
  if (networkOf(entry) !== undefined || (!meantAddress && NAME.test(name))) {
    return entry;
  } else {
    throw new Error(`"${typed.trim()}" is not a host: a name (db.example.com), its subdomains (*.example.com), an address or a network (203.0.113.0/24)`);
  }
}

const networksOf = (list: readonly string[]): Network[] => list.map(networkOf).filter((network) => network !== undefined);

const PRIVATE_NETWORKS = networksOf(PRIVATE);

/** Whether a host is an address of one of the networks; an IPv4 address written as IPv6 (`::ffff:10.0.0.1`) is the IPv4 one too. */
function within(networks: readonly Network[], host: string): boolean {
  const address = addressOf(host);
  if (address === undefined) {
    return false; // a name
  } else {
    const mapped: Address[] = address.length === 128 && address.value >> 32n === 0xffffn ? [{ value: address.value & 0xffffffffn, length: 32 }] : [];
    const inside = (each: Address, network: Network): boolean => {
      const rest = BigInt(network.length - network.bits);
      return each.length === network.length && each.value >> rest === network.value >> rest;
    };
    return [address, ...mapped].some((each) => networks.some((network) => inside(each, network)));
  }
}

/** Whether a connection to `host` goes past the providers' proxy. */
export function goesDirect(host: string, list: readonly string[]): boolean {
  const name = plainHost(host);
  if (PRIVATE_NAMES.has(name) || name.endsWith(".localhost") || within(PRIVATE_NETWORKS, name)) {
    return true;
  } else {
    return list.some((entry) => (entry.startsWith("*.") ? name.endsWith(entry.slice(1)) : entry === name)) || within(networksOf(list), name);
  }
}
