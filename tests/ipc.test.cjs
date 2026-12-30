const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { MpvIpc } = require('../dist/electron/mpv-ipc.js');

// Duplex endpoint with separate inbound/outbound data, including fragmented UTF-8.
function fixture() {
  const socket = new PassThrough();
  const writes = [];
  socket.write = (data, callback) => { writes.push(JSON.parse(data)); callback?.(); return true; };
  const ipc = new MpvIpc(socket);
  return { ipc, socket, writes };
}
test('IPC correlates out-of-order replies and preserves fragmented Chinese events', async () => {
  const { ipc, socket, writes } = fixture();
  const first = ipc.command(['get_property', 'path']);
  const second = ipc.command(['get_property', 'duration']);
  const events = [];
  ipc.on('message', event => events.push(event));
  const bytes = Buffer.from(JSON.stringify({ event: 'property-change', name: 'path', data: '中文 (测试).mkv' }) + '\n');
  for (const byte of bytes) socket.emit('data', Buffer.from([byte]));
  socket.emit('data', Buffer.from(JSON.stringify({ request_id: writes[1].request_id, error: 'success', data: 123 }) + '\n'
    + JSON.stringify({ request_id: writes[0].request_id, error: 'success', data: '中文.mkv' }) + '\n'));
  assert.equal(await first, '中文.mkv'); assert.equal(await second, 123);
  assert.equal(events[0].data, '中文 (测试).mkv'); ipc.close();
});
test('IPC rejects all waiting requests on disconnect', async () => {
  const { ipc, socket } = fixture();
  const response = ipc.command(['get_property', 'time-pos']);
  const rejected = assert.rejects(response, /连接已关闭/);
  socket.emit('close'); await rejected;
  await assert.rejects(ipc.command(['quit']), /连接已关闭/);
});
test('IPC reports command errors and expires unanswered requests', async () => {
  const { ipc, socket, writes } = fixture();
  const response = ipc.command(['unknown']);
  const rejected = assert.rejects(response, /command not found/);
  socket.emit('data', Buffer.from(JSON.stringify({ request_id: writes[0].request_id, error: 'command not found' }) + '\n'));
  await rejected;
  await assert.rejects(ipc.command(['get_property', 'path'], 15), /超时/); ipc.close();
});
