require("dotenv").config();
const path = require("node:path");
const http = require("node:http");
const express = require("express");
const helmet = require("helmet");
const { Server } = require("socket.io");
const game = require("./game");
const store = require("./store");
const { generateWord } = require("./gemini");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: false, maxHttpBufferSize: 250000 });
const publicDir = path.join(__dirname, "..", "public");

app.set("trust proxy", 1);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:"],
      connectSrc: ["'self'", "ws:", "wss:"],
      fontSrc: ["'self'", "data:"]
    }
  }
}));
app.use(express.json({ limit: "32kb" }));
app.use(express.static(publicDir));

app.get("/health", (_request, response) => {
  response.json({ ok: true, service: "darwinci" });
});

app.get("/api/config", (_request, response) => {
  response.json({
    characters: game.CHARACTERS,
    defaultSettings: require("./game").sanitizeSettings()
  });
});

app.post("/api/lobbies", async (request, response) => {
  try {
    const room = game.newRoom(request.body?.name, request.body?.character);
    if (!room.players[0].name) return response.status(400).json({ error: "Bitte einen Namen eingeben." });
    while (await store.getRoom(room.code)) room.code = randomCode();
    await store.saveRoom(room);
    response.status(201).json({ code: room.code, playerId: room.hostId });
  } catch (error) {
    response.status(400).json({ error: error.message });
  }
});

app.post("/api/test-mode", async (request, response) => {
  try {
    const room = game.newTestRoom(request.body?.character);
    while (await store.getRoom(room.code)) room.code = randomCode();
    await store.saveRoom(room);
    response.status(201).json({ code: room.code, playerId: room.hostId });
  } catch (error) {
    response.status(400).json({ error: error.message });
  }
});

app.post("/api/lobbies/:code/join", async (request, response) => {
  const code = String(request.params.code).trim().toUpperCase();
  try {
    let playerId;
    await store.withRoom(code, async (room) => {
      playerId = game.addPlayer(room, request.body?.name, request.body?.character);
    });
    response.status(201).json({ code, playerId });
  } catch (error) {
    const status = error.message === "Lobby nicht gefunden." ? 404 : 400;
    response.status(status).json({ error: error.message });
  }
});

app.get("*", (_request, response) => response.sendFile(path.join(publicDir, "index.html")));

const activeSockets = new Map();
const tickingRooms = new Set();
const generatingRooms = new Set();

function roomCode(value) {
  return String(value || "").trim().toUpperCase();
}

function randomCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  return Array.from({ length: 5 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join("");
}

function strokeKey(socketId, stroke) {
  return `${socketId}:${stroke.roundId}:${stroke.strokeId}`;
}

function finalizePendingDrawing(room) {
  const pending = [...activeSockets.entries()]
    .filter(([, session]) => session.code === room.code && session.playerId === room.game.drawerId &&
      session.drawingStroke?.roundId === room.game.roundId && session.drawingStroke.preview)
    .sort((a, b) => b[1].drawingStroke.updatedAt - a[1].drawingStroke.updatedAt);
  for (const [socketId, session] of pending) {
    const stroke = session.drawingStroke;
    const key = strokeKey(socketId, stroke);
    if (room.game.lastCommittedStroke === key) return;
    const preview = stroke.preview;
    if (preview.type !== "pen" && (!preview.from || !preview.to ||
        (preview.from.x === preview.to.x && preview.from.y === preview.to.y))) return;
    if (!game.commitDrawingPreview(room, preview)) {
      console.warn(`Live-Vorschau in Lobby ${room.code} ist nicht mehr mit den Zeichenregeln vereinbar.`);
      return;
    }
    room.game.lastCommittedStroke = key;
    return;
  }
}

async function mutateAndBroadcast(code, action) {
  const room = await store.withRoom(code, action);
  broadcastRoom(room);
  return room;
}

function broadcastRoom(room) {
  for (const socket of io.sockets.sockets.values()) {
    const data = activeSockets.get(socket.id);
    if (data?.code !== room.code) continue;
    data.drawState = {
      phase: room.phase,
      drawerId: room.game.drawerId,
      roundId: room.game.roundId,
      deadline: room.game.deadline,
      testMode: room.testMode,
      constraint: room.game.constraint,
      difficulty: room.settings.difficulty,
      inkRemaining: game.remainingInk(room),
      abilityEffects: room.game.abilityEffects || []
    };
    try {
      socket.emit("room:state", game.publicState(room, data.playerId));
    } catch {
      socket.emit("session:invalid");
      socket.disconnect();
    }
  }
  scheduleWordGeneration(room);
}

function scheduleWordGeneration(room) {
  const generation = room.game.wordGeneration;
  if (room.phase !== "generating" || !generation || generation.error || generatingRooms.has(room.code)) return;
  generatingRooms.add(room.code);
  void (async () => {
    let word;
    let generationError;
    try {
      word = await generateWord({
        topic: room.settings.wordTopic || "",
        usedWords: [...new Set([...(room.recentWords || []), ...room.game.usedWords])]
      });
    } catch (error) {
      generationError = error.message;
      console.error(`Wortgenerierung in Lobby ${room.code}: ${generationError}`);
    }
    let changed = false;
    const updated = await store.withRoom(room.code, async (current) => {
      if (current.phase !== "generating" || current.game.wordGeneration?.requestId !== generation.requestId ||
          current.game.wordGeneration.error) return;
      if (generationError) current.game.wordGeneration.error = generationError;
      else game.completeWordGeneration(current, generation.requestId, word);
      changed = true;
    });
    if (changed) broadcastRoom(updated);
  })().catch((error) => {
    console.error(`Wortgenerierung konnte nicht gespeichert werden (${room.code}):`, error.message);
  }).finally(() => generatingRooms.delete(room.code));
}

function socketAction(socket, callback) {
  return async (payload = {}) => {
    const session = activeSockets.get(socket.id);
    if (!session) return socket.emit("error:message", "Bitte zuerst einer Lobby beitreten.");
    try {
      await callback(session, payload);
    } catch (error) {
      socket.emit("error:message", error.message || "Die Aktion konnte nicht ausgeführt werden.");
    }
  };
}

function requireHost(room, playerId) {
  if (room.hostId !== playerId) throw new Error("Nur der Host kann das ändern.");
}

io.on("connection", (socket) => {
  socket.on("time:sync", (done) => {
    if (typeof done === "function") done(Date.now());
  });

  socket.on("session:join", async ({ code, playerId } = {}, done) => {
    try {
      const normalizedCode = roomCode(code);
      const room = await store.withRoom(normalizedCode, async (state) => {
        const player = state.players.find((entry) => entry.id === playerId);
        if (!player) throw new Error("Sitzung nicht gefunden.");
        player.connected = true;
      });
      socket.join(normalizedCode);
      activeSockets.set(socket.id, { code: normalizedCode, playerId });
      socket.emit("room:state", game.publicState(room, playerId));
      broadcastRoom(room);
      done?.({ ok: true });
    } catch (error) {
      done?.({ error: error.message });
    }
  });

  socket.on("lobby:update-settings", socketAction(socket, async (session, settings) => {
    await mutateAndBroadcast(session.code, async (room) => {
      requireHost(room, session.playerId);
      if (room.phase !== "lobby") throw new Error("Einstellungen können nur in der Lobby geändert werden.");
      room.settings = game.sanitizeSettings(settings, room.settings);
    });
  }));

  socket.on("lobby:update-profile", socketAction(socket, async (session, profile) => {
    await mutateAndBroadcast(session.code, async (room) => {
      if (room.phase !== "lobby") throw new Error("Der Charakter kann während des Spiels nicht geändert werden.");
      const player = room.players.find((item) => item.id === session.playerId);
      player.character = game.CHARACTERS.some((item) => item.id === profile.character)
        ? profile.character : player.character;
    });
  }));

  socket.on("lobby:leave", socketAction(socket, async (session) => {
    const room = await store.withRoom(session.code, async (state) => {
      game.leaveRoom(state, session.playerId, finalizePendingDrawing);
    });
    activeSockets.delete(socket.id);
    if (room.players.length === 0) {
      await store.deleteRoom(room.code);
    } else {
      broadcastRoom(room);
    }
    socket.emit("lobby:left", { code: room.code });
    socket.leave(room.code);
  }));

  socket.on("game:start", socketAction(socket, async (session) => {
    await mutateAndBroadcast(session.code, async (room) => {
      requireHost(room, session.playerId);
      if (room.testMode) throw new Error("Im Testmodus gibt es keine Spielrunde.");
      game.startGame(room);
    });
  }));

  socket.on("word:retry", socketAction(socket, async (session) => {
    await mutateAndBroadcast(session.code, async (room) => {
      requireHost(room, session.playerId);
      game.retryWordGeneration(room);
    });
  }));

  socket.on("test:constraint", socketAction(socket, async (session, payload) => {
    await mutateAndBroadcast(session.code, async (room) => {
      game.setTestConstraint(room, session.playerId, payload.id);
    });
  }));

  socket.on("test:ability", socketAction(socket, async (session, payload) => {
    await mutateAndBroadcast(session.code, async (room) => {
      game.setTestAbility(room, session.playerId, payload.id, payload.enabled);
    });
  }));

  socket.on("test:reset-drawing", socketAction(socket, async (session) => {
    await mutateAndBroadcast(session.code, async (room) => {
      game.resetTestDrawing(room, session.playerId);
    });
  }));

  socket.on("drawing:mark", socketAction(socket, async (session, mark) => {
    const stroke = session.drawingStroke?.roundId === mark.roundId &&
      session.drawingStroke.strokeId === mark.strokeId ? session.drawingStroke : null;
    if (stroke) stroke.pendingCommit = true;
    try {
      await mutateAndBroadcast(session.code, async (room) => {
        const key = stroke ? strokeKey(socket.id, stroke) : null;
        if (key && room.game.lastCommittedStroke === key) return;
        if (!room.testMode && room.game.deadline !== null && Date.now() >= room.game.deadline) {
          throw new Error("Die Zeichenzeit ist bereits abgelaufen.");
        }
        const authoritativePreview = game.createDrawingPreview({
          phase: room.phase,
          drawerId: room.game.drawerId,
          roundId: room.game.roundId,
          constraint: room.game.constraint,
          difficulty: room.settings.difficulty,
          inkRemaining: game.remainingInk(room),
          abilityEffects: room.game.abilityEffects || []
        }, session.playerId, mark, stroke?.points || null);
        const lastPreview = stroke?.preview;
        const finalized = mark.type !== "pen" && mark.type !== "fill" && lastPreview?.type === mark.type &&
          (lastPreview.from.x !== lastPreview.to.x || lastPreview.from.y !== lastPreview.to.y)
          ? { ...authoritativePreview, from: lastPreview.from, to: lastPreview.to, arcReversed: lastPreview.arcReversed }
          : authoritativePreview;
        game.addDrawingItem(room, session.playerId, finalized, {
          preTransformed: true,
          inkLength: authoritativePreview.inkLength
        });
        if (key) room.game.lastCommittedStroke = key;
      });
    } finally {
      if (session.drawingStroke === stroke) session.drawingStroke = null;
    }
  }));

  socket.on("drawing:preview", socketAction(socket, async (session, payload) => {
    if (payload.clear) {
      if (payload.roundId !== session.drawState?.roundId || session.drawState?.drawerId !== session.playerId) return;
      if (session.drawingStroke?.roundId === payload.roundId &&
          session.drawingStroke.strokeId === payload.strokeId &&
          !session.drawingStroke.pendingCommit) session.drawingStroke = null;
      io.to(session.code).emit("drawing:preview", { roundId: payload.roundId, preview: null });
      return;
    }
    if (!session.drawState?.testMode && session.drawState?.deadline !== null &&
        Date.now() >= session.drawState?.deadline) {
      throw new Error("Die Zeichenzeit ist bereits abgelaufen.");
    }
    let stroke = null;
    if (Number.isSafeInteger(payload.strokeId) && payload.strokeId > 0) {
      stroke = session.drawingStroke;
      if (!stroke || stroke.roundId !== payload.roundId || stroke.strokeId !== payload.strokeId) {
        stroke = { roundId: payload.roundId, strokeId: payload.strokeId, points: new Map(), preview: null };
        session.drawingStroke = stroke;
      }
    }
    const preview = game.createDrawingPreview(session.drawState, session.playerId, payload, stroke?.points || null);
    if (stroke) {
      stroke.preview = preview;
      stroke.updatedAt = Date.now();
    }
    io.to(session.code).emit("drawing:preview", { roundId: preview.roundId, strokeId: payload.strokeId, preview });
  }));

  socket.on("drawing:clear", socketAction(socket, async (session, payload) => {
    await mutateAndBroadcast(session.code, async (room) => {
      game.clearDrawing(room, session.playerId, payload.roundId);
    });
  }));

  socket.on("drawing:undo", socketAction(socket, async (session, payload) => {
    await mutateAndBroadcast(session.code, async (room) => {
      game.undoDrawing(room, session.playerId, payload.roundId);
    });
  }));

  socket.on("drawing:finish", socketAction(socket, async (session) => {
    await mutateAndBroadcast(session.code, async (room) => {
      if (room.testMode) throw new Error("Im Testmodus gibt es keine Abgabe.");
      throw new Error("Die Zeichenphase endet automatisch.");
    });
  }));

  socket.on("agent:use", socketAction(socket, async (session) => {
    await mutateAndBroadcast(session.code, async (room) => {
      game.useAgentAbility(room, session.playerId);
    });
  }));

  socket.on("agent:use-player", socketAction(socket, async (session, { targetId, roundId }) => {
    await mutateAndBroadcast(session.code, async (room) => {
      game.usePlayerAbility(room, session.playerId, targetId, roundId);
    });
  }));

  socket.on("guess:submit", socketAction(socket, async (session, { guess, roundId }) => {
    await mutateAndBroadcast(session.code, async (room) => {
      game.submitGuess(room, session.playerId, guess, roundId, finalizePendingDrawing);
    });
  }));

  socket.on("vote:cast", socketAction(socket, async (session, { targetId }) => {
    await mutateAndBroadcast(session.code, async (room) => {
      game.castVote(room, session.playerId, targetId);
    });
  }));

  socket.on("game:next", socketAction(socket, async (session) => {
    await mutateAndBroadcast(session.code, async (room) => {
      requireHost(room, session.playerId);
      if (room.phase !== "result") throw new Error("Die nächste Runde ist noch nicht bereit.");
      if (room.game.lastResult?.ejectionAnnounceUntil > Date.now()) {
        throw new Error("Bitte warte, bis die Anzeige des Abstimmungsergebnisses beendet ist.");
      }
      room.game.deadline = null;
      game.startRound(room);
    });
  }));

  socket.on("game:reset", socketAction(socket, async (session) => {
    await mutateAndBroadcast(session.code, async (room) => {
      requireHost(room, session.playerId);
      if (room.testMode) throw new Error("Im Testmodus gibt es keine Lobby.");
      if (room.game.lastResult?.ejectionAnnounceUntil > Date.now()) {
        throw new Error("Bitte warte, bis die Anzeige des Abstimmungsergebnisses beendet ist.");
      }
      game.resetToLobby(room);
    });
  }));

  socket.on("disconnect", async () => {
    const session = activeSockets.get(socket.id);
    activeSockets.delete(socket.id);
    if (!session) return;
    const anotherConnection = [...activeSockets.values()].some(
      (entry) => entry.code === session.code && entry.playerId === session.playerId
    );
    if (anotherConnection) return;
    try {
      const room = await store.withRoom(session.code, async (state) => {
        const player = state.players.find((item) => item.id === session.playerId);
        if (player) player.connected = false;
        if (state.testMode) state.updatedAt = Date.now();
      });
      if (room.phase === "lobby" && room.players.every((player) => !player.connected)) {
        await store.deleteRoom(room.code);
      } else {
        broadcastRoom(room);
      }
    } catch (error) {
      console.error("Fehler beim Abmelden:", error.message);
    }
  });
});

setInterval(async () => {
  if (tickingRooms.size) return;
  for (const room of await store.listRooms()) {
    if (room.testMode && room.players.every((player) => !player.connected) &&
        Date.now() - room.updatedAt > 60 * 60 * 1000) {
      await store.deleteRoom(room.code);
      continue;
    }
    if (
      room.phase === "lobby" &&
      room.players.every((player) => !player.connected) &&
      Date.now() - room.updatedAt > 60_000
    ) {
      await store.deleteRoom(room.code);
      continue;
    }
    if (room.phase === "generating") {
      scheduleWordGeneration(room);
      continue;
    }
    if (!["drawing", "guessing", "turnReveal", "voting", "result"].includes(room.phase)) continue;
    tickingRooms.add(room.code);
    try {
      let changed = false;
      const updated = await store.withRoom(room.code, async (current) => {
        changed = game.advanceTimers(current, finalizePendingDrawing);
      });
      if (changed) broadcastRoom(updated);
      if (updated.phase === "lobby") tickingRooms.delete(room.code);
    } catch (error) {
      console.error(`Timerfehler in ${room.code}:`, error.message);
    } finally {
      tickingRooms.delete(room.code);
    }
  }
}, 1000).unref();

const port = Number(process.env.PORT) || 3000;
store.initStore()
  .then(() => server.listen(port, () => console.log(`Darwinci läuft auf Port ${port}`)))
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });

async function shutdown() {
  server.close();
  await store.closeStore();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
