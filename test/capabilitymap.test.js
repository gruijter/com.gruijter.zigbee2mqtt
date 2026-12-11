'use strict';

// Tests for the Z2M -> Homey capability mapping. Run against the compiled output in .homeybuild,
// so no Homey runtime is needed: these are pure functions over plain data.

const test = require('node:test');
const assert = require('node:assert');

const {
  mapCapabilities, getCapabilityConverters, isPropertySupported, flowEnums,
} = require('../.homeybuild/capabilitymap');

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

// --- capabilityMappingsSignature: decides whether a Z2M upgrade needs a migration ---

const { capabilityMappingsSignature } = require('../.homeybuild/capabilitymap');

const withExpose = (overrides) => ({
  brightness: {
    homeyCapabilities: ['dim'],
    expose: {
      type: 'numeric', name: 'brightness', property: 'brightness', access: 3, ...overrides,
    },
  },
});

test('the signature ignores expose fields the app never reads', () => {
  const before = withExpose({ description: 'Brightness of this light', label: 'Brightness' });
  const after = withExpose({ description: 'The brightness of this light', label: 'Brightness level' });
  assert.equal(capabilityMappingsSignature(before), capabilityMappingsSignature(after),
    'a reworded description must not migrate every device');
});

test('the signature changes when something the app acts on changes', () => {
  const base = withExpose({});
  const changes = [
    ['access', withExpose({ access: 1 })], // no longer settable
    ['unit', withExpose({ unit: '%' })], // capability options change
    ['type', withExpose({ type: 'enum' })], // command validation changes
    ['name', withExpose({ name: 'brightness_l1' })], // capability title changes
    ['endpoint', withExpose({ endpoint: 'l1' })], // capability title changes
    ['value_min', withExpose({ value_min: 1 })], // range check and capability options change
    ['value_max', withExpose({ value_max: 100 })],
    ['value_step', withExpose({ value_step: 5 })],
  ];
  changes.forEach(([what, mappings]) => {
    assert.notEqual(capabilityMappingsSignature(base), capabilityMappingsSignature(mappings), what);
  });
});

test('the signature changes when Z2M adds or removes a property', () => {
  const base = withExpose({});
  const extra = { ...withExpose({}), action_level: { homeyCapabilities: ['action_level'], expose: { name: 'action_level', property: 'action_level', access: 1 } } };
  assert.notEqual(capabilityMappingsSignature(base), capabilityMappingsSignature(extra));
});

test('the signature changes when a property maps to another capability', () => {
  const before = { voltage: { homeyCapabilities: ['measure_voltage'], expose: { type: 'numeric', name: 'voltage', property: 'voltage', unit: 'V', access: 1 } } };
  const after = { voltage: { homeyCapabilities: ['measure_voltage_mv'], expose: { type: 'numeric', name: 'voltage', property: 'voltage', unit: 'mV', access: 1 } } };
  assert.notEqual(capabilityMappingsSignature(before), capabilityMappingsSignature(after));
});

test('the signature does not depend on property order', () => {
  const a = { onoff: { homeyCapabilities: ['onoff'], expose: { name: 'state', property: 'state', access: 3 } }, ...withExpose({}) };
  const b = { ...withExpose({}), onoff: { homeyCapabilities: ['onoff'], expose: { name: 'state', property: 'state', access: 3 } } };
  assert.equal(capabilityMappingsSignature(a), capabilityMappingsSignature(b));
});

test('the signature follows a changed enum value list', () => {
  const before = { preset: { homeyCapabilities: ['preset'], expose: { type: 'enum', name: 'preset', property: 'preset', access: 3, values: ['auto', 'manual'] } } };
  const after = { preset: { homeyCapabilities: ['preset'], expose: { type: 'enum', name: 'preset', property: 'preset', access: 3, values: ['auto', 'manual', 'holiday'] } } };
  assert.notEqual(capabilityMappingsSignature(before), capabilityMappingsSignature(after),
    'setCommand validates enum values against this list');
});

