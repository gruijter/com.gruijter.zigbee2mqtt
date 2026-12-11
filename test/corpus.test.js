'use strict';

// Corpus test: runs the mapping over every real device definition that Zigbee2MQTT ships, instead
// of over hand-written fixtures. The mapping decides which Homey capabilities a device gets, and
// syncCapabilities removes and re-adds capabilities to match it, which destroys a user's flows and
// insight history. So the properties asserted here are the ones the whole migration rests on:
// nothing throws, and the signature is stable for an unchanged device. The snapshot test at the
// end shows which devices a mapping change affects.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const herdsman = require('zigbee-herdsman-converters');
const {
  mapCapabilities, mapClassAndIcon, capabilityMappingsSignature, getCapabilityConverters,
} = require('../.homeybuild/capabilitymap');

// The package restricts its exports, so the device modules are loaded by path
const devicesDir = path.join(__dirname, '..', 'node_modules', 'zigbee-herdsman-converters', 'dist', 'devices');

// Definitions whose exposes are a function of the paired device are called without a device and
// with a stub one, and the exposes of both are combined. Those that still fail are counted.
let dynamicExposes = 0;

const stubEndpoint = {
  ID: 1,
  inputClusters: [],
  outputClusters: [],
  clusters: {},
  getClusterAttributeValue: () => undefined,
  supportsInputCluster: () => true,
  supportsOutputCluster: () => true,
};
const stubDevice = {
  ieeeAddr: '0x0', modelID: '', manufacturerName: '', meta: {}, customClusters: {}, endpoints: [stubEndpoint], getEndpoint: () => stubEndpoint,
};
// The ZLinky's exposes depend on the meter mode in its options
const zlinkyOptions = ['standard', 'legacy'].flatMap((linkyMode) => ['single_phase', 'three_phase']
  .flatMap((energyPhase) => [false, true].map((production) => ({ linky_mode: linkyMode, energy_phase: energyPhase, production }))));

function materializeExposes(definition) {
  const optionSets = definition.model === 'ZLinky_TIC' ? zlinkyOptions : [{}];
  const exposes = new Map();
  for (const device of [undefined, stubDevice]) {
    for (const options of optionSets) {
      try {
        const result = definition.exposes(device, options);
        if (Array.isArray(result)) {
          result.forEach((expose) => {
            const key = expose.property || expose.name || expose.type;
            if (!exposes.has(key)) exposes.set(key, expose);
          });
        }
      } catch (error) {
        // this combination does not work for the definition, another one may
      }
    }
  }
  return exposes.size > 0 ? [...exposes.values()] : null;
}

function loadCorpus() {
  const devices = [];
  for (const file of fs.readdirSync(devicesDir).filter((f) => f.endsWith('.js'))) {
    let definitions;
    try {
      ({ definitions } = require(path.join(devicesDir, file)));
    } catch (error) {
      continue; // a device module that will not load is not this app's concern
    }
    if (!Array.isArray(definitions)) continue;

    for (const definition of definitions) {
      let prepared;
      try {
        prepared = herdsman.prepareDefinition(definition);
      } catch (error) {
        continue;
      }
      const exposes = Array.isArray(prepared.exposes) ? prepared.exposes : materializeExposes(prepared);
      if (!exposes) {
        dynamicExposes += 1;
        continue;
      }
      // Shaped like what the bridge publishes on bridge/devices, and passed through JSON the way
      // an MQTT payload is: exposes carry class instances that must not survive into the mapping
      devices.push(JSON.parse(JSON.stringify({
        ieee_address: `0x${(prepared.model || 'unknown')}`,
        model_id: prepared.model,
        definition: {
          model: prepared.model,
          vendor: prepared.vendor,
          description: prepared.description,
          exposes,
          options: prepared.options || [],
        },
      })));
    }
  }
  return devices;
}

const corpus = loadCorpus();

test('the corpus is actually populated', () => {
  // Guards against this whole file silently passing on an empty list after a package upgrade
  assert.ok(corpus.length > 1000, `expected a few thousand devices, got ${corpus.length}`);
  console.log(`    corpus: ${corpus.length} devices, ${dynamicExposes} skipped (exposes could not be materialized)`);
});

