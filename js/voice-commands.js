// Deterministic Czech voice-command parser for OBD SMART.
//
// This is the "intent -> action" layer of the voice assistant. It needs no
// API key and no backend: speech recognition (or typed text) goes in, a
// structured intent comes out, and app.js executes it through its tool
// registry (navigate_to, play_radio, play_apple_music, set_consumption_view,
// ...). A future LLM layer (ChatGPT / Drobek via the proxy + MCP described in
// docs/AI-ASSISTANT.md) will call exactly those tools for free-form phrasing
// this parser does not recognise, so the tool names and argument shapes here
// are the contract both layers share.
//
// parseVoiceCommand(text) returns one of:
//   {intent:"navigate_to", tool:"navigate_to", args:{destination}}
//   {intent:"play_radio", tool:"play_radio", args:{station}}   // station name
//   {intent:"stop_radio"|"next_station"|"previous_station", tool:..., args:{}}
//   {intent:"play_apple_music", tool:"play_apple_music", args:{query}} // query may be ""
//   {intent:"set_consumption_view", tool:..., args:{mode:"current"|"average"|"idle"}}
//   {intent:"set_temperature_view", tool:..., args:{mode:"coolant"|"intake"}}
//   {intent:"start_trip_recording"|"stop_trip_recording", tool:..., args:{}}
//   {intent:"query", tool:"get_obd_snapshot", args:{field:"speed"|"rpm"|"range"|"voltage"|"load"|"consumption"|"temperature"}}
//   {intent:"confirm", args:{answer:true|false}}
//   {intent:"help", args:{}}
//   {intent:"unknown", args:{}}
// Every result also carries `raw` (original text) and `normalized`.

