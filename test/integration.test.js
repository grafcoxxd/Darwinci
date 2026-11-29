const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { io } = require("socket.io-client");

const port = 3299;
const baseUrl = `http://127.0.0.1:${port}`;

async function waitForServer(child, url = baseUrl) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Testserver beendet (Exit-Code ${child.exitCode}).`);
    try {
      const response = await fetch(`${url}/health`);
      if (response.ok) return;
    } catch {
      // The server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  child.kill("SIGTERM");
  throw new Error("Testserver wurde nicht bereit.");
}

function waitForState(socket, predicate, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off("room:state", listener);
      reject(new Error("Erwarteter Spielzustand traf nicht ein."));
    }, timeoutMs);
    const listener = (state) => {
      if (!predicate(state)) return;
      clearTimeout(timeout);
      socket.off("room:state", listener);
      resolve(state);
    };
    socket.on("room:state", listener);
  });
}

async function post(path, body, url = baseUrl) {
  const response = await fetch(`${url}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  const result = await response.json();
  assert.equal(response.ok, true, result.error);
  return result;
}

async function connectPlayer(code, playerId, url = baseUrl) {
  const socket = io(url, { transports: ["websocket"], forceNew: true });
  await new Promise((resolve, reject) => {
    socket.once("connect_error", reject);
    socket.once("connect", resolve);
  });
  socket.on("error:message", (message) => {
    throw new Error(message);
  });
  const statePromise = waitForState(socket, (state) => state.code === code);
  socket.emit("session:join", { code, playerId });
  return { socket, state: await statePromise, playerId };
}

