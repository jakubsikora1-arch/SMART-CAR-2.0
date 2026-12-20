// Pure station-selection logic for the radio player, kept separate from
// app.js so it can be unit-tested without a browser. `current` is the index
// of the selected station or -1 when none is selected yet; `last` is the
// remembered station from a previous session (or -1).

export function nextStationIndex(current, count) {
  if (!count) return -1;
  return current < 0 ? 0 : (current + 1) % count;
}

export function previousStationIndex(current, count) {
  if (!count) return -1;
  return current <= 0 ? count - 1 : current - 1;
}

// Which station a bare "play" press should start: the current one when a
// station is already selected, otherwise the remembered last station,
// otherwise the first station. Never an error just because nothing was
// selected yet.
export function playStationIndex(current, last, count) {
  if (!count) return -1;
  if (current >= 0 && current < count) return current;
  if (last >= 0 && last < count) return last;
  return 0;
}
