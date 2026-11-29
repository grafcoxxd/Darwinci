const crypto = require("node:crypto");

const PACKS = {
  begriffe: [
    "Leuchtturm", "Regenbogen", "Zeitmaschine", "Bäckerei", "Dinosaurier",
    "Riesenrad", "Sonnenfinsternis", "Schlafmütze", "Kaugummi", "Vulkan",
    "Schatzkarte", "Roboter", "Piratenschiff", "Wolkenkratzer", "Murmelbahn",
    "Gewitter", "Bibliothek", "Astronaut", "Schneemann", "Zaubertrick"
  ],
  filme: [
    "Harry Potter", "Star Wars", "Jurassic Park", "Titanic", "Shrek",
    "Kung Fu Panda", "Eiskönigin", "Indiana Jones", "Matrix", "Ghostbusters",
    "Fluch der Karibik", "Findet Nemo", "Arielle", "Avatar", "Inception"
  ],
  spiele: [
    "Minecraft", "Mario", "Tetris", "Pac-Man", "Pokémon", "Fortnite",
    "Among Us", "FIFA", "Sonic", "Zelda", "Monopoly", "Cluedo",
    "Werwolf", "Mensch ärgere dich nicht", "Portal"
  ]
};

const CHARACTERS = [
  { id: "fox", icon: "🦊", label: "Fuchs", color: "#ef8354" },
  { id: "frog", icon: "🐸", label: "Frosch", color: "#67c587" },
  { id: "cat", icon: "🐱", label: "Katze", color: "#c7a3ed" },
  { id: "panda", icon: "🐼", label: "Panda", color: "#dfe4ea" },
  { id: "ghost", icon: "👻", label: "Geist", color: "#91c8f6" },
  { id: "robot", icon: "🤖", label: "Roboter", color: "#f4bd4c" },
  { id: "wizard", icon: "🧙", label: "Magier", color: "#f08ad1" },
  { id: "unicorn", icon: "🦄", label: "Einhorn", color: "#81dfd3" }
];

const DEFAULT_SETTINGS = {
  saboteurCount: 1,
  drawTime: 60,
  difficulty: "medium",
  wordPack: "begriffe",
  wordTopic: "",
  customWords: "",
  eliminationMode: "classic",
  winMode: "score",
  targetScore: 4,
  targetScoreCustom: false,
  maxRounds: 8,
  geometryShapeMin: 5,
  geometryShapeMax: 12,
  easyConstraintMin: 1,
  easyConstraintMax: 3,
  mediumConstraintMin: 2,
  mediumConstraintMax: 4,
  hardConstraintMin: 3,
  hardConstraintMax: 5
};

const GEOMETRY_TOOLS = ["line", "ellipse", "rectangle", "triangle", "arc"];
const ALL_TOOLS = ["pen", "fill"];
const SKIP_VOTE = "skip";

const CONSTRAINTS = {
  easy: [
    { id: "mono-free", label: "Nur eine Farbe – sonst freie Hand", tools: ALL_TOOLS, singleColor: true },
    { id: "no-fill", label: "Ohne Füllen", tools: ["pen"] },
    { id: "dotted-pen", label: "Freihand mit Lücken", tools: ALL_TOOLS, dotted: true },
    { id: "thick-pen", label: "Freihand mit dickem Pinsel", tools: ALL_TOOLS, penWidth: 20 }
  ],
  medium: [
    { id: "no-erase", label: "Freies Zeichnen, aber ohne Löschen oder Rückgängig", tools: ALL_TOOLS, allowClear: false, allowUndo: false },
    { id: "no-fill-no-clear", label: "Ohne Füllen und Leeren", tools: ["pen"], allowClear: false },
    { id: "limited-ink", label: "Begrenzter Tintenvorrat", tools: ALL_TOOLS, inkLimit: 4 },
    { id: "symmetric", label: "Symmetrisch zeichnen", tools: ALL_TOOLS, symmetric: true },
    { id: "dotted-pen-medium", label: "Freihand mit Lücken und ohne Leeren", tools: ALL_TOOLS, dotted: true, allowClear: false },
    { id: "thick-pen-medium", label: "Freihand mit dickem Pinsel und nur einer Farbe", tools: ALL_TOOLS, penWidth: 20, singleColor: true }
  ],
  hard: [
    { id: "one-stroke", label: "Ohne Absetzen: genau ein zusammenhängender Freihandstrich, ohne Korrektur", tools: ["pen"], limits: { pen: 1 }, allowClear: false, allowUndo: false },
    { id: "blind-one-stroke", label: "Ein einziger schwarzer Strich blind – du siehst nur die neue Linie während des Ziehens", tools: ["pen"], limits: { pen: 1 }, hideExisting: true, fixedColor: "#151927", allowClear: false, allowUndo: false },
    { id: "no-fill-hard", label: "Ohne Füllen und Korrektur", tools: ["pen"], allowClear: false, allowUndo: false },
    { id: "limited-ink-hard", label: "Wenig Tinte und nur eine Farbe", tools: ALL_TOOLS, inkLimit: 2.5, singleColor: true },
    { id: "symmetric-pen-hard", label: "Symmetrisch mit dickem Pinsel", tools: ALL_TOOLS, symmetric: true, penWidth: 20 }
  ]
};

const INDIVIDUAL_CONSTRAINTS = [
  { id: "single-color", label: "Eine Farbe", singleColor: true },
  { id: "black", label: "Nur Schwarz", fixedColor: "#151927" },
  { id: "no-fill", label: "Füllen verboten", noFill: true },
  { id: "no-clear", label: "Leeren verboten", allowClear: false },
  { id: "no-undo", label: "Rückgängig verboten", allowUndo: false },
  { id: "one-stroke", label: "Ein Freihandstrich", limits: { pen: 1 } },
  { id: "blind", label: "Blind zeichnen", hideExisting: true },
  { id: "ink", label: "Begrenzter Tintenvorrat", inkLimit: 4 },
  { id: "symmetric", label: "Symmetrisch zeichnen", symmetric: true },
  { id: "dotted", label: "Freihand mit Lücken", dotted: true },
  { id: "thick", label: "Dicker Pinsel", penWidth: 20 }
];

function combineConstraints(selected) {
  const constraint = {
    id: "combined",
    label: selected.map((item) => item.label).join(", "),
    tools: [...ALL_TOOLS],
    selected: selected.map(({ id, label }) => ({ id, label }))
  };
  for (const { id, label, noFill, ...effects } of selected) {
    if (noFill) constraint.tools = constraint.tools.filter((tool) => tool !== "fill");
    Object.assign(constraint, effects);
  }
  return constraint;
}

function randomConstraint(settings) {
  const min = settings[`${settings.difficulty}ConstraintMin`];
  const max = settings[`${settings.difficulty}ConstraintMax`];
  const count = crypto.randomInt(min, max + 1);
  const pool = [...INDIVIDUAL_CONSTRAINTS];
  const selected = [];
  for (let index = 0; index < count; index += 1) {
    selected.push(pool.splice(crypto.randomInt(pool.length), 1)[0]);
  }
  const constraint = combineConstraints(selected);
  if (Number.isFinite(constraint.inkLimit) && crypto.randomInt(2) === 0) constraint.inkLimit = 2.5;
  return constraint;
}

