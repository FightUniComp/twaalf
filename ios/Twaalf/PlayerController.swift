import UIKit
import WebKit

/// The player, full screen. The screens come from the Twaalf page, so a change there needs no new app.
final class PlayerController: UIViewController {
    private static let home = URL(string: "https://fightunicomp.github.io/twaalf/")!

    private var web: WKWebView!
    private let top = UIView(), bottom = UIView()
    private let offline = UIStackView()
    private var statusBar = UIStatusBarStyle.darkContent

    override var preferredStatusBarStyle: UIStatusBarStyle { statusBar }

    override func viewDidLoad() {
        super.viewDidLoad()
        overrideUserInterfaceStyle = .light
        view.backgroundColor = .white

        let configuration = WKWebViewConfiguration()
        let content = configuration.userContentController
        content.add(self, name: "edges")
        content.addUserScript(WKUserScript(source: Self.reportEdges, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        #if DEBUG
        // The tests put a pretend Spotify in the page. Not in the app that goes on a phone.
        if let script = ProcessInfo.processInfo.environment["TWAALF_SCRIPT"] {
            content.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        #endif

        web = WKWebView(frame: .zero, configuration: configuration)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = true
        web.allowsLinkPreview = false
        web.scrollView.alwaysBounceVertical = false

        let message = UILabel()
        message.text = "Twaalf cannot be reached. Check your connection."
        message.numberOfLines = 0
        message.textAlignment = .center
        let retry = UIButton(configuration: .plain(), primaryAction: UIAction(title: "Try again") { [weak self] _ in self?.open() })
        offline.axis = .vertical
        offline.spacing = 12
        offline.isHidden = true
        offline.addArrangedSubview(message)
        offline.addArrangedSubview(retry)

        for part in [top, bottom, web!, offline] {
            part.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(part)
        }
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: safe.topAnchor),
            web.bottomAnchor.constraint(equalTo: safe.bottomAnchor),
            top.topAnchor.constraint(equalTo: view.topAnchor),
            top.bottomAnchor.constraint(equalTo: safe.topAnchor),
            bottom.topAnchor.constraint(equalTo: safe.bottomAnchor),
            bottom.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            offline.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            offline.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 32),
            offline.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -32),
        ] + [web!, top, bottom].flatMap { [$0.leadingAnchor.constraint(equalTo: view.leadingAnchor), $0.trailingAnchor.constraint(equalTo: view.trailingAnchor)] })
        open()
    }

    private func open() {
        offline.isHidden = true
        web.isHidden = false
        web.load(URLRequest(url: Self.home))
    }

    private func outside(_ url: URL) {
        UIApplication.shared.open(url)
    }

    /// Tells which colours the page has at its upper and lower edge, so that the strips around it can match.
    private static let reportEdges = """
    (() => {
      const pen = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
      const colourAt = (y) => {
        pen.fillStyle = '#fff';
        pen.fillRect(0, 0, 1, 1);
        for (let element = document.elementFromPoint(innerWidth / 2, y); element; element = element.parentElement) {
          const colour = getComputedStyle(element).backgroundColor;
          if (colour === 'transparent' || colour === 'rgba(0, 0, 0, 0)') continue;
          pen.fillStyle = colour;
          pen.fillRect(0, 0, 1, 1);
          break;
        }
        return [...pen.getImageData(0, 0, 1, 1).data].slice(0, 3);
      };
      let last = '', asked = false;
      const report = () => {
        asked = false;
        const edges = [colourAt(1), colourAt(innerHeight - 2)];
        if (String(edges) === last) return;
        last = String(edges);
        webkit.messageHandlers.edges.postMessage(edges);
      };
      const ask = () => { if (!asked) { asked = true; requestAnimationFrame(report); } };
      new MutationObserver(ask).observe(document.documentElement, { subtree: true, childList: true, attributes: true });
      addEventListener('scroll', ask, { passive: true });
      addEventListener('resize', ask);
      addEventListener('load', ask);
      ask();
    })();
    """
}

extension PlayerController: WKScriptMessageHandler {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let edges = message.body as? [[Double]], edges.count == 2, edges.allSatisfy({ $0.count == 3 }) else { return }
        let colours = edges.map { UIColor(red: $0[0] / 255, green: $0[1] / 255, blue: $0[2] / 255, alpha: 1) }
        top.backgroundColor = colours[0]
        bottom.backgroundColor = colours[1]
        let light = 0.299 * edges[0][0] + 0.587 * edges[0][1] + 0.114 * edges[0][2]
        statusBar = light > 140 ? .darkContent : .lightContent
        setNeedsStatusBarAppearanceUpdate()
    }
}

extension PlayerController: WKNavigationDelegate, WKUIDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if url.scheme == "spotify" || (url.host == "open.spotify.com" && action.targetFrame?.isMainFrame != false) {
            outside(url) // the Spotify app, which makes the sound
            return decisionHandler(.cancel)
        }
        // Swiping back must not end up at the sign-in page of Spotify.
        if action.navigationType == .backForward, url.host != Self.home.host { return decisionHandler(.cancel) }
        decisionHandler(.allow)
    }

    // Links that ask for a new window.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url, ["https", "spotify"].contains(url.scheme) { outside(url) }
        return nil
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        // Anything else is a navigation that was cancelled, here or by a newer one.
        guard (error as NSError).domain == NSURLErrorDomain, (error as NSError).code != NSURLErrorCancelled else { return }
        web.isHidden = true
        offline.isHidden = false
        top.backgroundColor = .white
        bottom.backgroundColor = .white
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        open()
    }
}
