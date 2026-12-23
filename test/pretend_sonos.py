"""A pretend Sonos, as far as sonos.py needs one. Like a real one it answers on port 1400, waits for a fixed amount of data
before it plays, tells its position in whole seconds, and stands still when it runs out of sound."""
import http.server
import re
import socket
import threading
import time
from html import escape, unescape


class PretendSonos:
    NEEDS = 80_000  # bytes of data before it starts to play

    def __init__(self, address='127.0.0.1', refuses=(), deaf=False, room='Living Room', others='', leader=None):
        self.address, self.refuses, self.deaf, self.room, self.others, self.leader = address, refuses, deaf, room, others, leader
        self.uri, self.label, self.state = 'x-rincon-queue:RINCON_1#0', '<before/>', 'STOPPED'
        self.orders, self.data, self.head = [], bytearray(), {}
        self.played = 0  # seconds
        self.stalls = 0
        self.slow = 0  # seconds before it comes to fetch the sound
        self.turn = 0  # goes up with every order, so that what was still playing for an older one stops
        self.lock = threading.Lock()
        self.wifi = threading.Event()  # clear it, and no sound gets through
        self.wifi.set()
        sonos = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                sonos.answer(self, 200, sonos.description())

            def do_POST(self):
                body = self.rfile.read(int(self.headers['Content-Length'])).decode()
                action = self.headers['SOAPACTION'].strip('"').split('#')[1]
                words = {name: unescape(word) for name, word in re.findall(r'<(\w+)>([^<]*)</\1>', body)}
                sonos.orders.append(action)
                answer = sonos.do(action, words)
                if answer is None:
                    return sonos.answer(self, 500, '<s:Fault xmlns:s="s"><errorCode>714</errorCode></s:Fault>')
                inside = ''.join(f'<{name}>{escape(str(word))}</{name}>' for name, word in answer.items())
                sonos.answer(self, 200, f'<s:Envelope xmlns:s="s"><s:Body><u:{action}Response xmlns:u="u">{inside}</u:{action}Response></s:Body></s:Envelope>')

            def log_message(self, *_):
                pass

        self.server = http.server.ThreadingHTTPServer((address, 1400), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    @staticmethod
    def answer(handler, code, text):
        handler.send_response(code)
        handler.send_header('Content-Length', str(len(text.encode())))
        handler.end_headers()
        handler.wfile.write(text.encode())

    def description(self):
        return ('<root xmlns="urn:schemas-upnp-org:device-1-0"><device><modelName>Sonos PLAY:5</modelName><displayVersion>11.15.1</displayVersion>'
                '<swGen>1</swGen><deviceList><device><modelName>Something else</modelName></device></deviceList></device></root>')

    def topology(self):
        leader = (f'<ZoneGroupMember UUID="RINCON_9" Location="http://{self.leader}:1400/xml/device_description.xml" ZoneName="The leader" SWGen="1"/>'
                  if self.leader else '')
        first = 'RINCON_9' if self.leader else 'RINCON_1'
        return (f'<ZoneGroupState><ZoneGroups><ZoneGroup Coordinator="{first}" ID="{first}:1">{leader}<ZoneGroupMember UUID="RINCON_1" '
                f'Location="http://{self.address}:1400/xml/device_description.xml" ZoneName="{self.room}" SWGen="1"/></ZoneGroup>{self.others}</ZoneGroups></ZoneGroupState>')

    def do(self, action, words):
        if action == 'GetZoneGroupState':
            return {'ZoneGroupState': self.topology()}
        if action == 'GetMediaInfo':
            return {'CurrentURI': self.uri, 'CurrentURIMetaData': self.label}
        if action == 'GetVolume':
            return {'CurrentVolume': 24}
        if action == 'GetMute':
            return {'CurrentMute': 0}
        if action == 'GetTransportInfo':
            return {'CurrentTransportState': self.state}
        if action == 'GetPositionInfo':
            seconds = int(self.played)
            return {'RelTime': f'{seconds // 3600}:{seconds // 60 % 60:02}:{seconds % 60:02}'}
        with self.lock:
            if action == 'SetAVTransportURI':
                if any(word in words['CurrentURI'] for word in self.refuses):
                    return None
                self.turn += 1
                self.uri, self.label, self.state = words['CurrentURI'], words['CurrentURIMetaData'], 'STOPPED'
            if action == 'Play':
                self.turn += 1
                self.state, self.data, self.played = 'TRANSITIONING', bytearray(), 0
                threading.Thread(target=self.play, args=(self.turn, self.uri), daemon=True).start()
            if action == 'Stop':
                self.turn += 1
                self.state = 'STOPPED'
        return {}

    def play(self, turn, uri):
        """Fetches the sound and plays it at the pace of a clock."""
        if self.deaf:
            time.sleep(0.5)
            self.state = 'STOPPED'
            return
        time.sleep(self.slow)
        host, path = re.fullmatch(r'http://([^/]+)(/.*)', uri).groups()
        with socket.create_connection((host.split(':')[0], int(host.split(':')[1])), 5, (self.address, 0)) as line:
            line.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 65536)
            line.sendall(f'GET {path} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: Linux UPnP/1.0 Sonos/57.22 (ZPS5)\r\n\r\n'.encode())
            sound = line.makefile('rb')
            try:
                status = sound.readline().split()
            except OSError:  # the program was stopped
                return
            self.head = {}
            while (words := sound.readline().strip()):
                name, _, word = words.decode().partition(': ')
                self.head[name] = word
            if status[1] != b'200':
                self.state = 'STOPPED'
                return
            threading.Thread(target=self.fetch, args=(turn, sound), daemon=True).start()
            running, mark, last = False, 0, time.monotonic()
            while True:
                time.sleep(0.005)
                with self.lock:
                    if turn != self.turn:
                        return
                    now = time.monotonic()
                    ready = len(self.data) / self.pace() - self.played
                    if self.state == 'PAUSED_PLAYBACK':
                        pass
                    elif running:
                        self.played += min(now - last, max(0, ready))
                        if ready <= 0:
                            running, mark = False, len(self.data)
                            self.state, self.stalls = 'TRANSITIONING', self.stalls + 1
                    elif len(self.data) - mark >= self.NEEDS:
                        running, self.state = True, 'PLAYING'
                    last = now

    def pause(self):
        """As the button on the speaker does: it stops playing, and stops fetching once it has plenty."""
        self.state = 'PAUSED_PLAYBACK'
        self.wifi.clear()

    def fetch(self, turn, sound):
        try:
            while turn == self.turn and (piece := sound.read1(4096)):
                self.wifi.wait()
                if turn == self.turn:
                    self.data += piece
        except (OSError, ValueError):
            pass
        if turn == self.turn:
            self.state = 'STOPPED'  # the line went dead

    def pace(self):
        """Bytes in one second of this sound. FLAC from sonos.py is not made smaller, so it is about the same."""
        return int.from_bytes(self.data[28:32], 'little') if self.data[:4] == b'RIFF' else 192_000

    def close(self):
        self.turn += 1
        self.server.shutdown()
        self.server.server_close()

