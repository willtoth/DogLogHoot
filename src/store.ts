import type { Decode, Field, Frame } from './catalog.ts';

/** Every record of one device frame, packed so its signals can be decoded when Studio asks for them. */
export class FrameStore {
	readonly path: string;
	readonly frame: Frame;
	private blocks: { times: Float64Array; bytes: Uint8Array }[] = [];
	private used = 0;
	length = 0;

	constructor(path: string, frame: Frame) {
		this.path = path;
		this.frame = frame;
	}

	append(time: number, payload: Uint8Array): void {
		const { length } = this.frame;
		let block = this.blocks.at(-1);
		if (!block || this.used === block.times.length) {
			const records = block ? Math.min(block.times.length * 2, 16384) : 64;
			block = { times: new Float64Array(records), bytes: new Uint8Array(records * length) };
			this.blocks.push(block);
			this.used = 0;
		}
		block.times[this.used] = time;
		const start = this.used * length;
		// Faster than `set(subarray())` for payloads this short.
		for (let i = 0; i < length; i++) block.bytes[start + i] = payload[i]!;
		this.used++;
		this.length++;
	}

	/** Microseconds. */
	times(): Float64Array<ArrayBuffer> {
		const times = new Float64Array(this.length);
		let offset = 0;
		for (const block of this.blocks) {
			times.set(block.times.subarray(0, this.length - offset), offset);
			offset += block.times.length;
		}
		return times;
	}

	/** The field's bits in every record, unsigned. */
	raw({ bit, width }: Pick<Field, 'bit' | 'width'>): Uint32Array {
		const raw = new Uint32Array(this.length);
		const stride = this.frame.length;
		const start = bit >> 3;
		const shift = bit & 7;
		const bytes = (shift + width + 7) >> 3;
		const mask = width === 32 ? -1 : (1 << width) - 1;
		let row = 0;
		for (const block of this.blocks) {
			const data = block.bytes;
			const end = Math.min(this.length, row + block.times.length);
			for (let at = start; row < end; row++, at += stride) {
				let low = data[at]!;
				if (bytes > 1) low |= data[at + 1]! << 8;
				if (bytes > 2) low |= data[at + 2]! << 16;
				if (bytes > 3) low |= data[at + 3]! << 24;
				let value = low >>> shift;
				if (bytes > 4) value |= data[at + 4]! << (32 - shift);
				raw[row] = value & mask;
			}
		}
		return raw;
	}
}

const floats = new DataView(new ArrayBuffer(4));

/** Decode numeric fields in bulk. A float field can hold NaN, which callers must filter. */
export function decodeNumbers(raw: Uint32Array, width: number, decode: Exclude<Decode, { kind: 'enum' }>) {
	const values = new Float64Array(raw.length);
	const pad = 32 - width;
	for (let i = 0; i < raw.length; i++) {
		const bits = raw[i]!;
		switch (decode.kind) {
			case 'signed':
				values[i] = ((bits << pad) >> pad) * decode.scale;
				break;
			case 'unsigned':
				values[i] = bits * decode.scale + decode.offset;
				break;
			case 'max':
				values[i] = Math.min(bits, decode.max);
				break;
			case 'float':
				floats.setUint32(0, bits << pad);
				values[i] = Math.max(-10_000, Math.min(10_000, floats.getFloat32(0)));
				break;
		}
	}
	return values;
}

/** Variable-length values of a custom signal, as they were logged. */
export class ValueStore {
	readonly name: string;
	readonly type: string;
	readonly unit: string | undefined;
	private data = new Uint8Array(64);
	private timestamps = new Float64Array(16);
	private ends = new Float64Array(16);
	length = 0;

	constructor(name: string, type: string, unit: string | undefined) {
		this.name = name;
		this.type = type;
		this.unit = unit;
	}

	append(time: number, value: Uint8Array): void {
		if (this.length === this.ends.length) {
			this.timestamps = grow(this.timestamps, new Float64Array(this.length * 2));
			this.ends = grow(this.ends, new Float64Array(this.length * 2));
		}
		const start = this.length ? this.ends[this.length - 1]! : 0;
		const end = start + value.length;
		if (end > this.data.length) this.data = grow(this.data, new Uint8Array(Math.max(end, this.data.length * 2)));
		this.data.set(value, start);
		this.timestamps[this.length] = time;
		this.ends[this.length++] = end;
	}

	time(row: number): number {
		return this.timestamps[row]!;
	}

	/** A view, valid once the log has been read. */
	value(row: number): Uint8Array {
		return this.data.subarray(row ? this.ends[row - 1]! : 0, this.ends[row]!);
	}
}

function grow<T extends Uint8Array | Float64Array>(from: T, to: T): T {
	to.set(from);
	return to;
}
