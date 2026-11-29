const originalFetch = global.fetch;
let calls = 0;
global.fetch = async (url, options) => {
  if (!String(url).startsWith("https://generativelanguage.googleapis.com/")) return originalFetch(url, options);
  calls += 1;
  const prompt = JSON.parse(options.body).contents[0].parts[0].text;
  await new Promise((resolve) => setTimeout(resolve, 500));
  if (calls === 1 && prompt.includes("Fehlerprobe")) return { ok: false, status: 429 };
  const words = prompt.includes("Videospiele")
    ? ["Spielkonsole", "Joystick", "Controller", "Spielautomat", "Rennwagen", "Stern", "Drache", "Ritter", "Pirat", "Schatzkarte", "Labyrinth", "Raumschiff"]
    : ["Fuchs", "Frosch", "Roboter", "Katze", "Kuchen", "Fahrrad", "Pirat", "Schmetterling", "Laterne", "Lokomotive", "Elefant", "Schneemann"];
  return {
    ok: true,
    json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ words }) }] } }] })
  };
};
