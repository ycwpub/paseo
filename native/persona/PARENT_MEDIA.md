# Desktop Media Ownership

Notch media controls remain owned by `packages/desktop`. This task did not edit
that package or add another native notch implementation or transport.

Parent integration point: `packages/desktop/src/island/island-native-protocol.ts`
exports `NativeIslandHostEvent` and `parseNativeIslandHostMessage`. Its current
events are `ready`, `setExpanded`, `action` (open/dismiss/clear), and `positioned`.
It does not yet export media-control events. The desktop owner must add controls
and validated event export there, using the existing desktop media service.
No fabricated media event or successful playback receipt is exposed here.

Screen/phone frame forwarding remains the optional existing
`PaseoNativeScreenTransport` capability. The standalone WebSocket session does
not claim this capability: server authorization and an existing parent media
channel are required. It returns unsupported instead of opening another socket.

Apple voice entries send the original `set_voice_mode` control request and
validate its correlated receipt. This is not implementation or verification of
microphone/playback streaming, CallKit telephony, or a second speech service.