const AGENT_ABILITIES = [
  { id: "time-thief", name: "Zeitdieb", icon: "⏱", description: "Stiehlt sofort 20 Sekunden von diesem Zeichenzug." },
  { id: "blackout", name: "Licht aus", icon: "◐", description: "Der Zeichner sieht bis zum Ende seines Zuges keine Leinwand mehr." },
  { id: "mirror", name: "Spiegeltrick", icon: "⇄", description: "Spiegelt bis zum Ende des Zuges jede Zeichenbewegung horizontal." },
  { id: "freeze", name: "Handschelle", icon: "⛓", description: "Blockiert den Stift bis zum Zugende alle 5 Sekunden für 1 Sekunde." },
  { id: "heavy-ink", name: "Tintenflut", icon: "●", description: "Alle weiteren Striche dieses Zuges werden riesig und schwarz." },
  { id: "tremor", name: "Zitterhand", icon: "≈", description: "Freihandstriche werden bis zum Zugende unruhig versetzt. Bei Formen ist die Fähigkeit nicht einsetzbar." },
  { id: "fog", name: "Nebelwand", icon: "☁", description: "Eine wandernde Nebelwand verdeckt dem Zeichner ab jetzt Teile der Leinwand." },
  { id: "drawer-tunnel-vision", name: "Tunnelblick", icon: "◎", description: "Der Zeichner sieht nur einen Bereich um seinen Mauszeiger oder Finger." },
  { id: "geometry", name: "Formenchaos", icon: "△", description: "Ersetzt den Stift bis zum Zugende durch zufällig verteilte Formen. Füllen bleibt, falls erlaubt." }
];

const PLAYER_ABILITIES = [
  { id: "player-fog", name: "Nebelwand", icon: "☁", description: "Eine Nebelwand verdeckt einem Spieler Teile der Zeichnung." },
  { id: "tunnel-vision", name: "Tunnelblick", icon: "◎", description: "Ein Spieler sieht nur einen kleinen Bereich um seinen Mauszeiger oder Finger." },
  { id: "blurred-vision", name: "Kurzsichtigkeit", icon: "◉", description: "Ein Spieler sieht die Zeichnung verschwommen." },
  { id: "pixel-vision", name: "Pixelchaos", icon: "▦", description: "Ein Spieler sieht die Zeichnung stark verpixelt." },
  { id: "flicker-vision", name: "Flackerlicht", icon: "◐", description: "Ein Spieler sieht die Zeichnung nur gelegentlich für einen sehr kurzen Moment." }
];

function choosePlayerAbility(previous) {
  const pool = PLAYER_ABILITIES.filter((ability) => ability.id !== previous);
  return pool[crypto.randomInt(pool.length)].id;
}

function createId(length = 22) {
  return crypto.randomBytes(length).toString("base64url").slice(0, length);
}

function createRoomCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  return Array.from({ length: 5 }, () => alphabet[crypto.randomInt(alphabet.length)]).join("");
}

function normalizeName(value) {
  return String(value || "").trim().replace(/\s+/g, " ").slice(0, 18);
}

function compatibleConstraint(constraint, difficulty = "medium") {
  if (constraint && Array.isArray(constraint.tools)) return constraint;
  return {
    id: "legacy-free",
    label: typeof constraint === "string" ? constraint : "Freies Zeichnen",
    tools: ["pen", "line", "ellipse", "rectangle"],
    maxItems: difficulty === "hard" ? 8 : 12
  };
}

function sanitizeSettings(input = {}, current = {}) {
  const settings = { ...DEFAULT_SETTINGS };
  settings.saboteurCount = clampInt(input.saboteurCount, 1, 3, 1);
  settings.drawTime = [30, 45, 60, 90, 120].includes(Number(input.drawTime)) ? Number(input.drawTime) : 60;
  settings.difficulty = ["easy", "medium", "hard"].includes(input.difficulty) ? input.difficulty : "medium";
  settings.wordPack = [...Object.keys(PACKS), "custom", "mix", "gemini"].includes(input.wordPack) ? input.wordPack : "begriffe";
  settings.wordTopic = String(input.wordTopic ?? current.wordTopic ?? "").trim().replace(/\s+/g, " ").slice(0, 100);
  settings.customWords = String(input.customWords || "")
    .split(/[,\n]/)
    .map((word) => word.trim().slice(0, 40))
    .filter(Boolean)
    .slice(0, 100)
    .join("\n");
  settings.eliminationMode = ["classic", "sitout"].includes(input.eliminationMode) ? input.eliminationMode : "classic";
  settings.winMode = input.winMode === "rounds" ? "rounds" : "score";
  settings.targetScore = clampInt(input.targetScore, 1, 20, current.targetScore ?? 4);
  settings.targetScoreCustom = Boolean(current.targetScoreCustom) ||
    (input.targetScore !== undefined && Number(input.targetScore) !== Number(current.targetScore ?? settings.targetScore));
  settings.maxRounds = clampInt(input.maxRounds, 1, 30, 8);
  settings.geometryShapeMin = clampInt(input.geometryShapeMin, 1, 50, current.geometryShapeMin ?? 5);
  settings.geometryShapeMax = clampInt(input.geometryShapeMax, settings.geometryShapeMin, 50, current.geometryShapeMax ?? 12);
  settings.geometryShapeMax = Math.max(settings.geometryShapeMin, settings.geometryShapeMax);
  for (const difficulty of ["easy", "medium", "hard"]) {
    const minKey = `${difficulty}ConstraintMin`;
    const maxKey = `${difficulty}ConstraintMax`;
    const min = clampInt(input[minKey], 1, INDIVIDUAL_CONSTRAINTS.length, current[minKey] ?? DEFAULT_SETTINGS[minKey]);
    const max = clampInt(input[maxKey], 1, INDIVIDUAL_CONSTRAINTS.length, current[maxKey] ?? DEFAULT_SETTINGS[maxKey]);
    settings[minKey] = min;
    settings[maxKey] = Math.max(min, max);
  }
  return settings;
}

