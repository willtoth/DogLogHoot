/** Decodes the records of a .hoot file. Ported from wpilog2json's `hoot.rs`, see THIRD_PARTY_NOTICES.md. */
import { frames, type Frame } from './catalog.ts';
import { endOfStream, HuffmanReader } from './huffman.ts';
import { FrameStore, ValueStore } from './store.ts';

export const headerLength = 80;

const canLengths = [0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 20, 24, 32, 48, 64];
// Record kinds, in the top byte of the ID. Smaller ones are CAN frames.
const kindValue = 0xe0;
const kindName = 0xe1;
const kindUnit = 0xe2;
const kindSchema = 0xe3;
const stringArrayType = 10;
const schemaType = 11;
const structType = 12;
const networkType = 13;
const talonStartup = 0x2041c80;
// prettier-ignore
const valueTypes = [
	'', 'boolean', 'int64', 'float', 'double', 'string',
	'boolean[]', 'int64[]', 'float[]', 'double[]', 'string[]',
];
/** Enough input for any record without an extended length: 15 header and 64 payload bytes of up to 11 bits. */
const recordBits = 1024;
/** Far more than Phoenix logs at once, so a longer length means the file is damaged. */
const maxValueLength = 1 << 24;

const framesById = Map.groupBy(frames, (frame) => frame.id);
const utf8 = new TextDecoder();

export type HootHeader = { bus: string; compliancy: number };

/** Whether this is a compliancy 19 or 21 log, with the record layout that goes with it. */
export function isSupportedHoot(bytes: Uint8Array): boolean {
	return bytes.length >= headerLength && ((bytes[70] === 19 && bytes[71] === 1) || (bytes[70] === 21 && bytes[71] === 2));
}

export function readHeader(bytes: Uint8Array): HootHeader {
	if (bytes.length < headerLength) throw new Error('This is not a HOOT log, or it was cut off before any data.');
	const compliancy = bytes[70]!;
	if (!isSupportedHoot(bytes)) {
		throw new Error(`HOOT compliancy ${compliancy} is not supported. Convert the log to WPILOG with Tuner X or owlet.`);
	}
	const name = bytes.subarray(0, 64);
	const end = name.indexOf(0);
	return { bus: utf8.decode(end < 0 ? name : name.subarray(0, end)), compliancy };
}

type RecordState = {
	frames: readonly Frame[] | undefined;
	/** The last payload, which the next one with this ID is a delta from. */
	payload: Uint8Array;
	/** Bytes of `payload` in use. */
	length: number;
	/** By network. */
	stores: (FrameStore | undefined)[];
};
type Custom = {
	name?: string;
	unit?: string;
	schema?: number;
	/** Set once resolved, reset when the name, unit or schema changes. */
	store?: ValueStore;
};
/** Bookkeeping signals Phoenix derives for each TalonFX. */
export type Talon = { path: string; times: number[]; resetTimes: number[] };

export class HootDecoder {
	readonly header: HootHeader;
	readonly frameStores: FrameStore[] = [];
	readonly valueStores = new Map<string, ValueStore>();
	/** Struct schemas by name. */
	readonly schemas = new Map<string, string>();
	readonly talons = new Map<number, Talon>();
	/** CTRE devices of a type this decoder has no layouts for, as CAN device type and ID. */
	readonly unknownDevices = new Set<string>();
	/** Set when data was left unread for a reason other than the log being cut off during its last record. */
	damage: string | undefined;

	private readonly reader = new HuffmanReader();
	private readonly wide: boolean;
	private readonly recordHeader = new Uint8Array(15);
	private readonly view = new DataView(this.recordHeader.buffer);
	private readonly records = new Map<number, RecordState>();
	private readonly customs = new Map<number, Custom>();
	private readonly networks = new Map<number, string>();
	private done = false;

	/** `header` is the first `headerLength` bytes of the file. */
	constructor(header: Uint8Array) {
		this.header = readHeader(header);
		this.wide = this.header.compliancy === 21;
	}

	/** Add the next bytes after the header. */
	push(chunk: Uint8Array): void {
		if (this.done) {
			this.damage ??= 'There is unread data after the end of the log.';
			return;
		}
		this.reader.push(chunk);
		this.run(false);
	}

	finish(): void {
		if (!this.done) this.run(true);
	}

	private run(final: boolean): void {
		const { reader, recordHeader, view } = this;
		const headerBytes = this.wide ? 11 : 10;
		while (final || reader.bitsLeft() >= recordBits) {
			reader.mark();
			const first = reader.symbol();
			if (first < 0 || first === endOfStream) {
				this.done = true;
				// Up to a byte of padding follows the end symbol.
				if (first === endOfStream && reader.bitsLeft() >= 16) {
					this.damage ??= 'There is unread data after the end of the log.';
				}
				return;
			}
			recordHeader[0] = first;
			if (!reader.fill(recordHeader, 1, headerBytes)) return this.stop();
			const id = view.getUint32(0, true);
			const flags = view.getUint16(8, true);
			const network = this.wide ? recordHeader[10]! : 0;
			const kind = id >>> 24;
			const type = (id >>> 18) & 63;
			let length = canLengths[flags >> 12]!;
			let exact = (id >>> 12) & 63;
			// 64 doesn't fit in the 6-bit length, the CAN length tells it apart from an empty value.
			if (exact === 0 && length === 64) exact = 64;
			if (kind >= kindValue && kind <= kindUnit && flags & 0x800) {
				if (!reader.fill(recordHeader, 11, 15)) return this.stop();
				length = exact = view.getUint32(11, true);
				if (length > maxValueLength) {
					this.damage = 'The log is damaged, so the rest of it could not be read.';
					return this.stop();
				}
				if (!final && reader.bitsLeft() < length * 11) {
					reader.rewind();
					return;
				}
			}
			const time = view.getUint32(4, true) + (flags & 0x7ff) * 0x1_0000_0000 + 1;

			if (kind < kindValue) {
				if (!this.can(id, network, length, time)) return this.stop();
			} else {
				const known = kind <= kindSchema && type >= 1 && type <= networkType && exact <= length;
				const state = known ? this.state(id) : undefined;
				if (state) resize(state, length);
				if (!reader.delta(state?.payload, length)) return this.stop();
				if (state) this.custom(kind, type, id & 0xfff, time, state.payload.subarray(0, exact));
			}
		}
	}