test('mapCapabilities never throws on a real device definition', () => {
  const failures = [];
  for (const device of corpus) {
    try {
      mapCapabilities(device, { isGroup: false });
      mapCapabilities(device, { isGroup: true });
    } catch (error) {
      failures.push(`${device.definition.model}: ${error.message}`);
    }
  }
  assert.deepEqual(failures, [], `mapCapabilities threw for ${failures.length} devices`);
});

test('the mapping signature is stable for an unchanged device', () => {
  // This is the property the migration rests on. checkChangedOrDeleted re-maps every device on
  // every bridge/devices publish and migrates when the signature differs, so an unstable signature
  // would strip and re-add capabilities on every user's devices at every Zigbee2MQTT update.
  const unstable = [];
  for (const device of corpus) {
    const first = capabilityMappingsSignature(mapCapabilities(device));
    // Re-parsed exactly as the next MQTT payload would be: new objects, same content
    const republished = JSON.parse(JSON.stringify(device));
    const second = capabilityMappingsSignature(mapCapabilities(republished));
    if (first !== second) unstable.push(device.definition.model);
  }
  assert.deepEqual(unstable, [], `${unstable.length} devices produce an unstable signature`);
});

test('discovered properties do not destabilise the signature', () => {
  // handleDeviceStateMessage adds properties seen in a status report. Re-mapping with the same
  // discovered list must stay stable, or such a device migrates on every list update.
  const unstable = [];
  for (const device of corpus.slice(0, 500)) {
    const discoveredProperties = ['battery', 'linkquality'];
    const a = capabilityMappingsSignature(mapCapabilities(device, { discoveredProperties }));
    const b = capabilityMappingsSignature(mapCapabilities(device, { discoveredProperties }));
    if (a !== b) unstable.push(device.definition.model);
  }
  assert.deepEqual(unstable, [], `${unstable.length} devices are unstable with discovered properties`);
});

test('every mapped capability resolves a converter without throwing', () => {
  const failures = [];
  for (const device of corpus) {
    const mappings = mapCapabilities(device);
    for (const [z2mProperty, mapping] of Object.entries(mappings)) {
      try {
        getCapabilityConverters(z2mProperty, mapping.expose);
      } catch (error) {
        failures.push(`${device.definition.model}/${z2mProperty}: ${error.message}`);
      }
    }
  }
  assert.deepEqual(failures.slice(0, 10), [], `${failures.length} converter lookups threw`);
});

test('mapped capabilities are well formed', () => {
  const bad = [];
  for (const device of corpus) {
    const mappings = mapCapabilities(device);
    const seen = new Set();
    for (const [z2mProperty, mapping] of Object.entries(mappings)) {
      if (!Array.isArray(mapping.homeyCapabilities) || mapping.homeyCapabilities.length === 0) {
        bad.push(`${device.definition.model}/${z2mProperty}: no capabilities`);
        continue;
      }
      for (const cap of mapping.homeyCapabilities) {
        if (typeof cap !== 'string' || cap.trim() === '') bad.push(`${device.definition.model}/${z2mProperty}: empty capability`);
        // A capability may only be claimed by one property, or two properties fight over its value
        if (seen.has(cap)) bad.push(`${device.definition.model}: capability ${cap} claimed twice`);
        seen.add(cap);
      }
    }
  }
  assert.deepEqual(bad.slice(0, 10), [], `${bad.length} malformed mappings`);
});