function clampInt(value, min, max, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

function newRoom(hostName, character) {
  const hostId = createId();
  const now = Date.now();
  return {
    version: 6,
    code: createRoomCode(),
    hostId,
    phase: "lobby",
    round: 0,
    score: 0,
    players: [newPlayer(hostId, hostName, character)],
    settings: { ...DEFAULT_SETTINGS },
    game: {
      drawerId: null,
      word: null,
      constraint: null,
      guess: "",
      correct: null,
      guesses: {},
      votes: {},
      voteStartedAt: null,
      deadline: null,
      roundId: null,
      abilityEffects: [],
      cyclePlayerIds: [],
      cycleIndex: 0,
      cycleResults: [],
      usedWords: [],
      pendingReveal: []
    },
    drawing: [],
    createdAt: now,
    updatedAt: now
  };
}

function newTestRoom(character) {
  const room = newRoom("Testspieler", character);
  room.testMode = true;
  room.testConstraintId = "free";
  room.phase = "drawing";
  room.round = 1;
  room.players[0].role = "good";
  room.game.drawerId = room.hostId;
  room.game.roundId = createId(14);
  room.game.constraint = { id: "free", label: "Alle Werkzeuge frei", tools: [...ALL_TOOLS, ...GEOMETRY_TOOLS] };
  room.game.cyclePlayerIds = [room.hostId];
  return room;
}

function requireTestMode(room, playerId) {
  if (!room.testMode || room.phase !== "drawing" || room.hostId !== playerId) {
    throw new Error("Diese Aktion ist nur im eigenen Testmodus verfügbar.");
  }
}

function setTestConstraint(room, playerId, id) {
  requireTestMode(room, playerId);
  if (typeof id !== "string") throw new Error("Unbekannte Einschränkung.");
  const constraint = id === "free"
    ? { id: "free", label: "Alle Werkzeuge frei", tools: [...ALL_TOOLS, ...GEOMETRY_TOOLS] }
    : id.startsWith("individual-")
      ? (() => {
          const item = INDIVIDUAL_CONSTRAINTS.find((entry) => `individual-${entry.id}` === id);
          return item ? combineConstraints([item]) : null;
        })()
      : Object.values(CONSTRAINTS).flat().find((item) => item.id === id);
  if (!constraint) throw new Error("Unbekannte Einschränkung.");
  room.testConstraintId = id;
  room.game.constraint = structuredClone(constraint);
  if (constraint.symmetric) {
    room.game.abilityEffects = activeAbilityEffects(room).filter((effect) => effect.id !== "mirror");
  }
}

function setTestAbility(room, playerId, id, enabled) {
  requireTestMode(room, playerId);
  const playerAbility = PLAYER_ABILITIES.some((ability) => ability.id === id);
  if (typeof enabled !== "boolean" || (!playerAbility && !AGENT_ABILITIES.some((ability) => ability.id === id && id !== "time-thief"))) {
    throw new Error("Unbekannte Testfähigkeit.");
  }
  if (enabled && id === "mirror" && !mirrorAvailable(room)) {
    throw new Error("Spiegeltrick ist beim symmetrischen Zeichnen nicht einsetzbar.");
  }
  room.game.abilityEffects = activeAbilityEffects(room).filter((effect) => effect.id !== id);
  if (enabled) room.game.abilityEffects.push(createAbilityEffect(room, id, playerId, playerAbility ? playerId : null));
}

function resetTestDrawing(room, playerId) {
  requireTestMode(room, playerId);
  room.drawing = [];
  room.game.roundId = createId(14);
  room.game.abilityEffects = activeAbilityEffects(room).map((effect) =>
    effect.id === "geometry" ? createAbilityEffect(room, effect.id, playerId) : { ...effect, roundId: room.game.roundId }
  );
}

function newPlayer(id, name, character) {
  return {
    id,
    name: normalizeName(name),
    character: CHARACTERS.some((item) => item.id === character) ? character : "fox",
    connected: false,
    role: null,
    ability: null,
    abilityUsed: false,
    playerAbility: null,
    playerAbilityUsed: false,
    alive: true,
    sittingOut: false,
    joinedAt: Date.now()
  };
}

function addPlayer(room, name, character) {
  if (room.testMode) throw new Error("Der Testmodus ist nur für eine Person.");
  const cleanName = normalizeName(name);
  if (!cleanName) throw new Error("Bitte einen Namen eingeben.");
  const returningPlayer = room.players.find((player) =>
    player.name.toLowerCase() === cleanName.toLowerCase() && !player.connected
  );
  if (returningPlayer) {
    if (CHARACTERS.some((item) => item.id === character)) returningPlayer.character = character;
    return returningPlayer.id;
  }
  if (room.phase !== "lobby") {
    throw new Error("Das Spiel hat bereits begonnen. Mit demselben Namen kann nur eine getrennte Person wieder beitreten.");
  }
  if (room.players.length >= 12) throw new Error("Diese Lobby ist voll.");
  if (room.players.some((player) => player.name.toLowerCase() === cleanName.toLowerCase())) {
    throw new Error("Dieser Name ist in der Lobby schon vergeben.");
  }
  const id = createId();
  room.players.push(newPlayer(id, cleanName, character));
  if (!room.hostId) room.hostId = id;
  if (!room.settings.targetScoreCustom) room.settings.targetScore = targetScoreFor(room.players.length);
  return id;
}

function leaveRoom(room, playerId, beforeDrawingEnd) {
  const index = room.players.findIndex((player) => player.id === playerId);
  if (index === -1) throw new Error("Spieler wurde in der Lobby nicht gefunden.");
  const [player] = room.players.splice(index, 1);
  Object.entries(room.game.votes).forEach(([voterId, targetId]) => {
    if (voterId === playerId || targetId === playerId) delete room.game.votes[voterId];
  });
  if (room.hostId === playerId) {
    room.hostId = room.players.find((item) => item.id !== playerId && item.connected && item.alive)?.id ||
      room.players.find((item) => item.id !== playerId)?.id || null;
  }
  if (room.phase === "lobby" && !room.settings.targetScoreCustom) room.settings.targetScore = targetScoreFor(room.players.length);

  if (room.phase !== "lobby") {
    if (room.players.length === 0) return;
    if (room.game.drawerId === playerId && room.phase === "drawing") finishDrawing(room, beforeDrawingEnd);
    const winner = determineWinner(room);
    if (winner) {
      room.phase = "gameover";
      room.game.deadline = null;
      room.game.lastResult = {
        round: room.round,
        guess: room.game.guess,
        correct: room.game.correct,
        word: room.game.word,
        winner,
        ejectedId: playerId,
        ejectedName: player.name,
        revealWord: true,
        tie: false
      };
    } else if (room.phase === "generating" && room.game.drawerId === playerId) {
      room.game.cycleIndex += 1;
      startTurn(room);
    } else if (room.phase === "drawing") {
      completeGuessesIfReady(room, beforeDrawingEnd);
    } else if (room.phase === "voting") {
      if (room.game.deadline && Date.now() >= room.game.deadline) resolveVoting(room);
      else completeVotingIfReady(room);
    }
  }
}

function targetScoreFor(playerCount) {
  return Math.max(4, Math.ceil(Math.max(0, playerCount) / 2) + 2);
}

function getWords(settings) {
  if (settings.wordPack === "custom") {
    return settings.customWords.split("\n").filter(Boolean);
  }
  if (settings.wordPack === "mix") {
    return Object.values(PACKS).flat().concat(settings.customWords.split("\n").filter(Boolean));
  }
  return PACKS[settings.wordPack] || PACKS.begriffe;
}

function startGame(room) {
  if (!room.players.length) throw new Error("Die Lobby ist leer.");
  if (room.hostId !== room.players[0]?.id && !room.players.some((p) => p.id === room.hostId)) {
    room.hostId = room.players[0]?.id || null;
  }
  const words = getWords(room.settings);
  if (room.settings.wordPack !== "gemini" && !words.length) throw new Error("Das gewählte Wortpaket enthält keine Wörter.");

  room.players.forEach((player) => {
    player.alive = true;
    player.sittingOut = false;
    player.role = "good";
  });
  const shuffled = [...room.players];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = crypto.randomInt(index + 1);
    [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
  }
  const maxSaboteurs = room.players.length === 2
    ? 1
    : room.players.length < 3 ? 0 : Math.floor((room.players.length - 1) / 2);
  shuffled.slice(0, Math.min(room.settings.saboteurCount, maxSaboteurs))
    .forEach((player) => { player.role = "saboteur"; });
  room.round = 0;
  room.score = 0;
  if (!room.settings.targetScoreCustom) room.settings.targetScore = targetScoreFor(room.players.length);
  room.game.usedWords = [];
  room.game.pendingReveal = [];
  startRound(room);
}

function startRound(room) {
  room.round += 1;
  const candidates = room.players.filter((player) => player.alive && !player.sittingOut);
  if (!candidates.length) throw new Error("Keine aktiven Spieler übrig.");
  const shuffled = [...candidates];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = crypto.randomInt(index + 1);
    [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
  }
  room.game.cyclePlayerIds = shuffled.map((player) => player.id);
  room.game.cycleIndex = 0;
  room.game.cycleResults = [];
  assignAgentAbilities(room);
  startTurn(room);
}

function assignAgentAbilities(room) {
  room.players.forEach((player) => {
    const eligible = AGENT_ABILITIES.filter((ability) =>
      (ability.id !== "mirror" || !room.game.constraint?.mirrorX) &&
      ability.id !== player.ability
    );
    const pool = eligible.length ? eligible : AGENT_ABILITIES;
    player.ability = player.role === "saboteur" && player.alive && !player.sittingOut
      ? pool[crypto.randomInt(pool.length)].id
      : null;
    player.abilityUsed = false;
    player.playerAbility = player.role === "saboteur" && player.alive && !player.sittingOut
      ? choosePlayerAbility(player.playerAbility)
      : null;
    player.playerAbilityUsed = false;
  });
}

function startTurn(room) {
  const drawer = room.players.find((player) =>
    player.id === room.game.cyclePlayerIds[room.game.cycleIndex] && player.alive && !player.sittingOut
  );
  if (!drawer) {
    room.game.cycleIndex += 1;
    if (room.game.cycleIndex >= room.game.cyclePlayerIds.length) {
      beginVoting(room);
      return;
    }
    startTurn(room);
    return;
  }
  let word = null;
  if (room.settings.wordPack !== "gemini") {
    const words = getWords(room.settings);
    const available = words.filter((entry) => !room.game.usedWords.includes(entry));
    const wordPool = available.length ? available : words;
    if (!available.length) room.game.usedWords = [];
    word = wordPool[crypto.randomInt(wordPool.length)];
  }
  const constraint = randomConstraint(room.settings);

  room.game.roundId = createId(14);
  room.game.abilityEffects = [];
  room.phase = word === null ? "generating" : "drawing";
  room.drawing = [];
  room.game.drawerId = drawer.id;
  room.game.word = word;
  room.game.constraint = structuredClone(constraint);
  room.game.guess = "";
  room.game.correct = null;
  room.game.guesses = {};
  room.game.lastCommittedStroke = null;
  room.game.votes = {};
  room.game.voteStartedAt = null;
  room.game.wordGeneration = word === null ? { requestId: createId(14), error: null } : null;
  room.game.deadline = word === null ? null : drawingDeadline(room);
  if (word !== null) room.game.usedWords.push(word);
}

function drawingDeadline(room) {
  return Date.now() + Math.max(10, Math.round(room.settings.drawTime * (room.game.constraint.timeFactor || 1))) * 1000;
}

function completeWordGeneration(room, requestId, word) {
  if (room.phase !== "generating" || room.game.wordGeneration?.requestId !== requestId || room.game.wordGeneration.error) return false;
  room.game.word = word;
  room.game.usedWords.push(word);
  room.game.wordGeneration = null;
  room.phase = "drawing";
  room.game.deadline = drawingDeadline(room);
  return true;
}

function retryWordGeneration(room) {
  if (room.phase !== "generating" || !room.game.wordGeneration?.error) {
    throw new Error("Die Wortgenerierung kann gerade nicht erneut gestartet werden.");
  }
  room.game.wordGeneration = { requestId: createId(14), error: null };
}

function guessers(room) {
  const activePlayers = room.players.filter((player) => player.alive && !player.sittingOut);
  const others = activePlayers.filter((player) => player.id !== room.game.drawerId);
  return others.length ? others : activePlayers;
}

function submitGuess(room, playerId, guess, roundId, beforeDrawingEnd) {
  if (room.testMode || room.phase !== "drawing" || roundId !== room.game.roundId ||
      !guessers(room).some((player) => player.id === playerId)) {
    throw new Error("Jetzt kann keine Lösung eingereicht werden.");
  }
  if (room.game.deadline !== null && Date.now() >= room.game.deadline) {
    throw new Error("Die Zeichenzeit ist bereits abgelaufen.");
  }
  room.game.guesses ||= {};
  if (Object.hasOwn(room.game.guesses, playerId)) throw new Error("Deine Antwort wurde bereits abgegeben.");
  const normalized = String(guess || "").trim().replace(/\s+/g, " ").slice(0, 50);
  if (!normalized) throw new Error("Die Lösung darf nicht leer sein.");
  room.game.guesses[playerId] = normalized;
  completeGuessesIfReady(room, beforeDrawingEnd);
}

function completeGuessesIfReady(room, beforeDrawingEnd) {
  const eligible = guessers(room);
  const guesses = room.game.guesses || {};
  if (!eligible.length || !eligible.every((player) => Object.hasOwn(guesses, player.id))) return;
  finishDrawing(room, beforeDrawingEnd);
}

function finishDrawing(room, beforeDrawingEnd) {
  if (room.phase !== "drawing" || room.testMode) return;
  if (beforeDrawingEnd) beforeDrawingEnd(room);
  const eligible = guessers(room);
  const guesses = room.game.guesses || {};
  const answers = eligible.map((player) => ({
    playerId: player.id,
    name: player.name,
    guess: Object.hasOwn(guesses, player.id) ? guesses[player.id] : "Keine Antwort",
    correct: Object.hasOwn(guesses, player.id) &&
      guesses[player.id].localeCompare(room.game.word, "de", { sensitivity: "base" }) === 0
  }));
  const result = {
    round: room.round,
    drawerId: room.game.drawerId,
    roundId: room.game.roundId,
    word: room.game.word,
    answers,
    correct: answers.length > 0 && answers.every((answer) => answer.correct)
  };
  room.game.correct = result.correct;
  room.game.cycleResults.push(result);
  room.game.pendingReveal.push(result);
  if (result.correct) room.score += 1;
  room.game.cycleIndex += 1;
  if (room.score >= room.settings.targetScore || (room.players.length === 1 && !room.players.some((player) => player.role === "saboteur"))) {
    room.phase = "gameover";
    room.game.deadline = null;
    room.game.lastResult = { winner: "good" };
  } else {
    room.phase = "turnReveal";
    room.game.deadline = Date.now() + 12_000;
  }
}

function beginVoting(room) {
  room.phase = "voting";
  room.game.voteStartedAt = Date.now();
  room.game.votes = {};
  room.game.deadline = room.game.voteStartedAt + 60_000;
  room.game.abilityEffects = [];
}

function drawingUsage(room) {
  return room.drawing.reduce((usage, item) => {
    usage[item.type] = (usage[item.type] || 0) + 1;
    return usage;
  }, {});
}

function activeAbilityEffects(room, now = Date.now()) {
  return (room.game.abilityEffects || []).filter((effect) => effect.expiresAt === null || effect.expiresAt > now);
}

function hasAbilityEffect(room, id) {
  return activeAbilityEffects(room).some((effect) => effect.id === id && isAbilityEffectActive(effect));
}

function effectiveConstraint(drawState, difficulty) {
  const constraint = compatibleConstraint(drawState.constraint, difficulty);
  const geometry = activeAbilityEffects({ game: drawState }).find((effect) => effect.id === "geometry");
  if (!geometry) return constraint;
  return {
    ...constraint,
    tools: [...GEOMETRY_TOOLS.filter((tool) => geometry.limits[tool] > 0),
      ...(constraint.tools.includes("fill") ? ["fill"] : [])],
    limits: geometry.limits,
    maxItems: undefined
  };
}

function isAbilityEffectActive(effect, now = Date.now()) {
  if (effect.expiresAt !== null && effect.expiresAt <= now) return false;
  if (effect.id !== "freeze") return true;
  const elapsed = Math.max(0, now - effect.startedAt);
  return elapsed % 5000 < 1000;
}

function mirrorDrawing(room, point) {
  return Boolean(room.game.constraint?.mirrorX) !== hasAbilityEffect(room, "mirror")
    ? { ...point, x: 1 - point.x }
    : point;
}

function distortDrawing(room, point, mode = "pen", now = Date.now()) {
  if (mode !== "pen" || !hasAbilityEffect(room, "tremor")) return point;
  const phase = Math.max(0, (now - activeAbilityEffects(room).find((effect) => effect.id === "tremor").startedAt) / 1000);
  const amplitude = 0.05;
  const speed = 1.65;
  return {
    x: Math.max(0, Math.min(1, point.x + Math.sin(phase * speed) * amplitude)),
    y: Math.max(0, Math.min(1, point.y + Math.cos(phase * speed * 0.73) * amplitude * 0.75))
  };
}

function drawingStrokeStyle(room, color, width, type) {
  if (hasAbilityEffect(room, "heavy-ink")) {
    return { color: "#151927", width: 32 };
  }
  if (type === "pen" && room.game.constraint?.penWidth) {
    return { color, width: room.game.constraint.penWidth };
  }
  return { color, width };
}

function remainingInk(room) {
  const limit = room.game.constraint?.inkLimit;
  if (!Number.isFinite(limit)) return null;
  const used = room.drawing.reduce((sum, item) => sum + (item.inkLength || 0), 0);
  return Math.max(0, limit - used);
}

function limitPenPoints(points, remaining) {
  if (!Number.isFinite(remaining)) return { points, length: null, exhausted: false };
  if (remaining <= 1e-9) throw new Error("Der Tintenvorrat ist aufgebraucht.");
  const kept = points.length ? [points[0]] : [];
  let length = 0;
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const point = points[index];
    const distance = Math.hypot(point.x - previous.x, point.y - previous.y);
    if (length + distance >= remaining && distance > 0) {
      const fraction = Math.max(0, (remaining - length) / distance);
      kept.push({ ...point, x: previous.x + (point.x - previous.x) * fraction, y: previous.y + (point.y - previous.y) * fraction });
      return { points: kept, length: remaining, exhausted: true };
    }
    length += distance;
    kept.push(point);
  }
  return { points: kept, length, exhausted: false };
}

