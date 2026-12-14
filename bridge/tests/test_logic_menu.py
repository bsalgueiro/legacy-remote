import sys
import unittest

if sys.platform != "darwin":
    raise unittest.SkipTest("needs macOS")

from legacy_remote import logic_menu
from legacy_remote.errors import MultipleTempos


class Fake(object):
    """An Accessibility element: attributes, children, and what setting or pressing it does."""

    def __init__(self, children=(), on_set=None, on_press=None, **attributes):
        self.attributes = attributes
        self.kids = list(children)
        self.on_set, self.on_press = on_set, on_press

    def get(self, name):
        return self.attributes.get(name)

    def children(self):
        return self.kids

    def set_number(self, name, value):
        self.on_set(value)

    def perform(self, action):
        self.on_press()


class FakeLogic(object):
    """Logic's window, its tempo slider as Logic 13 moves it, and the alerts it opens."""

    def __init__(self, tempo=100.0, multiple=False, other_alert=False):
        self.pressed = []
        self.start = tempo
        self.slider = Fake(AXRole="AXSlider", AXDescription="Tempo", AXValue=tempo, on_set=self.write)
        self.slider.perform = lambda action: self.move(10 if action == "AXIncrement" else -10)
        bar = Fake([Fake([self.slider], AXRole="AXGroup")], AXDescription="Control Bar")
        self.main = Fake([bar], AXSubrole="AXStandardWindow")
        self.windows = [self.main]
        self.multiple = multiple
        if other_alert:
            self.windows.append(self.alert("Save changes?", "other"))
        self.app = Fake()
        self.app.get = lambda name: self.windows if name == "AXWindows" else None

    def write(self, bpm):
        value = self.slider.attributes["AXValue"]
        assert bpm != value, "writing the same value sends Logic to 5 BPM"
        self.move(1 if bpm > value else -1)

    def move(self, step):
        value = round(self.slider.attributes["AXValue"] + step, 4)
        self.slider.attributes["AXValue"] = max(5.0, min(990.0, value))
        if self.multiple:                             # shown even though Logic refuses it
            self.windows.append(self.alert("Multiple tempo events detected!\nUse the Tempo List "
                                           "editor for further tempo editing.", "tempo"))

    def alert(self, text, name):
        def press():
            self.pressed.append(name)
            self.slider.attributes["AXValue"] = self.start
            self.windows = [w for w in self.windows if w is not window]
        window = Fake([Fake(AXRole="AXStaticText", AXValue=text),
                       Fake(AXRole="AXButton", AXTitle="OK", on_press=press)], AXSubrole="AXDialog")
        return window


class SetTempoTest(unittest.TestCase):
    def menu(self, logic):
        real = logic_menu.allowed
        logic_menu.allowed = lambda: True
        self.addCleanup(setattr, logic_menu, "allowed", real)
        menu = logic_menu.LogicMenu()
        menu._logic = lambda: logic.app
        return menu

    def test_walks_to_the_tempo(self):
        for start, wanted in ((129.0, 130), (129.0, 128), (129.0, 176), (129.0, 60), (100.0, 105),
                              (5.0, 990), (990.0, 5), (120.0, 120),
                              (106.765, 107.765), (106.765, 105.765),      # + and - keep the decimals
                              (106.765, 120), (106.765, 107), (5.3, 6)):   # a typed tempo doesn't
            logic = FakeLogic(start, other_alert=True)
            self.assertEqual(self.menu(logic).set_tempo(wanted), wanted)
            self.assertEqual(logic.pressed, [])        # another alert is none of our business

    def test_gets_as_near_as_it_can(self):
        self.assertEqual(self.menu(FakeLogic(120.0)).set_tempo(98.4), 98.0)

    def test_several_tempos(self):
        logic = FakeLogic(multiple=True, other_alert=True)
        with self.assertRaises(MultipleTempos) as caught:
            self.menu(logic).set_tempo(128)
        self.assertEqual(caught.exception.tempo, 100.0)
        self.assertEqual(logic.pressed, ["tempo"])     # stopped after the first step



class WriteAlertTest(SetTempoTest):
    """Logic warns about Write mode in an alert, and doesn't answer the surface until its OK."""

    def test_presses_ok_in_the_write_alert_only(self):
        logic = FakeLogic(other_alert=True)
        logic.windows.append(logic.alert("\u201cWrite\u201d mode erases multiple parameters in one "
                                         "go without touching anything!", "write"))
        self.assertTrue(self.menu(logic).close_write_alert())
        self.assertEqual(logic.pressed, ["write"])        # never the other alert

    def test_without_the_alert(self):
        real = logic_menu.WRITE_ALERT_WAIT
        logic_menu.WRITE_ALERT_WAIT = 0.1
        self.addCleanup(setattr, logic_menu, "WRITE_ALERT_WAIT", real)
        logic = FakeLogic(other_alert=True)
        self.assertFalse(self.menu(logic).close_write_alert())
        self.assertEqual(logic.pressed, [])


class CreateMarkerTest(unittest.TestCase):
    def test_finds_create_marker_in_a_navigate_submenu(self):
        pressed = []
        item = Fake(AXRole="AXMenuItem", AXTitle="Create Marker",
                    on_press=lambda: pressed.append(1))
        other = Fake([Fake([Fake(AXRole="AXMenuItem", AXTitle="Create Marker Set")], AXRole="AXMenu")],
                     AXTitle="Edit")
        navigate = Fake([Fake([Fake([Fake([Fake(AXRole="AXMenuItem", AXTitle="Go to Marker"), item],
                                         AXRole="AXMenu")], AXRole="AXMenuItem", AXTitle="Other")],
                              AXRole="AXMenu")], AXTitle="Navigate")
        bar = Fake([other, navigate])
        app = Fake()
        app.get = lambda name: bar if name == "AXMenuBar" else None
        real = logic_menu.allowed
        logic_menu.allowed = lambda: True
        self.addCleanup(setattr, logic_menu, "allowed", real)
        menu = logic_menu.LogicMenu()
        menu._logic = lambda: app
        self.assertTrue(menu.create_marker())
        self.assertTrue(menu.create_marker())          # found again from what it remembers
        self.assertEqual(pressed, [1, 1])

    def test_without_create_marker(self):
        app = Fake()
        app.get = lambda name: Fake([Fake(AXTitle="Navigate")]) if name == "AXMenuBar" else None
        real = logic_menu.allowed
        logic_menu.allowed = lambda: True
        self.addCleanup(setattr, logic_menu, "allowed", real)
        menu = logic_menu.LogicMenu()
        menu._logic = lambda: app
        self.assertFalse(menu.create_marker())


if __name__ == "__main__":
    unittest.main()
