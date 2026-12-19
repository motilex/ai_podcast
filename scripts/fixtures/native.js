// Test-only replacement for the browser's native port in a disposable extension.
export function mockNative(name) {
  const test = globalThis.nativeTest ??= { calls: 0, disconnects: 0 };
  let receive;
  return {
    onMessage: { addListener: listener => { receive = listener; } },
    onDisconnect: { addListener() {} },
    postMessage(request) {
      test.calls++;
      test.sent = { name, request };
      test.reply = response => receive(response);
    },
    disconnect() { test.disconnects++; },
  };
}
