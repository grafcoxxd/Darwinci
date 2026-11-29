const test = require("node:test");
const assert = require("node:assert/strict");
const game = require("../src/game");

function createReadyRoom() {
  const room = game.newRoom("Alice", "fox");
  game.addPlayer(room, "Bob", "frog");
  game.addPlayer(room, "Cara", "cat");
  game.addPlayer(room, "Dino", "ghost");
  return room;
}

function completeTestWord(room) {
  if (room.phase === "generating") {
    game.completeWordGeneration(room, room.game.wordGeneration.requestId, `Testwort ${room.game.usedWords.length + 1}`);
  }
}

function startReadyGame(room) {
  game.startGame(room);
  completeTestWord(room);
}

function startReadyRound(room) {
  game.startRound(room);
  completeTestWord(room);
}

function answerTurn(room, answer) {
  const active = room.players.filter((player) => player.alive && !player.sittingOut);
  const guessers = active.length === 1 ? active : active.filter((player) => player.id !== room.game.drawerId);
  for (const player of guessers) {
    game.submitGuess(room, player.id, answer, room.game.roundId);
  }
}

function finishReveal(room) {
  assert.equal(room.phase, "turnReveal");
  room.game.deadline = Date.now() - 1;
  assert.equal(game.advanceTimers(room), true);
  completeTestWord(room);
}

test("Gemini waits without a timer, ignores stale results and starts the clock after a word arrives", () => {
  const room = createReadyRoom();
  room.settings = game.sanitizeSettings({ ...room.settings, wordTopic: " Videospiele " });
  game.startGame(room);
  assert.equal(room.phase, "generating");
  assert.equal(room.game.deadline, null);
  assert.equal(room.settings.wordTopic, "Videospiele");
  const requestId = room.game.wordGeneration.requestId;
  assert.equal(game.completeWordGeneration(room, "outdated", "Fuchs"), false);
  assert.equal(game.publicState(room, room.hostId).word, null);
  assert.equal(game.completeWordGeneration(room, requestId, "Spielkonsole"), true);
  assert.equal(room.phase, "drawing");
  assert.ok(room.game.deadline > Date.now());
  assert.deepEqual(room.game.usedWords, ["Spielkonsole"]);
  assert.equal(game.completeWordGeneration(room, requestId, "Anderes Wort"), false);
});

test("recognizes spelling variants and keeps recent words for the next game in the same lobby", () => {
  const room = createReadyRoom();
  game.startGame(room);
  game.completeWordGeneration(room, room.game.wordGeneration.requestId, "Pacman");
  answerTurn(room, "Pac-Man");
  assert.equal(room.score, 1);
  game.resetToLobby(room);
  game.startGame(room);
  assert.deepEqual(room.recentWords, ["Pacman"]);
  assert.deepEqual(room.game.usedWords, []);
  game.completeWordGeneration(room, room.game.wordGeneration.requestId, "Straße");
  answerTurn(room, "Strasse");
  assert.equal(room.score, 1);
});

test("Gemini retry and a leaving drawer cannot apply an old word to a later turn", () => {
  const room = createReadyRoom();
  game.startGame(room);
  const firstId = room.game.wordGeneration.requestId;
  room.game.wordGeneration.error = "Fehler";
  game.retryWordGeneration(room);
  assert.notEqual(room.game.wordGeneration.requestId, firstId);
  assert.equal(game.completeWordGeneration(room, firstId, "Alter Begriff"), false);
  const secondId = room.game.wordGeneration.requestId;
  game.leaveRoom(room, room.game.drawerId);
  assert.notEqual(room.phase, "drawing");
  assert.equal(game.completeWordGeneration(room, secondId, "Alter Begriff"), false);
});

test("upgrades old word packs without interrupting an active drawing", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  room.version = 6;
  room.settings.wordPack = "custom";
  room.settings.customWords = "Alt";
  delete room.settings.wordTopic;
  const { word, roundId, deadline } = room.game;
  game.upgradeRoom(room);
  assert.equal(room.version, 7);
  assert.equal(room.settings.wordTopic, "");
  assert.equal(room.settings.wordPack, undefined);
  assert.equal(room.settings.customWords, undefined);
  assert.equal(room.phase, "drawing");
  assert.equal(room.game.word, word);
  assert.equal(room.game.roundId, roundId);
  assert.equal(room.game.deadline, deadline);
  answerTurn(room, "falsch");
  room.game.deadline = Date.now() - 1;
  game.advanceTimers(room);
  assert.equal(room.phase, "generating");
  assert.equal(room.game.word, null);
});

test("keeps a pending Gemini request and its topic when upgrading a saved room", () => {
  const room = createReadyRoom();
  room.settings.wordTopic = "Videospiele";
  game.startGame(room);
  room.version = 6;
  room.settings.wordPack = "gemini";
  const requestId = room.game.wordGeneration.requestId;
  game.upgradeRoom(room);
  assert.equal(room.settings.wordTopic, "Videospiele");
  assert.equal(room.phase, "generating");
  assert.equal(room.game.wordGeneration.requestId, requestId);
  assert.equal(game.completeWordGeneration(room, requestId, "Spielkonsole"), true);
});

test("hides secret role and target word from ordinary good players", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  const drawer = room.players.find((player) => player.id === room.game.drawerId);
  const viewer = room.players.find((player) => player.role === "good" && player.id !== drawer.id);
  const state = game.publicState(room, viewer.id);

  assert.equal(state.word, null);
  assert.equal(state.myRole, "good");
  assert.ok(state.players.every((player) => player.id === viewer.id || player.role === null));
  assert.equal(state.constraint, null);
});

test("shows target word to saboteurs and constraint only to drawer", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  const saboteur = room.players.find((player) => player.role === "saboteur");
  const drawer = room.players.find((player) => player.id === room.game.drawerId);
  const saboteurState = game.publicState(room, saboteur.id);
  const drawerState = game.publicState(room, drawer.id);

  assert.equal(saboteurState.word, room.game.word);
  assert.equal(drawerState.word, room.game.word);
  assert.equal(drawerState.constraint, room.game.constraint);
  assert.equal(
    saboteurState.constraint,
    saboteur.id === drawer.id ? room.game.constraint : null
  );
});

test("enforces drawing tool limits and rejects stale round marks", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  const constraint = {
    id: "test-limit",
    label: "Maximal 1 Linie",
    tools: ["line"],
    limits: { line: 1 }
  };
  room.game.constraint = constraint;
  const drawer = room.game.drawerId;
  const mark = {
    roundId: room.game.roundId,
    type: "line",
    color: "#151927",
    width: 4,
    from: { x: 0.1, y: 0.1 },
    to: { x: 0.8, y: 0.8 }
  };
  game.addDrawingItem(room, drawer, mark);
  assert.throws(() => game.addDrawingItem(room, drawer, mark), /Kontingent/);
  assert.throws(
    () => game.addDrawingItem(room, drawer, { ...mark, roundId: "old-round" }),
    /alten Runde/
  );
});

test("new rounds receive a new canvas identity and empty drawing", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  const firstRoundId = room.game.roundId;
  room.drawing.push({ type: "line", color: "#151927", width: 4 });

  game.finishDrawing(room);
  startReadyRound(room);

  assert.notEqual(room.game.roundId, firstRoundId);
  assert.equal(room.drawing.length, 0);
});

