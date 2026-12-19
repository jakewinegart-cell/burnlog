/* BurnLog — parse OCR text from treadmill, Peloton, and other cardio summaries.
 * parse(text) -> { ok, status, source, sourceLabel, metrics, warnings, raw, normalized }
 * mapToWorkout(parsed, opts) -> { exId, name, input, note, metrics }
 * Works in the browser and in Node (no DOM). Relies on BLCalc only when mapping.
 */
(function (root) {
  'use strict';

  const SOURCE_LABEL = {
    peloton_bike: 'Peloton Bike',
    peloton_tread: 'Peloton Tread',
    treadmill: 'Treadmill',
    elliptical: 'Elliptical',
    rower: 'Rower',
    bike: 'Stationary bike',
    cardio: 'Cardio summary',
  };

  const WATT_CODES = [
    [40, '01210'], [55, '01214'], [65, '01216'], [85, '01218'], [101, '01220'],
    [126, '01224'], [151, '01228'], [200, '01232'], [230, '01236'], [260, '01240'],
    [325, '01244'], [Infinity, '01248'],
  ];

  function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }
  function num(v) { const n = typeof v === 'number' ? v : parseFloat(v); return Number.isFinite(n) ? n : null; }
  function round(n, d) { const p = 10 ** (d || 0); return Math.round(n * p) / p; }

  function fixOcr(text) {
    let t = String(text || '');
    t = t.replace(/\u00a0/g, ' ').replace(/[’']/g, "'").replace(/[–—]/g, '-');
    t = t.replace(/[|]/g, '1');
    t = t.replace(/(\d)[Oo](?=\d)/g, '$10').replace(/(?<=\d)[Oo]\b/g, '0').replace(/\b[Oo](?=\d)/g, '0');
    t = t.replace(/(\d)[lI](?=\d)/g, '$11').replace(/(?<=\d)[lI]\b/g, '1');
    t = t.replace(/(\d),(\d{3})\b/g, '$1$2');
    t = t.replace(/\bk[Jj1l]\b/g, 'kJ').replace(/\bki\b/gi, 'kJ');
    t = t.replace(/\brnph\b/gi, 'mph').replace(/\bmpli\b/gi, 'mph');
    t = t.replace(/(\d(?:\.\d+)?)\s*ml\b/gi, '$1 mi');
    t = t.replace(/\bcalones\b/gi, 'calories').replace(/\bcalorles\b/gi, 'calories');
    t = t.replace(/\bdistanee\b/gi, 'distance').replace(/\bdislance\b/gi, 'distance');
    t = t.replace(/\bduratlon\b/gi, 'duration').replace(/\bincllne\b/gi, 'incline');
    t = t.replace(/\bpelo+ton\b/gi, 'peloton').replace(/\bpel0ton\b/gi, 'peloton');
    t = t.replace(/\btota1\b/gi, 'total').replace(/\b0utput\b/gi, 'output');
    t = t.replace(/\bavg\b/gi, 'avg').replace(/\ba vg\b/gi, 'avg');
    return t;
  }

  function normalize(text) {
    const fixed = fixOcr(text);
    const lines = fixed.split(/\r?\n/).map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
    return { raw: String(text || ''), fixed, lines, flat: lines.join(' \n ') };
  }

  function scoreSource(norm) {
    const t = (' ' + norm.flat + ' ').toLowerCase();
    const s = { peloton: 0, bike: 0, tread: 0, treadmill: 0, elliptical: 0, rower: 0, cardio: 0 };
    if (/\bpeloton\b/.test(t)) s.peloton += 6;
    if (/\b\d+(\.\d+)?\s*kj\b/.test(t) && /\b(\d+\s*(watts|rpm)|cadence|resistance)\b/.test(t)) s.peloton += 6;
    if (/\bonepeloton\b/.test(t) || /\bpeloton\s+(bike|tread|app)\b/.test(t)) s.peloton += 3;
    if (/\b(total output|avg output|average output)\b/.test(t)) { s.peloton += 3; s.bike += 2; }
    if (/\b\d+(\.\d+)?\s*kj\b/.test(t)) { s.peloton += 2; s.bike += 2; }
    if (/\b(cadence|rpm)\b/.test(t)) s.bike += 3;
    if (/\b(resistance|resist)\b/.test(t)) s.bike += 2;
    if (/\b(just ride|power zone|scenic ride|ftp)\b/.test(t)) { s.peloton += 2; s.bike += 2; }
    if (/\b(peloton tread|treadmill|nordictrack|nordic track|life\s*fitness|precor|proform|horizon|sole\b|matrix|woodway|freemotion)\b/.test(t)) s.treadmill += 5;
    if (/\b(incline|grade)\b/.test(t)) { s.tread += 3; s.treadmill += 2; }
    if (/\b(elevation|elev gain|ascent)\b/.test(t)) s.tread += 2;
    if (/\b(avg pace|average pace|pace)\b/.test(t)) s.tread += 1;
    if (/\b(run|walk|jog)\b/.test(t) && /\b(incline|pace|mph)\b/.test(t)) s.tread += 1;
    if (/\belliptical\b|\bcross[- ]trainer\b/.test(t)) s.elliptical += 6;
    if (/\b(rower|rowing|concept\s*2|split time|\/500\s*m|stroke rate)\b/.test(t)) s.rower += 6;
    if (/\b(stationary bike|exercise bike|spin bike|indoor cycl)/.test(t)) s.bike += 4;
    if (/\b(calories|kcal|distance|duration|avg speed|heart rate)\b/.test(t)) s.cardio += 1;
    return s;
  }

  function detectSource(norm) {
    const s = scoreSource(norm);
    const t = (' ' + norm.flat + ' ').toLowerCase();
    if (s.elliptical >= 6) return { source: 'elliptical', scores: s };
    if (s.rower >= 6) return { source: 'rower', scores: s };
    if (s.peloton >= 6 || (s.peloton >= 4 && s.bike >= 4)) {
      const treadish = s.tread + (/\b(tread|incline|pace|elevation)\b/.test(t) ? 2 : 0);
      const bikeish = s.bike + (/\b(cadence|resistance|output|kj|watts|rpm)\b/.test(t) ? 2 : 0);
      if (/\btread\b/.test(t) || (treadish > bikeish && treadish >= 3)) return { source: 'peloton_tread', scores: s };
      return { source: 'peloton_bike', scores: s };
    }
    if (s.treadmill >= 4 || (s.tread >= 3 && /\b(mph|km\/h|speed)\b/.test(t))) return { source: 'treadmill', scores: s };
    if (s.bike >= 4) return { source: 'bike', scores: s };
    if (s.tread >= 3) return { source: 'treadmill', scores: s };
    return { source: 'cardio', scores: s };
  }

  function parseClock(hms) {
    const p = String(hms).split(':').map(Number);
    if (p.some(n => !Number.isFinite(n))) return null;
    if (p.length === 3) return p[0] * 60 + p[1] + p[2] / 60;
    if (p.length === 2) {
      const asMmSs = p[0] + p[1] / 60;
      // 1:30 on a summary is far more likely 90 min than 1 min 30 sec.
      if (asMmSs < 3 && p[0] >= 1 && p[0] <= 3 && p[1] < 60) return p[0] * 60 + p[1];
      return asMmSs;
    }
    return null;
  }

  function parsePace(mmss) {
    const m = String(mmss).match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    const min = +m[1] + +m[2] / 60;
    return min > 0 ? min : null;
  }

  function nearbyValue(lines, i, re) {
    const here = lines[i];
    let m = here.match(re);
    if (m) return m;
    if (i + 1 < lines.length) {
      m = lines[i + 1].match(re);
      if (m) return m;
    }
    if (i > 0) {
      m = lines[i - 1].match(re);
      if (m && !/[a-z]{3,}/i.test(lines[i - 1].replace(re, ''))) return m;
    }
    return null;
  }

  function findLabeled(norm, labels, valueRe) {
    const labelRe = new RegExp('\\b(?:' + labels.join('|') + ')\\b', 'i');
    for (let i = 0; i < norm.lines.length; i++) {
      if (!labelRe.test(norm.lines[i])) continue;
      const m = nearbyValue(norm.lines, i, valueRe);
      if (m) return m;
    }
    const flatRe = new RegExp('\\b(?:' + labels.join('|') + ')\\b[^\\n]{0,24}?' + valueRe.source, 'i');
    const fm = norm.flat.match(flatRe);
    if (fm) {
      const sliced = fm[0].match(valueRe);
      if (sliced) return sliced;
    }
    return null;
  }

  function extractDuration(norm) {
    const labels = ['total time', 'workout time', 'elapsed time', 'elapsed', 'duration', 'time'];
    const clock = findLabeled(norm, labels, /(\d{1,2}:\d{2}(?::\d{2})?)/);
    if (clock) {
      const min = parseClock(clock[1]);
      if (min != null && min > 0 && min < 12 * 60) return { durationMin: min, raw: clock[1] };
    }
    const mins = findLabeled(norm, labels, /(\d+(?:\.\d+)?)\s*(?:min|mins|minutes)\b/i);
    if (mins) return { durationMin: +mins[1], raw: mins[0] };
    const lead = norm.flat.match(/\b(\d{1,3})\s*(?:min|mins|minutes)\b/i);
    if (lead && +lead[1] > 0 && +lead[1] <= 300) return { durationMin: +lead[1], raw: lead[0], inferred: true };
    const anyHms = norm.flat.match(/\b(\d{1,2}:\d{2}:\d{2})\b/);
    if (anyHms) {
      const min = parseClock(anyHms[1]);
      if (min != null && min >= 1) return { durationMin: min, raw: anyHms[1], inferred: true };
    }
    // Clean white-background summaries often list a bare clock with no TIME label.
    const clocks = [];
    const re = /\b(\d{1,3}:\d{2})\b/g; let cm;
    while ((cm = re.exec(norm.flat))) {
      const around = norm.flat.slice(Math.max(0, cm.index - 16), cm.index + cm[0].length + 12).toLowerCase();
      if (/\bpace\b|\/\s*mi|\/\s*km|\/500/.test(around)) continue;
      const min = parseClock(cm[1]);
      if (min != null && min >= 3 && min < 12 * 60) clocks.push({ durationMin: min, raw: cm[1], inferred: true });
    }
    if (clocks.length) {
      clocks.sort((a, b) => b.durationMin - a.durationMin);
      return clocks[0];
    }
    return null;
  }

  function extractDistance(norm) {
    const labels = ['distance', 'dist'];
    const m = findLabeled(norm, labels, /(\d+(?:\.\d+)?)\s*(mi|miles|km|kilometers|kilometres)\b/i);
    if (m) {
      const v = +m[1], u = m[2].toLowerCase();
      return { distance: v, unit: /^k/.test(u) ? 'km' : 'mi', raw: m[0] };
    }
    const loose = norm.flat.match(/\b(\d+(?:\.\d+)?)\s*(mi|miles|km)\b/i);
    if (loose) return { distance: +loose[1], unit: /^k/i.test(loose[2]) ? 'km' : 'mi', raw: loose[0], inferred: true };
    return null;
  }

  function extractCalories(norm) {
    const m = findLabeled(norm, ['calories', 'calorie', 'kcal', 'cals', 'cal', 'energy'], /(\d{2,4}(?:\.\d+)?)\s*(?:kcal|cal|calories)?\b/i);
    if (m) {
      const v = +m[1];
      if (v >= 10 && v <= 4000) return { deviceKcal: v, raw: m[0] };
    }
    const loose = norm.flat.match(/\b(\d{2,4})\s*(?:kcal|calories)\b/i);
    if (loose) return { deviceKcal: +loose[1], raw: loose[0], inferred: true };
    // OCR often drops red "CALORIES" labels and leaves a lone number.
    for (let i = 0; i < norm.lines.length; i++) {
      const m = norm.lines[i].match(/^(\d{2,4})$/);
      if (!m) continue;
      const v = +m[1];
      if (v < 40 || v > 2500) continue;
      const prev = (norm.lines[i - 1] || '').toLowerCase();
      const next = (norm.lines[i + 1] || '').toLowerCase();
      if (/\b(cadence|rpm|watts|resistance|heart|bpm|output|kj)\b/.test(prev)) continue;
      if (/\b(calories|calorie|kcal)\b/.test(prev) || /\bmi\b|\bkm\b|distance/.test(prev) || (v >= 80 && v <= 1200)) {
        return { deviceKcal: v, raw: m[0], inferred: true };
      }
    }
    return null;
  }

  function extractSpeed(norm) {
    const m = findLabeled(norm, ['avg speed', 'average speed', 'avg\\. speed', 'speed'], /(\d+(?:\.\d+)?)\s*(mph|km\/h|kph|kmh)\b/i);
    if (m) {
      const v = +m[1], u = m[2].toLowerCase();
      const mph = /km/.test(u) ? v / 1.609344 : v;
      if (mph > 0 && mph < 30) return { speedMph: mph, raw: m[0] };
    }
    const loose = norm.flat.match(/\b(\d+(?:\.\d+)?)\s*(mph|km\/h)\b/i);
    if (loose) {
      const v = +loose[1];
      const mph = /km/i.test(loose[2]) ? v / 1.609344 : v;
      if (mph > 0 && mph < 30) return { speedMph: mph, raw: loose[0], inferred: true };
    }
    return null;
  }

  function extractPace(norm) {
    const m = findLabeled(norm, ['avg pace', 'average pace', 'pace'], /(\d{1,2}:\d{2})\s*(?:\/\s*(?:mi|km|mile))?\b/i);
    if (m) {
      const pace = parsePace(m[1]);
      if (pace && pace >= 3 && pace <= 30) return { paceMinPerMi: pace, raw: m[0] };
    }
    return null;
  }

  function extractIncline(norm) {
    const m = findLabeled(norm, ['avg incline', 'average incline', 'incline', 'grade'], /(-?\d+(?:\.\d+)?)\s*%/);
    if (m) {
      const v = +m[1];
      if (v >= -5 && v <= 40) return { inclinePct: v, raw: m[0] };
    }
    return null;
  }

  function extractHr(norm) {
    const m = findLabeled(norm, ['avg heart rate', 'average heart rate', 'heart rate', 'avg hr', 'avg\\. hr', 'hr'], /(\d{2,3})\s*(?:bpm)?\b/i);
    if (m) {
      const v = +m[1];
      if (v >= 40 && v <= 230) return { heartRate: v, raw: m[0] };
    }
    const loose = norm.flat.match(/\b(\d{2,3})\s*bpm\b/i);
    if (loose && +loose[1] >= 40 && +loose[1] <= 230) return { heartRate: +loose[1], raw: loose[0], inferred: true };
    return null;
  }

  function extractOutput(norm) {
    const total = findLabeled(norm, ['total output', 'output'], /(\d+(?:\.\d+)?)\s*(?:kj|kilojoules?)?\b/i);
    let outputKj = null;
    if (total) {
      const v = +total[1];
      if (v >= 5 && v <= 5000) outputKj = v;
    }
    if (outputKj == null) {
      const loose = norm.flat.match(/\b(\d+(?:\.\d+)?)\s*kj\b/i);
      if (loose) outputKj = +loose[1];
    }
    const avg = findLabeled(norm, ['avg output', 'average output', 'avg watts', 'avg power'], /(\d+(?:\.\d+)?)\s*(?:w|watts)?\b/i);
    let avgWatts = null;
    if (avg) {
      const v = +avg[1];
      if (v >= 10 && v <= 800) avgWatts = v;
    }
    if (avgWatts == null) {
      const loose = norm.flat.match(/\b(\d{2,3})\s*(?:w|watts)\b/i);
      if (loose && +loose[1] >= 20 && +loose[1] <= 800) avgWatts = +loose[1];
    }
    return { outputKj, avgWatts };
  }

  function extractCadence(norm) {
    const m = findLabeled(norm, ['avg cadence', 'average cadence', 'cadence'], /(\d{2,3})\s*(?:rpm)?\b/i);
    if (m && +m[1] >= 20 && +m[1] <= 200) return { cadenceRpm: +m[1], raw: m[0] };
    const loose = norm.flat.match(/\b(\d{2,3})\s*rpm\b/i);
    if (loose) return { cadenceRpm: +loose[1], raw: loose[0], inferred: true };
    return null;
  }

  function extractResistance(norm) {
    const m = findLabeled(norm, ['avg resistance', 'average resistance', 'resistance'], /(\d{1,3}(?:\.\d+)?)\s*%?/);
    if (m && +m[1] >= 0 && +m[1] <= 100) return { resistancePct: +m[1], raw: m[0] };
    return null;
  }

  function extractElevation(norm) {
    const m = findLabeled(norm, ['elevation gain', 'elevation', 'elev gain', 'ascent'], /(\d+(?:\.\d+)?)\s*(ft|feet|m|meters)?\b/i);
    if (m) return { elevation: +m[1], elevationUnit: (m[2] || 'ft').toLowerCase().startsWith('m') && m[2] !== 'mi' ? 'm' : 'ft', raw: m[0] };
    return null;
  }

  function extractActivityHint(norm, source) {
    const t = norm.flat.toLowerCase();
    if (/\b(walk|walking|power walk)\b/.test(t)) return 'walk';
    if (/\b(run|running|jog|jogging)\b/.test(t)) return 'run';
    if (source === 'peloton_bike' || source === 'bike') return 'ride';
    if (source === 'elliptical') return 'elliptical';
    if (source === 'rower') return 'row';
    return null;
  }

  function fillDerived(metrics, warnings) {
    const m = metrics;
    if (m.distanceMi == null) {
      if (m.distance != null && m.distanceUnit === 'km') m.distanceMi = m.distance / 1.609344;
      else if (m.distance != null) m.distanceMi = m.distance;
    } else if (m.distance == null) {
      m.distance = m.distanceMi;
      m.distanceUnit = m.distanceUnit || 'mi';
    }
    if (m.paceMinPerMi && !m.speedMph) {
      m.speedMph = 60 / m.paceMinPerMi;
      warnings.push('Speed filled from pace');
    }
    if (m.distanceMi > 0 && m.durationMin > 0 && !m.speedMph) {
      m.speedMph = m.distanceMi / (m.durationMin / 60);
      warnings.push('Speed filled from distance and time');
    }
    if (m.speedMph > 0 && m.durationMin > 0 && !(m.distanceMi > 0)) {
      m.distanceMi = m.speedMph * (m.durationMin / 60);
      m.distance = m.distanceMi;
      m.distanceUnit = 'mi';
      warnings.push('Distance filled from speed and time');
    }
    if (m.speedMph > 0 && m.distanceMi > 0 && !(m.durationMin > 0)) {
      m.durationMin = m.distanceMi / m.speedMph * 60;
      warnings.push('Duration filled from distance and speed');
    }
    if (m.speedMph && !m.paceMinPerMi) m.paceMinPerMi = 60 / m.speedMph;
    if (m.avgWatts && m.durationMin && !m.outputKj) {
      m.outputKj = round(m.avgWatts * m.durationMin * 60 / 1000, 1);
      warnings.push('Total output estimated from average watts');
    }
    ['durationMin', 'distanceMi', 'speedMph', 'paceMinPerMi', 'inclinePct', 'deviceKcal', 'heartRate', 'outputKj', 'avgWatts', 'cadenceRpm', 'resistancePct']
      .forEach(k => { if (m[k] != null) m[k] = round(m[k], k === 'heartRate' || k === 'deviceKcal' || k === 'cadenceRpm' ? 0 : 2); });
    return m;
  }

  function metricCount(m) {
    return ['durationMin', 'distanceMi', 'deviceKcal', 'speedMph', 'paceMinPerMi', 'outputKj', 'avgWatts', 'heartRate', 'inclinePct']
      .filter(k => m[k] != null && m[k] !== '').length;
  }

  function parse(text) {
    const norm = normalize(text);
    const warnings = [];
    if (!norm.flat || norm.flat.replace(/[^a-z0-9]/gi, '').length < 6) {
      return { ok: false, status: 'unreadable', source: 'cardio', sourceLabel: SOURCE_LABEL.cardio,
        metrics: {}, warnings: ['No readable text found'], raw: norm.raw, normalized: norm.flat, activityHint: null };
    }
    const det = detectSource(norm);
    const duration = extractDuration(norm);
    const distance = extractDistance(norm);
    const calories = extractCalories(norm);
    const speed = extractSpeed(norm);
    const pace = extractPace(norm);
    const incline = extractIncline(norm);
    const hr = extractHr(norm);
    const output = extractOutput(norm);
    const cadence = extractCadence(norm);
    const resistance = extractResistance(norm);
    const elevation = extractElevation(norm);
    const metrics = {
      durationMin: duration ? duration.durationMin : null,
      distance: distance ? distance.distance : null,
      distanceUnit: distance ? distance.unit : 'mi',
      distanceMi: null,
      deviceKcal: calories ? calories.deviceKcal : null,
      speedMph: speed ? speed.speedMph : null,
      paceMinPerMi: pace ? pace.paceMinPerMi : null,
      inclinePct: incline ? incline.inclinePct : null,
      heartRate: hr ? hr.heartRate : null,
      outputKj: output.outputKj,
      avgWatts: output.avgWatts,
      cadenceRpm: cadence ? cadence.cadenceRpm : null,
      resistancePct: resistance ? resistance.resistancePct : null,
      elevation: elevation ? elevation.elevation : null,
      elevationUnit: elevation ? elevation.elevationUnit : null,
    };
    fillDerived(metrics, warnings);
    const n = metricCount(metrics);
    const hasWork = metrics.durationMin > 0 || (metrics.distanceMi > 0 && metrics.speedMph > 0);
    let status = 'ok';
    if (n === 0) status = 'unreadable';
    else if (!hasWork) status = 'partial';
    const activityHint = extractActivityHint(norm, det.source);
    return {
      ok: status === 'ok',
      status,
      source: det.source,
      sourceLabel: SOURCE_LABEL[det.source] || SOURCE_LABEL.cardio,
      scores: det.scores,
      metrics,
      warnings,
      raw: norm.raw,
      normalized: norm.flat,
      activityHint,
      metricCount: n,
    };
  }

  function wattExerciseId(watts) {
    const w = num(watts);
    if (!(w > 0)) return 'p:spin';
    for (const row of WATT_CODES) if (w < row[0]) return 'c:' + row[1];
    return 'c:01248';
  }

  function pickExercise(parsed, overrideExId) {
    if (overrideExId) return overrideExId;
    const src = parsed.source, m = parsed.metrics || {}, hint = parsed.activityHint;
    const mph = m.speedMph || (m.distanceMi && m.durationMin ? m.distanceMi / (m.durationMin / 60) : null);
    if (src === 'peloton_bike') return wattExerciseId(m.avgWatts);
    if (src === 'bike') return m.avgWatts ? wattExerciseId(m.avgWatts) : 'p:stationary';
    if (src === 'elliptical') return 'p:elliptical';
    if (src === 'rower') return 'p:rower';
    if (src === 'peloton_tread' || src === 'treadmill' || src === 'cardio') {
      if (hint === 'walk') return 'p:walk';
      if (hint === 'run') return 'p:run';
      if (mph != null) return mph >= 4 ? 'p:run' : 'p:walk';
      if (m.distanceMi > 0) return 'p:run';
      return src === 'cardio' ? 'p:elliptical' : 'p:run';
    }
    return 'p:run';
  }

  function displayName(parsed, ex) {
    if (parsed.source === 'peloton_bike') return 'Peloton Bike';
    if (parsed.source === 'peloton_tread') return (parsed.activityHint === 'walk' || (parsed.metrics.speedMph && parsed.metrics.speedMph < 4)) ? 'Peloton Tread Walk' : 'Peloton Tread';
    if (parsed.source === 'treadmill') return (ex && ex.id === 'p:walk') ? 'Treadmill Walk' : 'Treadmill Run';
    return ex ? ex.name : parsed.sourceLabel;
  }

  function toKm(distanceMi) {
    const C = root.BLCalc;
    if (C && C.miToKm) return C.miToKm(distanceMi);
    return distanceMi * 1.609344;
  }

  function mapToWorkout(parsed, opts) {
    opts = opts || {};
    const C = root.BLCalc;
    const metrics = Object.assign({}, parsed.metrics, opts.metrics || {});
    fillDerived(metrics, []);
    const exId = pickExercise(parsed, opts.exId);
    const ex = C && C.byId ? C.byId[exId] : { id: exId, name: exId, kind: 'duration' };
    const durationMin = num(opts.durationMin != null ? opts.durationMin : metrics.durationMin);
    const distanceMi = num(opts.distanceMi != null ? opts.distanceMi : metrics.distanceMi);
    const input = {};
    if (ex && ex.kind === 'distance' && distanceMi > 0) {
      input.mode = 'distance';
      input.distanceKm = toKm(distanceMi);
      if (durationMin > 0) input.durationMin = durationMin;
    } else {
      input.mode = ex && ex.kind === 'distance' ? 'distance' : 'duration';
      if (durationMin > 0) input.durationMin = durationMin;
      if (ex && ex.kind === 'distance' && durationMin > 0 && !(distanceMi > 0)) input.durationMin = durationMin;
    }
    const noteBits = [parsed.sourceLabel];
    if (metrics.deviceKcal) noteBits.push('device ' + Math.round(metrics.deviceKcal) + ' kcal');
    if (metrics.outputKj) noteBits.push(round(metrics.outputKj, 0) + ' kJ');
    if (metrics.avgWatts) noteBits.push(Math.round(metrics.avgWatts) + ' W avg');
    if (metrics.cadenceRpm) noteBits.push(Math.round(metrics.cadenceRpm) + ' rpm');
    if (metrics.resistancePct != null) noteBits.push(Math.round(metrics.resistancePct) + '% resistance');
    if (metrics.inclinePct != null) noteBits.push(metrics.inclinePct + '% incline');
    if (metrics.heartRate) noteBits.push(Math.round(metrics.heartRate) + ' bpm');
    if (metrics.speedMph) noteBits.push(round(metrics.speedMph, 1) + ' mph');
    if (opts.note) noteBits.push(opts.note);
    return {
      exId,
      name: opts.name || displayName(parsed, ex),
      input,
      note: noteBits.join(' · '),
      metrics,
      source: parsed.source,
      sourceLabel: parsed.sourceLabel,
      distanceKm: distanceMi > 0 ? toKm(distanceMi) : null,
      durationMin: durationMin || null,
    };
  }

  function applyEdits(parsed, edits) {
    const next = JSON.parse(JSON.stringify(parsed));
    next.metrics = Object.assign({}, next.metrics, edits.metrics || {});
    if (edits.source) {
      next.source = edits.source;
      next.sourceLabel = SOURCE_LABEL[edits.source] || next.sourceLabel;
    }
    if (edits.activityHint) next.activityHint = edits.activityHint;
    fillDerived(next.metrics, next.warnings || (next.warnings = []));
    const hasWork = next.metrics.durationMin > 0 || (next.metrics.distanceMi > 0 && next.metrics.speedMph > 0);
    next.status = metricCount(next.metrics) === 0 ? 'unreadable' : hasWork ? 'ok' : 'partial';
    next.ok = next.status === 'ok';
    return next;
  }

  root.BLSummary = {
    parse, mapToWorkout, applyEdits, detectSource: t => detectSource(normalize(t)),
    SOURCE_LABEL, normalize, fixOcr, wattExerciseId, pickExercise,
  };
})(typeof window !== 'undefined' ? window : globalThis);