export function normalizeCs(text) {
  return String(text ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[.,!?;:„“"()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Station aliases as spoken Czech, already normalised (no diacritics).
// Order matters: longer/more specific aliases first.
export const STATION_ALIASES = [
  { station: "Evropa 2", aliases: ["evropa 2", "evropu 2", "evropy 2", "evropa dva", "evropu dva", "evropy dva"] },
  { station: "Frekvence 1", aliases: ["frekvence 1", "frekvenci 1", "frekvence jedna", "frekvenci jedna", "frekvence jednicka", "frekvenci jednicku"] },
  { station: "Radiožurnál", aliases: ["radiozurnal", "radio zurnal", "zurnal"] },
  { station: "ČRo Dvojka", aliases: ["cro dvojka", "cro dvojku", "cesky rozhlas dvojka", "cesky rozhlas dvojku", "dvojka", "dvojku", "dvojce"] },
  { station: "KISS", aliases: ["kiss", "kis", "kisu"] },
  { station: "SPIN", aliases: ["spin", "spinu"] },
];

const PLAY_VERBS = ["pust", "spust", "zapni", "nalad", "prelad", "prepni", "hraj", "zahraj", "dej", "chci", "poslouchej"];

// Words of the original text aligned with normalised words, so a destination
// or music query keeps its diacritics ("Václavské náměstí", not "vaclavske…").
function alignedWords(raw) {
  const original = String(raw ?? "").replace(/[.,!?;:„“"()]/g, " ").split(/\s+/).filter(Boolean);
  return original.map(word => ({ original: word, normalized: normalizeCs(word) }));
}

function originalFrom(words, startIndex) {
  return words.slice(startIndex).map(w => w.original).join(" ").trim();
}

// Find a trigger phrase (array of normalised words) in the word list and
// return the index right after it, or -1.
function afterPhrase(words, phrase) {
  const parts = phrase.split(" ");
  for (let i = 0; i + parts.length <= words.length; i++) {
    if (parts.every((part, j) => words[i + j].normalized === part)) return i + parts.length;
  }
  return -1;
}

function hasWord(normalized, stems) {
  return normalized.split(" ").some(word => stems.some(stem => word.startsWith(stem)));
}

function matchStation(normalized) {
  const padded = ` ${normalized} `;
  for (const { station, aliases } of STATION_ALIASES) {
    for (const alias of aliases) {
      if (padded.includes(` ${alias} `) || padded.includes(` ${alias}`) && padded.trimEnd().endsWith(alias)) {
        return station;
      }
    }
  }
  return null;
}

const NAV_TRIGGERS = [
  "spust navigaci do", "spust navigaci na", "spust navigaci k", "spust navigaci ke",
  "zapni navigaci do", "zapni navigaci na",
  "navigace do", "navigace na",
  "naviguj me do", "naviguj me na", "naviguj do", "naviguj na", "naviguj k", "naviguj ke",
  "zaved me do", "zaved me na", "dovez me do", "dovez me na",
  "chci jet do", "chci jet na", "jedeme do", "jedeme na", "jedeme k", "jedeme ke",
  "jedu do", "jedu na", "cesta do", "cesta na",
  "najdi adresu", "vyhledej adresu", "najdi misto", "vyhledej misto",
  "cil je", "cil",
];

export function parseVoiceCommand(text) {
  const raw = String(text ?? "").trim();
  const normalized = normalizeCs(raw);
  const words = alignedWords(raw);
  const result = (intent, tool, args = {}) => ({ intent, tool, args, raw, normalized });

  if (!normalized) return result("unknown", null);

  // --- confirmation answers (only meaningful while a confirmation is open) ---
  if (/^(ano|jo|jasne|urcite|spustit|spust|potvrzuji|potvrdit|ok|okej|dobre|souhlasim)$/.test(normalized)) {
    return result("confirm", null, { answer: true });
  }
  if (/^(ne|nechci|zrusit|zrus|stop|staci|ne diky)$/.test(normalized)) {
    return result("confirm", null, { answer: false });
  }

  // --- help ---
  if (hasWord(normalized, ["pomoc", "napoved"]) || normalized.includes("co umis") || normalized.includes("jaky prikazy") || normalized.includes("jake prikazy")) {
    return result("help", null);
  }

  // --- trip recording (before radio stop: "zastav záznam" is not radio) ---
  if (normalized.includes("zaznam") || normalized.includes("zaznamenavani")) {
    if (hasWord(normalized, ["zastav", "vypni", "ukonc", "stopni", "prerus"])) {
      return result("stop_trip_recording", "stop_trip_recording");
    }
    if (hasWord(normalized, ["spust", "zapni", "zacni", "zahaj", "start"])) {
      return result("start_trip_recording", "start_trip_recording");
    }
  }

  // --- radio stop / next / previous (before station matching) ---
  if ((hasWord(normalized, ["vypni", "zastav", "stopni", "ztlum", "umlci"]) && hasWord(normalized, ["radio", "stanic", "hudb", "prehravani"]))
      || normalized === "stop" || normalized === "ticho") {
    return result("stop_radio", "stop_radio");
  }
  if (hasWord(normalized, ["dalsi", "nasledujici"]) && hasWord(normalized, ["stanic", "radio"])) {
    return result("next_station", "next_station");
  }
  if (hasWord(normalized, ["predchozi", "predesla", "zpet"]) && hasWord(normalized, ["stanic", "radio"])) {
    return result("previous_station", "previous_station");
  }

  // --- consumption view ---
  if (normalized.includes("spotreb")) {
    let mode = "current";
    if (normalized.includes("prumern")) mode = "average";
    else if (normalized.includes("volnobeh")) mode = "idle";
    else if (normalized.includes("aktualn") || normalized.includes("okamzit") || normalized.includes("soucasn")) mode = "current";
    // A pure question ("kolik je spotřeba") answers with the current value;
    // anything else switches the displayed mode.
    if (/^(kolik|jaka|jakou)/.test(normalized) && !hasWord(normalized, ["zobraz", "ukaz", "prepni", "nastav"])) {
      return result("query", "get_obd_snapshot", { field: "consumption", mode });
    }
    return result("set_consumption_view", "set_consumption_view", { mode });
  }

  // --- temperature view ---
  if (normalized.includes("teplot") || normalized.includes("chladici") || normalized.includes("nasavan")) {
    const mode = normalized.includes("nasavan") || normalized.includes("vzduch") ? "intake" : "coolant";
    if (/^(kolik|jaka|jakou)/.test(normalized) && !hasWord(normalized, ["zobraz", "ukaz", "prepni", "nastav"])) {
      return result("query", "get_obd_snapshot", { field: "temperature", mode });
    }
    return result("set_temperature_view", "set_temperature_view", { mode });
  }

  // --- navigation (before radio/music: a destination may contain anything) ---
  for (const trigger of NAV_TRIGGERS) {
    const start = afterPhrase(words, trigger);
    if (start >= 0 && start < words.length) {
      const destination = originalFrom(words, start).replace(/^(do|na|k|ke)\s+/i, "").trim();
      if (destination) return result("navigate_to", "navigate_to", { destination });
    }
  }
  if (hasWord(normalized, ["naviguj", "navigaci", "navigace"])) {
    return result("navigate_to", "navigate_to", { destination: "" });
  }

  // --- Apple Music ---
  const appleIndex = normalized.indexOf("apple music");
  if (appleIndex >= 0 || normalized.includes("applemusic")) {
    // "pusť <query> na apple music" / "pusť na apple music <query>"
    let query = "";
    const naApple = afterPhrase(words, "na apple music");
    const appleMusicEnd = afterPhrase(words, "apple music");
    if (naApple >= 0 && naApple < words.length) {
      query = originalFrom(words, naApple);
    } else if (appleMusicEnd >= 0 && appleMusicEnd < words.length) {
      query = originalFrom(words, appleMusicEnd);
    } else {
      // query sits between the play verb and "na apple music"
      const verbEnd = Math.max(...PLAY_VERBS.map(verb => afterPhrase(words, verb)), 0);
      const naIndex = words.findIndex((w, i) => i >= verbEnd && w.normalized === "na");
      if (naIndex > verbEnd) query = words.slice(verbEnd, naIndex).map(w => w.original).join(" ");
    }
    query = query.replace(/^(hudbu|hudba|pisnicku|skladbu|playlist)\s+/i, "").trim();
    return result("play_apple_music", "play_apple_music", { query });
  }

  // --- radio station by name ---
  const station = matchStation(normalized);
  if (station && (hasWord(normalized, PLAY_VERBS) || hasWord(normalized, ["radio", "stanic"]) || normalized.split(" ").length <= 3)) {
    return result("play_radio", "play_radio", { station });
  }
  if (hasWord(normalized, ["radio"]) && hasWord(normalized, PLAY_VERBS)) {
    // "pusť rádio" without a station: resume/last station is app.js's call.
    return result("play_radio", "play_radio", { station: null });
  }

  // --- generic music -> Apple Music search ---
  if (hasWord(normalized, PLAY_VERBS) && hasWord(normalized, ["hudb", "pisnick", "skladb", "playlist", "album", "interpret"])) {
    let query = "";
    const odIndex = words.findIndex(w => w.normalized === "od");
    if (odIndex >= 0 && odIndex + 1 < words.length) query = originalFrom(words, odIndex + 1);
    return result("play_apple_music", "play_apple_music", { query });
  }

  // --- OBD questions ---
  if (normalized.includes("kolik jedu") || normalized.includes("jaka je rychlost") || normalized.includes("jakou rychlosti") || normalized === "rychlost") {
    return result("query", "get_obd_snapshot", { field: "speed" });
  }
  if (normalized.includes("otacek") || normalized.includes("otacky") || normalized.includes("otacek motoru")) {
    return result("query", "get_obd_snapshot", { field: "rpm" });
  }
  if (normalized.includes("dojezd")) {
    return result("query", "get_obd_snapshot", { field: "range" });
  }
  if (normalized.includes("napeti") || normalized.includes("bateri")) {
    return result("query", "get_obd_snapshot", { field: "voltage" });
  }
  if (normalized.includes("zatizeni")) {
    return result("query", "get_obd_snapshot", { field: "load" });
  }

  return result("unknown", null);
}

export const VOICE_EXAMPLES = [
  "Naviguj na Václavské náměstí v Praze",
  "Pusť rádio Spin",
  "Spusť Evropu 2",
  "Pusť hudbu na Apple Music",
  "Zobraz aktuální spotřebu",
  "Ukaž průměrnou spotřebu",
  "Spusť záznam jízdy",
  "Kolik jedu?",
];
