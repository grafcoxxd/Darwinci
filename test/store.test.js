const test = require("node:test");
const assert = require("node:assert/strict");
const store = require("../src/store");
const game = require("../src/game");

test("lists and deletes in-memory rooms without crashing", async () => {
  const room = { code: "TESTA", updatedAt: Date.now(), players: [] };
  await store.saveRoom(room);

  assert.equal((await store.listRooms()).some((item) => item.code === room.code), true);
  await store.deleteRoom(room.code);
  assert.equal(await store.getRoom(room.code), null);
});

test("serializes concurrent in-memory room updates and releases the lock on errors", async () => {
  const room = game.newRoom("Host", "fox");
  await store.saveRoom(room);
  try {
    await Promise.all(Array.from({ length: 10 }, () => store.withRoom(room.code, async (state) => {
      const score = state.score;
      await new Promise((resolve) => setTimeout(resolve, 5));
      state.score = score + 1;
    })));
    assert.equal((await store.getRoom(room.code)).score, 10);
    await assert.rejects(store.withRoom(room.code, async () => { throw new Error("test"); }), /test/);
    await store.withRoom(room.code, async (state) => { state.score += 1; });
    assert.equal((await store.getRoom(room.code)).score, 11);
  } finally {
    await store.deleteRoom(room.code);
  }
});
