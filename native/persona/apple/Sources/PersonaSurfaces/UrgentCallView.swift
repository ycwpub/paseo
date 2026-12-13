#if canImport(SwiftUI)
import SwiftUI

/// The receiving phone experience for an urgent call. Ringing, answering, hanging
/// up and timing out are real controls over the queued native signals; they never
/// open a URL to impersonate a call. Where the system communication surface is
/// unavailable the ring is in-app only and that is stated, not hidden.
public struct UrgentCallView: View {
    @ObservedObject private var center = NativeCallCenter.shared
    public init() {}
    public var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("紧急来电").font(.headline)
            if center.ringing.isEmpty {
                Text(center.status.isEmpty ? "没有正在振铃的来电" : center.status).font(.caption)
            }
            ForEach(center.ringing, id: \.callId) { call in
                VStack(alignment: .leading, spacing: 6) {
                    Text(call.title.isEmpty ? "Persona" : call.title).font(.title3)
                    Text("呼叫 " + call.signal.callId).font(.caption)
                    HStack {
                        Button(call.answered ? "挂断" : "接听") {
                            call.answered ? center.hangUp(call.callId) : center.answer(call.callId)
                        }
                        if !call.answered {
                            Button("拒接") { center.decline(call.callId) }
                        }
                    }
                }
                .padding()
                .background(RoundedRectangle(cornerRadius: 12).fill(Color.secondary.opacity(0.1)))
            }
            Text("系统通信归属：\(ownershipText)").font(.caption2).foregroundStyle(.secondary)
        }
        .padding()
        .onAppear { if center.status.isEmpty { center.status = "等待来电信号" } }
    }
    private var ownershipText: String {
        switch center.systemOwnership {
        case .system: return "系统通话服务"
        case .unsupported(let reason): return "不支持（\(reason)）"
        }
    }
}
#endif
