// Pure trip-recording logic for OBD SMART: sample collection, CSV export
// (Czech Excel format) and (de)serialisation for the localStorage backup.
// No DOM access here, so tests/trip-recorder.test.mjs can cover it in Node;
// app.js owns the button, dialogs, timer and the actual file download.

// 1 sample/second -> 6 hours. Beyond that addSample() refuses new samples
// instead of growing memory/localStorage without bound.
export const MAX_TRIP_SAMPLES = 21600;

export const TRIP_CSV_HEADER = [
  "Čas",
  "Uplynulý čas (s)",
  "Rychlost (km/h)",
  "Otáčky (ot/min)",
  "Teplota chladicí kapaliny (°C)",
  "Teplota nasávaného vzduchu (°C)",
  "Spotřeba aktuální (l/100 km)",
  "Spotřeba průměrná (l/100 km)",
  "Spotřeba volnoběh (l/h)",
  "Dojezd (km)",
  "Napětí (V)",
  "Zatížení motoru (%)",
  "Směr kompasu (°)",
  "Zeměpisná šířka",
  "Zeměpisná délka",
];

const SAMPLE_FIELDS = [
  "speedKmh", "rpm", "coolantC", "intakeC",
  "consumptionCurrent", "consumptionAverage", "consumptionIdleLph",
  "rangeKm", "voltage", "loadPercent", "headingDeg", "latitude", "longitude",
];

function finiteOrNull(value) {
  return Number.isFinite(value) ? value : null;
}

export function createTrip(startedAt = Date.now()) {
  return { startedAt, samples: [], truncated: false };
}

// snapshot: same shape as obdSnapshot() in app.js, plus optional
// headingDeg/latitude/longitude when compass/GPS already provide them.
// Missing values stay null and become empty CSV cells - never invented.
export function addSample(trip, snapshot = {}, now = Date.now()) {
  if (trip.samples.length >= MAX_TRIP_SAMPLES) {
    trip.truncated = true;
    return null;
  }
  const sample = {
    t: now,
    elapsedS: Math.max(0, Math.round((now - trip.startedAt) / 1000)),
  };
  for (const field of SAMPLE_FIELDS) sample[field] = finiteOrNull(snapshot[field]);
  trip.samples.push(sample);
  return sample;
}

export function tripDurationMs(trip, now = Date.now()) {
  if (!trip) return 0;
  const last = trip.samples[trip.samples.length - 1];
  const end = last ? Math.max(now, last.t) : now;
  return Math.max(0, end - trip.startedAt);
}

export function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  return `${h > 0 ? h + ":" : ""}${mm}:${String(s).padStart(2, "0")}`;
}

function csvNumber(value, decimals) {
  if (!Number.isFinite(value)) return "";
  const rounded = decimals === undefined ? value : Number(value.toFixed(decimals));
  return String(rounded).replace(".", ",");
}

function csvTime(timestamp) {
  const d = new Date(timestamp);
  const pad = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} `
    + `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// Semicolon separator + decimal comma + UTF-8 BOM, so Czech Excel opens
// the file with correct columns and diacritics without an import wizard.
export function buildCsv(trip) {
  const lines = [TRIP_CSV_HEADER.join(";")];
  for (const s of trip.samples) {
    lines.push([
      csvTime(s.t),
      csvNumber(s.elapsedS),
      csvNumber(s.speedKmh),
      csvNumber(s.rpm),
      csvNumber(s.coolantC),
      csvNumber(s.intakeC),
      csvNumber(s.consumptionCurrent, 2),
      csvNumber(s.consumptionAverage, 2),
      csvNumber(s.consumptionIdleLph, 2),
      csvNumber(s.rangeKm),
      csvNumber(s.voltage, 2),
      csvNumber(s.loadPercent),
      csvNumber(s.headingDeg),
      csvNumber(s.latitude, 6),
      csvNumber(s.longitude, 6),
    ].join(";"));
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

export function csvFilename(startedAt) {
  const d = new Date(startedAt);
  const pad = n => String(n).padStart(2, "0");
  return `jizda-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    + `-${pad(d.getHours())}${pad(d.getMinutes())}.csv`;
}

export function serializeTrip(trip) {
  return JSON.stringify({
    startedAt: trip.startedAt,
    truncated: !!trip.truncated,
    samples: trip.samples,
  });
}

export function deserializeTrip(text) {
  try {
    const data = JSON.parse(text);
    if (!data || !Number.isFinite(data.startedAt) || !Array.isArray(data.samples)) return null;
    const samples = data.samples.filter(s => s && Number.isFinite(s.t));
    if (!samples.length) return null;
    return {
      startedAt: data.startedAt,
      truncated: !!data.truncated,
      samples: samples.slice(0, MAX_TRIP_SAMPLES),
    };
  } catch {
    return null;
  }
}

export function tripSummary(trip, now = Date.now()) {
  return {
    durationMs: tripDurationMs(trip, now),
    sampleCount: trip ? trip.samples.length : 0,
    truncated: !!trip?.truncated,
  };
}
