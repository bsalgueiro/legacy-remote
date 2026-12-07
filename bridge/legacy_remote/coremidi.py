"""Virtual MIDI ports through macOS CoreMIDI, using only ctypes (no extra installs).

A VirtualPort creates a source (Legacy Remote -> Logic) and a destination
(Logic -> Legacy Remote) with the same name, which Logic lists as one device.
"""

import ctypes
import ctypes.util
import platform
import threading
import zlib

from .midiparse import MidiStreamParser

_cf = ctypes.cdll.LoadLibrary(ctypes.util.find_library("CoreFoundation"))
_cm = ctypes.cdll.LoadLibrary(ctypes.util.find_library("CoreMIDI"))

_kCFStringEncodingUTF8 = 0x08000100

_cf.CFStringCreateWithCString.restype = ctypes.c_void_p
_cf.CFStringCreateWithCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_uint32]
_cf.CFRelease.argtypes = [ctypes.c_void_p]

MIDIObjectRef = ctypes.c_uint32
OSStatus = ctypes.c_int32

# void (*MIDIReadProc)(const MIDIPacketList *, void *readProcRefCon, void *srcConnRefCon)
MIDIReadProc = ctypes.CFUNCTYPE(None, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p)

_cm.MIDIClientCreate.restype = OSStatus
_cm.MIDIClientCreate.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p,
                                 ctypes.POINTER(MIDIObjectRef)]
_cm.MIDIClientDispose.argtypes = [MIDIObjectRef]
_cm.MIDISourceCreate.restype = OSStatus
_cm.MIDISourceCreate.argtypes = [MIDIObjectRef, ctypes.c_void_p, ctypes.POINTER(MIDIObjectRef)]
_cm.MIDIDestinationCreate.restype = OSStatus
_cm.MIDIDestinationCreate.argtypes = [MIDIObjectRef, ctypes.c_void_p, MIDIReadProc,
                                      ctypes.c_void_p, ctypes.POINTER(MIDIObjectRef)]
_cm.MIDIEndpointDispose.argtypes = [MIDIObjectRef]
_cm.MIDIReceived.restype = OSStatus
_cm.MIDIReceived.argtypes = [MIDIObjectRef, ctypes.c_void_p]
_cm.MIDIPacketListInit.restype = ctypes.c_void_p
_cm.MIDIPacketListInit.argtypes = [ctypes.c_void_p]
_cm.MIDIPacketListAdd.restype = ctypes.c_void_p
_cm.MIDIPacketListAdd.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p,
                                  ctypes.c_uint64, ctypes.c_size_t, ctypes.c_void_p]
_cm.MIDIObjectSetIntegerProperty.restype = OSStatus
_cm.MIDIObjectSetIntegerProperty.argtypes = [MIDIObjectRef, ctypes.c_void_p, ctypes.c_int32]
_cm.MIDIObjectSetStringProperty.restype = OSStatus
_cm.MIDIObjectSetStringProperty.argtypes = [MIDIObjectRef, ctypes.c_void_p, ctypes.c_void_p]



def _property_key(symbol):
    # CoreMIDI's property-name constants are only set once a client exists.
    return ctypes.c_void_p.in_dll(_cm, symbol).value

# On Apple Silicon, packets in a MIDIPacketList are 4-byte aligned.
_ALIGN_PACKETS = platform.machine().startswith("arm")

_PACKET_HEADER = 4          # UInt32 numPackets
_PACKET_DATA_OFFSET = 10    # UInt64 timeStamp + UInt16 length (pack 4)


class CoreMIDIError(RuntimeError):
    pass


def _check(status, what):
    if status != 0:
        raise CoreMIDIError("%s failed (OSStatus %d)" % (what, status))


def _cfstr(text):
    return _cf.CFStringCreateWithCString(None, text.encode("utf-8"), _kCFStringEncodingUTF8)


