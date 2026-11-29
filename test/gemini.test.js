const test = require("node:test");
const assert = require("node:assert/strict");
const { generateWord } = require("../src/gemini");

const words = ["Fuchs", "Frosch", "Roboter", "Katze", "Kuchen", "Fahrrad", "Pirat", "Laterne", "Lokomotive", "Elefant", "Schneemann", "Drache"];

function response(words) {
  return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ words }) }] } }] }) };
}

test("sends drawing rules and topic, then filters invalid or repeated spelling variants", async () => {
  let request;
  const word = await generateWord({ topic: "Videospiele", usedWords: ["Pac-Man"] }, {
    apiKey: "test-key",
    randomInt: () => 0,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return response(["Pacman", "PAC MAN", "Pac-Man", "Hallo!", "Ein viel zu langer ganzer Satz", "Fuchs", "Frosch", "Katze", "Roboter"]);
    }
  });
  assert.equal(word, "Fuchs");
  assert.match(request.url, /gemini-3\.5-flash-lite:generateContent$/);
  assert.equal(request.options.headers["x-goog-api-key"], "test-key");
  const body = JSON.parse(request.options.body);
  const prompt = body.contents[0].parts[0].text;
  for (const required of ["Videospiele", "Pac-Man", "Gegenstände", "Tiere", "Orte", "Berufe", "Handlungen", "abstrakten", "Sonderzeichen", "höchstens drei Wörtern", "familienfreundliche"]) {
    assert.ok(prompt.includes(required), `Regel fehlt: ${required}`);
  }
  assert.match(prompt, /Alle Begriffe müssen auf Deutsch sein/);
  assert.match(prompt, /keine englischen oder anderssprachigen Wörter/);
  assert.match(prompt, /gibt es keine gebräuchliche deutsche Bezeichnung, wähle einen anderen Begriff/);
  assert.equal(body.generationConfig.responseSchema.properties.words.type, "ARRAY");
  assert.doesNotMatch(request.url, /test-key/);
});

test("chooses varied candidates even if Gemini returns the same list every time", async () => {
  for (const topic of ["", "Videospiele"]) {
    let categoryIndex = 0;
    let candidateIndex = 0;
    const prompts = [];
    const selected = new Set();
    for (let index = 0; index < 24; index += 1) {
      selected.add(await generateWord({ topic, usedWords: [] }, {
        apiKey: "key",
        randomInt: (max) => max === 6 ? categoryIndex++ % max : candidateIndex++ % max,
        fetchImpl: async (_url, options) => {
          prompts.push(JSON.parse(options.body).contents[0].parts[0].text);
          return response(words);
        }
      }));
    }
    assert.equal(selected.size, 12);
    if (!topic) assert.equal(new Set(prompts).size, 6);
  }
});

test("retries too few valid words, then reports failures without a fallback", async () => {
  const input = { topic: "", usedWords: ["Fuchs"] };
  await assert.rejects(generateWord(input, { apiKey: "" }), /GEMINI_API_KEY/);
  let calls = 0;
  const recovered = await generateWord(input, {
    apiKey: "key", randomInt: () => 0,
    fetchImpl: async () => response(++calls === 1 ? ["Fuchs", "A-B"] : words)
  });
  assert.equal(calls, 2);
  assert.equal(recovered, "Frosch");
  calls = 0;
  await assert.rejects(generateWord(input, {
    apiKey: "key", randomInt: () => 0,
    fetchImpl: async () => { calls += 1; return response(["fuchs", "Fuch-s", "Fuchs!"]); }
  }), /nicht genügend verschiedene/);
  assert.equal(calls, 2);
  await assert.rejects(generateWord(input, { apiKey: "key", fetchImpl: async () => ({ ok: false, status: 429 }) }), /Anfragelimit/);
  await assert.rejects(generateWord(input, { apiKey: "key", fetchImpl: async () => ({ ok: true, json: async () => ({}) }) }), /gültige Antwort/);
});
