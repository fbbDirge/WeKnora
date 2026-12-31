import AppKit

struct Failure: LocalizedError {
    let errorDescription: String?
    init(_ text: String) { errorDescription = text }
}

let files = FileManager.default
let appName = "DeepSeek Harness.app"

@discardableResult
func command(_ bin: String, _ args: [String], _ message: String, electron: Bool = false) throws -> String {
    let task = Process()
    task.executableURL = URL(fileURLWithPath: bin)
    task.arguments = args
    var env = ProcessInfo.processInfo.environment
    for key in ["NODE_OPTIONS", "NODE_PATH", "ELECTRON_RUN_AS_NODE"] { env.removeValue(forKey: key) }
    if electron { env["ELECTRON_RUN_AS_NODE"] = "1" }
    task.environment = env
    let pipe = Pipe()
    task.standardOutput = pipe
    task.standardError = pipe
    try task.run()
    let log = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    task.waitUntilExit()
    if task.terminationStatus != 0 {
        throw Failure(message + "\n" + log.suffix(650))
    }
    return log
}

func verify(_ url: URL) throws -> String {
    try command("/usr/bin/codesign", ["--verify", "--deep", "--strict", "-R",
        "=identifier \"com.deepseek.dsh\" and anchor apple generic and certificate leaf[subject.OU] = \"NAN929V4UM\"",
        url.path], "无法验证客户端的开发者签名，安装已停止。")
    guard let info = NSDictionary(contentsOf: url.appendingPathComponent("Contents/Info.plist")),
          let version = info["CFBundleShortVersionString"] as? String else {
        throw Failure("无法读取客户端版本。")
    }
    return version
}

func shouldUpdate(_ current: String, _ next: String) -> Bool {
    let installed = current.split(separator: "-", maxSplits: 1)
    let release = next.split(separator: "-", maxSplits: 1)
    guard let a = installed.first, let b = release.first else { return false }
    if a != b { return String(a).compare(String(b), options: .numeric) == .orderedAscending }
    return installed.count == 2 && current.compare(next, options: .numeric) == .orderedAscending
}

func install(_ resources: URL, _ parent: URL, _ arch: String,
             _ status: (String) -> Void) throws -> (URL, Bool) {
    try files.createDirectory(at: parent, withIntermediateDirectories: true)
    let dest = parent.appendingPathComponent(appName)
    let exists = files.fileExists(atPath: dest.path)
    let version = arch == "arm64" ? "0.4.0-rc.2" : "0.2.1-rc.4"
    status("正在检查客户端和签名…")
    let current = exists ? try verify(dest) : nil
    if current == nil || shouldUpdate(current!, version) {
        status("正在安装 DeepSeek Harness " + version + "…")
        let temp = parent.appendingPathComponent(".dsh-install-" + UUID().uuidString)
        try files.createDirectory(at: temp, withIntermediateDirectories: false,
                                  attributes: [.posixPermissions: 0o700])
        defer { try? files.removeItem(at: temp) }
        let zip = resources.appendingPathComponent("mac-" + arch + ".zip")
        try command("/usr/bin/ditto", ["-x", "-k", zip.path, temp.path], "无法展开客户端，请检查磁盘空间。")
        let staged = temp.appendingPathComponent(appName)
        guard try verify(staged) == version else { throw Failure("客户端版本与安装包不符。") }
        if exists {
            _ = try files.replaceItemAt(dest, withItemAt: staged, options: .usingNewMetadataOnly)
        } else {
            try files.moveItem(at: staged, to: dest)
        }
    }
    status("正在为当前用户安装企业登录和插件市场…")
    let result = try command(dest.appendingPathComponent("Contents/MacOS/DeepSeek Harness").path,
        ["--expose-internals", resources.appendingPathComponent("bootstrap.cjs").path],
        "客户端已就绪，插件安装未完成。请完全退出 DSH 后重试。", electron: true)
    return (dest, result.contains("仍处于停用状态"))
}

#if DSH_INSTALL_TEST
let args = CommandLine.arguments
let resources = URL(fileURLWithPath: args[1])
let folder = URL(fileURLWithPath: args[2])
guard folder.path.hasPrefix("/private/tmp/"), ProcessInfo.processInfo.environment["DSH_HOME"]?.hasPrefix("/private/tmp/") == true else { exit(2) }
do {
    let result = try install(resources, folder, args[3]) { print($0) }
    print(result)
} catch {
    print(error.localizedDescription)
    exit(1)
}
#else
let application = NSApplication.shared
application.setActivationPolicy(.regular)
application.activate(ignoringOtherApps: true)

func ask(_ title: String, _ body: String, _ action: String, _ cancel: String? = nil) -> Bool {
    let dialog = NSAlert()
    dialog.messageText = title
    dialog.informativeText = body
    dialog.addButton(withTitle: action)
    if let label = cancel { dialog.addButton(withTitle: label) }
    return dialog.runModal() == .alertFirstButtonReturn
}

let systemApps = URL(fileURLWithPath: "/Applications")
let userApps = files.homeDirectoryForCurrentUser.appendingPathComponent("Applications")
let parent = [systemApps, userApps].first { files.fileExists(atPath: $0.appendingPathComponent(appName).path) }
    ?? (files.isWritableFile(atPath: systemApps.path) ? systemApps : userApps)
let arm = (try? command("/usr/sbin/sysctl", ["-n", "hw.optional.arm64"], ""))?.hasPrefix("1") == true
let arch = arm ? "arm64" : "x64"
let cpu = arm ? "Apple 芯片" : "Intel"
guard ask("安装企业 DSH", "将为这台 Mac（" + cpu + "）安装 DeepSeek Harness、企业登录和插件市场。已有较高版本会保留。\n\n安装位置  " + parent.path, "安装", "取消") else { exit(0) }
guard NSRunningApplication.runningApplications(withBundleIdentifier: "com.deepseek.dsh").isEmpty else {
    _ = ask("请先退出 DeepSeek Harness", "保存工作并按 Command + Q 完全退出，然后重新运行安装程序。", "知道了")
    exit(1)
}
let busy = NSAlert()
busy.messageText = "正在安装企业 DSH"
busy.informativeText = "正在准备，请稍候…"
let bar = NSProgressIndicator(frame: NSRect(x: 0, y: 0, width: 285, height: 14))
bar.isIndeterminate = true
bar.startAnimation(nil)
busy.accessoryView = bar
busy.addButton(withTitle: "安装中").isEnabled = false
busy.window.styleMask.remove(.closable)
var outcome: Result<(URL, Bool), Error>?
DispatchQueue.global(qos: .userInitiated).async {
    let value = Result {
        try install(Bundle.main.resourceURL!, parent, arch) { text in
            DispatchQueue.main.async { busy.informativeText = text }
        }
    }
    DispatchQueue.main.async {
        outcome = value
        application.stopModal()
    }
}
busy.runModal()
busy.window.orderOut(nil)
switch outcome {
case .success(let (url, disabled)):
    let message = disabled ? "企业登录沿用之前的停用设置，可在「插件 → 已安装」中启用。" : "打开 DeepSeek Harness，登录企业账号后即可使用企业插件市场。"
    if ask("安装完成", message, "打开 DSH", "完成") { NSWorkspace.shared.open(url) }
case .failure(let error):
    _ = ask("安装未完成", error.localizedDescription, "关闭")
    exit(1)
case nil:
    exit(1)
}
#endif
