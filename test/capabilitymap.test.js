'use strict';

// Tests for the Z2M -> Homey capability mapping. Run against the compiled output in .homeybuild,
// so no Homey runtime is needed: these are pure functions over plain data.

const test = require('node:test');
const assert = require('node:assert');

const { mapCapabilities, getCapabilityConverters, isPropertySupported } = require('../.homeybuild/capabilitymap');

const numeric = (property, extra = {}) => ({
  type: 'numeric', name: property, property, access: 1, ...extra,
});
const binary = (property, extra = {}) => ({
  type: 'binary', name: property, property, access: 3, value_on: 'ON', value_off: 'OFF', ...extra,
});

const bulb = {
  ieee_address: '0x01',
  definition: {
    model: 'LED1949C5',
    description: 'TRADFRI bulb E27',
    exposes: [
      { type: 'light', features: [binary('state'), numeric('brightness', { access: 3 })] },
      numeric('linkquality'),
    ],
  },
};

test('mapCapabilities maps exposes to Homey capabilities', () => {
  const mappings = mapCapabilities(bulb);
  assert.deepEqual(mappings.state.homeyCapabilities, ['onoff']);
  assert.deepEqual(mappings.brightness.homeyCapabilities, ['dim']);
});

test('mapCapabilities always adds last_seen and linkquality for devices', () => {
  const mappings = mapCapabilities(bulb);
  assert.deepEqual(mappings.linkquality.homeyCapabilities, ['measure_linkquality']);
  assert.deepEqual(mappings.last_seen.homeyCapabilities, ['last_seen']);
});

test('mapCapabilities skips linkquality and last_seen for groups', () => {
  const mappings = mapCapabilities(bulb, { isGroup: true });
  assert.equal(mappings.linkquality, undefined);
  assert.equal(mappings.last_seen, undefined);
});

test('mapCapabilities picks up properties discovered in a status report', () => {
  // action_level is not in the exposes of the IKEA E2490, it only shows up in the payload
  const remote = { definition: { model: 'E2490', description: 'BILRESA remote control with scroll wheel', exposes: [] } };
  assert.equal(mapCapabilities(remote).action_level, undefined);
  const mappings = mapCapabilities(remote, { discoveredProperties: ['action_level'] });
  assert.deepEqual(mappings.action_level.homeyCapabilities, ['action_level']);
});

test('mapCapabilities honours the per-model skip list', () => {
  const device = {
    definition: { model: 'DJT11LM', description: 'Aqara vibration sensor', exposes: [{ type: 'enum', name: 'sensitivity', property: 'sensitivity', access: 3, values: ['low'] }] },
  };
  assert.equal(mapCapabilities(device).sensitivity, undefined);
});

test('mapCapabilities honours the per-model add list', () => {
  const device = { definition: { model: 'ICZB-RM11S', description: 'Zigbee 3.0 remote control', exposes: [] } };
  assert.deepEqual(mapCapabilities(device).action_group.homeyCapabilities, ['action_group']);
});

test('windowcoverings position replaces a plain onoff', () => {
  const cover = {
    definition: {
      model: 'X', description: 'curtain motor',
      exposes: [{ type: 'cover', features: [binary('state'), numeric('position', { access: 3 })] }],
    },
  };
  const mappings = mapCapabilities(cover);
  assert.equal(mappings.state, undefined, 'onoff should be dropped in favour of the position');
  assert.deepEqual(mappings.position.homeyCapabilities, ['windowcoverings_set']);
});

test('isPropertySupported only knows mapped properties', () => {
  assert.equal(isPropertySupported('action_level'), true);
  assert.equal(isPropertySupported('not_a_z2m_property'), false);
});

test('converters translate Z2M values to Homey values', () => {
  const cases = [
    ['brightness', numeric('brightness'), 254, { dim: 1 }],
    ['brightness', numeric('brightness'), 127, { dim: 0.5 }],
    ['color_temp', numeric('color_temp'), 153, { light_temperature: 0 }],
    ['color_temp', numeric('color_temp'), 500, { light_temperature: 1 }],
    ['action_level', numeric('action_level'), 254, { action_level: 254 }],
    ['contact', binary('contact'), true, { alarm_contact: false }],
    ['contact', binary('contact'), false, { alarm_contact: true }],
    ['state', binary('state'), 'ON', { onoff: true }],
    ['state', binary('state'), 'OFF', { onoff: false }],
  ];
  cases.forEach(([property, expose, z2mValue, expected]) => {
    const converters = getCapabilityConverters(property, expose);
    assert.deepEqual(converters.z2mToHomey(z2mValue, {}), expected, `${property}=${z2mValue}`);
  });
});

test('converters translate Homey values back into a Z2M payload', () => {
  const cases = [
    ['brightness', numeric('brightness'), { dim: 1 }, { brightness: 254 }],
    ['state', binary('state'), { onoff: true }, { state: 'ON' }],
    ['state', binary('state'), { onoff: false }, { state: 'OFF' }],
    ['child_lock', binary('child_lock'), { 'locked.child': true }, { child_lock: 'LOCK' }],
  ];
  cases.forEach(([property, expose, homeyValues, expected]) => {
    const converters = getCapabilityConverters(property, expose);
    assert.deepEqual(converters.homeyToZ2m(homeyValues, () => undefined), expected, property);
  });
});

test('read only properties have no homeyToZ2m converter', () => {
  const converters = getCapabilityConverters('action_level', numeric('action_level'));
  assert.equal(converters.homeyToZ2m, undefined);
});

test('a lock reports state as locked instead of onoff', () => {
  const expose = binary('state', { value_on: 'LOCK', value_off: 'UNLOCK' });
  const converters = getCapabilityConverters('state', expose);
  assert.deepEqual(converters.z2mToHomey('LOCK', {}), { locked: true });
  assert.deepEqual(converters.homeyToZ2m({ locked: false }, () => undefined), { state: 'UNLOCK' });
});

test('voltage maps to volts or millivolts depending on the expose unit', () => {
  assert.deepEqual(getCapabilityConverters('voltage', numeric('voltage', { unit: 'V' })).z2mToHomey(3.2, {}), { measure_voltage: 3.2 });
  assert.deepEqual(getCapabilityConverters('voltage', numeric('voltage', { unit: 'mV' })).z2mToHomey(3200, {}), { measure_voltage_mv: 3200 });
});