test("four clients answer during drawing and complete a voting round", async () => {
  const child = spawn(process.execPath, ["--require", "./test/fixtures/gemini-mock.cjs", "src/server.js"], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), NODE_ENV: "test", DATABASE_URL: "", GEMINI_API_KEY: "test-key" },
    stdio: "inherit"
  });

  const players = [];
  try {
    await waitForServer(child);
    const host = await post("/api/lobbies", { name: "Alice", character: "fox" });
    const identities = [
      host,
      await post(`/api/lobbies/${host.code}/join`, { name: "Bob", character: "frog" }),
      await post(`/api/lobbies/${host.code}/join`, { name: "Cara", character: "cat" }),
      await post(`/api/lobbies/${host.code}/join`, { name: "Dino", character: "panda" })
    ];

    for (const identity of identities) {
      players.push(await connectPlayer(host.code, identity.playerId));
    }
    assert.equal(players[0].state.players.length, 4);
    players[0].socket.emit("time:sync", "invalid");
    for (const player of players) {
      const before = Date.now();
      const serverTime = await new Promise((resolve, reject) => {
        player.socket.timeout(3000).emit("time:sync", (error, value) => error ? reject(error) : resolve(value));
      });
      assert.ok(serverTime >= before && serverTime <= Date.now());
    }

    const drawingStates = players.map((player) => waitForState(player.socket, (state) => state.phase === "drawing"));
    players[0].socket.emit("game:start");
    const drawing = await Promise.all(drawingStates);
    const drawerIndex = players.findIndex((player) => player.playerId === drawing[0].drawerId);
    assert.notEqual(drawerIndex, -1);
    assert.ok(drawing[drawerIndex].word);
    assert.ok(drawing[drawerIndex].constraint);
    assert.equal(drawing[drawerIndex].drawing.length, 0);

    const abilityAgentIndex = drawing.findIndex((state) => state.myRole === "saboteur");
    const agentState = drawing[abilityAgentIndex];
    const targetId = agentState.myPlayerAbility.targets[0].id;
    const targetIndex = players.findIndex((player) => player.playerId === targetId);
    const abilityStates = players.map((player) => waitForState(player.socket, (state) =>
      state.me === targetId
        ? state.activeAbilityEffects.some((effect) => effect.id === agentState.myPlayerAbility.id)
        : state.me === agentState.me ? state.myPlayerAbility.used : true
    ));
    players[abilityAgentIndex].socket.emit("agent:use-player", { targetId, roundId: agentState.roundId });
    const afterAbility = await Promise.all(abilityStates);
    assert.equal(afterAbility[targetIndex].activeAbilityEffects[0].id, agentState.myPlayerAbility.id);
    assert.equal(afterAbility[drawerIndex].activeAbilityEffects.length, 0);
    assert.equal(afterAbility[abilityAgentIndex].myPlayerAbility.used, true);

    const constraint = drawing[drawerIndex].constraint;
    const drawingTool = constraint.tools.find((tool) =>
      constraint.limits?.[tool] === undefined || constraint.limits[tool] > 0
    );
    const initialStrokeCount = constraint.limits?.pen === 1 ? 0 : 1;
    if (initialStrokeCount) {
      const strokeState = waitForState(players[drawerIndex].socket, (state) => state.drawing.length === 1);
      players[drawerIndex].socket.emit("drawing:mark", {
        roundId: drawing[drawerIndex].roundId,
        type: drawingTool,
        color: "#151927",
        width: 4,
        points: [{ x: 0.2, y: 0.2 }, { x: 0.7, y: 0.8 }],
        from: { x: 0.2, y: 0.2 },
        to: { x: 0.7, y: 0.8 }
      });
      await strokeState;
    }
    players[drawerIndex].socket.removeAllListeners("error:message");
    const finishError = new Promise((resolve) => players[drawerIndex].socket.once("error:message", resolve));
    players[drawerIndex].socket.emit("drawing:finish");
    assert.match(await finishError, /endet automatisch/);
    players[drawerIndex].socket.on("error:message", (message) => { throw new Error(message); });

    let currentDrawings = drawing;
    const generatedWords = new Set();
    for (let turn = 0; turn < players.length; turn += 1) {
      const currentDrawerIndex = players.findIndex((player) => player.playerId === currentDrawings[0].drawerId);
      const currentDrawing = currentDrawings[currentDrawerIndex];
      assert.equal(generatedWords.has(currentDrawing.word), false);
      generatedWords.add(currentDrawing.word);
      if (turn === 0) {
        assert.ok(afterAbility[targetIndex].activeAbilityEffects.some((effect) => effect.id === agentState.myPlayerAbility.id));
        const previewReceived = new Promise((resolve) => players[drawerIndex].socket.once("drawing:preview", resolve));
        players[drawerIndex].socket.emit("drawing:preview", {
          roundId: currentDrawing.roundId, strokeId: 99, type: "pen", color: "#151927", width: 4,
          points: [{ id: 0, x: 0.1, y: 0.1 }, { id: 1, x: 0.3, y: 0.3 }]
        });
        assert.ok((await previewReceived).preview);
      }
      const guessers = players.filter((player) => player.playerId !== currentDrawing.drawerId);
      const partialStates = players.map((player) => waitForState(player.socket, (state) => state.phase === "drawing" && state.guessesCast === 1));
      const secretAnswer = `Geheimantwort-${turn}`;
      guessers[0].socket.emit("guess:submit", { guess: secretAnswer, roundId: currentDrawing.roundId });
      const partial = await Promise.all(partialStates);
      assert.equal(partial.find((state) => state.me === guessers[0].playerId).myGuess, secretAnswer);
      assert.equal(JSON.stringify(partial.find((state) => state.me !== guessers[0].playerId)).includes(secretAnswer), false);
      const nextPhase = turn === players.length - 1 ? "voting" : "drawing";
      const nextStates = players.map((player) => waitForState(player.socket, (state) =>
        state.phase === nextPhase && (nextPhase !== "drawing" || state.roundId !== currentDrawing.roundId), 16000));
      const revealStates = players.map((player) => waitForState(player.socket, (state) => state.phase === "turnReveal"));
      for (const player of guessers.slice(1)) {
        player.socket.emit("guess:submit", { guess: currentDrawing.word, roundId: currentDrawing.roundId });
      }
      const reveals = await Promise.all(revealStates);
      assert.equal(reveals[0].cycleProgress.results[turn].answers.length, 3);
      assert.equal(reveals[0].score, 0);
      if (turn === 0) {
        assert.equal(reveals[0].drawing.length, initialStrokeCount + 1);
        const lateMarkState = waitForState(players[drawerIndex].socket, (state) => state.phase === "turnReveal");
        players[drawerIndex].socket.emit("drawing:mark", {
          roundId: currentDrawing.roundId, strokeId: 99, type: "pen", color: "#151927", width: 4,
          points: [{ id: 0, x: 0.1, y: 0.1 }, { id: 1, x: 0.3, y: 0.3 }]
        });
        assert.equal((await lateMarkState).drawing.length, initialStrokeCount + 1);
      }
      const nextDrawingStates = await Promise.all(nextStates);
      if (nextPhase === "drawing") currentDrawings = nextDrawingStates;
    }

    const saboteurIndex = drawing.findIndex((state) => state.myRole === "saboteur");
    assert.notEqual(saboteurIndex, -1);
    const saboteurId = players[saboteurIndex].playerId;
    const partialVotes = players.map((player) => waitForState(player.socket, (state) =>
      state.phase === "voting" && state.votesCast === 1));
    players[saboteurIndex].socket.emit("vote:cast", { targetId: "skip" });
    for (const state of await Promise.all(partialVotes)) assert.equal(state.votes[saboteurId], "skip");
    const finalStates = players.map((player) => waitForState(player.socket, (state) => state.phase === "gameover"));
    for (const player of players.filter((player) => player.playerId !== saboteurId)) {
      player.socket.emit("vote:cast", { targetId: saboteurId });
    }
    const gameover = await Promise.all(finalStates);

    assert.equal(gameover[0].lastResult.winner, "good");
    assert.equal(gameover[0].lastResult.ejectedId, saboteurId);
    assert.equal(gameover[0].lastResult.voteChoices[saboteurId], "skip");
    assert.equal(gameover[0].lastResult.ejectedCharacter.id, gameover[0].players[saboteurIndex].character.id);
    assert.ok(gameover[0].lastResult.ejectionAnnounceUntil > Date.now());
    assert.ok(gameover[0].players.every((player) => player.role));
    players[0].socket.removeAllListeners("error:message");
    const resetError = new Promise((resolve) => players[0].socket.once("error:message", resolve));
    players[0].socket.emit("game:reset");
    assert.match(await resetError, /Anzeige des Abstimmungsergebnisses/);
  } finally {
    for (const player of players) player.socket.disconnect();
    child.kill("SIGTERM");
  }
});