def _stable_id(name, suffix):
    """A fixed unique ID per port name, so Logic remembers the control surface between launches."""
    value = zlib.crc32((name + suffix).encode("utf-8")) & 0x7FFFFFFF
    return ctypes.c_int32(value).value


def iter_packets(pktlist_ptr):
    """Yield the bytes of each packet in a MIDIPacketList."""
    count = ctypes.c_uint32.from_address(pktlist_ptr).value
    addr = pktlist_ptr + _PACKET_HEADER
    for _ in range(count):
        length = ctypes.c_uint16.from_address(addr + 8).value
        yield ctypes.string_at(addr + _PACKET_DATA_OFFSET, length)
        addr += _PACKET_DATA_OFFSET + length
        if _ALIGN_PACKETS:
            addr = (addr + 3) & ~3


class VirtualPort(object):
    """A pair of virtual MIDI endpoints visible to Logic and other apps.

    on_message is called (from a CoreMIDI thread) with each complete MIDI message
    as a list of ints.
    """

    def __init__(self, name, on_message):
        self.name = name
        self._on_message = on_message
        self._parser = MidiStreamParser()
        self._send_lock = threading.Lock()
        self._client = MIDIObjectRef()
        self._source = MIDIObjectRef()
        self._dest = MIDIObjectRef()
        self._read_proc = MIDIReadProc(self._read)  # keep a reference: CoreMIDI calls it

        cf_name = _cfstr(name)
        cf_maker = _cfstr("Legacy Remote")
        try:
            _check(_cm.MIDIClientCreate(cf_name, None, None, ctypes.byref(self._client)),
                   "MIDIClientCreate")
            _check(_cm.MIDISourceCreate(self._client, cf_name, ctypes.byref(self._source)),
                   "MIDISourceCreate")
            _check(_cm.MIDIDestinationCreate(self._client, cf_name, self._read_proc, None,
                                             ctypes.byref(self._dest)),
                   "MIDIDestinationCreate")
            unique_id = _property_key("kMIDIPropertyUniqueID")
            manufacturer = _property_key("kMIDIPropertyManufacturer")
            for endpoint, suffix in ((self._source, "/out"), (self._dest, "/in")):
                # Ignore failures: if the ID is taken, CoreMIDI keeps its random one.
                if unique_id:
                    _cm.MIDIObjectSetIntegerProperty(endpoint, unique_id, _stable_id(name, suffix))
                if manufacturer:
                    _cm.MIDIObjectSetStringProperty(endpoint, manufacturer, cf_maker)
        finally:
            _cf.CFRelease(cf_name)
            _cf.CFRelease(cf_maker)

    @property
    def source_ref(self):
        return self._source.value

    @property
    def destination_ref(self):
        return self._dest.value

    def _read(self, pktlist, _ref, _src):
        try:
            for data in iter_packets(pktlist):
                for msg in self._parser.feed(bytearray(data)):
                    self._on_message(msg)
        except Exception as exc:  # never let an exception escape into CoreMIDI
            print("MIDI input error: %r" % (exc,))

    def send(self, messages):
        """Send one or more MIDI messages (each a list of ints) to Logic."""
        if not messages:
            return
        total = sum(len(m) for m in messages)
        size = 64 + total + 16 * len(messages)
        with self._send_lock:
            buf = ctypes.create_string_buffer(size)
            packet = _cm.MIDIPacketListInit(buf)
            for msg in messages:
                data = (ctypes.c_ubyte * len(msg))(*msg)
                packet = _cm.MIDIPacketListAdd(buf, size, packet, 0, len(msg), data)
                if not packet:
                    raise CoreMIDIError("MIDI packet list overflow")
            _check(_cm.MIDIReceived(self._source, buf), "MIDIReceived")

    def close(self):
        if self._client.value:
            _cm.MIDIEndpointDispose(self._source)
            _cm.MIDIEndpointDispose(self._dest)
            _cm.MIDIClientDispose(self._client)
            self._client = MIDIObjectRef()