function tremorAvailable(room) {
  const constraint = effectiveConstraint(room.game, room.settings.difficulty);
  if (!constraint.tools.includes("pen")) return false;
  const limit = constraint.limits?.pen;
  return (limit === undefined || (drawingUsage(room).pen || 0) < limit) &&
    (remainingInk(room) === null || remainingInk(room) > 1e-9) &&
    (!constraint.maxItems || room.drawing.length < constraint.maxItems);
}

function mirrorAvailable(room) {
  return !room.game.constraint?.symmetric;
}

function useAgentAbility(room, playerId) {
  if (room.phase !== "drawing") throw new Error("Agentenfähigkeiten sind nur während des Zeichnens einsetzbar.");
  const player = room.players.find((item) => item.id === playerId);
  if (!player || player.role !== "saboteur" || !player.alive || player.sittingOut) {
    throw new Error("Nur aktive Agenten dürfen eine Fähigkeit einsetzen.");
  }
  if (!player.ability || player.abilityUsed) throw new Error("Deine Fähigkeit wurde bereits eingesetzt.");
  const ability = AGENT_ABILITIES.find((item) => item.id === player.ability);
  if (!ability) throw new Error("Fähigkeit nicht verfügbar.");
  if (ability.id === "tremor" && !tremorAvailable(room)) {
    throw new Error("Zitterhand ist nur einsetzbar, solange Freihandzeichnen möglich ist.");
  }
  if (ability.id === "mirror" && !mirrorAvailable(room)) {
    throw new Error("Spiegeltrick ist beim symmetrischen Zeichnen nicht einsetzbar.");
  }
  if (ability.id === "geometry" && hasAbilityEffect(room, "geometry")) {
    throw new Error("Formenchaos ist in diesem Zug bereits aktiv.");
  }
  player.abilityUsed = true;
  if (ability.id === "time-thief") {
    room.game.deadline = Math.max(Date.now() + 3000, room.game.deadline - 20_000);
  } else {
    room.game.abilityEffects = activeAbilityEffects(room);
    room.game.abilityEffects.push(createAbilityEffect(room, ability.id, playerId));
  }
  return ability;
}

