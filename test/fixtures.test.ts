/** Recorded logs. The expected values are from wpilog2json's tests, which compare them with owlet's export. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import parser from '../src/hoot.ts';
import { at, open } from './studio.ts';

const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`fixtures/${name}.hoot`, import.meta.url)));

test('compliancy 19 custom signals', async () => {
	const log = await open(await fixture('hoot-c19'));
	const expected = ['A', 64, 'B', 63, 'C', 65, 'D', 66, 'E', 64, 'F', 2, 'G', 66];
	assert.deepEqual(
		log.entries.get('/str')?.values.flatMap((value) => [value[0], value.length]),
		expected,
	);
	assert.deepEqual(log.entries.get('/ints')?.values.slice(5), [[], [-126, -113, -100, -87, -74, -61, -48, -35]]);
	// Past 32 bits of microseconds.
	assert.equal(at(log, '/highTimestamp', 5000.330247), -15.75);
	assert.equal(log.entries.get('/highTimestamp')?.unit, 'V');
	assert.deepEqual(log.warnings, []);
});

test('compliancy 19 devices are on the bus in the header', async () => {
	const bytes = await fixture('hoot-c19-rio');
	const log = await open(bytes);
	assert.deepEqual(log.entries.get('/Phoenix6/rio/TalonFX-16/DeviceTemp')?.values, [27, 27, 27]);
	assert.deepEqual(log.entries.get('/Phoenix6/rio/TalonFX-16/ControlMode')?.values, Array(3).fill('DisabledOutput'));
	bytes.fill(0, 0, 64);
	bytes.set(new TextEncoder().encode('581CANivore'));
	assert.ok((await open(bytes)).entries.has('/Phoenix6/581CANivore/TalonFX-16/Velocity'));
});

test('compliancy 21 devices and custom signals', async () => {
	const log = await open(await fixture('hoot-c21'));
	assert.equal(at(log, '/Phoenix6/sim/TalonFX-9/Position', 0.820839), -2.68701171875);
	assert.equal(log.entries.get('/Phoenix6/sim/TalonFX-9/Velocity')?.unit, 'rotations per second');
	assert.deepEqual(log.entries.get('/names')?.values[0], ['a', 'beta', 'µ', '']);
	assert.deepEqual(log.entries.get('/varying')?.values.slice(0, 2), [['abcd', 'α'], ['w', 'longer']]);
});

test('TalonFX closed loop, faults and resets', async () => {
	const log = await open(await fixture('hoot-c21-talon-probe'));
	const talon = (signal: string, time: number) => at(log, `/Phoenix6/sim/TalonFX-9/${signal}`, time);
	assert.equal(talon('PIDTorqueCurrent_FeedForward', 2.180909), -8.6);
	assert.equal(talon('PIDPosition_Reference', 2.180909), 10000);
	assert.equal(talon('PIDVelocity_ClosedLoopError', 2.180909), -2.75);
	assert.equal(talon('ControlMode', 2.180909), 'MotionMagicExpoVoltage');
	assert.equal(talon('FaultField', 2.190909), 0x82000201);
	assert.equal(talon('StickyFault_RotorFault2', 2.190909), 1);
	assert.deepEqual(log.entries.get('/Phoenix6/sim/TalonFX-9/ResetCount')?.times, [131005, 131100, 131400]);
	assert.deepEqual(log.entries.get('/Phoenix6/aux/TalonFX-9/ResetCount')?.values, [0, 1]);
});

test('structs', async () => {
	const log = await open(await fixture('hoot-structs'));
	const pose = (x: number, y: number, value: number) => ({ translation: { x, y }, rotation: { value } });
	assert.equal(log.entries.get('/poses')?.type, 'struct:Pose2d[]');
	assert.deepEqual(log.entries.get('/poses')?.values.slice(1, 3), [
		[pose(2, -1, 0.2)],
		[pose(4, -2, 0.4), pose(6, -4, 0.5)],
	]);
	assert.ok(log.structs.has('Pose2d') && log.structs.has('Translation2d'));
});

test('a cut off log keeps its complete records', async () => {
	const bytes = await fixture('hoot-c19');
	const log = await open(bytes.slice(0, -5));
	assert.deepEqual(log.entries.get('/highTimestamp')?.values, [-0, -5.25, -10.5, -15.75, -21, -26.25]);
	assert.deepEqual(log.warnings, []);
});

test('chunk boundaries do not change the result', async () => {
	for (const name of ['hoot-c19', 'hoot-c19-rio', 'hoot-c21', 'hoot-c21-talon-probe', 'hoot-structs']) {
		const bytes = await fixture(name);
		const whole = (await open(bytes)).entries;
		for (const chunk of [1, 7, 333]) assert.deepEqual((await open(bytes, chunk)).entries, whole, `${name} by ${chunk}`);
	}
});

test('detects supported versions only', async () => {
	const { test: detect } = parser.detectPrefix!;
	const bytes = await fixture('hoot-c21');
	assert.equal(await detect(bytes.subarray(0, 80)), true);
	assert.equal(await detect(bytes.subarray(0, 79)), false);
	bytes[70] = 22;
	assert.equal(await detect(bytes.subarray(0, 80)), false);
	await assert.rejects(open(bytes), /compliancy 22 is not supported/u);
	await assert.rejects(open(new Uint8Array(5)), /not a HOOT log/u);
});
