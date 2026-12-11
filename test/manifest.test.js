'use strict';

// Structural checks between the capability map and the composed app manifest. These catch the
// mistakes that are invisible until a user hits them: a capability that does not exist, a flow
// card pointing at a capability nothing produces, or a capability with no way to use it in a flow.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { execSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
const {
  supportedProperties, mapCapabilities, getCapabilityConverters, isGenericMapping,
} = require('../.homeybuild/capabilitymap');

// Capabilities the map can put on a device, found by mapping every property of the map with each
// kind of expose. An expose kind the map does not handle falls to the generic mapping: skipped.
const exposeKinds = [
  { type: 'numeric', unit: 'V' }, { type: 'numeric' },
  { type: 'binary', value_on: 'ON', value_off: 'OFF' }, { type: 'binary', value_on: 'LOCK', value_off: 'UNLOCK' },
  { type: 'enum', values: ['OPEN', 'CLOSE', 'STOP'] }, { type: 'enum', values: ['ON', 'OFF'] },
  { type: 'composite', name: 'color_xy', features: [{ name: 'x' }, { name: 'y' }] },
  {},
];
const mappedCaps = new Set();
const settableCaps = new Set();
supportedProperties().forEach((property) => exposeKinds.forEach((kind) => [1, 7].forEach((access) => {
  const expose = {
    name: property, ...kind, property, access,
  };
  if (isGenericMapping(property, expose)) return;
  const mapping = mapCapabilities({ definition: { exposes: [expose] } }, { isGroup: true })[property];
  if (!mapping) return;
  mapping.homeyCapabilities.forEach((cap) => mappedCaps.add(cap));
  if (access === 7 && getCapabilityConverters(property, expose)?.homeyToZ2m) {
    mapping.homeyCapabilities.forEach((cap) => settableCaps.add(cap));
  }
})));
mappedCaps.add('measure_linkquality'); // skipped above by isGroup, which keeps last_seen out
mappedCaps.add('last_seen');
mappedCaps.add('enum_state'); // from the generic enum mapping
['measure_value', 'binary_state', 'text_state', 'measure_reactive_power', 'meter_reactive_energy'].forEach((cap) => mappedCaps.add(cap)); // from the generic value mapping

// Capabilities the bridge declares in its driver, outside the map. They are not in the driver
// manifest: the bridge passes them at pairing time.
const bridgeSource = fs.readFileSync(path.join(root, 'src', 'drivers', 'bridge', 'driver.ts'), 'utf8');
const bridgeCaps = new Set([...bridgeSource.split('const capabilities = [')[1].split('];')[0]
  .matchAll(/'([A-Za-z0-9_.]+)'/g)].map((m) => m[1]));

// Capabilities that deliberately have no trigger card. Keep in sync with the comment in capabilitymap.ts
const NO_TRIGGER_BY_DESIGN = new Set([
  'effect', 'effect.11', // Z2M exposes these as SET only, the value only changes when Homey writes it
  'button.identify', // the converter only ever yields false
  'last_seen', // updates on every message, a trigger would spam flows
  'sensor', // configuration only: which temperature sensor a thermostat uses
  'measure_voltage_mv', // plain custom capability, its base has no sub capabilities
  'enum_state', // the generic enum_changed card covers it
  'measure_value', 'binary_state', 'text_state', // the generic value cards cover them
]);

const cardCapability = (card) => {
  const filter = (card.args || []).map((a) => a.filter).find((f) => f && f.includes('capabilities='));
  return filter ? filter.match(/capabilities=([A-Za-z0-9_.|]+)/)[1].split('|') : [];
};
const allCards = () => ['triggers', 'conditions', 'actions']
  .flatMap((kind) => (manifest.flow[kind] || []).map((card) => ({ kind, ...card })));

test('every capability the map produces is defined', (t) => {
  // homey-lib holds the list of system capabilities. It is not a dependency of this app: it comes
  // with the globally installed Homey CLI, so look there as well before giving up.
  const load = () => {
    try {
      return require('homey-lib/assets/capability/capabilities.json');
    } catch (e) { /* not a local dependency */ }
    try {
      const globalRoot = execSync('npm root -g', { encoding: 'utf8' }).trim();
      const req = createRequire(path.join(globalRoot, 'noop.js'));
      return req('homey/node_modules/homey-lib/assets/capability/capabilities.json');
    } catch (e) { return null; }
  };
  const capabilities = load();
  if (!capabilities) {
    t.skip('homey-lib not found, install the Homey CLI to run this check');
    return;
  }
  // the file is an array of capability ids, but tolerate an object keyed by id as well
  const systemCaps = new Set(Array.isArray(capabilities)
    ? capabilities.map((cap) => (typeof cap === 'string' ? cap : cap.id))
    : Object.keys(capabilities));
  assert.ok(systemCaps.has('onoff'), 'sanity check on the system capability list');
  const custom = new Set(Object.keys(manifest.capabilities || {}));
  const undefined_ = [...mappedCaps].filter((cap) => {
    const base = cap.split('.')[0];
    return !systemCaps.has(base) && !custom.has(base);
  });
  assert.deepEqual(undefined_, [], 'these would fail addCapability at runtime');
});