test('the white light of a white and color light maps to the main light capabilities', () => {
  // Aqara T1M: a white panel and a separate color ring, without a main light
  const t1m = {
    definition: {
      model: 'CL-L02D',
      exposes: [
        { type: 'light', endpoint: 'white', features: [binary('state_white', { access: 7 }), numeric('brightness_white', { access: 7 }), numeric('color_temp_white', { access: 7 })] },
        { type: 'light', endpoint: 'rgb', features: [binary('state_rgb', { access: 7 }), numeric('brightness_rgb', { access: 7 })] },
      ],
    },
  };
  const mappings = mapCapabilities(t1m);
  assert.deepEqual(mappings.state_white.homeyCapabilities, ['onoff']);
  assert.deepEqual(mappings.brightness_white.homeyCapabilities, ['dim']);
  assert.deepEqual(mappings.color_temp_white.homeyCapabilities, ['light_temperature']);
  const onoff = getCapabilityConverters('state_white', mappings.state_white.expose);
  assert.deepEqual(onoff.homeyToZ2m({ onoff: false }, () => undefined), { state_white: 'OFF' });
  assert.deepEqual(onoff.z2mToHomey('ON', {}), { onoff: true });
});

test('a main light keeps the main capabilities, also when an endpoint light comes first', () => {
  // Gledopto GL-C-007-2ID lists its rgb and white endpoints before the main light
  const device = {
    definition: {
      model: 'GL-C-007-2ID',
      exposes: [
        { type: 'light', endpoint: 'white', features: [binary('state_white'), numeric('brightness_white', { access: 3 })] },
        { type: 'light', features: [binary('state'), numeric('brightness', { access: 3 })] },
      ],
    },
  };
  const mappings = mapCapabilities(device);
  assert.deepEqual(mappings.state.homeyCapabilities, ['onoff']);
  assert.deepEqual(mappings.brightness.homeyCapabilities, ['dim']);
  assert.equal(mappings.state_white, undefined);
});

const enumExpose = (property, values, access, extra = {}) => ({
  type: 'enum', name: property, property, values, access, ...extra,
});
const withExposes = (exposes) => ({ ieee_address: '0x02', definition: { model: 'X', description: 'X', exposes } });

test('an unmapped read only enum is shown as text', () => {
  const mappings = mapCapabilities(withExposes([enumExpose('motor_state', ['opening', 'closing', 'stopped'], 1)]));
  assert.deepEqual(mappings.motor_state.homeyCapabilities, ['enum_state.motor_state']);
  const converters = getCapabilityConverters('motor_state', mappings.motor_state.expose);
  assert.deepEqual(converters.z2mToHomey('opening', {}), { 'enum_state.motor_state': 'opening' });
  assert.equal(converters.homeyToZ2m, undefined);
});

test('an unmapped settable enum of off and one value is a switch', () => {
  const expose = enumExpose('system_mode_l3', ['off', 'heat'], 7);
  const mappings = mapCapabilities(withExposes([expose]));
  assert.deepEqual(mappings.system_mode_l3.homeyCapabilities, ['onoff.system_mode_l3']);
  const converters = getCapabilityConverters('system_mode_l3', expose);
  assert.deepEqual(converters.z2mToHomey('heat', {}), { 'onoff.system_mode_l3': true });
  assert.deepEqual(converters.homeyToZ2m({ 'onoff.system_mode_l3': false }, () => undefined), { system_mode_l3: 'off' });
});

test('other unmapped settable enums, settings and composite features get no capability', () => {
  const mappings = mapCapabilities(withExposes([
    enumExpose('temperature_unit', ['celsius', 'fahrenheit'], 7),
    enumExpose('status_led', ['on', 'off'], 1, { category: 'config' }),
    { type: 'composite', property: 'warning', features: [enumExpose('mode', ['stop', 'burglar'], 3)] },
  ]));
  ['temperature_unit', 'status_led', 'mode'].forEach((property) => assert.equal(mappings[property], undefined, property));
});

test('a manual mapping wins over the generic enum mapping', () => {
  const mappings = mapCapabilities(withExposes([enumExpose('system_mode', ['off', 'heat'], 7)]));
  assert.deepEqual(mappings.system_mode.homeyCapabilities, ['system_mode']);
});