test("rejects disallowed tools and correction controls", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  room.game.constraint = {
    id: "strict-test",
    label: "Nur Linie, ohne Korrektur",
    tools: ["line"],
    allowClear: false,
    allowUndo: false
  };

  assert.throws(() => game.addDrawingItem(room, room.game.drawerId, {
    roundId: room.game.roundId,
    type: "ellipse",
    color: "#151927",
    width: 4,
    from: { x: 0.1, y: 0.1 },
    to: { x: 0.8, y: 0.8 }
  }), /nicht erlaubt/);
  assert.throws(
    () => game.clearDrawing(room, room.game.drawerId, room.game.roundId),
    /verboten/
  );
  assert.throws(
    () => game.undoDrawing(room, room.game.drawerId, room.game.roundId),
    /verboten/
  );
});

test("preserves complete long freehand strokes", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  room.game.constraint = {
    id: "pen-test",
    label: "Freihand",
    tools: ["pen"]
  };
  const points = Array.from({ length: 3000 }, (_, index) => ({
    x: 0.05 + (index % 1000) / 1000 * 0.9,
    y: 0.5 + Math.sin(index / 25) * 0.3
  }));
  game.addDrawingItem(room, room.game.drawerId, {
    roundId: room.game.roundId,
    type: "pen",
    color: "#151927",
    width: 12,
    points
  });

  const stored = room.drawing[0].points;
  assert.equal(stored.length, 3000);
  assert.deepEqual(stored[0], points[0]);
  assert.deepEqual(stored.at(-1), points.at(-1));
  assert.ok(stored.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y)));
});

test("creates mirrored live previews without changing the persisted drawing", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  room.game.constraint = {
    id: "live-preview",
    label: "Gespiegelt",
    tools: ["pen"],
    mirrorX: true
  };
  const before = room.drawing.length;
  const preview = game.createDrawingPreview({
    phase: "drawing",
    drawerId: room.game.drawerId,
    roundId: room.game.roundId,
    constraint: room.game.constraint,
    difficulty: room.settings.difficulty
  }, room.game.drawerId, {
    roundId: room.game.roundId,
    type: "pen",
    color: "#151927",
    width: 8,
    points: [{ x: 0.2, y: 0.3 }, { x: 0.4, y: 0.6 }]
  });

  assert.equal(room.drawing.length, before);
  assert.deepEqual(preview.points[0], { x: 0.8, y: 0.3 });
  assert.deepEqual(preview.points[1], { x: 0.6, y: 0.6 });
});

test("keeps normal live preview coordinates unchanged when mirror flag is absent", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  room.game.constraint = {
    id: "normal-preview",
    label: "Normal",
    tools: ["line"]
  };
  const preview = game.createDrawingPreview({
    phase: "drawing",
    drawerId: room.game.drawerId,
    roundId: room.game.roundId,
    constraint: room.game.constraint,
    difficulty: room.settings.difficulty,
    abilityEffects: []
  }, room.game.drawerId, {
    roundId: room.game.roundId,
    type: "line",
    color: "#151927",
    width: 4,
    from: { x: 0.2, y: 0.3 },
    to: { x: 0.4, y: 0.6 }
  });

  assert.deepEqual(preview.from, { x: 0.2, y: 0.3 });
  assert.deepEqual(preview.to, { x: 0.4, y: 0.6 });
});

test("preserves the live shape when tremor is active", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  room.game.constraint = { id: "shape-test", label: "Linien", tools: ["line"] };
  room.game.abilityEffects = [{
    id: "tremor",
    startedAt: Date.now() - 1800,
    expiresAt: room.game.deadline
  }];
  const state = {
    phase: "drawing",
    drawerId: room.game.drawerId,
    roundId: room.game.roundId,
    constraint: room.game.constraint,
    difficulty: room.settings.difficulty,
    abilityEffects: room.game.abilityEffects
  };
  const preview = game.createDrawingPreview(state, room.game.drawerId, {
    roundId: room.game.roundId,
    type: "line",
    color: "#151927",
    width: 4,
    from: { x: 0.2, y: 0.3 },
    to: { x: 0.4, y: 0.6 }
  });
  game.addDrawingItem(room, room.game.drawerId, preview, { preTransformed: true });

  assert.deepEqual(room.drawing[0].from, preview.from);
  assert.deepEqual(room.drawing[0].to, preview.to);
});

test("mirrored arcs retain the correct curvature direction", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  room.game.constraint = { tools: ["arc"], mirrorX: true };
  const input = {
    roundId: room.game.roundId, type: "arc", color: "#151927", width: 4, aspect: 1.2,
    from: { x: 0.2, y: 0.3 }, to: { x: 0.6, y: 0.3 }
  };
  const preview = game.createDrawingPreview({
    phase: room.phase, drawerId: room.game.drawerId, roundId: room.game.roundId,
    constraint: room.game.constraint, abilityEffects: []
  }, room.game.drawerId, input);
  assert.equal(preview.arcReversed, true);
  assert.equal(preview.aspect, 1.2);
  assert.equal(preview.from.x, 0.8);
  game.addDrawingItem(room, room.game.drawerId, preview, { preTransformed: true });
  assert.equal(room.drawing[0].arcReversed, true);
  assert.equal(room.drawing[0].aspect, 1.2);
});

test("keeps earlier freehand points fixed while tremor moves new points", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  room.game.constraint = { id: "pen-test", label: "Freihand", tools: ["pen"] };
  room.game.abilityEffects = [{
    id: "tremor",
    startedAt: Date.now() - 1000,
    expiresAt: room.game.deadline
  }];
  const state = {
    phase: "drawing",
    drawerId: room.game.drawerId,
    roundId: room.game.roundId,
    constraint: room.game.constraint,
    abilityEffects: room.game.abilityEffects
  };
  const points = Array.from({ length: 900 }, (_, id) => ({
    id, x: 0.2 + id / 3000, y: 0.4
  }));
  const input = { roundId: room.game.roundId, type: "pen", points };
  const cache = new Map();
  const first = game.createDrawingPreview(state, room.game.drawerId, input, cache);
  state.abilityEffects[0].startedAt -= 1500;
  const next = game.createDrawingPreview(state, room.game.drawerId, {
    ...input, points: [...points, { id: 900, x: 0.5, y: 0.4 }]
  }, cache);

  assert.deepEqual(next.points.slice(0, points.length), first.points);
  assert.ok(Math.abs((next.points.at(-1).x - 0.5) - (first.points[0].x - 0.2)) > 0.01);
  assert.equal(next.points.length, 901);
  game.addDrawingItem(room, room.game.drawerId, next, { preTransformed: true });
  assert.deepEqual(room.drawing[0].points, next.points);

  const compacted = game.createDrawingPreview(state, room.game.drawerId, {
    ...input, points: points.filter((_, index) => index % 2 === 0)
  }, cache);
  assert.deepEqual(compacted.points[10], first.points[20]);
  assert.equal(cache.size, 450);
});

