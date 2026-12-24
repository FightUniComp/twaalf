#!/usr/bin/env python3
"""Plays the Spotify app of this laptop on a Sonos speaker, over wifi.

    python3 sonos.py                 find the speaker and start
    python3 sonos.py "Living Room"   choose a room
    python3 sonos.py 192.168.1.20    give the address, for when the speaker isn't found
    python3 sonos.py --ahead 1.5     keep 1.5 seconds of sound ready in the speaker, for when the music stutters
    python3 sonos.py --port 12013    let the speaker in at another port, for when 12012 is taken

A Sonos only takes orders from Spotify's own app, so Twaalf can't control it. This is the way around: Spotify plays on
the laptop as usual, and this program passes the sound on, uncompressed. Stop it with Ctrl+C or close its window, and
everything is put back as it was.

It needs Linux and the package pulseaudio-utils. Only the speaker you choose, and the one that leads its group, can fetch
the sound from this laptop. That is checked by their address alone, and the sound travels unencrypted, so use this on wifi
that you trust.
"""
import argparse
import array
import collections
import contextlib
import html
import http.client
import http.server
import os
import re
import select
import shutil
import signal
import socket
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit
from xml.etree import ElementTree

BLOCK = 4096  # sound travels in pieces of 1024 samples: 16 bits, left and right
LATE = 3  # seconds of sound to hold on to when the wifi can't keep up; beyond that the oldest is dropped
REST = 600  # seconds of quiet after which the speaker is let go, and the laptop may fall asleep again
LOOK = 5  # seconds between two looks at what the speaker does
MEASURE = 60  # seconds between two measurements of how far it is behind
PATIENCE = 10  # seconds the wifi may be gone before the sound starts afresh
PORT = 12012  # where the speaker comes to fetch the sound: always the same, so that a firewall can let it in there and nowhere else
ENDINGS = signal.SIGINT, signal.SIGTERM, signal.SIGHUP  # Ctrl+C, an order to stop, and a window that is closed
LOCK = f'\0twaalf_sonos_{os.getuid()}'  # a name that only one program can hold, and that is free again as soon as it ends


class Trouble(Exception):
    """Something the listener has to know. The text says what to do about it."""


def say(text):
    print(f'{time.strftime("%H:%M")}  {text}')


# The sound of the laptop

def pactl(*words):
    done = subprocess.run(['pactl', *words], capture_output=True, text=True, env={**os.environ, 'LC_ALL': 'C'})
    if done.returncode:
        raise Trouble(f'The sound system refused "pactl {" ".join(words)}": {done.stderr.strip()}')
    return done.stdout


