#!/usr/bin/env node
/* BurnLog summary parser + totals mapping tests. Run: node tools/summary_test.js */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const ctx = { console, window: {}, globalThis: {} };
ctx.window = ctx;
ctx.globalThis = ctx;
ctx.self = ctx;
vm.createContext(ctx);
for (const f of ['js/db.js', 'js/calc.js', 'js/charts.js', 'js/summary.js']) {
  vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
}
const SUM = ctx.BLSummary, C = ctx.BLCalc, CH = ctx.BLCharts;

let passed = 0, failed = 0;
function assert(cond, msg) {
  if (cond) { passed++; return; }
  failed++;
  console.error('FAIL:', msg);
}
function almost(a, b, eps, msg) { assert(Math.abs(a - b) <= (eps || 0.05), msg + ` (got ${a}, expected ${b})`); }
function entryFrom(text, extra) {
  const parsed = SUM.parse(text);
  const mapped = SUM.mapToWorkout(parsed, extra || {});
  const ex = C.byId[mapped.exId];
  const c = C.compute(ex, mapped.input, { weightKg: 81.65, formula: 'gross' });
  const entry = {
    date: '2026-12-19', ts: '2026-12-19T12:00:00.000Z', exId: ex.id, name: mapped.name, code: c.code, cat: ex.cat,
    met: c.met, mode: c.mode, durationMin: +c.durationMin.toFixed(3),
    distanceKm: c.distanceKm ? +c.distanceKm.toFixed(4) : (mapped.distanceKm ? +mapped.distanceKm.toFixed(4) : null),
    speedKmh: c.speedKmh, weightKg: 81.65, formula: 'gross', kcal: +c.kcal.toFixed(1), estimate: c.estimate,
    source: 'photo', note: mapped.note,
  };
  return { parsed, mapped, entry, calc: c };
}

const treadmill = `
WORKOUT SUMMARY
TIME 32:15
DISTANCE 3.42 MI
CALORIES 387
AVG SPEED 6.4 MPH
AVG PACE 9:22
INCLINE 1.5%
AVG HR 142
`;

const treadmillWalk = `
NordicTrack
Duration 45:00
Distance 2.10 mi
Avg Speed 2.8 mph
Incline 2.0%
Calories 198
`;

const pelotonBike = `
Peloton
30 min Pop Ride
Total Output 312 kJ
Distance 8.21 mi
Calories 425
Avg Output 173 watts
Avg Cadence 82 rpm
Avg Resistance 42%
Avg Speed 16.4 mph
`;

const pelotonTread = `
Peloton Tread
20 min Run
Distance 2.15 mi
Elevation 48 ft
Avg Pace 9:18
Avg Speed 6.5 mph
Avg Incline 1.2%
Calories 298
Output 156 kJ
`;

const stackedPeloton = `
PELOTON
Total Output
286 kJ
Distance
7.40 mi
Calories
401
Avg Output
160 watts
Avg Cadence
78 rpm
Duration
30:00
`;

const ocrNoise = `
Pe1oton Bike
Tota1 Output  298 kJ
Distance  7.85 ml
Calories  390
Avg Output  165 watts
Avg Cadence  80 rpm
Duration  30:00
`;

const metricTread = `
Life Fitness
TIME 28:30
DISTANCE 5.10 KM
CALORIES 310
SPEED 10.7 KM/H
INCLINE 1.0%
`;

const elliptical = `
Elliptical
Duration 25:00
Calories 240
Avg Speed 4.2 mph
Distance 1.75 mi
`;

const rower = `
Concept2 Rower
Time 20:00
Distance 4500 m
Calories 265
Avg Pace 2:13 /500m
`;

// --- source differentiation ---
assert(SUM.parse(treadmill).source === 'treadmill', 'treadmill console detected');
assert(SUM.parse(treadmillWalk).source === 'treadmill', 'NordicTrack walk detected as treadmill');
assert(SUM.parse(pelotonBike).source === 'peloton_bike', 'Peloton Bike detected');
assert(SUM.parse(pelotonTread).source === 'peloton_tread', 'Peloton Tread detected');
assert(SUM.parse(stackedPeloton).source === 'peloton_bike', 'stacked Peloton Bike labels detected');
assert(SUM.parse(ocrNoise).source === 'peloton_bike', 'OCR-noisy Peloton Bike still detected');
assert(SUM.parse('30 min Pop Ride\n30:00\n312 kJ\n8.21 mi\n425\n173 watts\n82 rpm\n42%').source === 'peloton_bike', 'Peloton Bike inferred from kJ + watts when title is missed');
assert(SUM.parse('30 min Pop Ride\n30:00\n312 kJ\n8.21 mi\n425\n173 watts\n82 rpm\n42%').metrics.deviceKcal === 425, 'lone calorie number recovered when label is missed');