test("tremor affects freehand but leaves shapes unchanged", (t) => {
  const room = createReadyRoom();
  startReadyGame(room);
  room.game.constraint = { id: "tremor-test", tools: ["pen", "line"] };
  let now = Date.now();
  const startedAt = now;
  room.game.abilityEffects = [{ id: "tremor", startedAt, expiresAt: now + 10000 }];
  t.mock.method(Date, "now", () => now);
  const state = {
    phase: "drawing",
    drawerId: room.game.drawerId,
    roundId: room.game.roundId,
    constraint: room.game.constraint,
    abilityEffects: room.game.abilityEffects
  };
  let penMax = 0;
  for (let elapsed = 50; elapsed <= 3500; elapsed += 50) {
    now = startedAt + elapsed;
    const common = { roundId: room.game.roundId, color: "#151927", width: 4 };
    const pen = game.createDrawingPreview(state, room.game.drawerId, {
      ...common, type: "pen", points: [{ x: 0.5, y: 0.5 }]
    }).points[0].x - 0.5;
    const shape = game.createDrawingPreview(state, room.game.drawerId, {
      ...common, type: "line", from: { x: 0.5, y: 0.5 }, to: { x: 0.7, y: 0.7 }
    });
    penMax = Math.max(penMax, pen);
    if (elapsed === 500) assert.ok(pen > 0.035 && pen < 0.04);
    assert.deepEqual(shape.from, { x: 0.5, y: 0.5 });
    assert.deepEqual(shape.to, { x: 0.7, y: 0.7 });
  }
  assert.ok(penMax > 0.045);
});

test("tremor remains unused until freehand is available", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  const agent = room.players.find((player) => player.role === "saboteur");
  agent.ability = "tremor";
  room.game.constraint = { tools: ["triangle", "arc"] };
  assert.equal(game.publicState(room, agent.id).myAbility.available, false);
  assert.throws(() => game.useAgentAbility(room, agent.id), /Freihand/);
  assert.equal(agent.abilityUsed, false);
  room.game.constraint = { tools: ["pen"] };
  assert.equal(game.publicState(room, agent.id).myAbility.available, true);
  game.useAgentAbility(room, agent.id);
  assert.equal(agent.abilityUsed, true);
});

test("mirror ability remains unused during symmetry and can be used in a later turn", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  const agent = room.players.find((player) => player.role === "saboteur");
  agent.ability = "mirror";
  room.game.constraint = { tools: ["pen", "fill"], symmetric: true };
  assert.equal(game.publicState(room, agent.id).myAbility.available, false);
  assert.throws(() => game.useAgentAbility(room, agent.id), /symmetrischen Zeichnen/);
  assert.equal(agent.abilityUsed, false);
  assert.equal(room.game.abilityEffects.length, 0);

  answerTurn(room, room.game.word);
  finishReveal(room);
  room.game.constraint = { tools: ["pen", "fill"] };
  assert.equal(agent.ability, "mirror");
  assert.equal(game.publicState(room, agent.id).myAbility.available, true);
  game.useAgentAbility(room, agent.id);
  assert.equal(agent.abilityUsed, true);
  assert.equal(room.game.abilityEffects[0].id, "mirror");
});

test("test mode prevents and removes mirror while symmetry is selected", () => {
  const room = game.newTestRoom("fox");
  game.setTestAbility(room, room.hostId, "mirror", true);
  game.setTestConstraint(room, room.hostId, "symmetric");
  assert.equal(room.game.abilityEffects.some((effect) => effect.id === "mirror"), false);
  assert.throws(() => game.setTestAbility(room, room.hostId, "mirror", true), /symmetrischen Zeichnen/);
  game.setTestConstraint(room, room.hostId, "symmetric-pen-hard");
  assert.throws(() => game.setTestAbility(room, room.hostId, "mirror", true), /symmetrischen Zeichnen/);
  game.setTestConstraint(room, room.hostId, "free");
  game.setTestAbility(room, room.hostId, "mirror", true);
  assert.equal(room.game.abilityEffects[0].id, "mirror");
});

test("enforces ink length and restores it when drawings are undone or cleared", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  room.game.constraint = { tools: ["pen"], inkLimit: 1 };
  const mark = {
    roundId: room.game.roundId, type: "pen", color: "#151927", width: 4,
    points: [{ x: 0.1, y: 0.5 }, { x: 0.8, y: 0.5 }]
  };
  game.addDrawingItem(room, room.game.drawerId, mark);
  assert.ok(Math.abs(game.remainingInk(room) - 0.3) < 1e-9);
  game.addDrawingItem(room, room.game.drawerId, mark);
  assert.ok(Math.abs(room.drawing[1].points.at(-1).x - 0.4) < 1e-9);
  assert.equal(game.remainingInk(room), 0);
  assert.throws(() => game.addDrawingItem(room, room.game.drawerId, mark), /Tintenvorrat/);
  game.undoDrawing(room, room.game.drawerId, room.game.roundId);
  assert.ok(Math.abs(game.remainingInk(room) - 0.3) < 1e-9);
  game.clearDrawing(room, room.game.drawerId, room.game.roundId);
  assert.equal(game.remainingInk(room), 1);
});

test("reclips cached preview points if the remaining ink changes", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  room.game.constraint = { tools: ["pen"], inkLimit: 1 };
  const state = {
    phase: room.phase, drawerId: room.game.drawerId, roundId: room.game.roundId,
    constraint: room.game.constraint, abilityEffects: [], inkRemaining: 1
  };
  const input = {
    roundId: room.game.roundId, type: "pen",
    points: [{ id: 0, x: 0.1, y: 0.5 }, { id: 1, x: 0.9, y: 0.5 }]
  };
  const cache = new Map();
  game.createDrawingPreview(state, room.game.drawerId, input, cache);
  state.inkRemaining = 0.2;
  const clipped = game.createDrawingPreview(state, room.game.drawerId, input, cache);
  assert.ok(Math.abs(clipped.points.at(-1).x - 0.3) < 1e-9);
  assert.equal(clipped.inkExhausted, true);
});

test("applies symmetric, dotted and thick drawing properties authoritatively", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  room.game.constraint = { tools: ["pen", "arc", "triangle"], symmetric: true, dotted: true, penWidth: 20 };
  const state = {
    phase: room.phase, drawerId: room.game.drawerId, roundId: room.game.roundId,
    constraint: room.game.constraint, abilityEffects: []
  };
  const pen = game.createDrawingPreview(state, room.game.drawerId, {
    roundId: room.game.roundId, type: "pen", width: 2,
    points: [{ x: 0.2, y: 0.3 }, { x: 0.4, y: 0.6 }]
  });
  assert.equal(pen.width, 20);
  assert.equal(pen.dotted, true);
  assert.equal(pen.symmetric, true);
  game.addDrawingItem(room, room.game.drawerId, pen, { preTransformed: true });
  assert.equal(room.drawing[0].symmetric, true);
  assert.equal(room.drawing[0].dotted, true);
  for (const type of ["arc", "triangle"]) {
    game.addDrawingItem(room, room.game.drawerId, {
      roundId: room.game.roundId, type, color: "#151927", width: 4,
      from: { x: 0.2, y: 0.3 }, to: { x: 0.6, y: 0.7 }
    });
    assert.equal(room.drawing.at(-1).symmetric, true);
    assert.equal(room.drawing.at(-1).width, 4);
  }
});

test("assigns an agent separate drawing and player abilities", () => {
  const room = game.newRoom("Alice", "fox");
  game.addPlayer(room, "Bob", "frog");
  startReadyGame(room);
  const agents = room.players.filter((player) => player.role === "saboteur");

  assert.equal(agents.length, 1);
  assert.ok(agents[0].ability);
  assert.equal(agents[0].abilityUsed, false);
  assert.equal(game.publicState(room, agents[0].id).myAbility.used, false);
  assert.ok(agents[0].playerAbility);
  assert.equal(agents[0].playerAbilityUsed, false);
  assert.equal(game.publicState(room, agents[0].id).myPlayerAbility.used, false);
});