test('flowEnums offers every enum but settings, actions and composite features', () => {
  const enums = flowEnums(withExposes([
    { type: 'climate', features: [enumExpose('preset', ['manual', 'schedule'], 7, { label: 'Preset' })] },
    enumExpose('temperature_unit', ['celsius', 'fahrenheit'], 2),
    enumExpose('battery_state', ['low', 'full'], 1),
    enumExpose('status_led', ['on', 'off'], 3, { category: 'config' }),
    enumExpose('action', ['single'], 1),
    { type: 'composite', property: 'warning', features: [enumExpose('mode', ['stop'], 2)] },
  ]));
  assert.deepEqual(enums.map((e) => [e.property, e.label, e.readable, e.settable]), [
    ['preset', 'Preset', true, true],
    ['temperature_unit', 'Temperature unit', false, true],
    ['battery_state', 'Battery state', true, false],
  ]);
});

test('a binary maps with the on and off values of its own expose', () => {
  const eco = binary('eco_mode', { value_on: 'On', value_off: 'Off' });
  const converters = getCapabilityConverters('eco_mode', eco);
  assert.deepEqual(converters.z2mToHomey('On', {}), { 'onoff.eco': true });
  assert.deepEqual(converters.homeyToZ2m({ 'onoff.eco': false }, () => undefined), { eco_mode: 'Off' });

  const window = binary('window_open', { access: 1, value_on: 'open', value_off: 'closed' });
  const windowConverters = getCapabilityConverters('window_open', window);
  assert.deepEqual(windowConverters.z2mToHomey('open', {}), { 'alarm_generic.open_window': true });
  assert.equal(windowConverters.homeyToZ2m, undefined);
});

test('a numbered state that is not a binary is not a switch', () => {
  const mappings = mapCapabilities(withExposes([
    { type: 'cover', features: [enumExpose('state_1', ['OPEN', 'CLOSE', 'STOP'], 3)] },
    { type: 'switch', features: [binary('state_2')] },
  ]));
  assert.equal(mappings.state_1, undefined); // settable enum: only in the flow cards
  assert.deepEqual(mappings.state_2.homeyCapabilities, ['onoff.2']);
});

test('a read only enum a manual entry does not map still gets the generic mapping', () => {
  const mappings = mapCapabilities(withExposes([enumExpose('state_1', ['Manual', 'Auto'], 1)]));
  assert.deepEqual(mappings.state_1.homeyCapabilities, ['enum_state.state_1']);
});

test('settings get no capability, except the properties on the allow list', () => {
  const mappings = mapCapabilities(withExposes([
    enumExpose('power_on_behavior', ['off', 'on'], 7, { category: 'config' }),
    binary('child_lock', { value_on: 'LOCK', value_off: 'UNLOCK', category: 'config' }),
    { type: 'switch', features: [binary('state', { category: 'config' })] },
  ]));
  assert.equal(mappings.power_on_behavior, undefined);
  assert.deepEqual(mappings.child_lock.homeyCapabilities, ['locked.child']);
  assert.deepEqual(mappings.state.homeyCapabilities, ['onoff']);
});

test('a setting is exposed, so it is never picked up as a discovered property', () => {
  const { isExposed } = require('../.homeybuild/capabilitymap');
  const device = withExposes([{ type: 'light', features: [binary('state')] }, enumExpose('power_on_behavior', ['on'], 7, { category: 'config' })]);
  assert.ok(isExposed(device, 'power_on_behavior'));
  assert.ok(isExposed(device, 'state'));
  assert.ok(!isExposed(device, 'battery'));
});

