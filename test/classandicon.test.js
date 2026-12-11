'use strict';

// Tests for the Z2M description -> Homey class/icon mapping, including the cases that made the
// keyword list what it is. Keys earlier in the map win, which is what most of these check.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mapClassAndIcon } = require('../.homeybuild/capabilitymap');

const device = (description, exposes = []) => ({ definition: { description, exposes } });

const expectations = [
  // [description, class, icon, why it is in this list]
  ['BILRESA remote control with scroll wheel', 'remote', 'remote_control.svg', 'IKEA E2490, issue #93'],
  ['SYMFONISK sound remote, gen 2', 'remote', 'remote_control.svg', 'matches on "remote", not "remote control"'],
  ['Wireless remote switch (double rocker), 2018 model', 'remote', 'remote_control.svg', 'the Aqara WXKG family'],
  ['RODRET wireless dimmer/power switch', 'button', 'wireless_switch.svg', 'model key must beat the generic "dimmer"'],
  ['IOT remote control smart buried-type outlet', 'socket', 'socket.svg', 'Dawon outlet, not a remote'],
  ['Remote power switch with timer 1300W', 'socket', 'socket.svg', 'YOKIS relay, not a remote'],
  ['Remote Control PCI E Card for PC', 'socket', 'socket.svg', 'WETEN PC switch, not a remote'],
  ['Remote module for pilot wire heating system', 'heater', 'thermostat.svg', 'YOKIS MFP-UP, not a remote'],
  ['Heating thermostat remote control', 'thermostat', 'thermostat.svg', 'Hive SLT, thermostat wins'],
  ['Thermostat outlet socket', 'thermostat', 'thermostat.svg', 'thermostat beats the outlet guard'],
  ['Alarm security keypad', 'button', 'wireless_switch.svg', 'keypad guard'],
  ['TRADFRI bulb E27', 'light', 'light.svg', 'plain light'],
  ['Smart plug with power meter', 'socket', 'socket.svg', 'plain socket'],
  ['Water leak sensor', 'other', 'icon.svg', 'no keyword and no fallback property'],
];

test('descriptions map to the expected class and icon', () => {
  expectations.forEach(([description, homeyClass, icon, why]) => {
    assert.deepEqual(mapClassAndIcon(device(description)), { homeyClass, icon }, `${description} (${why})`);
  });
});

test('exposed properties classify a device the description does not describe', () => {
  // SONOFF SNZB-04 is just 'Contact sensor', ZY-M100 is 'Mini human breathe sensor'
  const contact = device('Zigbee device', [{ type: 'binary', name: 'contact', property: 'contact' }]);
  assert.deepEqual(mapClassAndIcon(contact), { homeyClass: 'sensor', icon: 'contact.svg' });

  const lock = device('Zigbee device', [{ type: 'enum', name: 'lock_state', property: 'lock_state' }]);
  assert.deepEqual(mapClassAndIcon(lock), { homeyClass: 'lock', icon: 'lock.svg' });
});

test('a light expose classifies a device the description does not describe as a light', () => {
  // The Aqara T1M is just 'Ceiling light T1M'
  const t1m = device('Ceiling light T1M', [{ type: 'light', endpoint: 'white', features: [] }]);
  assert.deepEqual(mapClassAndIcon(t1m), { homeyClass: 'light', icon: 'light.svg' });
});

test('a sensor with a status light is not classed as a light', () => {
  // EFEKTA Netuya_CO2_Smart_Box: a CO2 monitor with an RGB indicator
  const co2 = device('CO2 Smart Monitor, rgb indicator', [
    { type: 'light', features: [{ type: 'binary', name: 'state', property: 'state', access: 7 }] },
    { type: 'numeric', name: 'co2', property: 'co2', access: 1 },
  ]);
  assert.notEqual(mapClassAndIcon(co2).homeyClass, 'light');
});

test('a guard that maps to other still suppresses the property fallback', () => {
  // 'gas lock' exists to keep the Dawon DNS SG-V100-ZB off the generic 'remote' key. It resolves to
  // 'other', which must not be mistaken for 'nothing matched' and be overruled by the lock_state
  // fallback below it.
  const gasLock = device('IOT remote control smart gas lock', [{ type: 'enum', name: 'lock_state', property: 'lock_state' }]);
  assert.deepEqual(mapClassAndIcon(gasLock), { homeyClass: 'other', icon: 'icon.svg' });
});

test('the description keyword wins over the exposed property fallback', () => {
  const bulbWithContact = device('TRADFRI bulb E27', [{ type: 'binary', name: 'contact', property: 'contact' }]);
  assert.equal(mapClassAndIcon(bulbWithContact).homeyClass, 'light');
});

test('a device without a definition falls back to other', () => {
  assert.deepEqual(mapClassAndIcon({}), { homeyClass: 'other', icon: 'icon.svg' });
});

test('every icon the mapping can return exists in both driver asset folders', () => {
  const icons = new Set();
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'capabilitymap.ts'), 'utf8');
  const map = src.split('const classIconMap')[1].split('};')[0];
  const fallback = src.split('const propertyClassIconMap')[1].split('};')[0];
  [...map.matchAll(/'([a-z0-9_.]+\.svg)'/g), ...fallback.matchAll(/'([a-z0-9_.]+\.svg)'/g)]
    .forEach((m) => icons.add(m[1]));
  icons.add('icon.svg'); // the default
  assert.ok(icons.size > 10, 'expected to find the icon list');
  ['device', 'group'].forEach((driver) => {
    icons.forEach((icon) => {
      const file = path.join(__dirname, '..', 'drivers', driver, 'assets', icon);
      assert.ok(fs.existsSync(file), `missing ${driver}/assets/${icon}`);
    });
  });
});
