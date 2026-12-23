import { isIP } from "node:net";

/** The key under which a limiter counts a client address; never use it for records. */
export function clientAddressKey(address: string): string {
  if (isIP(address) !== 6) return address;
  const groups = ipv6Groups(address.split("%")[0]!);
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff)
    return groups
      .slice(6)
      .flatMap((group) => [group >> 8, group & 0xff])
      .join(".");
  // One connection usually owns a whole /64, so its addresses share one budget.
  const network = groups.slice(0, 4).map((group) => group.toString(16));
  return `${canonicalIpv6(`${network.join(":")}::`)}/64`;
}

// The URL parser writes every spelling, dotted tails included, in one hex form.
function canonicalIpv6(address: string): string {
  return new URL(`http://[${address}]`).hostname.slice(1, -1);
}

function ipv6Groups(address: string): number[] {
  const [head, tail] = canonicalIpv6(address)
    .split("::")
    .map((side) =>
      side ? side.split(":").map((group) => parseInt(group, 16)) : [],
    );
  if (!tail) return head!;
  const zeros = Array<number>(8 - head!.length - tail.length).fill(0);
  return [...head!, ...zeros, ...tail];
}