test('no flow card points at a capability that is never produced', () => {
  const orphans = allCards().flatMap((card) => cardCapability(card)
    .filter((cap) => !mappedCaps.has(cap) && !bridgeCaps.has(cap))
    .map((cap) => `${card.kind}:${card.id} -> ${cap}`));
  assert.deepEqual(orphans, [], 'dead cards: they can never appear on a device');
});

test('no custom capability is defined without being used', () => {
  const unused = Object.keys(manifest.capabilities || {})
    .filter((cap) => !bridgeCaps.has(cap) && ![...mappedCaps].some((m) => m.split('.')[0] === cap));
  assert.deepEqual(unused, []);
});

test('every settable custom or sub capability has an action card', () => {
  const actionIds = new Set((manifest.flow.actions || []).map((c) => c.id));
  const settable = [...settableCaps]
    .filter((cap) => cap.includes('.') || (manifest.capabilities || {})[cap.split('.')[0]]);
  const missing = settable.filter((cap) => !actionIds.has(cap));
  assert.deepEqual(missing, [], 'settable from Z2M but not settable from a flow');
});

test('every custom or sub capability has a trigger card, or is a documented exception', () => {
  const triggerIds = new Set((manifest.flow.triggers || []).map((c) => c.id));
  const hasTrigger = (cap) => ['changed', 'true', 'false'].some((s) => triggerIds.has(`${cap}_${s}`));
  const missing = [...mappedCaps]
    .filter((cap) => cap.includes('.') || (manifest.capabilities || {})[cap.split('.')[0]])
    .filter((cap) => !hasTrigger(cap) && !NO_TRIGGER_BY_DESIGN.has(cap))
    .sort();
  assert.deepEqual(missing, [], 'no way to react to these in a flow');
});

test('every deliberate trigger exception is still a real capability', () => {
  const stale = [...NO_TRIGGER_BY_DESIGN].filter((cap) => !mappedCaps.has(cap));
  assert.deepEqual(stale, [], 'the exception list has drifted from the map');
});

test('every flow token matches the capability of its card', () => {
  const mismatched = (manifest.flow.triggers || [])
    .filter((card) => card.id.endsWith('_changed'))
    .filter((card) => {
      const [capability] = cardCapability(card);
      return capability && !(card.tokens || []).some((token) => token.name === capability);
    })
    .map((card) => card.id);
  assert.deepEqual(mismatched, [], 'card filters on one capability but hands the flow another token');
});

test('every capability icon referenced by the manifest exists', () => {
  const missing = Object.entries(manifest.capabilities || {})
    .filter(([, def]) => def.icon)
    .filter(([, def]) => !fs.existsSync(path.join(root, def.icon)))
    .map(([id, def]) => `${id} -> ${def.icon}`);
  assert.deepEqual(missing, []);
});

test('pairing stores the store version alongside the mappings', () => {
  // Without it isStoreUpToDate() is false on the first onInit, and state messages arriving between
  // connectBridge() and migrateStore() are dropped
  const src = fs.readFileSync(path.join(root, 'src', 'drivers', 'Zigbee2MQTTDriver.ts'), 'utf8');
  assert.match(src, /store:\s*\{\s*capabilityMappings,\s*storeVersion: STORE_VERSION\s*\}/,
    'the pairing entry must have a versioned store');
  assert.match(src, /import \{ STORE_VERSION \} from '\.\/Zigbee2MQTTDevice';/,
    'the pairing entry must use the shared constant, not a copy');
  ['device', 'group'].forEach((driver) => {
    const driverSrc = fs.readFileSync(path.join(root, 'src', 'drivers', driver, 'driver.ts'), 'utf8');
    assert.match(driverSrc, /this\.pairingEntry\(/, `${driver} driver must pair through pairingEntry`);
  });
});