// white-background / minimal clean summaries
{
  const p = SUM.parse('WORKOUT SUMMARY\nTIME 32:15\nDISTANCE 3.42 MI\nCALORIES 387\nAVG SPEED 6.4 MPH\nINCLINE 1.5%');
  assert(p.ok && p.source === 'treadmill', 'clean labeled white treadmill summary parses');
  almost(p.metrics.durationMin, 32.25, 0.02, 'clean white duration');
}
{
  const p = SUM.parse('32:15\n3.42 miles\n387 calories');
  assert(p.status !== 'unreadable', 'minimal unlabeled white summary is not thrown away');
  almost(p.metrics.durationMin, 32.25, 0.02, 'bare 32:15 clock used as duration');
  almost(p.metrics.distanceMi, 3.42, 0.01, 'minimal distance');
  assert(p.metrics.deviceKcal === 387, 'minimal calories');
  assert(p.ok, 'minimal white summary has enough to log');
}
{
  const p = SUM.parse('Peloton\n30 min Pop Ride\nDURATION\n30:00\nTOTAL OUTPUT\n312 kJ\nDISTANCE\n8.21 mi\nCALORIES\n425\nAVG OUTPUT\n173 watts\nAVG CADENCE\n82 rpm');
  assert(p.source === 'peloton_bike' && p.ok, 'light-mode Peloton Bike layout parses');
}
{
  const p = SUM.parse('AVG PACE 9:22\nDISTANCE 3.42 MI');
  assert(p.metrics.durationMin == null || p.metrics.durationMin > 20, 'pace clock is not treated as a short workout duration');
}
assert(SUM.parse(elliptical).source === 'elliptical', 'elliptical fallback source');
assert(SUM.parse(metricTread).source === 'treadmill', 'metric treadmill detected');
assert(SUM.parse(treadmill).source !== SUM.parse(pelotonBike).source, 'treadmill and Peloton Bike differ');
assert(SUM.parse(pelotonBike).source !== SUM.parse(pelotonTread).source, 'Peloton Bike and Tread differ');

// --- metric extraction ---
{
  const p = SUM.parse(treadmill);
  almost(p.metrics.durationMin, 32.25, 0.02, 'treadmill duration 32:15');
  almost(p.metrics.distanceMi, 3.42, 0.01, 'treadmill distance');
  assert(p.metrics.deviceKcal === 387, 'treadmill calories');
  almost(p.metrics.speedMph, 6.4, 0.05, 'treadmill speed');
  almost(p.metrics.inclinePct, 1.5, 0.01, 'treadmill incline');
  assert(p.metrics.heartRate === 142, 'treadmill HR');
  assert(p.ok, 'treadmill parse ok');
}
{
  const p = SUM.parse(pelotonBike);
  almost(p.metrics.durationMin, 30, 0.05, 'Peloton Bike duration from 30 min');
  almost(p.metrics.distanceMi, 8.21, 0.01, 'Peloton Bike distance');
  assert(p.metrics.deviceKcal === 425, 'Peloton Bike calories');
  almost(p.metrics.outputKj, 312, 0.1, 'Peloton total output');
  assert(p.metrics.avgWatts === 173, 'Peloton avg watts');
  assert(p.metrics.cadenceRpm === 82, 'Peloton cadence');
  almost(p.metrics.resistancePct, 42, 0.1, 'Peloton resistance');
}
{
  const p = SUM.parse(pelotonTread);
  almost(p.metrics.durationMin, 20, 0.05, 'Peloton Tread duration');
  almost(p.metrics.distanceMi, 2.15, 0.01, 'Peloton Tread distance');
  almost(p.metrics.speedMph, 6.5, 0.05, 'Peloton Tread speed');
  almost(p.metrics.inclinePct, 1.2, 0.01, 'Peloton Tread incline');
  assert(p.metrics.deviceKcal === 298, 'Peloton Tread calories');
}
{
  const p = SUM.parse(stackedPeloton);
  almost(p.metrics.durationMin, 30, 0.05, 'stacked duration');
  almost(p.metrics.outputKj, 286, 0.1, 'stacked output');
  almost(p.metrics.distanceMi, 7.4, 0.01, 'stacked distance');
  assert(p.metrics.avgWatts === 160, 'stacked watts');
}
{
  const p = SUM.parse(ocrNoise);
  almost(p.metrics.distanceMi, 7.85, 0.01, 'OCR ml→mi distance');
  assert(p.metrics.deviceKcal === 390, 'OCR calories');
  almost(p.metrics.durationMin, 30, 0.05, 'OCR duration');
}
{
  const p = SUM.parse(metricTread);
  almost(p.metrics.durationMin, 28.5, 0.02, 'metric duration');
  almost(p.metrics.distanceMi, 5.10 / 1.609344, 0.02, 'km distance converted to miles');
  almost(p.metrics.speedMph, 10.7 / 1.609344, 0.05, 'km/h converted to mph');
}
{
  const p = SUM.parse('blur');
  assert(p.status === 'unreadable', 'unreadable short text');
}
{
  const p = SUM.parse('Calories 210\nHeart Rate 130');
  assert(p.status === 'partial', 'calories without duration is partial');
}

