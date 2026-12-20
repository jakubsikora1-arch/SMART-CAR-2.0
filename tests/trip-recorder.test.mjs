import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createTrip, addSample, buildCsv, csvFilename, formatElapsed,
  serializeTrip, deserializeTrip, tripSummary, MAX_TRIP_SAMPLES,
} from "../js/trip-recorder.js";

const START = new Date(2026, 11, 20, 16, 30, 0).getTime();

test("vzorky drží uplynulý čas a chybějící hodnoty jako null", () => {
  const trip = createTrip(START);
  addSample(trip, { speedKmh: 80, rpm: 3000, coolantC: 85 }, START);
  const second = addSample(trip, { speedKmh: 82 }, START + 1000);
  assert.equal(trip.samples.length, 2);
  assert.equal(second.elapsedS, 1);
  assert.equal(second.rpm, null);
  assert.equal(second.latitude, null);
});

test("CSV má českou hlavičku, středníky a desetinné čárky", () => {
  const trip = createTrip(START);
  addSample(trip, {
    speedKmh: 80, rpm: 3000, coolantC: 85, intakeC: 24,
    consumptionCurrent: 6.8, consumptionAverage: 6.2, consumptionIdleLph: 0.9,
    rangeKm: 480, voltage: 14.2, loadPercent: 32, headingDeg: 342,
    latitude: 50.075538, longitude: 14.4378,
  }, START);
  addSample(trip, {}, START + 1000);
  const csv = buildCsv(trip);
  const lines = csv.replace(/^\uFEFF/, "").trimEnd().split("\r\n");
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^Čas;Uplynulý čas \(s\);Rychlost \(km\/h\);/);
  assert.match(lines[0], /Zeměpisná délka$/);
  assert.equal(
    lines[1],
    "2026-12-20 16:30:00;0;80;3000;85;24;6,8;6,2;0,9;480;14,2;32;342;50,075538;14,4378",
  );
  // Chybějící hodnoty = prázdné buňky, nic vymyšleného.
  assert.equal(lines[2], "2026-12-20 16:30:01;1;;;;;;;;;;;;;");
});

test("název souboru podle začátku záznamu", () => {
  assert.equal(csvFilename(START), "jizda-2026-12-20-1630.csv");
});

test("formatElapsed mm:ss i h:mm:ss", () => {
  assert.equal(formatElapsed(0), "0:00");
  assert.equal(formatElapsed(65_000), "1:05");
  assert.equal(formatElapsed(3_725_000), "1:02:05");
});

test("serializace pro localStorage zálohu a zpět", () => {
  const trip = createTrip(START);
  addSample(trip, { speedKmh: 50 }, START);
  const restored = deserializeTrip(serializeTrip(trip));
  assert.equal(restored.startedAt, START);
  assert.equal(restored.samples.length, 1);
  assert.equal(restored.samples[0].speedKmh, 50);
  assert.equal(deserializeTrip("neplatný json"), null);
  assert.equal(deserializeTrip('{"startedAt":1,"samples":[]}'), null);
});

test("shrnutí a limit počtu vzorků", () => {
  const trip = createTrip(START);
  addSample(trip, {}, START);
  addSample(trip, {}, START + 5000);
  assert.deepEqual(tripSummary(trip, START + 5000), {
    durationMs: 5000, sampleCount: 2, truncated: false,
  });
  const full = createTrip(START);
  full.samples = Array.from({ length: MAX_TRIP_SAMPLES }, (_, i) => ({ t: START + i * 1000 }));
  assert.equal(addSample(full, {}, START + MAX_TRIP_SAMPLES * 1000), null);
  assert.equal(full.truncated, true);
});