test("Gemini generation reports errors, retries and starts a persisted multiplayer turn", async () => {
  const testUrl = "http://127.0.0.1:3301";
  const child = spawn(process.execPath, ["--require", "./test/fixtures/gemini-mock.cjs", "src/server.js"], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: "3301", NODE_ENV: "test", DATABASE_URL: "", GEMINI_API_KEY: "test-key" },
    stdio: "inherit"
  });
  const players = [];
  try {
    await waitForServer(child, testUrl);
    const host = await post("/api/lobbies", { name: "Alice", character: "fox" }, testUrl);
    const bob = await post(`/api/lobbies/${host.code}/join`, { name: "Bob", character: "frog" }, testUrl);
    const cara = await post(`/api/lobbies/${host.code}/join`, { name: "Cara", character: "cat" }, testUrl);
    for (const identity of [host, bob, cara]) players.push(await connectPlayer(host.code, identity.playerId, testUrl));
    const settings = { ...players[0].state.settings, wordTopic: "Fehlerprobe" };
    const configured = waitForState(players[0].socket, (state) => state.settings.wordTopic === "Fehlerprobe");
    players[0].socket.emit("lobby:update-settings", settings);
    await configured;
    const waiting = players.map((player) => waitForState(player.socket, (state) => state.phase === "generating"));
    players[0].socket.emit("game:start");
    const states = await Promise.all(waiting);
    assert.ok(states.every((state) => state.deadline === null && state.word === null));
    const failed = players.map((player) => waitForState(player.socket, (state) => Boolean(state.wordGenerationError)));
    assert.ok((await Promise.all(failed)).every((state) => /Anfragelimit/.test(state.wordGenerationError)));
    players[1].socket.disconnect();
    players[1] = await connectPlayer(host.code, bob.playerId, testUrl);
    assert.match(players[1].state.wordGenerationError, /Anfragelimit/);
    const drawing = players.map((player) => waitForState(player.socket, (state) => state.phase === "drawing"));
    players[0].socket.emit("word:retry");
    const started = await Promise.all(drawing);
    assert.ok(started.every((state) => state.deadline > Date.now()));
    assert.ok(started.find((state) => state.me === state.drawerId).word);
    assert.ok(started.filter((state) => state.myRole === "good" && state.me !== state.drawerId).every((state) => state.word === null));
    players[1].socket.disconnect();
    players[1] = await connectPlayer(host.code, bob.playerId, testUrl);
    assert.equal(players[1].state.roundId, started[1].roundId);
    assert.equal(players[1].state.deadline, started[1].deadline);
  } finally {
    for (const player of players) player.socket.disconnect();
    child.kill("SIGTERM");
  }
});

test("solo test mode survives reconnect and is isolated from normal game actions", async () => {
  const testUrl = "http://127.0.0.1:3300";
  const child = spawn(process.execPath, ["src/server.js"], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: "3300", NODE_ENV: "test", DATABASE_URL: "" },
    stdio: "inherit"
  });
  let player;
  try {
    await waitForServer(child, testUrl);
    const identity = await post("/api/test-mode", { character: "fox" }, testUrl);
    player = await connectPlayer(identity.code, identity.playerId, testUrl);
    assert.equal(player.state.testMode, true);
    assert.equal(player.state.deadline, null);
    const join = await fetch(`${testUrl}/api/lobbies/${identity.code}/join`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Testspieler" })
    });
    assert.equal(join.ok, false);
    let updated = waitForState(player.socket, (state) => state.testOptions.constraintId === "symmetric");
    player.socket.emit("test:constraint", { id: "symmetric" });
    await updated;
    updated = waitForState(player.socket, (state) => state.activeAbilityEffects.some((effect) => effect.id === "fog"));
    player.socket.emit("test:ability", { id: "fog", enabled: true });
    await updated;
    player.socket.disconnect();
    player = await connectPlayer(identity.code, identity.playerId, testUrl);
    assert.equal(player.state.testOptions.constraintId, "symmetric");
    assert.equal(player.state.activeAbilityEffects[0].id, "fog");
    assert.equal(player.state.activeAbilityEffects[0].expiresAt, null);
    player.socket.removeAllListeners("error:message");
    const error = new Promise((resolve) => player.socket.once("error:message", resolve));
    player.socket.emit("drawing:finish");
    assert.match(await error, /keine Abgabe/);
    updated = waitForState(player.socket, (state) => state.roundId !== player.state.roundId);
    player.socket.emit("test:reset-drawing");
    assert.equal((await updated).phase, "drawing");
  } finally {
    player?.socket.disconnect();
    child.kill("SIGTERM");
  }
});
