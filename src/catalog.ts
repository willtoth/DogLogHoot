/**
 * Layouts of the CTRE device frames that can be decoded. TalonFX is ported from wpilog2json, and the other devices from
 * hoot-polars. See THIRD_PARTY_NOTICES.md.
 */

export type Decode =
	| { kind: 'signed'; scale: number }
	| { kind: 'unsigned'; scale: number; offset: number }
	/** The top `width` bits of a float32, clamped to the closed loop range. */
	| { kind: 'float' }
	/** An unsigned value that saturates. */
	| { kind: 'max'; max: number }
	| { kind: 'enum'; names: readonly string[] };

export type Field = { name: string; unit?: string; bit: number; width: number; decode: Decode };
export type Frame = {
	/** The CAN arbitration ID, without the device number in the low 6 bits. */
	id: number;
	device: string;
	/** Payload bytes. */
	length: number;
	fields: readonly Field[];
};

const signed = (name: string, unit: string | undefined, bit: number, width: number, scale: number): Field => ({
	name,
	unit,
	bit,
	width,
	decode: { kind: 'signed', scale },
});
const unsigned = (
	name: string,
	unit: string | undefined,
	bit: number,
	width: number,
	scale = 1,
	offset = 0,
): Field => ({ name, unit, bit, width, decode: { kind: 'unsigned', scale, offset } });
const count = (name: string, bit: number, width: number) => unsigned(name, undefined, bit, width);
const float = (name: string, unit: string, bit: number, width: number): Field => ({
	name,
	unit,
	bit,
	width,
	decode: { kind: 'float' },
});
const named = (name: string, bit: number, width: number, names: readonly string[]): Field => ({
	name,
	bit,
	width,
	decode: { kind: 'enum', names },
});

// Spelled the way Studio parses units.
const rot = 'rotations';
const rps = 'rotations per second';
const rps2 = 'rotations per second²';
const celsius = '°C';
const degrees = 'degrees';
const dps = 'degrees per second';

// prettier-ignore
const controlModes = [
	'DisabledOutput', 'NeutralOut', 'StaticBrake',
	'DutyCycleOut', 'PositionDutyCycle', 'VelocityDutyCycle', 'MotionMagicDutyCycle',
	'DutyCycleFOC', 'PositionDutyCycleFOC', 'VelocityDutyCycleFOC', 'MotionMagicDutyCycleFOC',
	'VoltageOut', 'PositionVoltage', 'VelocityVoltage', 'MotionMagicVoltage',
	'VoltageFOC', 'PositionVoltageFOC', 'VelocityVoltageFOC', 'MotionMagicVoltageFOC',
	'TorqueCurrentFOC', 'PositionTorqueCurrentFOC', 'VelocityTorqueCurrentFOC', 'MotionMagicTorqueCurrentFOC',
	'Follower', 'Reserved', 'CoastOut', 'UnauthorizedDevice', 'MusicTone',
	'MotionMagicVelocityDutyCycle', 'MotionMagicVelocityDutyCycleFOC',
	'MotionMagicVelocityVoltage', 'MotionMagicVelocityVoltageFOC', 'MotionMagicVelocityTorqueCurrentFOC',
	'MotionMagicExpoDutyCycle', 'MotionMagicExpoDutyCycleFOC',
	'MotionMagicExpoVoltage', 'MotionMagicExpoVoltageFOC', 'MotionMagicExpoTorqueCurrentFOC',
];
// prettier-ignore
const bridgeOutputs = [
	'BridgeReq_Coast', 'BridgeReq_Brake', '', '', '', '',
	'BridgeReq_Trapez', 'BridgeReq_FOCTorque', 'BridgeReq_MusicTone', 'BridgeReq_FOCEasy', '', '',
	'BridgeReq_FaultBrake', 'BridgeReq_FaultCoast', 'BridgeReq_ActiveBrake', 'BridgeReq_VariableBrake',
];
// prettier-ignore
const connectedMotors = [
	'Unknown', 'Falcon500_Integrated', 'KrakenX60_Integrated', 'KrakenX44_Integrated', 'Minion_JST',
	'Brushed_AB', 'Brushed_AC', 'Brushed_BC', 'NEO_JST', 'NEO550_JST', 'VORTEX_JST', 'Custom Brushless',
];
const motorOutputStatuses = ['Unknown', 'Off', 'StaticBraking', 'Motoring', 'DiscordantMotoring', 'RegenBraking'];
const limitStates = ['Closed To Ground', 'Open'];
const enableStates = ['Disabled', 'Enabled'];
const polarities = ['PositiveIsCounterClockwise', 'PositiveIsClockwise'];
const magnetHealth = ['Magnet_Invalid', 'Magnet_Red', 'Magnet_Orange', 'Magnet_Green'];

