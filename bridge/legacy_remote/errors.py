"""On its own so that the server also runs where macOS's frameworks don't exist (the demo)."""


class NoPermission(Exception):
    """macOS doesn't allow the bridge to use Logic's controls (Accessibility)."""


class MultipleTempos(Exception):
    """The project has tempo changes, so Logic only lets its tempo be edited in the Tempo List."""

    def __init__(self, tempo):
        Exception.__init__(self, "multiple tempo events")
        self.tempo = tempo           # the one Logic shows