class Output:
    """An extra output on the laptop, next to its own speakers. What plays there goes to the Sonos."""
    NAME = 'twaalf_sonos'

    def __init__(self, room):
        self.clear()  # one may be left from a run that was cut short
        # The rate the sound system works at itself, so that the sound isn't converted once more on the way.
        self.rate = 44100 if '44100Hz' in pactl('info') else 48000
        title = re.sub(r'[^\w ()-]', '', f'Sonos {room}')
        number = pactl('load-module', 'module-null-sink', f'sink_name={self.NAME}', f'rate={self.rate}',
                       f"sink_properties='device.description=\"{title}\"'").strip()
        # Takes this output away as soon as the pipe closes, so also when the program is killed. Left behind, it would
        # hold on to Spotify, which then stays silent on the laptop.
        self.guard = subprocess.Popen(['sh', '-c', 'cat; pactl unload-module "$0"', number], stdin=subprocess.PIPE,
                                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        self.children = []

    def clear(self):
        for line in pactl('list', 'short', 'modules').splitlines():
            if f'sink_name={self.NAME} ' in line + ' ':
                pactl('unload-module', line.split('\t')[0])

    def child(self, *words):
        # In a session of its own, so that Ctrl+C reaches only this program, which then stops them in order.
        child = subprocess.Popen(words, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True, env={**os.environ, 'LC_ALL': 'C'})
        self.children.append(child)
        return child.stdout

    def take_spotify(self):
        """Puts the Spotify app on this output. Everything else keeps playing on the laptop."""
        here = next((line.split('\t')[0] for line in pactl('list', 'short', 'sinks').splitlines() if f'\t{self.NAME}\t' in line), None)
        for stream in pactl('list', 'sink-inputs').split('Sink Input #')[1:]:
            names = re.findall(r'(?:application\.name|application\.process\.binary|node\.name) = "(.*)"', stream)
            if any('spotify' in name.lower() for name in names) and f'\tSink: {here}\n' not in stream:
                pactl('move-sink-input', stream.split('\n')[0], self.NAME)

    def follow_spotify(self):
        """Spotify opens a new stream now and then. That has to come here too."""
        for line in self.child('pactl', 'subscribe'):
            with contextlib.suppress(Trouble):  # it may be gone again already
                if b"'new' on sink-input" in line:
                    self.take_spotify()
                elif b"'remove' on sink #" in line and self.NAME not in pactl('list', 'short', 'sinks'):
                    self.stop()  # or the recording would go on with another source, such as the microphone

    def record(self, stream):
        # PipeWire needs dont-reconnect to end the recording when this output is gone. Otherwise it takes the next source it finds.
        sound = self.child('parec', f'--device={self.NAME}.monitor', '--property=node.dont-reconnect=true', '--format=s16le',
                           f'--rate={self.rate}', '--channels=2', '--latency-msec=20', '--raw')
        while len(block := sound.read(BLOCK)) == BLOCK:
            stream.give(block)
        stream.end()

    def stop(self):
        for child in self.children:
            child.terminate()
            child.wait()

    def close(self):
        self.stop()
        self.guard.stdin.close()
        self.guard.wait()


# The sound on its way

class Stream:
    """Hands the sound to the speaker as it comes in."""

    def __init__(self, rate, ahead):
        self.rate, self.ahead = rate, ahead
        self.keep = max(LATE, ahead)
        self.past = collections.deque([bytes(BLOCK)] * self.blocks(self.keep), self.blocks(self.keep))  # the last seconds
        self.lines = []  # one for every connection the speaker has open
        self.news = threading.Condition()
        self.over = False
        self.flows = threading.Event()  # set when the first sound came in, silent or not
        self.music = threading.Event()  # set when music begins after a silence
        self.began, self.last_music = float('-inf'), time.monotonic()
        self.start, self.head = None, 0  # when the newest connection began, and how many seconds of the past it was given

    def blocks(self, seconds):
        return round(seconds * self.rate * 4 / BLOCK)

    def give(self, block):
        now = time.monotonic()
        self.flows.set()
        if block.count(0) < len(block):
            if now - self.last_music > 4:  # longer than the silence between two tracks
                self.began = now
                self.music.set()
            self.last_music = now
        with self.news:
            self.past.append(block)
            for line in self.lines:
                line.append(block)
            self.news.notify_all()

    def end(self):
        with self.news:
            self.over = True
            self.news.notify_all()

    def listen(self):
        """The sound from a moment ago onwards, because the speaker has to stay a little ahead. When music has only just
        begun it starts there, so that the first notes aren't lost while the speaker was still getting ready."""
        with self.news:
            self.start = time.monotonic()
            since = self.start - self.began + 0.1
            self.head = max(self.ahead, since) if since < self.keep else self.ahead
            line = collections.deque(list(self.past)[-self.blocks(self.head):], self.blocks(self.head + LATE))
            self.lines.append(line)
        try:
            while True:
                with self.news:
                    while not line and not self.over:
                        self.news.wait()
                    if self.over:
                        return
                    block = line.popleft()
                yield block
        finally:
            with self.news:
                self.lines.remove(line)

    def quiet(self):
        return time.monotonic() - self.last_music


def wav(rate, sound, length):
    """Sound as a WAV file without an end. A Sonos waits for a fixed amount of data before it plays, and uncompressed
    sound gets there soonest: FLAC or MP3 of the same music makes it wait for seconds."""
    size = length or 0xFFFFFFFF
    yield struct.pack('<4sI4s4sIHHIIHH4sI', b'RIFF', size - 8 if length else size, b'WAVE', b'fmt ', 16, 1, 2, rate, rate * 4, 4, 16,
                      b'data', size - 44 if length else size)
    yield from sound


def checksums(polynomial, bits):
    table = []
    for value in range(256):
        value <<= bits - 8
        for _ in range(8):
            value = value << 1 ^ (polynomial if value >> bits - 1 & 1 else 0)
        table.append(value & (1 << bits) - 1)
    return table


CRC8, CRC16 = checksums(0x07, 8), checksums(0x8005, 16)


def flac(rate, sound, length):
    """The same sound in a FLAC file, for a speaker that refuses the WAV. Not made any smaller, for the same reason."""
    yield b'fLaC\x80\0\0\x22' + struct.pack('>HH6xQ16x', 1024, 1024, rate << 44 | 1 << 41 | 15 << 36)
    for number, block in enumerate(sound):
        samples = array.array('H', block)
        if sys.byteorder == 'little':
            samples.byteswap()
        head = b'\xff\xf8' + (b'\xaa' if rate == 48000 else b'\xa9') + b'\x18' + chr(number % 0x110000).encode('utf-8', 'surrogatepass')
        check = 0
        for byte in head:
            check = CRC8[check ^ byte]
        frame = head + bytes([check]) + b'\x02' + samples[0::2].tobytes() + b'\x02' + samples[1::2].tobytes()
        check = 0
        for byte in frame:
            check = (check << 8 & 0xFFFF) ^ CRC16[check >> 8 ^ byte]
        yield frame + struct.pack('>H', check)


WAYS = [  # how the sound can be offered, best first: kind of file, its type for the web and for the speaker, its length in bytes
    (wav, 'audio/wav', 'http-get:*:audio/wav:*', None),
    (wav, 'audio/wav', 'http-get:*:audio/wav:*', 0x7FFFFFFF),
    (flac, 'audio/flac', 'x-rincon-mp3radio:*:audio/flac:*', None),  # as the program Noson does it
]


class Door(http.server.BaseHTTPRequestHandler):
    """Where the speaker comes to fetch the sound."""

    def do_GET(self):
        way = re.fullmatch(r'/(\d)/\d+/twaalf\.\w+', self.path)
        if self.client_address[0] not in self.server.guests or not way:
            return self.send_error(404)
        self.server.reached = True
        self.server.turn = turn = self.server.turn + 1
        kind, mime, _, length = WAYS[int(way[1])]
        self.send_response(200)
        self.send_header('Content-Type', mime)
        if length:
            self.send_header('Content-Length', str(length))
        self.send_header('Cache-Control', 'no-cache, no-store')
        self.send_header('Accept-Ranges', 'none')
        self.send_header('Connection', 'close')
        self.end_headers()
        if self.command == 'HEAD':
            return
        self.connection.settimeout(PATIENCE)
        self.connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self.connection.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 65536)
        with contextlib.closing(self.server.stream.listen()) as sound:
            try:
                for piece in kind(self.server.stream.rate, sound, length):
                    self.wfile.write(piece)
            except socket.timeout:
                if turn == self.server.turn:  # and not an older connection that the speaker had given up already
                    self.server.dropped = True
            except OSError:
                pass  # the speaker hung up

    do_HEAD = do_GET

    def log_message(self, *_):
        pass


