'use strict';

// Tests for the Z2M exposes (+ description) -> Homey class/icon mapping. The exposes decide, the
// description only refines.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { mapClassAndIcon } = require('../.homeybuild/capabilitymap');
const legacyClassAndIcon = require('../.homeybuild/legacyclass').default;

const device = (description, exposes = []) => ({ definition: { description, exposes } });
const typed = (type) => ({ type, features: [] });
const prop = (property, access = 1) => ({ type: 'numeric', name: property, property, access });

const expectations = [
  // [description, exposes, class, icon, why]
  ['BILRESA remote control with scroll wheel', [prop('action')], 'remote', 'remote_control.svg', 'IKEA E2490, issue #93'],
  ['RODRET wireless dimmer/power switch', [prop('action')], 'button', 'wireless_switch.svg', 'an action without "remote" is a button'],
  ['Smart button', [prop('temperature'), prop('action')], 'button', 'wireless_switch.svg', 'a button that also measures'],
  ['Alarm security keypad', [prop('contact'), prop('action')], 'button', 'wireless_switch.svg', 'keypad refinement'],
  ['IOT remote control smart buried-type outlet', [typed('switch')], 'socket', 'socket.svg', 'Dawon outlet, not a remote'],
  ['Wall switch module', [typed('switch')], 'socket', 'switch_module.svg', 'in-wall relay'],
  ['Thermostat outlet socket', [typed('climate'), typed('switch')], 'thermostat', 'thermostat.svg', 'climate beats switch'],
  ['Radiator thermostat II', [typed('climate')], 'thermostat', 'thermostat.svg', 'thermostat beats radiator'],
  ['Thermostatic radiator valve', [typed('climate')], 'thermostat', 'radiator_valve.svg', 'TRV icon'],
  ['Galapagos electric radiator', [typed('climate')], 'heater', 'heater.svg', 'electric radiator'],
  ['Remote module for pilot wire heating system', [prop('power')], 'heater', 'heater.svg', 'YOKIS MFP-UP'],
  ['FYRTUR roller blind, block-out', [typed('cover')], 'blinds', 'blinds.svg', 'IKEA blind'],
  ['Curtain motor', [typed('cover')], 'curtain', 'curtains.svg', 'curtain'],
  ['Roller shutter', [typed('cover')], 'shutterblinds', 'blinds.svg', 'shutter beats roller'],
  ['Dimmer switch with neutral', [typed('light')], 'light', 'light.svg', 'was a sensor by its description'],
  ['TRADFRI bulb E27', [typed('light'), prop('contact')], 'light', 'light.svg', 'a light with a contact is a light'],
  ['LED strip controller', [typed('light')], 'light', 'led_strip.svg', 'strip icon'],
  ['Smart plug with power meter', [typed('switch'), prop('power')], 'socket', 'socket.svg', 'plain socket'],
  ['ERIA Plug-in Siren', [typed('switch'), { type: 'composite', property: 'warning', features: [] }], 'siren', 'siren.svg', 'warning beats switch'],
  ['Smoke detector', [{ type: 'enum', property: 'smoke_state' }], 'smokealarm', 'smoke_detector.svg', 'smoke_state'],
  ['Water leak sensor', [prop('water_leak')], 'sensor', 'water_leak.svg', 'water leak'],
  ['Mini human breathe sensor', [prop('presence')], 'sensor', 'motion.svg', 'ZY-M100'],
  ['Zigbee smart energy meter', [prop('power'), prop('energy')], 'sensor', 'energy_meter.svg', 'meter'],
  ['STARKVIND air purifier', [typed('fan')], 'airpurifier', 'fan.svg', 'fan refinement'],
  ['Zigbee repeater', [typed('light')], 'other', 'range_extender.svg', 'repeater with a status light'],
  ['Zigbee device', [prop('linkquality')], 'other', 'icon.svg', 'nothing to go on'],
];

test('exposes and description map to the expected class and icon', () => {
  expectations.forEach(([description, exposes, homeyClass, icon, why]) => {
    assert.deepEqual(mapClassAndIcon(device(description, exposes)), { homeyClass, icon }, `${description} (${why})`);
  });
});

