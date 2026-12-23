import { describe, expect, it } from "vitest";
import { clientAddressKey } from "./clientAddressKey";

describe("clientAddressKey", () => {
  it.each([
    ["192.0.2.7", "192.0.2.7"],
    ["::ffff:192.0.2.7", "192.0.2.7"],
    ["::FFFF:c000:0207", "192.0.2.7"],
    ["0:0:0:0:0:ffff:c000:207", "192.0.2.7"],
    ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"],
    ["2001:0DB8:0001:0002::1", "2001:db8:1:2::/64"],
    ["2001:db8::1", "2001:db8::/64"],
    ["fe80::1%eth0", "fe80::/64"],
    ["::1", "::/64"],
    ["direct", "direct"],
    ["not an address", "not an address"],
  ])("counts %s as %s", (address, key) => {
    expect(clientAddressKey(address)).toBe(key);
  });
});
