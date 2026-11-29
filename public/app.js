const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const session = {
  code: sessionStorage.getItem("ss_code") || "",
  playerId: sessionStorage.getItem("ss_player") || "",
  character: localStorage.getItem("ss_character") || "fox",
  socket: null,
  room: null,
  serverClock: null,
  clockSyncPending: false,
  color: "#151927",
  width: 4,
  tool: "pen",
  drawing: false,
  points: [],
  nextPointId: 0,
  strokeId: 0,
  penLength: 0,
  draftFrom: null,
  draftTo: null,
  guessDraft: "",
  playerAbilityTarget: "",
  tunnelPosition: { x: 50, y: 50 },
  roundId: null,
  canvas: null,
  context: null,
  drawingCache: null,
  drawingCacheSource: null,
  drawingCacheItems: [],
  drawingCacheRound: null,
  pixelCanvas: null,
  remotePreview: null,
  lastPreviewAt: 0,
  blindFadeStartedAt: null,
  blindFadeFrame: null,
  constraintSettingsOpen: false,
  tab: "create"
};

const escapeHtml = (value) => String(value ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#039;");

const fillIcon = '<svg class="paint-bucket" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 13 12 5l8 8-8 8-8-8Z"/><path d="m7 10-2-2a3 3 0 0 1 4-4l4 4"/><path d="M7 16h10"/><path d="M21 16c0 1.5-2 2.5-2 4a2 2 0 0 0 4 0c0-1.5-2-2.5-2-4Z"/></svg>';

function sameRoomExcept(previous, current, ignored) {
  const omit = (room) => Object.fromEntries(Object.entries(room).filter(([key]) => !ignored.includes(key)));
  return JSON.stringify(omit(previous)) === JSON.stringify(omit(current));
}

const characters = [
  { id: "fox", label: "Fuchs", color: "#ef8354" },
  { id: "frog", label: "Frosch", color: "#67c587" },
  { id: "cat", label: "Katze", color: "#c7a3ed" },
  { id: "panda", label: "Panda", color: "#dfe4ea" },
  { id: "ghost", label: "Geist", color: "#91c8f6" },
  { id: "robot", label: "Roboter", color: "#f4bd4c" },
  { id: "wizard", label: "Magier", color: "#f08ad1" },
  { id: "unicorn", label: "Einhorn", color: "#81dfd3" }
];

function characterIcon(character) {
  return `<img class="character-icon" src="/openmoji/${encodeURIComponent(character.id)}.svg" alt="" aria-hidden="true">`;
}

function renderCharacters() {
  $("#character-picker").innerHTML = characters.map((character) => `
    <button class="character-option ${session.character === character.id ? "selected" : ""}"
      type="button" title="${character.label}" aria-label="${character.label}" data-character="${character.id}">
      ${characterIcon(character)}
    </button>`).join("");
  $$("[data-character]").forEach((button) => button.addEventListener("click", () => {
    session.character = button.dataset.character;
    localStorage.setItem("ss_character", session.character);
    renderCharacters();
    if (session.room?.phase === "lobby") session.socket.emit("lobby:update-profile", { character: session.character });
  }));
}

function toast(message) {
  const element = $("#toast");
  element.textContent = message;
  element.classList.remove("hidden");
  clearTimeout(toast.timeout);
  toast.timeout = setTimeout(() => element.classList.add("hidden"), 4500);
}

function serverNow() {
  return session.serverClock
    ? session.serverClock.time + performance.now() - session.serverClock.receivedAt
    : Date.now();
}

function syncServerClock() {
  const socket = session.socket;
  if (!socket?.connected || session.clockSyncPending) return;
  session.clockSyncPending = true;
  const socketId = socket.id;
  const sentAt = performance.now();
  socket.timeout(5000).emit("time:sync", (error, time) => {
    if (session.socket !== socket || socket.id !== socketId) return;
    session.clockSyncPending = false;
    if (error || !Number.isFinite(time)) {
      console.warn("Serverzeit konnte nicht synchronisiert werden.", error || time);
      if (!session.serverClock) toast("Serverzeit konnte nicht synchronisiert werden. Erneuter Versuch läuft.");
      return;
    }
    const receivedAt = performance.now();
    const firstSync = !session.serverClock;
    session.serverClock = { time: time + (receivedAt - sentAt) / 2, receivedAt };
    if (firstSync && session.room && !session.drawing) renderGame();
  });
}

function connect() {
  if (!window.io) {
    toast("Der Echtzeit-Client konnte nicht geladen werden. Bitte neu laden.");
    return;
  }
  session.socket = io({ reconnection: true, reconnectionDelayMax: 5000 });
  session.socket.on("connect", () => {
    session.clockSyncPending = false;
    syncServerClock();
    session.socket.emit("session:join", { code: session.code, playerId: session.playerId }, (result) => {
      if (result?.error) leaveSession();
    });
  });
  session.socket.on("room:state", (state) => {
    const previousRoom = session.room;
    if (state.testMode && session.room?.testOptions?.constraintId !== state.testOptions?.constraintId) {
      session.blindFadeStartedAt = null;
      if (state.constraint?.symmetric && session.room?.activeAbilityEffects?.some((effect) => effect.id === "mirror")) {
        toast("Spiegeltrick wurde ausgeschaltet: Bei Symmetrie ist er nicht verfügbar.");
      }
    }
    if (session.room?.roundId !== state.roundId) {
      session.drawing = false;
      session.points = [];
      session.draftFrom = null;
      session.draftTo = null;
      session.canvas = null;
      session.context = null;
      session.guessDraft = "";
      session.remotePreview = null;
      session.blindFadeStartedAt = null;
      session.lastPreviewAt = 0;
      session.playerAbilityTarget = "";
      session.tunnelPosition = { x: 50, y: 50 };
    }
    if (state.phase !== "drawing") {
      session.drawing = false;
      session.remotePreview = null;
    }
    session.room = state;
    if (state.myGuess && state.myGuess !== previousRoom?.myGuess) session.guessDraft = "";
    if (previousRoom?.phase === "drawing" && state.phase === "drawing" &&
        previousRoom.roundId === state.roundId && $("#game:not(.hidden)")) {
      const guessFields = ["canGuess", "myGuess", "guessesCast"];
      const guessingOnly = sameRoomExcept(previousRoom, state, guessFields);
      const drawingOnly = state.drawerId !== state.me &&
        sameRoomExcept(previousRoom, state, [...guessFields, "drawing", "drawingUsage"]);
      if (guessingOnly || drawingOnly) {
        if (previousRoom.myGuess !== state.myGuess || previousRoom.canGuess !== state.canGuess) updateLiveAnswer(state);
        const progress = $("#guess-progress");
        if (progress) progress.textContent = `${state.guessesCast} / ${state.activeGuessers} Antworten`;
        if (drawingOnly && !guessingOnly) redraw();
        return;
      }
    }
    if (session.drawing && state.drawerId === session.playerId &&
        !state.constraint?.tools.includes(session.tool)) {
      session.socket.emit("drawing:preview", { roundId: state.roundId, strokeId: session.strokeId, clear: true });
      session.drawing = false;
      session.points = [];
      session.remotePreview = null;
    }
    $("#entry").classList.add("hidden");
    $("#game").classList.remove("hidden");
    renderGame();
  });
  session.socket.on("error:message", toast);
  session.socket.on("drawing:preview", ({ roundId, strokeId, preview }) => {
    if (roundId !== session.room?.roundId || session.room.phase !== "drawing") return;
    session.remotePreview = preview;
    redraw();
    updateInkIndicator();
    if (preview?.inkExhausted && session.drawing &&
        session.room.drawerId === session.playerId && strokeId === session.strokeId) pointerUp();
  });
  session.socket.on("session:invalid", leaveSession);
  session.socket.on("lobby:left", () => leaveSession());
  session.socket.io.on("reconnect_attempt", () => toast("Verbindung unterbrochen – versuche wieder beizutreten…"));
}

function leaveSession() {
  session.code = "";
  session.playerId = "";
  session.room = null;
  session.serverClock = null;
  session.clockSyncPending = false;
  sessionStorage.removeItem("ss_code");
  sessionStorage.removeItem("ss_player");
  if (session.socket) session.socket.disconnect();
  session.socket = null;
  session.remotePreview = null;
  session.blindFadeStartedAt = null;
  cancelAnimationFrame(session.blindFadeFrame);
  $("#app").classList.remove("game-active");
  $(".brand").classList.remove("hidden");
  $("#game").classList.add("hidden");
  $("#entry").classList.remove("hidden");
}

async function enterLobby(event) {
  event.preventDefault();
  const submit = $("#entry-submit");
  submit.disabled = true;
  try {
    const name = $("#player-name").value.trim();
    const isJoin = session.tab === "join";
    const code = $("#lobby-code").value.trim().toUpperCase();
    if (isJoin && code.length !== 5) throw new Error("Bitte einen fünfstelligen Lobby-Code eingeben.");
    const url = isJoin ? `/api/lobbies/${encodeURIComponent(code)}/join` : "/api/lobbies";
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, character: session.character })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Lobby konnte nicht geöffnet werden.");
    session.code = result.code;
    session.playerId = result.playerId;
    sessionStorage.setItem("ss_code", result.code);
    sessionStorage.setItem("ss_player", result.playerId);
    connect();
  } catch (error) {
    toast(error.message);
  } finally {
    submit.disabled = false;
  }
}