test("validates player ability targets and keeps the effect private during drawing", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  const agent = room.players.find((player) => player.role === "saboteur");
  const targets = room.players.filter((player) => player.id !== agent.id && player.id !== room.game.drawerId);
  const target = targets[0];
  const other = room.players.find((player) => player.id !== target.id && player.id !== agent.id);
  agent.playerAbility = "player-fog";
  agent.ability = "heavy-ink";
  target.role = "saboteur";
  target.connected = false;
  assert.ok(game.publicState(room, agent.id).myPlayerAbility.targets.some((entry) => entry.id === target.id));
  assert.throws(() => game.usePlayerAbility(room, agent.id, agent.id, room.game.roundId), /aktiven Spieler/);
  assert.throws(() => game.usePlayerAbility(room, agent.id, room.game.drawerId, room.game.roundId), /aktiven Spieler/);
  assert.throws(() => game.usePlayerAbility(room, agent.id, target.id, "old"), /aktuellen Zeichenzugs/);
  assert.throws(() => game.usePlayerAbility(room, other.id, target.id, room.game.roundId), /aktive Agenten/);
  target.alive = false;
  assert.throws(() => game.usePlayerAbility(room, agent.id, target.id, room.game.roundId), /aktiven Spieler/);
  target.alive = true;
  target.sittingOut = true;
  assert.throws(() => game.usePlayerAbility(room, agent.id, target.id, room.game.roundId), /aktiven Spieler/);
  target.sittingOut = false;
  assert.equal(agent.playerAbilityUsed, false);
  game.usePlayerAbility(room, agent.id, target.id, room.game.roundId);
  assert.equal(agent.playerAbilityUsed, true);
  assert.equal(agent.abilityUsed, false);
  assert.throws(() => game.usePlayerAbility(room, agent.id, target.id, room.game.roundId), /bereits eingesetzt/);
  assert.equal(game.publicState(room, target.id).activeAbilityEffects[0].id, "player-fog");
  assert.equal(game.publicState(room, agent.id).activeAbilityEffects.length, 0);
  assert.equal(game.publicState(room, other.id).activeAbilityEffects.length, 0);
  assert.equal(game.publicState(room, other.id).myPlayerAbility, null);
  assert.equal(game.addPlayer(room, target.name, target.character), target.id);
  assert.equal(game.publicState(room, target.id).activeAbilityEffects[0].id, "player-fog");
  game.useAgentAbility(room, agent.id);
  assert.equal(agent.abilityUsed, true);
  assert.equal(game.publicState(room, target.id).activeAbilityEffects.some((effect) => effect.id === "player-fog"), true);
  answerTurn(room, "falsch");
  finishReveal(room);
  assert.equal(room.game.abilityEffects.length, 0);
  assert.equal(agent.playerAbilityUsed, true);
});

test("player abilities wait for an eligible target and renew only at the next round", () => {
  const room = game.newRoom("Alice", "fox");
  game.addPlayer(room, "Bob", "frog");
  startReadyGame(room);
  const agent = room.players.find((player) => player.role === "saboteur");
  const other = room.players.find((player) => player.id !== agent.id);
  room.game.drawerId = other.id;
  assert.equal(game.publicState(room, agent.id).myPlayerAbility.targets.length, 0);
  assert.throws(() => game.usePlayerAbility(room, agent.id, other.id, room.game.roundId), /aktiven Spieler/);
  assert.equal(agent.playerAbilityUsed, false);
  room.game.drawerId = agent.id;
  const previous = agent.playerAbility;
  game.usePlayerAbility(room, agent.id, other.id, room.game.roundId);
  assert.equal(agent.playerAbilityUsed, true);
  startReadyRound(room);
  assert.equal(agent.playerAbilityUsed, false);
  assert.notEqual(agent.playerAbility, previous);
});

test("upgrades ongoing version 2 games with a separate player ability only once", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  room.version = 2;
  const agent = room.players.find((player) => player.role === "saboteur");
  delete agent.playerAbility;
  delete agent.playerAbilityUsed;
  agent.abilityUsed = true;
  game.upgradeRoom(room);
  assert.equal(room.version, 7);
  assert.ok(agent.playerAbility);
  assert.equal(agent.abilityUsed, true);
  agent.playerAbilityUsed = true;
  const ability = agent.playerAbility;
  game.upgradeRoom(room);
  assert.equal(agent.playerAbility, ability);
  assert.equal(agent.playerAbilityUsed, true);
});

test("agent abilities can only be used once and may freeze the drawer", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  const agent = room.players.find((player) => player.role === "saboteur");
  agent.ability = "freeze";

  game.useAgentAbility(room, agent.id);
  assert.equal(agent.abilityUsed, true);
  assert.equal(room.game.abilityEffects.some((effect) => effect.id === "freeze"), true);
  assert.throws(() => game.useAgentAbility(room, agent.id), /bereits/);
  assert.throws(() => game.addDrawingItem(room, room.game.drawerId, {
    roundId: room.game.roundId,
    type: room.game.constraint.tools[0],
    color: "#151927",
    width: 4,
    points: [{ x: 0.1, y: 0.1 }],
    from: { x: 0.1, y: 0.1 },
    to: { x: 0.5, y: 0.5 }
  }), /blockiert/);
});

test("drawer tunnel vision is a separate single-use drawing ability", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  const agent = room.players.find((player) => player.role === "saboteur");
  agent.ability = "drawer-tunnel-vision";
  assert.equal(game.publicState(room, agent.id).myAbility.name, "Tunnelblick");
  const originalPlayerAbility = agent.playerAbility;
  game.useAgentAbility(room, agent.id);
  assert.equal(agent.abilityUsed, true);
  assert.equal(agent.playerAbility, originalPlayerAbility);
  assert.equal(agent.playerAbilityUsed, false);
  assert.equal(room.game.abilityEffects[0].id, "drawer-tunnel-vision");
  assert.equal(room.game.abilityEffects[0].expiresAt, room.game.deadline);
  assert.throws(() => game.useAgentAbility(room, agent.id), /bereits/);
  answerTurn(room, "falsch");
  finishReveal(room);
  assert.equal(room.game.abilityEffects.length, 0);
});

test("time thief removes 20 seconds but leaves at least three seconds", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  const agent = room.players.find((player) => player.role === "saboteur");
  agent.ability = "time-thief";
  const now = Date.now;
  try {
    Date.now = () => 100_000;
    room.game.deadline = 160_000;
    game.useAgentAbility(room, agent.id);
    assert.equal(room.game.deadline, 140_000);
    assert.match(game.publicState(room, agent.id).myAbility.description, /20 Sekunden/);
    agent.abilityUsed = false;
    room.game.deadline = 110_000;
    game.useAgentAbility(room, agent.id);
    assert.equal(room.game.deadline, 103_000);
  } finally {
    Date.now = now;
  }
});