function playerAbilityTargets(room, playerId) {
  return room.players.filter((player) =>
    player.alive && !player.sittingOut && player.id !== playerId && player.id !== room.game.drawerId
  );
}

function usePlayerAbility(room, playerId, targetId, roundId) {
  if (room.phase !== "drawing" || roundId !== room.game.roundId) {
    throw new Error("Diese Fähigkeit ist nur während des aktuellen Zeichenzugs einsetzbar.");
  }
  const player = room.players.find((item) => item.id === playerId);
  if (!player || player.role !== "saboteur" || !player.alive || player.sittingOut) {
    throw new Error("Nur aktive Agenten dürfen eine Fähigkeit einsetzen.");
  }
  const ability = PLAYER_ABILITIES.find((item) => item.id === player.playerAbility);
  if (!ability || player.playerAbilityUsed) throw new Error("Deine Spieler-Fähigkeit wurde bereits eingesetzt oder ist nicht verfügbar.");
  if (!playerAbilityTargets(room, playerId).some((target) => target.id === targetId)) {
    throw new Error("Bitte einen aktiven Spieler außer dir und dem Zeichner auswählen.");
  }
  room.game.abilityEffects = activeAbilityEffects(room);
  room.game.abilityEffects.push(createAbilityEffect(room, ability.id, playerId, targetId));
  player.playerAbilityUsed = true;
}

function createAbilityEffect(room, id, playerId, targetId = null) {
  const effect = {
    id, usedBy: playerId, roundId: room.game.roundId,
    startedAt: Date.now(), expiresAt: targetId ? null : room.game.deadline
  };
  if (targetId) effect.targetId = targetId;
  if (id === "geometry") {
    const min = clampInt(room.settings.geometryShapeMin, 1, 50, 5);
    const max = Math.max(min, clampInt(room.settings.geometryShapeMax, 1, 50, 12));
    const limits = Object.fromEntries(GEOMETRY_TOOLS.map((tool) => [tool, 0]));
    for (let count = crypto.randomInt(min, max + 1); count > 0; count -= 1) {
      limits[GEOMETRY_TOOLS[crypto.randomInt(GEOMETRY_TOOLS.length)]] += 1;
    }
    const usage = drawingUsage(room);
    for (const tool of GEOMETRY_TOOLS) limits[tool] += usage[tool] || 0;
    effect.limits = limits;
  }
  return effect;
}