const talonStatus: Field[] = [
	signed('MotorVoltage', 'V', 2, 13, 0.01),
	named('ForwardLimit', 29, 1, limitStates),
	named('ReverseLimit', 30, 1, limitStates),
	named('AppliedRotorPolarity', 31, 1, polarities),
	signed('DutyCycle', 'fractional', 32, 12, 1 / 1024),
	named('BridgeOutput', 44, 4, bridgeOutputs),
	signed('TorqueCurrent', 'A', 48, 16, 0.01),
	signed('StatorCurrent', 'A', 64, 15, 0.02),
	signed('SupplyCurrent', 'A', 79, 15, 0.02),
	unsigned('SupplyVoltage', 'V', 94, 10, 0.025, 4),
	unsigned('DeviceTemp', celsius, 104, 8),
	unsigned('ProcessorTemp', celsius, 112, 8),
	unsigned('AncillaryDeviceTemp', celsius, 120, 8),
	signed('RotorVelocity', rps, 130, 19, 1 / 512),
	signed('RotorPosition', rot, 149, 27, 1 / 4096),
	signed('Velocity', rps, 194, 19, 1 / 512),
	signed('Position', rot, 213, 27, 1 / 4096),
	signed('Acceleration', rps2, 240, 14, 0.25),
	// Each closed loop output is reported in duty cycle, voltage and torque current units.
	...(
		[
			['IntegratedAccum', 256, 18, 0.01, 0.1],
			['FeedForward', 274, 12, 0.02, 0.2],
			['ProportionalOutput', 392, 18, 0.01, 0.1],
			['DerivativeOutput', 410, 18, 0.01, 0.1],
			['Output', 428, 18, 0.01, 0.1],
		] as const
	).flatMap(([name, bit, width, volts, amps]) => [
		signed(`PIDDutyCycle_${name}`, 'fractional', bit, width, 1 / 1024),
		signed(`PIDMotorVoltage_${name}`, 'V', bit, width, volts),
		signed(`PIDTorqueCurrent_${name}`, 'A', bit, width, amps),
	]),
	named('ControlMode', 286, 6, controlModes),
	count('MotionMagicAtTarget', 315, 1),
	count('MotionMagicIsRunning', 316, 1),
	named('RobotEnable', 317, 1, enableStates),
	named('DeviceEnable', 318, 1, enableStates),
	float('PIDPosition_Reference', rot, 320, 32),
	float('PIDVelocity_Reference', rps, 320, 32),
	// The error omits the least significant mantissa bit.
	float('PIDPosition_ClosedLoopError', rot, 352, 31),
	float('PIDVelocity_ClosedLoopError', rps, 352, 31),
	named('ConnectedMotor', 386, 4, connectedMotors),
	{ name: 'ClosedLoopSlot', bit: 446, width: 2, decode: { kind: 'max', max: 2 } },
	signed('PIDPosition_ReferenceSlope', rps, 448, 16, 1 / 64),
	signed('PIDVelocity_ReferenceSlope', rps2, 448, 16, 1 / 64),
	named('MotorOutputStatus', 465, 3, motorOutputStatuses),
];

function faults(names: readonly string[]): Field[] {
	return [
		count('FaultField', 0, 32),
		count('StickyFaultField', 32, 32),
		...names.flatMap((name, bit) =>
			name ? [count(`Fault_${name}`, bit, 1), count(`StickyFault_${name}`, bit + 32, 1)] : [],
		),
	];
}
// prettier-ignore
const talonFaults = faults([
	'Hardware', 'ProcTemp', 'DeviceTemp', 'Undervoltage', 'BootDuringEnable', 'UnlicensedFeatureInUse',
	'StaticBrakeDisabled', 'UsingFusedCANcoderWhileUnlicensed', 'SupplyCurrLimit', 'StatorCurrLimit',
	'FusedSensorOutOfSync', 'RemoteSensorDataInvalid', 'MissingHardLimitRemote', 'MissingSoftLimitRemote',
	'ForwardSoftLimit', 'ReverseSoftLimit', 'ForwardHardLimit', 'ReverseHardLimit', 'OverSupplyV', 'UnstableSupplyV',
	'RemoteSensorPosOverflow', 'MissingDifferentialFX', 'RemoteSensorReset', 'BridgeBrownout', '',
	'RotorFault1', 'RotorFault2',
]);
const commonFaults = faults(['Hardware', '', '', 'Undervoltage']);

