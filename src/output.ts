/**
 * Hands decoded signals to Studio. Studio fails the whole log if one value is NaN or infinite, an integer isn't exact, a
 * name is reserved, two entries with one name have different types, or a message is over 4 MiB. Everything is checked
 * here first, so one bad signal can't keep the rest of the log from opening.
 */
import type { ColumnValues, EntryType, LogWriter } from '@team581/doglog-studio-extension/parser';
import type { HootDecoder } from './decoder.ts';
import { decodeNumbers, type FrameStore, type ValueStore } from './store.ts';
import { Structs } from './structs.ts';

/** Message size per batch of variable-size values. Half of Studio's limit, which also covers the timestamps. */
const batchCost = 2 * 1024 * 1024;
const maxRowCost = 3 * 1024 * 1024;
/** Studio sends at most this many rows inline, and the rest in parts. */
const batchRows = 65536;

const utf8 = new TextDecoder();

export function writeLog(decoder: HootDecoder, log: LogWriter): void {
	new Output(decoder, log).write();
}

class Output {
	private readonly decoder: HootDecoder;
	private readonly log: LogWriter;
	private readonly structs: Structs;
	private readonly types = new Map<string, string>();
	private readonly dropped: string[] = [];

	constructor(decoder: HootDecoder, log: LogWriter) {
		this.decoder = decoder;
		this.log = log;
		this.structs = new Structs(decoder.schemas);
	}

	write(): void {
		const { decoder, log } = this;
		for (const store of decoder.frameStores) this.device(store);
		for (const talon of decoder.talons.values()) {
			const timestamps = Float64Array.from(talon.times);
			this.column(`${talon.path}/Timestamp`, 'double', 's', timestamps, () => timestamps.map((time) => time / 1e6));
			const resets = Float64Array.from(talon.resetTimes);
			this.column(`${talon.path}/ResetCount`, 'int64', undefined, resets, () => resets.map((_, index) => index));
		}
		for (const store of decoder.valueStores.values()) {
			try {
				this.custom(store);
			} catch (error) {
				log.warn(`Skipped ${store.name}. ${error instanceof Error ? error.message : String(error)}`);
			}
		}
		for (const [name, specification] of this.structs.used) log.registerStruct(name, specification);

		if (this.dropped.length > 0) {
			const more = this.dropped.length > 10 ? ` and ${this.dropped.length - 10} more` : '';
			log.warn(
				`Left out values Studio can't show, such as NaN and infinity, from ${this.dropped.slice(0, 10).join(', ')}${more}.`,
			);
		}
		if (decoder.damage) log.warn(decoder.damage);
	}

	/** Pick an entry name Studio accepts, or `undefined` for its reserved names. */
	private entryName(name: string, type: string): string | undefined {
		let path = name.startsWith('/') ? name : `/${name}`;
		const topic = path.replace(/^\/?NT:/u, '');
		if (
			!path.replaceAll('/', '').trim() ||
			path.includes('\0') ||
			path.length > 4000 ||
			/^\/(?:\.schema|DogLogStudio)\//u.test(topic)
		) {
			return undefined;
		}
		while ((this.types.get(path) ?? type) !== type) path += ` (${type})`;
		this.types.set(path, type);
		return path;
	}

	/** `timestamps` are in microseconds. */
	private column<T extends EntryType>(
		name: string,
		type: T,
		unit: string | undefined,
		timestamps: Float64Array,
		read: () => ColumnValues<T>,
	): void {
		const path = this.entryName(name, type);
		if (path === undefined || timestamps.length === 0) return;
		const metadata = unit ? { metadata: { unit } } : {};
		this.log.registerColumn({ name: path, type, ...metadata, timestamps, timestampUnit: 'us', read: read as never });
	}

	private device(store: FrameStore): void {
		const times = store.times();
		for (const field of store.frame.fields) {
			const { name, unit, width, decode } = field;
			const path = `${store.path}/${name}`;
			if (decode.kind === 'enum') {
				const { names } = decode;
				const dictionary = [...names.map((label) => label || 'Invalid Value'), 'Invalid Value'];
				this.column(path, 'string', undefined, times, () => ({
					codes: Uint8Array.from(store.raw(field), (value) => Math.min(value, names.length)),
					dictionary,
				}));
				continue;
			}
			const read = () => decodeNumbers(store.raw(field), width, decode);
			if (decode.kind === 'float') {
				const values = read();
				if (values.includes(NaN)) {
					this.dropped.push(path);
					const kept = (_: number, row: number) => !Number.isNaN(values[row]);
					this.column(path, 'double', unit, times.filter(kept), () => read().filter(kept));
					continue;
				}
			}
			this.column(path, 'double', unit, times, read);
		}
	}

