import XCTest

/// Runs the real page in the app on a simulated iPhone. The pictures are kept with the test result.
final class TwaalfTests: XCTestCase {
    private func start(_ script: String? = nil) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        if let script { app.launchEnvironment["TWAALF_SCRIPT"] = script }
        app.launch()
        return app
    }

    private func picture(_ name: String) {
        sleep(2)
        let kept = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        kept.name = name
        kept.lifetime = .keepAlways
        add(kept)
    }

    func testSignInOpensSpotify() {
        let app = start("localStorage.clear()")
        let button = app.webViews.buttons["Sign in with Spotify"]
        XCTAssertTrue(button.waitForExistence(timeout: 60))
        picture("1-sign-in")
        button.tap()
        XCTAssertTrue(app.webViews.textFields.firstMatch.waitForExistence(timeout: 60), "Spotify's own sign-in page")
        picture("2-spotify")
    }

    func testPlaysARecord() {
        let app = start(Self.pretendSpotify)
        let record = app.webViews.links["First Record by The Testers"]
        XCTAssertTrue(record.waitForExistence(timeout: 60))
        picture("3-shelf")
        record.tap()
        let putOn = app.webViews.buttons["Put the record on"]
        XCTAssertTrue(putOn.waitForExistence(timeout: 10))
        putOn.tap()
        let lower = app.webViews.buttons["Lower the needle"]
        XCTAssertTrue(lower.waitForExistence(timeout: 10))
        lower.tap()
        XCTAssertTrue(app.webViews.buttons["Lift the needle"].waitForExistence(timeout: 10))
        picture("4-playing")

        // What is on the shelf has to be there after the app was closed.
        app.terminate()
        app.launchEnvironment["TWAALF_SCRIPT"] = Self.pretendSpotify.replacingOccurrences(of: "localStorage.setItem('twaalf.shelf'", with: "void ('twaalf.shelf'")
        app.launch()
        XCTAssertTrue(app.webViews.links["First Record by The Testers"].waitForExistence(timeout: 60))
    }

    private static let pretendSpotify = """
    if (location.host === 'fightunicomp.github.io') {
      const tracks = ['One', 'Two', 'Three'].map((name, i) => ({ uri: 'spotify:track:' + i, name, len: 200000, at: i * 200000 }));
      const album = { id: 'a', uri: 'spotify:album:a', url: 'https://open.spotify.com/album/a', title: 'First Record', artist: 'The Testers', year: '1974', cover: '', large: '', ground: '#1d3557', ink: '#f1faee', tracks, len: 600000 };
      localStorage.setItem('twaalf.tokens', JSON.stringify({ access: 'x', refresh: 'x', until: Date.now() + 3600000 }));
      localStorage.setItem('twaalf.shelf', JSON.stringify({ albums: [album], podcasts: [] }));
      const phone = { id: 'p', name: 'Test iPhone', type: 'Smartphone', is_active: true, is_restricted: false };
      let since = 0;
      window.fetch = async (url) => {
        const { pathname } = new URL(url);
        if (pathname.endsWith('/play')) since = Date.now();
        if (pathname.endsWith('/pause')) since = 0;
        const answer = pathname.endsWith('/devices') ? { devices: [phone] }
          : pathname.endsWith('/me/player') && since ? { is_playing: true, item: { uri: tracks[0].uri, album: { uri: album.uri } }, context: { uri: album.uri }, progress_ms: Date.now() - since, device: phone, shuffle_state: false, repeat_state: 'off' } : null;
        return new Response(answer ? JSON.stringify(answer) : '');
      };
    }
    """
}