test("solo test mode exposes real constraints and toggleable untimed effects", () => {
  const room = game.newTestRoom("fox");
  const host = room.hostId;
  let state = game.publicState(room, host);
  assert.equal(state.testMode, true);
  assert.equal(state.deadline, null);
  assert.equal(game.advanceTimers(room), false);
  assert.ok(state.constraint.tools.includes("arc"));
  assert.ok(state.constraint.tools.includes("fill"));
  assert.equal(state.testOptions.abilities.some((ability) => ability.id === "time-thief"), false);
  assert.ok(state.testOptions.abilities.some((ability) => ability.id === "drawer-tunnel-vision"));
  game.setTestAbility(room, host, "drawer-tunnel-vision", true);
  assert.ok(game.publicState(room, host).activeAbilityEffects.some((effect) => effect.id === "drawer-tunnel-vision"));
  game.setTestAbility(room, host, "drawer-tunnel-vision", false);
  for (const id of ["player-fog", "tunnel-vision", "blurred-vision", "pixel-vision", "flicker-vision"]) {
    assert.ok(state.testOptions.abilities.some((ability) => ability.id === id));
    game.setTestAbility(room, host, id, true);
    assert.ok(game.publicState(room, host).activeAbilityEffects.some((effect) => effect.id === id));
    game.setTestAbility(room, host, id, false);
  }
  assert.throws(() => game.addPlayer(room, "Anderer", "cat"), /nur für eine Person/);
  assert.throws(() => game.setTestAbility(room, host, "time-thief", true), /Unbekannte/);
  assert.throws(() => game.setTestConstraint(room, host, "missing"), /Unbekannte/);
  assert.throws(() => game.setTestAbility(createReadyRoom(), host, "fog", true), /Testmodus/);

  game.setTestConstraint(room, host, "no-fill");
  assert.equal(game.publicState(room, host).constraint.tools.includes("fill"), false);
  game.setTestAbility(room, host, "geometry", true);
  state = game.publicState(room, host);
  assert.equal(state.constraint.tools.includes("pen"), false);
  assert.equal(state.constraint.tools.includes("fill"), false);
  assert.equal(state.activeAbilityEffects[0].expiresAt, null);
  assert.ok(Object.values(state.constraint.limits).reduce((a, b) => a + b, 0) >= 5);
  game.setTestAbility(room, host, "geometry", false);
  assert.deepEqual(game.publicState(room, host).constraint.tools, ["pen"]);
  game.setTestAbility(room, host, "tremor", true);
  game.addDrawingItem(room, host, {
    type: "pen", roundId: room.game.roundId, points: [{ x: 0.3, y: 0.4 }]
  });
  assert.equal(room.drawing.length, 1);
  const oldRound = room.game.roundId;
  game.resetTestDrawing(room, host);
  assert.equal(room.drawing.length, 0);
  assert.notEqual(room.game.roundId, oldRound);
  assert.equal(game.publicState(room, host).activeAbilityEffects[0].id, "tremor");
});

test("test mode exposes individual restrictions separately from legacy presets", () => {
  const room = game.newTestRoom("fox");
  const options = game.publicState(room, room.hostId).testOptions.constraints.find((group) => group.difficulty === "individual").options;
  assert.ok(options.some((item) => item.id === "individual-no-clear"));
  game.setTestConstraint(room, room.hostId, "individual-no-clear");
  assert.equal(room.game.constraint.allowClear, false);
  assert.notEqual(room.game.constraint.allowUndo, false);
  assert.ok(room.game.constraint.tools.includes("fill"));
  game.setTestConstraint(room, room.hostId, "individual-one-stroke");
  assert.equal(room.game.constraint.limits.pen, 1);
  assert.ok(room.game.constraint.tools.includes("fill"));
});

test("geometry ability replaces pen with randomly distributed limited shapes and preserves fill", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  room.game.constraint = { tools: ["pen", "fill"] };
  room.settings.geometryShapeMin = 5;
  room.settings.geometryShapeMax = 5;
  const agent = room.players.find((player) => player.role === "saboteur");
  agent.ability = "geometry";
  game.useAgentAbility(room, agent.id);
  const state = game.publicState(room, room.game.drawerId);
  assert.equal(Object.values(state.constraint.limits).reduce((sum, count) => sum + count, 0), 5);
  assert.equal(state.constraint.tools.includes("pen"), false);
  assert.equal(state.constraint.tools.includes("fill"), true);
  assert.throws(() => game.addDrawingItem(room, room.game.drawerId, {
    roundId: room.game.roundId, type: "pen", points: [{ x: 0.1, y: 0.1 }]
  }), /nicht erlaubt/);
  const fill = { roundId: room.game.roundId, type: "fill", color: "#ef4444", from: { x: 0.2, y: 0.2 } };
  game.addDrawingItem(room, room.game.drawerId, fill);
  const [tool, count] = Object.entries(state.constraint.limits).find(([, limit]) => limit > 0);
  const shape = { roundId: room.game.roundId, type: tool, from: { x: 0.1, y: 0.1 }, to: { x: 0.5, y: 0.5 } };
  for (let i = 0; i < count; i += 1) game.addDrawingItem(room, room.game.drawerId, shape);
  assert.throws(() => game.addDrawingItem(room, room.game.drawerId, shape), /Kontingent/);
  game.undoDrawing(room, room.game.drawerId, room.game.roundId);
  game.addDrawingItem(room, room.game.drawerId, shape);
  assert.equal(room.drawing[0].type, "fill");
});

test("geometry ability uses configured range and respects fill prohibition", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  const agent = room.players.find((player) => player.role === "saboteur");
  room.settings.geometryShapeMin = 8;
  room.settings.geometryShapeMax = 12;
  for (let i = 0; i < 20; i += 1) {
    room.game.constraint = { tools: ["pen"] };
    room.game.abilityEffects = [];
    agent.ability = "geometry";
    agent.abilityUsed = false;
    game.useAgentAbility(room, agent.id);
    const state = game.publicState(room, room.game.drawerId);
    const total = Object.values(state.constraint.limits).reduce((sum, count) => sum + count, 0);
    assert.ok(total >= 8 && total <= 12);
    assert.equal(state.constraint.tools.includes("fill"), false);
    assert.throws(() => game.addDrawingItem(room, room.game.drawerId, {
      roundId: room.game.roundId, type: "fill", from: { x: 0.2, y: 0.2 }
    }), /nicht erlaubt/);
  }
  assert.equal(game.sanitizeSettings({ geometryShapeMin: 7, geometryShapeMax: 7 }).geometryShapeMax, 7);
  assert.equal(game.sanitizeSettings().geometryShapeMin, 5);
  assert.equal(game.sanitizeSettings().geometryShapeMax, 12);
});

test("fill stores a transformed seed, respects restrictions and can be undone", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  room.game.constraint = { tools: ["pen", "fill"], symmetric: true, mirrorX: true };
  const fill = {
    roundId: room.game.roundId, type: "fill", color: "#ef4444", from: { x: 0.2, y: 0.4 }
  };
  game.addDrawingItem(room, room.game.drawerId, fill);
  assert.deepEqual(room.drawing[0].from, { x: 0.8, y: 0.4 });
  assert.equal(room.drawing[0].symmetric, true);
  assert.equal(game.publicState(room, room.game.drawerId).drawing[0].type, "fill");
  game.undoDrawing(room, room.game.drawerId, room.game.roundId);
  assert.equal(room.drawing.length, 0);
  game.addDrawingItem(room, room.game.drawerId, { ...fill, from: { x: 1, y: 0 } });
  assert.deepEqual(room.drawing[0].from, { x: 0, y: 0 });
  room.game.constraint.tools = ["pen"];
  assert.throws(() => game.addDrawingItem(room, room.game.drawerId, fill), /nicht erlaubt/);
});