test('a lock_state expose makes a lock', () => {
  const lock = device('Zigbee device', [{ type: 'enum', name: 'lock_state', property: 'lock_state' }]);
  assert.deepEqual(mapClassAndIcon(lock), { homeyClass: 'lock', icon: 'lock.svg' });
});

test('a sensor with a status light is not classed as a light', () => {
  // EFEKTA Netuya_CO2_Smart_Box: a CO2 monitor with an RGB indicator
  const co2 = device('CO2 Smart Monitor, rgb indicator', [
    { type: 'light', features: [{ type: 'binary', name: 'state', property: 'state', access: 7 }] },
    { type: 'numeric', name: 'co2', property: 'co2', access: 1 },
  ]);
  assert.deepEqual(mapClassAndIcon(co2), { homeyClass: 'sensor', icon: 'air_quality.svg' });
});

test('a light that reports its own state or a generic value is still a light', () => {
  // Inovelli VZM31-SN: a dimmer with its internal temperature and a bind counter
  const dimmer = device('2-in-1 switch + dimmer', [
    { type: 'light', features: [{ type: 'binary', name: 'state', property: 'state', access: 7 }] },
    { type: 'numeric', name: 'internalTemperature', property: 'internalTemperature', access: 1 },
    { type: 'numeric', name: 'deviceBindNumber', property: 'deviceBindNumber', access: 1 },
    { type: 'numeric', name: 'voltage', property: 'voltage', unit: 'mV', access: 1 },
  ]);
  assert.equal(mapClassAndIcon(dimmer).homeyClass, 'light');
});

test('a device without a definition falls back to other', () => {
  assert.deepEqual(mapClassAndIcon({}), { homeyClass: 'other', icon: 'icon.svg' });
});

test('the legacy mapping still gives the classes of app version 3.4', () => {
  assert.equal(legacyClassAndIcon(device('TRADFRI on/off switch')).homeyClass, 'sensor');
  assert.equal(legacyClassAndIcon(device('Water leak sensor')).homeyClass, 'other');
  // A lamp without a keyword in its description was other: version 3.4 did not look at the exposes
  const lamp = { type: 'light', features: [{ type: 'binary', name: 'state', property: 'state', access: 7 }] };
  assert.equal(legacyClassAndIcon(device('Ceiling fixture', [lamp])).homeyClass, 'other');
});

test('every icon the mapping can return exists in both driver asset folders', () => {
  const icons = new Set();
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'capabilitymap.ts'), 'utf8');
  const section = src.split('type ClassIcon')[1];
  [...section.matchAll(/'([a-z0-9_.]+\.svg)'/g)].forEach((m) => icons.add(m[1]));
  assert.ok(icons.size > 20, 'expected to find the icon list');
  ['device', 'group'].forEach((driver) => {
    icons.forEach((icon) => {
      const file = path.join(__dirname, '..', 'drivers', driver, 'assets', icon);
      assert.ok(fs.existsSync(file), `missing ${driver}/assets/${icon}`);
    });
  });
});

test('every Homey device class is offered in the class setting', () => {
  const classes = require('homey-lib/assets/device/classes.json');
  ['device', 'group'].forEach((driver) => {
    const settings = require(`../drivers/${driver}/driver.settings.compose.json`);
    const setting = settings.flatMap((group) => group.children || []).find((child) => child.id === 'homeyclass');
    assert.deepEqual(setting.values.map((value) => value.id).sort(), [...classes].sort(), driver);
  });
});

test('every class the mapping can return is a Homey device class', () => {
  const classes = require('homey-lib/assets/device/classes.json');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'capabilitymap.ts'), 'utf8');
  const section = src.split('type ClassIcon')[1].split('function measuresSomething')[0];
  // The [class, icon] tuples of the refinement and fallback lists
  const returned = [...section.matchAll(/\['[^']+', \['([a-z_]+)', '[a-z0-9_]+\.svg'\]\]/g)].map((m) => m[1]);
  assert.ok(returned.length > 20, 'expected to find the classes');
  returned.forEach((homeyClass) => assert.ok(classes.includes(homeyClass), homeyClass));
});