function addDrawingItem(room, playerId, input, options = {}) {
  if (room.phase !== "drawing") throw new Error("Die Zeichenphase ist beendet.");
  if (room.game.drawerId !== playerId) throw new Error("Nur der Zeichner darf die Leinwand benutzen.");
  if (input.roundId !== room.game.roundId) throw new Error("Die Zeichnung gehört zu einer alten Runde.");
  if (hasAbilityEffect(room, "freeze")) throw new Error("Der Stift ist gerade durch eine Agentenfähigkeit blockiert.");
  const constraint = effectiveConstraint(room.game, room.settings.difficulty);
  const type = String(input.type || "");
  if (!constraint.tools.includes(type)) throw new Error(`„${type}“ ist in dieser Runde nicht erlaubt.`);
  const usage = drawingUsage(room);
  const limit = constraint.limits?.[type];
  if (limit !== undefined && (usage[type] || 0) >= limit) {
    throw new Error("Das Kontingent für dieses Werkzeug ist aufgebraucht.");
  }
  if (constraint.maxItems && room.drawing.length >= constraint.maxItems) {
    throw new Error("Das Formenlimit für diese Runde ist erreicht.");
  }
  let color = /^#[0-9a-f]{6}$/i.test(input.color) ? input.color : "#151927";
  if (constraint.singleColor && room.drawing[0] && color !== room.drawing[0].color) {
    throw new Error("In dieser Runde ist nur eine Farbe erlaubt.");
  }
  if (constraint.fixedColor && color !== constraint.fixedColor) {
    throw new Error("Diese Runde erfordert die festgelegte Farbe.");
  }
  let width = Math.max(1, Math.min(32, Number(input.width) || 4));
  ({ color, width } = drawingStrokeStyle(room, color, width, type));
  const clampPoint = (point) => ({
    x: Math.max(0, Math.min(1, Number(point?.x) || 0)),
    y: Math.max(0, Math.min(1, Number(point?.y) || 0))
  });
  const item = { type, color, width, roundId: room.game.roundId };
  if (constraint.symmetric) item.symmetric = true;
  if (type === "arc" && Number.isFinite(input.aspect) && input.aspect > 0) {
    item.aspect = Math.max(0.1, Math.min(10, input.aspect));
  }
  if (type === "arc" && (options.preTransformed
    ? input.arcReversed
    : Boolean(constraint.mirrorX) !== hasAbilityEffect(room, "mirror"))) item.arcReversed = true;
  if (type === "pen") {
    let points = Array.isArray(input.points) ? input.points.slice(0, 5000).map(clampPoint) : [];
    if (!points.length) throw new Error("Der Strich enthält keine Punkte.");
    if (constraint.dotted) item.dotted = true;
    if (Number.isFinite(constraint.inkLimit)) {
      const remaining = remainingInk(room);
      if (remaining <= 1e-9) throw new Error("Der Tintenvorrat ist aufgebraucht.");
      if (options.preTransformed) {
        if (!Number.isFinite(options.inkLength) || options.inkLength < 0 || options.inkLength > remaining + 1e-9) {
          throw new Error("Ungültiger Tintenverbrauch.");
        }
        item.inkLength = options.inkLength;
      } else {
        const limited = limitPenPoints(points, remaining);
        points = limited.points;
        item.inkLength = limited.length;
      }
    }
    item.points = points;
  } else if (type === "fill") {
    item.from = clampPoint(input.from);
  } else {
    item.from = clampPoint(input.from);
    item.to = clampPoint(input.to);
    if (item.from.x === item.to.x && item.from.y === item.to.y) {
      throw new Error("Ziehe die Form etwas größer.");
    }
  }
  if (!options.preTransformed) {
    if (item.points) item.points = item.points.map((point) => distortDrawing(room, mirrorDrawing(room, point), "pen"));
    if (item.from) item.from = distortDrawing(room, mirrorDrawing(room, item.from), "shape");
    if (item.to) item.to = distortDrawing(room, mirrorDrawing(room, item.to), "shape");
  }
  room.drawing.push(item);
}

function commitDrawingPreview(room, preview) {
  const constraint = effectiveConstraint(room.game, room.settings.difficulty);
  const usage = drawingUsage(room);
  const limit = constraint.limits?.[preview.type];
  if (!constraint.tools.includes(preview.type) ||
      (limit !== undefined && (usage[preview.type] || 0) >= limit) ||
      (constraint.maxItems && room.drawing.length >= constraint.maxItems) ||
      (constraint.singleColor && room.drawing[0] && preview.color !== room.drawing[0].color) ||
      (constraint.fixedColor && preview.color !== constraint.fixedColor)) return false;
  const remaining = remainingInk(room);
  if (preview.type === "pen" && Number.isFinite(remaining) &&
      (remaining <= 1e-9 || !Number.isFinite(preview.inkLength) || preview.inkLength < 0 ||
       preview.inkLength > remaining + 1e-9)) return false;
  room.drawing.push({ ...preview });
  return true;
}

function clearDrawing(room, playerId, roundId) {
  if (room.phase !== "drawing" || room.game.drawerId !== playerId) {
    throw new Error("Nur der Zeichner kann während der Zeichenphase löschen.");
  }
  if (roundId !== room.game.roundId) throw new Error("Diese Leinwand gehört zu einer alten Runde.");
  if (compatibleConstraint(room.game.constraint, room.settings.difficulty).allowClear === false) {
    throw new Error("Löschen ist in dieser Runde verboten.");
  }
  room.drawing = [];
}

function createDrawingPreview(drawState, playerId, input, pointCache = null) {
  if (drawState?.phase !== "drawing" || drawState.drawerId !== playerId) {
    throw new Error("Nur der Zeichner darf eine Live-Vorschau senden.");
  }
  if (input.roundId !== drawState.roundId) throw new Error("Die Vorschau gehört zu einer alten Runde.");
  if (hasAbilityEffect({ game: drawState }, "freeze")) {
    throw new Error("Der Stift ist gerade blockiert.");
  }
  const constraint = effectiveConstraint(drawState, drawState.difficulty);
  const type = String(input.type || "");
  if (!constraint.tools.includes(type)) throw new Error("Dieses Werkzeug ist nicht erlaubt.");
  const clampPoint = (point) => ({
    x: Math.max(0, Math.min(1, Number(point?.x) || 0)),
    y: Math.max(0, Math.min(1, Number(point?.y) || 0))
  });
  const preview = {
    type,
    roundId: drawState.roundId,
    color: /^#[0-9a-f]{6}$/i.test(input.color) ? input.color : "#151927",
    width: Math.max(1, Math.min(32, Number(input.width) || 4))
  };
  if (type === "arc" && Number.isFinite(input.aspect) && input.aspect > 0) {
    preview.aspect = Math.max(0.1, Math.min(10, input.aspect));
  }
  let cacheSource = null;
  if (constraint.fixedColor) preview.color = constraint.fixedColor;
  const style = drawingStrokeStyle({ game: drawState }, preview.color, preview.width, type);
  preview.color = style.color;
  preview.width = style.width;
  if (constraint.symmetric) preview.symmetric = true;
  if (type === "pen") {
    let points = Array.isArray(input.points) ? input.points.slice(0, 5000) : [];
    if (pointCache && points.some((point, index) =>
      !point || !Number.isSafeInteger(point.id) || point.id < 0 ||
      (index > 0 && point.id <= points[index - 1].id)
    )) throw new Error("Ungültige Punkte in der Live-Vorschau.");
    points = points.map((point) => ({ ...point, ...clampPoint(point) }));
    if (constraint.dotted) preview.dotted = true;
    if (Number.isFinite(constraint.inkLimit)) {
      if (!Number.isFinite(drawState.inkRemaining)) throw new Error("Tintenvorrat nicht verfügbar.");
      const limited = limitPenPoints(points, drawState.inkRemaining);
      points = limited.points;
      preview.inkLength = limited.length;
      preview.inkExhausted = limited.exhausted;
    }
    cacheSource = points;
    preview.points = points.map(clampPoint);
    if (!preview.points.length) throw new Error("Die Vorschau enthält keine Punkte.");
  } else if (type === "fill") {
    preview.from = clampPoint(input.from);
  } else {
    preview.from = clampPoint(input.from);
    preview.to = clampPoint(input.to);
  }
  if (Boolean(constraint.mirrorX) !== hasAbilityEffect({ game: drawState }, "mirror")) {
    if (type === "arc") preview.arcReversed = true;
    const mirror = (point) => ({ ...point, x: 1 - point.x });
    if (preview.points) preview.points = preview.points.map(mirror);
    if (preview.from) preview.from = mirror(preview.from);
    if (preview.to) preview.to = mirror(preview.to);
  }
  if (preview.points && hasAbilityEffect({ game: drawState }, "tremor")) {
    preview.points = preview.points.map((point) => distortDrawing({ game: drawState }, point, "pen"));
  }
  if (preview.points && pointCache) {
    const retained = new Set();
    preview.points = preview.points.map((point, index) => {
      const source = cacheSource[index];
      const id = source.id;
      retained.add(id);
      const cached = pointCache.get(id);
      if (!cached || cached.x !== source.x || cached.y !== source.y) {
        pointCache.set(id, { x: source.x, y: source.y, point });
      }
      return pointCache.get(id).point;
    });
    for (const id of pointCache.keys()) {
      if (!retained.has(id)) pointCache.delete(id);
    }
  }
  return preview;
}