test("never assigns multi-lift stroke restrictions", () => {
  const room = createReadyRoom();
  room.settings.difficulty = "hard";
  for (let index = 0; index < 30; index += 1) {
    startReadyRound(room);
    if (room.game.constraint.tools.includes("pen")) {
      const limit = room.game.constraint.limits?.pen;
      assert.ok(limit === undefined || limit === 1);
    }
  }
});

test("chooses distinct restrictions from the same pool for each difficulty and respects configured ranges", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  const defaults = { easy: [1, 3], medium: [2, 4], hard: [3, 5] };
  for (const [difficulty, [min, max]] of Object.entries(defaults)) {
    room.settings.difficulty = difficulty;
    for (let index = 0; index < 30; index += 1) {
      startReadyRound(room);
      const selected = room.game.constraint.selected;
      assert.ok(selected.length >= min && selected.length <= max);
      assert.equal(new Set(selected.map((item) => item.id)).size, selected.length);
    }
    room.settings[`${difficulty}ConstraintMin`] = 11;
    room.settings[`${difficulty}ConstraintMax`] = 11;
    startReadyRound(room);
    const constraint = room.game.constraint;
    assert.equal(constraint.selected.length, 11);
    assert.deepEqual(constraint.tools, ["pen"]);
    assert.equal(constraint.limits.pen, 1);
    assert.equal(constraint.fixedColor, "#151927");
    for (const effect of ["singleColor", "hideExisting", "symmetric", "dotted"]) assert.equal(constraint[effect], true);
    assert.equal(constraint.allowClear, false);
    assert.equal(constraint.allowUndo, false);
    assert.equal(constraint.penWidth, 20);
    assert.ok([2.5, 4].includes(constraint.inkLimit));
  }
});

test("preserves individual difficulty ranges and upgrades older saved rooms", () => {
  const room = createReadyRoom();
  room.settings = game.sanitizeSettings({ ...room.settings, easyConstraintMin: 4, easyConstraintMax: 6,
    mediumConstraintMin: 0, mediumConstraintMax: 99, hardConstraintMin: 8, hardConstraintMax: 2 }, room.settings);
  assert.deepEqual([room.settings.easyConstraintMin, room.settings.easyConstraintMax], [4, 6]);
  assert.deepEqual([room.settings.mediumConstraintMin, room.settings.mediumConstraintMax], [1, 11]);
  assert.deepEqual([room.settings.hardConstraintMin, room.settings.hardConstraintMax], [8, 8]);
  assert.equal(game.sanitizeSettings({ difficulty: "easy" }, room.settings).easyConstraintMax, 6);
  room.version = 4;
  delete room.settings.mediumConstraintMin;
  delete room.settings.mediumConstraintMax;
  game.upgradeRoom(room);
  assert.deepEqual([room.settings.mediumConstraintMin, room.settings.mediumConstraintMax], [2, 4]);
  assert.deepEqual([room.settings.easyConstraintMin, room.settings.easyConstraintMax], [4, 6]);
  assert.equal(room.version, 7);
});

test("announces the selected character for sit-outs but not for tied votes", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  room.settings.eliminationMode = "sitout";
  room.phase = "voting";
  const [a, b, c, d] = room.players;
  game.castVote(room, a.id, b.id);
  game.castVote(room, c.id, b.id);
  game.castVote(room, b.id, a.id);
  game.castVote(room, d.id, a.id);
  game.resolveVoting(room);
  assert.equal(room.game.lastResult.tie, true);
  assert.equal(room.game.lastResult.ejectionAnnounceUntil, null);
  room.phase = "voting";
  room.game.votes = {};
  game.castVote(room, a.id, b.id);
  game.castVote(room, c.id, b.id);
  game.castVote(room, d.id, b.id);
  game.resolveVoting(room);
  const result = game.publicState(room, a.id).lastResult;
  assert.equal(result.ejectedName, b.name);
  assert.equal(result.ejectedCharacter.id, b.character);
  assert.equal(result.ejectionMode, "sitout");
  assert.ok(result.ejectionAnnounceUntil > Date.now());
  assert.equal(b.alive, true);
  assert.equal(b.sittingOut, true);
});

test("publishes each vote immediately and ends only after all active players vote", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  room.phase = "voting";
  room.game.deadline = Date.now() + 60_000;
  const [a, b, c, d] = room.players;
  game.castVote(room, a.id, b.id);
  assert.equal(room.phase, "voting");
  assert.deepEqual(game.publicState(room, c.id).votes, { [a.id]: b.id });
  assert.throws(() => game.castVote(room, a.id, game.SKIP_VOTE), /bereits abgegeben/);
  assert.throws(() => game.castVote(room, b.id, b.id), /selbst/);
  assert.throws(() => game.castVote(room, b.id, "unbekannt"), /Ungültige Stimme/);
  game.castVote(room, b.id, game.SKIP_VOTE);
  game.castVote(room, c.id, game.SKIP_VOTE);
  assert.equal(room.phase, "voting");
  game.castVote(room, d.id, a.id);
  assert.equal(room.game.lastResult.voteOutcome, "skipped");
  assert.equal(room.game.lastResult.ejectedId, null);
  assert.deepEqual(game.publicState(room, d.id).lastResult.voteChoices, {
    [a.id]: b.id, [b.id]: game.SKIP_VOTE, [c.id]: game.SKIP_VOTE, [d.id]: a.id
  });
});

test("skip wins a tie for the highest total, while a player wins with more votes than skip", () => {
  for (const [choices, expected] of [
    [["skip", "skip", "a", "a"], "skipped"],
    [["skip", "a", "a", "a"], "ejected"],
    [["b", "a", "a", "b"], "tie"],
    [["skip", "a", "b", "c"], "skipped"]
  ]) {
    const room = createReadyRoom();
    startReadyGame(room);
    room.phase = "voting";
    room.game.deadline = Date.now() + 60_000;
    const [a, b, c, d] = room.players;
    const targets = { a: a.id, b: b.id, c: c.id, skip: game.SKIP_VOTE };
    [a, b, c, d].forEach((player, index) => game.castVote(room, player.id, targets[choices[index]]));
    assert.equal(room.game.lastResult.voteOutcome, expected);
    assert.equal(room.game.lastResult.ejectedId, expected === "ejected" ? a.id : null);
  }
});

test("expires voting at 60 seconds, rejects late votes and preserves submitted votes", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  room.phase = "turnReveal";
  room.game.cycleIndex = room.game.cyclePlayerIds.length;
  const now = Date.now;
  try {
    Date.now = () => 100_000;
    room.game.deadline = 100_000;
    assert.equal(game.advanceTimers(room), true);
    assert.equal(room.phase, "voting");
    assert.equal(room.game.deadline, 160_000);
    const [a, b, c] = room.players;
    game.castVote(room, a.id, game.SKIP_VOTE);
    game.castVote(room, b.id, c.id);
    Date.now = () => 159_999;
    assert.equal(game.advanceTimers(room), false);
    Date.now = () => 160_000;
    assert.throws(() => game.castVote(room, c.id, b.id), /abgelaufen/);
    assert.equal(game.advanceTimers(room), true);
    assert.equal(room.game.lastResult.voteOutcome, "skipped");
    assert.equal(room.game.lastResult.ejectedId, null);
  } finally { Date.now = now; }
});