async function enterTestMode() {
  const button = $("#start-test-mode");
  button.disabled = true;
  try {
    const response = await fetch("/api/test-mode", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ character: session.character })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Testmodus konnte nicht gestartet werden.");
    session.code = result.code;
    session.playerId = result.playerId;
    sessionStorage.setItem("ss_code", result.code);
    sessionStorage.setItem("ss_player", result.playerId);
    connect();
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
  }
}

function formatTime(deadline) {
  if (!deadline || !session.serverClock) return "–:––";
  const remaining = Math.max(0, Math.ceil((deadline - serverNow()) / 1000));
  return `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`;
}

function phaseText(phase) {
  return ({
    lobby: "Lobby", generating: "Wort wird gesucht", drawing: "Zeichenphase", guessing: "Antworten", turnReveal: "Wortauflösung",
    voting: "Abstimmung", result: "Auflösung", gameover: "Spielende"
  })[phase] || phase;
}

function renderPlayerList(room) {
  return `<div class="player-list">${room.players.map((player) => `
    <div class="player ${!player.alive ? "dead" : ""} ${!player.connected ? "offline" : ""}">
      <div class="avatar" style="background:${player.character.color}24">${characterIcon(player.character)}</div>
      <div class="player-info">
        <div class="player-name">${escapeHtml(player.name)} ${player.id === room.hostId ? '<span class="crown">♛</span>' : ""}</div>
        <div class="player-detail">${!player.alive ? "Ausgeschieden" : player.sittingOut ? "Setzt aus" : player.id === room.drawerId && room.phase === "drawing" ? "Zeichnet gerade" : player.left ? "Verlassen" : player.connected ? (room.phase === "gameover" && player.role ? player.role === "saboteur" ? "Agent" : "Crew" : "Bereit") : "Getrennt · kehrt zurück"}</div>
      </div>
      <span class="status-dot ${player.connected ? "" : "offline"}"></span>
    </div>`).join("")}</div>`;
}

function renderSettings(room) {
  const s = room.settings;
  const isHost = room.hostId === room.me;
  return `<form id="settings-form" class="settings-grid">
    <label class="setting-row">Agenten<select name="saboteurCount" ${!isHost ? "disabled" : ""}>${[1, 2, 3].map(n => `<option value="${n}" ${s.saboteurCount === n ? "selected" : ""}>${n}</option>`).join("")}</select></label>
    <label class="setting-row">Zeichenzeit<select name="drawTime" ${!isHost ? "disabled" : ""}>${[30, 45, 60, 90, 120].map(n => `<option value="${n}" ${s.drawTime === n ? "selected" : ""}>${n} Sekunden</option>`).join("")}</select></label>
    <label class="setting-row">Einschränkungen<select name="difficulty" ${!isHost ? "disabled" : ""}>
      <option value="easy" ${s.difficulty === "easy" ? "selected" : ""}>Sanft</option><option value="medium" ${s.difficulty === "medium" ? "selected" : ""}>Mittel</option><option value="hard" ${s.difficulty === "hard" ? "selected" : ""}>Fies</option>
    </select></label>
    <details class="advanced-settings constraint-settings" ${session.constraintSettingsOpen ? "open" : ""}>
      <summary>Anzahl der Einschränkungen <span>⌄</span></summary>
      <div class="advanced-grid">
        <small>Pro Zeichenzug wird eine zufällige Anzahl einzelner Einschränkungen aus demselben Pool gewählt.</small>
        ${[["easy", "Sanft"], ["medium", "Mittel"], ["hard", "Fies"]].map(([key, label]) => `<div class="constraint-range">
          <strong>${label}</strong>
          <label>Mindestens<input type="number" name="${key}ConstraintMin" min="1" max="${room.maxConstraintCount}" value="${s[`${key}ConstraintMin`]}" ${!isHost ? "disabled" : ""}></label>
          <label>Höchstens<input type="number" name="${key}ConstraintMax" min="1" max="${room.maxConstraintCount}" value="${s[`${key}ConstraintMax`]}" ${!isHost ? "disabled" : ""}></label>
        </div>`).join("")}
      </div>
    </details>
    <label class="setting-row">Formen mindestens<input type="number" name="geometryShapeMin" min="1" max="50" value="${s.geometryShapeMin ?? 5}" ${!isHost ? "disabled" : ""}><small>Untergrenze der Agentenfähigkeit Formenchaos.</small></label>
    <label class="setting-row">Formen höchstens<input type="number" name="geometryShapeMax" min="1" max="50" value="${s.geometryShapeMax ?? 12}" ${!isHost ? "disabled" : ""}><small>Obergrenze der zufällig verteilten Formen.</small></label>
    <label class="setting-row">Wunschthema<input name="wordTopic" maxlength="100" value="${escapeHtml(s.wordTopic || "")}" placeholder="z. B. Videospiele" ${!isHost ? "disabled" : ""}><small>Leer lassen für verschiedene Themen. Das Thema wird an Google Gemini gesendet.</small></label>
    <label class="setting-row score-target">Benötigte Punkte<input type="number" name="targetScore" min="1" max="20" value="${room.targetScore}" ${!isHost ? "disabled" : ""}><small>Empfehlung für ${room.players.length} Spieler: ${room.recommendedTargetScore} Punkte. Alle Antworten richtig = 1 Punkt.</small></label>
    <details class="advanced-settings" ${s.eliminationMode !== "classic" || s.winMode === "rounds" ? "open" : ""}>
      <summary>Weitere Regeln <span>⌄</span></summary>
      <div class="advanced-grid">
        <label class="setting-row">Ausscheiden<select name="eliminationMode" ${!isHost ? "disabled" : ""}><option value="classic" ${s.eliminationMode === "classic" ? "selected" : ""}>Bis zum Ende raus</option><option value="sitout" ${s.eliminationMode === "sitout" ? "selected" : ""}>Nur nächste Runde aussetzen</option></select></label>
        <label class="setting-row">Siegbedingung<select name="winMode" ${!isHost ? "disabled" : ""}><option value="score" ${s.winMode !== "rounds" ? "selected" : ""}>Punktsieg oder Enttarnung</option><option value="rounds" ${s.winMode === "rounds" ? "selected" : ""}>Zusätzlich mit Rundenmaximum</option></select></label>
        <label class="setting-row ${s.winMode === "rounds" ? "" : "hidden"}">Maximale Runden<input type="number" min="1" max="30" name="maxRounds" value="${s.maxRounds}" ${!isHost ? "disabled" : ""}></label>
      </div>
    </details>
  </form>`;
}

function lobbyView(room) {
  const isHost = room.hostId === room.me;
  const maxSaboteurs = room.players.length === 2
    ? 1
    : room.players.length < 3 ? 0 : Math.floor((room.players.length - 1) / 2);
  const warnings = room.settings.saboteurCount > maxSaboteurs
    ? `${room.players.length < 3 ? "Testmodus" : "Hinweis"}: Es werden ${maxSaboteurs} Agenten verteilt.`
    : "Alle bereit für den Start";
  return `
    <aside class="sidebar lobby-players panel"><div class="sidebar-heading"><div><span class="eyebrow">RAUMBELEGUNG</span><h3>Spieler</h3></div><strong class="count-badge">${room.players.length}/12</strong></div>${renderPlayerList(room)}</aside>
    <section class="main-stage lobby-main panel">
      <div class="lobby-hero">
        <span class="eyebrow">LOBBY IST OFFEN</span><h2>Die Runde versammelt sich</h2>
        <p>Teilt den Code und wartet, bis alle bereit sind.</p>
        <button class="invite-code" data-copy-code title="Lobby-Code kopieren"><span>LOBBY-CODE</span><strong>${room.code}</strong><b>⧉</b></button>
        <div class="waiting-seats">${room.players.map(player => `<div class="waiting-seat">${characterIcon(player.character)}<b>${escapeHtml(player.name)}</b></div>`).join("")}</div>
        <div class="ready-strip ${room.settings.saboteurCount > maxSaboteurs ? "warning" : ""}"><span class="status-dot"></span><span>${warnings}</span></div>
        ${isHost ? '<button id="start-game" class="primary start-button">Runde starten <span>→</span></button>' : '<div class="waiting-host">Der Host startet die Runde</div>'}
      </div>
    </section>
    <aside class="sidebar lobby-settings panel"><div class="sidebar-heading"><div><span class="eyebrow">KONFIGURATION</span><h3>Spielregeln</h3></div><span class="save-indicator">● Gespeichert</span></div>${renderSettings(room)}
      <p class="hint">${isHost ? "Du änderst die Regeln für alle." : "Nur der Host kann Regeln ändern."}</p>
    </aside>`;
}