function undoDrawing(room, playerId, roundId) {
  if (room.phase !== "drawing" || room.game.drawerId !== playerId) {
    throw new Error("Nur der Zeichner kann während der Zeichenphase rückgängig machen.");
  }
  if (roundId !== room.game.roundId) throw new Error("Diese Aktion gehört zu einer alten Runde.");
  if (compatibleConstraint(room.game.constraint, room.settings.difficulty).allowUndo === false) {
    throw new Error("Rückgängig ist in dieser Runde verboten.");
  }
  room.drawing.pop();
}

function castVote(room, playerId, targetId) {
  if (room.phase !== "voting") throw new Error("Aktuell findet keine Abstimmung statt.");
  if (room.game.deadline !== null && Date.now() >= room.game.deadline) {
    throw new Error("Die Abstimmungszeit ist bereits abgelaufen.");
  }
  const voter = room.players.find((player) => player.id === playerId && player.alive && !player.sittingOut);
  const target = targetId === SKIP_VOTE || room.players.some((player) =>
    player.id === targetId && player.alive && !player.sittingOut
  );
  if (!voter || !target) throw new Error("Ungültige Stimme.");
  if (playerId === targetId) throw new Error("Du kannst nicht für dich selbst stimmen.");
  if (Object.hasOwn(room.game.votes, playerId)) throw new Error("Deine Stimme wurde bereits abgegeben.");
  room.game.votes[playerId] = targetId;
  completeVotingIfReady(room);
}

function completeVotingIfReady(room) {
  const voters = room.players.filter((player) => player.alive && !player.sittingOut);
  if (voters.length && voters.every((player) => Object.hasOwn(room.game.votes, player.id))) resolveVoting(room);
}

function resolveVoting(room) {
  if (room.phase !== "voting") return;
  const counts = Object.values(room.game.votes).reduce((result, targetId) => {
    result[targetId] = (result[targetId] || 0) + 1;
    return result;
  }, {});
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  const topCount = entries[0]?.[1] || 0;
  const tied = entries.length > 1 && entries[1][1] === topCount;
  const skipped = topCount > 0 && counts[SKIP_VOTE] === topCount;
  const outcome = !topCount ? "noVotes" : skipped ? "skipped" : tied ? "tie" : "ejected";
  let ejected = null;
  room.players.forEach((player) => {
    if (player.sittingOut) player.sittingOut = false;
  });
  if (outcome === "ejected") {
    ejected = room.players.find((player) => player.id === entries[0][0]);
  }
  if (ejected) {
    if (room.settings.eliminationMode === "sitout") ejected.sittingOut = true;
    else ejected.alive = false;
  }

  const reveal = {
    round: room.round,
    roundId: room.game.roundId,
    guess: room.game.guess,
    word: room.game.word,
    correct: room.game.correct,
    ejectedId: ejected?.id || null,
    ejectedName: ejected?.name || null,
    ejectedCharacter: ejected?.character || null,
    ejectionMode: ejected ? room.settings.eliminationMode : null,
    ejectionAnnounceUntil: ejected ? Date.now() + 3500 : null,
    votes: counts,
    voteChoices: { ...room.game.votes },
    voteOutcome: outcome,
    tie: tied || !topCount
  };
  reveal.cycleResults = room.game.cycleResults;
  const winner = determineWinner(room);
  const roundEnd = Date.now() + 12_000;
  room.phase = winner ? "gameover" : "result";
  room.game.deadline = roundEnd;
  room.game.lastResult = {
    ...reveal,
    winner: winner || null,
    revealWord: true
  };
  if (winner) room.game.deadline = null;
}

function determineWinner(room) {
  const goodCount = room.players.filter((p) => p.alive && p.role === "good").length;
  const saboteurCount = room.players.filter((p) => p.alive && p.role === "saboteur").length;
  if (saboteurCount === 0) return "good";
  if (saboteurCount >= goodCount) return "saboteur";
  if (room.score >= room.settings.targetScore) return "good";
  if (room.settings.winMode === "rounds" && room.round >= room.settings.maxRounds) {
    return room.score >= Math.ceil(room.round / 2) ? "good" : "saboteur";
  }
  return null;
}

function advanceTimers(room, beforeDrawingEnd) {
  if (!room.game.deadline || Date.now() < room.game.deadline) return false;
  if (room.phase === "drawing") finishDrawing(room, beforeDrawingEnd);
  else if (room.phase === "turnReveal") {
    if (room.game.cycleIndex >= room.game.cyclePlayerIds.length) {
      beginVoting(room);
    } else startTurn(room);
  } else if (room.phase === "voting") resolveVoting(room);
  else if (room.phase === "result") {
    if (determineWinner(room)) {
      room.phase = "gameover";
      room.game.deadline = null;
    } else {
      startRound(room);
    }
  }
  return true;
}

function resetToLobby(room) {
  room.phase = "lobby";
  room.round = 0;
  room.score = 0;
  room.drawing = [];
  room.game = {
    drawerId: null, word: null, constraint: null, guess: "", correct: null, guesses: {},
    votes: {}, voteStartedAt: null, deadline: null, roundId: null, usedWords: [], pendingReveal: [],
    abilityEffects: [],
    cyclePlayerIds: [],
    cycleIndex: 0,
    cycleResults: []
  };
  room.players.forEach((player) => {
    player.role = null;
    player.alive = true;
    player.sittingOut = false;
    player.ability = null;
    player.abilityUsed = false;
    player.playerAbility = null;
    player.playerAbilityUsed = false;
  });
}

function upgradeRoom(room) {
  if (room.version < 2) {
    const convertResult = (result) => ({
      ...result,
      answers: result.answers || [{
        playerId: null,
        name: "Frühere gemeinsame Antwort",
        guess: result.guess,
        correct: result.correct
      }]
    });
    const cycleResults = (room.game.cycleResults || []).map(convertResult);
    room.game.cycleResults = cycleResults;
    room.game.pendingReveal = (room.game.pendingReveal || []).map(convertResult);
    if (["drawing", "guessing", "voting"].includes(room.phase)) {
      room.score += cycleResults.filter((result) => result.correct).length;
      room.game.pendingReveal.push(...cycleResults.map((result) => ({ ...result, round: room.round })));
    }
    if (room.game.lastResult?.cycleResults) {
      room.game.lastResult.cycleResults = room.game.lastResult.cycleResults.map(convertResult);
    }
    room.game.guesses = {};
    if (room.phase === "guessing") room.game.deadline = null;
    delete room.settings.revealTiming;
    room.version = 2;
    if (["drawing", "guessing", "voting"].includes(room.phase) && room.score >= room.settings.targetScore) {
      room.phase = "gameover";
      room.game.deadline = null;
      room.game.lastResult = { winner: "good" };
    }
  }
  if (room.version < 3) {
    room.players.forEach((player) => {
      player.playerAbility = player.role === "saboteur" && player.alive && !player.sittingOut &&
        !["lobby", "gameover"].includes(room.phase) ? choosePlayerAbility(null) : null;
      player.playerAbilityUsed = false;
    });
    room.version = 3;
  }
  if (room.version < 4) {
    if (room.phase === "guessing") {
      room.phase = "drawing";
      room.game.deadline = Date.now() + room.settings.drawTime * 1000;
    }
    room.version = 4;
  }
  if (room.version < 5) {
    for (const difficulty of ["easy", "medium", "hard"]) {
      for (const suffix of ["Min", "Max"]) {
        const key = `${difficulty}Constraint${suffix}`;
        if (room.settings[key] === undefined) room.settings[key] = DEFAULT_SETTINGS[key];
      }
    }
    room.version = 5;
  }
  if (room.version < 6) {
    if (room.phase === "voting" && Number.isFinite(room.game.deadline)) {
      const startedAt = Number.isFinite(room.game.voteStartedAt)
        ? room.game.voteStartedAt : room.game.deadline - 90_000;
      room.game.deadline = Math.min(room.game.deadline, startedAt + 60_000);
    }
    room.version = 6;
  }
}

