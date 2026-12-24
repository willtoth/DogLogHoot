/** Static Huffman codes for bytes 0-255, then the end-of-stream symbol. The leading 1 bit marks each code's length. */
// prettier-ignore
const codes = [
	0x3, 0x56, 0x15d, 0x2c7, 0x2f, 0x272, 0x24a, 0x223, 0x2bd, 0x58b, 0x57d, 0x54a, 0x5d1, 0x52f,
	0x51b, 0x52a, 0x224, 0x4eb, 0x54c, 0xb0, 0xbb, 0x53d, 0x4de, 0x4dc, 0x5d7, 0x4d9, 0x4d8, 0x4cf,
	0x536, 0x4cb, 0x4ca, 0x4cd, 0x292, 0x4cc, 0x49c, 0x49d, 0x528, 0x49a, 0x49f, 0x5d0, 0x58a,
	0x496, 0x490, 0x48f, 0x51a, 0x48a, 0x47f, 0x486, 0x546, 0x477, 0x46c, 0x472, 0x504, 0x473,
	0x470, 0x467, 0x570, 0x45d, 0x46b, 0x460, 0x4fd, 0x454, 0x455, 0x48e, 0x14e, 0x499, 0x5c,
	0x47e, 0x509, 0x479, 0x483, 0x59, 0x53c, 0x482, 0x47b, 0x478, 0x501, 0x47c, 0x489, 0x46f,
	0x537, 0x475, 0x474, 0x476, 0x515, 0x46a, 0x465, 0x462, 0x534, 0x464, 0x463, 0x461, 0x500,
	0x45c, 0x457, 0x485, 0x274, 0x44c, 0x2d, 0x54b, 0x4f4, 0x424, 0x426, 0x432, 0x521, 0x422,
	0x429, 0x547, 0x4f5, 0x42f, 0x434, 0x421, 0x522, 0x47a, 0x40d, 0x42c, 0x4fb, 0x435, 0x42d,
	0x420, 0x527, 0x819, 0x40e, 0x425, 0x508, 0x423, 0x42a, 0x54d, 0x80, 0x296, 0x28e, 0x28b,
	0x2a2, 0x288, 0x287, 0x289, 0x2b9, 0x286, 0x283, 0x285, 0x2a0, 0x281, 0x27f, 0x28f, 0x526,
	0x439, 0x42e, 0x428, 0x4f6, 0x40f, 0x431, 0x42b, 0x523, 0x427, 0x433, 0x430, 0x4f8, 0x436,
	0x437, 0x46d, 0x22f, 0x456, 0x438, 0x43a, 0x4f9, 0x43f, 0x43c, 0x43b, 0x52e, 0x43e, 0x44e,
	0x43d, 0x4f7, 0x444, 0x440, 0x450, 0x529, 0x44a, 0x445, 0x441, 0x4fa, 0x443, 0x442, 0x44b,
	0x535, 0x44d, 0x44f, 0x453, 0x4fc, 0x451, 0x452, 0x497, 0x14c, 0x98, 0x83, 0x94, 0x9a, 0x95,
	0x96, 0x46e, 0x571, 0x468, 0x466, 0x469, 0x505, 0x97, 0x471, 0x47d, 0x543, 0x480, 0x481, 0x484,
	0x514, 0x487, 0x488, 0x48b, 0x57c, 0x48d, 0x48c, 0x491, 0x520, 0x492, 0x493, 0x4df, 0x28c,
	0x4e7, 0x498, 0x49b, 0x52b, 0x49e, 0x4c8, 0x4c9, 0x5d6, 0x4ce, 0x4da, 0x4db, 0x542, 0x4dd,
	0x4e6, 0x4ea, 0x2ea, 0x2a7, 0x29f, 0x2a4, 0x2c6, 0x2bc, 0x2bf, 0x2c4, 0x138, 0x2e9, 0x102,
	0x116, 0x13b, 0x13c, 0x82, 0x55, 0x818,
];
export const endOfStream = 256;
const maxCode = 11;

