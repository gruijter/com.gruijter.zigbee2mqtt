'use strict';

// The permit join countdown. An earlier version took the remaining time modulo an hour, which made
// a window longer than an hour count down from a near zero value.

const test = require('node:test');
const assert = require('node:assert');

const { remainingSeconds } = require('../.homeybuild/utilities');

const now = Date.parse('2026-08-31T12:00:00Z');

test('counts down the seconds until the end time', () => {
  assert.equal(remainingSeconds(now + 240 * 1000, now), 240);
  assert.equal(remainingSeconds(now + 1500, now), 2, 'rounds to the nearest second');
});

test('a window longer than an hour is not wrapped', () => {
  assert.equal(remainingSeconds(now + 3700 * 1000, now), 3700);
  assert.equal(remainingSeconds(now + 7200 * 1000, now), 7200);
});

test('an expired or missing end time is zero, never negative', () => {
  assert.equal(remainingSeconds(now - 60 * 1000, now), 0);
  assert.equal(remainingSeconds(now, now), 0);
  assert.equal(remainingSeconds(null, now), 0);
  assert.equal(remainingSeconds(undefined, now), 0);
  assert.equal(remainingSeconds(0, now), 0);
});

test('an unparsable end time is zero instead of NaN', () => {
  assert.equal(remainingSeconds('not a date', now), 0);
});

test('accepts the ISO string form Zigbee2MQTT can send', () => {
  assert.equal(remainingSeconds('2026-08-31T12:04:00Z', now), 240);
});