function rolePanel(room) {
  const me = room.players.find((p) => p.id === room.me);
  const evil = room.myRole === "saboteur";
  return `<div class="role-card ${evil ? "saboteur" : "good"}">
    <span class="eyebrow">${evil ? "GEHEIME ROLLE" : "DEINE ROLLE"}</span>
    <h3>${evil ? "🕶 Agent" : "✦ Crew"}</h3>
    <p>${evil ? "Du kennst das Wort. Sorge glaubwürdig dafür, dass die Gruppe falsch liegt." : "Arbeite mit der Crew zusammen und enttarne die Agenten."}</p>
    ${!me.alive ? '<p class="danger-text">Du bist ausgeschieden, kannst aber weiter zusehen.</p>' : me.sittingOut ? '<p class="danger-text">Du setzt diese Runde aus.</p>' : ""}
  </div>`;
}

function inkPercent(remaining, limit) {
  return remaining <= 1e-9 ? 0 : Math.ceil(100 * Math.max(0, remaining) / limit);
}

function handicapRows(constraint, room) {
  if (!constraint) return { mode: [], effects: [] };
  const mode = [];
  const effects = [];
  const icons = { pen: "✎", line: "╱", ellipse: "◯", rectangle: "▭", triangle: "△", arc: "⌒" };
  if (constraint.limits) {
    for (const [tool, limit] of Object.entries(constraint.limits)) {
      if (limit > 0) mode.push({ icon: icons[tool] || "⌗", value: limit, title: `${limit} ${tool}` });
    }
  } else if (constraint.maxItems) {
    mode.push({ icon: "⌗", value: constraint.maxItems, title: `${constraint.maxItems} Formen` });
  }
  if (constraint.timeFactor) {
    mode.push({ icon: "⏱", value: `${Math.round(constraint.timeFactor * 100)}%`, title: "Verkürzte Zeit" });
  }
  if (constraint.mirrorX) effects.push({ icon: "⇄", title: "Gespiegelt" });
  if (constraint.symmetric) effects.push({ icon: '<svg viewBox="0 0 32 20" aria-hidden="true"><path d="M13 3 3 10 13 17Z M19 3 29 10 19 17Z"/><path d="M16 1v18" stroke-dasharray="2 2"/></svg>', title: "Symmetrisch zeichnen", svg: true });
  if (constraint.dotted) effects.push({ icon: "┄", title: "Gepunkteter Freihandstrich" });
  if (constraint.penWidth) effects.push({ icon: "⬤", title: "Dicker Pinsel" });
  if (Number.isFinite(constraint.inkLimit)) {
    effects.push({ icon: "🌢", value: `${inkPercent(room.inkRemaining, constraint.inkLimit)}%`, title: "Verbleibender Tintenvorrat", ink: true });
  }
  if (constraint.hideExisting) effects.push({ icon: '<svg viewBox="0 0 32 20" aria-hidden="true"><path d="M2 10Q16 0 30 10Q16 20 2 10Z"/><path d="M4 16L28 4"/></svg>', title: "Blind", svg: true });
  if (constraint.singleColor) effects.push({ icon: "◐", title: "Eine Farbe" });
  if (constraint.fixedColor) effects.push({ icon: "", title: "Nur Schwarz", black: true });
  if (constraint.allowUndo === false) effects.push({ icon: "↶", title: "Rückgängig verboten", forbidden: true });
  if (constraint.allowClear === false) effects.push({ icon: "🗑", title: "Leeren verboten", forbidden: true });
  if (!constraint.tools.includes("fill")) effects.push({ icon: fillIcon, title: "Füllen verboten", forbidden: true, svg: true });
  return { mode, effects };
}

function testControls(room) {
  const { constraintId, constraints, abilities } = room.testOptions;
  const groups = { individual: "Einzelne Einschränkungen", easy: "Bisherige Kombinationen · Sanft", medium: "Bisherige Kombinationen · Mittel", hard: "Bisherige Kombinationen · Fies" };
  return `<div class="test-controls">
    <span class="eyebrow">OHNE ZEITLIMIT</span><h3>Testmodus</h3>
    <p>Wähle eine echte Einschränkung oder probiere alle Werkzeuge frei aus.</p>
    <label class="setting-row">Einschränkung
      <select id="test-constraint">
        <option value="free" ${constraintId === "free" ? "selected" : ""}>Alle Werkzeuge frei</option>
        ${constraints.map((group) => `<optgroup label="${groups[group.difficulty]}">${group.options.map((option) =>
          `<option value="${escapeHtml(option.id)}" ${constraintId === option.id ? "selected" : ""}>${escapeHtml(option.label)}</option>`
        ).join("")}</optgroup>`).join("")}
      </select>
    </label>
    <h3>Agentenfähigkeiten</h3>
    <p>Zum Ein- und Ausschalten antippen. Spieler-Fähigkeiten wirken hier auf deine eigene Ansicht. Der Zeitdieb benötigt einen Countdown.</p>
    <div class="test-abilities">${abilities.map((ability) => {
      const active = room.activeAbilityEffects.some((effect) => effect.id === ability.id);
      const unavailable = ability.id === "mirror" && room.constraint?.symmetric && !active;
      const title = unavailable ? "Bei symmetrischem Zeichnen nicht verfügbar." : ability.description;
      const name = ability.id === "drawer-tunnel-vision" ? `${ability.name} · Zeichner` :
        ability.id === "tunnel-vision" ? `${ability.name} · Spieler` : ability.name;
      return `<button type="button" class="test-ability ${active ? "active" : ""}" data-test-ability="${ability.id}" aria-pressed="${active}" title="${escapeHtml(title)}" ${unavailable ? "disabled" : ""}><span>${ability.icon} ${escapeHtml(name)}</span><strong>${active ? "An" : unavailable ? "Nicht bei Symmetrie" : "Aus"}</strong></button>`;
    }).join("")}</div>
    <button id="test-reset-drawing" type="button" class="secondary">Zeichenfläche zurücksetzen</button>
  </div>`;
}

function visionEffects(room) {
  const active = (room.activeAbilityEffects || []).filter(effectIsActive);
  const isDrawing = room.phase === "drawing";
  const fog = active.find((effect) => effect.id === "player-fog" ||
    (isDrawing && room.drawerId === room.me && effect.id === "fog"));
  const flicker = active.find((effect) => effect.id === "flicker-vision");
  const playerTunnel = active.some((effect) => effect.id === "tunnel-vision");
  const drawerTunnel = isDrawing && room.drawerId === room.me &&
    active.some((effect) => effect.id === "drawer-tunnel-vision");
  return {
    fog,
    flicker,
    tunnel: playerTunnel || drawerTunnel,
    tunnelRadius: playerTunnel ? 18 : 75,
    blur: active.some((effect) => effect.id === "blurred-vision"),
    pixel: active.some((effect) => effect.id === "pixel-vision")
  };
}

function visionOverlay(room) {
  const effects = visionEffects(room);
  const delay = (effect) => effect ? Math.max(0, serverNow() - effect.startedAt) : 0;
  return `<div class="canvas-fog ${effects.fog ? "active" : ""}"${effects.fog ? ` style="animation-delay: -${delay(effects.fog)}ms"` : ""}></div>
    ${effects.tunnel ? `<div class="tunnel-mask" style="--tunnel-x:${session.tunnelPosition.x}%;--tunnel-y:${session.tunnelPosition.y}%;--tunnel-radius:${effects.tunnelRadius}px" aria-hidden="true"></div>` : ""}
    ${effects.flicker ? `<div class="flicker-mask" style="animation-delay: -${delay(effects.flicker)}ms" aria-hidden="true"></div>` : ""}`;
}