	private stop(): void {
		this.done = true;
	}

	private state(id: number): RecordState {
		let state = this.records.get(id);
		if (!state) {
			state = { frames: undefined, payload: new Uint8Array(64), length: 0, stores: [] };
			if (id >>> 24 < kindValue) state.frames = framesById.get(id & 0x1fffffc0);
			this.records.set(id, state);
		}
		return state;
	}

	private can(id: number, network: number, length: number, time: number): boolean {
		const state = this.state(id);
		const frame = state.frames?.find((candidate) => candidate.length === length);
		if (!frame) {
			if (!this.reader.delta(undefined, length)) return false;
			if ((id & 0x1fffffc0) === talonStartup) {
				// Startup frames only count after the device has sent telemetry.
				this.talons.get(network * 64 + (id & 63))?.resetTimes.push(time);
			} else if (!state.frames && ((id >>> 16) & 0xff) === 4 && identifiesDevice(id)) {
				this.unknownDevices.add(`${(id >>> 24) & 31}/${id & 63}`);
			}
			return true;
		}
		resize(state, length);
		if (!this.reader.delta(state.payload, length)) return false;

		let store = state.stores[network];
		if (!store) {
			store = new FrameStore(`/Phoenix6/${this.bus(network)}/${frame.device}-${id & 63}`, frame);
			state.stores[network] = store;
			this.frameStores.push(store);
		}
		store.append(time, state.payload);

		if (frame.device === 'TalonFX') {
			const key = network * 64 + (id & 63);
			const talon = this.talons.get(key);
			if (!talon) {
				this.talons.set(key, { path: store.path, times: [time], resetTimes: [time] });
			} else if (time > talon.times.at(-1)!) {
				talon.times.push(time);
			}
		}
		return true;
	}

	/** Matches the names owlet exports. */
	private bus(network: number): string {
		if (this.wide) return this.networks.get(network) ?? `CAN-${network}`;
		const { bus } = this.header;
		return bus === 'roboRIO Native CAN Bus' ? 'rio' : bus === 'Simulation' ? 'sim' : bus;
	}

	private custom(kind: number, type: number, signal: number, time: number, value: Uint8Array): void {
		if (type === networkType) {
			if (kind === kindName) {
				const name = utf8.decode(value);
				if (this.networks.get(signal) !== name) {
					this.networks.set(signal, name);
					for (const state of this.records.values()) state.stores[signal] = undefined;
				}
			}
			return;
		}
		const key = (type << 12) | signal;
		let custom = this.customs.get(key);
		if (!custom) {
			custom = {};
			this.customs.set(key, custom);
		}
		if (kind !== kindValue) {
			if (kind === kindName) custom.name = utf8.decode(value);
			else if (kind === kindUnit) custom.unit = utf8.decode(value);
			else if (value.length === 2) custom.schema = value[0]! | (value[1]! << 8);
			custom.store = undefined;
			return;
		}
		if (!custom.name) return;
		if (type === schemaType) {
			// 1 is a WPILib struct schema.
			if (custom.schema === 1 && value.length > 0) this.schemas.set(custom.name, utf8.decode(value));
			return;
		}
		if (!custom.store) {
			let valueType = valueTypes[type];
			if (type === structType) {
				const schema = custom.schema === undefined ? undefined : this.customs.get((schemaType << 12) | custom.schema);
				if (!schema?.name) return;
				valueType = `struct:${schema.name}`;
			}
			const id = `${valueType}\0${custom.name}`;
			custom.store = this.valueStores.get(id);
			if (!custom.store) {
				custom.store = new ValueStore(custom.name, valueType!, custom.unit);
				this.valueStores.set(id, custom.store);
			}
		}
		if (validLength(type, value)) custom.store.append(time, value);
	}
}

/** Every CTRE device sends its faults and version, so these identify one without knowing its other frames. */
function identifiesDevice(id: number): boolean {
	const api = id & 0xffc0;
	return api === 0x4740 || api === 0x6bc0;
}

function resize(state: RecordState, length: number): void {
	if (length > state.payload.length) {
		const payload = new Uint8Array(Math.max(length, state.payload.length * 2));
		payload.set(state.payload.subarray(0, state.length));
		state.payload = payload;
	} else if (length < state.length) {
		// Bytes that come back later start from 0 again.
		state.payload.fill(0, length, state.length);
	}
	state.length = length;
}

function validLength(type: number, { length, buffer, byteOffset }: Uint8Array): boolean {
	switch (type) {
		case 1:
			return length === 1;
		case 2:
		case 4:
			return length === 8;
		case 3:
			return length === 4;
		case 7:
		case 9:
			return length % 8 === 0;
		case 8:
			return length % 4 === 0;
		case stringArrayType: {
			// Each string follows its length.
			const view = new DataView(buffer, byteOffset, length);
			let at = 0;
			while (at < length) {
				if (at + 4 > length) return false;
				at += 4 + view.getUint32(at, true);
			}
			return at === length;
		}
		default:
			return true;
	}
}
