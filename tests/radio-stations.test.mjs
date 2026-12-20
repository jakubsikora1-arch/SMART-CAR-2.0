import { test } from "node:test";
import assert from "node:assert/strict";
import { nextStationIndex, previousStationIndex, playStationIndex } from "../js/radio-stations.js";

const COUNT = 6;

test("next without a selected station picks the first station", () => {
  assert.equal(nextStationIndex(-1, COUNT), 0);
});

test("next advances and wraps around", () => {
  assert.equal(nextStationIndex(0, COUNT), 1);
  assert.equal(nextStationIndex(COUNT - 1, COUNT), 0);
});

test("previous without a selected station picks the last station", () => {
  assert.equal(previousStationIndex(-1, COUNT), COUNT - 1);
});

test("previous goes back and wraps around", () => {
  assert.equal(previousStationIndex(3, COUNT), 2);
  assert.equal(previousStationIndex(0, COUNT), COUNT - 1);
});

test("bare play without a selected station starts the first station", () => {
  assert.equal(playStationIndex(-1, -1, COUNT), 0);
});

test("bare play restarts the remembered last station", () => {
  assert.equal(playStationIndex(-1, 2, COUNT), 2);
});

test("bare play keeps the current station when one is selected", () => {
  assert.equal(playStationIndex(4, 2, COUNT), 4);
});

test("out-of-range remembered station falls back to the first", () => {
  assert.equal(playStationIndex(-1, 99, COUNT), 0);
  assert.equal(playStationIndex(-1, -5, COUNT), 0);
});

test("empty station list yields -1", () => {
  assert.equal(nextStationIndex(-1, 0), -1);
  assert.equal(previousStationIndex(-1, 0), -1);
  assert.equal(playStationIndex(-1, -1, 0), -1);
});