function canvasView(room) {
  const isDrawer = room.drawerId === room.me;
  const drawer = room.players.find((player) => player.id === room.drawerId);
  const constraint = room.constraint;
  const toolUsage = room.drawingUsage || {};
  const availableTools = (constraint?.tools || []).filter((tool) => {
    const limit = constraint.limits?.[tool];
    return limit === undefined || (toolUsage[tool] || 0) < limit;
  });
  if (constraint && (!availableTools.includes(session.tool) || constraint.tools.length === 0)) {
    session.tool = availableTools[0] || constraint.tools[0] || "pen";
  }
  const tools = [
    { id: "pen", icon: "✎", label: "Freihand" },
    { id: "fill", icon: fillIcon, label: "Füllen" },
    { id: "line", icon: "╱", label: "Linie" },
    { id: "ellipse", icon: "○", label: "Ellipse" },
    { id: "rectangle", icon: "□", label: "Rechteck" },
    { id: "triangle", icon: "△", label: "Dreieck" },
    { id: "arc", icon: "⌒", label: "Bogen" }
  ];
  const usage = toolUsage;
  const toolHtml = isDrawer && constraint ? tools.filter((tool) => constraint.tools.includes(tool.id)).map((tool) => {
    const limit = constraint.limits?.[tool.id];
    const remaining = limit === undefined ? null : Math.max(0, limit - (usage[tool.id] || 0));
    const exhausted = remaining === 0 || (constraint.maxItems && room.drawing.length >= constraint.maxItems) ||
      (tool.id === "pen" && Number.isFinite(room.inkRemaining) && room.inkRemaining <= 1e-9);
    const accessibleName = `${tool.label}${remaining === null ? "" : `, ${remaining} übrig`}`;
    return `<button class="tool-button ${session.tool === tool.id ? "selected" : ""}" data-tool="${tool.id}" ${exhausted ? "disabled" : ""} title="${accessibleName}" aria-label="${accessibleName}" aria-pressed="${session.tool === tool.id}">
      <b aria-hidden="true">${tool.icon}</b>${remaining === null ? "" : `<small aria-hidden="true">${remaining}</small>`}
    </button>`;
  }).join("") : "";
  const color = constraint?.fixedColor || session.color;
  const handicaps = handicapRows(constraint, room);
  const effects = visionEffects(room);
  const unavailableAbilityText = room.myAbility?.id === "tremor" ? "Nur bei Freihand" :
    room.myAbility?.id === "mirror" ? "Nicht bei Symmetrie" : "Bereits aktiv";
  const abilityCard = room.myAbility ? `<div class="ability-card ${room.myAbility.used ? "used" : ""}"><span class="eyebrow">EINMALIGE AGENTENFÄHIGKEIT</span><div class="ability-title"><b>${room.myAbility.icon}</b><strong>${escapeHtml(room.myAbility.name)}</strong></div><p>${escapeHtml(room.myAbility.description)}</p><button id="use-agent-ability" class="ability-button" ${room.myAbility.used || !room.myAbility.available ? "disabled" : ""}>${room.myAbility.used ? "Eingesetzt" : !room.myAbility.available ? unavailableAbilityText : "Jetzt einsetzen"}</button></div>` : "";
  const playerAbility = room.myPlayerAbility;
  const targetSelected = playerAbility?.targets.some((target) => target.id === session.playerAbilityTarget);
  const playerAbilityCard = playerAbility ? `<div class="ability-card ${playerAbility.used ? "used" : ""}">
    <span class="eyebrow">EINMALIGE SPIELER-FÄHIGKEIT</span><div class="ability-title"><b>${playerAbility.icon}</b><strong>${escapeHtml(playerAbility.name)}</strong></div>
    <p>${escapeHtml(playerAbility.description)}</p>
    ${playerAbility.used ? "" : `<label class="setting-row">Spieler auswählen<select id="player-ability-target"><option value="">Bitte auswählen</option>${playerAbility.targets.map((target) => `<option value="${target.id}" ${target.id === session.playerAbilityTarget ? "selected" : ""}>${escapeHtml(target.name)}</option>`).join("")}</select></label>`}
    <button id="use-player-ability" class="ability-button" ${playerAbility.used || !targetSelected ? "disabled" : ""}>${playerAbility.used ? "Eingesetzt" : playerAbility.targets.length ? "Auf Spieler einsetzen" : "Kein Ziel verfügbar"}</button>
  </div>` : "";
  const handicapItem = (item) => `<div class="handicap-item ${item.forbidden ? "forbidden" : ""} ${item.black ? "black" : ""}" title="${item.title}" aria-label="${item.title}">
    <span class="handicap-icon ${item.svg ? "svg-icon" : ""}">${item.icon}</span>
    ${item.value !== undefined ? `<strong ${item.ink ? 'id="ink-remaining"' : ""}>${item.value}</strong>` : ""}
  </div>`;
  const handicapList = `<div class="handicap-list"><div class="handicap-zone mode-zone">${handicaps.mode.map(handicapItem).join("")}</div>${handicaps.effects.length ? `<div class="handicap-zone effect-zone">${handicaps.effects.map(handicapItem).join("")}</div>` : ""}</div>`;
  const secret = room.testMode ? `<div class="role-card secret-card"><span class="eyebrow">AKTUELLE EINSCHRÄNKUNGEN</span>${handicapList}</div>` :
    room.word ? `<div class="role-card secret-card"><span class="eyebrow">${isDrawer ? "GEHEIMES WORT" : "DEIN WISSEN"}</span><div class="secret-word">${escapeHtml(room.word)}</div>${isDrawer ? handicapList : ""}</div>` : "";
  const showAnswer = !room.testMode && (!isDrawer || room.canGuess || room.myGuess);
  return `<section class="main-stage canvas-stage panel">
    <div class="canvas-wrap vision-wrap"><canvas id="drawing-canvas" class="${isDrawer ? "" : "canvas-disabled"} ${effects.blur ? "vision-blur" : ""}"></canvas>
    ${isDrawer && constraint?.symmetric ? '<div class="symmetry-guide" aria-hidden="true"></div>' : ""}
    ${visionOverlay(room)}
      <div class="canvas-caption"><span class="eyebrow">${room.testMode ? "TESTMODUS" : `RUNDE ${room.round} · ZUG ${room.cycleProgress.current}/${room.cycleProgress.total}`}</span><strong>${isDrawer ? "Du zeichnest" : `${escapeHtml(drawer?.name || "Jemand")} zeichnet`}</strong>${room.testMode ? "" : `<small id="guess-progress">${room.guessesCast} / ${room.activeGuessers} Antworten</small>`}</div>
      ${isDrawer ? `<div class="canvas-colors">${["#151927", "#ef4444", "#3b82f6", "#22c55e", "#f59e0b"].map((swatch) => `<button class="color-swatch ${color === swatch ? "selected" : ""}" data-color="${swatch}" ${constraint.fixedColor && swatch !== constraint.fixedColor ? "disabled" : ""} style="background:${swatch}" aria-label="Farbe ${swatch}"></button>`).join("")}</div>
      <div class="canvas-corrections">
        ${constraint.allowUndo === false ? "" : '<button id="undo-canvas" class="canvas-control" title="Letzte Form rückgängig" aria-label="Rückgängig"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7H5v-4"/><path d="M5 7c2.8-3 7.5-3.4 10.9-.8A7 7 0 1 1 6.2 17"/><path d="M5 7v5"/></svg></button>'}
        ${constraint.allowClear === false ? "" : '<button id="clear-canvas" class="canvas-control" title="Leinwand leeren" aria-label="Leinwand leeren">🗑</button>'}
      </div>
      <div class="canvas-bottom-tools"><div class="tool-palette">${toolHtml}</div><label class="width-control"><span>Strichstärke <b id="width-value">${constraint.penWidth && session.tool === "pen" ? constraint.penWidth : session.width}px</b></span><input id="stroke-width" type="range" min="2" max="32" step="1" value="${constraint.penWidth && session.tool === "pen" ? constraint.penWidth : session.width}" ${constraint.penWidth && session.tool === "pen" ? "disabled" : ""} aria-label="Strichstärke"></label></div>` : ""}
      ${showAnswer ? `<div id="live-answer" class="live-answer ${isDrawer ? "solo-answer" : ""}">${liveAnswerContent(room)}</div>` : ""}
    </div>
  </section>
  <aside class="sidebar mission-sidebar panel">${room.testMode ? testControls(room) : ""}${isDrawer ? "" : '<div class="sidebar-heading"><div><span class="eyebrow">ZEICHENAUFTRAG</span><h3>Deine Mission</h3></div></div>'}${secret}${abilityCard}${playerAbilityCard}
    ${room.testMode ? "" : `<div class="score-card"><span>Punktestand</span><strong>${room.score} / ${room.targetScore}</strong><small>Punkte für den Gruppensieg</small></div>`}
  </aside>`;
}

function liveAnswerContent(room) {
  if (room.canGuess) return `<form id="guess-form"><input id="guess-input" maxlength="50" value="${escapeHtml(session.guessDraft)}" placeholder="Dein Lösungswort" aria-label="Dein Lösungswort" autocomplete="off" required><button class="primary">Einloggen</button></form>`;
  if (room.myGuess) return `<span>Antwort gespeichert: <strong>${escapeHtml(room.myGuess)}</strong></span>`;
  return "<span>Du antwortest in diesem Zug nicht.</span>";
}

function updateLiveAnswer(room) {
  const answer = $("#live-answer");
  if (!answer) return;
  answer.innerHTML = liveAnswerContent(room);
  bindGuessControls(room);
}

function answerList(result) {
  return `<div class="reveal-list">${(result.answers || []).map((answer) => `<div class="answer-row"><strong>${escapeHtml(answer.name)}</strong><span>${escapeHtml(answer.guess)}</span><b class="${answer.correct ? "success-text" : "danger-text"}">${answer.correct ? "✓ Richtig" : "✕ Falsch"}</b></div>`).join("")}</div>`;
}

function turnRevealView(room) {
  const result = room.cycleProgress.results[room.cycleProgress.results.length - 1];
  return `<section class="main-stage panel"><div class="result">
    <div class="big-icon">${result.correct ? "✔️" : "❌"}</div>
    <span class="eyebrow">WORTAUFLÖSUNG</span><h2>${escapeHtml(result.word)}</h2>
    <p class="result-copy">${result.correct ? "Alle Antworten richtig – ein Punkt für die Crew!" : "Nicht alle Antworten waren richtig – kein Punkt für die Crew."}</p>
    ${answerList(result)}
    <p class="hint">Es geht automatisch weiter.</p>
  </div></section><aside class="sidebar mission-sidebar panel context-sidebar"><span class="eyebrow">PUNKTESTAND</span><h3>${room.score} / ${room.targetScore}</h3><p>Nach allen Zeichenzügen folgt die Abstimmung.</p></aside>`;
}

