import unittest

from legacy_remote.__main__ import _interface_addresses

LOOPBACK = """lo0: flags=8049<UP,LOOPBACK,RUNNING,MULTICAST> mtu 16384
\tinet 127.0.0.1 netmask 0xff000000
"""
WIFI = """en0: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500
\tinet6 fe80::1%en0 prefixlen 64 secured scopeid 0xe
\tinet 192.168.1.20 netmask 0xffffff00 broadcast 192.168.1.255
"""
VPN = """utun4: flags=8051<UP,POINTOPOINT,RUNNING,MULTICAST> mtu 1420
\tinet 10.8.0.2 --> 10.8.0.1 netmask 0xffffffff
"""
VM = """bridge100: flags=8a63<UP,BROADCAST,SMART,RUNNING,ALLMULTI,SIMPLEX,MULTICAST> mtu 1500
\tinet 192.168.64.1 netmask 0xffffff00 broadcast 192.168.64.255
"""
PUBLIC = """en5: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500
\tinet 203.0.113.7 netmask 0xffffff00 broadcast 203.0.113.255
"""
SELF_ASSIGNED = """en6: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500
\tinet 169.254.10.20 netmask 0xffff0000 broadcast 169.254.255.255
"""


class InterfaceAddressesTest(unittest.TestCase):
    def test_wifi_only(self):
        self.assertEqual(_interface_addresses(LOOPBACK + WIFI), ["192.168.1.20"])

    def test_vpn_and_public_addresses_are_left_out(self):
        self.assertEqual(_interface_addresses(LOOPBACK + VPN + PUBLIC + WIFI), ["192.168.1.20"])
        self.assertEqual(_interface_addresses(LOOPBACK + VPN + PUBLIC), [])

    def test_wifi_wins_over_virtual_and_self_assigned(self):
        self.assertEqual(_interface_addresses(VM + SELF_ASSIGNED + WIFI), ["192.168.1.20"])
        self.assertEqual(_interface_addresses(SELF_ASSIGNED + VM), ["192.168.64.1"])
        self.assertEqual(_interface_addresses(SELF_ASSIGNED), ["169.254.10.20"])

    def test_nothing_connected(self):
        self.assertEqual(_interface_addresses(LOOPBACK), [])
        self.assertEqual(_interface_addresses(""), [])


if __name__ == "__main__":
    unittest.main()