/** For every 11-bit window, the symbol whose code it starts with, and that code's length in bits 9 and up. */
export const prefixes: Uint16Array = (() => {
	const table = new Uint16Array(1 << maxCode);
	for (const [symbol, code] of codes.entries()) {
		// Codes are read most significant bit first, but the stream is packed least significant bit first.
		let prefix = 0;
		let length = 0;
		for (let bits = code; bits > 1; bits >>= 1) {
			prefix = (prefix << 1) | (bits & 1);
			length++;
		}
		for (let i = prefix; i < table.length; i += 1 << length) table[i] = (length << 9) | symbol;
	}
	return table;
})();

/** Decodes a stream that arrives in chunks. Callers check `bitsLeft` or rewind to a mark when input runs out. */
export class HuffmanReader {
	private buffer = new Uint8Array(1 << 16);
	private position = 0;
	private end = 0;
	private bits = 0;
	private buffered = 0;
	private markPosition = 0;
	private markBits = 0;
	private markBuffered = 0;

	push(chunk: Uint8Array): void {
		if (this.end + chunk.length > this.buffer.length) {
			const kept = this.end - this.position;
			// Growing by doubling keeps one very long record from being copied for every chunk.
			const target =
				kept + chunk.length <= this.buffer.length / 2
					? this.buffer
					: new Uint8Array(Math.max(this.buffer.length * 2, (kept + chunk.length) * 2));
			target.set(this.buffer.subarray(this.position, this.end));
			this.buffer = target;
			this.position = 0;
			this.end = kept;
		}
		this.buffer.set(chunk, this.end);
		this.end += chunk.length;
	}

	bitsLeft(): number {
		return (this.end - this.position) * 8 + this.buffered;
	}

	/** Only valid until the next `push()`. */
	mark(): void {
		this.markPosition = this.position;
		this.markBits = this.bits;
		this.markBuffered = this.buffered;
	}

	rewind(): void {
		this.position = this.markPosition;
		this.bits = this.markBits;
		this.buffered = this.markBuffered;
	}

	/** A byte, `endOfStream`, or -1 when the input ends mid-code. */
	symbol(): number {
		while (this.buffered <= 24 && this.position < this.end) {
			this.bits |= this.buffer[this.position++]! << this.buffered;
			this.buffered += 8;
		}
		const match = prefixes[this.bits & 0x7ff]!;
		const length = match >> 9;
		if (length > this.buffered) return -1;
		this.bits >>>= length;
		this.buffered -= length;
		return match & 0x1ff;
	}

	/** Fills `out` with literal bytes. False if the stream ends first. */
	fill(out: Uint8Array, from: number, to: number): boolean {
		for (let i = from; i < to; i++) {
			const symbol = this.symbol();
			if (symbol < 0 || symbol === endOfStream) return false;
			out[i] = symbol;
		}
		return true;
	}

	/** Adds `length` delta bytes to `out`, or skips them if it's undefined. False if the stream ends first. */
	delta(out: Uint8Array | undefined, length: number): boolean {
		const { buffer, end } = this;
		let { position, bits, buffered } = this;
		let ok = true;
		for (let i = 0; i < length;) {
			while (buffered <= 24 && position < end) {
				bits |= buffer[position++]! << buffered;
				buffered += 8;
			}
			// Byte 0's code is a single 1 bit, so a run of unchanged bytes is a run of 1s.
			const zeros = ~bits;
			const run = Math.min(zeros === 0 ? 32 : 31 - Math.clz32(zeros & -zeros), buffered, length - i);
			if (run > 0) {
				i += run;
				bits = run === 32 ? 0 : bits >>> run;
				buffered -= run;
				continue;
			}
			const match = prefixes[bits & 0x7ff]!;
			const size = match >> 9;
			const symbol = match & 0x1ff;
			if (size > buffered || symbol === endOfStream) {
				ok = false;
				break;
			}
			bits >>>= size;
			buffered -= size;
			if (out) out[i] = out[i]! + symbol;
			i++;
		}
		this.position = position;
		this.bits = bits;
		this.buffered = buffered;
		return ok;
	}
}
