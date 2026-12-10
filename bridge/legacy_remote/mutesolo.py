"""Every strip's Mute and Solo, for the "All" buttons above the master.

What's lit is read from the lights themselves: Logic uses them for the sends in its Sends view,
so following the changes from there would go wrong.
"""

STEADY = 1.2     # seconds lit without a break: while a track is soloed, Logic flashes the Mute
                 # light of the others, and those aren't muted


def lit(surfaces, name):
    """[(unit, strip)] with that light on."""
    return [(unit, ch) for unit, surface in enumerate(surfaces) for ch in range(8)
            if surface.leds.get("%s%d" % (name, ch))]


class MuteSolo(object):
    def __init__(self):
        self.soloed = []        # [(unit, strip)], in the last view where the lights are the tracks'
        self.last = []          # the solos to bring back
        self._since = {}        # (unit, strip) -> when its Mute was lit

    def update(self, surfaces, now):
        solos = lit(surfaces, "solo")
        if solos:
            self.last = solos
        self.soloed = solos
        mutes = lit(surfaces, "mute")
        self._since = dict((key, self._since.get(key, now)) for key in mutes)

    def muted(self, now):
        """The strips that are really muted."""
        return sorted(key for key, since in self._since.items() if not self.soloed or now - since >= STEADY)

    def unsure(self, now):
        """Some lights may be flashing, or only just lit: look again later."""
        return bool(self.soloed) and any(now - since < STEADY for since in self._since.values())