function publicState(room, viewerId) {
  const viewer = room.players.find((player) => player.id === viewerId);
  if (!viewer) throw new Error("Du gehörst nicht zu dieser Lobby.");
  const showWord = ["drawing", "guessing"].includes(room.phase) &&
    (viewer.role === "saboteur" || viewerId === room.game.drawerId);
  const eligible = guessers(room);
  const guesses = room.game.guesses || {};
  const constraint = effectiveConstraint(room.game, room.settings.difficulty);
  const targetScore = room.phase === "lobby"
    ? room.settings.targetScore
    : room.settings.targetScore;
  return {
    code: room.code,
    testMode: Boolean(room.testMode),
    testOptions: room.testMode ? {
      constraintId: room.testConstraintId,
      constraints: [
        { difficulty: "individual", options: INDIVIDUAL_CONSTRAINTS.map(({ id, label }) => ({ id: `individual-${id}`, label })) },
        ...Object.entries(CONSTRAINTS).map(([difficulty, constraints]) => ({
          difficulty, options: constraints.map(({ id, label }) => ({ id, label }))
        }))
      ],
      abilities: [...AGENT_ABILITIES.filter((ability) => ability.id !== "time-thief"), ...PLAYER_ABILITIES]
    } : null,
    hostId: room.hostId,
    phase: room.phase,
    round: room.round,
    roundId: room.game.roundId,
    wordGenerationError: room.phase === "generating" ? room.game.wordGeneration?.error || null : null,
    score: room.score,
    targetScore,
    settings: { ...room.settings, targetScore },
    maxConstraintCount: INDIVIDUAL_CONSTRAINTS.length,
    recommendedTargetScore: targetScoreFor(room.players.length),
    players: room.players.map((player) => ({
      id: player.id,
      name: player.name,
      character: CHARACTERS.find((item) => item.id === player.character) || CHARACTERS[0],
      connected: player.connected,
      alive: player.alive,
      sittingOut: player.sittingOut,
      role: room.phase === "gameover" || player.id === viewerId ? player.role : null,
      left: !player.connected && !player.alive
    })),
    me: viewerId,
    myRole: viewer.role,
    drawerId: room.game.drawerId,
    activeAbilityEffects: activeAbilityEffects(room)
      .filter((effect) => !effect.targetId || effect.targetId === viewerId)
      .map(({ id, expiresAt, startedAt }) => ({ id, expiresAt, startedAt })),
    cycleProgress: {
      current: Math.min(room.game.cycleIndex + (["drawing", "guessing", "generating"].includes(room.phase) ? 1 : 0), room.game.cyclePlayerIds.length),
      total: room.game.cyclePlayerIds.length,
      results: room.game.cycleResults
    },
    myAbility: viewer.role === "saboteur" && viewer.ability
      ? {
          ...AGENT_ABILITIES.find((ability) => ability.id === viewer.ability),
          used: viewer.abilityUsed,
          available: room.phase !== "drawing" ||
            (viewer.ability !== "tremor" || tremorAvailable(room)) &&
            (viewer.ability !== "mirror" || mirrorAvailable(room)) &&
            (viewer.ability !== "geometry" || !hasAbilityEffect(room, "geometry"))
        }
      : null,
    myPlayerAbility: viewer.role === "saboteur" && viewer.playerAbility
      ? {
          ...PLAYER_ABILITIES.find((ability) => ability.id === viewer.playerAbility),
          used: Boolean(viewer.playerAbilityUsed),
          targets: playerAbilityTargets(room, viewerId).map(({ id, name }) => ({ id, name }))
        }
      : null,
    constraint: viewerId === room.game.drawerId && room.phase === "drawing" ? constraint : null,
    inkRemaining: viewerId === room.game.drawerId && room.phase === "drawing" ? remainingInk(room) : null,
    drawingUsage: drawingUsage(room),
    word: showWord ? room.game.word : null,
    deadline: room.game.deadline,
    canGuess: !room.testMode && room.phase === "drawing" && eligible.some((player) => player.id === viewerId) &&
      room.game.deadline > Date.now() &&
      !Object.hasOwn(guesses, viewerId),
    myGuess: room.phase === "drawing" ? guesses[viewerId] || null : null,
    guessesCast: eligible.filter((player) => Object.hasOwn(guesses, player.id)).length,
    activeGuessers: eligible.length,
    hasVoted: Boolean(room.game.votes[viewerId]),
    votes: room.phase === "voting" ? { ...room.game.votes } : {},
    votesCast: Object.keys(room.game.votes).length,
    activeVoters: room.players.filter((p) => p.alive && !p.sittingOut).length,
    drawing: room.drawing.map((item) => ({ type: "pen", ...item })),
    lastResult: room.game.lastResult ? {
      round: room.game.lastResult.round,
      guess: room.game.lastResult.guess,
      correct: room.game.lastResult.correct,
      word: room.game.lastResult.word,
      ejectedId: room.game.lastResult.ejectedId,
      ejectedName: room.game.lastResult.ejectedName,
      ejectedCharacter: CHARACTERS.find((item) => item.id === room.game.lastResult.ejectedCharacter) || null,
      ejectionMode: room.game.lastResult.ejectionMode,
      ejectionAnnounceUntil: room.game.lastResult.ejectionAnnounceUntil,
      voteChoices: room.game.lastResult.voteChoices,
      voteOutcome: room.game.lastResult.voteOutcome,
      winner: room.game.lastResult.winner,
      tie: room.game.lastResult.tie,
      cycleResults: room.game.lastResult.cycleResults || []
    } : null,
    pendingReveal: room.game.pendingReveal,
    characters: CHARACTERS,
    wordPacks: [
      { id: "begriffe", label: "Allgemeine Begriffe" },
      { id: "filme", label: "Filme" },
      { id: "spiele", label: "Spiele" },
      { id: "mix", label: "Alles gemischt" },
      { id: "gemini", label: "Gemini – neue Begriffe" },
      { id: "custom", label: "Eigene Wörter" }
    ]
  };
}

module.exports = {
  addDrawingItem, addPlayer, advanceTimers, castVote, CHARACTERS, clearDrawing, commitDrawingPreview, completeWordGeneration, createDrawingPreview,
  finishDrawing, leaveRoom, newRoom, newTestRoom, publicState, resetTestDrawing, resetToLobby, resolveVoting,
  remainingInk, retryWordGeneration, sanitizeSettings, setTestAbility, setTestConstraint, SKIP_VOTE, startGame, startRound, submitGuess, undoDrawing,
  upgradeRoom, useAgentAbility, usePlayerAbility
};