# The speaker

class Speaker:
    """One Sonos, spoken to over UPnP, just as the Sonos app does."""
    SERVICES = {'AVTransport': '/MediaRenderer/AVTransport', 'RenderingControl': '/MediaRenderer/RenderingControl',
                'ZoneGroupTopology': '/ZoneGroupTopology'}
    web = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def __init__(self, address):
        self.address = address

    def read(self, request, patience=5):
        try:
            with self.web.open(request, timeout=patience) as answer:
                return list(ElementTree.fromstring(answer.read()).iter())
        except (ElementTree.ParseError, http.client.HTTPException) as error:
            raise OSError(f'it gave half an answer ({error})')

    def ask(self, service, action, **words):
        kind = f'urn:schemas-upnp-org:service:{service}:1'
        body = ''.join(f'<{name}>{html.escape(str(word))}</{name}>' for name, word in words.items())
        order = ('<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" '
                 's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>'
                 f'<u:{action} xmlns:u="{kind}">{body}</u:{action}></s:Body></s:Envelope>')
        request = urllib.request.Request(f'http://{self.address}:1400{self.SERVICES[service]}/Control', order.encode(),
                                         {'Content-Type': 'text/xml; charset="utf-8"', 'SOAPACTION': f'"{kind}#{action}"'})
        # Some older ones only answer "Play" once they have enough sound, and that can take a while.
        return {node.tag.split('}')[-1]: node.text or '' for node in self.read(request, 30 if action == 'Play' else 5)}

    def transport(self, action, **words):
        return self.ask('AVTransport', action, InstanceID=0, **words)

    def about(self):
        told = {}
        for node in self.read(f'http://{self.address}:1400/xml/device_description.xml'):
            told.setdefault(node.tag.split('}')[-1], node.text or '')
        system = {'1': 'S1', '2': 'S2'}.get(told.get('swGen'), 'Sonos')
        return f'{told.get("modelName", "Sonos")} ({system} {told.get("displayVersion") or told.get("softwareVersion", "")})'

    def rooms(self):
        """Every room of the system this speaker belongs to, with the address of the speaker and of the one that leads its group."""
        found = []
        where = lambda member: urlsplit(member.get('Location')).hostname
        for group in ElementTree.fromstring(self.ask('ZoneGroupTopology', 'GetZoneGroupState')['ZoneGroupState']).iter('ZoneGroup'):
            members = list(group.iter('ZoneGroupMember'))
            leader = next((where(member) for member in members if member.get('UUID') == group.get('Coordinator')), None)
            found += [(member.get('ZoneName'), where(member), leader or where(member)) for member in members if member.get('Invisible') != '1']
        return sorted(found)

    def state(self):
        return self.transport('GetTransportInfo').get('CurrentTransportState')

    def loudness(self):
        """Worth telling, because a Sonos that is muted or very soft looks just like one that doesn't work."""
        words = {'InstanceID': 0, 'Channel': 'Master'}
        volume = self.ask('RenderingControl', 'GetVolume', **words).get('CurrentVolume')
        muted = self.ask('RenderingControl', 'GetMute', **words).get('CurrentMute') == '1'
        return f'The Sonos is at volume {volume} of 100{", and muted" if muted else ""}.'

    def second(self):
        """How far it is in what it plays. It only tells whole seconds."""
        time_parts = re.fullmatch(r'(\d+):(\d+):(\d+)', self.transport('GetPositionInfo').get('RelTime', ''))
        return int(time_parts[1]) * 3600 + int(time_parts[2]) * 60 + int(time_parts[3]) if time_parts else None


