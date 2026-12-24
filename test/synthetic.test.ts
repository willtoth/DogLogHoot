import assert from 'node:assert/strict';
import { test } from 'node:test';
import { frames } from '../src/catalog.ts';
import { doubles, HootWriter, int64s, packed, strings, text } from './encode.ts';
import { at, open } from './studio.ts';

test('fields fit their frames', () => {
	for (const { fields, length, device } of frames) {
		for (const { name, bit, width } of fields) assert.ok(width <= 32 && bit + width <= length * 8, `${device} ${name}`);
	}
});

test('CANcoder, Pigeon 2 and CANdle', async () => {
	const log = await open(
		new HootWriter()
			.name('network', 0, 'drive')
			.can(0x65042bc0 | 3, 1000, packed(32, [0, 19, -512], [19, 27, 8192], [46, 13, -1024], [128, 8, 160], [142, 2, 3]))
			.can(0x75042c00 | 5, 1000, packed(64, [0, 28, -131072], [28, 12, 1024], [40, 13, -2048], [360, 20, -256], [448, 16, 25600]))
			.can(0x36045b80 | 7, 1000, packed(8, [3, 15, 12000], [18, 10, 520], [38, 8, 30]))
			.finish(),
	);
	const value = (name: string) => at(log, `/Phoenix6/drive/${name}`, 0.001);
	assert.equal(value('CANcoder-3/Velocity'), -1);
	assert.equal(value('CANcoder-3/Position'), 2);
	assert.equal(value('CANcoder-3/AbsolutePosition'), -0.25);
	assert.equal(value('CANcoder-3/SupplyVoltage'), 12);
	assert.equal(value('CANcoder-3/MagnetHealth'), 'Magnet_Green');
	assert.equal(value('Pigeon2-5/Yaw'), -360);
	assert.equal(value('Pigeon2-5/Pitch'), 45);
	assert.equal(value('Pigeon2-5/Roll'), -90);
	assert.equal(value('Pigeon2-5/AngularVelocityZWorld'), -1);
	assert.equal(value('Pigeon2-5/SupplyVoltage'), 12.5);
	assert.equal(value('CANdle-7/SupplyVoltage'), 12);
	assert.equal(value('CANdle-7/FiveVRailVoltage'), 5.2);
	assert.equal(value('CANdle-7/DeviceTemp'), 30);
});

test('leaves out values Studio rejects', async () => {
	const nan = new DataView(new ArrayBuffer(4));
	nan.setFloat32(0, NaN);
	const log = await open(
		new HootWriter()
			.name('double', 1, 'x')
			.custom('value', 'double', 1, 10, doubles(1))
			.custom('value', 'double', 1, 20, doubles(NaN))
			.custom('value', 'double', 1, 30, doubles(3))
			.name('double[]', 2, 'xs')
			.custom('value', 'double[]', 2, 10, doubles(1, Infinity))
			.custom('value', 'double[]', 2, 20, doubles(1, 2))
			.can(0x62042b40 | 1, 10, packed(64, [320, 32, nan.getUint32(0)]))
			.can(0x62042b40 | 1, 20, packed(64))
			.finish(),
	);
	assert.deepEqual(log.entries.get('/x'), { type: 'double', unit: undefined, times: [10, 30], values: [1, 3] });
	assert.deepEqual(log.entries.get('/xs')?.values, [[1, 2]]);
	assert.deepEqual(log.entries.get('/Phoenix6/CAN-0/TalonFX-1/PIDPosition_Reference')?.times, [20]);
	assert.deepEqual(log.entries.get('/Phoenix6/CAN-0/TalonFX-1/Velocity')?.times, [10, 20]);
	assert.match(log.warnings.join(), /NaN and infinity, from .*x, xs/u);
});

test('integers past 2^53 become doubles', async () => {
	const log = await open(
		new HootWriter()
			.name('int64', 1, 'hash')
			.custom('value', 'int64', 1, 10, int64s(2n ** 60n))
			.name('int64', 2, 'count')
			.custom('value', 'int64', 2, 10, int64s(-5n))
			.finish(),
	);
	assert.deepEqual([log.entries.get('/hash')?.type, log.entries.get('/hash')?.values], ['double', [2 ** 60]]);
	assert.deepEqual([log.entries.get('/count')?.type, log.entries.get('/count')?.values], ['int64', [-5]]);
});