test('preset and system_mode pickers get the device\'s own values', () => {
  const { deviceEnumValues } = require('../.homeybuild/capabilitymap');
  const manifest = require('../app.json').capabilities.preset.values;
  const values = deviceEnumValues('preset', enumExpose('preset', ['manual', 'temporary_manual'], 7), manifest);
  assert.deepEqual(values.map((v) => v.id), ['manual', 'temporary_manual']);
  assert.equal(values[0].title.nl, manifest.find((v) => v.id === 'manual').title.nl);
  assert.deepEqual(values[1].title, { en: 'Temporary manual' });
  assert.equal(deviceEnumValues('system_mode', enumExpose('system_mode', ['off', 'heat'], 7)).length, 2);
  assert.equal(deviceEnumValues('temperature_unit', enumExpose('temperature_unit', ['celsius'], 7)), undefined);
  // TO-Q-SY1-JZT: values the manifest does not have, which Homey would refuse
  const indicator = deviceEnumValues('indicator_mode', enumExpose('indicator_mode', ['off', 'on_off', 'off_on'], 7));
  assert.deepEqual(indicator.map((v) => v.id), ['off', 'on_off', 'off_on']);
});

test('every device-valued enum capability passes the Z2M value through unchanged', () => {
  const { getCapabilityConverters } = require('../.homeybuild/capabilitymap');
  for (const property of ['preset', 'system_mode', 'fan_mode', 'effect', 'sensitivity', 'motion_sensitivity', 'sensor',
    'pilot_wire_mode', 'mode', 'programming_operation_mode']) {
    const expose = enumExpose(property, ['x_y'], 7);
    const converters = getCapabilityConverters(property, expose);
    const [capability] = mapCapabilities(withExposes([expose]))[property].homeyCapabilities;
    assert.deepEqual(converters.z2mToHomey('x_y'), { [capability]: 'x_y' }, property);
    assert.deepEqual(converters.homeyToZ2m({ [capability]: 'x_y' }, () => undefined), { [property]: 'x_y' }, property);
  }
});

test('energy values are converted to the unit of the Homey capability', () => {
  const { standardUnit } = require('../.homeybuild/capabilitymap');
  const toHomey = (property, unit, value) => getCapabilityConverters(property, numeric(property, { unit })).z2mToHomey(value);
  assert.deepEqual(toHomey('current_summ_delivered', 'Wh', 1234567), { meter_power: 1234.567 });
  assert.deepEqual(toHomey('current_summ_delivered', 'kWh', 12.3), { meter_power: 12.3 });
  assert.deepEqual(toHomey('active_power', 'mWt', 1500), { measure_power: 1.5 });
  assert.deepEqual(toHomey('current', 'mA', 250), { measure_current: 0.25 });
  assert.deepEqual(toHomey('energy', undefined, 5), { meter_power: 5 });
  assert.equal(standardUnit('meter_power.tier1', 'Wh').unit, 'kWh');
  assert.deepEqual(toHomey('pressure', 'kPa', 101.3), { measure_pressure: 1013 });
  assert.equal(standardUnit('measure_temperature', '°F').convert(212), 100);
  assert.equal(standardUnit('measure_humidity', '%'), undefined);
});

test('read only values without a manual mapping get a capability by type and unit', () => {
  const mappings = mapCapabilities(withExposes([
    numeric('energy_a', { unit: 'Wh' }),
    numeric('water_pressure', { unit: 'bar' }),
    numeric('action_user'),
    binary('water_leak_alarm_1', { access: 1, value_on: true, value_off: false }),
    binary('charging', { access: 1, value_on: true, value_off: false }),
    { type: 'text', name: 'tariff', property: 'tariff', access: 1 },
  ]));
  assert.deepEqual(mappings.energy_a.homeyCapabilities, ['meter_power.energy_a']);
  assert.deepEqual(mappings.water_pressure.homeyCapabilities, ['measure_pressure.water_pressure']);
  assert.deepEqual(mappings.action_user.homeyCapabilities, ['measure_value.action_user']);
  assert.deepEqual(mappings.water_leak_alarm_1.homeyCapabilities, ['alarm_water.water_leak_alarm_1']);
  assert.deepEqual(mappings.charging.homeyCapabilities, ['binary_state.charging']);
  assert.deepEqual(mappings.tariff.homeyCapabilities, ['text_state.tariff']);
  assert.deepEqual(getCapabilityConverters('energy_a', numeric('energy_a', { unit: 'Wh' })).z2mToHomey(1500), { 'meter_power.energy_a': 1.5 });
  assert.deepEqual(getCapabilityConverters('water_pressure', numeric('water_pressure', { unit: 'bar' })).z2mToHomey(1.5), { 'measure_pressure.water_pressure': 1500 });
});

