"""The little of macOS's Accessibility API the bridge needs, through ctypes (no extra installs).

It reads and changes controls of another app directly. macOS allows it only if the app running
the bridge (Legacy Remote.app, or Terminal) is on in System Settings → Privacy & Security →
Accessibility.
"""

import ctypes
import ctypes.util

from .errors import NoPermission

_cf = ctypes.cdll.LoadLibrary(ctypes.util.find_library("CoreFoundation"))
_ax = ctypes.cdll.LoadLibrary(ctypes.util.find_library("ApplicationServices"))

_void = ctypes.c_void_p
_UTF8 = 0x08000100
_DOUBLE = 13                       # kCFNumberDoubleType


def _declare(function, result, *arguments):
    function.restype = result
    function.argtypes = list(arguments)


_declare(_cf.CFRetain, _void, _void)
_declare(_cf.CFRelease, None, _void)
_declare(_cf.CFGetTypeID, ctypes.c_ulong, _void)
for _name in ("CFStringGetTypeID", "CFNumberGetTypeID", "CFBooleanGetTypeID", "CFArrayGetTypeID"):
    _declare(getattr(_cf, _name), ctypes.c_ulong)
_declare(_cf.CFStringCreateWithCString, _void, _void, ctypes.c_char_p, ctypes.c_uint32)
_declare(_cf.CFStringGetLength, ctypes.c_long, _void)
_declare(_cf.CFStringGetCString, ctypes.c_bool, _void, ctypes.c_char_p, ctypes.c_long, ctypes.c_uint32)
_declare(_cf.CFNumberCreate, _void, _void, ctypes.c_long, _void)
_declare(_cf.CFNumberGetValue, ctypes.c_bool, _void, ctypes.c_long, _void)
_declare(_cf.CFBooleanGetValue, ctypes.c_bool, _void)
_declare(_cf.CFArrayGetCount, ctypes.c_long, _void)
_declare(_cf.CFArrayGetValueAtIndex, _void, _void, ctypes.c_long)

_declare(_ax.AXIsProcessTrusted, ctypes.c_bool)
_declare(_ax.AXUIElementCreateApplication, _void, ctypes.c_int32)
_declare(_ax.AXUIElementCreateSystemWide, _void)
_declare(_ax.AXUIElementSetMessagingTimeout, ctypes.c_int32, _void, ctypes.c_float)
_declare(_ax.AXUIElementCopyAttributeValue, ctypes.c_int32, _void, _void, ctypes.POINTER(_void))
_declare(_ax.AXUIElementSetAttributeValue, ctypes.c_int32, _void, _void, _void)
_declare(_ax.AXUIElementPerformAction, ctypes.c_int32, _void, _void)

_declare(_cf.CFDictionaryGetValue, _void, _void, _void)
_declare(_ax.CGMainDisplayID, ctypes.c_uint32)
_declare(_ax.CGDisplayIsAsleep, ctypes.c_uint32, ctypes.c_uint32)
_declare(_ax.CGSessionCopyCurrentDictionary, _void)

CANNOT_COMPLETE = -25204           # no answer in time: the app is busy
_NOTHING_THERE = (-25212, -25205)  # no value; attribute not supported
_API_DISABLED = -25211


class AccessibilityError(Exception):
    def __init__(self, code):
        Exception.__init__(self, "Accessibility error %d" % code)
        self.code = code


class _Ref(object):
    """Owns a Core Foundation object and releases it when no longer used."""

    def __init__(self, pointer):
        self.pointer = pointer

    def __del__(self):
        if self.pointer and _cf:
            _cf.CFRelease(self.pointer)


def _string(text):
    return _Ref(_cf.CFStringCreateWithCString(None, text.encode("utf-8"), _UTF8))


def _number(value):
    return _Ref(_cf.CFNumberCreate(None, _DOUBLE, ctypes.byref(ctypes.c_double(value))))


def _to_python(pointer):
    """A str, float, bool, list or Element. Doesn't take over the caller's reference."""
    kind = _cf.CFGetTypeID(pointer)
    if kind == _cf.CFStringGetTypeID():
        size = _cf.CFStringGetLength(pointer) * 4 + 1
        text = ctypes.create_string_buffer(size)
        return text.value.decode("utf-8") if _cf.CFStringGetCString(pointer, text, size, _UTF8) else ""
    if kind == _cf.CFNumberGetTypeID():
        value = ctypes.c_double()
        _cf.CFNumberGetValue(pointer, _DOUBLE, ctypes.byref(value))
        return value.value
    if kind == _cf.CFBooleanGetTypeID():
        return bool(_cf.CFBooleanGetValue(pointer))
    if kind == _cf.CFArrayGetTypeID():
        return [_to_python(_cf.CFArrayGetValueAtIndex(pointer, i))
                for i in range(_cf.CFArrayGetCount(pointer))]
    return Element(_cf.CFRetain(pointer))


def _check(code):
    if code == _API_DISABLED:
        raise NoPermission("not allowed in Accessibility")
    if code:
        raise AccessibilityError(code)


class Element(_Ref):
    """A control, window or menu of another app."""

    def get(self, attribute):
        """The attribute's value, or None if it has none."""
        name, value = _string(attribute), _void()
        code = _ax.AXUIElementCopyAttributeValue(self.pointer, name.pointer, ctypes.byref(value))
        if code in _NOTHING_THERE:
            return None
        _check(code)
        if not value.value:
            return None
        owner = _Ref(value.value)        # released when this returns, after the conversion
        return _to_python(owner.pointer)

    def children(self):
        return self.get("AXChildren") or []

    def set_number(self, attribute, value):
        name, number = _string(attribute), _number(value)
        _check(_ax.AXUIElementSetAttributeValue(self.pointer, name.pointer, number.pointer))

    def perform(self, action):
        name = _string(action)
        _check(_ax.AXUIElementPerformAction(self.pointer, name.pointer))


def allowed():
    return bool(_ax.AXIsProcessTrusted())


def screen_off():
    """The Mac's screen is off or locked: macOS may then hide the apps' windows from us."""
    if _ax.CGDisplayIsAsleep(_ax.CGMainDisplayID()):
        return True
    session = _Ref(_ax.CGSessionCopyCurrentDictionary())
    if not session.pointer:
        return True                      # nobody is logged in at the screen
    key = _string("CGSSessionScreenIsLocked")
    locked = _cf.CFDictionaryGetValue(session.pointer, key.pointer)
    return bool(locked and _to_python(locked))


def set_timeout(seconds):
    """How long to wait for any app's answers."""
    everything = _Ref(_ax.AXUIElementCreateSystemWide())
    _ax.AXUIElementSetMessagingTimeout(everything.pointer, seconds)


def application(pid):
    return Element(_ax.AXUIElementCreateApplication(pid))