// derived speed/distance
{
  const p = SUM.parse('Treadmill\nTIME 30:00\nDISTANCE 3.00 MI\nCALORIES 300');
  almost(p.metrics.speedMph, 6.0, 0.05, 'speed derived from distance and time');
}

// --- mapping into BurnLog entries and totals ---
{
  const { mapped, entry } = entryFrom(treadmill);
  assert(mapped.exId === 'p:run', 'fast treadmill maps to Running');
  assert(entry.distanceKm > 5.4 && entry.distanceKm < 5.6, 'run distance stored in km');
  almost(entry.durationMin, 32.25, 0.05, 'entry duration');
  assert(entry.kcal > 0, 'entry has kcal');
  assert(/Treadmill/.test(entry.note), 'note records treadmill source');
  const t = CH.totals([entry]);
  assert(t.workouts === 1, 'totals count workout');
  almost(t.minutes, 32.25, 0.05, 'totals minutes');
  assert(t.runDist > 5.4, 'run distance totals include treadmill run');
  almost(t.kcal, entry.kcal, 0.2, 'calorie totals include photo entry');
}
{
  const { mapped, entry } = entryFrom(treadmillWalk);
  assert(mapped.exId === 'p:walk', 'slow treadmill maps to Walking');
  const t = CH.totals([entry]);
  assert(t.runs === 0, 'walk is not counted as a run');
  assert(t.allDist > 3.3, 'walk distance still counts in all distance');
}
{
  const { mapped, entry } = entryFrom(pelotonBike);
  assert(mapped.exId === 'c:01232', '173 W Peloton maps to 151-199 W stationary code');
  assert(mapped.name === 'Peloton Bike', 'friendly Peloton Bike name');
  almost(entry.durationMin, 30, 0.05, 'Peloton duration on entry');
  assert(entry.distanceKm > 13, 'Peloton distance kept on the entry');
  assert(/173 W/.test(entry.note) && /312 kJ/.test(entry.note), 'Peloton note keeps output');
  const t = CH.totals([entry]);
  almost(t.minutes, 30, 0.05, 'Peloton minutes in totals');
  assert(t.kcal > 0, 'Peloton kcal in totals');
}
{
  const { mapped, entry } = entryFrom(pelotonTread);
  assert(mapped.exId === 'p:run', 'Peloton Tread run maps to Running');
  const t = CH.totals([entry]);
  assert(t.runs === 1 && t.runDist > 3.4, 'Peloton Tread distance counts as a run');
}
{
  const run = entryFrom(treadmill).entry;
  const bike = entryFrom(pelotonBike).entry;
  const t = CH.totals([run, bike]);
  assert(t.workouts === 2, 'combined photo workouts');
  almost(t.minutes, 32.25 + 30, 0.1, 'combined minutes');
  almost(t.kcal, run.kcal + bike.kcal, 0.2, 'combined kcal');
}

// user edits after OCR misread
{
  const parsed = SUM.parse(treadmill);
  const edited = SUM.applyEdits(parsed, { metrics: { durationMin: 33, distanceMi: 3.5 } });
  const mapped = SUM.mapToWorkout(edited, { durationMin: 33, distanceMi: 3.5 });
  almost(mapped.durationMin, 33, 0.01, 'edited duration used');
  almost(mapped.metrics.distanceMi, 3.5, 0.01, 'edited distance used');
}

if (failed) {
  console.error(`\n${failed} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`All ${passed} summary tests passed`);