function generatingView(room) {
  const error = room.wordGenerationError;
  return `<section class="main-stage decision-stage panel"><div class="result" role="status">
    <span class="eyebrow">NÄCHSTER ZEICHENZUG</span>
    <h2>${error ? "Begriff konnte nicht erzeugt werden" : "Gemini sucht einen Begriff …"}</h2>
    <p class="result-copy">${error ? escapeHtml(error) : "Die Zeichenzeit beginnt, sobald der Begriff bereit ist."}</p>
    ${error && room.hostId === room.me ? '<button id="retry-word" class="primary">Erneut versuchen <span>→</span></button>' : error ? '<p class="hint">Der Host kann es erneut versuchen.</p>' : ""}
  </div></section>`;
}

function voteMarkers(room, votes, targetId) {
  const voters = Object.entries(votes || {})
    .filter(([, choice]) => choice === targetId)
    .map(([voterId]) => room.players.find((player) => player.id === voterId))
    .filter(Boolean);
  return `<div class="vote-markers" aria-label="${voters.length} Stimmen">${voters.map((player) =>
    `<span class="vote-marker" title="${escapeHtml(player.name)}" aria-label="Stimme von ${escapeHtml(player.name)}" style="background:${player.character.color}33">${characterIcon(player.character)}</span>`
  ).join("")}</div>`;
}

function voteBoard(room, votes, interactive) {
  const me = room.players.find((player) => player.id === room.me);
  const canVote = interactive && me?.alive && !me.sittingOut && !room.hasVoted &&
    (room.deadline === null || (session.serverClock && room.deadline > serverNow()));
  const choice = votes?.[room.me];
  return `<div class="vote-grid">${room.players.map((player) => {
    const unavailable = !player.alive || player.sittingOut;
    const status = !player.alive ? "Ausgeschieden" : player.sittingOut ? "Setzt aus" :
      player.id === room.me ? "Du" : !player.connected ? "Getrennt" : "Aktiv";
    return `<div class="vote-entry">
      <button type="button" class="vote-player ${unavailable ? "ineligible" : ""} ${choice === player.id ? "chosen" : ""}"
        ${interactive ? `data-vote="${escapeHtml(player.id)}"` : ""}
        ${!canVote || unavailable || player.id === room.me ? "disabled" : ""}>
        <div class="avatar" style="background:${player.character.color}24">${characterIcon(player.character)}</div>
        <div><strong>${escapeHtml(player.name)}</strong><span>${status}</span></div>
      </button>${voteMarkers(room, votes, player.id)}
    </div>`;
  }).join("")}</div>
  <div class="vote-skip-entry">
    <button type="button" class="vote-skip ${choice === "skip" ? "chosen" : ""}" ${interactive ? 'data-vote="skip"' : ""} ${!canVote ? "disabled" : ""}>Überspringen &gt;&gt;</button>
    ${voteMarkers(room, votes, "skip")}
  </div>`;
}

function voteSummary(room) {
  if (!room.lastResult?.voteChoices) return "";
  return `<details class="vote-summary" open><summary>Abstimmungsergebnis</summary>${voteBoard(room, room.lastResult.voteChoices, false)}</details>`;
}

function votingView(room) {
  return `<section class="main-stage decision-stage panel"><div class="vote-stage">
    <span class="eyebrow">LÖSUNGEN DIESER RUNDENFOLGE</span>
    <div class="vote-history">${room.cycleProgress.results.map((result, index) => `<details><summary>Zug ${index + 1}: ${escapeHtml(result.word)} · ${result.correct ? "1 Punkt" : "0 Punkte"}</summary>${answerList(result)}</details>`).join("")}</div>
    <h2>Wen haltet ihr für verdächtig?</h2><p class="result-copy">Wählt eine Person oder überspringt. Alle Stimmen sind sofort sichtbar.</p>
    ${voteBoard(room, room.votes, true)}
    <div class="vote-progress"><strong>${room.votesCast} / ${room.activeVoters}</strong> Stimmen abgegeben${room.hasVoted ? " · Deine Stimme ist gespeichert" : ""}</div>
  </div></section><aside class="sidebar mission-sidebar panel context-sidebar"><span class="eyebrow">ABSTIMMUNG</span><h3>Wer ist Agent?</h3><p>Die Abstimmung endet, sobald alle abgestimmt haben oder die 60 Sekunden ablaufen.</p></aside>`;
}

function resultView(room) {
  const result = room.lastResult;
  const skipped = result.voteOutcome === "skipped";
  const noVotes = result.voteOutcome === "noVotes";
  return `<section class="main-stage panel"><div class="result">
    <div class="big-icon">${result.ejectedName ? "🚪" : "🤝"}</div>
    <span class="eyebrow">RUNDE ${room.round} BEENDET</span>
    <h2>${result.ejectedName ? `${escapeHtml(result.ejectedName)} verlässt die Runde` : skipped ? "Abstimmung übersprungen" : noVotes ? "Keine Stimmen" : "Unentschieden"}</h2>
    <p class="result-copy">${!result.ejectedName ? "Niemand wurde entfernt." : room.settings.eliminationMode === "sitout" ? "Dieser Spieler setzt die nächste Runde aus." : "Ist damit ein Agent enttarnt?"}</p>
    ${voteSummary(room)}
    ${result.cycleResults?.length ? `<div class="cycle-results">${result.cycleResults.map((item, index) => `<div><span>Zug ${index + 1}</span><strong>${escapeHtml(item.word)}</strong><b class="${item.correct ? "success-text" : "danger-text"}">${item.correct ? "✓" : "×"}</b></div>`).join("")}</div>` : ""}
    ${room.hostId === room.me ? `<button id="next-round" class="primary" ${result.ejectionAnnounceUntil > serverNow() ? "disabled" : ""}>Nächste Runde <span>→</span></button>` : '<p class="hint">Der Host startet die nächste Runde.</p>'}
  </div></section><aside class="sidebar panel"><h3>Deine Information</h3>${rolePanel(room)}<p class="hint">Gesamtpunktzahl: <strong>${room.score}</strong></p></aside>`;
}

function gameoverView(room) {
  const result = room.lastResult;
  const goodWon = result.winner === "good";
  return `<section class="main-stage panel"><div class="result">
    <div class="big-icon">${goodWon ? "🏆" : "🕶️"}</div><span class="eyebrow">SPIEL BEENDET</span>
    <h2>${goodWon ? "Die Crew gewinnt!" : "Die Agenten gewinnen!"}</h2>
    <p class="result-copy">Nach ${room.round} Runden und ${room.score} von ${room.targetScore} Punkten stehen die geheimen Rollen fest.</p>
    ${voteSummary(room)}
    ${room.pendingReveal.map(item => `<div class="final-reveal"><h3>Runde ${item.round}: ${escapeHtml(item.word)} <span class="${item.correct ? "success-text" : "danger-text"}">${item.correct ? "✓ 1 Punkt" : "✕ 0 Punkte"}</span></h3>${answerList(item)}</div>`).join("")}
    ${room.hostId === room.me ? `<button id="reset-game" class="primary" ${result.ejectionAnnounceUntil > serverNow() ? "disabled" : ""}>Zurück in die Lobby <span>→</span></button>` : '<p class="hint">Der Host öffnet gleich die Lobby.</p>'}
  </div></section><aside class="sidebar panel"><h3>Rollen enthüllt</h3>${renderPlayerList(room)}</aside>`;
}

