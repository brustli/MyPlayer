const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { StateStore } = require('../dist/electron/state-store.js');
const root = path.resolve(__dirname, '../.p0-smoke');
async function fixture() {
  await fs.mkdir(root, { recursive: true });
  const directory = await fs.mkdtemp(path.join(root, 'store-'));
  const media = path.join(directory, '中文 (sample).mp4');
  await fs.writeFile(media, 'p0-test-content');
  const store = new StateStore(path.join(directory, 'state.json'));
  await store.load(); return { directory, media, store };
}
test('initial zero never erases a resume position; state survives restart', async () => {
  const { directory, media, store } = await fixture();
  const file = await store.add(media);
  await store.progress(file, 42, 90, 'unfinished');
  await store.progress(file, 0, 90, 'unfinished');
  await store.flush();
  const reopened = new StateStore(path.join(directory, 'state.json')); await reopened.load();
  assert.equal(reopened.find(file.id).position, 42);
  assert.equal((await reopened.add(media)).id, file.id);
});
test('changed contents invalidate old progress and stale sessions cannot rewrite it', async () => {
  const { media, store } = await fixture();
  const file = await store.add(media); await store.progress(file, 25, 100, 'unfinished');
  await fs.writeFile(media, 'replaced-different-content');
  const changed = await store.verify(file.id);
  assert.equal(changed.position, 0);
  await store.progress(file, 55, 100, 'unfinished');
  assert.equal(store.find(file.id).position, 0);
});
test('an unavailable source keeps its open record and does not become a different file', async () => {
  const { media, store } = await fixture();
  const file = await store.add(media); await fs.rename(media, media + '.offline');
  await assert.rejects(store.verify(file.id), /无法访问/);
  assert.equal(store.find(file.id).path, file.path);
});
