import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addCalendarDays,
  differenceInCalendarDays,
  getDateStringInTimeZone,
  getEndOfDayUtc,
  getStartOfDayUtc,
  getTimeStringInTimeZone,
  zonedDateTimeToUtc
} from '../src/lib/date-time.mjs';

test('interpreta gli orari locali in Europe/Rome mantenendo istanti UTC', () => {
  const winter = zonedDateTimeToUtc('2026-01-15', '08:00');
  const summer = zonedDateTimeToUtc('2026-07-15', '08:00');
  assert.equal(winter.toISOString(), '2026-01-15T07:00:00.000Z');
  assert.equal(summer.toISOString(), '2026-07-15T06:00:00.000Z');
  assert.equal(getTimeStringInTimeZone(winter), '08:00');
  assert.equal(getTimeStringInTimeZone(summer), '08:00');
});

test('gestisce il passaggio all’ora legale spostando un orario inesistente al primo minuto valido', () => {
  const instant = zonedDateTimeToUtc('2026-03-29', '02:30');
  assert.equal(instant.toISOString(), '2026-03-29T01:00:00.000Z');
  assert.equal(getTimeStringInTimeZone(instant), '03:00');
});

test('sceglie la prima occorrenza quando l’ora locale si ripete al ritorno all’ora solare', () => {
  const instant = zonedDateTimeToUtc('2026-10-25', '02:30');
  assert.equal(instant.toISOString(), '2026-10-25T00:30:00.000Z');
  assert.equal(getTimeStringInTimeZone(instant), '02:30');
});

test('calcola i confini del giorno italiano anche se UTC cade nel giorno precedente', () => {
  const start = getStartOfDayUtc('2026-01-15');
  const end = getEndOfDayUtc('2026-01-15');
  assert.equal(start.toISOString(), '2026-01-14T23:00:00.000Z');
  assert.equal(end.toISOString(), '2026-01-15T22:59:59.999Z');
  assert.equal(getDateStringInTimeZone(start), '2026-01-15');
});



test('calcola i giorni di scadenza come date di calendario, non come ore trascorse', () => {
  assert.equal(differenceInCalendarDays('2026-12-22', '2026-12-22'), 0);
  assert.equal(differenceInCalendarDays('2026-12-22', '2026-12-23'), 1);
  assert.equal(differenceInCalendarDays('2026-12-22', '2026-12-21'), -1);
  assert.equal(differenceInCalendarDays('2026-03-28', '2026-03-30'), 2);
});

test('formatta la mezzanotte come 00:00 e non come 24:00', () => {
  const midnight = zonedDateTimeToUtc('2026-12-22', '00:00');
  assert.equal(getTimeStringInTimeZone(midnight), '00:00');
});

test('incrementa le date di calendario senza dipendere dalla durata di 24 ore', () => {
  assert.equal(addCalendarDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addCalendarDays('2026-03-28', 1), '2026-03-29');
});