function renderGame() {
  const room = session.room;
  if (!room) return;
  const missionScroll = room.phase === "drawing" ? $(".mission-sidebar")?.scrollTop || 0 : 0;
  const activeInput = document.activeElement;
  const restoreGuessFocus = activeInput?.id === "guess-input" && room.phase === "drawing" && room.canGuess;
  const guessSelection = restoreGuessFocus ? [activeInput.selectionStart, activeInput.selectionEnd] : null;
  if (restoreGuessFocus) session.guessDraft = activeInput.value;
  const stage = room.phase === "lobby" ? lobbyView(room) :
    room.phase === "generating" ? generatingView(room) :
    room.phase === "drawing" ? canvasView(room) :
    room.phase === "turnReveal" ? turnRevealView(room) :
    room.phase === "voting" ? votingView(room) :
    room.phase === "result" ? resultView(room) : gameoverView(room);
  $("#app").classList.add("game-active");
  $(".brand").classList.add("hidden");
  const revealRole = !room.testMode && room.phase === "drawing" && !sessionStorage.getItem(`ss_role_${room.code}`);
  const ejection = ["result", "gameover"].includes(room.phase) && room.lastResult?.ejectedName &&
    room.lastResult.ejectedCharacter && room.lastResult.ejectionAnnounceUntil > serverNow() ? room.lastResult : null;
  const roleBadge = room.phase === "lobby" ? "" : `<div class="role-badge ${room.myRole === "saboteur" ? "saboteur" : "good"}"><span>${room.myRole === "saboteur" ? "🕶" : "✦"}</span><div><small>DEINE ROLLE</small><strong>${room.myRole === "saboteur" ? "Agent" : "Crew"}</strong></div></div>`;
  $("#game").innerHTML = `<div class="game-shell phase-${room.phase} ${room.testMode ? "test-mode" : ""}">
    <header class="game-header panel"><div class="game-brand"><span class="brand-mark">✦</span><div><strong>Darwinci</strong>${room.testMode ? '<span class="inline-code">TESTMODUS</span>' : `<button data-copy-code class="inline-code">LOBBY ${room.code}</button>`}</div></div>
      ${room.testMode ? '<div class="test-heading">Zeichnen ohne Zeitlimit</div>' : `<div class="main-timer ${room.phase === "drawing" ? "urgent" : ""}" id="phase-timer"><span>${phaseText(room.phase)} · ${room.round ? `Runde ${room.round}` : "Wartebereich"}</span><strong>${formatTime(room.deadline)}</strong></div>`}
      <div class="header-actions">${room.testMode ? "" : `<div class="goal-stat"><span>ZIEL</span><strong>${room.score === null ? "?" : room.score}/${room.targetScore}</strong></div>${roleBadge}`}<button id="leave-room" class="secondary compact" aria-label="${room.testMode ? "Testmodus verlassen" : "Lobby verlassen"}">Verlassen</button></div>
    </header>
    ${revealRole ? `<div class="role-reveal ${room.myRole === "saboteur" ? "saboteur" : "good"}"><span>${room.myRole === "saboteur" ? "🕶" : "✦"}</span><small>DEINE GEHEIME ROLLE</small><strong>${room.myRole === "saboteur" ? "Agent" : "Crew"}</strong><p>${room.myRole === "saboteur" ? "Sorge dafür, dass die Gruppe das falsche Wort einloggt." : "Ratet richtig und entlarvt die Agenten."}</p></div>` : ""}
    ${ejection ? `<div class="ejection-reveal" role="status" aria-live="polite"><div class="ejection-card"><span class="eyebrow">ABSTIMMUNGSERGEBNIS</span><div class="ejection-avatar" style="background:${ejection.ejectedCharacter.color}24" aria-label="${escapeHtml(ejection.ejectedCharacter.label)}">${characterIcon(ejection.ejectedCharacter)}</div><strong>${escapeHtml(ejection.ejectedName)}</strong><p>${ejection.ejectionMode === "sitout" ? "setzt die nächste Runde aus" : "ist ausgeschieden"}</p></div></div>` : ""}
    ${!room.testMode && room.phase !== "lobby" && room.phase !== "gameover" ? `<aside class="sidebar panel"><h3>Spieler · ${room.players.filter(p => p.alive).length} aktiv</h3>${renderPlayerList(room)}</aside>` : ""}
    ${stage}
  </div>`;
  bindGameControls();
  if (room.phase === "drawing" && $(".mission-sidebar")) $(".mission-sidebar").scrollTop = missionScroll;
  fitSecretWord();
  if (revealRole) {
    sessionStorage.setItem(`ss_role_${room.code}`, "1");
    setTimeout(() => $(".role-reveal")?.classList.add("dismissed"), 2600);
  }
  if (ejection) {
    const overlay = $(".ejection-reveal");
    setTimeout(() => {
      if (!overlay.isConnected) return;
      overlay.remove();
      const button = $("#next-round") || $("#reset-game");
      if (button) button.disabled = false;
    }, Math.max(0, ejection.ejectionAnnounceUntil - serverNow()));
  }
  if (room.phase === "drawing") setupCanvas();
  else {
    session.canvas = null;
    session.context = null;
  }
  setupVisionControls();
  const guessInput = $("#guess-input");
  if (guessInput && restoreGuessFocus) {
    guessInput.value = session.guessDraft;
    guessInput.focus();
    guessInput.setSelectionRange(guessSelection[0], guessSelection[1]);
  }
}

function fitSecretWord() {
  const word = $(".secret-word");
  if (!word) return;
  word.style.fontSize = "";
  const available = word.clientWidth;
  const required = word.scrollWidth;
  if (available && required > available) {
    const fontSize = Number.parseFloat(getComputedStyle(word).fontSize);
    word.style.fontSize = `${fontSize * available / required * 0.98}px`;
  }
}

function bindGameControls() {
  const room = session.room;
  $("#start-game")?.addEventListener("click", () => session.socket.emit("game:start"));
  $("#retry-word")?.addEventListener("click", () => session.socket.emit("word:retry"));
  $$("[data-copy-code]").forEach((button) => button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(room.code);
      toast(`Lobby-Code ${room.code} kopiert.`);
    } catch {
      toast(`Lobby-Code: ${room.code}`);
    }
  }));
  $("#leave-room")?.addEventListener("click", () => {
    if (!room.testMode && room.phase !== "lobby" && !confirm("Das laufende Spiel wirklich verlassen? Du wirst als ausgeschieden gewertet.")) return;
    session.socket.emit("lobby:leave");
  });
  $("#test-constraint")?.addEventListener("change", (event) => {
    session.socket.emit("test:constraint", { id: event.target.value });
  });
  $$("[data-test-ability]").forEach((button) => button.addEventListener("click", () => {
    session.socket.emit("test:ability", { id: button.dataset.testAbility, enabled: button.getAttribute("aria-pressed") !== "true" });
  }));
  $("#test-reset-drawing")?.addEventListener("click", () => session.socket.emit("test:reset-drawing"));
  $(".constraint-settings")?.addEventListener("toggle", (event) => {
    session.constraintSettingsOpen = event.currentTarget.open;
  });
  $("#settings-form")?.addEventListener("change", (event) => {
    const data = Object.fromEntries(new FormData(event.currentTarget));
    if (Number(data.geometryShapeMin) > Number(data.geometryShapeMax)) {
      if (event.target.name === "geometryShapeMax") data.geometryShapeMin = data.geometryShapeMax;
      else data.geometryShapeMax = data.geometryShapeMin;
    }
    for (const difficulty of ["easy", "medium", "hard"]) {
      const min = `${difficulty}ConstraintMin`;
      const max = `${difficulty}ConstraintMax`;
      if (Number(data[min]) > Number(data[max])) {
        if (event.target.name === max) data[min] = data[max];
        else data[max] = data[min];
      }
    }
    session.socket.emit("lobby:update-settings", data);
  });
  $("#next-round")?.addEventListener("click", () => session.socket.emit("game:next"));
  $("#reset-game")?.addEventListener("click", () => session.socket.emit("game:reset"));
  $("#use-agent-ability")?.addEventListener("click", () => session.socket.emit("agent:use"));
  $("#player-ability-target")?.addEventListener("change", (event) => {
    session.playerAbilityTarget = event.target.value;
    $("#use-player-ability").disabled = !session.playerAbilityTarget;
  });
  $("#use-player-ability")?.addEventListener("click", () => {
    session.socket.emit("agent:use-player", { targetId: session.playerAbilityTarget, roundId: room.roundId });
  });
  bindGuessControls(room);
  $$("[data-vote]").forEach((button) => button.addEventListener("click", () => {
    session.socket.emit("vote:cast", { targetId: button.dataset.vote });
  }));
}

function bindGuessControls(room) {
  $("#guess-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    session.socket.emit("guess:submit", { guess: $("#guess-input").value, roundId: room.roundId });
  });
  $("#guess-input")?.addEventListener("input", (event) => {
    session.guessDraft = event.target.value;
  });
}

function setupVisionControls() {
  const wrap = $(".vision-wrap");
  if (!wrap || !$(".tunnel-mask", wrap)) return;
  const move = (event) => {
    const rect = wrap.getBoundingClientRect();
    session.tunnelPosition = {
      x: Math.max(0, Math.min(100, (event.clientX - rect.left) / rect.width * 100)),
      y: Math.max(0, Math.min(100, (event.clientY - rect.top) / rect.height * 100))
    };
    const mask = $(".tunnel-mask", wrap);
    mask.style.setProperty("--tunnel-x", `${session.tunnelPosition.x}%`);
    mask.style.setProperty("--tunnel-y", `${session.tunnelPosition.y}%`);
  };
  wrap.addEventListener("pointermove", move);
  wrap.addEventListener("pointerdown", move);
}