test("keeps a solo voting phase open for a skip vote and handles a timeout without votes", () => {
  const room = game.newRoom("Solo", "fox");
  startReadyGame(room);
  room.phase = "turnReveal";
  room.game.cycleIndex = room.game.cyclePlayerIds.length;
  room.game.deadline = Date.now() - 1;
  game.advanceTimers(room);
  assert.equal(room.phase, "voting");
  room.game.deadline = Date.now() - 1;
  game.advanceTimers(room);
  assert.equal(room.game.lastResult.voteOutcome, "noVotes");
  assert.equal(room.game.lastResult.ejectedId, null);
});

test("finishes voting when an unvoted player leaves and remaining voters have voted", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  const [a, b, c, d] = room.players;
  room.players.forEach((player) => { player.role = "good"; });
  c.role = "saboteur";
  room.phase = "voting";
  room.game.deadline = Date.now() + 60_000;
  for (const player of [a, b, c]) game.castVote(room, player.id, game.SKIP_VOTE);
  assert.equal(room.phase, "voting");
  game.leaveRoom(room, d.id);
  assert.equal(room.phase, "result");
  assert.equal(room.game.lastResult.voteOutcome, "skipped");
});

test("upgrades an ongoing old vote to a 60-second deadline without losing votes", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  room.version = 5;
  room.phase = "voting";
  room.game.voteStartedAt = 100_000;
  room.game.deadline = 190_000;
  room.game.votes = { [room.players[0].id]: room.players[1].id };
  game.upgradeRoom(room);
  assert.equal(room.version, 7);
  assert.equal(room.game.deadline, 160_000);
  assert.equal(room.game.votes[room.players[0].id], room.players[1].id);
});

test("records the vote result and reveals game roles at game over", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  while (room.phase === "drawing") {
    answerTurn(room, "falsch");
    finishReveal(room);
  }
  assert.equal(room.phase, "voting");

  const saboteur = room.players.find((player) => player.role === "saboteur");
  for (const voter of room.players) {
    const target = voter.id === saboteur.id
      ? room.players.find((player) => player.id !== voter.id).id
      : saboteur.id;
    game.castVote(room, voter.id, target);
  }
  game.resolveVoting(room);

  assert.equal(room.game.lastResult.correct, false);
  assert.equal(room.game.lastResult.ejectedId, saboteur.id);
  assert.equal(room.phase, "gameover");
  assert.equal(room.game.lastResult.winner, "good");
  assert.ok(game.publicState(room, room.players[0].id).players.every((player) => player.role));
  assert.equal(room.game.lastResult.cycleResults.length, 4);
});

test("waits for every active player to finish a drawing before voting", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  const drawings = new Set();
  while (room.phase === "drawing") {
    drawings.add(room.game.drawerId);
    answerTurn(room, "falsch");
    finishReveal(room);
    if (room.phase === "voting") break;
    assert.equal(room.phase, "drawing");
  }

  assert.equal(drawings.size, 4);
  assert.equal(room.game.cycleResults.length, 4);
  assert.equal(room.phase, "voting");
});

test("keeps individual answers private until everyone has answered, then scores only unanimous correct answers", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  const [first, second, third] = room.players.filter((player) => player.id !== room.game.drawerId);
  const roundId = room.game.roundId;
  const word = room.game.word;
  assert.ok(room.game.deadline > Date.now());
  assert.throws(() => game.submitGuess(room, room.game.drawerId, word, roundId), /keine Lösung/);
  assert.throws(() => game.submitGuess(room, "unknown", word, roundId), /keine Lösung/);
  assert.throws(() => game.submitGuess(room, first.id, word, "old"), /keine Lösung/);
  game.submitGuess(room, first.id, "eine geheime Antwort", roundId);
  assert.throws(() => game.submitGuess(room, first.id, word, roundId), /bereits abgegeben/);
  const ownState = game.publicState(room, first.id);
  const otherState = game.publicState(room, second.id);
  assert.equal(ownState.myGuess, "eine geheime Antwort");
  assert.equal(otherState.myGuess, null);
  assert.equal(JSON.stringify(otherState).includes("eine geheime Antwort"), false);
  assert.equal(otherState.guessesCast, 1);
  assert.equal(game.advanceTimers(room), false);
  game.submitGuess(room, second.id, word, roundId);
  assert.equal(room.phase, "drawing");
  game.submitGuess(room, third.id, word, roundId);
  assert.equal(room.phase, "turnReveal");
  assert.equal(room.score, 0);
  const revealed = game.publicState(room, second.id).cycleProgress.results[0];
  assert.equal(revealed.word, word);
  assert.deepEqual(revealed.answers.map((answer) => answer.guess), ["eine geheime Antwort", word, word]);
  assert.equal(revealed.correct, false);

  finishReveal(room);
  answerTurn(room, room.game.word.toUpperCase());
  assert.equal(room.score, 1);
  assert.equal(room.game.cycleResults[1].correct, true);
});

test("immediately ends the game at the target, with all final answers revealed", () => {
  const room = createReadyRoom();
  room.settings.targetScore = 1;
  room.settings.targetScoreCustom = true;
  startReadyGame(room);
  answerTurn(room, room.game.word);
  assert.equal(room.phase, "gameover");
  assert.equal(room.game.lastResult.winner, "good");
  assert.equal(room.game.deadline, null);
  assert.equal(game.publicState(room, room.hostId).pendingReveal[0].answers.length, 3);
  assert.equal(room.score, 1);
});

test("waits during drawing for disconnected players and resumes their saved answers", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  const guesser = room.players.find((player) => player.id !== room.game.drawerId);
  guesser.connected = false;
  for (const player of room.players.filter((player) => player.id !== room.game.drawerId && player.id !== guesser.id)) {
    game.submitGuess(room, player.id, room.game.word, room.game.roundId);
  }
  assert.equal(room.phase, "drawing");
  assert.equal(game.addPlayer(room, guesser.name, guesser.character), guesser.id);
  game.submitGuess(room, guesser.id, room.game.word, room.game.roundId);
  assert.equal(room.phase, "turnReveal");
});

test("ends at the drawing deadline, rejecting late answers and marking missing answers incorrect", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  const [first, second] = room.players.filter((player) => player.id !== room.game.drawerId);
  game.submitGuess(room, first.id, room.game.word, room.game.roundId);
  room.game.deadline = Date.now() - 1;
  assert.throws(() => game.submitGuess(room, second.id, room.game.word, room.game.roundId), /abgelaufen/);
  assert.equal(game.advanceTimers(room), true);
  assert.equal(room.phase, "turnReveal");
  assert.equal(room.score, 0);
  const answers = room.game.cycleResults[0].answers;
  assert.equal(answers.find((answer) => answer.playerId === first.id).correct, true);
  assert.equal(answers.find((answer) => answer.playerId === second.id).guess, "Keine Antwort");
  assert.equal(answers.find((answer) => answer.playerId === second.id).correct, false);
});

test("does not commit an unfinished preview that exceeds the current stroke limit or ink supply", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  room.game.constraint = { tools: ["pen"], limits: { pen: 1 }, inkLimit: 1 };
  const preview = { type: "pen", color: "#151927", width: 4, roundId: room.game.roundId,
    points: [{ x: 0.1, y: 0.1 }, { x: 0.5, y: 0.1 }], inkLength: 0.4 };
  assert.equal(game.commitDrawingPreview(room, preview), true);
  assert.equal(game.commitDrawingPreview(room, preview), false);
  room.game.constraint.limits.pen = 2;
  assert.equal(game.commitDrawingPreview(room, { ...preview, inkLength: 0.7 }), false);
  assert.equal(room.drawing.length, 1);
});

