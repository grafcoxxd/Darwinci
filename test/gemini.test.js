const test = require("node:test");
const assert = require("node:assert/strict");
const { generateWord } = require("../src/gemini");

function response(word) {
  return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ word }) }] } }] }) };
}

test("sends the topic and used words to Gemini and accepts a short answer", async () => {
  let request;
  const word = await generateWord({ topic: "Videospiele", usedWords: ["Konsole"] }, {
    apiKey: "test-key",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return response("  Spielwelt  ");
    }
  });
  assert.equal(word, "Spielwelt");
  assert.match(request.url, /gemini-3\.5-flash-lite:generateContent$/);
  assert.equal(request.options.headers["x-goog-api-key"], "test-key");
  const prompt = JSON.parse(request.options.body).contents[0].parts[0].text;
  assert.match(prompt, /Videospiele/);
  assert.match(prompt, /Konsole/);
  assert.doesNotMatch(request.url, /test-key/);
});

test("rejects repeated, malformed and unavailable answers instead of inventing a fallback", async () => {
  const input = { topic: "", usedWords: ["Fuchs"] };
  await assert.rejects(generateWord(input, { apiKey: "" }), /GEMINI_API_KEY/);
  await assert.rejects(generateWord(input, { apiKey: "key", fetchImpl: async () => response("fuchs") }), /bereits verwendeten/);
  await assert.rejects(generateWord(input, { apiKey: "key", fetchImpl: async () => response("Ein Satz mit Ausrufezeichen!") }), /gültigen kurzen Begriff/);
  await assert.rejects(generateWord(input, { apiKey: "key", fetchImpl: async () => ({ ok: false, status: 429 }) }), /Anfragelimit/);
  await assert.rejects(generateWord(input, { apiKey: "key", fetchImpl: async () => ({ ok: true, json: async () => ({}) }) }), /gültige Antwort/);
});

test("an empty topic requests varied themes", async () => {
  let prompt;
  await generateWord({ topic: "", usedWords: [] }, {
    apiKey: "key",
    fetchImpl: async (_url, options) => {
      prompt = JSON.parse(options.body).contents[0].parts[0].text;
      return response("Leuchtturm");
    }
  });
  assert.match(prompt, /Verschiedene Themen ohne Einschränkung/);
});
