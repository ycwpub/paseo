import Foundation
import Darwin

/// Cross-process serialization, atomic replacement and fsync before acknowledgements.
final class DurableFile<Value: Codable> {
    private let file: URL
    private let initial: Value
    init(file: URL, initial: Value) throws {
        self.file = file; self.initial = initial
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    }
    func read() throws -> Value { try locked { try readUnlocked() } }
    func update<Result>(_ change: (inout Value) throws -> Result) throws -> Result {
        try locked {
            var value = try readUnlocked()
            let result = try change(&value)
            try JSONEncoder().encode(value).write(to: file, options: .atomic)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
            let handle = try FileHandle(forWritingTo: file)
            defer { try? handle.close() }; try handle.synchronize()
            let directory = Darwin.open(file.deletingLastPathComponent().path, O_RDONLY)
            guard directory >= 0 else { throw SurfaceFailure("storage_error", "Open journal directory failed") }
            defer { Darwin.close(directory) }
            guard fsync(directory) == 0 else { throw SurfaceFailure("storage_error", "Sync journal directory failed") }
            return result
        }
    }
    private func readUnlocked() throws -> Value {
        guard FileManager.default.fileExists(atPath: file.path) else { return initial }
        return try JSONDecoder().decode(Value.self, from: Data(contentsOf: file))
    }
    private func locked<Result>(_ work: () throws -> Result) throws -> Result {
        let fd = Darwin.open(file.path + ".lock", O_CREAT | O_RDWR, 0o600)
        guard fd >= 0 else { throw SurfaceFailure("storage_error", "Open journal lock failed") }
        defer { Darwin.close(fd) }
        guard flock(fd, LOCK_EX) == 0 else { throw SurfaceFailure("storage_error", "Journal lock failed") }
        defer { flock(fd, LOCK_UN) }
        return try work()
    }
}