test("resumes legacy guessing with existing answers and a new drawing deadline", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  const [first, second] = room.players.filter((player) => player.id !== room.game.drawerId);
  room.version = 3;
  room.phase = "guessing";
  room.game.deadline = null;
  room.game.guesses[first.id] = "Hund";
  const before = Date.now();
  game.upgradeRoom(room);
  assert.equal(room.phase, "drawing");
  assert.ok(room.game.deadline >= before + room.settings.drawTime * 1000);
  assert.equal(game.publicState(room, first.id).myGuess, "Hund");
  assert.equal(game.publicState(room, second.id).guessesCast, 1);
});

test("finishes waiting when an unanswered player explicitly leaves", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  const active = room.players.filter((player) => player.id !== room.game.drawerId);
  room.players.forEach((player) => { player.role = "good"; });
  room.players.find((player) => player.id === room.game.drawerId).role = "saboteur";
  game.submitGuess(room, active[0].id, room.game.word, room.game.roundId);
  game.submitGuess(room, active[1].id, room.game.word, room.game.roundId);
  game.leaveRoom(room, active[2].id);
  assert.equal(room.phase, "turnReveal");
  assert.equal(room.score, 1);
  assert.equal(room.settings.targetScore, 4);
});

test("upgrades persisted legacy rooms without double scoring", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  room.version = 1;
  room.settings.revealTiming = "end";
  room.game.cycleResults = [{ drawerId: room.game.drawerId, roundId: "old", word: "Hund", guess: "Hund", correct: true }];
  room.game.cycleIndex = 1;
  room.phase = "guessing";
  room.game.deadline = Date.now() + 1000;
  game.upgradeRoom(room);
  assert.equal(room.score, 1);
  assert.equal(room.game.pendingReveal[0].answers[0].guess, "Hund");
  assert.equal(room.phase, "drawing");
  assert.ok(room.game.deadline > Date.now());
  assert.equal(room.settings.revealTiming, undefined);
  game.upgradeRoom(room);
  assert.equal(room.score, 1);

  room.version = 1;
  room.phase = "result";
  game.upgradeRoom(room);
  assert.equal(room.score, 1);
});

test("agent ability remains consumed during the next draw and renews after voting", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  const agent = room.players.find((player) => player.role === "saboteur");
  agent.ability = "heavy-ink";
  game.useAgentAbility(room, agent.id);
  const previousAbility = agent.ability;
  assert.equal(agent.abilityUsed, true);

  answerTurn(room, room.game.word);
  assert.equal(agent.ability, previousAbility);
  assert.equal(agent.abilityUsed, true);
  finishReveal(room);
  assert.equal(agent.ability, previousAbility);
  assert.equal(agent.abilityUsed, true);
  assert.equal(room.game.abilityEffects.length, 0);

  while (room.phase === "drawing") {
    answerTurn(room, "falsch");
    finishReveal(room);
  }
  const voters = room.players;
  game.castVote(room, voters[0].id, voters[1].id);
  game.castVote(room, voters[1].id, voters[0].id);
  game.castVote(room, voters[2].id, voters[3].id);
  game.castVote(room, voters[3].id, voters[2].id);
  game.resolveVoting(room);
  if (room.phase === "result") startReadyRound(room);
  assert.equal(agent.abilityUsed, false);
  assert.notEqual(agent.ability, previousAbility);
});

test("freeze blocks only one second out of every five", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  room.game.abilityEffects = [{
    id: "freeze",
    startedAt: 10_000,
    expiresAt: 25_000
  }];
  const state = {
    phase: "drawing",
    drawerId: room.game.drawerId,
    roundId: room.game.roundId,
    constraint: room.game.constraint,
    difficulty: room.settings.difficulty,
    inkRemaining: game.remainingInk(room),
    abilityEffects: room.game.abilityEffects
  };

  const originalNow = Date.now;
  try {
    Date.now = () => 10_500;
    assert.throws(() => game.createDrawingPreview(state, state.drawerId, {
      roundId: state.roundId, type: state.constraint.tools[0], width: 4, color: "#151927",
      points: [{ x: 0.1, y: 0.1 }], from: { x: 0.1, y: 0.1 }, to: { x: 0.5, y: 0.5 }
    }), /blockiert/);
    Date.now = () => 11_500;
    assert.doesNotThrow(() => game.createDrawingPreview(state, state.drawerId, {
      roundId: state.roundId, type: state.constraint.tools[0], width: 4, color: "#151927",
      points: [{ x: 0.1, y: 0.1 }], from: { x: 0.1, y: 0.1 }, to: { x: 0.5, y: 0.5 }
    }));
  } finally {
    Date.now = originalNow;
  }
});

test("constrains lobby settings to supported values", () => {
  const settings = game.sanitizeSettings({
    saboteurCount: 100,
    drawTime: 7,
    difficulty: "impossible",
    targetScore: -5,
    maxRounds: 1000
  });

  assert.equal(settings.saboteurCount, 3);
  assert.equal(settings.drawTime, 60);
  assert.equal(settings.difficulty, "medium");
  assert.equal(settings.maxRounds, 30);
});

test("scales the automatic target score with lobby size", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  assert.equal(game.publicState(room, room.players[0].id).targetScore, 4);

  game.resetToLobby(room);
  for (let index = 0; index < 4; index += 1) game.addPlayer(room, `Extra ${index}`, "fox");
  startReadyGame(room);
  assert.equal(game.publicState(room, room.players[0].id).targetScore, 6);
});

test("lets lobby players leave and transfers host ownership", () => {
  const room = createReadyRoom();
  const oldHost = room.hostId;
  const nextHost = room.players[1].id;
  game.leaveRoom(room, oldHost);

  assert.equal(room.hostId, nextHost);
  assert.ok(room.players.every((player) => player.id !== oldHost));
});

test("allows leaving an active game and transfers host ownership", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  const nextHost = room.players[1].id;
  game.leaveRoom(room, room.hostId);

  assert.equal(room.hostId, nextHost);
  assert.equal(room.players.length, 3);
});

test("keeps the target score fixed and score visible during play", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  assert.equal(room.settings.targetScore, 4);
  room.players[3].alive = false;

  const state = game.publicState(room, room.players[0].id);
  assert.equal(state.targetScore, 4);
  assert.equal(state.score, 0);
});

test("allows the host to configure a custom target score", () => {
  const room = createReadyRoom();
  room.settings = game.sanitizeSettings({
    ...room.settings,
    targetScore: 7
  }, room.settings);

  assert.equal(room.settings.targetScore, 7);
  assert.equal(room.settings.targetScoreCustom, true);
  game.addPlayer(room, "Ella", "panda");
  assert.equal(room.settings.targetScore, 7);
});

test("supports a single-player test round", () => {
  const room = game.newRoom("Solo", "fox");
  startReadyGame(room);
  const player = room.players[0];

  assert.equal(player.role, "good");
  assert.equal(game.publicState(room, player.id).canGuess, true);
  game.submitGuess(room, player.id, room.game.word, room.game.roundId);

  assert.equal(room.phase, "gameover");
  assert.equal(room.game.lastResult.winner, "good");
});

test("lets disconnected players resume with their original name", () => {
  const room = createReadyRoom();
  startReadyGame(room);
  const player = room.players[1];
  player.connected = false;

  assert.equal(game.addPlayer(room, player.name, "ghost"), player.id);
  assert.equal(room.players.length, 4);
});