	private custom(store: ValueStore): void {
		const { cost, decode, type } = this.reader(store);
		const rows: number[] = [];
		const batches: number[] = [0];
		let size = 0;
		for (let row = 0; row < store.length; row++) {
			const bytes = store.value(row);
			const rowCost = cost(bytes);
			if (rowCost > maxRowCost || decode(bytes) === undefined) continue;
			if (size + rowCost > batchCost || rows.length - batches.at(-1)! === batchRows) {
				if (rows.length > batches.at(-1)!) batches.push(rows.length);
				size = 0;
			}
			size += rowCost;
			rows.push(row);
		}
		if (rows.length < store.length) this.dropped.push(store.name);
		for (const [index, start] of batches.entries()) {
			const batch = rows.slice(start, batches[index + 1]);
			const timestamps = Float64Array.from(batch, (row) => store.time(row));
			this.column(store.name, type, store.unit, timestamps, () => {
				const values = batch.map((row) => decode(store.value(row))!);
				return (type === 'string' ? encodeStrings(values as string[]) : values) as ColumnValues<EntryType>;
			});
		}
	}

	/** How to decode a signal's values, `undefined` for one Studio can't show, and the most each adds to a message. */
	private reader(store: ValueStore): {
		type: EntryType;
		cost: (bytes: Uint8Array) => number;
		decode: (bytes: Uint8Array) => unknown;
	} {
		const { type } = store;
		if (type.startsWith('struct:')) {
			const array = type.endsWith('[]');
			const name = type.slice('struct:'.length, array ? -2 : undefined);
			const each = this.structs.prepare(name);
			const length = this.structs.byteLength(name);
			return {
				type: type as EntryType,
				cost: (bytes) => 16 + each * Math.ceil(bytes.length / length),
				decode: (bytes) =>
					(array ? bytes.length % length === 0 : bytes.length === length)
						? this.structs.decode(name, array, bytes)
						: undefined,
			};
		}
		if (type === 'string') {
			return { type, cost: (bytes) => 32 + bytes.length * 2, decode: (bytes) => utf8.decode(bytes) };
		}
		if (type === 'string[]') return { type, cost: (bytes) => 16 + bytes.length * 4, decode: readStrings };

		const array = type.endsWith('[]');
		const element = array ? type.slice(0, -2) : type;
		const [size, read] = elements[element]!;
		let shown = type;
		if (element === 'int64') {
			// Studio needs exact integers. Bigger ones, such as hashes, are close enough as doubles.
			for (let row = 0; row < store.length && shown === type; row++) {
				const view = viewOf(store.value(row));
				for (let at = 0; at < view.byteLength; at += size) {
					if (!Number.isSafeInteger(read(view, at))) shown = type.replace('int64', 'double');
				}
			}
		}
		return {
			type: shown as EntryType,
			cost: (bytes) => 16 + (array ? bytes.length / size : 0) * 16,
			decode: (bytes) => {
				const view = viewOf(bytes);
				if (!array) {
					const value = read(view, 0);
					return typeof value === 'boolean' || Number.isFinite(value) ? value : undefined;
				}
				const values = [];
				for (let at = 0; at < bytes.length; at += size) {
					const value = read(view, at);
					if (typeof value === 'number' && !Number.isFinite(value)) return undefined;
					values.push(value);
				}
				return values;
			},
		};
	}
}

const elements: Record<string, [size: number, read: (view: DataView, at: number) => number | boolean]> = {
	boolean: [1, (view, at) => view.getUint8(at) !== 0],
	int64: [8, (view, at) => view.getInt32(at + 4, true) * 0x1_0000_0000 + view.getUint32(at, true)],
	float: [4, (view, at) => view.getFloat32(at, true)],
	double: [8, (view, at) => view.getFloat64(at, true)],
};

function viewOf(bytes: Uint8Array): DataView {
	return new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
}

function readStrings(bytes: Uint8Array): string[] {
	const view = viewOf(bytes);
	const strings: string[] = [];
	for (let at = 0; at < bytes.length;) {
		const start = at + 4;
		at = start + view.getUint32(at, true);
		strings.push(utf8.decode(bytes.subarray(start, at)));
	}
	return strings;
}

function encodeStrings(values: readonly string[]) {
	const dictionary = new Map<string, number>();
	const codes = Uint32Array.from(values, (value) => {
		let code = dictionary.get(value);
		if (code === undefined) dictionary.set(value, (code = dictionary.size));
		return code;
	});
	return { codes, dictionary: [...dictionary.keys()] };
}