def search(patience=4):
    """Calls out on the network for a Sonos and returns the addresses of the ones that answer."""
    call = ('M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\n'
            'ST: urn:schemas-upnp-org:device:ZonePlayer:1\r\n\r\n').encode()
    ears = []
    for own in subprocess.run(['hostname', '-I'], capture_output=True, text=True).stdout.split():
        if '.' in own:
            ear = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            ear.bind((own, 0))
            ear.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(own))
            ear.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 4)
            ears.append(ear)
    found, start, calls = [], time.monotonic(), 0
    while (spent := time.monotonic() - start) < patience and not (found and spent > 1.5):
        if spent >= calls:  # once every second, because a call can get lost
            calls += 1
            for ear in ears:
                with contextlib.suppress(OSError):
                    ear.sendto(call, ('239.255.255.250', 1900))
        for ear in select.select(ears, [], [], 0.2)[0]:
            words, (address, _) = ear.recvfrom(4096)
            if b'Sonos' in words and address not in found:
                found.append(address)
    for ear in ears:
        ear.close()
    return found


def choose(wanted):
    """Finds the speaker to play on, and asks when there is more than one."""
    known = wanted and re.fullmatch(r'\d+\.\d+\.\d+\.\d+', wanted)
    if not known:
        print('Looking for the Sonos…')
    rooms = []
    for address in [wanted] if known else search():
        if address not in [room[1] for room in rooms]:
            try:
                rooms += Speaker(address).rooms()
            except (OSError, KeyError, ElementTree.ParseError) as error:
                raise Trouble(f'The Sonos at {address} does not answer ({error}). Is the address right, and is it on?')
    if not rooms:
        raise Trouble('No Sonos found. Is this laptop on the same wifi as the Sonos, and not on a guest network or a VPN?\n'
                      'Otherwise look up the address in the Sonos app (Settings > System > About My System) and give it along:\n'
                      '    python3 sonos.py 192.168.1.20')
    if wanted:
        rooms = [room for room in rooms if room[1] == wanted or not known and wanted.lower() in room[0].lower()] or rooms
    if len(rooms) > 1:
        for number, room in enumerate(rooms, 1):
            print(f'  {number}. {room[0]}')
        answer = input('Which one? Type the number: ').strip()
        rooms = [room for number, room in enumerate(rooms, 1) if answer == str(number)]
        if not rooms:
            raise Trouble('That is not one of the numbers.')
    return rooms[0]


BUSY = 'PLAYING', 'TRANSITIONING'