function setupCanvas() {
  const canvas = $("#drawing-canvas");
  const context = canvas.getContext("2d");
  session.canvas = canvas;
  session.context = context;
  session.roundId = session.room.roundId;
  if (!session.room.constraint?.tools.includes(session.tool)) {
    session.tool = session.room.constraint?.tools[0] || "pen";
  }
  if (session.room.constraint?.fixedColor) session.color = session.room.constraint.fixedColor;
  else if (session.room.constraint?.singleColor && session.room.drawing.length) session.color = session.room.drawing[0].color;
  resizeCanvas();
  if (session.room.constraint?.hideExisting && session.room.drawing.length && !session.blindFadeStartedAt) {
    session.blindFadeStartedAt = performance.now() - 6000;
  }
  runBlindFade();
  redraw();
  if (session.room.drawerId !== session.room.me) return;
  $$("[data-tool]").forEach((button) => button.addEventListener("click", () => {
    session.tool = button.dataset.tool;
    $$("[data-tool]").forEach((item) => {
      item.classList.toggle("selected", item === button);
      item.setAttribute("aria-pressed", String(item === button));
    });
    const fixedWidth = session.tool === "pen" && session.room.constraint?.penWidth;
    $("#stroke-width").disabled = Boolean(fixedWidth);
    $("#stroke-width").value = fixedWidth || session.width;
    $("#width-value").textContent = `${fixedWidth || session.width}px`;
  }));
  $$("[data-color]").forEach((button) => button.addEventListener("click", () => {
    session.color = button.dataset.color;
    $$("[data-color]").forEach((item) => item.classList.toggle("selected", item === button));
  }));
  $("#stroke-width")?.addEventListener("input", (event) => {
    session.width = Number(event.target.value);
    $("#width-value").textContent = `${session.width}px`;
  });
  $("#clear-canvas")?.addEventListener("click", () => session.socket.emit("drawing:clear", { roundId: session.roundId }));
  $("#undo-canvas")?.addEventListener("click", () => session.socket.emit("drawing:undo", { roundId: session.roundId }));
  canvas.addEventListener("pointerdown", pointerDown);
  canvas.addEventListener("pointermove", pointerMove);
  canvas.addEventListener("pointerup", pointerUp);
  canvas.addEventListener("pointercancel", cancelPointer);
}

function resizeCanvas() {
  if (!session.canvas) return;
  const rect = session.canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  session.canvas.width = Math.max(1, Math.floor(rect.width * ratio));
  session.canvas.height = Math.max(1, Math.floor(rect.height * ratio));
  session.context.setTransform(ratio, 0, 0, ratio, 0, 0);
}

function redraw() {
  if (!session.canvas || !session.room) return;
  const rect = session.canvas.getBoundingClientRect();
  session.context.clearRect(0, 0, rect.width, rect.height);
  if (!session.drawingCache) {
    session.drawingCache = document.createElement("canvas");
    session.drawingCache.width = 1000;
    session.drawingCache.height = 600;
  }
  const drawingRect = { width: session.drawingCache.width, height: session.drawingCache.height };
  if (session.drawingCacheSource !== session.room.drawing) {
    const visibleContext = session.context;
    session.context = session.drawingCache.getContext("2d", { willReadFrequently: true });
    const strokes = session.room.drawing || [];
    const items = strokes.map((stroke) => JSON.stringify(stroke));
    const canAppend = session.drawingCacheRound === session.room.roundId &&
      session.drawingCacheItems.length <= items.length &&
      session.drawingCacheItems.every((item, index) => item === items[index]);
    if (!canAppend) {
      session.context.fillStyle = "#fff";
      session.context.fillRect(0, 0, drawingRect.width, drawingRect.height);
    }
    for (const stroke of strokes.slice(canAppend ? session.drawingCacheItems.length : 0)) drawShape(stroke, drawingRect);
    session.context = visibleContext;
    session.drawingCacheSource = session.room.drawing;
    session.drawingCacheItems = items;
    session.drawingCacheRound = session.room.roundId;
  }
  session.context.drawImage(session.drawingCache, 0, 0, rect.width, rect.height);
  if (session.remotePreview && session.remotePreview.roundId === session.room.roundId) {
    session.context.save();
    session.context.scale(rect.width / drawingRect.width, rect.height / drawingRect.height);
    drawShape(session.remotePreview, drawingRect);
    session.context.restore();
  }
  if (visionEffects(session.room).pixel) {
    if (!session.pixelCanvas) session.pixelCanvas = document.createElement("canvas");
    const pixelCanvas = session.pixelCanvas;
    pixelCanvas.width = 64;
    pixelCanvas.height = Math.max(1, Math.round(64 * rect.height / rect.width));
    const pixelContext = pixelCanvas.getContext("2d");
    pixelContext.drawImage(session.canvas, 0, 0, pixelCanvas.width, pixelCanvas.height);
    session.context.clearRect(0, 0, rect.width, rect.height);
    session.context.save();
    session.context.imageSmoothingEnabled = false;
    session.context.drawImage(pixelCanvas, 0, 0, rect.width, rect.height);
    session.context.restore();
  }
  // Live geometry is rendered from the server-normalized preview for every player.
}

function drawShape(shape, rect) {
  const context = session.context;
  if (shape.type === "fill") {
    floodFill(context, rect, shape.from, shape.color);
    if (shape.symmetric) floodFill(context, rect, { x: 1 - shape.from.x, y: shape.from.y }, shape.color);
    return;
  }
  drawSingleShape(shape, rect);
  if (shape.symmetric) {
    context.save();
    context.translate(rect.width, 0);
    context.scale(-1, 1);
    drawSingleShape(shape, rect);
    context.restore();
  }
}

function floodFill(context, rect, point, color) {
  const width = rect.width;
  const height = rect.height;
  const image = context.getImageData(0, 0, width, height);
  const pixels = image.data;
  const x = Math.min(width - 1, Math.max(0, Math.floor(point.x * width)));
  const y = Math.min(height - 1, Math.max(0, Math.floor(point.y * height)));
  const start = (y * width + x) * 4;
  const target = [pixels[start], pixels[start + 1], pixels[start + 2], pixels[start + 3]];
  const replacement = [1, 3, 5].map((index) => Number.parseInt(color.slice(index, index + 2), 16));
  if (target[0] === replacement[0] && target[1] === replacement[1] && target[2] === replacement[2]) return;
  const visited = new Uint8Array(width * height);
  const stack = [y * width + x];
  const matches = (index) => {
    const offset = index * 4;
    return !visited[index] && Math.abs(pixels[offset] - target[0]) <= 32 &&
      Math.abs(pixels[offset + 1] - target[1]) <= 32 &&
      Math.abs(pixels[offset + 2] - target[2]) <= 32 && pixels[offset + 3] === target[3];
  };
  while (stack.length) {
    const index = stack.pop();
    if (!matches(index)) continue;
    const row = Math.floor(index / width);
    let left = index % width;
    let right = left;
    while (left > 0 && matches(row * width + left - 1)) left -= 1;
    while (right + 1 < width && matches(row * width + right + 1)) right += 1;
    for (let column = left; column <= right; column += 1) {
      const current = row * width + column;
      const offset = current * 4;
      visited[current] = 1;
      pixels[offset] = replacement[0];
      pixels[offset + 1] = replacement[1];
      pixels[offset + 2] = replacement[2];
      pixels[offset + 3] = 255;
      if (row > 0 && matches(current - width) &&
          (column === left || !matches(current - width - 1))) stack.push(current - width);
      if (row + 1 < height && matches(current + width) &&
          (column === left || !matches(current + width - 1))) stack.push(current + width);
    }
  }
  context.putImageData(image, 0, 0);
}

function drawSingleShape(shape, rect) {
  const context = session.context;
  if (shape.type === "arc" && shape.aspect && !rect.arcAdjusted) {
    const width = rect.height * shape.aspect;
    context.save();
    context.scale(rect.width / width, 1);
    drawSingleShape(shape, { width, height: rect.height, arcAdjusted: true });
    context.restore();
    return;
  }
  context.strokeStyle = shape.color;
  context.fillStyle = shape.color;
  context.lineWidth = shape.width;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.setLineDash(shape.type === "pen" && shape.dotted ? [0, Math.max(8, shape.width * 2.5)] : []);
  if (shape.type === "pen") {
    if (!shape.points?.length) return;
    const first = shape.points[0];
    if (shape.points.length === 1) {
      context.beginPath();
      context.arc(first.x * rect.width, first.y * rect.height, shape.width / 2, 0, Math.PI * 2);
      context.fill();
      return;
    }
    context.beginPath();
    context.moveTo(first.x * rect.width, first.y * rect.height);
    for (const point of shape.points.slice(1)) context.lineTo(point.x * rect.width, point.y * rect.height);
    context.stroke();
    return;
  }
  if (!shape.from || !shape.to) return;
  const x1 = shape.from.x * rect.width;
  const y1 = shape.from.y * rect.height;
  const x2 = shape.to.x * rect.width;
  const y2 = shape.to.y * rect.height;
  context.beginPath();
  if (shape.type === "line") {
    context.moveTo(x1, y1);
    context.lineTo(x2, y2);
  } else if (shape.type === "ellipse") {
    context.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, Math.PI * 2);
  } else if (shape.type === "rectangle") {
    context.rect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
  } else if (shape.type === "triangle") {
    const left = Math.min(x1, x2);
    const right = Math.max(x1, x2);
    const top = Math.min(y1, y2);
    const bottom = Math.max(y1, y2);
    context.moveTo((left + right) / 2, top);
    context.lineTo(right, bottom);
    context.lineTo(left, bottom);
    context.closePath();
  } else if (shape.type === "arc") {
    const centerX = (x1 + x2) / 2;
    const centerY = (y1 + y2) / 2;
    const radius = Math.hypot(x2 - x1, y2 - y1) / 2;
    const start = Math.atan2(y1 - centerY, x1 - centerX);
    context.arc(centerX, centerY, radius, start, start + (shape.arcReversed ? -Math.PI : Math.PI), Boolean(shape.arcReversed));
  }
  context.stroke();
}

