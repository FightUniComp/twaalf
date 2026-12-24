"""Runs sonos.py against a pretend Sonos (pretend_sonos.py) and a pretend sound system: two small programs that stand in for
pactl and parec. So it needs no speaker and no sound. Run it with: python3 test/sonos_test.py"""
import array
import contextlib
import io
import itertools
import os
import pathlib
import re
import signal
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

HERE = pathlib.Path(__file__).parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
import sonos  # noqa: E402
from pretend_sonos import PretendSonos  # noqa: E402

PACTL = r'''#!/usr/bin/env python3
import pathlib, sys, time
room, words = pathlib.Path(sys.argv[0]).parent, sys.argv[1:]
with open(room / 'orders', 'a') as orders: orders.write(' '.join(words) + '\n')
made = (room / 'made').exists()
if words == ['info']: print('Default Sample Specification: float32le 2ch 48000Hz')
if words[0] == 'load-module': (room / 'made').touch(); print(77)
if words[0] == 'unload-module': (room / 'made').unlink()
if words == ['list', 'short', 'modules'] and made: print('77\tmodule-null-sink\tsink_name=twaalf_sonos rate=48000\t')
if words == ['list', 'short', 'sinks']: print('1\tlaptop\tPipeWire\n' + ('2\ttwaalf_sonos\tPipeWire' if made else ''))
if words == ['list', 'sink-inputs']: print((room / 'playing').read_text())
if words == ['subscribe']:
    seen = 0
    while True:
        events = (room / 'events').read_text().splitlines()
        for event in events[seen:]: print(event, flush=True)
        seen = len(events); time.sleep(0.05)
'''
PAREC = r'''#!/usr/bin/env python3
# Counts from 1 to 30000 and over again while there is music, and gives zeros while there is not. At the pace of a clock.
import array, itertools, pathlib, sys, time
room, count, start, played = pathlib.Path(sys.argv[0]).parent, itertools.count(), time.monotonic(), False
for turn in itertools.count(1):
    music = (room / 'music').exists()
    block = array.array('h', (next(count) % 30000 + 1 for _ in range(2048))) if music else array.array('h', bytes(4096))
    if music and not played: (room / 'first note').write_text(str(block[0]))
    played = music
    sys.stdout.buffer.write(block.tobytes()); sys.stdout.buffer.flush()
    time.sleep(max(0, start + turn * 1024 / 48000 - time.monotonic()))
'''
SPOTIFY = 'Sink Input #{}\n\tDriver: PipeWire\n\tSink: 1\n\tProperties:\n\t\tapplication.name = "spotify"\n'
FIREFOX = 'Sink Input #9\n\tDriver: PipeWire\n\tSink: 1\n\tProperties:\n\t\tapplication.name = "Firefox"\n'
numbers = itertools.count(os.getpid() % 200 + 20)


class SonosTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.room = pathlib.Path(self.folder.name)
        for name, text in (('pactl', PACTL), ('parec', PAREC)):
            (self.room / name).write_text(text)
            (self.room / name).chmod(0o755)
        (self.room / 'playing').write_text(FIREFOX + SPOTIFY.format(5))
        (self.room / 'events').write_text('')
        number = next(numbers)
        self.address, self.port = f'127.0.0.{number}', 12100 + number
        self.program = self.sonos = None

    def tearDown(self):
        if self.program and self.program.poll() is None:
            self.program.kill()
        if self.program:
            self.program.communicate()
        if self.sonos:
            self.sonos.close()
        self.folder.cleanup()

    def start(self, *words, hurry='pass', **manners):
        """Starts the program, with a shorter patience than in real life."""
        self.sonos = PretendSonos(self.address, **manners)
        self.run_program(*words, hurry=hurry)

    def run_program(self, *words, hurry='pass'):
        order = f'import sys; sys.path.insert(0, {str(HERE.parent)!r}); sys.argv = ["sonos.py", {self.address!r}, *{words!r}]; import sonos; ' \
                f'sonos.LOOK, sonos.MEASURE, sonos.PORT, sonos.LOCK = 0.3, 1, {self.port}, sonos.LOCK + {self.address!r}; {hurry}; sonos.run()'
        with open(self.room / 'said', 'w') as said:
            self.program = subprocess.Popen([sys.executable, '-uB', '-c', order], stdout=said, stderr=subprocess.STDOUT,
                                            env={**os.environ, 'PATH': f'{self.room}:{os.environ["PATH"]}'})

    def said(self):
        return (self.room / 'said').read_text()

    def orders(self):
        return (self.room / 'orders').read_text()

    def until(self, true, what, patience=12):
        end = time.monotonic() + patience
        while not true():
            self.assertLess(time.monotonic(), end, f'{what}; it said:\n{self.said()}')
            time.sleep(0.02)

    def music(self, on):
        (self.room / 'music').touch() if on else (self.room / 'music').unlink()

    def stop(self):
        self.program.send_signal(signal.SIGINT)
        return self.program.wait(10)

    def heard(self):
        """The music in what the speaker received, without the silence around it."""
        sound = array.array('h', bytes(self.sonos.data[44:len(self.sonos.data) // 4 * 4]))
        return [sample for sample in sound if sample]

    def assertWhole(self, samples):
        self.assertTrue(samples, 'no music arrived')
        self.assertTrue(all(after == before % 30000 + 1 for before, after in zip(samples, samples[1:])), 'a piece of the music is missing')

    def test_plays_spotify_and_puts_everything_back(self):
        self.start()
        self.until(lambda: 'behind the laptop' in self.said(), 'it should tell the delay')
        self.assertIn('Found Living Room, a Sonos PLAY:5 (S1 11.15.1)', self.said())
        self.assertIn('uncompressed, 16 bit, 48 kHz (wav).\nThe Sonos is at volume 24 of 100.', self.said())
        self.assertLessEqual(float(re.search(r'is ([\d.]+) seconds', self.said())[1]), 0.7)
        self.assertEqual(self.sonos.head['Content-Type'], 'audio/wav')
        self.assertIn('move-sink-input 5 twaalf_sonos', self.orders())
        self.assertNotIn('move-sink-input 9', self.orders())
        (self.room / 'playing').write_text(FIREFOX + SPOTIFY.format(6))
        (self.room / 'events').write_text("Event 'new' on sink-input #6\n")
        self.until(lambda: 'move-sink-input 6 twaalf_sonos' in self.orders(), 'a new stream of Spotify should follow')
        self.assertEqual(self.stop(), 0)
        self.assertEqual((self.sonos.state, self.sonos.uri, self.sonos.label), ('STOPPED', 'x-rincon-queue:RINCON_1#0', '<before/>'))
        self.assertFalse((self.room / 'made').exists(), 'the extra output should be gone')

    def test_puts_everything_back_when_its_window_is_closed(self):
        self.start()
        self.until(lambda: 'Connected' in self.said(), 'it should connect')
        for _ in range(3):  # from the terminal, and from the shell in it
            self.program.send_signal(signal.SIGHUP)
            time.sleep(0.01)
        self.program.wait(10)
        self.assertEqual((self.sonos.state, self.sonos.uri), ('STOPPED', 'x-rincon-queue:RINCON_1#0'))
        self.assertFalse((self.room / 'made').exists(), 'the extra output should be gone, or Spotify stays silent on the laptop')

    def test_leaves_no_output_behind_when_it_is_killed(self):
        self.start()
        self.until(lambda: 'Connected' in self.said(), 'it should connect')
        self.program.kill()
        self.until(lambda: not (self.room / 'made').exists(), 'the extra output should be gone')

    def test_plays_a_record_to_the_very_end(self):
        self.start()
        self.until(lambda: 'Connected' in self.said(), 'it should connect')
        self.music(True)
        time.sleep(2)
        self.music(False)
        time.sleep(1)
        samples = self.heard()
        self.assertWhole(samples)
        self.assertEqual(samples[0], 1)
        self.assertEqual(len(samples) % 2048, 0)
        self.assertGreater(len(samples), 48000 * 2 * 1.8)
        self.assertEqual(self.sonos.stalls, 0)

    def test_offers_flac_when_wav_is_refused(self):
        self.start(refuses=('.wav',))
        self.until(lambda: 'Connected' in self.said(), 'it should connect')
        self.assertIn('48 kHz (flac)', self.said())
        self.assertEqual(self.sonos.head['Content-Type'], 'audio/flac')
        self.assertEqual(self.sonos.data[:4], b'fLaC')

    def test_tells_what_was_tried_when_nothing_works(self):
        self.start(refuses=('.wav', '.flac'))
        self.assertEqual(self.program.wait(20), 1)
        self.assertIn('wav: refused, error 714\n    wav with a length: refused, error 714\n    flac: refused, error 714', self.said())
        self.assertEqual(self.sonos.uri, 'x-rincon-queue:RINCON_1#0')

    def test_catches_up_after_a_stutter(self):
        self.start()
        self.until(lambda: 'behind the laptop' in self.said(), 'it should tell the delay')
        self.music(True)
        time.sleep(0.5)
        self.sonos.wifi.clear()
        time.sleep(1.5)
        self.sonos.wifi.set()
        self.until(lambda: 'It stood still for a moment' in self.said(), 'it should tell that the sound fell behind')
        self.assertWhole(self.heard())
        plays = self.sonos.orders.count('Play')
        self.music(False)
        self.until(lambda: self.sonos.orders.count('Play') > plays, 'it should start afresh in the next silence')
        self.assertEqual(self.sonos.stalls, 1)

    def test_leaves_the_speaker_to_someone_else_until_the_needle_is_lowered(self):
        self.start()
        self.music(True)
        self.until(lambda: self.heard(), 'the music should arrive')
        self.sonos.do('SetAVTransportURI', {'CurrentURI': 'x-sonosapi-stream:radio', 'CurrentURIMetaData': ''})
        self.sonos.state = 'PLAYING'
        time.sleep(1.5)
        self.assertEqual(self.sonos.uri, 'x-sonosapi-stream:radio')
        self.music(False)
        time.sleep(4.3)
        self.assertEqual(self.sonos.uri, 'x-sonosapi-stream:radio')
        self.music(True)
        self.until(lambda: 'twaalf.wav' in self.sonos.uri and self.sonos.state == 'PLAYING', 'lowering the needle should bring it back')

    def test_lets_go_of_the_speaker_after_a_long_quiet(self):
        self.start(hurry='sonos.REST = 2')
        self.music(True)
        self.until(lambda: self.heard(), 'the music should arrive')
        self.music(False)
        self.until(lambda: self.sonos.state == 'STOPPED', 'it should stop the speaker')
        time.sleep(2.2)
        self.sonos.slow = 0.8
        self.music(True)
        self.until(lambda: self.sonos.state == 'PLAYING', 'lowering the needle should start it again')
        self.assertWhole(self.heard())
        self.assertEqual(self.heard()[0], int((self.room / 'first note').read_text()), 'the first notes should be there')

    def test_stays_quiet_when_the_speaker_is_paused(self):
        self.start(hurry='sonos.PATIENCE = 1')
        self.music(True)
        self.until(lambda: 'Connected' in self.said(), 'it should connect')
        plays = self.sonos.orders.count('Play')
        self.sonos.pause()
        time.sleep(4)
        self.assertEqual((self.sonos.orders.count('Play'), self.sonos.state), (plays, 'PAUSED_PLAYBACK'))
        self.sonos.state = 'PLAYING'
        self.until(lambda: self.sonos.orders.count('Play') > plays, 'after a long pause it should start afresh')

    def test_finds_the_room(self):
        where = 'Location="http://127.0.1.{}:1400/xml/device_description.xml"'
        self.sonos = PretendSonos(self.address, room='Kitchen', others=(
            f'<ZoneGroup Coordinator="RINCON_3"><ZoneGroupMember UUID="RINCON_2" {where.format(2)} ZoneName="Attic"/>'
            f'<ZoneGroupMember UUID="RINCON_3" {where.format(3)} ZoneName="Hall"/>'
            f'<ZoneGroupMember UUID="RINCON_4" {where.format(4)} ZoneName="Hall" Invisible="1"/></ZoneGroup>'))
        kitchen, attic = ('Kitchen', self.address, self.address), ('Attic', '127.0.1.2', '127.0.1.3')
        with mock.patch.object(sonos, 'search', lambda: [self.address]), mock.patch('builtins.input', lambda _: '3'), \
                contextlib.redirect_stdout(io.StringIO()) as said:
            self.assertEqual(sonos.choose(None), kitchen)
            self.assertIn('  1. Attic\n  2. Hall\n  3. Kitchen\n', said.getvalue())
            self.assertEqual(sonos.choose('attic'), attic)  # the orders go to the one that leads the group
            self.assertEqual(sonos.choose(self.address), kitchen)

    def test_does_not_start_twice(self):
        self.start()
        self.until(lambda: 'Connected' in self.said(), 'it should connect')
        first, self.program = self.program, None
        try:
            self.run_program()
            self.assertEqual(self.program.wait(10), 1)
            self.assertIn('It is already running', self.said())
            self.assertTrue((self.room / 'made').exists(), 'the first one should go on')
        finally:
            first.kill()
            first.wait()

    def test_tells_when_a_firewall_is_in_the_way(self):
        self.start(deaf=True)
        self.assertEqual(self.program.wait(20), 1)
        self.assertIn(f'    sudo ufw allow proto tcp from {self.address} to any port {self.port}\n', self.said())
        self.assertFalse((self.room / 'made').exists(), 'the extra output should be gone')

    def test_the_leader_of_a_group_fetches_the_sound(self):
        for deaf, true in ((False, lambda: 'Connected' in self.said()), (True, lambda: self.program.poll() is not None)):
            leader = PretendSonos(self.address.replace('127.0.0.', '127.0.2.'), deaf=deaf)
            try:
                self.start(leader=leader.address)
                self.until(true, 'it should get on with the leader')
                self.assertEqual((self.sonos.orders.count('Play'), leader.orders.count('Play')), (0, 1))
                if deaf:  # behind a firewall
                    self.assertIn(f'    sudo ufw allow proto tcp from {leader.address} to any port {self.port}\n', self.said())
                else:
                    self.assertTrue(leader.data.startswith(b'RIFF'))
                    self.stop()
            finally:
                self.sonos.close()
                leader.close()

    def test_tells_when_its_port_is_taken(self):
        with socket.create_server(('127.0.0.1', self.port)):
            self.start()
            self.assertEqual(self.program.wait(10), 1)
        self.assertIn(f"Port {self.port} of this laptop can't be used: Address already in use. Start with another one:\n"
                      f'    python3 sonos.py --port {self.port + 1}\n', self.said())
        self.assertFalse((self.room / 'made').exists(), 'the extra output should be gone')
        self.assertNotIn('SetAVTransportURI', self.sonos.orders)
        self.run_program('--port', str(self.port + 200))
        self.until(lambda: 'Connected' in self.said(), 'another port should do')
        self.assertIn(f':{self.port + 200}/', self.sonos.uri)

    def test_goes_on_when_the_speaker_was_away(self):
        self.start()
        self.music(True)
        self.until(lambda: 'Connected' in self.said(), 'it should connect')
        self.sonos.close()
        self.until(lambda: 'does not respond' in self.said(), 'it should tell that the speaker is gone')
        self.music(False)
        time.sleep(4.2)
        self.music(True)
        time.sleep(0.5)
        self.sonos = PretendSonos(self.address)
        self.until(lambda: self.sonos.state == 'PLAYING', 'it should go on when the speaker is back')

    def test_gives_the_sound_to_the_speaker_only(self):
        self.start()
        self.until(lambda: 'Connected' in self.said(), 'it should connect')
        host, port, path = re.fullmatch(r'http://([\d.]+):(\d+)(/.*)', self.sonos.uri).groups()
        for source, answer in (('127.0.0.2', b'404'), (self.address, b'200')):
            with socket.create_connection((host, int(port)), 5, (source, 0)) as line:
                line.sendall(f'GET {path} HTTP/1.1\r\nHost: {host}\r\n\r\n'.encode())
                self.assertEqual(line.recv(64).split()[1], answer)


if __name__ == '__main__':
    unittest.main()
