// Runs the pretend YouTube inside WebKit (Safari's engine), several pages at once.
// usage: runner <harness dir> <script file> <jobs file: one JSON {"seed":…,…} per line> <pages at once>
// Prints one JSON result per line. Nothing is ever loaded from the network.
import Cocoa
import WebKit

let args = CommandLine.arguments
let dir = args[1], script = try! String(contentsOfFile: args[2], encoding: .utf8)
var jobs = try! String(contentsOfFile: args[3], encoding: .utf8).split(separator: "\n").map(String.init)
jobs.reverse()
let files = ["world.js", "page.js", "checks.js", "user.js", "mutants.js", "cases.js"]
let csp = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'\">"
let code = files.compactMap { try? String(contentsOfFile: dir + "/" + $0, encoding: .utf8) }.map { "<script>\($0.replacingOccurrences(of: "</script", with: "<\\/script"))</script>" }.joined(separator: "\n")
let html = "<!doctype html><html><head><meta charset=utf-8>\(csp)</head><body>\(code)</body></html>"
var live = 0

final class Worker: NSObject, WKNavigationDelegate {
  var web: WKWebView!, job: String?, ticket = 0, done = 0
  override init() { super.init(); live += 1; open() }
  func open() {
    if let old = web { old.navigationDelegate = nil; let kill = Selector(("_killWebContentProcessAndResetState")); if old.responds(to: kill) { old.perform(kill) } }
    let c = WKWebViewConfiguration(); c.websiteDataStore = .nonPersistent()
    web = WKWebView(frame: NSRect(x: 0, y: 0, width: 1500, height: 900), configuration: c)
    web.navigationDelegate = self; done = 0
    web.loadHTMLString(html, baseURL: URL(string: "http://pretend.invalid/"))
  }
  func webView(_ w: WKWebView, didFinish n: WKNavigation!) {
    w.callAsyncJavaScript("window.__source = src; return typeof runJob", arguments: ["src": script], in: nil, in: .page) { r in
      if case .success(let v) = r, v as? String == "function" { self.next() } else { FileHandle.standardError.write("harness didn't load: \(r)\n".data(using: .utf8)!); exit(2) }
    }
  }
  func next() {
    if done >= 40 { return open() }
    guard let j = jobs.popLast() else { live -= 1; if live == 0 { exit(0) }; return }
    job = j; ticket += 1; done += 1; let t = ticket
    web.callAsyncJavaScript("return JSON.stringify(await runJob(JSON.parse(job)))", arguments: ["job": j], in: nil, in: .page) { r in
      guard t == self.ticket else { return }
      switch r { case .success(let v): self.out(v as? String ?? "null"); case .failure(let e): self.broke("\(e)"); return }
      self.next()
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 60) { if t == self.ticket { self.broke("no answer after 60 s") } }
  }
  func webViewWebContentProcessDidTerminate(_ w: WKWebView) { broke("the page crashed") }
  func broke(_ why: String) {
    guard let j = job else { return }; ticket += 1; job = nil
    let d = try! JSONSerialization.data(withJSONObject: ["job": j, "broke": why]); out(String(data: d, encoding: .utf8)!); open()
  }
  func out(_ s: String) { FileHandle.standardOutput.write((s + "\n").data(using: .utf8)!) }
}
let app = NSApplication.shared; app.setActivationPolicy(.prohibited)
let hold = ProcessInfo.processInfo.beginActivity(options: [.userInitiated, .idleSystemSleepDisabled], reason: "tests")
let workers = (0..<max(1, Int(args[4])!)).map { _ in Worker() }
app.run()
