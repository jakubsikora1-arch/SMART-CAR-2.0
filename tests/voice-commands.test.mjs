import { test } from "node:test";
import assert from "node:assert/strict";
import { parseVoiceCommand, normalizeCs } from "../js/voice-commands.js";

const cases = [
  // navigace (s diakritikou i bez, cíl si drží původní pravopis)
  ["Naviguj na Václavské náměstí v Praze", "navigate_to", { destination: "Václavské náměstí v Praze" }],
  ["naviguj do Brna", "navigate_to", { destination: "Brna" }],
  ["Jedeme do Českých Budějovic", "navigate_to", { destination: "Českých Budějovic" }],
  ["jedeme na letiste Vaclava Havla", "navigate_to", { destination: "letiste Vaclava Havla" }],
  ["Spusť navigaci do Plzně", "navigate_to", { destination: "Plzně" }],
  ["Najdi adresu Dlouhá 12, Praha", "navigate_to", { destination: "Dlouhá 12 Praha" }],
  ["zaveď mě na Karlův most", "navigate_to", { destination: "Karlův most" }],
  // rádio
  ["Pusť rádio Spin", "play_radio", { station: "SPIN" }],
  ["spust evropu dva", "play_radio", { station: "Evropa 2" }],
  ["Zapni Radiožurnál", "play_radio", { station: "Radiožurnál" }],
  ["přepni na Frekvenci 1", "play_radio", { station: "Frekvence 1" }],
  ["pusť frekvenci jedna", "play_radio", { station: "Frekvence 1" }],
  ["Nalaď Kiss", "play_radio", { station: "KISS" }],
  ["pusť Dvojku", "play_radio", { station: "ČRo Dvojka" }],
  ["pusť rádio", "play_radio", { station: null }],
  ["Vypni rádio", "stop_radio", {}],
  ["zastav radio", "stop_radio", {}],
  ["Další stanice", "next_station", {}],
  ["předchozí stanice", "previous_station", {}],
  // Apple Music
  ["Pusť Apple Music", "play_apple_music", { query: "" }],
  ["spusť hudbu", "play_apple_music", { query: "" }],
  ["Pusť Kabát na Apple Music", "play_apple_music", { query: "Kabát" }],
  ["pusť na apple music lucie bila", "play_apple_music", { query: "lucie bila" }],
  ["zahraj hudbu od Chinaski", "play_apple_music", { query: "Chinaski" }],
  // spotřeba a teplota
  ["Zobraz aktuální spotřebu", "set_consumption_view", { mode: "current" }],
  ["ukaž průměrnou spotřebu", "set_consumption_view", { mode: "average" }],
  ["spotreba pri volnobehu", "set_consumption_view", { mode: "idle" }],
  ["přepni na aktuální spotřebu", "set_consumption_view", { mode: "current" }],
  ["kolik je spotřeba", "query", { field: "consumption", mode: "current" }],
  ["zobraz teplotu chladicí kapaliny", "set_temperature_view", { mode: "coolant" }],
  ["ukaž teplotu nasávaného vzduchu", "set_temperature_view", { mode: "intake" }],
  // dotazy na data
  ["Kolik jedu?", "query", { field: "speed" }],
  ["jaký je dojezd", "query", { field: "range" }],
  ["kolik je otáček", "query", { field: "rpm" }],
  // záznam jízdy
  ["Spusť záznam jízdy", "start_trip_recording", {}],
  ["zapni zaznam jizdy", "start_trip_recording", {}],
  ["začni zaznamenávání jízdy", "start_trip_recording", {}],
  ["Zastav záznam jízdy", "stop_trip_recording", {}],
  ["vypni zaznam", "stop_trip_recording", {}],
  ["ukonči záznam jízdy", "stop_trip_recording", {}],
  // potvrzení a pomoc
  ["ano", "confirm", { answer: true }],
  ["ne", "confirm", { answer: false }],
  ["co umíš", "help", {}],
  // nerozpoznané
  ["otevři okno", "unknown", {}],
  ["jaké bude zítra počasí", "unknown", {}],
  ["", "unknown", {}],
];

for (const [input, intent, args] of cases) {
  test(`„${input}“ -> ${intent}`, () => {
    const parsed = parseVoiceCommand(input);
    assert.equal(parsed.intent, intent, `intent pro „${input}“`);
    assert.deepEqual(parsed.args, args, `args pro „${input}“`);
  });
}

test("normalizeCs odstraňuje diakritiku a interpunkci", () => {
  assert.equal(normalizeCs("Pusť Rádiožurnál, prosím!"), "pust radiozurnal prosim");
});