const version: Field[] = [
	count('VersionBuild', 0, 8),
	count('VersionBugfix', 8, 8),
	count('VersionMinor', 16, 8),
	count('VersionMajor', 24, 8),
	count('Version', 0, 32),
	count('IsProLicensed', 47, 1),
];

const axes = ['X', 'Y', 'Z'];

export const frames: readonly Frame[] = [
	// Classic CAN splits the CAN FD status frame into 8-byte pieces.
	...[0x2042c40, 0x2042d40, 0x2042d80, 0x2042dc0, 0x2042e00, 0x2042e40, 0x2042e80, 0x2042ec0].map((id, i) => ({
		id,
		device: 'TalonFX',
		length: 8,
		fields: talonStatus
			.filter((field) => Math.floor(field.bit / 64) === i)
			.map((field) => ({ ...field, bit: field.bit - 64 * i })),
	})),
	{ id: 0x2042b40, device: 'TalonFX', length: 64, fields: talonStatus },
	{
		id: 0x2043040,
		device: 'TalonFX',
		length: 8,
		fields: [
			unsigned('MotorKT', 'Nm/A', 2, 8, 0.0001),
			unsigned('MotorKV', 'RPM/V', 10, 11),
			unsigned('MotorStallCurrent', 'A', 21, 10),
		],
	},
	{ id: 0x2044740, device: 'TalonFX', length: 8, fields: talonFaults },
	{ id: 0x2046bc0, device: 'TalonFX', length: 6, fields: version },
	{
		id: 0x5042bc0,
		device: 'CANcoder',
		length: 32,
		fields: [
			signed('Velocity', rps, 0, 19, 1 / 512),
			signed('Position', rot, 19, 27, 1 / 4096),
			signed('AbsolutePosition', rot, 46, 13, 1 / 4096),
			unsigned('SupplyVoltage', 'V', 128, 8, 0.05, 4),
			named('MagnetHealth', 142, 2, magnetHealth),
		],
	},
	{ id: 0x5044740, device: 'CANcoder', length: 8, fields: commonFaults },
	{ id: 0x5046bc0, device: 'CANcoder', length: 6, fields: version },
	{
		id: 0x15042c00,
		device: 'Pigeon2',
		length: 64,
		fields: [
			signed('Yaw', degrees, 0, 28, 360 / 131072),
			signed('Pitch', degrees, 28, 12, 360 / 8192),
			signed('Roll', degrees, 40, 13, 360 / 8192),
			...['W', 'X', 'Y', 'Z'].map((axis, i) => signed(`Quat${axis}`, undefined, 64 + 14 * i, 14, 1 / 8191)),
			...axes.map((axis, i) => signed(`GravityVector${axis}`, undefined, 128 + 16 * i, 16, 1 / 32767)),
			unsigned('Temperature', celsius, 192, 16, 1 / 256),
			count('NoMotionCount', 228, 4),
			unsigned('UpTime', 's', 248, 8),
			...axes.map((axis, i) => signed(`AccumGyro${axis}`, degrees, 256 + 20 * i, 20, 360 / 8192)),
			...axes.map((axis, i) => signed(`AngularVelocity${axis}World`, dps, 320 + 20 * i, 20, 1 / 256)),
			...axes.map((axis, i) => signed(`Acceleration${axis}`, 'g', 384 + 16 * i, 16, 1 / 16384)),
			unsigned('SupplyVoltage', 'V', 448, 16, 1 / 2048),
		],
	},
	{
		id: 0x150433c0,
		device: 'Pigeon2',
		length: 16,
		fields: axes.map((axis, i) => signed(`AngularVelocity${axis}Device`, dps, 64 + 16 * i, 16, 1 / 16.4)),
	},
	{
		id: 0x15043400,
		device: 'Pigeon2',
		length: 24,
		fields: axes.map((axis, i) => signed(`RawMagneticField${axis}`, 'uT', 128 + 16 * i, 16, 0.6)),
	},
	{ id: 0x15044740, device: 'Pigeon2', length: 8, fields: commonFaults },
	{ id: 0x15046bc0, device: 'Pigeon2', length: 6, fields: version },
	{
		id: 0x16045b80,
		device: 'CANdle',
		length: 8,
		fields: [
			unsigned('SupplyVoltage', 'V', 3, 15, 0.001),
			// hoot-polars reads 9 bits, which would wrap above 5.11 V. The next field starts at bit 28.
			unsigned('FiveVRailVoltage', 'V', 18, 10, 0.01),
			unsigned('DeviceTemp', celsius, 38, 8),
		],
	},
	{ id: 0x16044740, device: 'CANdle', length: 8, fields: commonFaults },
	{ id: 0x16046bc0, device: 'CANdle', length: 6, fields: version },
];