test('keeps both entries when a name changes type, and skips reserved names', async () => {
	const log = await open(
		new HootWriter()
			.name('double', 1, 'mode')
			.custom('value', 'double', 1, 10, doubles(1))
			.name('string', 2, '/mode')
			.custom('value', 'string', 2, 20, text('auto'))
			.name('string', 3, '/.schema/struct:X')
			.custom('value', 'string', 3, 20, text('double x'))
			.finish(),
	);
	assert.deepEqual([...log.entries.keys()], ['/mode', '/mode (string)']);
});

test('a struct Studio does not support only loses its own signal', async () => {
	const kind = Uint8Array.of(1, 0);
	const reference = (id: number) => Uint8Array.of(id, 0);
	const log = await open(
		new HootWriter()
			.name('schema', 1, 'Pose2d')
			.custom('schema', 'schema', 1, 1, kind)
			.custom('value', 'schema', 1, 1, text('double x;double y;double heading'))
			.name('struct', 1, 'pose')
			.custom('schema', 'struct', 1, 1, reference(1))
			.custom('value', 'struct', 1, 10, doubles(1, 2, 3))
			.name('schema', 2, 'Reading')
			.custom('schema', 'schema', 2, 1, kind)
			.custom('value', 'schema', 2, 1, text('int64 id;double v'))
			.name('struct', 2, 'reading')
			.custom('schema', 'struct', 2, 1, reference(2))
			.custom('value', 'struct', 2, 10, new Uint8Array([...int64s(7n), ...doubles(1.5)]))
			.custom('value', 'struct', 2, 20, new Uint8Array([...int64s(2n ** 62n), ...doubles(1.5)]))
			.finish(),
	);
	assert.deepEqual([...log.entries.keys()], ['/reading']);
	assert.deepEqual(log.entries.get('/reading')?.values, [{ id: 7, v: 1.5 }]);
	assert.deepEqual([...log.structs.keys()], ['Reading']);
	assert.match(log.warnings[0]!, /Skipped pose/u);
});

test('splits large signals into messages Studio accepts', async () => {
	const writer = new HootWriter().name('string', 1, 'message').name('double[]', 2, 'big').name('string[]', 3, 'list');
	for (let i = 0; i < 3000; i++) writer.custom('value', 'string', 1, i + 1, text(`${i} `.padEnd(1000, 'x')));
	for (let i = 0; i < 400; i++) writer.custom('value', 'double[]', 2, i + 1, doubles(...Array(1000).fill(i)));
	for (let i = 0; i < 40; i++) writer.custom('value', 'string[]', 3, i + 1, strings(...Array(5000).fill('')));
	// `open()` checks each message's size.
	const log = await open(writer.finish(), 1000);
	assert.equal(log.entries.get('/message')?.values[2999].length, 1000);
	assert.equal(log.entries.get('/big')?.values.length, 400);
	assert.equal(log.entries.get('/list')?.values.length, 40);
	assert.ok(log.columns.length > 5);
	assert.deepEqual(log.warnings, []);
});

test('reports damage but keeps what came before it', async () => {
	const bytes = new HootWriter().name('double', 1, 'x').custom('value', 'double', 1, 10, doubles(1)).finish();
	const damaged = new Uint8Array(bytes.length + 100);
	damaged.set(bytes);
	const log = await open(damaged);
	assert.deepEqual(log.entries.get('/x')?.values, [1]);
	assert.match(log.warnings[0]!, /unread data/u);
});

test('random bytes never crash or hang', async () => {
	let seed = 1;
	for (let run = 0; run < 200; run++) {
		const bytes = Uint8Array.from({ length: 4000 }, () => (seed = (seed * 48271) % 2147483647) & 0xff);
		bytes[70] = 21;
		bytes[71] = 2;
		await open(bytes, run % 2 ? 100 : undefined);
	}
});
