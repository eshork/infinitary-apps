import OSLog
import QuartzCore

private let lab = Logger(subsystem: "com.getinfinitary.app", category: "labtrace")
/// Diagnostic branch only.
func labLog(_ words: String) { lab.notice("LABTRACE \(CACurrentMediaTime(), format: .fixed(precision: 3)) \(words, privacy: .public)") }
