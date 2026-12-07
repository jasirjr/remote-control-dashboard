import { calculateModbusCRC16 } from './modbus';

type CommandPacketConfig = {
  protocol_name: string;
  start_address: string;
  comport: string;
  output_action: string;
};

export function buildCommandPacket(
  config: CommandPacketConfig
): string {

  const protocolName = String(
    config.protocol_name ?? ''
  ).trim().toUpperCase();

  const startAddress = String(
    config.start_address ?? ''
  ).trim().toUpperCase();

  const comport = String(
    config.comport ?? ''
  ).trim().toUpperCase();

  const action = String(
    config.output_action ?? ''
  ).trim().toUpperCase();

  const isHex = (value: string) =>
    value.length > 0 &&
    value.length % 2 === 0 &&
    /^[0-9A-F]+$/.test(value);

  // Configurable complete-packet protocol
  if (protocolName.startsWith('RAWHEX:')) {

    const packet = protocolName.slice(7);

    if (
      !isHex(packet) ||
      packet.length < 6 ||
      packet.length > 100
    ) {
      throw new Error('Invalid configured RAWHEX packet');
    }

    // Verify that the configured packet body matches
    // the existing start_address and output_action fields.
    const configuredBody = startAddress + action;

    if (
      !isHex(startAddress) ||
      !isHex(action) ||
      packet.slice(0, -4) !== configuredBody
    ) {
      throw new Error('RAWHEX packet configuration mismatch');
    }

    return packet;
  }

  // Existing MAWS packet generation
  if (
    !isHex(startAddress) ||
    !/^[0-9A-F]{12}$/.test(comport) ||
    !/^[0-9A-F]{1,8}$/.test(action)
  ) {
    throw new Error('Invalid standard command configuration');
  }

  const outputAction = action.padStart(2, '0');

  if (!isHex(outputAction)) {
    throw new Error('Invalid output action');
  }

  const body = startAddress + comport + outputAction;

  const packet = body + calculateModbusCRC16(body);

  if (packet.length > 100) {
    throw new Error('Command packet too long');
  }

  return packet;
}