test('mapClassAndIcon returns a class the driver settings actually offer', () => {
  const settings = JSON.parse(fs.readFileSync(
    path.join(__dirname, '..', 'drivers', 'device', 'driver.settings.compose.json'), 'utf8',
  ));
  const allowed = new Set();
  (function walk(node) {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === 'object') {
      if (node.id === 'homeyclass' && Array.isArray(node.values)) node.values.forEach((v) => allowed.add(v.id));
      Object.values(node).forEach(walk);
    }
  }(settings));
  assert.ok(allowed.size > 0, 'could not find the homeyclass setting');

  const icons = fs.readdirSync(path.join(__dirname, '..', 'drivers', 'device', 'assets'));
  const bad = [];
  for (const device of corpus) {
    let result;
    try {
      result = mapClassAndIcon(device);
    } catch (error) {
      bad.push(`${device.definition.model}: threw ${error.message}`);
      continue;
    }
    if (!allowed.has(result.homeyClass)) bad.push(`${device.definition.model}: class ${result.homeyClass} is not selectable`);
    if (!icons.includes(result.icon)) bad.push(`${device.definition.model}: icon ${result.icon} is missing`);
  }
  assert.deepEqual([...new Set(bad)].slice(0, 10), [], `${bad.length} devices map to an unusable class or icon`);
});

// Snapshot of the capabilities, class and icon of every device. A change to the mapping, or a
// zigbee-herdsman-converters upgrade, fails this test with the devices it affects. When every change
// is intended, update the snapshot with `UPDATE_SNAPSHOT=1 npm test` and review it with git diff.
const snapshotFile = path.join(__dirname, 'corpus.snapshot.json');
const herdsmanVersion = require('zigbee-herdsman-converters/package.json').version;

function corpusSnapshot() {
  const snapshot = {};
  for (const device of corpus) {
    const { vendor, model } = device.definition;
    let key = `${vendor} | ${model}`;
    for (let i = 2; key in snapshot; i += 1) key = `${vendor} | ${model} #${i}`;
    const caps = Object.entries(mapCapabilities(device))
      .map(([property, mapping]) => `${property}>${mapping.homeyCapabilities.join('+')}`)
      .sort();
    const { homeyClass, icon } = mapClassAndIcon(device);
    snapshot[key] = { class: homeyClass, icon, caps };
  }
  return snapshot;
}

function writeSnapshot(devices) {
  // One device per line, so git diff shows exactly the devices that changed
  const lines = Object.keys(devices).sort().map((key) => `    ${JSON.stringify(key)}: ${JSON.stringify(devices[key])}`);
  fs.writeFileSync(snapshotFile, `{\n  "herdsmanVersion": ${JSON.stringify(herdsmanVersion)},\n  "devices": {\n${lines.join(',\n')}\n  }\n}\n`);
}

test('the mapping of every device matches the snapshot', () => {
  const current = corpusSnapshot();
  if (process.env.UPDATE_SNAPSHOT || !fs.existsSync(snapshotFile)) {
    writeSnapshot(current);
    return;
  }
  const saved = JSON.parse(fs.readFileSync(snapshotFile, 'utf8'));
  const changes = [];
  for (const key of new Set([...Object.keys(saved.devices), ...Object.keys(current)])) {
    const before = saved.devices[key];
    const after = current[key];
    if (!after) changes.push(`removed  ${key}`);
    else if (!before) changes.push(`added    ${key}`);
    else if (JSON.stringify(before) !== JSON.stringify(after)) {
      const lost = before.caps.filter((cap) => !after.caps.includes(cap));
      const gained = after.caps.filter((cap) => !before.caps.includes(cap));
      const parts = [];
      if (lost.length) parts.push(`- ${lost.join(' ')}`);
      if (gained.length) parts.push(`+ ${gained.join(' ')}`);
      if (before.class !== after.class || before.icon !== after.icon) {
        parts.push(`${before.class}/${before.icon} -> ${after.class}/${after.icon}`);
      }
      changes.push(`changed  ${key}: ${parts.join(', ')}`);
    }
  }
  const herdsmanNote = saved.herdsmanVersion === herdsmanVersion ? ''
    : ` (zigbee-herdsman-converters ${saved.herdsmanVersion} -> ${herdsmanVersion})`;
  assert.deepEqual(
    changes.slice(0, 50),
    [],
    `${changes.length} devices differ from the snapshot${herdsmanNote}. `
    + 'If intended, run UPDATE_SNAPSHOT=1 npm test and review the diff.',
  );
});
