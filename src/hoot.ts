import type { LogParser, LogWriter } from '@team581/doglog-studio-extension/parser';
import { headerLength, HootDecoder, isSupportedHoot } from './decoder.ts';
import { writeLog } from './output.ts';

async function read(stream: ReadableStream<Uint8Array>, log: LogWriter, size?: number): Promise<void> {
	let decoder: HootDecoder | undefined;
	let header = new Uint8Array(0);
	let received = 0;
	const reader = stream.getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		received += value.length;
		if (decoder) {
			decoder.push(value);
		} else {
			const joined = new Uint8Array(header.length + value.length);
			joined.set(header);
			joined.set(value, header.length);
			header = joined;
			if (header.length >= headerLength) {
				decoder = new HootDecoder(header.subarray(0, headerLength));
				decoder.push(header.subarray(headerLength));
			}
		}
		if (size) log.setProgress(received / size);
	}
	decoder ??= new HootDecoder(header);
	decoder.finish();
	if (decoder.unknownDevices.size > 0) {
		console.info(
			`No signals are decoded for these devices (CAN device type/ID): ${[...decoder.unknownDevices].join(', ')}`,
		);
	}
	writeLog(decoder, log);
}

const parser: LogParser = {
	// Studio explains how to convert logs that no parser accepts, so leave other versions to it.
	detectPrefix: { bytes: headerLength, test: isSupportedHoot },
	parse: (file, log) => read(file.stream(), log, file.size),
	parseStream: read,
};

export default parser;