class Link:
    """Keeps the speaker playing the stream."""

    def __init__(self, speaker, stream, server):
        self.speaker, self.stream, self.server = speaker, stream, server
        self.base = 'http://{}:{}/'.format(*server.server_address)
        self.ways, self.name = range(len(WAYS)), ''
        self.delay = self.first_delay = None
        media = speaker.transport('GetMediaInfo')
        self.before = media.get('CurrentURI', ''), media.get('CurrentURIMetaData', '')

    def begin(self):
        """Tries the ways to offer the sound one after the other, and stays with the first that works."""
        self.server.turn += 1
        self.server.dropped = False
        self.delay = self.first_delay = None
        story = []
        for way in self.ways:
            kind, _, protocol, length = WAYS[way]
            name = f'{kind.__name__}{" with a length" if length else ""}'
            address = f'{self.base}{way}/{int(time.time() * 1000)}/twaalf.{kind.__name__}'
            label = ('<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" '
                     'xmlns:r="urn:schemas-rinconnetworks-com:metadata-1-0/" xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/">'
                     '<item id="-1" parentID="-1" restricted="true"><dc:title>Twaalf</dc:title><upnp:class>object.item.audioItem.musicTrack</upnp:class>'
                     f'<res protocolInfo="{protocol}">{address}</res>'
                     '<desc id="cdudn" nameSpace="urn:schemas-rinconnetworks-com:metadata-1-0/">RINCON_AssociatedZPUDN</desc></item></DIDL-Lite>')
            try:
                self.speaker.transport('SetAVTransportURI', CurrentURI=address, CurrentURIMetaData=label)
                self.speaker.transport('Play', Speed=1)
            except urllib.error.HTTPError as error:
                code = re.search(rb'<errorCode>(\d+)', error.read())
                story.append(f'{name}: refused, error {code[1].decode() if code else error.code}')
                continue
            except socket.timeout:
                pass  # it may well have started
            state, stopped, end = None, 0, time.monotonic() + 15
            while time.monotonic() < end and stopped < 8:
                with contextlib.suppress(OSError):  # it is busy
                    state = self.speaker.state()
                    if state == 'PLAYING':
                        self.ways, self.name = [way], name
                        return
                    stopped += state == 'STOPPED'
                time.sleep(0.25)
            if not self.server.reached:
                raise Trouble('The Sonos can\'t reach this laptop. If a firewall is on, let the Sonos in at the one port it needs, and start again:\n'
                              f'    sudo ufw allow proto tcp from {self.speaker.address} to any port {self.server.server_address[1]}')
            story.append(f'{name}: fetched but not played, {state}')
        raise Trouble('The Sonos did not play the sound. What was tried:\n    ' + '\n    '.join(story))

    def state(self):
        """What the speaker does with the stream, or None when it was given something else to play."""
        if self.speaker.transport('GetMediaInfo').get('CurrentURI', '').startswith(self.base):
            return self.speaker.state()

    def measure(self):
        """Finds out how many seconds the speaker is behind. It only tells whole seconds, so this waits for one to pass."""
        before, end = self.speaker.second(), time.monotonic() + 1.5
        while before is not None and time.monotonic() < end:
            time.sleep(0.1)
            second = self.speaker.second()
            if second is not None and second > before:
                delay = max(0, self.stream.head + time.monotonic() - self.stream.start - second)
                if self.delay is None or abs(delay - self.delay) > 0.3:
                    say(f'The sound is {delay:.1f} seconds behind the laptop.')
                    if self.delay is not None and delay > self.delay:
                        say('It stood still for a moment, and catches up in the next silence. If this happens often, start with --ahead 1.5')
                    self.delay = delay
                    self.first_delay = self.first_delay or delay
                return

    def stale(self):
        """Whether it is better to start afresh: the sound fell behind, or the file, which can't go on forever, gets long."""
        return self.delay is not None and self.delay > self.first_delay + 0.3 or time.monotonic() - self.stream.start > 3600

    def rest(self):
        self.speaker.transport('Stop')

    def close(self):
        """Gives the speaker back what it had before."""
        with contextlib.suppress(OSError):
            state = self.state()
            if state in BUSY:
                self.rest()
            if state and self.before[0]:
                self.speaker.transport('SetAVTransportURI', CurrentURI=self.before[0], CurrentURIMetaData=self.before[1])