function pointerPoint(event) {
  const rect = session.canvas.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
    y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height))
  };
}

function pointerDown(event) {
  if (!canDrawCurrentTool()) return;
  if (session.tool === "fill") {
    startBlindFade();
    session.socket.emit("drawing:mark", {
      roundId: session.roundId, type: "fill", color: session.color,
      width: session.width, from: pointerPoint(event)
    });
    return;
  }
  session.canvas.setPointerCapture(event.pointerId);
  session.drawing = true;
  startBlindFade();
  const point = pointerPoint(event);
  session.strokeId += 1;
  session.nextPointId = 1;
  session.penLength = 0;
  session.points = [{ ...point, id: 0 }];
  session.draftFrom = point;
  session.draftTo = point;
  emitDrawingPreview(true);
  redraw();
}

function pointerMove(event) {
  if (!session.drawing) return;
  if (isFreezeActive()) {
    pointerUp();
    return;
  }
  const point = pointerPoint(event);
  session.draftTo = point;
  const finished = session.tool === "pen" && appendPenPoint(session.points, { ...point, id: session.nextPointId });
  emitDrawingPreview();
  if (finished) pointerUp();
  redraw();
}

function canDrawCurrentTool() {
  if (!session.room || session.room.drawerId !== session.playerId || session.room.phase !== "drawing") return false;
  if (isFreezeActive()) return false;
  const constraint = session.room.constraint;
  if (!constraint?.tools.includes(session.tool)) return false;
  if (session.tool === "pen" && Number.isFinite(session.room.inkRemaining) && session.room.inkRemaining <= 1e-9) return false;
  if (constraint.maxItems && session.room.drawing.length >= constraint.maxItems) return false;
  const limit = constraint.limits?.[session.tool];
  if (limit !== undefined && (session.room.drawingUsage?.[session.tool] || 0) >= limit) return false;
  return true;
}

function updateInkIndicator() {
  const indicator = $("#ink-remaining");
  const limit = session.room?.constraint?.inkLimit;
  if (!indicator || !Number.isFinite(limit)) return;
  const used = session.drawing && session.remotePreview?.type === "pen"
    ? session.remotePreview.inkLength || 0 : 0;
  indicator.textContent = `${inkPercent(session.room.inkRemaining - used, limit)}%`;
}

function isFreezeActive() {
  return Boolean(session.room?.activeAbilityEffects?.some((effect) =>
    effect.id === "freeze" && effectIsActive(effect) &&
    (serverNow() - effect.startedAt) % 5000 < 1000
  ));
}

function effectIsActive(effect) {
  return effect.expiresAt === null || effect.expiresAt > serverNow();
}

function appendPenPoint(points, point) {
  const previous = points.at(-1);
  const distance = previous ? Math.hypot(point.x - previous.x, point.y - previous.y) : 0;
  if (previous && distance < 0.0008) return false;
  const remaining = session.room.inkRemaining;
  let exhausted = false;
  if (Number.isFinite(remaining) && session.penLength + distance >= remaining && distance > 0) {
    const fraction = Math.max(0, (remaining - session.penLength) / distance);
    point = { ...point, x: previous.x + (point.x - previous.x) * fraction, y: previous.y + (point.y - previous.y) * fraction };
    exhausted = true;
  }
  session.penLength += exhausted ? remaining - session.penLength : distance;
  points.push(point);
  session.nextPointId += 1;
  if (Number.isFinite(remaining) && points.length >= 2400) return true;
  if (points.length > 2400) {
    const compacted = points.filter((_, index) => index % 2 === 0);
    if (compacted.at(-1) !== points.at(-1)) compacted.push(points.at(-1));
    points.splice(0, points.length, ...compacted);
  }
  return exhausted;
}

function pointerUp() {
  if (!session.drawing) return;
  emitDrawingPreview(true);
  session.drawing = false;
  const mark = {
    roundId: session.roundId,
    strokeId: session.strokeId,
    type: session.tool,
    color: activeHeavyInk() ? "#151927" : session.color,
    width: activeHeavyInk() ? 32 : session.width,
    aspect: session.tool === "arc" ? session.canvas.clientWidth / session.canvas.clientHeight : undefined,
    points: session.tool === "pen" ? session.points : undefined,
    from: session.tool === "pen" ? undefined : session.draftFrom,
    to: session.tool === "pen" ? undefined : session.draftTo
  };
  session.points = [];
  session.draftFrom = null;
  session.draftTo = null;
  session.socket.emit("drawing:mark", mark);
  session.socket.emit("drawing:preview", { roundId: session.roundId, strokeId: session.strokeId, clear: true });
}

function cancelPointer() {
  session.drawing = false;
  session.points = [];
  session.draftFrom = null;
  session.draftTo = null;
  session.socket.emit("drawing:preview", { roundId: session.roundId, strokeId: session.strokeId, clear: true });
  redraw();
}

function emitDrawingPreview(force = false) {
  if (!session.socket || !session.drawing) return;
  const now = performance.now();
  if (!force && now - session.lastPreviewAt < 50) return;
  session.lastPreviewAt = now;
  session.socket.emit("drawing:preview", {
    roundId: session.roundId,
    strokeId: session.strokeId,
    type: session.tool,
    color: activeHeavyInk() ? "#151927" : session.color,
    width: activeHeavyInk() ? 32 : session.width,
    aspect: session.tool === "arc" ? session.canvas.clientWidth / session.canvas.clientHeight : undefined,
    points: session.tool === "pen" ? session.points : undefined,
    from: session.tool === "pen" ? undefined : session.draftFrom,
    to: session.tool === "pen" ? undefined : session.draftTo
  });
}

function activeHeavyInk() {
  return Boolean(session.room?.activeAbilityEffects?.some((effect) =>
    effect.id === "heavy-ink" && effectIsActive(effect)
  ));
}

function startBlindFade() {
  if (!session.room?.constraint?.hideExisting || session.room.drawerId !== session.playerId) return;
  if (!session.blindFadeStartedAt) session.blindFadeStartedAt = performance.now();
  runBlindFade();
}

function runBlindFade() {
  cancelAnimationFrame(session.blindFadeFrame);
  const tick = () => {
    if (!session.canvas) return;
    const blackout = session.room?.activeAbilityEffects?.some((effect) =>
      effect.id === "blackout" && effectIsActive(effect)
    );
    if (blackout && session.room.drawerId === session.playerId) {
      session.canvas.style.opacity = "0";
      session.blindFadeFrame = requestAnimationFrame(tick);
      return;
    }
    const blind = session.room?.constraint?.hideExisting && session.room.drawerId === session.playerId;
    if (!blind || !session.blindFadeStartedAt) {
      session.canvas.style.opacity = "1";
      return;
    }
    const elapsed = performance.now() - session.blindFadeStartedAt;
    const opacity = elapsed <= 1000
      ? 1
      : Math.max(0, 1 - (elapsed - 1000) / 3000);
    session.canvas.style.opacity = String(opacity);
    if (opacity > 0) session.blindFadeFrame = requestAnimationFrame(tick);
  };
  tick();
}

$$("[data-tab]").forEach((button) => button.addEventListener("click", () => {
  session.tab = button.dataset.tab;
  $$("[data-tab]").forEach((tab) => tab.classList.toggle("active", tab === button));
  const joining = session.tab === "join";
  $("#code-field").classList.toggle("hidden", !joining);
  $("#lobby-code").required = joining;
  $("#entry-submit").innerHTML = `${joining ? "Lobby beitreten" : "Lobby erstellen"} <span>→</span>`;
}));
$("#entry-form").addEventListener("submit", enterLobby);
$("#start-test-mode").addEventListener("click", enterTestMode);
window.addEventListener("resize", () => {
  fitSecretWord();
  if (!session.canvas) return;
  resizeCanvas();
  redraw();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) syncServerClock();
});
setInterval(() => {
  if (session.room) {
    const timer = $("#phase-timer");
    if (timer) {
      const value = timer.querySelector("strong");
      if (value) value.textContent = formatTime(session.room.deadline);
    }
    updateCanvasEffects();
  }
}, 250);
setInterval(syncServerClock, 10000);

function updateCanvasEffects() {
  if (!session.canvas || session.room?.phase !== "drawing") return;
  const blackout = session.room.activeAbilityEffects?.some((effect) =>
    effect.id === "blackout" && effectIsActive(effect)
  );
  if (blackout && session.room.drawerId === session.playerId) {
    session.canvas.style.opacity = "0";
  } else if (!session.room.constraint?.hideExisting || session.room.drawerId !== session.playerId) {
    session.canvas.style.opacity = "1";
  }
  $(".canvas-fog")?.classList.toggle("active", Boolean(visionEffects(session.room).fog));
}

renderCharacters();
if (session.code && session.playerId) connect();