test('settable values, settings and diagnostics get no generic capability, but settable ones get flow cards', () => {
  const { flowValues } = require('../.homeybuild/capabilitymap');
  const device = withExposes([
    numeric('countdown', { access: 7, value_min: 0, value_max: 43200 }),
    numeric('power_outage_count', { category: 'diagnostic' }),
    binary('led_enable', { category: 'config' }),
    { type: 'text', name: 'schedule_monday', property: 'schedule_monday', access: 7 },
    { type: 'text', name: 'PMTSD_from_W100_Data', property: 'PMTSD_from_W100_Data', access: 1 },
  ]);
  const mappings = mapCapabilities(device);
  ['countdown', 'power_outage_count', 'led_enable'].forEach((property) => assert.equal(mappings[property], undefined, property));
  assert.deepEqual(flowValues(device).map((v) => [v.property, v.settable]), [['countdown', true]]);
});

test('a state a group reports is settable, also when its member only exposes state_1', () => {
  const member = withExposes([{ type: 'switch', features: [binary('state_1')] }]);
  const mappings = mapCapabilities(member, { isGroup: true, discoveredProperties: ['state'] });
  assert.deepEqual(mappings.state.homeyCapabilities, ['onoff']);
  assert.equal(mappings.state.expose.access & 2, 2);
  assert.equal(mapCapabilities(member, { discoveredProperties: ['state'] }).state.expose.access & 2, 0);
});

test('values on the generic skip list get no capability', () => {
  const text = (property) => ({ type: 'text', name: property, property, access: 1 });
  const mappings = mapCapabilities(withExposes([text('schedule_monday'), text('PMTSD_from_W100_Data'), text('tariff')]));
  assert.deepEqual(Object.keys(mappings).filter((p) => p !== 'linkquality' && p !== 'last_seen'), ['tariff']);
});

test('the name refines a unit that can mean several things', () => {
  const mappings = mapCapabilities(withExposes([
    numeric('eco2', { unit: 'ppm' }),
    numeric('carbon_monoxide_level', { unit: 'ppm' }),
    numeric('tds', { unit: 'ppm' }),
    numeric('battery2', { unit: '%' }),
    numeric('fill_percent', { unit: '%' }),
    numeric('power_reactive', { unit: 'VAR' }),
    numeric('flow_rate', { unit: 'm³/h' }),
    binary('sensor_fault', { access: 1, value_on: true, value_off: false }),
    binary('sos_alarm', { access: 1, value_on: true, value_off: false }),
  ]));
  const cap = (property) => mappings[property].homeyCapabilities[0];
  assert.equal(cap('eco2'), 'measure_co2.eco2');
  assert.equal(cap('carbon_monoxide_level'), 'measure_co.carbon_monoxide_level');
  assert.equal(cap('tds'), 'measure_value.tds');
  assert.equal(cap('battery2'), 'measure_battery.battery2');
  assert.equal(cap('fill_percent'), 'measure_value.fill_percent');
  assert.equal(cap('power_reactive'), 'measure_reactive_power.power_reactive');
  assert.equal(cap('flow_rate'), 'measure_water.flow_rate');
  assert.equal(cap('sensor_fault'), 'alarm_problem.sensor_fault');
  assert.equal(cap('sos_alarm'), 'alarm_generic.sos_alarm');
  assert.deepEqual(getCapabilityConverters('flow_rate', numeric('flow_rate', { unit: 'm³/h' })).z2mToHomey(0.6), { 'measure_water.flow_rate': 10 });
});

test('an unknown value (null) leaves the capability as is', () => {
  ['temperature', 'humidity', 'contact', 'state'].forEach((property) => {
    const expose = property === 'contact' || property === 'state'
      ? { type: 'binary', name: property, property, access: 7, value_on: property === 'state' ? 'ON' : false, value_off: property === 'state' ? 'OFF' : true }
      : { type: 'numeric', name: property, property, access: 1 };
    const converters = getCapabilityConverters(property, expose);
    assert.ok(converters, property);
    assert.equal(converters.z2mToHomey(null, {}), null, property);
  });
});