class Awake:
    """Keeps the laptop from falling asleep halfway through a record."""
    keeper = None

    def set(self, on):
        if on and not self.keeper and shutil.which('gnome-session-inhibit'):
            # It lasts as long as cat does, which ends when the pipe closes, so together with this program at the latest.
            self.keeper = subprocess.Popen(['gnome-session-inhibit', '--inhibit', 'suspend', '--reason', 'Playing on the Sonos', 'cat'],
                                           stdin=subprocess.PIPE, start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        elif not on and self.keeper:
            self.keeper.stdin.close()
            self.keeper.wait()
            self.keeper = None


def keep_going(link, stream, awake):
    """Runs until the listener stops it. When someone stops the speaker or gives it something else to play, that stands
    until the needle is lowered again."""
    lowered, answers = False, True
    measured, moving = 0, time.monotonic()  # when the delay was measured, and when the speaker last wasn't waiting for sound
    while not stream.over:
        lowered = stream.music.wait(LOOK) or lowered
        stream.music.clear()
        quiet = stream.quiet()
        awake.set(quiet < REST)
        try:
            state, now = link.state(), time.monotonic()
            busy = state in BUSY
            if state != 'TRANSITIONING':
                moving = now
            cut_off = now - moving > PATIENCE or link.server.dropped and state not in (None, 'PAUSED_PLAYBACK')
            if quiet > REST:
                if busy:
                    link.rest()
            elif lowered and not busy or cut_off or busy and quiet > 5 and link.stale():
                link.begin()
                measured, moving = 0, time.monotonic()
            elif state == 'PLAYING' and now - measured > MEASURE:
                link.measure()
                measured = now
            lowered, answers = False, True
        except (OSError, Trouble):
            if answers:
                say('The Sonos does not respond. Trying again…')
            answers = False
    raise Trouble('The sound system of the laptop stopped.')


def main():
    words = argparse.ArgumentParser(description='Plays the Spotify app of this laptop on a Sonos speaker, over wifi.')
    words.add_argument('speaker', nargs='?', help='a room, or the address of the speaker')
    words.add_argument('--ahead', type=float, default=0.5, metavar='SECONDS', help='sound to keep ready in the speaker (0.5)')
    words.add_argument('--port', type=int, default=PORT, help=f'where the speaker comes to fetch the sound ({PORT})')
    words = words.parse_args()
    if not (shutil.which('pactl') and shutil.which('parec')):
        raise Trouble('One package is missing. Install it with this line, and start again:\n    sudo apt install pulseaudio-utils')

    lock = socket.socket(socket.AF_UNIX)
    try:
        lock.bind(LOCK)
    except OSError:
        raise Trouble('It is already running, in another window.')

    room, address, leader = choose(words.speaker)
    speaker = Speaker(leader)
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:  # which of the laptop's addresses the speaker can reach
        probe.connect((leader, 1400))
        own = probe.getsockname()[0]

    awake, output, link = Awake(), Output(room), None
    try:
        stream = Stream(output.rate, words.ahead)
        try:
            server = http.server.ThreadingHTTPServer((own, words.port), Door)
        except OSError as error:
            raise Trouble(f'Port {words.port} of this laptop can\'t be used: {error.strerror}. Start with another one:\n'
                          f'    python3 sonos.py --port {words.port + 1}')
        server.daemon_threads, server.stream, server.guests = True, stream, {address, leader}
        server.turn, server.reached, server.dropped = 0, False, False
        for job in (server.serve_forever, output.follow_spotify, lambda: output.record(stream)):
            threading.Thread(target=job, daemon=True).start()
        stream.flows.wait(5)  # PulseAudio takes two seconds to get going, and the speaker would run dry
        link = Link(speaker, stream, server)
        print(f'Found {room}, a {Speaker(address).about()}. Connecting…')
        link.begin()
        output.take_spotify()
        print(f'Connected: uncompressed, 16 bit, {output.rate / 1000:g} kHz ({link.name}).')
        with contextlib.suppress(OSError):
            print(Speaker(address).loudness())
        print('\nPut a record on in Twaalf. It now plays on the Sonos.\nKeep this window open. Ctrl+C stops it.\n')
        keep_going(link, stream, awake)
    finally:
        for ending in ENDINGS:  # closing the window gives the order twice, and the second would cut the tidying up short
            signal.signal(ending, signal.SIG_IGN)
        awake.set(False)
        if link:
            link.close()
        output.close()


def run():
    for ending in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(ending, lambda *_: sys.exit())
    try:
        main()
    except KeyboardInterrupt:
        print('\nStopped. Spotify plays on the laptop again.')
    except Trouble as trouble:
        sys.exit(f'\n{trouble}')
    except OSError as error:
        sys.exit(f'\nThe Sonos or the network does not answer: {error}')


if __name__ == '__main__':
    run()
