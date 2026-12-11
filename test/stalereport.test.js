'use strict';

// Zigbee2MQTT repeats the old cached value in reports that arrive before a command is confirmed.
// Those must not undo the command in Homey, and real changes must pass without delay.

const test = require('node:test');
const assert = require('node:assert');

const { StaleReportFilter } = require('../.homeybuild/utilities');

test('an unchanged value just after a command is stale', () => {
  const filter = new StaleReportFilter(5000);
  assert.equal(filter.isStale('state', 'ON', 0), false);
  filter.commandSent(['state'], 1000);
  assert.equal(filter.isStale('state', 'ON', 1500), true, 'old ON with a power report');
  assert.equal(filter.isStale('state', 'OFF', 1800), false, 'confirmation passes');
});

test('an unchanged value passes again after the window, so a lost command self-corrects', () => {
  const filter = new StaleReportFilter(5000);
  filter.isStale('state', 'ON', 0);
  filter.commandSent(['state'], 1000);
  assert.equal(filter.isStale('state', 'ON', 7000), false);
});

test('without a command, or for other properties, nothing is skipped', () => {
  const filter = new StaleReportFilter(5000);
  filter.isStale('state', 'ON', 0);
  filter.isStale('power', 12, 0);
  assert.equal(filter.isStale('state', 'ON', 100), false);
  filter.commandSent(['state'], 200);
  assert.equal(filter.isStale('power', 12, 300), false);
});

test('object values are compared by content', () => {
  const filter = new StaleReportFilter(5000);
  filter.isStale('color', { x: 0.3, y: 0.3 }, 0);
  filter.commandSent(['color'], 100);
  assert.equal(filter.isStale('color', { x: 0.3, y: 0.3 }, 200), true);
  assert.equal(filter.isStale('color', { x: 0.5, y: 0.4 }, 300), false);
});
